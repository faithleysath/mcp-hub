import { type Entry } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/crypto";

import { digestTool, digestsTool } from "../../shared/tools";
import { remote } from "../adapters/bilibili";
import { feedbackTool } from "../../shared/tools";
import { hub, run, search, handshake } from "../codemode";

import { submit } from "../features/feedback";
import { authenticate } from "../account/keys";
import { runtime } from "../policy/runtime";
import { limiter, Limited } from "../policy/limits";
import { selection, scope, type Selection } from "../mcp/scope";

import type { Env } from "../env";
import { sha256Hex as digest } from "../../shared/crypto";
import { telemetry } from "./telemetry";
import { invoke, dispatch, error } from "./invoke";
const methods = [
  "initialize",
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
      "Allow, Retry-After, MCP-Session-Id",
    );
  }
  if (r.method === "OPTIONS") {
    cors.set("Access-Control-Allow-Methods", "POST, GET, DELETE");
    cors.set(
      "Access-Control-Allow-Headers",
      "Accept, Content-Type, Authorization, X-API-Key, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
    );
    return new Response(null, { status: 204, headers: cors });
  }
  const url = new URL(r.url),
    custom = url.pathname.startsWith("/mcp/c/"),
    hasQuery = r.url.includes("?");
  const hubSlug = custom ? "hub:custom" : "hub";
  cors.set("Cache-Control", "private, no-store");
  if (
    r.method !== "POST" &&
    !custom &&
    !r.headers.has("Authorization") &&
    !r.headers.has("X-API-Key")
  ) {
    cors.set("Allow", "POST");
    return new Response(null, { status: 405, headers: cors });
  }
  let id: string | number | null = null;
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
    id,
  }));
  try {
    if (!(await env.EDGE_IP_GUARD.limit({ key: ip })).success)
      return finish(error(429, "Rate limited", id, 60), true);
    const user = await authenticate(r.headers, env.DB, ctx);
    if (user === false || (custom && !user))
      return finish(error(401, "Invalid API key", id));
    if (user) auth = "key";
    let filter: Selection = {};
    if (custom) {
      if (hasQuery) return finish(error(400, "Query not allowed", id));
      const row = await env.DB.prepare(
        "SELECT config_json FROM code_endpoints WHERE id=? AND user_id=?",
      )
        .bind(url.pathname.slice(7), user)
        .first<{ config_json: string }>();
      if (!row) return finish(error(404, "Not found", id));
      filter = selection.parse(JSON.parse(row.config_json));
    }
    if (r.method !== "POST") {
      cors.set("Allow", "POST");
      return new Response(null, { status: 405, headers: cors });
    }
    const config = await runtime(env.DB);
    const state = config.services[e.slug];
    if (state?.enabled === false)
      return finish(error(503, state.maintenanceMessage || "服务维护中", id));
    const access = scope(filter, config.services);
    const ipHash = await digest(env.IP_SALT + ":" + ip);
    const limits = limiter(env, config, user, ipHash);
    const body = await boundedBody(r, 65536);
    let data;
    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return finish(error(400, "Parse error", null, undefined, -32700));
    }
    if (typeof data?.id === "string" || typeof data?.id === "number")
      id = data.id;
    if (
      !data ||
      Array.isArray(data) ||
      typeof data.method !== "string" ||
      data.jsonrpc !== "2.0"
    )
      return finish(error(400, "Single JSON-RPC request required", id));
    if (methods.includes(data.method)) method = data.method;
    if (method === "tools/call")
      tool = e.tools.find((t) => t.name === data.params?.name)?.name ?? "other";
    await limits.entry(e.slug, tool);
    const agent = String(
      method === "initialize"
        ? (data.params?.clientInfo?.name ?? "")
        : (r.headers.get("User-Agent") ?? ""),
    ).toLowerCase();
    client =
      ["claude", "cursor", "codex", "curl", "python", "vscode"].find((c) =>
        agent.includes(c),
      ) ?? "other";
    const headers = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    const protocol = r.headers.get("MCP-Protocol-Version");
    if (protocol && /^\d{4}-\d{2}-\d{2}$/.test(protocol))
      headers.set("MCP-Protocol-Version", protocol);
    if (method === "tools/call" && data.params?.name === feedbackTool.name) {
      if (id === null) return finish(error(400, "Request id required", null));
      tool = feedbackTool.name;
      const args = { ...data.params.arguments };
      const service = e.kind === "hub" ? args.service : e.slug;
      if (e.kind === "hub") {
        if (typeof service !== "string" || !Object.hasOwn(access.map, service))
          return finish(error(400, "Invalid service", id));
        delete args.service;
      }
      const reply = await (
        await submit(r, env, service, args)
      ).json<{ decision: string; message: string; url?: string }>();
      const isError = !["create", "duplicate"].includes(reply.decision);
      return finish(
        Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: {
              isError,
              content: [{ type: "text", text: JSON.stringify(reply) }],
            },
          },
          { headers: { "X-MCP-Outcome": isError ? "tool_error" : "ok" } },
        ),
      );
    }
    const trusted = {
      env,
      ctx,
      signal: r.signal,
      ip: user ? "user:" + user : ip,
      headers,
      id,
      finish,
      limits,
    };
    if (e.kind === "hub") {
      if (id === null) return finish(new Response(null, { status: 202 }));
      if (method !== "tools/call") {
        const result = handshake(method, data.params?.protocolVersion, access);
        return finish(
          result
            ? Response.json({ jsonrpc: "2.0", id, result })
            : error(200, "Method not found", id, undefined, -32601),
        );
      }
      const args = data.params?.arguments ?? {};
      let result;
      try {
        if (tool === "search_tools")
          result = {
            content: [
              {
                type: "text",
                text: search(
                  args,
                  access,
                  user ? config.user : config.anonymous,
                ),
              },
            ],
          };
        else if (tool === "run_code")
          result = await run(
            env,
            user ? "user:" + user : env.IP_SALT ? ipHash : "",
            args.code,
            (entry, name, input, signal) =>
              invoke(
                {
                  ...trusted,
                  id: 1,
                  signal: AbortSignal.any([signal, r.signal]),
                },
                { e: entry, tool: name, args: input },
              ),
            access,
          );
        else throw Error("Unknown tool");
      } catch (err) {
        const message =
          err instanceof Error &&
          /^(?:Tool not allowed in this endpoint|No tools available in this endpoint|interrupted|submit_feedback forbidden|Unknown service or tool|Unknown tool|Ambiguous name|Tool failed|Tool call limit|Invalid tool arguments|Invalid code|Code budget unavailable|Output exceeds 16 KiB|Timeout|Tool unavailable: \d{3}|Unresolved promise|Script failed)$/.test(
            err.message,
          )
            ? err.message
            : "Execution failed";
        result = {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: message }) }],
        };
      }
      return finish(
        Response.json(
          { jsonrpc: "2.0", id, result },
          {
            headers: {
              "X-MCP-Outcome": "isError" in result ? "tool_error" : "ok",
            },
          },
        ),
      );
    }
    if (method === "tools/call")
      return invoke(
        { ...trusted, direct: { data, body } },
        { e, tool, args: data.params?.arguments },
      );
    const list = method === "tools/list";
    if (e.kind === "service") await limits.miss(e.slug);
    const res =
      e.kind === "remote"
        ? await remote(r.signal, env.BILIBILI_ORIGIN_KEY, {
            data,
            body,
            id,
            tool,
            ctx,
            miss: () => limits.miss(e.slug),
          })
        : await dispatch(e, env, data, headers, body, r.signal);
    if (list && res.status === 200) {
      const msg = await res.json<any>();
      if (Array.isArray(msg.result?.tools) && !msg.result.nextCursor)
        msg.result.tools = [
          ...msg.result.tools.filter((t: any) => t.name !== feedbackTool.name),
          ...(e.slug === "tomato-novel" ? [digestTool, digestsTool] : []),
          feedbackTool,
        ];
      return finish(
        Response.json(msg, {
          headers: {
            "X-MCP-Outcome":
              res.headers.get("X-MCP-Outcome") ?? (msg.error ? "error" : "ok"),
          },
        }),
      );
    }
    return finish(res);
  } catch (err) {
    if (err instanceof Limited)
      return finish(error(429, err.message, id, err.retry), true);
    return finish(
      err instanceof TooLarge
        ? error(413, "64 KiB maximum", id)
        : error(502, "Service unavailable", id),
    );
  }
}
