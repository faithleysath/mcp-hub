import { sql } from "../../../../shared/d1";
import { TomatoError, TomatoInputError } from "../../errors";
import { FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot } from "../../freshness/coordinator";
import { upsertBooks, type BookCardRow } from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import { cleanText, toInt, optionalInt } from "../parsers";
import {
  bindingStart,
  accountScope,
  resolveChapter,
  localMeta,
  pickBase,
} from "../shared";
import type { ToolInput } from "../../tools";
import { asArray, asRecord, dig, type JsonRecord } from "../../protocol/json";
import { withActiveBinding, writeMeta } from "./shared";

type ProgressRow = {
  book_id: string;
  btitle: string;
  source: "local_write" | "upstream";
  synced_at: number;
  chapter_count: number | null;
  creation_status: string | null;
  latest_chapter_id: string | null;
  item_id: string;
  chapter_order: number | null;
  chapter_title: string;
  paragraph_id: string;
  paragraph_offset: number;
  progress_rate: number;
  read_timestamp_ms: number;
};

async function readLocalProgress(
  ctx: TomatoToolContext,
  bookId: string | undefined,
  offset: number,
  limit: number,
) {
  const since = bindingStart(ctx);
  const where = sql`WHERE p.synced_at >= ${since}${bookId ? sql` AND p.book_id = ${bookId}` : sql``}`;
  const rows =
    await sql`SELECT p.*,b.chapter_count,b.creation_status,b.latest_chapter_id, COALESCE(b.title,'') AS btitle FROM tomato_progress p LEFT JOIN tomato_books b ON b.book_id = p.book_id
       ${where} ORDER BY p.read_timestamp_ms DESC LIMIT ${limit} OFFSET ${offset}`
      .prepare(ctx.db)
      .all<ProgressRow>();
  const count = await sql`SELECT COUNT(*) AS n FROM tomato_progress p ${where}`
    .prepare(ctx.db)
    .first<{ n: number }>();
  return { items: rows.results.map(mapProgressRow), total: count?.n ?? 0 };
}

function parseParagraphId(v: unknown): number | null {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n <= 50000 ? n : null;
}

function hasParagraph(id: number | null) {
  return id !== null && id !== 10000;
}

function progressTsMs(x: JsonRecord): number {
  const ms = toInt(x?.read_timestamp_ms, 0);
  if (ms > 0) return ms;
  const sec = toInt(x?.read_timestamp, 0);
  return sec > 0 ? sec * 1000 : 0;
}

// Only rows from this binding participate in precision merging.
const progressUpsert = (p: {
  bookId: string;
  itemId: string;
  order: number | null;
  title: string;
  paragraphId: string;
  paragraphOffset: number;
  rate: number;
  timestamp: number;
  now: number;
  since: number;
}) => sql`INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
VALUES (${p.bookId},${p.itemId},${p.order},${p.title},${p.paragraphId},${p.paragraphOffset},${p.rate},${p.timestamp}, 'upstream', ${p.now})
ON CONFLICT(book_id) DO UPDATE SET
  item_id=excluded.item_id,
  chapter_order=excluded.chapter_order,
  chapter_title=excluded.chapter_title,
  paragraph_id=CASE WHEN excluded.paragraph_id IN ('','10000') AND tomato_progress.synced_at >= ${p.since} AND excluded.item_id = tomato_progress.item_id AND tomato_progress.paragraph_id NOT IN ('','10000') THEN tomato_progress.paragraph_id ELSE excluded.paragraph_id END,
  paragraph_offset=CASE WHEN excluded.paragraph_id IN ('','10000') AND tomato_progress.synced_at >= ${p.since} AND excluded.item_id = tomato_progress.item_id AND tomato_progress.paragraph_id NOT IN ('','10000') THEN tomato_progress.paragraph_offset ELSE excluded.paragraph_offset END,
  progress_rate=excluded.progress_rate,
  read_timestamp_ms=excluded.read_timestamp_ms,
  source=CASE WHEN tomato_progress.synced_at < ${p.since} OR excluded.paragraph_id NOT IN ('','10000') OR excluded.item_id != tomato_progress.item_id OR tomato_progress.read_timestamp_ms < excluded.read_timestamp_ms THEN 'upstream' ELSE tomato_progress.source END,
  synced_at=excluded.synced_at
WHERE tomato_progress.synced_at < ${p.since} OR excluded.read_timestamp_ms > tomato_progress.read_timestamp_ms OR (excluded.read_timestamp_ms = tomato_progress.read_timestamp_ms AND (excluded.paragraph_id NOT IN ('','10000') OR tomato_progress.paragraph_id IN ('','10000')))`;

function mapProgressRow(r: ProgressRow) {
  const paragraphId = parseParagraphId(r.paragraph_id);
  return {
    book_id: String(r.book_id),
    source: r.source,
    synced_at: r.synced_at,
    ...(r.chapter_count != null
      ? { chapter_count: Number(r.chapter_count) }
      : {}),
    ...(r.creation_status
      ? { creation_status: String(r.creation_status) }
      : {}),
    ...(r.latest_chapter_id
      ? { latest_chapter_id: String(r.latest_chapter_id) }
      : {}),
    ...(r.btitle || r.chapter_title
      ? { title: String(r.btitle || r.chapter_title) }
      : {}),
    item_id: String(r.item_id),
    ...(r.chapter_order !== null && r.chapter_order !== undefined
      ? { chapter_order: Number(r.chapter_order) }
      : {}),
    chapter_title: String(r.chapter_title || ""),
    paragraph_id: paragraphId,
    precision: (hasParagraph(paragraphId) ? "paragraph" : "chapter") as
      "paragraph" | "chapter",
    paragraph_offset: hasParagraph(paragraphId)
      ? Number(r.paragraph_offset) || 0
      : 0,
    progress_rate: Number(r.progress_rate) || 0,
    read_timestamp_ms: Number(r.read_timestamp_ms) || 0,
  };
}

async function backfillSingleBookProgress(
  ctx: TomatoToolContext,
  bookId: string,
): Promise<string[]> {
  const r = await ctx.api.usr.progressList("books", {
    book_ids: [bookId],
  });
  const rec = asArray(r.list)
    .map(asRecord)
    .find((x) => String(x.book_id ?? "") === bookId);
  if (!rec) return r.trace;
  const itemId = String(rec.item_id ?? rec.group_id ?? "");
  if (!/^\d{1,24}$/.test(itemId)) return r.trace;
  const now = ctx.now();
  const paraId = parseParagraphId(rec.paragraph_id);
  const chRow =
    await sql`SELECT chapter_order, title FROM tomato_chapters WHERE book_id = ${bookId} AND item_id = ${itemId}`
      .prepare(ctx.db)
      .first<{ chapter_order: number | null; title: string }>();
  const order =
    rec.real_chapter_order !== undefined && rec.real_chapter_order !== null
      ? toInt(rec.real_chapter_order)
      : chRow?.chapter_order !== undefined && chRow?.chapter_order !== null
        ? Number(chRow.chapter_order)
        : null;
  const title =
    cleanText(rec.chapter_title ?? rec.title ?? rec.item_title, 200) ||
    String(chRow?.title ?? "");
  const btitle = cleanText(rec.book_name, 200);
  const rawRate = Number(rec.progress_rate);
  const rate = Number.isFinite(rawRate) ? Math.min(1, Math.max(0, rawRate)) : 0;
  const tsMs = progressTsMs(rec);
  await withActiveBinding(ctx, async () => {
    await ctx.db.batch([
      sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bookId}, ${btitle}, ${now}, ${now})`.prepare(
        ctx.db,
      ),
      progressUpsert({
        bookId,
        itemId,
        order,
        title,
        paragraphId: paraId !== null ? String(paraId) : "",
        paragraphOffset: hasParagraph(paraId)
          ? toInt(rec.paragraph_offset, 0)
          : 0,
        rate,
        timestamp: tsMs,
        now,
        since: bindingStart(ctx),
      }).prepare(ctx.db),
    ]);
  });
  return r.trace;
}

export async function handleGetProgress(
  args: ToolInput<"get_progress">,
  ctx: TomatoToolContext,
) {
  const view =
    args.book_ids && (!args.view || args.view === "all")
      ? "books"
      : (args.view ?? "all");
  if (view === "books") {
    bindingStart(ctx);
    if (!args.book_ids?.length || args.book_id)
      throw new TomatoInputError("批查仅传 book_ids");
    const ids = [...new Set(args.book_ids)],
      r = await ctx.api.usr.progressList("books", { book_ids: ids });
    const rows = new Map(
      asArray(r.list)
        .map(asRecord)
        .map((x) => [String(x.book_id), x]),
    );
    const items = ids.flatMap((book_id) => {
      const x = rows.get(book_id);
      if (!x) return [];
      const item_id = String(x.item_id ?? x.group_id ?? "");
      if (!/^\d{1,24}$/.test(item_id)) return [];
      const paragraph_id = parseParagraphId(x.paragraph_id),
        percent = Number(x.item_progress_rate),
        rate = Number(x.progress_rate);
      return [
        {
          book_id,
          item_id,
          paragraph_id,
          paragraph_offset: hasParagraph(paragraph_id)
            ? toInt(x.paragraph_offset)
            : 0,
          precision: hasParagraph(paragraph_id) ? "paragraph" : "chapter",
          progress_rate: Number.isFinite(rate)
            ? Math.max(0, Math.min(1, rate))
            : 0,
          item_progress_rate:
            x.item_progress_rate != null &&
            x.item_progress_rate !== "" &&
            percent >= 0 &&
            percent <= 100
              ? percent
              : undefined,
          read_timestamp_ms: progressTsMs(x),
          source: "upstream",
        },
      ];
    });
    return {
      view,
      items,
      returned: items.length,
      has_more: false,
      next_offset: null,
      ...writeMeta(ctx),
      _trace: r.trace,
    };
  }
  if (args.book_ids) throw new TomatoInputError("book_ids 仅用于批查");
  if (view === "read_stat_detail") {
    bindingStart(ctx);
    if (!args.book_id) throw new TomatoInputError("单书统计需要 book_id");
    const { data, trace } = await ctx.api.usr.readStatDetail(args.book_id);
    const day = (v: unknown) =>
      typeof v === "string" || typeof v === "number"
        ? String(v).slice(0, 32)
        : undefined;
    const read_stat_detail = {
      total_read_time: optionalInt(data.total_read_time),
      word_num: optionalInt(data.word_num),
      read_day: optionalInt(data.read_day),
      first_read_day: day(data.first_read_day),
      last_read_day: day(data.last_read_day),
    };
    return {
      view,
      read_stat_detail,
      returned: Object.values(read_stat_detail).some((v) => v !== undefined)
        ? 1
        : 0,
      has_more: false,
      next_offset: null,
      ...writeMeta(ctx),
      _trace: trace,
    };
  }
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  if (view === "read_chapters") {
    const bookId = args.book_id;
    if (!bookId) throw new TomatoInputError("book_id 不能为空");
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: await accountScope(ctx),
      apiId: "API-140",
      entityId: bookId,
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { book_id: bookId },
      forceRefresh: args.force_refresh ?? false,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const r = await ctx.api.usr.progressList("read_chapters", {
          book_id: bookId,
          offset: 0,
          limit: 500,
        });
        const ids = asArray(r.list)
          .map(String)
          .filter((x) => /^\d+$/.test(x));
        if (ids.length > 0) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          const now = ctx.now();
          await withActiveBinding(ctx, async () => {
            await ctx.db.batch([
              sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bookId}, '', ${now}, ${now})`.prepare(
                ctx.db,
              ),
              ctx.db
                .prepare("DELETE FROM tomato_read_chapters WHERE book_id = ?")
                .bind(bookId),
              ...ids.map((iid) =>
                sql`INSERT OR IGNORE INTO tomato_read_chapters (book_id, item_id, first_seen_at) VALUES (${bookId},${iid},${now})`.prepare(
                  ctx.db,
                ),
              ),
            ]);
          });
        }
        return {
          value: { ids },
          meaningful: ids.length > 0,
          trace: r.trace,
          lane: "user",
        };
      },
    });
    const ids = [...new Set(snap.value.ids)];
    const book = await ctx.db
      .prepare("SELECT chapter_count FROM tomato_books WHERE book_id=?")
      .bind(bookId)
      .first<{ chapter_count: number | null }>();
    const page = ids.slice(offset, offset + limit);
    const hasMore = offset + page.length < ids.length;
    return {
      view,
      read_item_ids: page,
      total_chapters: book?.chapter_count ?? undefined,
      read_count: ids.length,
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...pickBase(snap.meta),
      _trace: snap.meta.trace,
    };
  }

  const filterBook = view === "book" ? args.book_id : undefined;
  if (view === "book" && !filterBook)
    throw new TomatoInputError("book_id 不能为空");
  const progressMessage = (count: number) =>
    view === "book" && count === 0
      ? '近期列表与单书补查均未查到这本书的进度，不代表未读。可用 view="read_chapters" 查看已读章节。'
      : null;
  const state = await ctx.db
    .prepare("SELECT progress_fetched_at FROM tomato_app_state WHERE id = 1")
    .first<{ progress_fetched_at: number | null }>();
  const fetchedAt = state?.progress_fetched_at ?? 0;
  if (
    fetchedAt >= bindingStart(ctx) &&
    fetchedAt > 0 &&
    !args.force_refresh &&
    ctx.now() - fetchedAt <= FRESHNESS_SECONDS.twoMin * 1000
  ) {
    let local = await readLocalProgress(ctx, filterBook, offset, limit);
    let fallbackTrace: string[] = [];
    if (view === "book" && filterBook && local.items.length === 0) {
      try {
        fallbackTrace = await backfillSingleBookProgress(ctx, filterBook);
        local = await readLocalProgress(ctx, filterBook, offset, limit);
      } catch (e) {
        if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") throw e;
      }
    }
    const hasMore = offset + local.items.length < local.total;
    return {
      view,
      items: local.items,
      returned: local.items.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + local.items.length : null,
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.twoMin,
        message: progressMessage(local.items.length),
        fetchedAtMs: fetchedAt,
      }),
      _trace: fallbackTrace,
    };
  }
  try {
    const r = await ctx.api.usr.progressList("all", { offset: 0, limit: 500 });
    const now = ctx.now();
    const cards: BookCardRow[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (const x of asArray(r.list).map(asRecord)) {
      const bid = String(x?.book_id ?? "");
      if (!/^\d{1,24}$/.test(bid)) continue;
      const btitle = cleanText(x?.book_name ?? x?.title, 200);
      if (btitle)
        cards.push({
          book_id: bid,
          title: btitle,
          author: cleanText(x?.author_name, 100),
          cover_url: "",
          abstract: "",
          category: "",
        });
      const paraId = parseParagraphId(x?.paragraph_id);
      stmts.push(
        sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bid}, ${btitle}, ${now}, ${now})`.prepare(
          ctx.db,
        ),
        progressUpsert({
          bookId: bid,
          itemId: String(x?.item_id ?? ""),
          order:
            x?.real_chapter_order !== undefined
              ? toInt(x.real_chapter_order)
              : x?.chapter_index !== undefined
                ? toInt(x.chapter_index)
                : null,
          title: cleanText(x?.chapter_title ?? x?.item_title, 200),
          paragraphId: paraId !== null ? String(paraId) : "",
          paragraphOffset: hasParagraph(paraId)
            ? toInt(x?.paragraph_offset, 0) ||
              toInt(dig(x, "progress_pos_info_v2", "start_element_offset"), 0)
            : 0,
          rate: Number(x?.progress_rate ?? x?.page_progress_rate ?? 0) || 0,
          timestamp: progressTsMs(x),
          now,
          since: bindingStart(ctx),
        }).prepare(ctx.db),
      );
    }
    await withActiveBinding(ctx, async () => {
      if (cards.length)
        await upsertBooks(ctx.db, cards, now, { preserveExistingTitle: true });
      stmts.push(
        sql`UPDATE tomato_app_state SET progress_fetched_at = ${now}, updated_at = ${now} WHERE id = 1`.prepare(
          ctx.db,
        ),
      );
      for (let i = 0; i < stmts.length; i += 40)
        await ctx.db.batch(stmts.slice(i, i + 40));
    });
    let local = await readLocalProgress(ctx, filterBook, offset, limit);
    const allTrace = [...r.trace];
    if (
      view === "book" &&
      filterBook &&
      (args.force_refresh || local.items.length === 0)
    ) {
      try {
        const bt = await backfillSingleBookProgress(ctx, filterBook);
        allTrace.push(...bt);
        local = await readLocalProgress(ctx, filterBook, offset, limit);
      } catch (e) {
        if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") throw e;
      }
    }
    const hasMore = offset + local.items.length < local.total;
    return {
      view,
      items: local.items,
      returned: local.items.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + local.items.length : null,
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.twoMin,
        message: progressMessage(local.items.length),
        source: "local_d1",
        lane: "user",
        cached: false,
      }),
      _trace: allTrace,
    };
  } catch (e) {
    if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") throw e;
    const local = await readLocalProgress(ctx, filterBook, offset, limit);
    if (local.total > 0) {
      const hasMore = offset + local.items.length < local.total;
      return {
        view,
        items: local.items,
        returned: local.items.length,
        has_more: hasMore,
        next_offset: hasMore ? offset + local.items.length : null,
        ...localMeta(ctx, {
          windowSec: FRESHNESS_SECONDS.twoMin,
          stale: true,
          degraded: true,
          refreshErrorCode: "REQUEST_FAILED",
          fetchedAtMs: fetchedAt || ctx.now(),
          message: "阅读进度刷新失败，已返回本地副本。",
        }),
        _trace: e instanceof TomatoError ? (e.opts.trace ?? []) : [],
      };
    }
    throw e;
  }
}

export async function handlePutProgress(
  args: ToolInput<"put_progress">,
  ctx: TomatoToolContext,
) {
  const { ch, bookId } = await resolveChapter(ctx.db, args.item_id, args.book_id);
  if (!bookId) throw new TomatoInputError("请提供 book_id");
  let total = args.total_paragraphs;
  if (!total) {
    total = ch?.active_para_count
      ? Number(ch.active_para_count)
      : args.paragraph_id + 1;
  }
  const ts = args.read_timestamp_ms ?? ctx.now();
  const rate = Math.min(1, Math.max(0, args.paragraph_id / Math.max(1, total)));
  const r = await ctx.api.usr.progressUpload({
    book_id: bookId,
    item_id: args.item_id,
    paragraph_id: args.paragraph_id,
    progress_rate: rate,
    paragraph_offset: args.paragraph_offset ?? 0,
    read_timestamp_ms: ts,
  });
  const now = ctx.now();
  await withActiveBinding(ctx, async () => {
    const since = bindingStart(ctx);
    await ctx.db.batch([
      sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bookId}, '', ${now}, ${now})`.prepare(
        ctx.db,
      ),
      sql`INSERT INTO tomato_progress (book_id, item_id, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (${bookId},${args.item_id},${""},${String(args.paragraph_id)},${args.paragraph_offset ?? 0},${rate},${ts}, 'local_write', ${now})
         ON CONFLICT(book_id) DO UPDATE SET chapter_order=CASE WHEN tomato_progress.synced_at >= ${since} THEN tomato_progress.chapter_order ELSE excluded.chapter_order END,chapter_title=CASE WHEN tomato_progress.synced_at >= ${since} THEN tomato_progress.chapter_title ELSE excluded.chapter_title END,item_id=excluded.item_id, paragraph_id=excluded.paragraph_id, paragraph_offset=excluded.paragraph_offset, progress_rate=excluded.progress_rate, read_timestamp_ms=excluded.read_timestamp_ms, source='local_write', synced_at=excluded.synced_at WHERE tomato_progress.synced_at < ${since} OR tomato_progress.read_timestamp_ms <= excluded.read_timestamp_ms`.prepare(
        ctx.db,
      ),
      sql`INSERT OR IGNORE INTO tomato_read_chapters (book_id, item_id, first_seen_at) VALUES (${bookId},${args.item_id},${now})`.prepare(
        ctx.db,
      ),
      sql`UPDATE tomato_app_state SET progress_fetched_at = ${now}, updated_at = ${now} WHERE id = 1`.prepare(
        ctx.db,
      ),
    ]);
  });
  return {
    book_id: bookId,
    item_id: args.item_id,
    paragraph_id: args.paragraph_id,
    paragraph_offset: args.paragraph_offset ?? 0,
    progress_rate: rate,
    read_timestamp_ms: ts,
    synced_to_app: true,
    ...writeMeta(ctx),
    _trace: r.trace,
  };
}
