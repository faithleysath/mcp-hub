import { recorder } from "../logs";
import { type Entry } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/crypto";

import { modern, negotiate, protocol } from "./protocol";
import { runArgs } from "../../shared/tools";
import { MetaError } from "../codemode/errors";
import { hub, run, search, success } from "../codemode";

import { bearer } from "../oauth/tokens";
import { origin as issuer } from "../account/identity";
import { authenticate } from "../account/keys";
import { runtime } from "../policy/runtime";
import { scope } from "./scope";

import type { Env } from "../env";
import { invoke, error } from "./invoke";
export async function rpc(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  e: Entry | typeof hub,
) {
  const origin = r.headers.get("Origin");
  const trace = crypto.randomUUID(),
    log = recorder(env.DB, ctx, new URL(r.url).pathname, trace);
  let root: ReturnType<typeof log.begin> | undefined,
    bytes = 0;
  const cors = new Headers({ "X-Trace-Id": trace, Vary: "Origin" });
  if (origin !== null) {
    const local = /^http:\/\/(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/.exec(
      origin,
    );
    if (
      origin !== "https://mcp.isok.dev" &&
      (!local || Number(local[2]) > 65535)
    )
      return new Response(null, { status: 403, headers: cors });
    cors.set("Access-Control-Allow-Origin", origin);
    cors.set(
      "Access-Control-Expose-Headers",
      "Allow, Retry-After, MCP-Session-Id, X-Trace-Id, WWW-Authenticate",
    );
  }
  if (r.method === "OPTIONS") {
    cors.set("Access-Control-Allow-Methods", "POST, GET, DELETE");
    cors.set(
      "Access-Control-Allow-Headers",
      "Accept, Content-Type, Authorization, X-API-Key, MCP-Protocol-Version, Mcp-Method, Mcp-Name, MCP-Session-Id, Last-Event-ID",
    );
    return new Response(null, { status: 204, headers: cors });
  }
  const url = new URL(r.url);
  cors.set("Cache-Control", "private, no-store");
  const finish = async (res: Response) => {
    if (root || !res.ok) res = await log.annotate(res, root, bytes);
    const headers = new Headers(cors);
    headers.set("Content-Type", "application/json");
    for (const key of [
      "Retry-After",
      "Allow",
      "X-MCP-Cache",
      "X-MCP-Outcome",
      "WWW-Authenticate",
    ])
      if (res.headers.has(key)) headers.set(key, res.headers.get(key)!);
    return new Response(res.body, { status: res.status, headers });
  };
  // Modern errors omit an unavailable id; legacy clients expect null.
  let id: string | number | null | undefined =
    r.headers.get("MCP-Protocol-Version") === modern ? undefined : null;
  try {
    const principal = /^Bearer mcp_oat_/i.test(
      r.headers.get("Authorization") ?? "",
    )
      ? url.origin === issuer && (await bearer(env.DB, r.headers, url.pathname))
      : await authenticate(r.headers, env.DB, ctx);
    if (!principal || ("role" in principal && principal.role !== "mcp")) {
      const response = error(401, "Authentication required", id);
      const path = url.pathname;
      response.headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource${path}", scope="mcp:use"`,
      );
      return finish(response);
    }
    if (r.method !== "POST") {
      cors.set("Allow", "POST");
      return new Response(null, { status: 405, headers: cors });
    }
    const config = await runtime(env.DB);
    const state = e.kind === "hub" ? undefined : config.services[e.slug];
    if (state?.enabled === false)
      return finish(error(503, "Service under maintenance; retry later", id));
    const access = scope(config.services);
    const body = await boundedBody(r, 131072);
    let data;
    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return finish(error(400, "Parse error", id, undefined, -32700));
    }
    if (typeof data?.id === "string" || Number.isInteger(data?.id))
      id = data.id;
    else if (
      data?.params?._meta?.["io.modelcontextprotocol/protocolVersion"] ===
      modern
    )
      id = undefined;
    if (
      !data ||
      Array.isArray(data) ||
      (Object.hasOwn(data, "id") && id == null) ||
      typeof data.method !== "string" ||
      data.jsonrpc !== "2.0"
    )
      return finish(error(400, "Single JSON-RPC request required", id));
    const method = data.method,
      tool = e.tools.find((t) => t.name === data.params?.name)?.name ?? "other";
    const version = negotiate(r.headers, data, id);
    if (version instanceof Response) return finish(version);
    const wire = protocol(e, version);
    if (method !== "tools/call") {
      if (version !== modern && id == null)
        return finish(new Response(null, { status: 202 }));
      const result = wire.control(method, access);
      if (!result)
        return finish(
          error(
            version === modern ? 404 : 200,
            "Method not found",
            id,
            undefined,
            -32601,
          ),
        );
      if (id == null) return finish(error(400, "Request id required", id));
      return finish(Response.json({ jsonrpc: "2.0", id, result }));
    }
    if (id == null) return finish(error(400, "Request id required", id));
    if (version === modern && tool === "other")
      return finish(error(400, "Unknown tool", id, undefined, -32602));
    const auth = {
      label: principal.label,
      ...("role" in principal
        ? { kind: "key", id: principal.id }
        : { kind: "oauth", id: principal.grantId }),
    };
    bytes = body.byteLength;
    root = log.begin(
      e.kind === "hub" ? "hub" : e.slug,
      tool,
      data.params?.arguments,
      auth,
    );
    const parent = root.call_id;
    const trusted = {
      env,
      ctx,
      signal: r.signal,
      model: config.models.digest,
      headers: new Headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      }),
      id,
    };
    if (e.kind === "hub") {
      const { arguments: args = {} } = data.params ?? {};
      let result;
      let unknownSpeech = false;
      try {
        if (tool === "search_tools") result = success(search(args, access));
        else if (tool === "run_code") {
          const parsed = runArgs.safeParse(args);
          if (!parsed.success)
            throw new MetaError(
              "Invalid run_code arguments: provide only code as a non-empty string",
              undefined,
              "INVALID_ARGUMENTS",
            );
          const running: Promise<Response>[] = [];
          try {
            result = await run(
              parsed.data.code,
              (entry, name, input, signal) => {
                const sub = log.begin(entry.slug, name, input, auth, parent);
                const child = invoke(
                  {
                    ...trusted,
                    id: sub.call_id,
                    env: {
                      ...env,
                      trace: {
                        ...sub,
                        onUnknownSpeech: () => {
                          unknownSpeech = true;
                        },
                      },
                    },
                    signal,
                  },
                  { e: entry, tool: name, args: input },
                ).then((res) =>
                  log.annotate(
                    res,
                    sub,
                    new TextEncoder().encode(JSON.stringify(input)).length,
                  ),
                );
                running.push(child);
                return child;
              },
              access,
              r.signal,
            );
          } finally {
            // A submitted transcription can settle after QuickJS times out.
            await Promise.allSettled(running);
          }
        } else throw new MetaError("Unknown tool");
      } catch (err) {
        const message =
          err instanceof MetaError ? err.message : "Execution failed";
        result = {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: err instanceof MetaError ? err.code : "TOOL_UNAVAILABLE",
                message,
                retryable:
                  !unknownSpeech &&
                  err instanceof MetaError &&
                  ["TIMEOUT", "BUSY", "RATE_LIMITED", "MAINTENANCE"].includes(
                    err.code,
                  ),
                retry_after_seconds:
                  !unknownSpeech && err instanceof MetaError
                    ? err.retry_after_seconds
                    : undefined,
                receipt: err instanceof MetaError ? err.receipt : undefined,
              }),
            },
          ],
        };
      }
      return finish(
        Response.json(
          { jsonrpc: "2.0", id, result: wire.call(result) },
          {
            headers: {
              "X-MCP-Outcome": "isError" in result ? "tool_error" : "ok",
            },
          },
        ),
      );
    }
    return finish(
      await invoke(
        {
          ...trusted,
          env: { ...env, trace: root },
          direct: wire.call,
          modern: version === modern,
        },
        { e, tool, args: data.params?.arguments },
      ),
    );
  } catch (err) {
    return finish(
      err instanceof TooLarge
        ? error(413, "128 KiB maximum", id)
        : error(502, "Service unavailable", id),
    );
  }
}
