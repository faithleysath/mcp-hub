import { type Entry } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/crypto";

import { modern, negotiate, protocol } from "./protocol";
import { feedbackServices, feedbackTool, runArgs } from "../../shared/tools";
import { MetaError } from "../codemode/errors";
import { hub, run, search, success } from "../codemode";

import { submit } from "../features/feedback";
import { bearer } from "../oauth/tokens";
import { origin as issuer } from "../account/identity";
import { authenticate } from "../account/keys";
import { runtime } from "../policy/runtime";
import { Bill, hashIP, Limited } from "../policy/credits";
import { selection, scope, type Selection } from "../mcp/scope";

import type { Env } from "../env";
import { telemetry } from "./telemetry";
import { invoke, error } from "./invoke";
const methods = [
  "initialize",
  "server/discover",
  "tools/list",
  "tools/call",
  "ping",
  "notifications/initialized",
  "resources/list",
  "prompts/list",
];
export async function rpc(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  e: Entry | typeof hub,
) {
  const origin = r.headers.get("Origin");
  const cors = new Headers({ Vary: "Origin" });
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
      "Allow, Retry-After, MCP-Session-Id, WWW-Authenticate",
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
  const url = new URL(r.url),
    custom = url.pathname.startsWith("/mcp/c/"),
    required =
      custom ||
      url.pathname === "/mcp/oauth" ||
      url.pathname.startsWith("/mcp/oauth/"),
    hasQuery = r.url.includes("?");
  const hubSlug = custom ? "hub:custom" : "hub";
  cors.set("Cache-Control", "private, no-store");
  if (
    r.method !== "POST" &&
    !required &&
    !r.headers.has("Authorization") &&
    !r.headers.has("X-API-Key")
  ) {
    cors.set("Allow", "POST");
    return new Response(null, { status: 405, headers: cors });
  }
  // Modern errors omit an unavailable id; legacy clients expect null.
  let id: string | number | null | undefined =
    r.headers.get("MCP-Protocol-Version") === modern ? undefined : null;
  const start = Date.now(),
    ip = r.headers.get("CF-Connecting-IP") || "127.0.0.1";
  let auth = "anon";
  let method = "other",
    tool = "",
    client = "other";
  const finish = telemetry(r, env, ctx, e, ip, hubSlug, start, cors, () => ({
    method,
    tool,
    client,
    auth,
    id: id ?? null,
  }));
  try {
    if (!(await env.EDGE_IP_GUARD.limit({ key: ip })).success)
      return finish(error(429, "Rate limited", id, 60), true);
    const principal = /^Bearer mcp_oat_/i.test(
      r.headers.get("Authorization") ?? "",
    )
      ? url.origin === issuer && (await bearer(env.DB, r.headers, url.pathname))
      : await authenticate(r.headers, env.DB, ctx);
    if (principal === false || (required && !principal)) {
      const response = error(401, "Authentication required", id);
      const path = /^\/mcp\/[\w/-]+$/.test(url.pathname)
        ? url.pathname
        : "/mcp";
      response.headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource${path}", scope="mcp:use"`,
      );
      return finish(response);
    }
    const grant = principal && typeof principal === "object" ? principal : null;
    const user = typeof principal === "string" ? principal : grant?.userId;
    if (user) auth = grant ? "oauth" : "key";
    let filter: Selection = {};
    if (custom) {
      if (hasQuery) return finish(error(400, "Query not allowed", id));
      const row = await env.DB.prepare(
        "SELECT config_json FROM code_endpoints WHERE id=? AND user_id=? AND (? IS NULL OR EXISTS(SELECT 1 FROM oauth_grants WHERE id=?))",
      )
        .bind(
          url.pathname.slice(7),
          user,
          grant?.grantId ?? null,
          grant?.grantId ?? null,
        )
        .first<{ config_json: string }>();
      if (!row) return finish(error(404, "Not found", id));
      filter = selection.parse(JSON.parse(row.config_json));
    }
    if (r.method !== "POST") {
      cors.set("Allow", "POST");
      return new Response(null, { status: 405, headers: cors });
    }
    const config = await runtime(env.DB);
    const state = e.kind === "hub" ? undefined : config.services[e.slug];
    if (state?.enabled === false)
      return finish(error(503, "Service under maintenance; retry later", id));
    const access = scope(filter, config.services);
    const ipHash = await hashIP(ip, env.IP_SALT);
    const bill = new Bill(
      env.DB,
      { ipHash, userId: user || undefined },
      config,
      e.kind === "hub" ? crypto.randomUUID() : undefined,
    );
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
    if (methods.includes(data.method)) method = data.method;
    if (method === "tools/call")
      tool =
        data.params?.name === feedbackTool.name
          ? feedbackTool.name
          : (e.tools.find((t) => t.name === data.params?.name)?.name ??
            "other");

    const agent = String(
      method === "initialize"
        ? (data.params?.clientInfo?.name ?? "")
        : (r.headers.get("User-Agent") ?? ""),
    ).toLowerCase();
    client =
      ["claude", "cursor", "codex", "curl", "python", "vscode"].find((c) =>
        agent.includes(c),
      ) ?? "other";
    const version = negotiate(r.headers, data, id);
    if (version instanceof Response) return finish(version);
    const wire = protocol(e, version, custom || !!user);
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
    if (tool === feedbackTool.name) {
      const args = { ...data.params.arguments };
      const service = e.kind === "hub" ? args.service : e.slug;
      if (e.kind === "hub") delete args.service;
      const invalid =
        typeof service !== "string" ||
        !(e.kind === "hub"
          ? feedbackServices(Object.keys(access.map)).includes(service)
          : Object.hasOwn(access.map, service));
      const reply = invalid
        ? {
            decision: "reject",
            message:
              "Invalid service: choose an available service from tools/list",
          }
        : await (
            await submit(r, env, service, args)
          ).json<Record<string, unknown>>();
      const isError = !["create", "duplicate"].includes(String(reply.decision));
      const result = isError
        ? {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(reply) }],
          }
        : { isError: false, ...success(reply) };
      return finish(
        Response.json(
          { jsonrpc: "2.0", id, result: wire.call(result) },
          { headers: { "X-MCP-Outcome": isError ? "tool_error" : "ok" } },
        ),
      );
    }
    const trusted = {
      env,
      ctx,
      signal: r.signal,
      bill,
      headers: new Headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      }),
      id,
      finish,
    };
    if (e.kind === "hub") {
      const { arguments: args = {} } = data.params ?? {};
      let result;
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
          const base = await bill.take("run_code", config.prices.run_code);
          await bill.finish(base, config.prices.run_code);
          const running: Promise<Response>[] = [];
          try {
            result = await run(
              env,
              ipHash,
              parsed.data.code,
              (entry, name, input, signal) => {
                const child = invoke(
                  {
                    ...trusted,
                    id: 1,
                    signal,
                  },
                  { e: entry, tool: name, args: input },
                );
                running.push(child);
                return child;
              },
              access,
              r.signal,
            );
          } finally {
            await Promise.allSettled(running);
          }
        } else throw new MetaError("Unknown tool");
      } catch (err) {
        if (err instanceof Limited) throw err;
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
                  err instanceof MetaError &&
                  ["TIMEOUT", "BUSY", "RATE_LIMITED", "MAINTENANCE"].includes(
                    err.code,
                  ),
                retry_after_seconds:
                  err instanceof MetaError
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
              "X-Free-Credits": String(bill.free),
            },
          },
        ),
      );
    }
    return await invoke(
      { ...trusted, direct: wire.call, modern: version === modern },
      { e, tool, args: data.params?.arguments },
    );
  } catch (err) {
    if (err instanceof Limited)
      return finish(
        error(429, err.message, id, err.retry, undefined, err.code),
        true,
      );
    return finish(
      err instanceof TooLarge
        ? error(413, "128 KiB maximum", id)
        : error(502, "Service unavailable", id),
    );
  }
}
