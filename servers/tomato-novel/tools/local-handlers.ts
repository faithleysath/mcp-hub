import { TomatoError, TomatoInputError } from "../errors";
import {
  readStoredChapter,
  removeBodyFtsForBook,
  saveChapterBody,
  FTS_SOFT_BUDGET_BYTES,
} from "../storage/library-store";
import { tokenizeForIndex } from "../search/bigram";
import { searchLibraryIndex } from "../search/query";
import type { TomatoToolContext } from "../ports";
import type { ToolArgs, ToolInput } from "../tools";
import { mapMarkRow } from "./parsers";
import { getJob, jobRowToSummary, localMeta } from "./shared";
import { handleRemotePutMark } from "./user/marks-messages";

export async function handlePutMark(
  args: ToolInput<"put_mark">,
  ctx: TomatoToolContext,
) {
  if ((args.scope ?? "local") === "remote")
    return handleRemotePutMark(args, ctx);
  const now = ctx.now();
  const action = args.action;
  if (action === "delete") {
    if (!args.mark_id) throw new TomatoInputError("mark_id is required");
    const existing = await ctx.db
      .prepare("SELECT origin FROM tomato_marks WHERE id = ?")
      .bind(args.mark_id)
      .first<{ origin: string }>();
    if (existing && existing.origin !== "local")
      throw new TomatoInputError("Only local marks can be deleted here");
    await ctx.db.batch([
      ctx.db
        .prepare(
          "UPDATE tomato_marks SET deleted_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(now, now, args.mark_id),
      ctx.db
        .prepare(
          "DELETE FROM tomato_mark_fts WHERE rowid = (SELECT seq FROM tomato_marks WHERE id = ?)",
        )
        .bind(args.mark_id),
    ]);
    return {
      action,
      mark_id: args.mark_id,
      deleted: true,
      ...localMeta(ctx, { source: "local_d1" }),
    };
  }

  const existing = args.mark_id
    ? await ctx.db
        .prepare("SELECT * FROM tomato_marks WHERE id = ?")
        .bind(args.mark_id)
        .first<Record<string, unknown>>()
    : null;
  if (existing && existing.origin !== "local")
    throw new TomatoInputError("Cannot overwrite a remote mark");

  const bookId =
    args.book_id ?? (existing?.book_id ? String(existing.book_id) : undefined);
  if (!bookId) throw new TomatoInputError("book_id is required for upsert");
  const markId = args.mark_id ?? "l:" + crypto.randomUUID().replaceAll("-", "");
  const itemId = args.item_id ?? String(existing?.item_id ?? "");
  const kind = args.kind ?? existing?.kind ?? "note";
  const quote = args.quote_text ?? String(existing?.quote_text ?? "");
  const note = args.note_text ?? String(existing?.note_text ?? "");
  const paraIdx =
    args.para_index !== undefined
      ? Number(args.para_index)
      : existing?.para_index !== null && existing?.para_index !== undefined
        ? Number(existing.para_index)
        : null;
  const tagsJson = args.tags
    ? JSON.stringify(args.tags)
    : String(existing?.tags_json ?? "[]");

  await ctx.db
    .prepare(
      `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
       VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, book_id=excluded.book_id, item_id=excluded.item_id, para_index=excluded.para_index, quote_text=excluded.quote_text, note_text=excluded.note_text, tags_json=excluded.tags_json, updated_at=excluded.updated_at, deleted_at=NULL`,
    )
    .bind(
      markId,
      kind,
      bookId,
      itemId,
      paraIdx,
      quote,
      note,
      tagsJson,
      existing?.created_at ? Number(existing.created_at) : now,
      now,
    )
    .run();

  const row = await ctx.db
    .prepare("SELECT seq FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ seq: number }>();
  if (row) {
    await ctx.db.batch([
      ctx.db
        .prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?")
        .bind(row.seq),
      ctx.db
        .prepare(
          "INSERT INTO tomato_mark_fts (rowid, quote_bi, note_bi, tags_bi) VALUES (?,?,?,?)",
        )
        .bind(
          row.seq,
          tokenizeForIndex(quote),
          tokenizeForIndex(note),
          tokenizeForIndex(JSON.parse(tagsJson).join(" ")),
        ),
    ]);
  }
  const full = await ctx.db
    .prepare("SELECT * FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<Record<string, unknown>>();
  return {
    action,
    mark_id: markId,
    deleted: false,
    ...(full ? { mark: mapMarkRow(full) } : {}),
    ...localMeta(ctx, { source: "local_d1", fetchedAtMs: now }),
  };
}

export async function handleSearchLibrary(
  args: ToolArgs<"search_library">,
  ctx: TomatoToolContext,
) {
  const r = await searchLibraryIndex({
    db: ctx.db,
    library: ctx.library,
    query: args.query,
    scope: args.scope ?? "all",
    ...(args.book_id ? { book_id: args.book_id } : {}),
    offset: args.offset ?? 0,
    limit: args.limit ?? 10,
    now: ctx.now(),
  });
  return {
    query: args.query,
    scope: args.scope ?? "all",
    ...(args.book_id ? { book_id: args.book_id } : {}),
    items: r.items,
    returned: r.items.length,
    has_more: r.has_more,
    next_offset: r.next_offset,
    ...localMeta(ctx, { degraded: r.degraded, message: r.message }),
  };
}

export async function handleGetLibraryStatus(
  args: ToolArgs<"get_library_status">,
  ctx: TomatoToolContext,
) {
  const trace: string[] = [];
  const verifiedLive = Boolean(args.verify_account && ctx.verifyAccount);
  if (verifiedLive) {
    await ctx.verifyAccount!();
  }
  const state = await ctx.db
    .prepare(
      "SELECT connected, session_status, account_id, display_name, last_verified_at FROM tomato_app_state WHERE id = 1",
    )
    .first<Record<string, unknown>>();
  const one = async (sql: string) =>
    (await ctx.db.prepare(sql).first<{ n: number }>())?.n ?? 0;
  const library = {
    total_books: await one("SELECT COUNT(*) AS n FROM tomato_books"),
    shelf_books: await one(
      "SELECT COUNT(*) AS n FROM tomato_shelf WHERE in_shelf = 1",
    ),
    archived_chapters: await one(
      "SELECT COUNT(*) AS n FROM tomato_chapters WHERE active_r2_key IS NOT NULL",
    ),
    fulltext_indexed_books: await one(
      "SELECT COUNT(*) AS n FROM tomato_books WHERE fulltext_indexed = 1",
    ),
    local_marks: await one(
      "SELECT COUNT(*) AS n FROM tomato_marks WHERE origin = 'local' AND deleted_at IS NULL",
    ),
  };
  const jobsRows = await ctx.db
    .prepare(
      "SELECT * FROM tomato_archive_jobs ORDER BY updated_at DESC LIMIT 10",
    )
    .all<Record<string, unknown>>();
  const jobs = jobsRows.results
    .map(jobRowToSummary)
    .filter((j): j is NonNullable<typeof j> => Boolean(j));

  let bookStatus;
  if (args.book_id) {
    const b = await ctx.db
      .prepare("SELECT fulltext_indexed FROM tomato_books WHERE book_id = ?")
      .bind(args.book_id)
      .first<{ fulltext_indexed: number }>();
    const totalRow = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ?")
      .bind(args.book_id)
      .first<{ n: number }>();
    const total = totalRow?.n ?? 0;
    const arch = await ctx.db
      .prepare(
        "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND active_r2_key IS NOT NULL",
      )
      .bind(args.book_id)
      .first<{ n: number }>();
    const j = await getJob(ctx.db, args.book_id);
    bookStatus = {
      book_id: args.book_id,
      total_chapters: b ? total : 0,
      archived_chapters: arch?.n ?? 0,
      fulltext_indexed: b?.fulltext_indexed === 1,
      ...(j ? { job: jobRowToSummary(j) } : {}),
    };
  }

  return {
    account: {
      connected: Number(state?.connected) === 1,
      status: String(state?.session_status ?? "unbound"),
      ...(state?.display_name
        ? { display_name: String(state.display_name) }
        : {}),
      ...(state?.account_id ? { account_id: String(state.account_id) } : {}),
      ...(state?.last_verified_at
        ? {
            verified_at: new Date(Number(state.last_verified_at)).toISOString(),
          }
        : {}),
      connect_url: "https://mcp.isok.dev/servers/tomato-novel",
    },
    library,
    jobs,
    ...(bookStatus ? { book_status: bookStatus } : {}),
    ...localMeta(
      ctx,
      verifiedLive ? { source: "upstream", lane: "user", cached: false } : {},
    ),
    _trace: trace,
  };
}

const MAX_STALE_BODY_REFRESH_PER_CALL = 60;

async function backfillBookBodyFts(
  ctx: TomatoToolContext,
  bookId: string,
  now: number,
) {
  const attempted = new Set<string>();
  let budgetStop = false;
  let staleRefreshes = 0;
  while (!budgetStop) {
    const rows = await ctx.db
      .prepare(
        "SELECT id, item_id, title, upstream_version, active_r2_key, body_indexed_bytes FROM tomato_chapters WHERE book_id = ? AND active_r2_key IS NOT NULL AND body_indexed_hash IS NULL ORDER BY chapter_order ASC LIMIT 100",
      )
      .bind(bookId)
      .all<Record<string, unknown>>();
    const pending = rows.results.filter(
      (r) => !attempted.has(String(r.item_id)),
    );
    if (!pending.length) break;
    for (const r of pending) {
      attempted.add(String(r.item_id));
      const itemId = String(r.item_id);
      const body = await readStoredChapter(
        ctx.library,
        String(r.active_r2_key),
      );
      if (!body) {
        if (
          staleRefreshes >= MAX_STALE_BODY_REFRESH_PER_CALL ||
          typeof ctx.api.pub?.readChapter !== "function"
        )
          continue;
        staleRefreshes++;
        try {
          const ch = await ctx.api.pub.readChapter(bookId, itemId);
          await saveChapterBody(ctx.db, ctx.library, {
            bookId,
            itemId,
            title: String(r.title || ch.title || ""),
            upstreamVersion: r.upstream_version
              ? String(r.upstream_version)
              : ch.upstreamVersion,
            sourceRoute: ch.route,
            parsed: ch.parsed,
            now: ctx.now(),
          });
        } catch {
          // Leave unindexed; counted in remaining below.
        }
        continue;
      }
      const tokens = tokenizeForIndex(
        body.paragraphs.map((p) => p.text).join("\n"),
      );
      const est = Math.ceil(new TextEncoder().encode(tokens).byteLength * 1.5);
      const prevBytes = Number(r.body_indexed_bytes) || 0;
      const delta = est - prevBytes;
      const state = await ctx.db
        .prepare(
          "SELECT chapter_body_fts_bytes FROM tomato_app_state WHERE id = 1",
        )
        .first<{ chapter_body_fts_bytes: number }>();
      if (
        (state?.chapter_body_fts_bytes ?? 0) + delta >
        FTS_SOFT_BUDGET_BYTES
      ) {
        budgetStop = true;
        break;
      }
      await ctx.db.batch([
        ctx.db
          .prepare("DELETE FROM tomato_chapter_body_fts WHERE rowid = ?")
          .bind(r.id),
        ctx.db
          .prepare(
            "INSERT INTO tomato_chapter_body_fts (rowid, body_bi) VALUES (?,?)",
          )
          .bind(r.id, tokens),
        ctx.db
          .prepare(
            "UPDATE tomato_chapters SET body_indexed_hash = active_content_hash, body_indexed_bytes = ? WHERE id = ?",
          )
          .bind(est, r.id),
        ctx.db
          .prepare(
            "UPDATE tomato_app_state SET chapter_body_fts_bytes = MAX(0, chapter_body_fts_bytes + ?), updated_at = ? WHERE id = 1",
          )
          .bind(delta, now),
      ]);
    }
  }
  const idxRow = await ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND body_indexed_hash IS NOT NULL",
    )
    .bind(bookId)
    .first<{ n: number }>();
  const remRow = await ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND active_r2_key IS NOT NULL AND body_indexed_hash IS NULL",
    )
    .bind(bookId)
    .first<{ n: number }>();
  return {
    indexedChapters: idxRow?.n ?? 0,
    remaining: remRow?.n ?? 0,
  };
}

export async function handleManageLibrary(
  args: ToolInput<"manage_library">,
  ctx: TomatoToolContext,
) {
  const action = String(args.action);
  const bookId = String(args.book_id);
  const now = ctx.now();

  if (action === "start_archive") {
    await ctx.db
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
      )
      .bind(bookId, now, now)
      .run();
    await ctx.db
      .prepare(
        `INSERT INTO tomato_archive_jobs (book_id, status, start_order, end_order, cursor_order, contiguous_item_id, total_chapters, completed_chapters, failed_chapters, retry_pass, build_fulltext_index, batch_size, batches_per_slice, pacing_ms, next_run_at, consecutive_errors, degraded_streak, heartbeat_at, created_at, updated_at)
         VALUES (?, 'queued', ?, ?, ?, '', 0, 0, 0, 0, ?, 30, 6, 1350, 0, 0, 0, 0, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET status='queued', start_order=excluded.start_order, end_order=excluded.end_order, cursor_order=excluded.cursor_order, contiguous_item_id='', total_chapters=0, completed_chapters=0, failed_chapters=0, retry_pass=0, build_fulltext_index=excluded.build_fulltext_index, batch_size=30, batches_per_slice=6, pacing_ms=1350, next_run_at=0, consecutive_errors=0, degraded_streak=0, heartbeat_at=0, last_error_code=NULL, started_at=NULL, finished_at=NULL, created_at=excluded.created_at, updated_at=excluded.updated_at`,
      )
      .bind(
        bookId,
        args.start_order ?? 0,
        args.end_order ?? null,
        args.start_order ?? 0,
        args.build_fulltext_index === false ? 0 : 1,
        now,
        now,
      )
      .run();
    if (args.build_fulltext_index !== false) {
      await ctx.db
        .prepare(
          "UPDATE tomato_books SET fulltext_indexed = 1 WHERE book_id = ?",
        )
        .bind(bookId)
        .run();
      await backfillBookBodyFts(ctx, bookId, now);
    }
    await ctx.wakeArchive();
    const j = await getJob(ctx.db, bookId);
    return {
      action,
      book_id: bookId,
      ...(j ? { job: jobRowToSummary(j) } : {}),
      ...localMeta(ctx, { cached: false }),
    };
  }

  let indexedChapters: number | undefined;
  let statusMessage: string | null = null;

  if (action === "pause_archive") {
    await ctx.db
      .prepare(
        "UPDATE tomato_archive_jobs SET status = 'paused', updated_at = ? WHERE book_id = ? AND status IN ('queued','running','cooldown')",
      )
      .bind(now, bookId)
      .run();
  } else if (action === "resume_archive") {
    await ctx.db
      .prepare(
        "UPDATE tomato_archive_jobs SET status = 'queued', cursor_order = CASE WHEN status IN ('partial','failed','cancelled') THEN start_order ELSE cursor_order END, contiguous_item_id = CASE WHEN status IN ('partial','failed','cancelled') THEN '' ELSE contiguous_item_id END, retry_pass = 0, consecutive_errors = 0, degraded_streak = 0, next_run_at = 0, last_error_code = NULL, finished_at = NULL, updated_at = ? WHERE book_id = ? AND status IN ('paused','cooldown','failed','partial','cancelled')",
      )
      .bind(now, bookId)
      .run();
    await ctx.wakeArchive();
  } else if (action === "cancel_archive") {
    await ctx.db
      .prepare(
        "UPDATE tomato_archive_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE book_id = ? AND status IN ('queued','running','paused','cooldown')",
      )
      .bind(now, now, bookId)
      .run();
  } else if (action === "step_archive") {
    if (!ctx.runArchiveSliceNow)
      throw new TomatoError("MAINTENANCE", "Archive runtime is unavailable");
    await ctx.runArchiveSliceNow(bookId);
  } else if (
    action === "enable_fulltext_index" ||
    action === "disable_fulltext_index"
  ) {
    const enable = action === "enable_fulltext_index";
    await ctx.db
      .prepare(
        "UPDATE tomato_books SET fulltext_indexed = ?, updated_at = ? WHERE book_id = ?",
      )
      .bind(enable ? 1 : 0, now, bookId)
      .run();
    if (!enable) {
      await ctx.db
        .prepare(
          "UPDATE tomato_archive_jobs SET build_fulltext_index = 0, updated_at = ? WHERE book_id = ?",
        )
        .bind(now, bookId)
        .run();
      await removeBodyFtsForBook(ctx.db, bookId, now);
    } else {
      const bf = await backfillBookBodyFts(ctx, bookId, now);
      indexedChapters = bf.indexedChapters;
      if (bf.remaining > 0)
        statusMessage = `${bf.remaining} chapters remain unindexed; call enable_fulltext_index again`;
    }
  } else if (action === "purge_book_bodies") {
    if (args.confirm_purge !== true)
      throw new TomatoInputError("confirm_purge must be true");
    let cursor: string | undefined;
    const allKeys: string[] = [];
    do {
      const page = await ctx.library.list(
        `tomato/chapters/${bookId}/`,
        cursor,
        1000,
      );
      allKeys.push(...page.keys);
      cursor = page.cursor;
    } while (cursor);
    for (let i = 0; i < allKeys.length; i += 100)
      await ctx.library.delete(allKeys.slice(i, i + 100));
    await removeBodyFtsForBook(ctx.db, bookId, now);
    await ctx.db.batch([
      ctx.db
        .prepare("DELETE FROM tomato_chapter_versions WHERE book_id = ?")
        .bind(bookId),
      ctx.db
        .prepare(
          "UPDATE tomato_chapters SET active_r2_key = NULL, active_content_hash = NULL, body_source_version = '', body_indexed_hash = NULL, body_indexed_bytes = 0 WHERE book_id = ?",
        )
        .bind(bookId),
      ctx.db
        .prepare(
          "UPDATE tomato_books SET fulltext_indexed = 0, updated_at = ? WHERE book_id = ?",
        )
        .bind(now, bookId),
      ctx.db
        .prepare(
          "UPDATE tomato_archive_jobs SET status = 'cancelled', cursor_order = start_order, contiguous_item_id = '', completed_chapters = 0, failed_chapters = 0, retry_pass = 0, next_run_at = 0, consecutive_errors = 0, degraded_streak = 0, heartbeat_at = 0, build_fulltext_index = 0, last_error_code = 'PURGED', finished_at = ?, updated_at = ? WHERE book_id = ?",
        )
        .bind(now, now, bookId),
    ]);
    return {
      action,
      book_id: bookId,
      purged_objects: allKeys.length,
      ...localMeta(ctx, { cached: false }),
    };
  } else throw new TomatoInputError("Unsupported action");

  const j = await getJob(ctx.db, bookId);
  return {
    action,
    book_id: bookId,
    ...(j ? { job: jobRowToSummary(j) } : {}),
    ...(indexedChapters !== undefined
      ? { indexed_chapters: indexedChapters }
      : {}),
    ...localMeta(ctx, { cached: false, message: statusMessage }),
  };
}
