import { toolFailure, failureCode } from "../../shared/failure";
import {
  digestArgs,
  digestTool,
  digestsArgs,
  digestsTool,
  type Digest,
} from "../../shared/tools";
import { makeFreshness, TOMATO_TTL } from "../../shared/tomato";
import { sha256Hex as digest } from "../../shared/crypto";
import { Limited, Bill } from "../policy/credits";
import { Meter, lookup } from "../policy/inference";
import {
  CHUNK_SIZE,
  DIRECT_MAX_CHARS,
  MAX_CHUNKS,
  fallback,
  version,
  generate,
  estimateDigest,
  hydrateCached,
  type ChapterInput,
} from "../features/digest";
import type { Env } from "../env";

const ttl = new Map<string, number>();
for (const [name, seconds] of Object.entries(TOMATO_TTL)) {
  if (seconds > 0 && name !== digestTool.name && name !== digestsTool.name) {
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
const prefix = "https://mcp.isok.dev/_tomato/v3/";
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

const VALID_LIST_KEYS = [
  "items",
  "topics",
  "ranks",
  "categories",
  "chapters",
  "volumes",
  "tts_tones",
  "audio_tones",
  "offline_tts_tones",
  "cues",
  "timepoints",
  "episodes",
  "images",
  "comments",
  "paragraphs",
  "works",
  "summaries",
  "highlights",
  "excerpts",
  "discussions",
  "groups",
  "bullets",
  "danmaku",
  "replies",
  "matches",
  "characters",
  "words",
  "tags",
  "related_series",
  "related_books",
];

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
    case "get_audiobook_voices":
      if (v.view === "detail") {
        const d = v.audio_detail;
        return (
          !!d &&
          typeof d === "object" &&
          (!!d.title?.trim() ||
            !!d.author?.trim() ||
            typeof d.duration_seconds === "number" ||
            (Array.isArray(d.tone_ids) && d.tone_ids.length > 0))
        );
      }
      return ["tts_tones", "audio_tones", "offline_tts_tones"].some(
        (k) => Array.isArray(v[k]) && v[k].length > 0,
      );
    case "get_item_info":
    case "resolve_link":
      return /^\d+$/.test(v.book_id);
    default:
      return VALID_LIST_KEYS.some(
        (k) => Array.isArray(v[k]) && v[k].length > 0,
      );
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

type ReadError = {
  error: true;
  code: string;
  retryable: boolean;
  message: string;
};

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
      if (hit) return reply(stampEdgeHit(hit, seconds!), "hit");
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
    meter = new Meter(
      env,
      bill,
      "tomato-novel." + tool,
      p.digest + p.chapter * n,
    );
    try {
      await meter.reserve();
    } catch (e) {
      if (!(e instanceof Limited) || !n || sandbox) throw e;
      fallbackOnly = true;
      meter = new Meter(env, bill, "tomato-novel." + tool, p.digest);
      await meter.reserve();
    }
  }
  try {
    const fail = (
      message: string,
      code = "invalid_arguments",
      retryable = false,
    ) => {
      const next_action =
        code === "invalid_arguments"
          ? "Check arguments and chapter IDs against tools/list"
          : retryable
            ? "Retry later"
            : "Check the chapter ID or try another chapter";
      const text = JSON.stringify(
        toolFailure(code, message + " " + next_action, retryable),
      );
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text }] },
        },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      );
    };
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
        return fail("Invalid item_id; pass long IDs as strings.");
      const item = String(parsed.data.item_id);
      const [cached] = await lookup<Record<string, unknown>>(env, [
        version + item,
      ]);
      await prepare(cached ? 0 : 1);
      const loaded = cached ? null : await readChapter(item);
      if (loaded && "error" in loaded)
        return fail(loaded.message, loaded.code, loaded.retryable);
      const value = cached
        ? hydrateCached(cached.value, cached.expires)
        : await one(loaded!);
      actual =
        p.digest + (value.source === "ai" && !value.cached ? p.chapter : 0);
      return success(value, value.cached);
    }
    const parsed = digestsArgs.safeParse(args);
    if (!parsed.success)
      return fail(
        "Invalid arguments: provide 1–20 item_ids. Chapter IDs and optional book_id must be 6–24 digits; pass long IDs as strings. Use an integer from 0 to 5 for max_generate.",
      );
    const { item_ids, max_generate } = parsed.data;
    const ids = [...new Set(item_ids)];
    const hitRows = await lookup<Record<string, unknown>>(
      env,
      ids.map((itemId) => version + itemId),
    );
    const hits = hitRows.map((h) => hydrateCached(h.value, h.expires));
    const ready = new Map<string, Digest>(
      hits.map((hit) => [hit.item_id, hit]),
    );
    const missing = ids.filter((itemId) => !ready.has(itemId));
    const pending_item_ids = missing.slice(max_generate);
    const queue = missing.slice(0, max_generate);
    await prepare(queue.length);
    async function parallel<T>(list: T[], process: (item: T) => Promise<void>) {
      async function worker() {
        while (list.length) await process(list.shift()!);
      }
      const tasks = await Promise.allSettled([worker(), worker()]);
      for (const task of tasks)
        if (task.status === "rejected") throw task.reason;
    }
    const chapters = new Map<string, ChapterInput | ReadError>();
    await parallel([...queue], async (itemId) => {
      chapters.set(itemId, await readChapter(itemId));
    });
    const failed_items: Array<{
      item_id: string;
      code: string;
      retryable: boolean;
    }> = [];
    const runnable: string[] = [];
    for (const itemId of queue) {
      const chapter = chapters.get(itemId);
      if (!chapter || "error" in chapter) {
        failed_items.push({
          item_id: itemId,
          code: failureCode(
            chapter && "error" in chapter ? chapter.code : "read_failed",
          ),
          retryable: chapter && "error" in chapter ? chapter.retryable : true,
        });
        continue;
      }
      runnable.push(itemId);
      if (meter && !fallbackOnly)
        meter.batchEstimate += estimateDigest(chapter);
    }
    await parallel([...runnable], async (itemId) => {
      const chapter = chapters.get(itemId) as ChapterInput;
      const value = await one(chapter);
      ready.set(itemId, value);
    });
    const items = ids.flatMap((itemId) => ready.get(itemId) ?? []);
    const cachedCount = items.filter((item) => item.cached).length;
    const fallbackCount = items.filter(
      (item) => item.source === "fallback",
    ).length;
    const counts = {
      requested: ids.length,
      cached: cachedCount,
      generated: items.length - cachedCount - fallbackCount,
      fallback: fallbackCount,
      failed: failed_items.length,
      pending: pending_item_ids.length,
    };
    const allCached =
      cachedCount === ids.length && failed_items.length === 0 && ids.length > 0;
    const oldestHitFetched = allCached
      ? items.map((i) => i.freshness.fetched_at).sort()[0]
      : undefined;
    const batchFreshness = makeFreshness(
      TOMATO_TTL.get_chapter_digests,
      allCached,
      oldestHitFetched,
    );
    const response = success(
      {
        items,
        pending_item_ids,
        failed_items,
        counts,
        freshness: batchFreshness,
      },
      allCached,
    );
    actual = p.digest + counts.generated * p.chapter;
    return response;

    async function readChapter(
      item_id: string,
    ): Promise<ChapterInput | ReadError> {
      async function fetchPage(
        offset: number,
        maxChars: number,
      ): Promise<{ page: any } | { err: ReadError }> {
        const name = "get_chapter_content",
          input = {
            item_id,
            include_images: false,
            max_chars: maxChars,
            offset,
          };
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: input },
          }),
        );
        let res: Response;
        try {
          res = await call(name, input, bytes);
        } catch (err) {
          if (err instanceof Limited || signal.aborted) throw err;
          return {
            err: {
              error: true as const,
              code: "upstream_error",
              retryable: true,
              message: "Chapter read failed; retry later.",
            },
          };
        }
        if (sandbox && res.status === 429)
          throw new Limited(
            60,
            res.headers.get("X-MCP-Outcome") === "busy"
              ? "BUSY"
              : "RATE_LIMITED",
          );
        if (res.status === 429)
          return {
            err: {
              error: true as const,
              code: "rate_limited",
              retryable: true,
              message: "Chapter read rate limited; retry later.",
            },
          };
        if (!res.ok)
          return {
            err: {
              error: true as const,
              code: "upstream_error",
              retryable: res.status >= 500,
              message: "Chapter read failed; retry later.",
            },
          };
        let result: any;
        try {
          ({ result } = await res.json<any>());
        } catch {
          return {
            err: {
              error: true as const,
              code: "invalid_response",
              retryable: true,
              message: "Invalid chapter response; retry later.",
            },
          };
        }
        if (result?.isError) {
          let code = "chapter_unavailable";
          let retryable = true;
          try {
            const detail = JSON.parse(result.content?.[0]?.text ?? "{}");
            if (typeof detail.code === "string")
              code = failureCode(detail.code);
            if (typeof detail.retryable === "boolean")
              retryable = detail.retryable;
          } catch {
            /* ignore non-JSON tool error */
          }
          return {
            err: {
              error: true as const,
              code,
              retryable,
              message: "Chapter read failed; check item_id or retry later.",
            },
          };
        }
        if (
          valid(name, result) &&
          result.structuredContent?.item_id === item_id
        )
          return { page: result.structuredContent };
        return {
          err: {
            error: true as const,
            code: "chapter_unavailable",
            retryable: true,
            message: "Chapter read failed; check item_id or retry later.",
          },
        };
      }

      const first = await fetchPage(0, DIRECT_MAX_CHARS);
      if ("err" in first) return first.err;
      const head = first.page;
      const title = head.title || undefined;

      // <= 16,000 chars: full chapter in a single pass.
      if (!head.has_more) {
        signal.throwIfAborted();
        return {
          item_id,
          title,
          content: head.content,
          excerpt: head.content,
          chunks: [head.content],
          coverage: "full",
        };
      }

      // > 16,000 chars: collect up to MAX_CHUNKS ordered pages covering the full chapter.
      const pages: string[] = [head.content];
      let curOffset: number | null =
        typeof head.next_offset === "number"
          ? head.next_offset
          : head.content.length;
      let stillMore = true;
      for (
        let step = 1;
        step < MAX_CHUNKS && stillMore && curOffset !== null;
        step++
      ) {
        signal.throwIfAborted();
        const next = await fetchPage(curOffset, CHUNK_SIZE);
        // Never downgrade a mid-chapter upstream read failure into sampled generation.
        if ("err" in next) return next.err;
        pages.push(next.page.content);
        stillMore = next.page.has_more === true;
        curOffset =
          typeof next.page.next_offset === "number"
            ? next.page.next_offset
            : null;
      }

      if (!stillMore) {
        const fullText = pages.join("\n");
        const lastPart = pages.at(-1)!;
        const excerpt =
          head.content.slice(0, 3000).replace(/[^。！？!?\n]*$/u, "") +
          "\n" +
          lastPart.slice(-2000).replace(/^[^。！？!?\n]*[。！？!?\n]/u, "");
        signal.throwIfAborted();
        return {
          item_id,
          title,
          content: fullText,
          excerpt,
          chunks: pages,
          coverage: "full",
        };
      }

      // Genuinely extreme chapter (> ~44k chars): proactively sample head + tail.
      const totalChars =
        typeof head.total_chars === "number"
          ? head.total_chars
          : head.content.length;
      const tailOffset = Math.max(0, totalChars - 2500);
      const tailRes = await fetchPage(tailOffset, 2500);
      if ("err" in tailRes) return tailRes.err;
      const tailContent = tailRes.page.content;
      const sampled =
        head.content.slice(0, 6000).toWellFormed() +
        "\n[中间省略]\n" +
        tailContent.toWellFormed();
      const excerpt =
        head.content.slice(0, 3000).replace(/[^。！？!?\n]*$/u, "") +
        "\n" +
        tailContent.replace(/^[^。！？!?\n]*[。！？!?\n]/u, "");
      signal.throwIfAborted();
      return {
        item_id,
        title,
        content: sampled,
        excerpt,
        chunks: [sampled],
        coverage: "sampled",
      };
    }

    async function one(chapter: ChapterInput): Promise<Digest> {
      const ai =
        !fallbackOnly &&
        meter &&
        (await generate(env, meter, chapter, signal, sandbox));
      return ai || fallback(chapter);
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
