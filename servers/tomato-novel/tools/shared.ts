import { makeFreshness } from "../../../shared/contracts";
import type { BaseMeta } from "../freshness/matrix";
import {
  readStoredChapter,
  type BookCardRow,
  type StoredChapterJson,
} from "../storage/library-store";
import type { TomatoToolContext } from "../ports";

export type MetaExtra = {
  trace?: string[];
};

export function pickBase(m: {
  freshness: BaseMeta["freshness"];
  source: BaseMeta["source"];
  lane: BaseMeta["lane"];
  stale: boolean;
  degraded: boolean;
  message: string | null;
}): BaseMeta {
  return {
    freshness: m.freshness,
    source: m.source,
    lane: m.lane,
    stale: m.stale,
    degraded: m.degraded,
    message: m.message,
  };
}

export function localMeta(
  ctx: TomatoToolContext,
  opts: {
    windowSec?: number;
    source?: BaseMeta["source"];
    lane?: BaseMeta["lane"];
    cached?: boolean;
    stale?: boolean;
    degraded?: boolean;
    message?: string | null;
    fetchedAtMs?: number;
  } = {},
): BaseMeta {
  const now = ctx.now();
  return {
    freshness: makeFreshness(
      opts.windowSec ?? 0,
      opts.cached ?? true,
      new Date(opts.fetchedAtMs ?? now).toISOString(),
      now,
    ),
    source: opts.source ?? "local_d1",
    lane: opts.lane ?? "local",
    stale: opts.stale ?? false,
    degraded: opts.degraded ?? false,
    message: opts.message ?? null,
  };
}

export async function accountScope(ctx: TomatoToolContext): Promise<string> {
  const row = await ctx.db
    .prepare("SELECT account_id FROM tomato_app_state WHERE id = 1")
    .first<{ account_id: string | null }>();
  return row?.account_id || "bound";
}

export function bookRowToCard(r: any): Record<string, any> {
  return {
    book_id: String(r.book_id),
    title: String(r.title ?? ""),
    author: String(r.author ?? ""),
    cover_url: String(r.cover_url ?? ""),
    abstract: String(r.abstract ?? ""),
    category: String(r.category ?? ""),
    ...(r.score !== null && r.score !== undefined
      ? { score: Number(r.score) }
      : {}),
    ...(r.word_count !== null && r.word_count !== undefined
      ? { word_count: Number(r.word_count) }
      : {}),
    ...(r.chapter_count !== null && r.chapter_count !== undefined
      ? { chapter_count: Number(r.chapter_count) }
      : {}),
    creation_status: String(r.creation_status ?? "unknown"),
  };
}

export function jobRowToSummary(j: Record<string, any> | null | undefined) {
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
    .first<Record<string, any>>();
}

export async function getChapterRow(db: D1Database, itemId: string) {
  return db
    .prepare("SELECT * FROM tomato_chapters WHERE item_id = ?")
    .bind(itemId)
    .first<Record<string, any>>();
}

export async function loadChapterFromR2(
  ctx: TomatoToolContext,
  ch: Record<string, any>,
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

export function toBookCardInput(c: BookCardRow) {
  return c;
}
