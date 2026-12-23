import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { boundedBody } from "../../shared/crypto";
import { Limited } from "../policy/credits";
const origin = "https://bili-origin.isok.dev";
const ttl = new Map(
  Object.entries({
    get_popular: 60,
    get_hot_search: 60,
    list_live_areas: 60,
    get_video: 30,
    get_related: 30,
    get_season: 30,
    get_live_room: 30,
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
      {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message,
          data: toolFailure(
            status === 429 ? outcome : status,
            message,
            status >= 500 || status === 429,
          ),
        },
      },
      { status, headers: { "X-MCP-Outcome": outcome } },
    );
  if (!key) return fail(503, "Service unavailable");
  const timeout = AbortSignal.timeout(call ? 22000 : 5000);
  try {
    const seconds =
      call && id !== null && call.data.method === "tools/call"
        ? ttl.get(call.tool)
        : 0;
    function stamp(result: any, cached: boolean) {
      const data = result?.structuredContent;
      if (!data) return;
      data.freshness = makeFreshness(
        seconds ?? 0,
        cached,
        data.freshness?.fetched_at,
      );
      if (result.content?.[0]?.type === "text")
        result.content[0].text = JSON.stringify(data);
    }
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
        const result = await hit.json<any>();
        stamp(result, true);
        const res = ok(result);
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
      const kind =
        res.headers.get("X-MCP-Outcome") === "rate_limited"
          ? "rate_limited"
          : "busy";
      const busy = fail(429, kind, kind);
      const retry = res.headers.get("Retry-After");
      if (retry !== null) busy.headers.set("Retry-After", retry);
      return busy;
    }
    if (call && res.status === 202) return new Response(null, { status: 202 });
    const msg = JSON.parse(
      new TextDecoder().decode(await boundedBody(res, 512 * 1024)),
    );
    stamp(msg.result, false);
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
