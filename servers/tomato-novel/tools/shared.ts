import { TomatoError, TomatoInputError } from "../errors";
import { makeFreshness } from "../../../shared/contracts";
import type { BaseMeta } from "../freshness/matrix";
import {
  readStoredChapter,
  type StoredChapterJson,
} from "../storage/library-store";
import type { TomatoToolContext } from "../ports";

export type MetaExtra = {
  trace?: string[];
};

export const refreshReason = Symbol("refreshReason");
export function pickBase(m: {
  freshness: BaseMeta["freshness"];
  source: BaseMeta["source"];
  lane: BaseMeta["lane"];
  stale: boolean;
  degraded: boolean;
  message: string | null;
  refreshErrorCode?: string | null;
}) {
  return {
    [refreshReason]: m.refreshErrorCode,
    freshness: m.freshness,
    source: m.source,
    lane: m.lane,
    stale: m.stale,
    degraded: m.degraded,
    message: m.message,
  };
}

export function localMeta<S extends BaseMeta["source"] = "local_d1">(
  ctx: TomatoToolContext,
  opts: {
    windowSec?: number;
    source?: S;
    lane?: BaseMeta["lane"];
    cached?: boolean;
    stale?: boolean;
    degraded?: boolean;
    message?: string | null;
    fetchedAtMs?: number;
    refreshErrorCode?: string;
  } = {},
) {
  const now = ctx.now();
  return {
    [refreshReason]: opts.refreshErrorCode,
    freshness: makeFreshness(
      opts.windowSec ?? 0,
      opts.cached ?? true,
      new Date(opts.fetchedAtMs ?? now).toISOString(),
      now,
    ),
    source: opts.source ?? ("local_d1" as const),
    lane: opts.lane ?? "local",
    stale: opts.stale ?? false,
    degraded: opts.degraded ?? false,
    message: opts.message ?? null,
  };
}

export function bindingStart(ctx: TomatoToolContext) {
  if (ctx.account && !ctx.account.connected)
    throw new TomatoError("TOOL_NOT_ALLOWED", "Account unavailable", {
      reason: ctx.account.session_status === "expired" ? "expired" : "connect",
    });
  return ctx.account?.connected_at ?? 0;
}
export async function accountScope(ctx: TomatoToolContext): Promise<string> {
  bindingStart(ctx);
  return ctx.accountScope ?? "bound";
}

export function bookRowToCard(r: Record<string, unknown> | null) {
  const row = r ?? {};
  return {
    book_id: String(row.book_id),
    title: String(row.title ?? ""),
    author_id: String(row.author_id ?? ""),
    tags: JSON.parse(String(row.tags_json ?? "[]")),
    ...(row.latest_chapter_id
      ? { latest_chapter_id: String(row.latest_chapter_id) }
      : {}),
    ...(row.latest_chapter_title
      ? { latest_chapter_title: String(row.latest_chapter_title) }
      : {}),
    ...(row.latest_chapter_at
      ? { latest_chapter_at: Number(row.latest_chapter_at) }
      : {}),
    author: String(row.author ?? ""),
    cover_url: String(row.cover_url ?? ""),
    abstract: String(row.abstract ?? ""),
    category: String(row.category ?? ""),
    ...(row.score !== null && row.score !== undefined
      ? { score: Number(row.score) }
      : {}),
    ...(row.word_count !== null && row.word_count !== undefined
      ? { word_count: Number(row.word_count) }
      : {}),
    ...(row.chapter_count !== null && row.chapter_count !== undefined
      ? { chapter_count: Number(row.chapter_count) }
      : {}),
    creation_status: String(row.creation_status ?? "unknown"),
  };
}

export function jobRowToSummary(j: Record<string, unknown> | null | undefined) {
  if (!j) return undefined;
  return {
    book_id: String(j.book_id),
    status: String(j.status),
    start_order: Number(j.start_order) || 0,
    end_order:
      j.end_order === null || j.end_order === undefined
        ? null
        : Number(j.end_order),
    cursor_order: Number(j.cursor_order) || 0,
    contiguous_item_id: String(j.contiguous_item_id ?? ""),
    total_chapters: Number(j.total_chapters) || 0,
    completed_chapters: Number(j.completed_chapters) || 0,
    failed_chapters: Number(j.failed_chapters) || 0,
    build_fulltext_index: Number(j.build_fulltext_index) === 1,
    next_run_at: Number(j.next_run_at) || 0,
    last_error_code: j.last_error_code ? String(j.last_error_code) : null,
  };
}

export async function getJob(db: D1Database, bookId: string) {
  return db
    .prepare("SELECT * FROM tomato_archive_jobs WHERE book_id = ?")
    .bind(bookId)
    .first<Record<string, unknown>>();
}

export async function getChapterRow(db: D1Database, itemId: string) {
  return db
    .prepare("SELECT * FROM tomato_chapters WHERE item_id = ?")
    .bind(itemId)
    .first<Record<string, unknown>>();
}

export async function resolveChapter(
  db: D1Database,
  itemId?: string,
  bookId?: string,
) {
  const ch = itemId ? await getChapterRow(db, itemId) : null;
  const owner = ch?.book_id ? String(ch.book_id) : undefined;
  if (owner && bookId && owner !== bookId)
    throw new TomatoInputError(
      "item_id 不属于该 book_id，请按原书重新查 get_directory",
    );
  return { ch, bookId: owner ?? bookId };
}

export async function loadChapterFromR2(
  ctx: TomatoToolContext,
  ch: Record<string, unknown> | null,
): Promise<StoredChapterJson | null> {
  if (!ch?.active_r2_key) return null;
  return readStoredChapter(ctx.library, String(ch.active_r2_key));
}

export function sliceParagraphs(
  paras: { idx: number; text: string }[],
  offset: number,
  limit: number,
  maxChars: number,
) {
  const page: { idx: number; text: string }[] = [];
  let chars = 0;
  for (let i = offset; i < paras.length && page.length < limit; i++) {
    const p = paras[i]!;
    if (page.length > 0 && chars + p.text.length > maxChars) break;
    page.push(p);
    chars += p.text.length;
  }
  const nextOffset =
    offset + page.length < paras.length ? offset + page.length : null;
  return { page, nextOffset, hasMore: nextOffset !== null };
}
