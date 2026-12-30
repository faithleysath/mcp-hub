import { TomatoError } from "../errors";
import { parseChapterHtml, type ParsedChapter } from "../protocol/device";
import type { NormalizedTocItem } from "../protocol/engine-public";
import { bookWindowSec } from "../freshness/matrix";
import { saveChapterBody, syncDirectoryRows } from "../storage/library-store";
import type { LibraryBlobStore } from "../ports";

export const BATCH_FULL_MAX_CHAPTERS = 30;
export const DEFAULT_ARCHIVE_BATCHES_PER_SLICE = 6;
export const MIN_ARCHIVE_BATCHES_PER_SLICE = 4;
export const MAX_ARCHIVE_BATCHES_PER_SLICE = 8;
export const MIN_ARCHIVE_PACING_MS = 1250;
export const MAX_ARCHIVE_PACING_MS = 1500;
export const DEFAULT_ARCHIVE_PACING_MS = 1350;
export const MIN_IP_BACKOFF_MS = 30_000;
export const MAX_IP_BACKOFF_MS = 15 * 60_000;

export type ArchiveUpstream = {
  directory(bookId: string): Promise<{ items: NormalizedTocItem[]; tocMd5: string }>;
  fetchBatch155(
    bookId: string,
    itemIds: string[],
    trace?: string[],
  ): Promise<{
    topCode: number;
    httpStatus: number;
    cleanCount: number;
    items: Record<
      string,
      { text: string; puaCount: number; title: string; clean: boolean }
    >;
  }>;
  readChapter?: (
    bookId: string,
    itemId: string,
  ) => Promise<{ parsed: ParsedChapter; upstreamVersion?: string }>;
};

export function nextBackoffMs(previousErrors: number): number {
  const exp = Math.min(Math.max(previousErrors, 0), 5);
  return Math.min(
    MAX_IP_BACKOFF_MS,
    Math.max(MIN_IP_BACKOFF_MS, MIN_IP_BACKOFF_MS * 2 ** exp),
  );
}

export function advanceContiguousCursor(
  orderedRows: { chapter_order: number; item_id: string }[],
  verifiedIds: Set<string>,
  startOrder: number,
): { cursorOrder: number; lastItemId: string } {
  let lastItemId = "";
  for (const r of orderedRows) {
    if (r.chapter_order < startOrder) continue;
    if (verifiedIds.has(r.item_id)) {
      lastItemId = r.item_id;
      continue;
    }
    return { cursorOrder: r.chapter_order, lastItemId };
  }
  const lastOrder = orderedRows.length
    ? orderedRows[orderedRows.length - 1]!.chapter_order + 1
    : startOrder;
  return { cursorOrder: Math.max(startOrder, lastOrder), lastItemId };
}

export async function runArchiveSlice(
  deps: {
    db: D1Database;
    library: LibraryBlobStore;
    upstream: ArchiveUpstream;
    sleep?: (ms: number) => Promise<void>;
    clock?: () => number;
  },
  opts: { bookId?: string } = {},
): Promise<{
  ranBatches: number;
  backoffUntil: number | null;
  jobStatus: string | null;
  bookId: string | null;
  nextDelayMs: number | null;
}> {
  const clock = deps.clock ?? Date.now;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const db = deps.db;

  // Revive due cooldown jobs and persist backoff mirror.
  await db
    .prepare(
      "UPDATE tomato_archive_jobs SET status = 'queued', updated_at = ? WHERE status = 'cooldown' AND next_run_at <= ?",
    )
    .bind(clock(), clock())
    .run();

  const state = await db
    .prepare(
      "SELECT batch_backoff_until, last_batch_start_at FROM tomato_app_state WHERE id = 1",
    )
    .first<{ batch_backoff_until: number; last_batch_start_at: number }>();
  if ((state?.batch_backoff_until ?? 0) > clock()) {
    return {
      ranBatches: 0,
      backoffUntil: state!.batch_backoff_until,
      jobStatus: "cooldown",
      bookId: opts.bookId ?? null,
      nextDelayMs: Math.max(250, state!.batch_backoff_until - clock()),
    };
  }

  const jobSql = opts.bookId
    ? "SELECT * FROM tomato_archive_jobs WHERE book_id = ? AND status IN ('queued','running')"
    : "SELECT * FROM tomato_archive_jobs WHERE status IN ('queued','running') AND next_run_at <= ? ORDER BY CASE WHEN status='running' THEN 0 ELSE 1 END, created_at ASC LIMIT 1";
  const jobStmt = db.prepare(jobSql);
  const job = await (
    opts.bookId ? jobStmt.bind(opts.bookId) : jobStmt.bind(clock())
  ).first<Record<string, unknown>>();

  if (!job)
    return {
      ranBatches: 0,
      backoffUntil: null,
      jobStatus: null,
      bookId: null,
      nextDelayMs: await nextDueDelay(db, clock()),
    };

  const bookId = String(job.book_id);
  const startOrder = Number(job.start_order) || 0;
  const batchesPerSlice = Math.min(
    MAX_ARCHIVE_BATCHES_PER_SLICE,
    Math.max(
      MIN_ARCHIVE_BATCHES_PER_SLICE,
      Number(job.batches_per_slice) || DEFAULT_ARCHIVE_BATCHES_PER_SLICE,
    ),
  );
  const batchSize = Math.min(
    BATCH_FULL_MAX_CHAPTERS,
    Math.max(
      1,
      Math.min(
        BATCH_FULL_MAX_CHAPTERS,
        Number(job.batch_size) || BATCH_FULL_MAX_CHAPTERS,
      ),
    ),
  );
  const pacingMs = Math.min(
    MAX_ARCHIVE_PACING_MS,
    Math.max(
      MIN_ARCHIVE_PACING_MS,
      Number(job.pacing_ms) || DEFAULT_ARCHIVE_PACING_MS,
    ),
  );
  const sliceStart = clock();

  let book = await db
    .prepare(
      "SELECT title, chapter_count, toc_fetched_at, creation_status FROM tomato_books WHERE book_id = ?",
    )
    .bind(bookId)
    .first<{
      title: string;
      chapter_count: number | null;
      toc_fetched_at: number;
      creation_status: string;
    }>();

  const chapterCountRow = await db
    .prepare("SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ?")
    .bind(bookId)
    .first<{ n: number }>();

  if (
    !chapterCountRow?.n ||
    !book ||
    clock() - book.toc_fetched_at > bookWindowSec(book?.creation_status) * 1000
  ) {
    try {
      const dir = await deps.upstream.directory(bookId);
      await syncDirectoryRows(db, bookId, dir.items, dir.tocMd5, clock());
    } catch (e) {
      const code = e instanceof TomatoError ? e.code : "REQUEST_FAILED";
      await db
        .prepare(
          "UPDATE tomato_archive_jobs SET status = 'failed', last_error_code = ?, updated_at = ?, finished_at = ? WHERE book_id = ?",
        )
        .bind(code, clock(), clock(), bookId)
        .run();
      return {
        ranBatches: 0,
        backoffUntil: null,
        jobStatus: "failed",
        bookId,
        nextDelayMs: await nextDueDelay(db, clock()),
      };
    }
    book = await db
      .prepare(
        "SELECT title, chapter_count, toc_fetched_at, creation_status FROM tomato_books WHERE book_id = ?",
      )
      .bind(bookId)
      .first<{
        title: string;
        chapter_count: number | null;
        toc_fetched_at: number;
        creation_status: string;
      }>();
  }

  const totalChapters = Number(book?.chapter_count ?? 0);
  const endOrder =
    job.end_order !== null && job.end_order !== undefined
      ? Math.min(totalChapters, Number(job.end_order))
      : totalChapters;

  await db
    .prepare(
      "UPDATE tomato_archive_jobs SET status = 'running', total_chapters = ?, heartbeat_at = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE book_id = ?",
    )
    .bind(totalChapters, clock(), clock(), clock(), bookId)
    .run();

  let ranBatches = 0;
  let backoffUntil: number | null = null;
  let finished = false;

  for (let b = 0; b < batchesPerSlice; b++) {
    if (clock() - sliceStart > 50_000) break;
    const cur = await db
      .prepare(
        "SELECT status, cursor_order, contiguous_item_id, degraded_streak, consecutive_errors, retry_pass, build_fulltext_index FROM tomato_archive_jobs WHERE book_id = ?",
      )
      .bind(bookId)
      .first<Record<string, unknown>>();
    if (!cur || !["queued", "running"].includes(String(cur.status))) break;

    const globalBack = await db
      .prepare("SELECT batch_backoff_until FROM tomato_app_state WHERE id = 1")
      .first<{ batch_backoff_until: number }>();
    if ((globalBack?.batch_backoff_until ?? 0) > clock()) {
      backoffUntil = globalBack!.batch_backoff_until;
      break;
    }

    const cursorOrder = Number(cur.cursor_order);
    const targets = await db
      .prepare(
        `SELECT item_id, chapter_order, title, upstream_version FROM tomato_chapters
         WHERE book_id = ? AND chapter_order >= ? AND chapter_order < ?
           AND (active_r2_key IS NULL OR body_source_version != upstream_version)
         ORDER BY chapter_order ASC LIMIT ?`,
      )
      .bind(bookId, cursorOrder, endOrder, batchSize)
      .all<{
        item_id: string;
        chapter_order: number;
        title: string;
        upstream_version: string;
      }>();

    if (!targets.results.length) {
      const missing = await db
        .prepare(
          "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND chapter_order >= ? AND chapter_order < ? AND (active_r2_key IS NULL OR body_source_version != upstream_version)",
        )
        .bind(bookId, startOrder, endOrder)
        .first<{ n: number }>();
      const missingN = missing?.n ?? 0;
      if (missingN === 0) {
        await finishJob(db, bookId, "completed", null, clock());
      } else if (Number(cur.retry_pass) < 3) {
        await db
          .prepare(
            "UPDATE tomato_archive_jobs SET status = 'queued', retry_pass = retry_pass + 1, cursor_order = ?, consecutive_errors = 0, degraded_streak = 0, failed_chapters = ?, next_run_at = ?, heartbeat_at = ?, updated_at = ? WHERE book_id = ?",
          )
          .bind(
            startOrder,
            missingN,
            clock() + 60_000,
            clock(),
            clock(),
            bookId,
          )
          .run();
      } else {
        await finishJob(
          db,
          bookId,
          "partial",
          "PARTIAL_CHAPTERS_MISSING",
          clock(),
          missingN,
        );
      }
      finished = true;
      break;
    }

    // Start-to-start pacing across slices and hibernation via persistent last_batch_start_at.
    const st = await db
      .prepare("SELECT last_batch_start_at FROM tomato_app_state WHERE id = 1")
      .first<{ last_batch_start_at: number }>();
    const lastStart = Number(st?.last_batch_start_at ?? 0);
    const targetStart = lastStart + pacingMs;
    const nowMs = clock();
    if (targetStart > nowMs) await sleep(targetStart - nowMs);
    await db
      .prepare(
        "UPDATE tomato_app_state SET last_batch_start_at = ?, updated_at = ? WHERE id = 1",
      )
      .bind(clock(), clock())
      .run();

    const itemIds = targets.results.map((t) => t.item_id);
    if (itemIds.length > BATCH_FULL_MAX_CHAPTERS)
      throw new TomatoError(
        "LIMIT_EXCEEDED",
        "Archive batch exceeds 30 chapters",
      );

    let batch;
    try {
      batch = await deps.upstream.fetchBatch155(bookId, itemIds, []);
    } catch (e) {
      const code = e instanceof TomatoError ? e.code : "REQUEST_FAILED";
      if (code === "RATE_LIMITED") {
        backoffUntil = await applyCooldown(
          db,
          bookId,
          Number(cur.consecutive_errors),
          clock(),
          code,
        );
        break;
      }
      if (itemIds.length < 10) {
        batch = {
          topCode: -1,
          httpStatus: 200,
          cleanCount: 0,
          items: {} as Record<
            string,
            {
              text: string;
              puaCount: number;
              title: string;
              clean: boolean;
            }
          >,
        };
      } else {
        const streak = Number(cur.degraded_streak) + 1;
        if (streak >= 2) {
          backoffUntil = await applyCooldown(
            db,
            bookId,
            Number(cur.consecutive_errors),
            clock(),
            code,
            true,
          );
          break;
        }
        await db
          .prepare(
            "UPDATE tomato_archive_jobs SET degraded_streak = ?, last_error_code = ?, heartbeat_at = ?, updated_at = ? WHERE book_id = ?",
          )
          .bind(streak, code, clock(), clock(), bookId)
          .run();
        ranBatches++;
        continue;
      }
    }

    if (
      batch.topCode === 101003 ||
      batch.httpStatus === 429 ||
      batch.httpStatus === 412
    ) {
      backoffUntil = await applyCooldown(
        db,
        bookId,
        Number(cur.consecutive_errors),
        clock(),
        batch.topCode === 101003 ? "101003" : "HTTP_RATE",
      );
      break;
    }

    for (const t of targets.results) {
      const got = batch.items[t.item_id];
      if (!got?.clean || !got.text) continue;
      const parsed = parseChapterHtml(got.text);
      if (!parsed.valid || parsed.puaCount !== 0) continue;
      await saveChapterBody(db, deps.library, {
        bookId,
        itemId: t.item_id,
        title: t.title,
        upstreamVersion: t.upstream_version,
        sourceRoute: "155",
        parsed,
        now: clock(),
      });
    }

    // Contiguous verified cursor advance only.
    const allWindow = await db
      .prepare(
        "SELECT chapter_order, item_id, active_r2_key, upstream_version, body_source_version FROM tomato_chapters WHERE book_id = ? AND chapter_order >= ? AND chapter_order < ? ORDER BY chapter_order ASC LIMIT ?",
      )
      .bind(bookId, cursorOrder, endOrder, batchSize + 1)
      .all<{
        chapter_order: number;
        item_id: string;
        active_r2_key: string | null;
        upstream_version: string;
        body_source_version: string;
      }>();
    const okIds = new Set(
      allWindow.results
        .filter(
          (r) =>
            r.active_r2_key &&
            (r.body_source_version === r.upstream_version ||
              r.upstream_version === ""),
        )
        .map((r) => r.item_id),
    );
    const adv = advanceContiguousCursor(allWindow.results, okIds, cursorOrder);

    const cleanReturned = itemIds.filter((id) => batch.items[id]?.clean).length;
    const madeProgress = adv.cursorOrder > cursorOrder;
    // Tail pages or mostly clean batches point to missing chapters, not IP throttling.
    const chapterSpecificMiss =
      itemIds.length < 10 || cleanReturned * 2 >= itemIds.length;
    const degradedStreak = chapterSpecificMiss
      ? 0
      : cleanReturned < itemIds.length
        ? Number(cur.degraded_streak) + 1
        : 0;

    let cursorForSave = adv.cursorOrder;
    let contiguousForSave =
      adv.cursorOrder > cursorOrder && adv.lastItemId
        ? adv.lastItemId
        : String(cur.contiguous_item_id ?? "");

    if (!madeProgress && targets.results[0]) {
      const stuckCount = Number(cur.consecutive_errors) + 1;
      if (stuckCount < 2) {
        await db
          .prepare(
            "UPDATE tomato_archive_jobs SET status = 'queued', degraded_streak = 0, consecutive_errors = ?, heartbeat_at = ?, next_run_at = ?, updated_at = ? WHERE book_id = ?",
          )
          .bind(stuckCount, clock(), clock(), clock(), bookId)
          .run();
        finished = true;
        break;
      }
      const stuck = targets.results[0];
      const recovered = await trySingleChapterFallback(
        deps,
        bookId,
        stuck,
        clock(),
      );
      if (recovered === "rate") {
        backoffUntil = await applyCooldown(
          db,
          bookId,
          Number(cur.consecutive_errors),
          clock(),
          "HTTP_RATE",
        );
        break;
      }
      if (recovered) {
        okIds.add(stuck.item_id);
        const adv2 = advanceContiguousCursor(
          allWindow.results,
          okIds,
          cursorOrder,
        );
        cursorForSave = adv2.cursorOrder;
        if (adv2.lastItemId) contiguousForSave = adv2.lastItemId;
      } else {
        cursorForSave = Math.max(
          cursorOrder + 1,
          Number(stuck.chapter_order) + 1,
        );
      }
    }

    const doneRow = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND chapter_order >= ? AND chapter_order < ? AND active_r2_key IS NOT NULL",
      )
      .bind(bookId, startOrder, endOrder)
      .first<{ n: number }>();

    ranBatches++;
    await db
      .prepare(
        `UPDATE tomato_archive_jobs SET status = 'running', cursor_order = ?, contiguous_item_id = ?, completed_chapters = ?, degraded_streak = ?, consecutive_errors = 0, heartbeat_at = ?, next_run_at = ?, updated_at = ? WHERE book_id = ?`,
      )
      .bind(
        cursorForSave,
        contiguousForSave,
        doneRow?.n ?? 0,
        degradedStreak,
        clock(),
        clock(),
        clock(),
        bookId,
      )
      .run();

    if (degradedStreak >= 2) {
      backoffUntil = await applyCooldown(
        db,
        bookId,
        Number(cur.consecutive_errors),
        clock(),
        "BATCH_DEGRADED",
        true,
      );
      break;
    }
  }

  if (!finished && !backoffUntil) {
    await db
      .prepare(
        "UPDATE tomato_archive_jobs SET status = 'queued', next_run_at = ?, heartbeat_at = ?, updated_at = ? WHERE book_id = ? AND status = 'running'",
      )
      .bind(clock(), clock(), clock(), bookId)
      .run();
  }

  const finalJob = await db
    .prepare("SELECT status FROM tomato_archive_jobs WHERE book_id = ?")
    .bind(bookId)
    .first<{ status: string }>();

  const lastBatch = await db
    .prepare(
      "SELECT last_batch_start_at, batch_backoff_until FROM tomato_app_state WHERE id = 1",
    )
    .first<{ last_batch_start_at: number; batch_backoff_until: number }>();
  const pacingWait = Math.max(
    250,
    (lastBatch?.last_batch_start_at ?? 0) + pacingMs - clock(),
  );
  const backoffWait =
    lastBatch && lastBatch.batch_backoff_until > clock()
      ? Math.max(250, lastBatch.batch_backoff_until - clock())
      : null;
  const statusNow = String(finalJob?.status ?? "");
  const stillActive =
    !finished && (statusNow === "queued" || statusNow === "running");

  return {
    ranBatches,
    backoffUntil:
      (backoffUntil ?? backoffWait)
        ? (backoffUntil ?? lastBatch?.batch_backoff_until ?? null)
        : null,
    jobStatus: finalJob?.status ?? null,
    bookId,
    nextDelayMs:
      backoffWait ??
      (stillActive ? pacingWait : await nextDueDelay(db, clock())),
  };
}

async function trySingleChapterFallback(
  deps: {
    db: D1Database;
    library: LibraryBlobStore;
    upstream: ArchiveUpstream;
  },
  bookId: string,
  target: {
    item_id: string;
    title: string;
    upstream_version: string;
  },
  now: number,
): Promise<boolean | "rate"> {
  try {
    if (deps.upstream.readChapter) {
      const r = await deps.upstream.readChapter(bookId, target.item_id);
      if (
        !r.parsed.valid ||
        r.parsed.puaCount !== 0 ||
        !r.parsed.plainText.trim()
      )
        return false;
      await saveChapterBody(deps.db, deps.library, {
        bookId,
        itemId: target.item_id,
        title: target.title || "",
        upstreamVersion: target.upstream_version || r.upstreamVersion || "",
        sourceRoute: "single_fallback",
        parsed: r.parsed,
        now,
      });
      return true;
    }
    const b = await deps.upstream.fetchBatch155(bookId, [target.item_id], []);
    if (b.topCode === 101003 || b.httpStatus === 429 || b.httpStatus === 412)
      return "rate";
    const got = b.items[target.item_id];
    if (!got?.clean || !got.text) return false;
    const parsed = parseChapterHtml(got.text);
    if (!parsed.valid || parsed.puaCount !== 0) return false;
    await saveChapterBody(deps.db, deps.library, {
      bookId,
      itemId: target.item_id,
      title: target.title,
      upstreamVersion: target.upstream_version,
      sourceRoute: "155_single",
      parsed,
      now,
    });
    return true;
  } catch (e) {
    if (
      e instanceof TomatoError &&
      (e.code === "RATE_LIMITED" ||
        Number(e.opts.upstreamCode) === 101003 ||
        e.opts.httpStatus === 429 ||
        e.opts.httpStatus === 412)
    )
      return "rate";
    return false;
  }
}

async function applyCooldown(
  db: D1Database,
  bookId: string,
  prevErrors: number,
  now: number,
  errorCode: string,
  degradedOnly = false,
): Promise<number> {
  const base = degradedOnly ? MIN_IP_BACKOFF_MS : nextBackoffMs(prevErrors);
  const until = now + Math.max(MIN_IP_BACKOFF_MS, base);
  await db.batch([
    db
      .prepare(
        `UPDATE tomato_archive_jobs SET status = 'cooldown', next_run_at = ?, consecutive_errors = consecutive_errors + 1, degraded_streak = 0, last_error_code = ?, updated_at = ? WHERE book_id = ?`,
      )
      .bind(until, errorCode, now, bookId),
    db
      .prepare(
        "UPDATE tomato_app_state SET batch_backoff_until = MAX(batch_backoff_until, ?), updated_at = ? WHERE id = 1",
      )
      .bind(until, now),
  ]);
  return until;
}

async function finishJob(
  db: D1Database,
  bookId: string,
  status: string,
  errorCode: string | null,
  now: number,
  failedCount = 0,
) {
  await db
    .prepare(
      "UPDATE tomato_archive_jobs SET status = ?, last_error_code = ?, failed_chapters = ?, finished_at = ?, heartbeat_at = ?, updated_at = ? WHERE book_id = ?",
    )
    .bind(status, errorCode, failedCount, now, now, now, bookId)
    .run();
}

async function nextDueDelay(
  db: D1Database,
  now: number,
): Promise<number | null> {
  const row = await db
    .prepare(
      "SELECT MIN(next_run_at) AS next_at FROM tomato_archive_jobs WHERE status IN ('queued','running','cooldown')",
    )
    .first<{ next_at: number | null }>();
  if (!row?.next_at) return null;
  return Math.max(250, row.next_at - now);
}
