import { selectByIds } from "../../../shared/d1";
import { createHash } from "node:crypto";
import { TomatoError, TomatoInputError } from "../errors";
import { FRESHNESS_SECONDS } from "../freshness/matrix";
import { readWithSnapshot, runSingleflight } from "../freshness/coordinator";
import {
  mapStatus,
  saveChapterBody,
  upsertBooks,
  type BookCardRow,
} from "../storage/library-store";
import { tokenizeForIndex } from "../search/bigram";
import type { TomatoToolContext } from "../ports";
import {
  cleanText,
  mapMarkRow,
  parseMessageItems,
  parseUnreadSummary,
  toInt,
} from "./parsers";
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
  } else if (action === "delete_comment") {
    if (!args.book_id || !args.comment_id)
      throw new TomatoInputError("删除评论需同时提供 book_id 与 comment_id");
  } else if (action === "delete_reply") {
    if (!args.book_id || !args.parent_comment_id || !args.reply_id)
      throw new TomatoInputError(
        "删除回复需同时提供 book_id、parent_comment_id 与 reply_id",
      );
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
  if (r.data.ok !== true)
    throw new TomatoError(
      "INVALID_RESPONSE",
      "Invalid community write response",
    );
  if (enriched.book_id)
    await ctx.db
      .prepare("UPDATE tomato_snapshots SET stale_hint = 1 WHERE entity_id = ?")
      .bind(String(enriched.book_id))
      .run();
  return {
    action,
    ...r.data,
    ok: true as const,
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
  if (view === "chase") {
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: await accountScope(ctx),
      apiId: "API-170",
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { view: "chase" },
      forceRefresh: args.force_refresh,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const r = await ctx.api.usr.shelfList("chase", {});
        if (signal.aborted)
          throw new TomatoError("INTERRUPTED", "Request cancelled");
        const raw = r.json?.data?.data_list;
        const list = Array.isArray(raw) ? raw : [];
        const cards: BookCardRow[] = [];
        const rows = list
          .filter((x: any) => /^\d{1,24}$/.test(String(x?.book_id ?? "")))
          .map((x: any) => {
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
          await upsertBooks(ctx.db, cards, ctx.now(), {
            preserveExistingTitle: true,
          });
        return {
          value: { rows },
          meaningful: true,
          trace: r.trace,
          lane: "user",
        };
      },
    });
    const all = (snap.value.rows ?? []) as any[];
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
          refreshErrorCode: "UPSTREAM_EMPTY",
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
          refreshErrorCode: "REQUEST_FAILED",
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
  if (action === "add_chase" || action === "remove_chase") {
    if (!bookIds.length || bookIds.length > 5)
      throw new TomatoInputError("追更操作每次需处理 1 至 5 本书");
    const r = await ctx.api.usr.shelfWrite(action, bookIds, { now });
    return {
      action,
      book_ids: bookIds,
      updated_count: bookIds.length,
      ...writeMeta(ctx, "user"),
      _trace: r.trace,
    };
  }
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

function progressTsMs(x: any): number {
  const ms = toInt(x?.read_timestamp_ms, 0);
  if (ms > 0) return ms;
  const sec = toInt(x?.read_timestamp, 0);
  return sec > 0 ? sec * 1000 : 0;
}

const PROGRESS_UPSERT_SQL = `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
VALUES (?,?,?,?,?,?,?,?, 'upstream', ?)
ON CONFLICT(book_id) DO UPDATE SET
  item_id=excluded.item_id,
  chapter_order=excluded.chapter_order,
  chapter_title=excluded.chapter_title,
  paragraph_id=CASE WHEN excluded.paragraph_id != '' THEN excluded.paragraph_id WHEN excluded.item_id = tomato_progress.item_id THEN tomato_progress.paragraph_id ELSE '' END,
  paragraph_offset=CASE WHEN excluded.paragraph_id != '' THEN excluded.paragraph_offset WHEN excluded.item_id = tomato_progress.item_id THEN tomato_progress.paragraph_offset ELSE 0 END,
  progress_rate=excluded.progress_rate,
  read_timestamp_ms=excluded.read_timestamp_ms,
  source=CASE WHEN excluded.paragraph_id != '' OR excluded.item_id != tomato_progress.item_id OR tomato_progress.read_timestamp_ms < excluded.read_timestamp_ms THEN 'upstream' ELSE tomato_progress.source END,
  synced_at=excluded.synced_at
WHERE excluded.read_timestamp_ms > tomato_progress.read_timestamp_ms OR (excluded.read_timestamp_ms = tomato_progress.read_timestamp_ms AND (NULLIF(excluded.paragraph_id, '') IS NOT NULL OR NULLIF(tomato_progress.paragraph_id, '') IS NULL))`;

function mapProgressRow(r: any) {
  const paragraphId = parseParagraphId(r.paragraph_id);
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
  const rec = r.list.find((x: any) => String(x?.book_id ?? "") === bookId);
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
      ),
  ]);
  return r.trace;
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
    if (!bookId) throw new TomatoInputError("book_id is required");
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
    throw new TomatoInputError("book_id is required");
  const progressMessage = (count: number) =>
    view === "book" && count === 0
      ? '近期列表与单书补查均未查到这本书的进度，不代表未读。可用 view="read_chapters" 查看已读章节。'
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
                  toInt(x?.progress_pos_info_v2?.start_element_offset, 0)
              : 0,
            Number(x?.progress_rate ?? x?.page_progress_rate ?? 0) || 0,
            progressTsMs(x),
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

function isPositiveInt64Id(v: unknown): boolean {
  if (typeof v !== "string" && typeof v !== "number") return false;
  const s = String(v);
  if (!/^[1-9]\d{0,18}$/.test(s)) return false;
  try {
    return BigInt(s) <= 9223372036854775807n;
  } catch {
    return false;
  }
}

async function readMarkPages(
  ctx: TomatoToolContext,
  view: "books" | "items",
  book_id?: string,
) {
  const trace: string[] = [];
  const list: any[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page++) {
    const r = await ctx.api.usr.marksRemote(view, {
      offset,
      limit: 100,
      ...(book_id ? { book_id } : {}),
    });
    trace.push(...r.trace);
    const d = r.json?.data;
    if (view === "books") {
      const rows = d?.personal_bookmark_data;
      if (Number(r.json?.code ?? 0) !== 0 || !Array.isArray(rows))
        throw new TomatoError("REQUEST_FAILED", "Invalid marks page", {
          trace,
        });
      list.push(...rows);
      const hasMore =
        d.has_more == null ? rows.length === 100 : Boolean(Number(d.has_more));
      if (!hasMore) return { list, trace };
      if (!rows.length) break;
      offset = list.length;
      continue;
    }
    const rows = d?.bookmark_data;
    if (
      (r.json?.code !== 0 && r.json?.code !== "0") ||
      !Array.isArray(rows) ||
      typeof d?.has_more !== "boolean"
    )
      throw new TomatoError("REQUEST_FAILED", "Invalid marks page", { trace });
    if (
      rows.some(
        (x: any) =>
          !isPositiveInt64Id(x?.bookmark_id) ||
          !/^\d{1,24}$/.test(String(x?.item_id ?? "")) ||
          (book_id !== undefined &&
            String(x?.book_id ?? "") !== String(book_id)),
      )
    )
      throw new TomatoError("REQUEST_FAILED", "Invalid marks row identity", {
        trace,
      });
    list.push(...rows);
    if (d.has_more === false) return { list, trace };
    if (!rows.length) break;
    const nextOffset =
      d.next_offset !== undefined && d.next_offset !== null
        ? toInt(d.next_offset, -1)
        : offset + rows.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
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
            if (signal.aborted)
              throw new TomatoError("INTERRUPTED", "Request cancelled");
            const now = ctx.now();
            if (list.length)
              await upsertRemoteMarks(ctx.db, args.book_id, list, now);
            await reconcileRemoteMarks(ctx.db, args.book_id, list, now);
            return {
              value: { count: list.length },
              meaningful: true,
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

export function remoteMarkLocalId(bookId: string, externalId: string): string {
  const pid = createHash("sha256")
    .update(`${bookId}:${externalId}`)
    .digest("hex")
    .slice(0, 32);
  return "r:" + pid;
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
    const note = cleanText(
      x?.notes ?? x?.note ?? x?.note_text ?? x?.comment,
      500,
    );
    const id = remoteMarkLocalId(bookId, String(x.bookmark_id));
    const kind =
      Number(x?.bookmark_form_type) === 3 || note
        ? "note"
        : Number(x?.bookmark_form_type) === 1
          ? "bookmark"
          : "highlight";
    const rawPara = x?.para_index ?? x?.line_pos?.start_para_index;
    const paraIdx =
      rawPara !== undefined &&
      rawPara !== null &&
      Number.isFinite(Number(rawPara))
        ? Number(rawPara)
        : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
           VALUES (?, 'remote', ?, ?, ?, ?, ?, ?, '[]', ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, item_id=excluded.item_id, quote_text=excluded.quote_text, note_text=excluded.note_text, para_index=excluded.para_index, updated_at=excluded.updated_at, deleted_at=NULL`,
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
  const ids = stmts.length
    ? await db
        .prepare(
          `SELECT seq, quote_text, note_text FROM tomato_marks WHERE origin = 'remote' AND book_id = ? AND updated_at = ?`,
        )
        .bind(bookId, now)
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

async function reconcileRemoteMarks(
  db: D1Database,
  bookId: string,
  list: any[],
  now: number,
) {
  const incomingIds = new Set<string>();
  for (const x of list)
    incomingIds.add(remoteMarkLocalId(bookId, String(x.bookmark_id)));
  const existing = await db
    .prepare(
      "SELECT id, seq FROM tomato_marks WHERE origin = 'remote' AND book_id = ? AND deleted_at IS NULL",
    )
    .bind(bookId)
    .all<{ id: string; seq: number }>();
  const stmts: D1PreparedStatement[] = [];
  for (const row of existing.results) {
    if (incomingIds.has(row.id)) continue;
    stmts.push(
      db
        .prepare(
          "UPDATE tomato_marks SET deleted_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(now, now, row.id),
      db.prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?").bind(row.seq),
    );
  }
  for (let i = 0; i < stmts.length; i += 40)
    await db.batch(stmts.slice(i, i + 40));
}

async function loadParagraphsForRemoteMark(
  ctx: TomatoToolContext,
  bookId: string,
  itemId: string,
): Promise<{
  paragraphs: { idx: number; text: string }[];
  version: string;
  trace: string[];
}> {
  const ch = await getChapterRow(ctx.db, itemId);
  if (ch?.book_id && String(ch.book_id) !== bookId)
    throw new TomatoInputError("章节不属于指定 book_id，请核对书籍与章节编号");

  let expectedVersion = ch?.upstream_version ? String(ch.upstream_version) : "";
  if (!ch) {
    const info = await ctx.api.pub.itemInfo([itemId], bookId);
    const infoRow = Array.isArray(info.data) ? info.data[0] : undefined;
    if (!infoRow?.book_id || String(infoRow.book_id) !== bookId)
      throw new TomatoInputError(
        "无法确认章节归属指定 book_id，拒绝创建远端标注",
      );
    if (infoRow.version) expectedVersion = String(infoRow.version);
  }

  const versionChanged = Boolean(
    ch?.active_r2_key &&
    ch.upstream_version &&
    ch.body_source_version !== ch.upstream_version,
  );
  if (ch?.active_r2_key && !versionChanged) {
    const body = await loadChapterFromR2(ctx, ch);
    if (body?.paragraphs?.length) {
      const version = String(
        ch.body_source_version ||
          ch.upstream_version ||
          body.upstream_version ||
          expectedVersion,
      );
      if (!version)
        throw new TomatoError(
          "REQUEST_FAILED",
          "Chapter version unknown; refusing remote mark",
          { retryable: false },
        );
      return { paragraphs: body.paragraphs, version, trace: [] };
    }
  }

  const r = await ctx.api.pub.readChapter(bookId, itemId);
  if (
    expectedVersion &&
    r.upstreamVersion &&
    String(r.upstreamVersion) !== expectedVersion
  )
    throw new TomatoError(
      "REQUEST_FAILED",
      "Chapter version mismatch after refresh; refusing remote mark",
      { retryable: false, trace: r.trace },
    );
  const bodyVersion = String(r.upstreamVersion || expectedVersion || "");
  if (!bodyVersion)
    throw new TomatoError(
      "REQUEST_FAILED",
      "Chapter version unknown; refusing remote mark",
      { retryable: false, trace: r.trace },
    );
  await saveChapterBody(ctx.db, ctx.library, {
    bookId,
    itemId,
    title: ch?.title ? String(ch.title) : r.title,
    upstreamVersion: bodyVersion,
    sourceRoute: r.route,
    parsed: r.parsed,
    now: ctx.now(),
  });
  return {
    paragraphs: r.parsed.paragraphs,
    version: bodyVersion,
    trace: r.trace,
  };
}

export async function handleRemotePutMark(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (action === "delete") {
    if (!args.mark_id) throw new TomatoInputError("删除远端标注需填写 mark_id");
    const local = await ctx.db
      .prepare("SELECT * FROM tomato_marks WHERE id = ?")
      .bind(args.mark_id)
      .first<Record<string, any>>();
    if (!local || local.origin !== "remote")
      throw new TomatoInputError(
        '未找到该远端标注镜像，请先用 list_marks(view="items", origin="remote") 查询后再删除',
      );
    const bookId = String(local.book_id);
    const now = ctx.now();
    const remote = await readMarkPages(ctx, "items", bookId);
    const match = remote.list.find((row: any) => {
      if (!isPositiveInt64Id(row.bookmark_id)) return false;
      const ext = String(row.bookmark_id);
      if (remoteMarkLocalId(bookId, ext) !== args.mark_id) return false;
      if (String(row.book_id ?? "") !== bookId) return false;
      const rowItem = String(row.item_id ?? "");
      return rowItem !== "" && rowItem === String(local.item_id ?? "");
    });
    if (!match)
      throw new TomatoInputError(
        '云端未找到与编号、书籍、章节完全匹配的远端标注，本地镜像已保留；请先用 list_marks(view="items", origin="remote", force_refresh=true) 强刷核对',
      );

    const bookmarkId = String(match.bookmark_id);
    const delR = await ctx.api.usr.marksRemote("delete", {
      bookmark_ids: [bookmarkId],
    });
    const trace = [...remote.trace, ...delR.trace];
    const dcRaw = delR.json?.data?.del_count;
    const dc = Number(dcRaw);
    if (
      dcRaw === undefined ||
      dcRaw === null ||
      dcRaw === "" ||
      !Number.isInteger(dc) ||
      dc !== 1
    )
      throw new TomatoError(
        "REQUEST_FAILED",
        "Remote mark delete count unconfirmed; local mirror kept",
        { retryable: false, trace },
      );
    await ctx.db.batch([
      ctx.db
        .prepare(
          "UPDATE tomato_marks SET deleted_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(now, now, String(args.mark_id)),
      ctx.db
        .prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?")
        .bind(Number(local.seq)),
    ]);
    return {
      action,
      mark_id: String(args.mark_id),
      deleted: true,
      ...writeMeta(ctx, "user"),
      _trace: trace,
    };
  }

  if (action !== "upsert")
    throw new TomatoInputError("远端标注仅支持 upsert 或 delete");
  if (args.mark_id)
    throw new TomatoInputError(
      "远端标注仅支持新建，不支持按编号覆盖；如需修改请先删除再新建",
    );
  if (Array.isArray(args.tags) && args.tags.length)
    throw new TomatoInputError("远端标注不支持 tags 标签，请去掉 tags 后重试");

  const kind = String(args.kind ?? "note");
  const noteText = String(args.note_text ?? "").trim();
  const quoteText = String(args.quote_text ?? "").trim();
  if (kind === "note") {
    if (!noteText) throw new TomatoInputError("远端笔记需填写非空 note_text");
    if (Array.from(noteText).length > 500)
      throw new TomatoInputError("远端笔记内容过长，请精简至 500 字以内");
  } else if (noteText) {
    throw new TomatoInputError(
      "note_text 仅用于 kind 为 note 的远端笔记，划线与书签请勿携带",
    );
  }
  if (Array.from(quoteText).length > 2000)
    throw new TomatoInputError("摘录原文过长");

  let itemId = args.item_id ? String(args.item_id) : "";
  let bookId = args.book_id ? String(args.book_id) : "";
  if (itemId && !bookId) {
    const ch = await getChapterRow(ctx.db, itemId);
    if (ch?.book_id) bookId = String(ch.book_id);
  }
  if (!bookId || !itemId)
    throw new TomatoInputError("远端新建标注需同时提供 book_id 和 item_id");

  const loaded = await loadParagraphsForRemoteMark(ctx, bookId, itemId);
  let target: { idx: number; text: string } | undefined;
  if (args.para_index !== undefined) {
    target = loaded.paragraphs.find((p) => p.idx === Number(args.para_index));
    if (!target)
      throw new TomatoInputError(
        "para_index 不在该章正文中，请先用 get_chapter 核对段落号",
      );
  } else if (quoteText) {
    const hits = loaded.paragraphs.filter((p) => p.text.includes(quoteText));
    if (!hits[0])
      throw new TomatoInputError("quote_text 未在该章正文中匹配到原文");
    if (hits.length > 1)
      throw new TomatoInputError(
        "quote_text 命中多个段落，请补充 para_index 消歧",
      );
    target = hits[0];
  } else {
    throw new TomatoInputError("远端新建标注需填写 para_index 或 quote_text");
  }

  const runes = Array.from(target.text);
  let paraContent = "";
  let startWord = 0;
  let endWord = 0;
  if (quoteText) {
    const uIdx = target.text.indexOf(quoteText);
    if (uIdx < 0)
      throw new TomatoInputError(
        "quote_text 不在指定 para_index 段落正文中，请核对原文",
      );
    startWord = Array.from(target.text.slice(0, uIdx)).length;
    paraContent = quoteText;
    endWord = startWord + Array.from(quoteText).length;
  } else {
    if (!runes.length)
      throw new TomatoInputError("目标段落为空，无法创建远端标注");
    paraContent = runes.slice(0, 30).join("");
    startWord = 0;
    endWord = Array.from(paraContent).length;
  }

  const pIdx = target.idx;
  const formMap: Record<string, number> = {
    bookmark: 1,
    highlight: 2,
    note: 3,
  };
  const entry: Record<string, any> = {
    book_id: bookId,
    item_id: itemId,
    bookmark_id: 0,
    hot_line_id: 0,
    bookmark_type: 1,
    bookmark_form_type: formMap[kind] ?? 2,
    line_type: 0,
    is_public: false,
    item_version: loaded.version,
    modify_time: ctx.now(),
    para_content: paraContent,
    line_pos: {
      start_para_index: pIdx,
      end_para_index: pIdx,
      start_word_pos: startWord,
      end_word_pos: endWord,
      start_media_index: 0,
      end_media_index: 0,
    },
    position_info_v2: {
      start_container_index: pIdx,
      start_element_index: 0,
      start_element_offset: startWord,
      end_container_index: pIdx,
      end_element_index: 0,
      end_element_offset: endWord,
      order_info_v2: {
        start_element_order: pIdx + 1,
        end_element_order: pIdx + 1,
      },
    },
  };
  if (kind === "note") entry.notes = noteText;

  const addR = await ctx.api.usr.marksRemote("add", {
    entries: [entry],
  });
  const echo = Array.isArray(addR.json?.data?.bookmark_data)
    ? addR.json.data.bookmark_data[0]
    : null;
  const bookmarkId =
    echo?.bookmark_id !== undefined && echo?.bookmark_id !== null
      ? String(echo.bookmark_id)
      : "";
  if (
    !echo ||
    !isPositiveInt64Id(echo.bookmark_id) ||
    (echo.book_id !== undefined && String(echo.book_id) !== bookId)
  )
    throw new TomatoError(
      "REQUEST_FAILED",
      "Remote mark write result unconfirmed; verify remote marks before retry",
      { retryable: false, trace: addR.trace },
    );

  const now = ctx.now();
  await upsertRemoteMarks(ctx.db, bookId, [echo], now);
  const markId = remoteMarkLocalId(bookId, bookmarkId);
  const full = await ctx.db
    .prepare("SELECT * FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<Record<string, any>>();
  return {
    action,
    mark_id: markId,
    deleted: false,
    ...(full ? { mark: mapMarkRow(full) } : {}),
    ...writeMeta(ctx, "user"),
    _trace: [...loaded.trace, ...addR.trace],
  };
}

export async function handleListMessages(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const view = String(args.view ?? "summary");
  const limit = args.limit ?? 20;
  if (view === "summary") {
    const r = await ctx.api.usr.messages("summary", {
      force_refresh: Boolean(args.force_refresh),
    });
    return {
      view,
      unread: parseUnreadSummary(r.json),
      returned: 0,
      has_more: false,
      next_cursor: null,
      ...writeMeta(ctx, "user"),
      _trace: r.trace,
    };
  }
  if (view === "notifications") {
    const rawCursor = String(args.cursor ?? "");
    const inputOffset = /^\d+$/.test(rawCursor)
      ? Math.min(100000, Number(rawCursor))
      : 0;
    const r = await ctx.api.usr.messages("notifications", {
      offset: inputOffset,
      limit,
    });
    const parsed = parseMessageItems("notifications", r.json);
    const nextOffset = inputOffset + parsed.items.length;
    const nextCursor =
      parsed.rawHasMore && parsed.items.length > 0 ? String(nextOffset) : null;
    return {
      view,
      items: parsed.items,
      returned: parsed.items.length,
      has_more: nextCursor !== null,
      next_cursor: nextCursor,
      ...writeMeta(ctx, "user"),
      _trace: r.trace,
    };
  }
  if (view === "comments" || view === "topics" || view === "likes") {
    const inputCursor = String(args.cursor ?? "");
    const r = await ctx.api.usr.messages(view, {
      cursor: inputCursor,
      limit,
    });
    const parsed = parseMessageItems(view, r.json);
    const nextCursor =
      parsed.rawHasMore &&
      parsed.items.length > 0 &&
      parsed.nextRawCursor &&
      parsed.nextRawCursor !== inputCursor
        ? parsed.nextRawCursor
        : null;
    return {
      view,
      items: parsed.items,
      returned: parsed.items.length,
      has_more: nextCursor !== null,
      next_cursor: nextCursor,
      ...writeMeta(ctx, "user"),
      _trace: r.trace,
    };
  }
  throw new TomatoInputError("Unsupported view for list_messages");
}
