import { z } from "zod";
import {
  toolFailure,
  failureCode,
  appAccountAuthMessage,
} from "../../shared/failure";
import { Fault } from "../../shared/failure";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import { executeTomatoTool } from "../../servers/tomato-novel/tools/handlers";
import { TOOL_API_IDS } from "../../servers/tomato-novel/protocol/catalog-ids";
import { formatZodIssues } from "../../shared/issues";
import {
  TomatoError,
  TomatoInputError,
} from "../../servers/tomato-novel/errors";
import type { TomatoApi } from "../../servers/tomato-novel/ports";
import type { PublicRecipes } from "../../servers/tomato-novel/protocol/engine-public";
import type { UserRecipes } from "../../servers/tomato-novel/protocol/engine-user";
import { libraryStore } from "../policy/library";
import type { Env } from "../env";
import { attachImageBlocks, type ToolResponse } from "../codemode/images";
import { createFilesPort } from "../policy/files";
import type { StagedImage } from "../../shared/files-port";
import type { TomatoRuntimeRpc } from "./tomato/rpc-types";

type AdapterCall = {
  internal?: boolean;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;
  id: string | number;
  tool: string;
  data: { params: { arguments: unknown } };
  body: Uint8Array;
};

const WRITE_TOOLS = new Set([
  "post_community",
  "update_shelf",
  "put_progress",
  "put_mark",
  "manage_library",
]);
const LOCAL_ONLY_TOOLS = new Set(["search_library", "put_mark"]);

function remoteApi(stub: TomatoRuntimeRpc): TomatoApi {
  const makeProxy = (target: "pub" | "usr") =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          return async (...args: unknown[]) => {
            const res = await stub.invokeMethod({
              target,
              method: prop,
              args,
            });
            if (res.ok) return res.value;
            throw new TomatoError(res.code, res.safeMessage, {
              retryable: res.retryable,
              retryAfterSec: res.retryAfterSec,
              httpStatus: res.httpStatus,
              upstreamCode: res.upstreamCode,
              trace: res.trace,
            });
          };
        },
      },
    ) as PublicRecipes & UserRecipes;
  return {
    pub: makeProxy("pub") as unknown as TomatoApi["pub"],
    usr: makeProxy("usr") as unknown as TomatoApi["usr"],
  };
}

function refreshErrorFromMeta(sc?: Record<string, any>): string | null {
  if (!sc?.degraded) return null;
  switch (sc.message) {
    case "Upstream rate limited the refresh; serving stored snapshot":
      return "RATE_LIMITED";
    case "Upstream refresh timed out; serving stored snapshot":
      return "TIMEOUT";
    case "Account session needs reconnect; serving local snapshot":
      return "TOOL_NOT_ALLOWED";
    case "Upstream returned an empty payload; preserved last valid snapshot":
    case "Upstream returned an empty result":
      return "UPSTREAM_EMPTY";
    case "Upstream refresh failed; serving stored snapshot":
    case "Book detail refresh failed; serving stored metadata":
    case "Directory refresh failed; serving local directory":
    case "Shelf refresh failed; serving local shelf mirror":
    case "Progress refresh failed; serving local progress mirror":
    case "Upstream refresh failed; serving archived chapter version":
      return "REQUEST_FAILED";
    default:
      return null;
  }
}

function sanitizeTrace(trace: string[]): string[] {
  return trace
    .filter((t) => typeof t === "string" && t.length <= 80)
    .map((t) => t.replace(/[^A-Za-z0-9:_-]/g, ""))
    .filter((t) => /^API-\d+:/.test(t))
    .slice(0, 64);
}

export async function tomato(c: AdapterCall): Promise<ToolResponse> {
  const { id, tool, env } = c;
  const ns = env.TOMATO_RUNTIME;
  if (!ns)
    return failure(
      c,
      new TomatoError("MAINTENANCE", "Tomato runtime unavailable", {
        retryable: true,
      }),
      undefined,
      true,
    );
  const stub = ns.get(
    ns.idFromName("tomato-runtime"),
  ) as unknown as TomatoRuntimeRpc;
  const def = tomatoTools.find((t) => t.name === tool);
  const parsed = def?.inputSchemaObj.safeParse(c.data.params.arguments ?? {});

  const metaBase = (
    sc?: Record<string, any>,
    lastVerifiedAt: string | null = null,
  ) => ({
    "dev.isok/tomato": {
      source: sc?.source ?? "upstream",
      lane: sc?.lane ?? "public",
      window_sec: sc?.freshness?.ttl_sec ?? 0,
      fetched_at: sc?.freshness?.fetched_at ?? new Date().toISOString(),
      last_verified_at: lastVerifiedAt ?? sc?.account?.verified_at ?? null,
      stale: Boolean(sc?.stale),
      degraded: Boolean(sc?.degraded),
      refresh_attempted:
        !sc ||
        sc.source === "upstream" ||
        Boolean(sc.stale && sc.degraded && refreshErrorFromMeta(sc)),
      refreshed: sc?.source === "upstream" && sc?.freshness?.cached === false,
      force_refresh: Boolean(
        parsed?.success
          ? (parsed.data as Record<string, any>).force_refresh
          : false,
      ),
      local_only: LOCAL_ONLY_TOOLS.has(tool),
      refresh_error_code: refreshErrorFromMeta(sc),
      upstream_trace: [] as string[],
      upstream_api_ids: TOOL_API_IDS[tool] ?? [],
      extra: {},
    },
  });

  if (!def || !parsed?.success)
    return failure(
      c,
      new TomatoInputError(
        def && parsed && !parsed.success
          ? formatZodIssues(def.inputSchemaObj, parsed.error)
          : "Invalid tool or arguments",
      ),
      undefined,
      true,
    );

  try {
    const images: StagedImage[] = [];
    const ctx: Parameters<typeof executeTomatoTool>[2] = {
      db: env.TOMATO_DB,
      library: libraryStore(env),
      files: createFilesPort(env, "tomato-novel", images, c.signal),
      api: remoteApi(stub),
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(120_000)]),
      now: Date.now,
      wakeArchive: async () => {
        await stub.wakeArchive();
      },
      runArchiveSliceNow: async (bookId: string) =>
        stub.runArchiveSlice(bookId),
      verifyAccount: async () => {
        const r = await stub.verifySession();
        if (!r.ok)
          throw new TomatoError("REQUEST_FAILED", r.message, {
            retryable: r.retryable ?? true,
            retryAfterSec: r.retryAfterSec,
          });
        return {
          connected: r.value.connected,
          session_status: r.value.session_status,
          account_id: r.value.account_id,
          display_name: r.value.display_name,
          last_verified_at: r.value.last_verified_at,
        };
      },
    };
    const { data, trace } = await executeTomatoTool(
      tool,
      parsed.data as Record<string, any>,
      ctx,
    );
    const structuredContent = def.output.parse(data) as Record<string, any>;
    let lastVerifiedAt: string | null = null;
    try {
      const st = await env.TOMATO_DB.prepare(
        "SELECT last_verified_at FROM tomato_app_state WHERE id = 1",
      ).first<{ last_verified_at: number | null }>();
      if (st?.last_verified_at)
        lastVerifiedAt = new Date(Number(st.last_verified_at)).toISOString();
    } catch {}
    const meta = metaBase({ ...data, ...structuredContent }, lastVerifiedAt);
    meta["dev.isok/tomato"].upstream_trace = sanitizeTrace(trace);
    const headers = {
      "X-MCP-Outcome": "ok",
      "X-MCP-Cache": WRITE_TOOLS.has(tool)
        ? "bypass"
        : structuredContent.freshness.cached
          ? "hit"
          : "miss",
    };
    if (c.internal)
      return Object.assign(new Response(null, { headers }), {
        inline: { structuredContent, images },
      }) as ToolResponse;
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          structuredContent,
          content: await attachImageBlocks(structuredContent, images),
          _meta: meta,
        },
      },
      { headers },
    ) as ToolResponse;
  } catch (e) {
    return failure(c, e, metaBase());
  }
}

function failure(
  c: AdapterCall,
  e: unknown,
  meta?: Record<string, any>,
  noWrite?: true,
): ToolResponse {
  let code = "REQUEST_FAILED";
  let message = "Tool execution failed";
  let retryable = false;
  let retryAfter: number | undefined;
  let trace: string[] = [];
  if (e instanceof TomatoError) {
    code = e.code;
    message = e.safeMessage;
    retryable = e.retryable;
    retryAfter = e.retryAfterSec;
    trace = e.opts.trace ?? [];
  } else if (e instanceof Fault) {
    code = e.code;
    message = e.code;
    retryable = false;
  } else if (e instanceof z.ZodError) {
    code = "INVALID_RESPONSE";
    message = "Tool output failed schema validation";
  }
  const hint =
    e instanceof TomatoInputError
      ? e.safeMessage
      : code === "INVALID_ARGUMENTS"
        ? [
            "book_id",
            "item_id",
            "post_id",
            "comment_id",
            "url",
            "mode",
            "para_index",
            "item_ids",
            "selection.category_id",
          ]
            .map((field) => field + " is required")
            .concat([
              'cell_id is required for rank mode; call discover_catalog(mode="mall") and pass a rank card cell_id from rank_cards',
              "query is required for this mode",
              "author_id or book_id is required for author view",
              "item_id is required for urge view when no local chapters exist",
            ])
            .find((x) => x === message)
        : undefined;
  if (e instanceof TomatoInputError) noWrite = true;
  if (code === "INVALID_ARGUMENTS")
    message = hint ?? "Check required fields and types";
  if (
    tomatoTools.find((t) => t.name === c.tool)?.annotations?.readOnlyHint ===
    false
  ) {
    retryable = false;
    retryAfter = undefined;
    message =
      hint ?? appAccountAuthMessage("tomato-novel." + c.tool, message) ?? code;
  }
  const headers = { "X-MCP-Outcome": "tool_error", "X-MCP-Cache": "bypass" };
  if (meta && trace.length && (meta as any)["dev.isok/tomato"])
    (meta as any)["dev.isok/tomato"].upstream_trace = sanitizeTrace(trace);
  const result: Record<string, any> = {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(toolFailure(code, message, retryable, retryAfter)),
      },
    ],
    _meta: meta ?? {
      "dev.isok/tomato": {
        source: "upstream",
        lane: "public",
        window_sec: 0,
        fetched_at: new Date().toISOString(),
        last_verified_at: null,
        stale: false,
        degraded: true,
        refresh_attempted: true,
        refreshed: false,
        force_refresh: false,
        local_only: LOCAL_ONLY_TOOLS.has(c.tool),
        refresh_error_code: code,
        upstream_trace: sanitizeTrace(trace),
        upstream_api_ids: TOOL_API_IDS[c.tool] ?? [],
        extra: {},
      },
    },
  };
  if (meta && (meta as any)["dev.isok/tomato"])
    (meta as any)["dev.isok/tomato"].refresh_error_code = code;
  const response: ToolResponse = Response.json(
    { jsonrpc: "2.0", id: c.id, result },
    { headers },
  );
  response.inlineError = { code: failureCode(code), hint, noWrite };
  return response;
}
