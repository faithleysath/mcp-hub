import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { ToolFault } from "../../shared/mcp";
import { boundedBody, sha256Hex } from "../../shared/crypto";
import { Limited } from "../policy/credits";
import {
  schemas,
  lifetime,
  valid,
  ids,
  outputSchemas,
} from "../../servers/bilibili/contracts";
import {
  link,
  resolve,
  invalid,
  short,
  videoId,
} from "../../servers/bilibili/resolve";
const origin = "https://bili-origin.isok.dev";
type Call = {
  data: any;
  body: Uint8Array;
  id: string | number | null;
  tool: string;
  ctx: ExecutionContext;
  miss: () => Promise<void>;
};
function sorted(_: string, value: any) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, value[k]]),
      )
    : value;
}
async function edgeKey(name: string, args: object) {
  return (
    "https://mcp.isok.dev/__bili/v5/" +
    name +
    "/" +
    (await sha256Hex(JSON.stringify(args, sorted)))
  );
}
export async function cachedVideo(video: string, part: number, cid: string) {
  if (typeof caches === "undefined") return;
  const args = schemas.get("get_video")!.parse({ video, part });
  const key = await edgeKey("get_video", args);
  const cached = await caches.default.match(key);
  if (!cached) return;
  const data = await cached.json<any>();
  const f = data?.freshness;
  if (
    !valid(data) ||
    !outputSchemas.get("get_video")!.safeParse(data).success ||
    data.selected_part.cid !== cid ||
    !f
  )
    return;
  const age = Date.now() - Date.parse(f.fetched_at);
  if (age >= 0 && age < 1000 * Math.min(lifetime("get_video", args), f.ttl_sec))
    return {
      title: data.title as string,
      part: data.selected_part.title as string,
      author: data.author as string,
      tags: data.tags as string[],
    };
}
class ShortLinkFailure extends Error {}
async function expand(url: string, signal: AbortSignal) {
  for (let i = 0; i < 3; i++) {
    if (!short.test(url)) invalid();
    const r = await fetch(url, { redirect: "manual", signal });
    await r.body?.cancel();
    const target = r.headers.get("Location");
    if (r.status === 404) invalid();
    if (![301, 302, 303, 307, 308].includes(r.status) || !target)
      throw new ShortLinkFailure(
        "Short link unavailable (HTTP " + r.status + ")",
      );
    if (/^https:\/\/(?:(?:www|m|space|live|t)\.)?bilibili\.com\//i.test(target))
      return resolve(target);
    url = target;
  }
  return invalid();
}
export async function mediaVideo(
  raw: string,
  part: number | undefined,
  signal: AbortSignal,
) {
  const s = link(raw);
  const id = short.test(s)
    ? await expand(s, AbortSignal.any([signal, AbortSignal.timeout(5000)]))
    : resolve(s);
  if ((!id.bvid && !id.aid) || (id.part && part && id.part !== part)) invalid();
  return { video: id.bvid ?? "av" + id.aid, part: part ?? id.part ?? 1 };
}
export async function remote(signal: AbortSignal, key: string, call?: Call) {
  const id = call?.id ?? null;
  const fail = (
    status: number,
    message: string,
    outcome = "error",
    retry?: number,
  ) =>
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
            retry,
          ),
        },
      },
      {
        status,
        headers: {
          "X-MCP-Outcome": outcome,
          ...(retry ? { "Retry-After": String(retry) } : {}),
        },
      },
    );
  const timeout = AbortSignal.timeout(call ? 22000 : 5000);
  const deadline = AbortSignal.any([signal, timeout]);
  try {
    const name = call?.data.method === "tools/call" ? call.tool : "";
    const local = name === "resolve_link";
    if (!local && !key) return fail(503, "Service unavailable");
    const parsed = schemas
      .get(name)
      ?.safeParse(call?.data.params.arguments ?? {});
    if (name && !parsed?.success) invalid();
    const args: any = parsed?.data ?? {};
    if (local) args.input = link(args.input);
    if (["get_video", "get_related", "get_online"].includes(name)) {
      const v = videoId(args.video, args.part);
      if (name === "get_video") args.part ??= resolve(args.video).part ?? 1;
      args.video = v.bvid ?? "av" + v.aid;
    }
    const seconds = lifetime(name, args);
    const cacheKey =
      seconds && typeof caches !== "undefined"
        ? await edgeKey(name, args)
        : undefined;
    const ok = (result: any, hit: boolean) =>
      Response.json(
        { jsonrpc: "2.0", id, result },
        {
          headers: {
            "X-MCP-Outcome": "ok",
            "X-MCP-Cache": hit ? "hit" : "miss",
          },
        },
      );
    function stamp(data: any, hit: boolean, fetched: string, ttl: number) {
      data.freshness = makeFreshness(ttl, hit, fetched);
      return {
        structuredContent: data,
        content: [{ type: "text", text: JSON.stringify(data) }],
      };
    }
    if (cacheKey) {
      const cached = await caches.default
        .match(cacheKey)
        .catch(() => undefined);
      if (cached) {
        const d = await cached.json<any>().catch(() => null);
        const f = d?.freshness;
        if (
          valid(d) &&
          outputSchemas.get(name)?.safeParse(d).success !== false &&
          f &&
          Date.parse(f.fetched_at) + 1000 * Math.min(seconds, f.ttl_sec) >
            Date.now()
        )
          return ok(stamp(d, true, f.fetched_at, f.ttl_sec), true);
      }
    }
    if (call) await call.miss();
    function deliver(data: any, hit: boolean, fetched: string, ttl: number) {
      const result = stamp(data, hit, fetched, ttl);
      const remaining = Math.floor(
        Math.min(ttl, (Date.parse(fetched) + ttl * 1000 - Date.now()) / 1000),
      );
      if (cacheKey && call && remaining > 0 && valid(data))
        call.ctx.waitUntil(
          caches.default
            .put(
              cacheKey,
              Response.json(data, {
                headers: { "Cache-Control": "public, max-age=" + remaining },
              }),
            )
            .catch(() => {}),
        );
      return ok(result, hit);
    }
    if (local) {
      const d = seconds
        ? await expand(args.input, deadline)
        : resolve(args.input);
      return deliver(ids.parse(d), false, new Date().toISOString(), seconds);
    }
    const res = await fetch(origin + (call ? "/mcp" : "/health"), {
      method: call ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + btoa("gateway:" + key),
      },
      body: call?.body,
      redirect: "manual",
      signal: deadline,
    });
    if (!res.ok) {
      void res.body?.cancel();
      if (res.status === 400) return fail(400, "Invalid arguments");
      if (res.status !== 429) return fail(502, "Origin unavailable");
      const kind =
        res.headers.get("X-MCP-Outcome") === "rate_limited"
          ? "rate_limited"
          : "busy";
      return fail(
        429,
        kind,
        kind,
        Number(res.headers.get("Retry-After")) || undefined,
      );
    }
    if (call && res.status === 202) return new Response(null, { status: 202 });
    const msg = JSON.parse(
      new TextDecoder().decode(await boundedBody(res, 512 * 1024)),
    );
    if (!call) return Response.json({ ok: msg.ok === true });
    if (msg.jsonrpc !== "2.0" || msg.id !== id || (!msg.result && !msg.error))
      return fail(502, "Invalid origin response");
    const outcome = res.headers.get("X-MCP-Outcome") ?? "ok";
    if (msg.error || msg.result?.isError || outcome !== "ok" || !name)
      return Response.json(msg, {
        headers: {
          "X-MCP-Outcome": msg.result?.isError ? "tool_error" : outcome,
        },
      });
    const d = msg.result.structuredContent,
      fetched = res.headers.get("X-MCP-Fetched-At"),
      ttl = Number(res.headers.get("X-MCP-Origin-TTL"));
    if (
      outputSchemas.get(name)?.safeParse(d).success === false ||
      !d ||
      !fetched ||
      !Number.isFinite(Date.parse(fetched)) ||
      !Number.isSafeInteger(ttl) ||
      ttl < 0 ||
      !d.freshness ||
      msg.result.content?.[0]?.type !== "text" ||
      d.v_voucher != null ||
      d.data?.v_voucher != null
    )
      return fail(502, "Invalid origin result");
    return deliver(
      d,
      res.headers.get("X-MCP-Cache") === "hit",
      fetched,
      valid(d) ? Math.min(seconds, ttl) : 0,
    );
  } catch (err) {
    if (err instanceof Limited) throw err;
    if (err instanceof ShortLinkFailure) return fail(502, err.message);
    if (err instanceof ToolFault)
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  toolFailure("INVALID_ARGUMENTS", err.message, false),
                ),
              },
            ],
          },
        },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      );
    return timeout.aborted
      ? fail(504, "Origin timeout", "timeout")
      : fail(502, "Origin unavailable");
  }
}
