import { selectByIds } from "../../../../shared/d1";
import { TomatoError, TomatoInputError } from "../../errors";
import { FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot, runSingleflight } from "../../freshness/coordinator";
import {
  mapStatus,
  upsertBooks,
  type BookCardRow,
} from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import { cleanText, toInt } from "../parsers";
import { bindingStart, accountScope, localMeta, pickBase } from "../shared";
import type { ToolInput } from "../../tools";
import { asArray, asRecord, dig, type JsonRecord } from "../../protocol/json";
import { withActiveBinding, writeMeta } from "./shared";

type ShelfRow = {
  book_id: string;
  group_name: string;
  book_title: string;
  author_name: string;
  creation_status: string;
  serial_count: number | null;
  current_item_id: string | null;
  current_chapter_title: string | null;
  last_read_ms: number | null;
  archived_chapters: number;
};

async function readLocalShelf(
  ctx: TomatoToolContext,
  groupName: string | undefined,
  offset: number,
  limit: number,
) {
  const since = bindingStart(ctx);
  const where =
    "s.in_shelf = 1 AND s.synced_at >= ?" +
    (groupName ? " AND s.group_name = ?" : "");
  const binds = groupName ? [since, groupName] : [since];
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
       LEFT JOIN tomato_progress p ON p.book_id = s.book_id AND p.synced_at >= ?
       WHERE ${where} ORDER BY s.modify_time DESC LIMIT ? OFFSET ?`,
    )
    .bind(since, ...binds, limit, offset)
    .all<ShelfRow>();
  const countRow = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_shelf s WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const groups = await ctx.db
    .prepare(
      "SELECT DISTINCT group_name FROM tomato_shelf WHERE in_shelf = 1 AND synced_at >= ? AND group_name != '' ORDER BY group_name ASC LIMIT 50",
    )
    .bind(since)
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
  args: ToolInput<"list_shelf">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "shelf";
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  if (view === "chase") {
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: await accountScope(ctx),
      apiId: "API-170",
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { view: "chase" },
      forceRefresh: args.force_refresh ?? false,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const r = await ctx.api.usr.shelfList("chase", {});
        if (signal.aborted)
          throw new TomatoError("INTERRUPTED", "Request cancelled");
        const list = asArray(dig(r.json, "data", "data_list")).map(asRecord);

        const cards: BookCardRow[] = [];
        const rows = list
          .filter((x) => /^\d{1,24}$/.test(String(x?.book_id ?? "")))
          .map((x) => {
            const bid = String(x.book_id);
            const title = cleanText(x?.book_name ?? x?.title, 200);
            if (title)
              cards.push({
                book_id: bid,
                title,
                author: cleanText(x?.author, 100),
                cover_url: "",
                abstract: "",
                category: "",
              });
            return {
              book_id: bid,
              title,
              author: cleanText(x?.author, 100),
              ...(cleanText(x?.last_chapter_title, 200)
                ? {
                    current_chapter_title: cleanText(x.last_chapter_title, 200),
                  }
                : {}),
            };
          });
        if (cards.length)
          await withActiveBinding(ctx, async () => {
            await upsertBooks(ctx.db, cards, ctx.now(), {
              preserveExistingTitle: true,
            });
          });
        return {
          value: { rows },
          meaningful: true,
          trace: r.trace,
          lane: "user",
        };
      },
    });
    const all = snap.value.rows ?? [];
    const page = all.slice(offset, offset + limit);
    const ids = page.map((x) => String(x.book_id));
    const archMap = new Map<string, number>();
    if (ids.length) {
      const counts = await selectByIds<{ book_id: string; n: number }>(
        ctx.db,
        ids,
        {
          before:
            "SELECT book_id, COUNT(*) AS n FROM tomato_chapters WHERE active_r2_key IS NOT NULL AND book_id",
          after: " GROUP BY book_id",
        },
      );
      for (const c of counts) archMap.set(String(c.book_id), Number(c.n));
    }
    const hasMore = offset + page.length < all.length;
    return {
      view,
      total: all.length,
      items: page.map((x) => ({
        ...x,
        archived_chapters: archMap.get(String(x.book_id)) ?? 0,
      })),
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...pickBase(snap.meta),
      _trace: snap.meta.trace,
    };
  }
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
      forceRefresh: args.force_refresh ?? false,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const list: JsonRecord[] = [];
        const trace: string[] = [];
        let cursor = 0;
        for (let page = 0; page < 10; page++) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          const r = await ctx.api.usr.shelfList("history", { offset: cursor });
          trace.push(...r.trace);
          const json = asRecord(r.json);
          const data = asRecord(json.data);
          if (!Array.isArray(data?.data_list) || Number(json.code ?? 0) !== 0)
            throw new TomatoError("REQUEST_FAILED", "History upstream failed", {
              retryable: true,
              trace,
            });
          list.push(...asArray(data.data_list).map(asRecord));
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
            (x) => !Number(x?.is_delete) && Number(x?.book_type ?? 0) === 0,
          )
          .map((x) => {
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
          await withActiveBinding(ctx, async () => {
            await upsertBooks(ctx.db, cards, ctx.now(), {
              preserveExistingTitle: true,
            });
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
    const all = snap.value.rows ?? [];
    const page = all.slice(offset, offset + limit);
    const localTitles = new Map<string, string>();
    if (page.length) {
      const ids = page
        .map((x) => String(x.book_id))
        .filter((x) => /^\d+$/.test(x));
      if (ids.length) {
        const titleRows = await selectByIds<{ book_id: string; title: string }>(
          ctx.db,
          ids,
          { before: "SELECT book_id, title FROM tomato_books WHERE book_id" },
        );
        for (const row of titleRows)
          if (row.title?.trim())
            localTitles.set(String(row.book_id), row.title);
      }
    }
    const hasMore = offset + page.length < all.length;
    const archMap = new Map<string, number>();
    if (page.length) {
      const ids = page.map((x) => String(x.book_id));
      const counts = await selectByIds<{ book_id: string; n: number }>(
        ctx.db,
        ids,
        {
          before:
            "SELECT book_id, COUNT(*) AS n FROM tomato_chapters WHERE active_r2_key IS NOT NULL AND book_id",
          after: " GROUP BY book_id",
        },
      );
      for (const c of counts) archMap.set(String(c.book_id), Number(c.n));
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
    fetchedAt >= bindingStart(ctx) &&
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
        const json = asRecord(r.json);
        const shelfArr = dig(json, "data", "book_shelf_info_all");
        if (Number(json.code) !== 0 || !Array.isArray(shelfArr))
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
          .prepare(
            "SELECT book_id FROM tomato_shelf WHERE in_shelf = 1 AND synced_at >= ?",
          )
          .bind(bindingStart(ctx))
          .all<{ book_id: string }>();
        checkAborted();
        const incomingIds = new Set<string>();
        for (const x of asArray(shelfArr).map(asRecord)) {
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
        await withActiveBinding(ctx, async () => {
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
        });

        if (shouldEnrich) {
          checkAborted();
          const missing = await ctx.db
            .prepare(
              "SELECT book_id FROM tomato_books WHERE (title = '' OR author = '') AND book_id IN (SELECT book_id FROM tomato_shelf WHERE in_shelf = 1 AND synced_at >= ?) AND NOT EXISTS (SELECT 1 FROM tomato_snapshots s WHERE s.api_id = 'API-130' AND s.account_scope=? AND s.entity_id = tomato_books.book_id AND s.fetched_at > ? ) LIMIT 60",
            )
            .bind(bindingStart(ctx), scope, ctx.now() - 86_400_000)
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
              const enriched = asRecord(enr.json);
              const details = dig(enriched, "data", "detail_list");
              if (
                (enriched.code !== 0 && enriched.code !== "0") ||
                !Array.isArray(details)
              )
                continue;
              const cards: BookCardRow[] = asArray(details)
                .map(asRecord)
                .map((d) => {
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
              await withActiveBinding(ctx, async () => {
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
                      .bind(`enrich:${scope}:${book_id}`, scope, book_id, now),
                  ),
                );
              });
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
        await withActiveBinding(ctx, async () => {
          checkAborted();
          await ctx.db
            .prepare(
              "UPDATE tomato_app_state SET shelf_fetched_at = ?, updated_at = ? WHERE id = 1",
            )
            .bind(completedAt, completedAt)
            .run();
        });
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
          refreshErrorCode: "UPSTREAM_EMPTY",
          message: "上游书架为空，已保留本地副本。",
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
          refreshErrorCode: "REQUEST_FAILED",
          fetchedAtMs: fetchedAt || ctx.now(),
          message: "书架刷新失败，已返回本地副本。",
        }),
        _trace: e instanceof TomatoError ? (e.opts.trace ?? []) : [],
      };
    }
    throw e;
  }
}

export async function handleUpdateShelf(
  args: ToolInput<"update_shelf">,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (action === "move_group" && !args.group_name)
    throw new TomatoInputError("移组需提供 group_name");
  const bookIds: string[] = args.book_ids;
  const now = ctx.now();
  if (action === "add_chase" || action === "remove_chase") {
    if (!bookIds.length || bookIds.length > 5)
      throw new TomatoInputError("追更操作每次需处理 1 至 5 本书");
    const r = await ctx.api.usr.shelfWrite(action, bookIds, { now });
    return {
      action,
      book_ids: bookIds,
      updated_count: bookIds.length,
      ...writeMeta(ctx),
      _trace: r.trace,
    };
  }
  const r = await ctx.api.usr.shelfWrite(action, bookIds, {
    ...(args.group_name !== undefined ? { group_name: args.group_name } : {}),
    ...(args.group_id !== undefined ? { group_id: args.group_id } : {}),
    now,
  });
  const stmts: D1PreparedStatement[] = bookIds.map((bid) =>
    ctx.db
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '', ?, ?)",
      )
      .bind(bid, now, now),
  );
  // Partial mutations must start from column defaults for a previous binding's row.
  stmts.push(
    ctx.db
      .prepare(
        "DELETE FROM tomato_shelf WHERE synced_at < ? AND book_id IN (SELECT value FROM json_each(?))",
      )
      .bind(bindingStart(ctx), JSON.stringify(bookIds)),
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
          "UPDATE tomato_shelf SET in_shelf = 0, modify_time = ?, synced_at = ? WHERE book_id IN (SELECT value FROM json_each(?))",
        )
        .bind(now, now, JSON.stringify(bookIds)),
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
  await withActiveBinding(ctx, async () => {
    await ctx.db.batch(stmts);
  });
  return {
    action,
    book_ids: bookIds,
    ...(args.group_name ? { group_name: args.group_name } : {}),
    updated_count: bookIds.length,
    ...writeMeta(ctx),
    _trace: r.trace,
  };
}
