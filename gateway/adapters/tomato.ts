import { makeFreshness, TOMATO_TTL } from "../../shared/tomato";
import { sha256Hex as digest } from "../../shared/crypto";
import type { Env } from "../env";

const ttl = new Map<string, number>();
for (const [name, seconds] of Object.entries(TOMATO_TTL)) {
  if (seconds > 0) {
    ttl.set(name, seconds);
  }
}

export function canonical(args: unknown) {
  return JSON.stringify(args, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}
const prefix = "https://mcp.isok.dev/_tomato/v5/";
async function read(key: string) {
  try {
    return await (await caches.default.match(key))?.json<any>();
  } catch {
    return undefined;
  }
}
function save(
  ctx: ExecutionContext,
  key: string,
  value: unknown,
  seconds: number,
) {
  if (typeof caches === "undefined" || seconds < 1) return;
  ctx.waitUntil(
    caches.default
      .put(
        key,
        Response.json(value, {
          headers: { "Cache-Control": "public, max-age=" + seconds },
        }),
      )
      .catch(() => {}),
  );
}

function valid(tool: string, result: any) {
  if (!result || result.isError || result.content?.[0]?.type !== "text")
    return false;
  const v = result.structuredContent ?? JSON.parse(result.content[0].text);
  if (
    !v ||
    v.error ||
    v.code ||
    v.available === false ||
    v.message ||
    v.returned === 0
  )
    return false;
  switch (tool) {
    case "get_chapter_content":
      return !!v.content?.trim() && v.content_decrypted === true;
    case "get_book_detail":
      return !!v.id && !!v.title?.trim();
    case "get_item_info":
    case "resolve_link":
      return /^\d+$/.test(v.book_id);
    default:
      return Array.isArray(v.items) && v.items.length > 0;
  }
}

function stampEdgeHit(result: any, ttlSec: number): object {
  if (!result || typeof result !== "object") return result;
  const data =
    result.structuredContent && typeof result.structuredContent === "object"
      ? { ...result.structuredContent }
      : result.content?.[0]?.type === "text"
        ? (() => {
            try {
              return JSON.parse(result.content[0].text);
            } catch {
              return null;
            }
          })()
        : null;
  if (!data || typeof data !== "object") return result;
  const fetchedAt =
    typeof data.freshness?.fetched_at === "string"
      ? data.freshness.fetched_at
      : new Date().toISOString();
  data.freshness = makeFreshness(ttlSec, true, fetchedAt);
  const next: Record<string, unknown> = {
    ...result,
    content: [{ type: "text", text: JSON.stringify(data) }],
  };
  if (result.structuredContent !== undefined) next.structuredContent = data;
  return next;
}

export async function tomato(
  env: Env,
  ctx: ExecutionContext,
  headers: Headers,
  signal: AbortSignal,
  id: string | number,
  tool: string,
  args: unknown,
  body: Uint8Array,
) {
  const reply = (result: object, status: string) =>
    Response.json(
      { jsonrpc: "2.0", id, result },
      { headers: { "X-MCP-Cache": status } },
    );
  async function call(name: string, input: unknown, bytes: Uint8Array) {
    const seconds = ttl.get(name);
    const key = seconds
      ? prefix + name + "/" + (await digest(canonical(input ?? {})))
      : "";
    if (key) {
      const hit = await read(key);
      if (hit) return reply(stampEdgeHit(hit, seconds!), "hit");
    }
    signal.throwIfAborted();
    const res = await sendTomato(env, headers, bytes, signal);
    if (
      key &&
      seconds &&
      res.status === 200 &&
      res.headers.get("X-MCP-Outcome") === "ok"
    ) {
      try {
        const msg = await res.clone().json<any>();
        if (
          msg.id === id &&
          msg.jsonrpc === "2.0" &&
          !msg.error &&
          valid(name, msg.result)
        ) {
          save(ctx, key, msg.result, seconds);
          return reply(msg.result, "miss");
        }
      } catch {
        /* Preserve the original upstream response on non-cacheable data. */
      }
    }
    return res;
  }
  return call(tool, args, body);
}
export function sendTomato(
  env: Env,
  headers: Headers,
  body: Uint8Array,
  signal: AbortSignal,
) {
  return env.TOMATO_NOVEL.fetch(
    new Request("https://internal/mcp", {
      method: "POST",
      headers,
      body,
      signal,
    }),
  );
}
