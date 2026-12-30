import { TomatoError, TomatoInputError } from "../../errors";
import { FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot } from "../../freshness/coordinator";
import { upsertBooks, type BookCardRow } from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import { cleanText, toInt } from "../parsers";
import {
  bindingStart,
  accountScope,
  getChapterRow,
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
  const where = "WHERE p.synced_at >= ?" + (bookId ? " AND p.book_id = ?" : "");
  const binds = bookId ? [since, bookId] : [since];
  const rows = await ctx.db
    .prepare(
      `SELECT p.*,b.chapter_count,b.creation_status,b.latest_chapter_id, COALESCE(b.title,'') AS btitle FROM tomato_progress p LEFT JOIN tomato_books b ON b.book_id = p.book_id
       ${where} ORDER BY p.read_timestamp_ms DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<ProgressRow>();
  const count = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_progress p ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  return { items: rows.results.map(mapProgressRow), total: count?.n ?? 0 };
}

function parseParagraphId(v: unknown): number | null {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n <= 50000 ? n : null;
}

function progressTsMs(x: JsonRecord): number {
  const ms = toInt(x?.read_timestamp_ms, 0);
  if (ms > 0) return ms;
  const sec = toInt(x?.read_timestamp, 0);
  return sec > 0 ? sec * 1000 : 0;
}

// ?10 is the binding start. Only rows from this binding participate in precision merging.
const PROGRESS_UPSERT_SQL = `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
VALUES (?,?,?,?,?,?,?,?, 'upstream', ?)
ON CONFLICT(book_id) DO UPDATE SET
  item_id=excluded.item_id,
  chapter_order=excluded.chapter_order,
  chapter_title=excluded.chapter_title,
  paragraph_id=CASE WHEN excluded.paragraph_id != '' THEN excluded.paragraph_id WHEN tomato_progress.synced_at >= ?10 AND excluded.item_id = tomato_progress.item_id THEN tomato_progress.paragraph_id ELSE '' END,
  paragraph_offset=CASE WHEN excluded.paragraph_id != '' THEN excluded.paragraph_offset WHEN tomato_progress.synced_at >= ?10 AND excluded.item_id = tomato_progress.item_id THEN tomato_progress.paragraph_offset ELSE 0 END,
  progress_rate=excluded.progress_rate,
  read_timestamp_ms=excluded.read_timestamp_ms,
  source=CASE WHEN tomato_progress.synced_at < ?10 OR excluded.paragraph_id != '' OR excluded.item_id != tomato_progress.item_id OR tomato_progress.read_timestamp_ms < excluded.read_timestamp_ms THEN 'upstream' ELSE tomato_progress.source END,
  synced_at=excluded.synced_at
WHERE tomato_progress.synced_at < ?10 OR excluded.read_timestamp_ms > tomato_progress.read_timestamp_ms OR (excluded.read_timestamp_ms = tomato_progress.read_timestamp_ms AND (NULLIF(excluded.paragraph_id, '') IS NOT NULL OR NULLIF(tomato_progress.paragraph_id, '') IS NULL))`;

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
    precision: (paragraphId !== null ? "paragraph" : "chapter") as
      "paragraph" | "chapter",
    paragraph_offset: Number(r.paragraph_offset) || 0,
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
  const chRow = await ctx.db
    .prepare(
      "SELECT chapter_order, title FROM tomato_chapters WHERE book_id = ? AND item_id = ?",
    )
    .bind(bookId, itemId)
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
      ctx.db
        .prepare(
          "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .bind(bookId, btitle, now, now),
      ctx.db
        .prepare(PROGRESS_UPSERT_SQL)
        .bind(
          bookId,
          itemId,
          order,
          title,
          paraId !== null ? String(paraId) : "",
          paraId !== null ? toInt(rec.paragraph_offset, 0) : 0,
          rate,
          tsMs,
          now,
          bindingStart(ctx),
        ),
    ]);
  });
  return r.trace;
}

export async function handleGetProgress(
  args: ToolInput<"get_progress">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "all";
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
              ctx.db
                .prepare(
                  "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
                )
                .bind(bookId, now, now),
              ctx.db
                .prepare("DELETE FROM tomato_read_chapters WHERE book_id = ?")
                .bind(bookId),
              ...ids.map((iid) =>
                ctx.db
                  .prepare(
                    "INSERT OR IGNORE INTO tomato_read_chapters (book_id, item_id, first_seen_at) VALUES (?,?,?)",
                  )
                  .bind(bookId, iid, now),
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
        ctx.db
          .prepare(
            "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          )
          .bind(bid, btitle, now, now),
        ctx.db
          .prepare(PROGRESS_UPSERT_SQL)
          .bind(
            bid,
            String(x?.item_id ?? ""),
            x?.real_chapter_order !== undefined
              ? toInt(x.real_chapter_order)
              : x?.chapter_index !== undefined
                ? toInt(x.chapter_index)
                : null,
            cleanText(x?.chapter_title ?? x?.item_title, 200),
            paraId !== null ? String(paraId) : "",
            paraId !== null
              ? toInt(x?.paragraph_offset, 0) ||
                  toInt(
                    dig(x, "progress_pos_info_v2", "start_element_offset"),
                    0,
                  )
              : 0,
            Number(x?.progress_rate ?? x?.page_progress_rate ?? 0) || 0,
            progressTsMs(x),
            now,
            bindingStart(ctx),
          ),
      );
    }
    await withActiveBinding(ctx, async () => {
      if (cards.length)
        await upsertBooks(ctx.db, cards, now, { preserveExistingTitle: true });
      stmts.push(
        ctx.db
          .prepare(
            "UPDATE tomato_app_state SET progress_fetched_at = ?, updated_at = ? WHERE id = 1",
          )
          .bind(now, now),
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
  let total = args.total_paragraphs;
  if (!total) {
    const ch = await getChapterRow(ctx.db, args.item_id);
    total = ch?.active_para_count
      ? Number(ch.active_para_count)
      : args.paragraph_id + 1;
  }
  const ts = args.read_timestamp_ms ?? ctx.now();
  const rate = Math.min(1, Math.max(0, args.paragraph_id / Math.max(1, total)));
  const r = await ctx.api.usr.progressUpload({
    book_id: args.book_id,
    item_id: args.item_id,
    paragraph_id: args.paragraph_id,
    progress_rate: rate,
    paragraph_offset: args.paragraph_offset ?? 0,
    read_timestamp_ms: ts,
  });
  const now = ctx.now();
  await withActiveBinding(ctx, async () => {
    await ctx.db.batch([
      ctx.db
        .prepare(
          "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
        )
        .bind(args.book_id, now, now),
      ctx.db
        .prepare(
          `INSERT INTO tomato_progress (book_id, item_id, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?,?,?,?,?,?,?, 'local_write', ?)
         ON CONFLICT(book_id) DO UPDATE SET chapter_order=CASE WHEN tomato_progress.synced_at >= ?9 THEN tomato_progress.chapter_order ELSE excluded.chapter_order END,chapter_title=CASE WHEN tomato_progress.synced_at >= ?9 THEN tomato_progress.chapter_title ELSE excluded.chapter_title END,item_id=excluded.item_id, paragraph_id=excluded.paragraph_id, paragraph_offset=excluded.paragraph_offset, progress_rate=excluded.progress_rate, read_timestamp_ms=excluded.read_timestamp_ms, source='local_write', synced_at=excluded.synced_at WHERE tomato_progress.synced_at < ?9 OR tomato_progress.read_timestamp_ms <= excluded.read_timestamp_ms`,
        )
        .bind(
          args.book_id,
          args.item_id,
          "",
          String(args.paragraph_id),
          args.paragraph_offset ?? 0,
          rate,
          ts,
          now,
          bindingStart(ctx),
        ),
      ctx.db
        .prepare(
          "INSERT OR IGNORE INTO tomato_read_chapters (book_id, item_id, first_seen_at) VALUES (?,?,?)",
        )
        .bind(args.book_id, args.item_id, now),
      ctx.db
        .prepare(
          "UPDATE tomato_app_state SET progress_fetched_at = ?, updated_at = ? WHERE id = 1",
        )
        .bind(now, now),
    ]);
  });
  return {
    book_id: args.book_id,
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
