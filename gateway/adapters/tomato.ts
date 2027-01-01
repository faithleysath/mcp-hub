import { safeDiagnostic } from "../observability/redact";
import {
  tomatoAccounts,
  userSessionPorts,
  verifyTomato,
} from "./tomato-account";
import { accountHint } from "./failures";
import { toolPolicy } from "../../shared/mcp";
import { z } from "zod";
import { reasons, toolFailure, failureCode } from "../../shared/failure";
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
import { tomatoRuntimeStub, type TomatoRuntimeRpc } from "./tomato/rpc-types";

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

import { flags } from "../observability/telemetry";
function remoteApi(
  stub: TomatoRuntimeRpc,
  session: ReturnType<typeof userSessionPorts>,
  trace: AdapterCall["env"]["trace"],
): TomatoApi {
  const makeProxy = (target: "pub" | "usr") =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          return async (...args: unknown[]) => {
            const res = await stub.invokeMethod(
              {
                target,
                method: prop,
                args,
                ...(trace
                  ? {
                      trace: {
                        trace_id: trace.trace_id,
                        call_id: trace.call_id,
                      },
                    }
                  : {}),
              },
              target === "usr" ||
                (prop === "discover" &&
                  args[0] === "mall" &&
                  (args[1] as { personalized?: boolean })?.personalized)
                ? session
                : undefined,
            );
            const t = trace?.telemetry;
            if (t && res.doTelemetry) {
              t.details.device_slots = res.doTelemetry.slots;
              t.span(
                "tomato.do." + prop,
                Date.now() - res.doTelemetry.duration_ms,
              );
              for (const record of res.doTelemetry.lanes) {
                const offset =
                  Date.now() -
                  t.started -
                  res.doTelemetry.duration_ms +
                  record.offset_ms;
                t.spans.push(
                  {
                    stage: "tomato.queue." + record.lane,
                    offset_ms: offset - record.queued_ms,
                    duration_ms: record.queued_ms,
                    pacing_ms: record.pacing_ms,
                  },
                  {
                    stage: "tomato.http." + record.lane,
                    offset_ms: offset,
                    duration_ms: record.duration_ms,
                  },
                );
                if (record.status !== undefined) t.status = record.status;
              }
            }
            if (res.ok) return res.value;
            if (t) {
              t.stage = "tomato.do";
              if (res.httpStatus !== undefined) t.status = res.httpStatus;
              if (res.upstreamCode !== undefined)
                t.code = String(res.upstreamCode);
            }
            throw new TomatoError(res.code, res.safeMessage, {
              reason: res.reason,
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
    pub: makeProxy("pub") as PublicRecipes,
    usr: makeProxy("usr") as UserRecipes,
  };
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
      new TomatoError("MAINTENANCE", "番茄小说暂不可用", {
        retryable: true,
      }),
      undefined,
      true,
    );
  const stub = tomatoRuntimeStub(ns);
  const def = tomatoTools.find((t) => t.name === tool);
  const parsed = def?.inputSchemaObj.safeParse(c.data.params.arguments ?? {});

  const metaBase = (
    sc?: import("../../servers/tomato-novel/freshness/matrix").BaseMeta & {
      account?: { verified_at?: string | undefined };
    },
    lastVerifiedAt: string | null = null,
    refreshErrorCode: string | null = null,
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
        Boolean(sc.stale && sc.degraded && refreshErrorCode),
      refreshed: sc?.source === "upstream" && sc?.freshness?.cached === false,
      force_refresh: Boolean(
        parsed?.success && "force_refresh" in parsed.data
          ? parsed.data.force_refresh
          : false,
      ),
      local_only:
        tool === "search_library" ||
        Boolean(
          tool === "put_mark" &&
          parsed?.success &&
          "scope" in parsed.data &&
          parsed.data.scope === "local",
        ),
      refresh_error_code: refreshErrorCode,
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
          : "工具或参数无效",
      ),
      undefined,
      true,
    );

  try {
    const accounts = tomatoAccounts(env);
    const binding = await accounts.binding();
    const images: StagedImage[] = [];
    const ctx: Parameters<typeof executeTomatoTool>[2] = {
      db: env.TOMATO_DB,
      library: libraryStore(env),
      files: createFilesPort(env, "tomato-novel", images, c.signal),
      api: remoteApi(
        stub,
        userSessionPorts(accounts, binding.epoch, binding.open),
        env.trace,
      ),
      account: binding.account,
      async withActiveBinding(write) {
        // Hold the same exclusive lane as login and disconnect until the last D1 write.
        let changed = false;
        await stub.runAccount(async () => {
          const live = await accounts.binding();
          if (!live.account.connected || live.epoch !== binding.epoch) {
            changed = true;
            return;
          }
          await write();
        });
        if (changed)
          throw new TomatoError("TOOL_NOT_ALLOWED", "Account session changed", {
            reason: "connect",
          });
      },
      accountScope: `epoch:${binding.epoch}`,
      signal: AbortSignal.any([c.signal, AbortSignal.timeout(120_000)]),
      now: Date.now,
      wakeArchive: async () => {
        await stub.wakeArchive();
      },
      runArchiveSliceNow: async (bookId: string) =>
        stub.runArchiveSlice(
          bookId,
          env.trace
            ? { trace_id: env.trace.trace_id, call_id: env.trace.call_id }
            : undefined,
        ),
      verifyAccount: () => verifyTomato(env),
    };
    const { data, trace, refreshErrorCode } = await executeTomatoTool(
      def.name,
      parsed.data,
      ctx,
    );
    const structuredContent = def.output.parse(data);
    const verifiedAt =
      "account" in structuredContent
        ? structuredContent.account?.verified_at
        : undefined;
    const lastVerifiedAt =
      verifiedAt ??
      (binding.account.last_verified_at
        ? new Date(binding.account.last_verified_at).toISOString()
        : null);
    const meta = metaBase(structuredContent, lastVerifiedAt, refreshErrorCode);
    if (
      env.trace?.telemetry &&
      (meta["dev.isok/tomato"].degraded || meta["dev.isok/tomato"].stale)
    )
      env.trace.telemetry.flags |= flags.degraded;
    meta["dev.isok/tomato"].upstream_trace = sanitizeTrace(trace);
    if (env.trace?.telemetry)
      env.trace.telemetry.details.tomato = meta["dev.isok/tomato"];
    const headers = {
      "X-MCP-Outcome": "ok",
      "X-MCP-Cache": toolPolicy(def.annotations).bypassCache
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
  meta?: {
    "dev.isok/tomato": {
      upstream_trace: string[];
      refresh_error_code: string | null;
    };
  },
  noWrite?: true,
): ToolResponse {
  let code = "REQUEST_FAILED";
  const def = tomatoTools.find((t) => t.name === c.tool);
  const write = def && !toolPolicy(def.annotations).allowReplay;
  let message = write
    ? "写入结果无法确认，请先核对目标状态"
    : "读取失败，请稍后重试";
  function fallback(code: keyof typeof reasons) {
    if (!write && (code === "INVALID_RESPONSE" || code === "REQUEST_FAILED"))
      return code === "INVALID_RESPONSE"
        ? "读取响应无效"
        : "读取失败，请稍后重试";
    return reasons[code];
  }
  let retryable = false;
  let retryAfter: number | undefined;
  let trace: string[] = [];
  if (e instanceof TomatoError) {
    code = e.code;
    message =
      accountHint("tomato-novel", e.opts.reason) ??
      (e instanceof TomatoInputError
        ? e.safeMessage
        : safeDiagnostic(e.safeMessage) || fallback(failureCode(code)));
    retryable = e.retryable;
    retryAfter = e.retryAfterSec;
    trace = e.opts.trace ?? [];
  } else if (e instanceof Fault) {
    code = e.code;
    message = fallback(e.code);
    retryable = false;
  } else if (e instanceof z.ZodError) {
    code = "INVALID_RESPONSE";
    message = write
      ? "写入响应不符合约定，请先核对目标状态"
      : "读取响应不符合约定";
  }
  if (e instanceof TomatoInputError) noWrite = true;
  if (code === "INVALID_ARGUMENTS" && !(e instanceof TomatoError))
    message = "请核对必填字段和类型";
  if (write) {
    retryable = false;
    retryAfter = undefined;
  }
  const headers = { "X-MCP-Outcome": "tool_error", "X-MCP-Cache": "bypass" };
  if (meta && trace.length)
    meta["dev.isok/tomato"].upstream_trace = sanitizeTrace(trace);
  const result = {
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
        local_only:
          c.tool === "search_library" ||
          (c.tool === "put_mark" &&
            !!c.data.params.arguments &&
            typeof c.data.params.arguments === "object" &&
            "scope" in c.data.params.arguments &&
            c.data.params.arguments.scope === "local"),
        refresh_error_code: code,
        upstream_trace: sanitizeTrace(trace),
        upstream_api_ids: TOOL_API_IDS[c.tool] ?? [],
        extra: {},
      },
    },
  };
  if (meta) meta["dev.isok/tomato"].refresh_error_code = code;
  const response: ToolResponse = Response.json(
    { jsonrpc: "2.0", id: c.id, result },
    { headers },
  );
  response.inlineError = {
    code: failureCode(code),
    reason: e instanceof TomatoError ? e.opts.reason : undefined,
    hint: message,
    noWrite,
  };
  return response;
}
