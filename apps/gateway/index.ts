import { catalog, type Entry } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/body";
import { admin, type AdminEnv } from "./admin";
export interface Env extends AdminEnv {
  TOMATO_NOVEL: Fetcher;
  MINUTE: RateLimit;
  BURST: RateLimit;
  EVENTS: AnalyticsEngineDataset;
  IP_SALT: string;
}
function dispatch(e: Entry, r: Request, env: Env) {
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
function error(status: number, message: string, retry?: number) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: null,
      error: { code: status === 400 ? -32600 : -32000, message },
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
  const start = Date.now(),
    ip = r.headers.get("CF-Connecting-IP") || "127.0.0.1";
  let method = "other",
    tool = "",
    client = "other";
  const finish = async (res: Response) => {
    const bytes = await res.arrayBuffer();
    let result;
    try {
      result = JSON.parse(new TextDecoder().decode(bytes));
    } catch {}
    const outcome =
      res.status === 429
        ? "rate_limited"
        : !res.ok || result?.error || result?.result?.isError === true
          ? "error"
          : "ok";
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
      return finish(error(429, "Rate limited", minute.success ? 10 : 60));
    if (r.method !== "POST") return finish(error(405, "POST required"));
    const body = await boundedBody(r, 65536);
    let data;
    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return finish(error(400, "Invalid JSON"));
    }
    if (
      !data ||
      Array.isArray(data) ||
      typeof data.method !== "string" ||
      data.jsonrpc !== "2.0"
    )
      return finish(error(400, "Single JSON-RPC request required"));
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
    return await finish(
      await dispatch(
        e,
        new Request("https://internal/mcp", {
          method: "POST",
          headers,
          body,
          signal: r.signal,
        }),
        env,
      ),
    );
  } catch (err) {
    return finish(
      err instanceof TooLarge
        ? error(413, "64 KiB maximum")
        : error(502, "Service unavailable"),
    );
  }
}
export default {
  async fetch(r: Request, env: Env, ctx: ExecutionContext) {
    const path = new URL(r.url).pathname;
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
