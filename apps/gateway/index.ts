import { catalog, type Entry } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/body";
import { admin, type AdminEnv } from "./admin";
import { remote } from "./remote";
import { feedbackTool } from "../../shared/feedback";
import { mediaCall } from "./media";
import { submit, web, digest } from "./feedback";
export { FeedbackLedger } from "./ledger";
export interface Env extends AdminEnv {
  LEDGER: DurableObjectNamespace;
  AI: Ai;
  FEEDBACK_MINUTE: RateLimit;
  FEEDBACK_GITHUB_TOKEN: string;
  TURNSTILE_SECRET: string;
  BILIBILI_ORIGIN_KEY: string;
  TOMATO_NOVEL: Fetcher;
  MINUTE: RateLimit;
  BURST: RateLimit;
  EVENTS: AnalyticsEngineDataset;
  IP_SALT: string;
}
function dispatch(e: Entry, r: Request, env: Env) {
  if (e.kind === "remote") return remote(r, env.BILIBILI_ORIGIN_KEY);
  return e.kind === "service" ? env[e.binding].fetch(r) : e.handle(r);
}
const methods = [
  "initialize",
  "tools/list",
  "tools/call",
  "ping",
  "notifications/initialized",
  "resources/list",
  "prompts/list",
];
function error(
  status: number,
  message: string,
  id: string | number | null,
  retry?: number,
  code = status === 400 ? -32600 : -32000,
) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: { code, message },
    },
    { status, headers: retry ? { "Retry-After": String(retry) } : {} },
  );
}
async function hash(ip: string, salt: string) {
  if (!salt) return "";
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      [salt, new Date().toISOString().slice(0, 10), ip].join("|"),
    ),
  );
  return Array.from(new Uint8Array(bytes, 0, 4), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
async function rpc(r: Request, env: Env, ctx: ExecutionContext, e: Entry) {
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
      "Accept, Content-Type, Authorization, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
    );
    return new Response(null, { status: 204, headers: cors });
  }
  if (r.method !== "POST") {
    cors.set("Allow", "POST");
    return new Response(null, { status: 405, headers: cors });
  }
  let id: string | number | null = null;
  const start = Date.now(),
    ip = r.headers.get("CF-Connecting-IP") || "127.0.0.1";
  let method = "other",
    tool = "",
    client = "other";
  const finish = async (res: Response, limited = false) => {
    const bytes = await res.arrayBuffer();
    const reported = res.headers.get("X-MCP-Outcome") ?? "";
    const outcome = limited
      ? "rate_limited"
      : ["ok", "error", "tool_error", "busy", "timeout"].includes(reported)
        ? reported
        : res.ok
          ? "ok"
          : "error";
    const region = String(r.cf?.country ?? "XX");
    ctx.waitUntil(
      hash(ip, env.IP_SALT).then((h) =>
        env.EVENTS.writeDataPoint({
          indexes: [e.slug],
          blobs: [e.slug, method, tool, outcome, region, client, h],
          doubles: [Date.now() - start, bytes.byteLength],
        }),
      ),
    );
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    });
    if (e.kind === "remote") headers.set("X-MCP-Outcome", outcome);
    cors.forEach((v, k) => headers.set(k, v));
    for (const k of ["Retry-After", "Allow"])
      if (res.headers.has(k)) headers.set(k, res.headers.get(k)!);
    return new Response(bytes.byteLength ? bytes : null, {
      status: res.status,
      headers,
    });
  };
  try {
    const [minute, burst] = await Promise.all([
      env.MINUTE.limit({ key: ip }),
      env.BURST.limit({ key: ip }),
    ]);
    if (!minute.success || !burst.success)
      return finish(
        error(429, "Rate limited", id, minute.success ? 10 : 60),
        true,
      );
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
    if (protocol) headers.set("MCP-Protocol-Version", protocol);
    if (method === "tools/call" && data.params?.name === feedbackTool.name) {
      if (id === null) return finish(error(400, "Request id required", null));
      tool = feedbackTool.name;
      const reply = await (
        await submit(r, env, e.slug, data.params.arguments)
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
    if (
      e.slug === "bilibili" &&
      method === "tools/call" &&
      ["bili_frames", "bili_overview", "bili_transcript"].includes(tool)
    ) {
      if (id === null || String(id).length > 256)
        return finish(error(400, "Invalid id", null));
      if (!env.IP_SALT || !env.BILIBILI_ORIGIN_KEY)
        return finish(error(503, "Service unavailable", id));
      return finish(
        await mediaCall(
          env,
          id,
          tool.slice(5),
          data.params.arguments,
          await digest(env.IP_SALT + ":" + ip),
        ),
      );
    }
    const list = method === "tools/list";
    const res =
      e.kind === "remote"
        ? await remote(r, env.BILIBILI_ORIGIN_KEY, {
            data,
            body,
            id,
            tool,
            ctx,
          })
        : await dispatch(
            e,
            new Request("https://internal/mcp", {
              method: "POST",
              headers,
              body,
              signal: r.signal,
            }),
            env,
          );
    if (list && res.status === 200) {
      const msg = await res.json<any>();
      if (Array.isArray(msg.result?.tools) && !msg.result.nextCursor)
        msg.result.tools = [
          ...msg.result.tools.filter((t: any) => t.name !== feedbackTool.name),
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
    return finish(
      err instanceof TooLarge
        ? error(413, "64 KiB maximum", id)
        : error(502, "Service unavailable", id),
    );
  }
}
export default {
  async fetch(r: Request, env: Env, ctx: ExecutionContext) {
    const path = new URL(r.url).pathname;
    if (path === "/api/feedback" || path === "/api/feedback/quota")
      return web(r, env);
    if (path.startsWith("/admin") || path.startsWith("/api/admin"))
      return admin(r, env);
    if (path === "/health" || path === "/api/catalog") {
      const services = await Promise.all(
        catalog.map(async (e) => {
          try {
            const res = await dispatch(
              e,
              new Request("https://internal/health", {
                signal: AbortSignal.timeout(5000),
              }),
              env,
            );
            return {
              slug: e.slug,
              ok: res.ok && (await res.json<{ ok: boolean }>()).ok === true,
            };
          } catch {
            return { slug: e.slug, ok: false };
          }
        }),
      );
      const ok = services.every((s) => s.ok);
      return Response.json(
        { ok, services },
        {
          status: ok || path === "/api/catalog" ? 200 : 503,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }
    const entry = catalog.find((e) => path === "/mcp/" + e.slug);
    return entry
      ? rpc(r, env, ctx, entry)
      : new Response(null, { status: 404 });
  },
};
