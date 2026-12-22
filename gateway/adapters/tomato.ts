import {
  digestArgs,
  digestTool,
  digestsArgs,
  digestsTool,
  type Digest,
} from "../../shared/tools";
import { sha256Hex as digest } from "../../shared/crypto";
import { Limited, Bill } from "../policy/credits";
import { Meter, lookup } from "../policy/inference";
import {
  fallback,
  version,
  generate,
  estimateDigest,
} from "../features/digest";
import type { Env } from "../env";

const ttl = new Map<string, number>();
for (const name of [
  "search_works",
  "get_homepage",
  "get_hot_search",
  "get_rank_board",
  "get_category_results",
])
  ttl.set(name, 150);
for (const name of [
  "get_categories",
  "get_rank_catalog",
  "get_book_detail",
  "get_book_directory",
  "get_book_tones",
  "get_chapter_timeline",
  "get_series_detail",
  "get_manga_images",
  "get_book_comments",
  "get_chapter_reviews",
  "get_related_works",
  "get_author_profile",
  "get_book_adaptation",
])
  ttl.set(name, 900);
for (const name of [
  "get_chapter_content",
  "get_chapter_summaries",
  "get_item_info",
  "resolve_link",
])
  ttl.set(name, 21600);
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
const prefix = "https://mcp.isok.dev/_tomato/v2/";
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
      return [
        "items",
        "topics",
        "ranks",
        "categories",
        "chapters",
        "tts_tones",
        "audio_tones",
        "offline_tts_tones",
        "cues",
        "episodes",
        "images",
        "comments",
        "paragraphs",
        "works",
        "summaries",
      ].some((k) => Array.isArray(v[k]) && v[k].length > 0);
  }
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
  bill: Bill,
  miss: () => Promise<void>,
  sandbox = false,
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
      if (hit) return reply(hit, "hit");
    }
    await miss();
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
  if (tool !== digestTool.name && tool !== digestsTool.name)
    return call(tool, args, body);
  const p = bill.config.prices;
  let meter: Meter | undefined,
    actual = 0,
    fallbackOnly = false;
  async function prepare(n: number) {
    meter = new Meter(env, bill, tool, p.digest + p.chapter * n);
    try {
      await meter.reserve();
    } catch (e) {
      if (!(e instanceof Limited) || !n || sandbox) throw e;
      fallbackOnly = true;
      meter = new Meter(env, bill, tool, p.digest);
      await meter.reserve();
    }
  }
  try {
    const fail = (text: string) =>
      Response.json(
        {
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text }] },
        },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      );
    const success = (value: object, cached: boolean) =>
      reply(
        {
          structuredContent: value,
          content: [{ type: "text", text: JSON.stringify(value) }],
        },
        cached ? "hit" : "miss",
      );
    if (tool === digestTool.name) {
      const parsed = digestArgs.safeParse(args);
      if (!parsed.success)
        return fail("请提供有效的 item_id，长 ID 请使用字符串。");
      const item = String(parsed.data.item_id);
      const [cached] = await lookup<Digest>(env, [version + item]);
      await prepare(cached ? 0 : 1);
      const value = cached
        ? { ...cached.value, cached: true }
        : await one(await readChapter(item));
      if (typeof value !== "string")
        actual =
          p.digest + (value.source === "ai" && !value.cached ? p.chapter : 0);
      return typeof value === "string"
        ? fail(value)
        : success(value, value.cached);
    }
    const parsed = digestsArgs.safeParse(args);
    if (!parsed.success)
      return fail(
        "item_ids 须为 1–20 个章节 ID；章节和可选 book_id 须为 6–24 位数字，长 ID 请用字符串；max_generate 须为 0–5 的整数。",
      );
    const { item_ids, max_generate } = parsed.data;
    const ids = [...new Set(item_ids)];
    const hits = (
      await lookup<Digest>(
        env,
        ids.map((id) => version + id),
      )
    ).map((h) => ({ ...h.value, cached: true }) as Digest);
    const ready = new Map(hits.map((hit) => [hit.item_id, hit]));
    const missing = ids.filter((id) => !ready.has(id));
    const pending_item_ids = missing.slice(max_generate);
    const queue = missing.slice(0, max_generate);
    await prepare(queue.length);
    async function parallel<T>(
      items: T[],
      process: (item: T) => Promise<void>,
    ) {
      async function worker() {
        while (items.length) await process(items.shift()!);
      }
      const tasks = await Promise.allSettled([worker(), worker()]);
      for (const task of tasks)
        if (task.status === "rejected") throw task.reason;
    }
    const chapters = new Map<string, Awaited<ReturnType<typeof readChapter>>>();
    await parallel([...queue], async (id) => {
      chapters.set(id, await readChapter(id));
    });
    for (const [id, chapter] of chapters) {
      if (typeof chapter === "string") return fail(id + "：" + chapter);
      if (meter && !fallbackOnly)
        meter.batchEstimate += estimateDigest(chapter.content);
    }
    await parallel(queue, async (id) => {
      const value = await one(chapters.get(id)!);
      if (typeof value !== "string") ready.set(id, value);
    });
    const items = ids.flatMap((id) => ready.get(id) ?? []);
    const cached = items.filter((item) => item.cached).length;
    const fallbackCount = items.filter(
      (item) => item.source === "fallback",
    ).length;
    const counts = {
      requested: ids.length,
      cached,
      generated: items.length - cached - fallbackCount,
      fallback: fallbackCount,
      pending: pending_item_ids.length,
    };
    const response = success(
      { items, pending_item_ids, counts },
      cached === ids.length,
    );
    actual = p.digest + counts.generated * p.chapter;
    return response;

    async function readChapter(item_id: string) {
      async function chapter(offset: number) {
        const name = "get_chapter_content",
          input = { item_id, include_images: false, max_chars: 6000, offset };
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: input },
          }),
        );
        const res = await call(name, input, bytes);
        if (sandbox && res.status === 429) throw new Limited(60);
        if (!res.ok) return;
        const { result } = await res.json<any>();
        if (
          valid(name, result) &&
          result.structuredContent?.item_id === item_id
        )
          return result.structuredContent;
      }
      const head = await chapter(0);
      if (!head) return "未能读取章节正文，请核对 item_id 或稍后重试。";
      const tail = head.has_more
        ? await chapter(head.total_chars - 1500)
        : head;
      if (!tail) return "未能读取章末，请稍后重试。";
      const content: string =
        head === tail
          ? head.content
          : head.content.slice(0, 4500).toWellFormed() +
            "\n[中间省略]\n" +
            tail.content.toWellFormed();
      const title = head.title || undefined;
      signal.throwIfAborted();
      // Keep complete sentences on each side of the sampling gap.
      const excerpt =
        head === tail
          ? content
          : head.content.replace(/[^。！？!?\n]*$/u, "") +
            "\n" +
            tail.content.replace(/^[^。！？!?\n]*[。！？!?\n]/u, "");
      return { item_id, title, content, excerpt };
    }
    async function one(
      chapter: Awaited<ReturnType<typeof readChapter>>,
    ): Promise<Digest | string> {
      if (typeof chapter === "string") return chapter;
      const ai =
        !fallbackOnly && meter && (await generate(env, meter, chapter, signal));
      return ai || fallback({ ...chapter, content: chapter.excerpt });
    }
  } finally {
    await (meter as Meter | undefined)?.settle(actual);
  }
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
