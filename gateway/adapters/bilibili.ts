import { boundedBody } from "../../shared/crypto";
import { Limited } from "../policy/credits";
const origin = "https://bili-origin.isok.dev";
const ttl = new Map(
  Object.entries({
    bili_popular: 60,
    bili_hot_search: 60,
    bili_live_areas: 60,
    bili_video: 30,
    bili_related: 30,
    bili_season: 30,
    bili_live_room: 30,
  }),
);
type Call = {
  data: any;
  body: Uint8Array;
  id: string | number | null;
  tool: string;
  ctx: ExecutionContext;
  miss: () => Promise<void>;
};
export async function remote(signal: AbortSignal, key: string, call?: Call) {
  const id = call?.id ?? null;
  const fail = (status: number, message: string, outcome = "error") =>
    Response.json(
      { jsonrpc: "2.0", id, error: { code: -32000, message } },
      { status, headers: { "X-MCP-Outcome": outcome } },
    );
  if (!key) return fail(503, "Service unavailable");
  const timeout = AbortSignal.timeout(call ? 22000 : 5000);
  try {
    const seconds =
      call && id !== null && call.data.method === "tools/call"
        ? ttl.get(call.tool)
        : 0;
    let cacheKey: string | undefined;
    const ok = (result: unknown) =>
      Response.json(
        { jsonrpc: "2.0", id, result },
        { headers: { "X-MCP-Outcome": "ok" } },
      );
    if (seconds && call && typeof caches !== "undefined") {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(call.data.params)),
      );
      cacheKey =
        "https://mcp.isok.dev/__bili/v2/" +
        Array.from(new Uint8Array(digest), (x) =>
          x.toString(16).padStart(2, "0"),
        ).join("");
      const hit = await caches.default.match(cacheKey).catch(() => undefined);
      if (hit) {
        const res = ok(await hit.json());
        res.headers.set("X-MCP-Cache", "hit");
        return res;
      }
    }
    if (call) await call.miss();
    const res = await fetch(origin + (call ? "/mcp" : "/health"), {
      method: call ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + btoa("gateway:" + key),
      },
      body: call?.body,
      redirect: "manual",
      signal: AbortSignal.any([timeout, signal]),
    });
    if (!res.ok) {
      void res.body?.cancel();
      if (res.status === 400) return fail(400, "Invalid arguments");
      if (res.status !== 429) return fail(502, "Origin unavailable");
      const busy = fail(429, "busy", "busy");
      const retry = res.headers.get("Retry-After");
      if (retry !== null) busy.headers.set("Retry-After", retry);
      return busy;
    }
    if (call && res.status === 202) return new Response(null, { status: 202 });
    const msg = JSON.parse(
      new TextDecoder().decode(await boundedBody(res, 512 * 1024)),
    );
    if (!call) return Response.json({ ok: msg.ok === true });
    if (msg.jsonrpc !== "2.0" || msg.id !== id || (!msg.result && !msg.error))
      return fail(502, "Invalid origin response");
    if (
      seconds &&
      cacheKey &&
      msg.result?.isError !== true &&
      Array.isArray(msg.result?.content) &&
      !msg.error
    ) {
      call.ctx.waitUntil(
        caches.default
          .put(
            cacheKey,
            Response.json(msg.result, {
              headers: { "Cache-Control": "public, max-age=" + seconds },
            }),
          )
          .catch(() => {}),
      );
    }
    return Response.json(msg, {
      headers: {
        "X-MCP-Outcome": res.headers.get("X-MCP-Outcome") ?? "ok",
        "X-MCP-Cache":
          res.headers.get("X-MCP-Cache") === "hit" ? "hit" : "miss",
      },
    });
  } catch (err) {
    if (err instanceof Limited) throw err;
    return timeout.aborted
      ? fail(504, "Origin timeout", "timeout")
      : fail(502, "Origin unavailable");
  }
}
