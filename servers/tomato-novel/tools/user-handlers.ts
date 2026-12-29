import { createHash } from "node:crypto";
import { TomatoError, TomatoInputError } from "../errors";
import { FRESHNESS_SECONDS } from "../freshness/matrix";
import { readWithSnapshot, runSingleflight } from "../freshness/coordinator";
import {
  mapStatus,
  upsertBooks,
  type BookCardRow,
} from "../storage/library-store";
import { tokenizeForIndex } from "../search/bigram";
import type { TomatoToolContext } from "../ports";
import { cleanText, mapMarkRow, toInt } from "./parsers";
import {
  accountScope,
  getChapterRow,
  loadChapterFromR2,
  localMeta,
  pickBase,
} from "./shared";

function writeMeta(ctx: TomatoToolContext, lane: "user" | "local") {
  return localMeta(ctx, {
    windowSec: 0,
    source: lane === "local" ? "local_d1" : "upstream",
    lane,
    cached: false,
  });
}

export async function handlePostCommunity(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (action === "add_book_review") {
    if (!args.book_id || !args.text)
      throw new TomatoInputError("book_id and text are required");
    if (args.score !== undefined && args.score % 2 !== 0)
      throw new TomatoInputError("score must be an even number");
  } else if (action === "add_para_comment") {
    if (
      !args.book_id ||
      !args.item_id ||
      args.para_index === undefined ||
      !args.text
    )
      throw new TomatoInputError(
        "book_id, item_id, para_index and text are required",
      );
  } else if (action === "add_reply") {
    if (
      !args.item_id ||
      !args.reply_to_comment_id ||
      !args.reply_to_user_id ||
      !args.text
    )
      throw new TomatoInputError("reply target fields and text are required");
  } else if (action === "react") {
    if (!args.object_id || !args.reaction)
      throw new TomatoInputError("object_id and reaction are required");
  } else throw new TomatoInputError("Unsupported action");

  let enriched: Record<string, any> = { ...args };
  if (
    (action === "add_para_comment" || action === "add_reply") &&
    args.item_id
  ) {
    const ch = await getChapterRow(ctx.db, args.item_id);
    const bookId =
      args.book_id ?? (ch?.book_id ? String(ch.book_id) : undefined);
    const needsPara =
      args.para_content === undefined && args.para_index !== undefined;
    let paraContent = args.para_content ?? "";
    if (needsPara && ch?.active_r2_key) {
      const body = await loadChapterFromR2(ctx, ch!);
      const found = body?.paragraphs.find(
        (p) => p.idx === Number(args.para_index),
      );
      if (found) paraContent = found.text.slice(0, 500);
    }
    enriched = {
      ...enriched,
      ...(bookId ? { book_id: bookId } : {}),
      para_content: paraContent,
      item_version:
        args.item_version ??
        (ch?.upstream_version ? String(ch.upstream_version) : undefined),
    };
    if (action === "add_reply" && !bookId)
      throw new TomatoInputError(
        "book_id is required and could not be resolved from item_id",
      );
  }

  const r = await ctx.api.usr.communityWrite(action, enriched);
  if (enriched.book_id)
    await ctx.db
      .prepare("UPDATE tomato_snapshots SET stale_hint = 1 WHERE entity_id = ?")
      .bind(String(enriched.book_id))
      .run();
  return {
    action,
    ...r.data,
    ...writeMeta(ctx, "user"),
    _trace: r.trace,
  };
}

async function readLocalShelf(
  ctx: TomatoToolContext,
  groupName: string | undefined,
  offset: number,
  limit: number,
) {
  const where = groupName
    ? "s.in_shelf = 1 AND s.group_name = ?"
    : "s.in_shelf = 1";
  const binds = groupName ? [groupName, limit, offset] : [limit, offset];
  const rows = await ctx.db
    .prepare(
      `SELECT s.*, COALESCE(b.title,'') AS book_title, COALESCE(b.author,'') AS author_name,
              COALESCE(b.creation_status,'') AS creation_status,
              b.chapter_count AS serial_count,
              p.item_id AS current_item_id,
              p.chapter_title AS current_chapter_title,
              p.read_timestamp_ms AS last_read_ms,
              (SELECT COUNT(*) FROM tomato_chapters c WHERE c.book_id = s.book_id AND c.active_r2_key IS NOT NULL) AS archived_chapters
       FROM tomato_shelf s
       LEFT JOIN tomato_books b ON b.book_id = s.book_id
       LEFT JOIN tomato_progress p ON p.book_id = s.book_id
       WHERE ${where} ORDER BY s.modify_time DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds)
    .all<Record<string, any>>();
  const countRow = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_shelf s WHERE ${where}`)
    .bind(...(groupName ? [groupName] : []))
    .first<{ n: number }>();
  const groups = await ctx.db
    .prepare(
      "SELECT DISTINCT group_name FROM tomato_shelf WHERE in_shelf = 1 AND group_name != '' ORDER BY group_name ASC LIMIT 50",
    )
    .all<{ group_name: string }>();
  const items = rows.results.map((r) => ({
    book_id: String(r.book_id),
    title: String(r.book_title ?? ""),
    author: String(r.author_name ?? ""),
    group_name: String(r.group_name || ""),
    ...(r.serial_count ? { serial_count: Number(r.serial_count) } : {}),
    ...(r.creation_status
      ? { creation_status: String(r.creation_status) }
      : {}),
    ...(r.current_item_id
      ? { current_item_id: String(r.current_item_id) }
      : {}),
    ...(r.current_chapter_title
      ? { current_chapter_title: String(r.current_chapter_title) }
      : {}),
    ...(Number(r.last_read_ms) > 0
      ? { last_read_at: new Date(Number(r.last_read_ms)).toISOString() }
      : {}),
    archived_chapters: Number(r.archived_chapters) || 0,
  }));
  return {
    items,
    total: countRow?.n ?? items.length,
    groups: groups.results.map((g) => g.group_name),
  };
}

export async function handleListShelf(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "shelf";
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  if (view === "history") {
    const scope = await accountScope(ctx);
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: scope,
      apiId: "API-133",
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { view: "history" },
      forceRefresh: args.force_refresh,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const list: any[] = [];
        const trace: string[] = [];
        let cursor = 0;
        for (let page = 0; page < 10; page++) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          const r = await ctx.api.usr.shelfList("history", { offset: cursor });
          trace.push(...r.trace);
          const data = r.json?.data;
          if (
            !Array.isArray(data?.data_list) ||
            Number(r.json?.code ?? 0) !== 0
          )
            throw new TomatoError("REQUEST_FAILED", "History upstream failed", {
              retryable: true,
              trace,
            });
          list.push(...data.data_list);
          if (!Number(data.has_more)) break;
          const next = Number(data.next_offset);
          if (!Number.isSafeInteger(next) || next <= cursor || page === 9)
            throw new TomatoError(
              "REQUEST_FAILED",
              "Incomplete history pagination",
              { trace },
            );
          cursor = next;
        }
        const cards: BookCardRow[] = [];
        const rows = list
          .filter(
            (x: any) =>
              !Number(x?.is_delete) && Number(x?.book_type ?? 0) === 0,
          )
          .map((x: any) => {
            const bid = String(x?.book_id ?? x?.book_id_str ?? "");
            if (/^\d+$/.test(bid))
              cards.push({
                book_id: bid,
                title: cleanText(x?.book_name ?? x?.title, 200),
                author: cleanText(x?.author ?? x?.author_name, 100),
                cover_url: "",
                abstract: "",
                category: "",
              });
            const ts = toInt(
              x?.read_timestamp_ms ?? x?.read_timestamp ?? x?.last_read_time,
              0,
            );
            const isoTs =
              ts > 0
                ? new Date(ts < 1e12 ? ts * 1000 : ts).toISOString()
                : undefined;
            return {
              book_id: bid,
              title: cleanText(x?.book_name ?? x?.title, 200),
              author: cleanText(x?.author ?? x?.author_name, 100),
              current_item_id: x?.item_id ? String(x.item_id) : undefined,
              current_chapter_title:
                cleanText(x?.item_show_title ?? x?.chapter_title, 200) ||
                undefined,
              ...(isoTs ? { last_read_at: isoTs } : {}),
              archived_chapters: 0,
            };
          });
        if (cards.some((c) => c.title)) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          await upsertBooks(ctx.db, cards, ctx.now(), {
            preserveExistingTitle: true,
          });
        }
        const valid = rows.filter((x) => /^\d+$/.test(x.book_id));
        return {
          value: { rows: valid },
          meaningful: valid.length > 0,
          trace,
          lane: "user",
        };
      },
    });
    const all = (snap.value.rows ?? []) as any[];
    const page = all.slice(offset, offset + limit);
    const localTitles = new Map<string, string>();
    if (page.length) {
      const ids = page
        .map((x) => String(x.book_id))
        .filter((x) => /^\d+$/.test(x));
      if (ids.length) {
        const titleRows = await ctx.db
          .prepare(
            `SELECT book_id, title FROM tomato_books WHERE book_id IN (${ids.map(() => "?").join(",")})`,
          )
          .bind(...ids)
          .all<{ book_id: string; title: string }>();
        for (const row of titleRows.results)
          if (row.title?.trim())
            localTitles.set(String(row.book_id), row.title);
      }
    }
    const hasMore = offset + page.length < all.length;
    const archMap = new Map<string, number>();
    if (page.length) {
      const ids = page.map((x) => String(x.book_id));
      const counts = await ctx.db
        .prepare(
          `SELECT book_id, COUNT(*) AS n FROM tomato_chapters WHERE active_r2_key IS NOT NULL AND book_id IN (${ids.map(() => "?").join(",")}) GROUP BY book_id`,
        )
        .bind(...ids)
        .all<{ book_id: string; n: number }>();
      for (const c of counts.results)
        archMap.set(String(c.book_id), Number(c.n));
    }
    return {
      view,
      total: all.length,
      items: page.map((x) => ({
        ...x,
        ...(localTitles.get(String(x.book_id))
          ? { title: localTitles.get(String(x.book_id)) }
          : {}),
        archived_chapters: archMap.get(String(x.book_id)) ?? 0,
      })),
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...pickBase(snap.meta),
      _trace: snap.meta.trace,
    };
  }

  const state = await ctx.db
    .prepare("SELECT shelf_fetched_at FROM tomato_app_state WHERE id = 1")
    .first<{ shelf_fetched_at: number | null }>();
  const fetchedAt = state?.shelf_fetched_at ?? 0;
  if (
    fetchedAt > 0 &&
    !args.force_refresh &&
    ctx.now() - fetchedAt <= FRESHNESS_SECONDS.twoMin * 1000
  ) {
    const local = await readLocalShelf(ctx, args.group_name, offset, limit);
    const hasMore = offset + local.items.length < local.total;
    return {
      view,
      total: local.total,
      groups: local.groups,
      items: local.items,
      returned: local.items.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + local.items.length : null,
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.twoMin,
        fetchedAtMs: fetchedAt,
      }),
      _trace: [],
    };
  }

  try {
    const scope = await accountScope(ctx);
    const shouldEnrich = args.enrich !== false;
    const flightKey = `shelf:${scope}:${shouldEnrich ? "enrich" : "bare"}:${args.force_refresh ? "force" : "auto"}`;
    const syncOutcome = await runSingleflight(
      ctx.db,
      flightKey,
      async (flightSignal) => {
        const checkAborted = () => {
          if (flightSignal.aborted)
            throw new TomatoError("INTERRUPTED", "Cancelled");
        };
        checkAborted();
        const r = await ctx.api.usr.shelfList("shelf", {});
        checkAborted();
        const shelfArr = r.json?.data?.book_shelf_info_all;
        if (Number(r.json?.code) !== 0 || !Array.isArray(shelfArr))
          throw new TomatoError(
            "REQUEST_FAILED",
            "Shelf upstream returned invalid payload",
            {
              retryable: true,
              trace: r.trace,
            },
          );
        const existingLocal = await readLocalShelf(ctx, undefined, 0, 1);
        checkAborted();
        if (
          shelfArr.length === 0 &&
          existingLocal.total > 0 &&
          !args.force_refresh
        ) {
          return {
            emptyPreserved: true,
            trace: r.trace,
            completedAt: fetchedAt,
          };
        }

        const now = ctx.now();
        const stmts: D1PreparedStatement[] = [];
        const currentRows = await ctx.db
          .prepare("SELECT book_id FROM tomato_shelf WHERE in_shelf = 1")
          .all<{ book_id: string }>();
        checkAborted();
        const incomingIds = new Set<string>();
        for (const x of shelfArr) {
          const bid = String(x?.book_id ?? "");
          if (!/^\d{1,24}$/.test(bid)) continue;
          incomingIds.add(bid);
          const sc = Number(x?.serial_count);
          const chapterCount =
            Number.isFinite(sc) && sc > 0 ? Math.floor(sc) : null;
          const creationStatus = mapStatus(x?.creation_status) ?? "unknown";
          stmts.push(
            ctx.db
              .prepare(
                `INSERT INTO tomato_books (book_id, title, chapter_count, creation_status, created_at, updated_at)
                 VALUES (?, '', ?, ?, ?, ?)
                 ON CONFLICT(book_id) DO UPDATE SET
                   chapter_count = COALESCE(excluded.chapter_count, tomato_books.chapter_count),
                   creation_status = CASE WHEN excluded.creation_status != 'unknown' THEN excluded.creation_status ELSE tomato_books.creation_status END,
                   updated_at = excluded.updated_at`,
              )
              .bind(bid, chapterCount, creationStatus, now, now),
            ctx.db
              .prepare(
                `INSERT INTO tomato_shelf (book_id, group_id, group_name, in_shelf, add_shelf_time, last_operate_time, modify_time, synced_at)
                 VALUES (?,?,?,1,?,?,?,?)
                 ON CONFLICT(book_id) DO UPDATE SET group_id=excluded.group_id, group_name=excluded.group_name, in_shelf=1, add_shelf_time=excluded.add_shelf_time, last_operate_time=excluded.last_operate_time, modify_time=excluded.modify_time, synced_at=excluded.synced_at`,
              )
              .bind(
                bid,
                String(x?.group_id ?? ""),
                String(x?.group_name ?? ""),
                toInt(x?.add_shelf_time, 0),
                toInt(x?.last_operate_time, 0),
                toInt(x?.modify_time ?? x?.last_operate_time, 0),
                now,
              ),
          );
        }
        for (let i = 0; i < stmts.length; i += 400) {
          checkAborted();
          await ctx.db.batch(stmts.slice(i, i + 400));
        }
        // Mark removals only after every upsert succeeded so a mid-sync failure cannot hide half the shelf.
        const removedIds = currentRows.results
          .map((row) => String(row.book_id))
          .filter((id) => !incomingIds.has(id));
        const removalStmts: D1PreparedStatement[] = [];
        for (let i = 0; i < removedIds.length; i += 50) {
          const part = removedIds.slice(i, i + 50);
          removalStmts.push(
            ctx.db
              .prepare(
                `UPDATE tomato_shelf SET in_shelf = 0, modify_time = ?, synced_at = ? WHERE book_id IN (${part.map(() => "?").join(",")})`,
              )
              .bind(now, now, ...part),
          );
        }
        if (removalStmts.length) {
          checkAborted();
          await ctx.db.batch(removalStmts);
        }

        if (shouldEnrich) {
          checkAborted();
          const missing = await ctx.db
            .prepare(
              "SELECT book_id FROM tomato_books WHERE (title = '' OR author = '') AND book_id IN (SELECT book_id FROM tomato_shelf WHERE in_shelf = 1) AND NOT EXISTS (SELECT 1 FROM tomato_snapshots s WHERE s.api_id = 'API-130' AND s.entity_id = tomato_books.book_id AND s.fetched_at > ? ) LIMIT 60",
            )
            .bind(ctx.now() - 86_400_000)
            .all<{ book_id: string }>();
          const ids = missing.results.map((x) => x.book_id);
          for (let i = 0; i < ids.length; i += 20) {
            checkAborted();
            const batchIds = ids
              .slice(i, i + 20)
              .map((book_id) => ({ book_id, item_id: "0" }));
            try {
              const enr = await ctx.api.usr.shelfList("enrich", {
                books: batchIds,
              });
              checkAborted();
              const details = enr.json?.data?.detail_list;
              if (
                (enr.json?.code !== 0 && enr.json?.code !== "0") ||
                !Array.isArray(details)
              )
                continue;
              const cards: BookCardRow[] = details
                .map((d: any) => {
                  const enrSc =
                    typeof d?.serial_count === "number" ||
                    (typeof d?.serial_count === "string" &&
                      d.serial_count.trim() !== "")
                      ? Number(d.serial_count)
                      : NaN;
                  return {
                    book_id: String(d?.book_id ?? ""),
                    title: cleanText(d?.book_name, 200),
                    author: cleanText(d?.author_name ?? d?.author, 100),
                    cover_url: cleanText(d?.thumb_url, 800),
                    abstract: cleanText(d?.abstract, 1500),
                    category: "",
                    ...(Number.isSafeInteger(enrSc) && enrSc > 0
                      ? { chapter_count: enrSc }
                      : {}),
                  };
                })
                .filter(
                  (c) =>
                    /^\d+$/.test(c.book_id) &&
                    Boolean(c.title || c.author || c.abstract),
                );
              if (cards.length) {
                checkAborted();
                await upsertBooks(ctx.db, cards, now, {
                  preserveExistingTitle: true,
                });
              }
              checkAborted();
              await ctx.db.batch(
                batchIds.map(({ book_id }) =>
                  ctx.db
                    .prepare(
                      "INSERT INTO tomato_snapshots (cache_key, lane, account_scope, api_id, tier, entity_id, payload_json, fetched_at) VALUES (?, 'user', ?, 'API-130', 'F5', ?, '{}', ?) ON CONFLICT(cache_key) DO UPDATE SET fetched_at = excluded.fetched_at",
                    )
                    .bind(`enrich:${book_id}`, scope, book_id, now),
                ),
              );
            } catch (e) {
              if (
                e instanceof TomatoError &&
                e.code === "INTERRUPTED" &&
                flightSignal.aborted
              )
                throw e;
              // Enrichment is optional. Failed requests are not negatively cached.
            }
          }
        }

        checkAborted();
        const completedAt = ctx.now();
        await ctx.db
          .prepare(
            "UPDATE tomato_app_state SET shelf_fetched_at = ?, updated_at = ? WHERE id = 1",
          )
          .bind(completedAt, completedAt)
          .run();
        return { emptyPreserved: false, trace: r.trace, completedAt };
      },
      ctx.signal,
    );
    const local = await readLocalShelf(ctx, args.group_name, offset, limit);
    const hasMore = offset + local.items.length < local.total;
    if (syncOutcome.emptyPreserved) {
      return {
        view,
        total: local.total,
        groups: local.groups,
        items: local.items,
        returned: local.items.length,
        has_more: hasMore,
        next_offset: hasMore ? offset + local.items.length : null,
        ...localMeta(ctx, {
          windowSec: FRESHNESS_SECONDS.twoMin,
          stale: true,
          degraded: true,
          fetchedAtMs: syncOutcome.completedAt,
          message: "Upstream returned an empty shelf; preserved local mirror",
        }),
        _trace: syncOutcome.trace,
      };
    }
    return {
      view,
      total: local.total,
      groups: local.groups,
      items: local.items,
      returned: local.items.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + local.items.length : null,
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.twoMin,
        source: "local_mixed",
        lane: "user",
        cached: false,
        fetchedAtMs: syncOutcome.completedAt,
      }),
      _trace: syncOutcome.trace,
    };
  } catch (e) {
    if (
      e instanceof TomatoError &&
      (e.code === "TOOL_NOT_ALLOWED" ||
        (e.code === "INTERRUPTED" && ctx.signal?.aborted))
    )
      throw e;
    const local = await readLocalShelf(ctx, args.group_name, offset, limit);
    if (local.total > 0) {
      const hasMore = offset + local.items.length < local.total;
      return {
        view,
        total: local.total,
        groups: local.groups,
        items: local.items,
        returned: local.items.length,
        has_more: hasMore,
        next_offset: hasMore ? offset + local.items.length : null,
        ...localMeta(ctx, {
          windowSec: FRESHNESS_SECONDS.twoMin,
          stale: true,
          degraded: true,
          fetchedAtMs: fetchedAt || ctx.now(),
          message: "Shelf refresh failed; serving local shelf mirror",
        }),
        _trace: (e as any)?.opts?.trace ?? [],
      };
    }
    throw e;
  }
}

export async function handleUpdateShelf(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (action === "move_group" && !args.group_name)
    throw new TomatoInputError("group_name is required for move_group");
  const bookIds: string[] = args.book_ids;
  const now = ctx.now();
  const r = await ctx.api.usr.shelfWrite(action, bookIds, {
    group_name: args.group_name,
    group_id: args.group_id,
    now,
  });
  const stmts: D1PreparedStatement[] = bookIds.map((bid) =>
    ctx.db
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
      )
      .bind(bid, now, now),
  );
  if (action === "add")
    for (const bid of bookIds)
      stmts.push(
        ctx.db
          .prepare(
            `INSERT INTO tomato_shelf (book_id, in_shelf, modify_time, synced_at) VALUES (?, 1, ?, ?)
             ON CONFLICT(book_id) DO UPDATE SET in_shelf = 1, modify_time = excluded.modify_time, synced_at = excluded.synced_at`,
          )
          .bind(bid, now, now),
      );
  else if (action === "remove")
    stmts.push(
      ctx.db
        .prepare(
          `UPDATE tomato_shelf SET in_shelf = 0, modify_time = ?, synced_at = ? WHERE book_id IN (${bookIds.map(() => "?").join(",")})`,
        )
        .bind(now, now, ...bookIds),
    );
  else
    for (const bid of bookIds)
      stmts.push(
        ctx.db
          .prepare(
            `INSERT INTO tomato_shelf (book_id, group_id, group_name, in_shelf, modify_time, synced_at) VALUES (?,?,?,1,?,?)
             ON CONFLICT(book_id) DO UPDATE SET group_id=excluded.group_id, group_name=excluded.group_name, modify_time=excluded.modify_time, synced_at=excluded.synced_at`,
          )
          .bind(bid, args.group_id ?? "", args.group_name, now, now),
      );
  stmts.push(
    ctx.db
      .prepare(
        "UPDATE tomato_app_state SET shelf_fetched_at = ?, updated_at = ? WHERE id = 1",
      )
      .bind(now, now),
  );
  await ctx.db.batch(stmts);
  return {
    action,
    book_ids: bookIds,
    ...(args.group_name ? { group_name: args.group_name } : {}),
    updated_count: bookIds.length,
    ...writeMeta(ctx, "user"),
    _trace: r.trace,
  };
}

async function readLocalProgress(
  ctx: TomatoToolContext,
  bookId: string | undefined,
  offset: number,
  limit: number,
) {
  const where = bookId ? "WHERE p.book_id = ?" : "";
  const binds = bookId ? [bookId, limit, offset] : [limit, offset];
  const rows = await ctx.db
    .prepare(
      `SELECT p.*, COALESCE(b.title,'') AS btitle FROM tomato_progress p LEFT JOIN tomato_books b ON b.book_id = p.book_id
       ${where} ORDER BY p.read_timestamp_ms DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds)
    .all<Record<string, any>>();
  const count = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_progress p ${where}`)
    .bind(...(bookId ? [bookId] : []))
    .first<{ n: number }>();
  return { items: rows.results.map(mapProgressRow), total: count?.n ?? 0 };
}

function parseParagraphId(v: unknown): number | null {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n <= 50000 ? n : null;
}

function mapProgressRow(r: any) {
  return {
    book_id: String(r.book_id),
    ...(r.btitle || r.chapter_title
      ? { title: String(r.btitle || r.chapter_title) }
      : {}),
    item_id: String(r.item_id),
    ...(r.chapter_order !== null && r.chapter_order !== undefined
      ? { chapter_order: Number(r.chapter_order) }
      : {}),
    chapter_title: String(r.chapter_title || ""),
    paragraph_id: parseParagraphId(r.paragraph_id),
    paragraph_offset: Number(r.paragraph_offset) || 0,
    progress_rate: Number(r.progress_rate) || 0,
    read_timestamp_ms: Number(r.read_timestamp_ms) || 0,
  };
}

export async function handleGetProgress(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "all";
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  if (view === "read_chapters") {
    const bookId = args.book_id;
    if (!bookId)
      throw new TomatoError("INVALID_ARGUMENTS", "book_id is required");
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: await accountScope(ctx),
      apiId: "API-140",
      entityId: bookId,
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { book_id: bookId },
      forceRefresh: args.force_refresh,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const r = await ctx.api.usr.progressList("read_chapters", {
          book_id: bookId,
          offset: 0,
          limit: 500,
        });
        const ids = r.list.filter((x) => /^\d+$/.test(x));
        if (ids.length > 0) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          const now = ctx.now();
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
        }
        return {
          value: { ids },
          meaningful: ids.length > 0,
          trace: r.trace,
          lane: "user",
        };
      },
    });
    const ids: string[] = snap.value.ids ?? [];
    const page = ids.slice(offset, offset + limit);
    const hasMore = offset + page.length < ids.length;
    return {
      view,
      read_item_ids: page,
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...pickBase(snap.meta),
      _trace: snap.meta.trace,
    };
  }

  const filterBook = view === "book" ? args.book_id : undefined;
  if (view === "book" && !filterBook)
    throw new TomatoError("INVALID_ARGUMENTS", "book_id is required");
  const progressMessage = (count: number) =>
    view === "book" && count === 0
      ? '最近约 31 天的精确阅读进度中未查到这本书，不代表未读。可用 view="read_chapters" 查看已读章节，或用 list_shelf(view="history") 核对阅读历史。'
      : null;
  const state = await ctx.db
    .prepare("SELECT progress_fetched_at FROM tomato_app_state WHERE id = 1")
    .first<{ progress_fetched_at: number | null }>();
  const fetchedAt = state?.progress_fetched_at ?? 0;
  if (
    fetchedAt > 0 &&
    !args.force_refresh &&
    ctx.now() - fetchedAt <= FRESHNESS_SECONDS.twoMin * 1000
  ) {
    const local = await readLocalProgress(ctx, filterBook, offset, limit);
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
      _trace: [],
    };
  }
  try {
    const r = await ctx.api.usr.progressList("all", { offset: 0, limit: 500 });
    const now = ctx.now();
    const cards: BookCardRow[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (const x of r.list) {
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
      stmts.push(
        ctx.db
          .prepare(
            "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
          )
          .bind(bid, btitle, now, now),
        ctx.db
          .prepare(
            `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
             VALUES (?,?,?,?,?,?,?,?, 'upstream', ?)
             ON CONFLICT(book_id) DO UPDATE SET item_id=excluded.item_id, chapter_order=excluded.chapter_order, chapter_title=excluded.chapter_title, paragraph_id=excluded.paragraph_id, paragraph_offset=excluded.paragraph_offset, progress_rate=excluded.progress_rate, read_timestamp_ms=CASE WHEN excluded.read_timestamp_ms > 0 THEN excluded.read_timestamp_ms ELSE tomato_progress.read_timestamp_ms END, source='upstream', synced_at=excluded.synced_at`,
          )
          .bind(
            bid,
            String(x?.item_id ?? ""),
            x?.real_chapter_order !== undefined
              ? toInt(x.real_chapter_order)
              : x?.chapter_index !== undefined
                ? toInt(x.chapter_index)
                : null,
            cleanText(x?.chapter_title ?? x?.item_title, 200),
            String(x?.paragraph_id ?? ""),
            toInt(x?.paragraph_offset, 0) ||
              toInt(x?.progress_pos_info_v2?.start_element_offset, 0),
            Number(x?.progress_rate ?? x?.page_progress_rate ?? 0) || 0,
            toInt(x?.read_timestamp_ms, 0),
            now,
          ),
      );
    }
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
    const local = await readLocalProgress(ctx, filterBook, offset, limit);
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
      _trace: r.trace,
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
          fetchedAtMs: fetchedAt || ctx.now(),
          message: "Progress refresh failed; serving local progress mirror",
        }),
        _trace: (e as any)?.opts?.trace ?? [],
      };
    }
    throw e;
  }
}

export async function handlePutProgress(
  args: Record<string, any>,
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
         ON CONFLICT(book_id) DO UPDATE SET item_id=excluded.item_id, paragraph_id=excluded.paragraph_id, paragraph_offset=excluded.paragraph_offset, progress_rate=excluded.progress_rate, read_timestamp_ms=excluded.read_timestamp_ms, source='local_write', synced_at=excluded.synced_at WHERE tomato_progress.read_timestamp_ms <= excluded.read_timestamp_ms`,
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
  return {
    book_id: args.book_id,
    item_id: args.item_id,
    paragraph_id: args.paragraph_id,
    paragraph_offset: args.paragraph_offset ?? 0,
    progress_rate: rate,
    read_timestamp_ms: ts,
    synced_to_app: true,
    ...writeMeta(ctx, "user"),
    _trace: r.trace,
  };
}

async function readMarkPages(
  ctx: TomatoToolContext,
  view: "books" | "items",
  book_id?: string,
) {
  const trace: string[] = [];
  const list: any[] = [];
  let next_id = "0";
  for (let page = 0; page < 10; page++) {
    const r = await ctx.api.usr.marksRemote(view, {
      offset: list.length,
      limit: 100,
      ...(book_id ? { book_id, next_id } : {}),
    });
    trace.push(...r.trace);
    const d = r.json?.data;
    const rows =
      view === "books"
        ? d?.personal_bookmark_data
        : (d?.bookmark_data ?? d?.data_list ?? d?.list ?? d);
    if (Number(r.json?.code ?? 0) !== 0 || !Array.isArray(rows))
      throw new TomatoError("REQUEST_FAILED", "Invalid marks page", { trace });
    list.push(...rows);
    if (
      !(d.has_more == null ? rows.length === 100 : Boolean(Number(d.has_more)))
    )
      return { list, trace };
    if (!rows.length) break;
    next_id = String(d.next_id ?? "0");
  }
  throw new TomatoError("REQUEST_FAILED", "Incomplete marks pagination", {
    trace,
  });
}

export async function handleListMarks(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "items";
  const origin = args.origin ?? "all";
  const kind = args.kind ?? "all";
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  let syncTrace: string[] = [];
  let degraded = false;
  let message: string | null = null;

  if (origin !== "local") {
    try {
      if (view === "books") {
        const snap = await readWithSnapshot({
          db: ctx.db,
          lane: "user",
          accountScope: await accountScope(ctx),
          apiId: "API-144",
          tier: "F5",
          windowSec: FRESHNESS_SECONDS.tenMin,
          params: { view: "books" },
          forceRefresh: args.force_refresh,
          now: ctx.now(),
          nowFn: ctx.now,
          signal: ctx.signal,
          fetcher: async () => {
            const r = await readMarkPages(ctx, "books");
            const list = r.list;
            const books = (Array.isArray(list) ? list : [])
              .map((row: any) => ({
                book_id: String(row?.data?.book_id ?? ""),
                title: cleanText(row?.data?.book_name, 200),
                remote_highlights: toInt(row?.underline_num, 0),
                remote_bookmarks: toInt(row?.bookmark_num, 0),
              }))
              .filter((x: any) => /^\d+$/.test(x.book_id));
            return {
              value: { books },
              meaningful: books.length > 0,
              trace: r.trace,
              lane: "user",
            };
          },
        });
        syncTrace = snap.meta.trace;
        const remoteBooks: any[] = snap.value.books ?? [];
        const merged = await mergeMarkedBooks(ctx, remoteBooks, origin);
        const page = merged.slice(offset, offset + limit);
        const hasMore = offset + page.length < merged.length;
        return {
          view,
          books: page,
          returned: page.length,
          has_more: hasMore,
          next_offset: hasMore ? offset + page.length : null,
          ...pickBase(snap.meta),
          _trace: syncTrace,
        };
      }
      if (args.book_id) {
        const snap = await readWithSnapshot({
          db: ctx.db,
          lane: "user",
          accountScope: await accountScope(ctx),
          apiId: "API-145",
          entityId: args.book_id,
          tier: "F5",
          windowSec: FRESHNESS_SECONDS.tenMin,
          forceRefresh: args.force_refresh,
          params: { view: "items", book_id: args.book_id },
          now: ctx.now(),
          nowFn: ctx.now,
          signal: ctx.signal,
          fetcher: async (signal) => {
            const r = await readMarkPages(ctx, "items", args.book_id);
            const list = r.list;
            if (Array.isArray(list) && list.length) {
              if (signal.aborted)
                throw new TomatoError("INTERRUPTED", "Request cancelled");
              await upsertRemoteMarks(ctx.db, args.book_id, list, ctx.now());
            }
            return {
              value: { count: Array.isArray(list) ? list.length : 0 },
              meaningful: Array.isArray(list) && list.length > 0,
              trace: r.trace,
              lane: "user",
            };
          },
        });
        syncTrace = snap.meta.trace;
        if (snap.meta.stale && snap.meta.degraded) {
          degraded = true;
          message = snap.meta.message;
        }
      }
    } catch (e) {
      if (
        e instanceof TomatoError &&
        e.code === "INTERRUPTED" &&
        ctx.signal?.aborted
      )
        throw e;
      if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") {
        if (origin === "remote") throw e;
        message = "Account not connected; showing local marks only";
      } else if (origin === "remote") {
        degraded = true;
        message = "Remote marks refresh failed; serving stored mirror";
      } else {
        degraded = true;
        message = "Remote marks refresh failed; serving merged local data";
      }
      syncTrace = (e as any)?.opts?.trace ?? [];
    }
  }

  if (view === "books") {
    const merged = await mergeMarkedBooks(ctx, [], origin);
    const page = merged.slice(offset, offset + limit);
    const hasMore = offset + page.length < merged.length;
    return {
      view,
      books: page,
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...localMeta(ctx, {
        source: "local_d1",
        degraded,
        message,
      }),
      _trace: syncTrace,
    };
  }

  const originSql =
    origin === "all"
      ? "1=1"
      : origin === "remote"
        ? "origin = 'remote'"
        : "origin = 'local'";
  const kindSql = kind === "all" ? "1=1" : "kind = ?";
  const binds: (string | number)[] = [];
  if (kind !== "all") binds.push(kind);
  let extraWhere = "";
  if (args.book_id) {
    extraWhere = " AND book_id = ?";
    binds.push(args.book_id);
  }
  const whereClause = `${originSql} AND ${kindSql} AND deleted_at IS NULL${extraWhere}`;
  const countRow = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_marks WHERE ${whereClause}`)
    .bind(...binds)
    .first<{ n: number }>();
  const rows = await ctx.db
    .prepare(
      `SELECT * FROM tomato_marks WHERE ${whereClause} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<Record<string, any>>();
  const items = rows.results.map(mapMarkRow);
  const total = countRow?.n ?? items.length;
  const hasMore = offset + items.length < total;

  return {
    view,
    items,
    returned: items.length,
    has_more: hasMore,
    next_offset: hasMore ? offset + items.length : null,
    ...localMeta(ctx, {
      source: "local_mixed",
      lane: syncTrace.length ? "mixed" : "local",
      degraded,
      message,
    }),
    _trace: syncTrace,
  };
}

async function mergeMarkedBooks(
  ctx: TomatoToolContext,
  remoteBooks: any[],
  origin: string,
) {
  const rows = await ctx.db
    .prepare(
      `SELECT m.book_id, COALESCE(MAX(b.title), '') AS title,
         SUM(CASE WHEN m.origin='remote' AND m.kind='highlight' THEN 1 ELSE 0 END) AS rh,
         SUM(CASE WHEN m.origin='remote' AND m.kind='bookmark' THEN 1 ELSE 0 END) AS rb,
         SUM(CASE WHEN m.origin='local' AND m.kind='note' THEN 1 ELSE 0 END) AS ln,
         SUM(CASE WHEN m.origin='local' AND m.kind='bookmark' THEN 1 ELSE 0 END) AS lb
       FROM tomato_marks m LEFT JOIN tomato_books b ON b.book_id = m.book_id
       WHERE m.deleted_at IS NULL GROUP BY m.book_id`,
    )
    .all<Record<string, any>>();
  const map = new Map<string, Record<string, any>>();
  for (const r of rows.results) map.set(String(r.book_id), r);
  const remoteIds = new Set<string>();
  for (const b of remoteBooks) {
    remoteIds.add(String(b.book_id));
    const prev = map.get(String(b.book_id));
    map.set(String(b.book_id), {
      book_id: String(b.book_id),
      title: b.title || String(prev?.title ?? ""),
      rh: Math.max(Number(b.remote_highlights) || 0, Number(prev?.rh) || 0),
      rb: Math.max(Number(b.remote_bookmarks) || 0, Number(prev?.rb) || 0),
      ln: Number(prev?.ln) || 0,
      lb: Number(prev?.lb) || 0,
    });
  }
  return [...map.values()]
    .filter((r) => {
      const localN = Number(r.ln) + Number(r.lb);
      if (origin === "local") return localN > 0;
      if (origin === "remote")
        return remoteIds.size
          ? remoteIds.has(String(r.book_id))
          : Number(r.rh) > 0 || Number(r.rb) > 0;
      return true;
    })
    .sort((a, b) => String(a.book_id).localeCompare(String(b.book_id)))
    .map((b) => ({
      book_id: String(b.book_id),
      title: String(b.title ?? ""),
      remote_highlights: Number(b.rh) || 0,
      remote_bookmarks: Number(b.rb) || 0,
      local_notes: Number(b.ln) || 0,
      local_bookmarks: Number(b.lb) || 0,
    }));
}

async function upsertRemoteMarks(
  db: D1Database,
  bookId: string,
  list: any[],
  now: number,
) {
  const stmts: D1PreparedStatement[] = [];
  for (const x of list) {
    const quote = cleanText(x?.para_content ?? x?.content ?? x?.text, 2000);
    const note = cleanText(x?.note ?? x?.note_text ?? x?.comment, 2000);
    if (!quote && !note) continue;
    const externalId = String(x?.bookmark_id ?? x?.id ?? "");
    const kind = note
      ? "note"
      : Number(x?.bookmark_form_type) === 1
        ? "bookmark"
        : "highlight";
    const pid = createHash("sha256")
      .update(
        `${bookId}:${externalId || `${x?.item_id}:${x?.para_index}:${quote}`}`,
      )
      .digest("hex")
      .slice(0, 32);
    const id = "r:" + pid;
    const paraIdx =
      x?.para_index !== undefined && Number.isFinite(Number(x.para_index))
        ? Number(x.para_index)
        : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
           VALUES (?, 'remote', ?, ?, ?, ?, ?, ?, '[]', ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, quote_text=excluded.quote_text, note_text=excluded.note_text, para_index=excluded.para_index, updated_at=excluded.updated_at, deleted_at=NULL`,
        )
        .bind(
          id,
          kind,
          bookId,
          String(x?.item_id ?? ""),
          paraIdx,
          quote,
          note,
          now,
          now,
        ),
    );
  }
  for (let i = 0; i < stmts.length; i += 40)
    await db.batch(stmts.slice(i, i + 40));
  const ids = list.length
    ? await db
        .prepare(
          `SELECT seq, quote_text, note_text FROM tomato_marks WHERE origin = 'remote' AND book_id = ? AND updated_at >= ?`,
        )
        .bind(bookId, now - 5000)
        .all<{ seq: number; quote_text: string; note_text: string }>()
    : { results: [] };
  const fts: D1PreparedStatement[] = [];
  for (const r of ids.results) {
    fts.push(
      db.prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?").bind(r.seq),
      db
        .prepare(
          "INSERT INTO tomato_mark_fts (rowid, quote_bi, note_bi, tags_bi) VALUES (?,?,?,?)",
        )
        .bind(
          r.seq,
          tokenizeForIndex(r.quote_text),
          tokenizeForIndex(r.note_text),
          "",
        ),
    );
  }
  for (let i = 0; i < fts.length; i += 40) await db.batch(fts.slice(i, i + 40));
}
