import { sql } from "../../../../shared/d1";
import { TomatoError, TomatoInputError } from "../../errors";
import { FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot, runSingleflight } from "../../freshness/coordinator";
import {
  bookStatus,
  latestChapter,
  normalizeBookCard,
  upsertBooks,
  type BookCardRow,
} from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import {
  cleanText,
  toInt,
  optionalInt,
  optionalFlag,
  parseTags,
} from "../parsers";
import { bindingStart, accountScope, localMeta, pickBase } from "../shared";
import type { ToolInput } from "../../tools";
import {
  asArray,
  asRecord,
  dig,
  type JsonRecord,
  isRecord,
  isDecimalId,
  isOptText,
  expectTomatoOk,
  invalidShape,
} from "../../protocol/json";
import { withActiveBinding, writeMeta } from "./shared";

function isBook(row: unknown): row is JsonRecord {
  return (
    isRecord(row) &&
    isDecimalId(row.book_id) &&
    (isOptText(row.serial_count) || Number.isSafeInteger(row.serial_count))
  );
}
export function decodeShelf(json: unknown, trace: string[]): JsonRecord[] {
  const { data } = expectTomatoOk(json, trace);
  if (!isRecord(data) || !Array.isArray(data.book_shelf_info_all))
    invalidShape(trace);
  const seen = new Set<string>();
  for (const row of data.book_shelf_info_all) {
    if (
      !isBook(row) ||
      !isOptText(row.group_name) ||
      seen.has(String(row.book_id))
    )
      invalidShape(trace);
    seen.add(String(row.book_id));
  }
  return data.book_shelf_info_all;
}
export function decodeDetails(
  json: unknown,
  ids: string[],
  trace: string[],
): JsonRecord[] {
  const { data } = expectTomatoOk(json, trace, true);
  if (!isRecord(data) || !Array.isArray(data.detail_list)) invalidShape(trace);
  const remaining = new Set(ids);
  for (const row of data.detail_list) {
    if (!isBook(row) || !remaining.delete(String(row.book_id)))
      invalidShape(trace);
    const fields = [row.book_name, row.author_name, row.author, row.abstract];
    if (!fields.every(isOptText) || !fields.some((x) => x?.trim()))
      invalidShape(trace);
  }
  return data.detail_list;
}
type ShelfRow = {
  book_id: string;
  title: string;
  author: string;
  group_id?: string;
  group_name?: string;
  add_shelf_time?: number;
  last_operate_time?: number;
  modify_time?: number;
  synced_at?: number;
  creation_status: string;
  serial_count: number | null;
  cover_url: string;
  category: string;
  score: number | null;
  word_count: number | null;
  tags_json: string;
  latest_chapter_id: string | null;
  latest_chapter_title: string | null;
  latest_chapter_at: number | null;
  current_item_id: string | null;
  current_chapter_title: string | null;
  last_read_ms: number | null;
  chapter_order: number | null;
  progress_rate: number | null;
  archived_chapters: number;
};
const shelfColumns = sql`b.title,b.author,b.creation_status,b.chapter_count AS serial_count,b.cover_url,b.category,b.score,b.word_count,b.tags_json,b.latest_chapter_id,b.latest_chapter_title,b.latest_chapter_at,
p.item_id AS current_item_id,p.chapter_title AS current_chapter_title,p.read_timestamp_ms AS last_read_ms,p.chapter_order,p.progress_rate`;
type RemoteRow = {
  book_id: string;
  title: string;
  author: string;
  current_item_id?: string | undefined;
  current_chapter_title?: string | undefined;
  last_read_at?: string | undefined;
  latest_chapter_title?: string;
  latest_chapter_id?: string;
  latest_chapter_at?: number;
};
function shelfItem(r: ShelfRow, x?: RemoteRow, includeMeta = true) {
  const historyTime = x?.last_read_at ? Date.parse(x.last_read_at) : 0;
  const useHistory =
    !!x?.current_item_id &&
    (!r.current_item_id || historyTime > Number(r.last_read_ms));
  const current = useHistory ? x.current_item_id : r.current_item_id;
  const last = useHistory ? historyTime : r.last_read_ms;
  const chapterTitle = useHistory
    ? x.current_chapter_title
    : r.current_chapter_title;
  const readAt = last ? new Date(last).toISOString() : x?.last_read_at;
  const latest = r.latest_chapter_id || undefined;
  const latestTitle = r.latest_chapter_title || undefined;
  const at = r.latest_chapter_at || undefined;
  return {
    book_id: r.book_id,
    title: r.title || x?.title || "",
    author: r.author || x?.author || "",
    group_name: r.group_name,
    ...(includeMeta
      ? {
          group_id: r.group_id,
          add_shelf_time: r.add_shelf_time || undefined,
          last_operate_time: r.last_operate_time || undefined,
          modify_time: r.modify_time || undefined,
          synced_at: r.synced_at,
          cover_url: r.cover_url || undefined,
        }
      : {}),
    serial_count: r.serial_count ?? undefined,
    creation_status: r.creation_status || undefined,

    score: r.score ?? undefined,
    category: r.category || undefined,
    word_count: r.word_count ?? undefined,
    tags:
      r.tags_json && r.tags_json !== "[]" ? JSON.parse(r.tags_json) : undefined,
    ...(current ? { current_item_id: current } : {}),
    ...(chapterTitle ? { current_chapter_title: chapterTitle } : {}),
    ...(readAt ? { last_read_at: readAt } : {}),
    progress_rate: useHistory ? undefined : (r.progress_rate ?? undefined),
    chapter_order: useHistory ? undefined : (r.chapter_order ?? undefined),
    ...(latestTitle ? { latest_chapter_title: latestTitle } : {}),
    ...(latest ? { latest_chapter_id: latest } : {}),
    ...(at ? { latest_chapter_at: at } : {}),
    has_unread_update:
      latest && current && latest === current
        ? false
        : last && at && at > last
          ? true
          : latest && chapterTitle && latest !== current
            ? true
            : undefined,
    archived_chapters: Number(r.archived_chapters) || 0,
  };
}
async function remoteShelf(ctx: TomatoToolContext, page: RemoteRow[]) {
  if (!page.length) return [];
  const rows =
    await sql`SELECT j.value AS book_id,${shelfColumns},(SELECT COUNT(*) FROM tomato_chapters c WHERE c.book_id=j.value AND c.active_r2_key IS NOT NULL) AS archived_chapters FROM json_each(${JSON.stringify(page.map((x) => x.book_id))}) j LEFT JOIN tomato_books b ON b.book_id=j.value LEFT JOIN tomato_progress p ON p.book_id=j.value AND p.synced_at>=${bindingStart(ctx)} ORDER BY j.key`
      .prepare(ctx.db)
      .all<ShelfRow>();
  return rows.results.map((r, i) => shelfItem(r, page[i]));
}

function shelfPage(
  args: ToolInput<"list_shelf">,
  offset: number,
  limit: number,
  since: number,
  incoming?: string,
) {
  const source =
    incoming === undefined
      ? sql`tomato_shelf`
      : sql`(SELECT value->>'$.id' AS book_id,value->>'$.group' AS group_name,value->>'$.time' AS modify_time FROM json_each(${incoming}))`;
  const { group_name: groupName, query } = args;
  const titleMatch = sql`instr(lower(b.title),lower(${query ?? ""}))>0`;
  const filter = query
    ? sql` AND (${titleMatch} OR instr(lower(b.author),lower(${query}))>0 OR instr(lower(s.group_name),lower(${query}))>0 OR EXISTS (SELECT 1 FROM json_each(b.tags_json) tag WHERE tag.type='text' AND instr(lower(tag.value),lower(${query}))>0))`
    : sql``;
  const where = sql`${incoming === undefined ? sql`s.in_shelf = 1 AND s.synced_at >= ${since}` : sql`1`}${groupName ? sql` AND s.group_name = ${groupName}` : sql``}${filter}`;
  const join = query
    ? sql`LEFT JOIN tomato_books b ON b.book_id=s.book_id`
    : sql``;
  const page = sql`SELECT s.book_id FROM ${source} s ${join}
    WHERE ${where} ORDER BY ${query ? sql`CASE WHEN ${titleMatch} THEN 0 ELSE 1 END,` : sql``} s.modify_time DESC,s.book_id LIMIT ${limit} OFFSET ${offset}`;

  return { page, where, join };
}

async function readLocalShelf(
  ctx: TomatoToolContext,
  args: ToolInput<"list_shelf">,
  offset: number,
  limit: number,
) {
  const since = bindingStart(ctx);
  const { group_name: groupName, query } = args;
  const { page, where, join } = shelfPage(args, offset, limit, since);
  const [rows, groups, matches] = await ctx.db.batch<Record<string, unknown>>([
    sql`WITH page AS MATERIALIZED (SELECT book_id, row_number() OVER () AS position FROM (${page})), archived AS (
      SELECT book_id, COUNT(*) AS n FROM tomato_chapters
      WHERE active_r2_key IS NOT NULL AND book_id IN (SELECT book_id FROM page) GROUP BY book_id
    ) SELECT page.position,s.*, ${shelfColumns}, a.n AS archived_chapters
    FROM page CROSS JOIN tomato_shelf s ON s.book_id=page.book_id
    LEFT JOIN tomato_books b ON b.book_id=s.book_id
    LEFT JOIN tomato_progress p ON p.book_id=s.book_id AND p.synced_at>=${since}
    LEFT JOIN archived a ON a.book_id=s.book_id`.prepare(ctx.db),
    sql`SELECT group_name, COUNT(*) AS n FROM tomato_shelf WHERE in_shelf=1 AND synced_at>=${since} GROUP BY group_name ORDER BY group_name`.prepare(
      ctx.db,
    ),
    ...(query
      ? [
          sql`SELECT COUNT(*) AS n FROM tomato_shelf s ${join} WHERE ${where}`.prepare(
            ctx.db,
          ),
        ]
      : []),
  ]);
  const total = matches
    ? Number(matches.results[0]!.n)
    : groups!.results.reduce(
        (n, g) =>
          n + (!groupName || groupName === g.group_name ? Number(g.n) : 0),
        0,
      );
  const items = (
    rows!.results.sort(
      (a, b) => Number(a.position) - Number(b.position),
    ) as ShelfRow[]
  ).map((r) => shelfItem(r, undefined, args.include_meta ?? false));
  return {
    items,
    total,
    groups: groups!.results
      .map((g) => String(g.group_name))
      .filter(Boolean)
      .slice(0, 50),
  };
}

export async function handleListShelf(
  args: ToolInput<"list_shelf">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "shelf";
  if (args.query !== undefined && view !== "shelf")
    throw new TomatoInputError("仅 shelf 可用 query");
  const searchScope = args.query
    ? {
        search_scope:
          "仅匹配当前在架书已知的书名、作者、分组和标签；资料未补齐可能漏匹配。",
      }
    : {};
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  if ((view === "folder_detail") !== (args.folder_id !== undefined))
    throw new TomatoInputError("仅 folder_detail 需要 folder_id");
  if (
    (view === "panel_info") !== (args.book_ids !== undefined) ||
    (view !== "subscriptions" && args.tab_type !== undefined)
  )
    throw new TomatoInputError("panel_info 需要 book_ids，仅订阅接受 tab_type");
  if (
    view === "topping" ||
    view === "tabs" ||
    view === "subscriptions" ||
    view === "panel_info"
  ) {
    bindingStart(ctx);
    const sub = view === "subscriptions";
    const { json, trace } = await ctx.api.usr.shelfList(view, {
      offset,
      limit: Math.min(limit, 15),
      tab_type: args.tab_type ?? 7,
      book_ids: args.book_ids,
    });
    const data = asRecord(json.data);
    const rows = sub
      ? data.subscribe_items
      : view === "panel_info" || Array.isArray(json.data)
        ? json.data
        : view === "topping"
          ? data.topping_list
          : data.tab_list;
    if (
      !Array.isArray(rows) &&
      !(view === "topping" && data.data_version === 0)
    )
      throw new TomatoError("REQUEST_FAILED", "无法确认书架扩展列表格式", {
        trace,
      });
    const page = sub
      ? asArray(rows)
      : asArray(rows).slice(offset, offset + limit);
    const entries = page.map((v) => {
      const x = asRecord(v),
        b = asRecord(x.book_info);
      return {
        book_id: cleanText(x.book_id ?? b.book_id, 24) || undefined,
        title:
          cleanText(
            x.book_name ?? b.book_name ?? (x.tab_name || x.name || x.title),
            120,
          ) || undefined,
        tab_type: optionalInt(x.tab_type),
        item_id: cleanText(x.item_id, 24) || undefined,
        chapter_title: cleanText(x.item_title, 120) || undefined,
        update_time: optionalInt(x.update_time),
      };
    });
    if (entries.some((x) => Object.values(x).every((v) => v === undefined)))
      throw new TomatoError("REQUEST_FAILED", "无法确认书架扩展条目", {
        trace,
      });
    const more = sub
      ? optionalFlag(data.has_more) === true
      : offset + entries.length < asArray(rows).length;
    const next = optionalInt(data.next_offset) ?? offset + entries.length;
    if (more && next <= offset)
      throw new TomatoError("REQUEST_FAILED", "订阅分页未推进", { trace });
    return {
      view,
      entries,
      items: [],
      total: sub ? (optionalInt(data.total) ?? null) : asArray(rows).length,
      returned: entries.length,
      has_more: more,
      next_offset: more ? next : null,
      ...writeMeta(ctx),
      _trace: trace,
    };
  }
  if (view === "folders" || view === "folder_detail") {
    bindingStart(ctx);
    if (args.group_name)
      throw new TomatoInputError("云端文件夹与书架分组分开查询");
    const { data, trace } = await ctx.api.usr.shelfFolders(
      offset,
      args.folder_id,
    );
    const folders = view === "folders",
      raw = folders ? data.folder_list : data.book_list,
      total = optionalInt(folders ? data.folder_count : data.book_count);
    if (!Array.isArray(raw) && total !== 0)
      throw new TomatoError("REQUEST_FAILED", "无法确认云端文件夹内容", {
        trace,
      });
    const rows = asArray(raw).slice(0, Math.min(50, limit)).map(asRecord);
    const idKey = folders ? "folder_id" : "book_id";
    if (rows.some((x) => !/^\d{1,24}$/.test(String(x[idKey]))))
      throw new TomatoError("REQUEST_FAILED", "文件夹或书目缺少编号", {
        trace,
      });
    const next = offset + rows.length,
      has_more =
        rows.length > 0 &&
        (asArray(raw).length > rows.length ||
          data.has_more === true ||
          (total !== undefined && next < total));
    return {
      view,
      items: [],
      ...(folders
        ? {
            folders: rows.map((x) => ({
              folder_id: String(x.folder_id),
              name: cleanText(x.folder_name, 80) || undefined,
              book_count: optionalInt(x.book_count),
            })),
          }
        : {
            folder_books: rows.map((x) => ({
              book_id: String(x.book_id),
              title: cleanText(x.book_name, 100) || undefined,
            })),
          }),
      total: total ?? null,
      returned: rows.length,
      has_more,
      next_offset: has_more ? next : null,
      ...writeMeta(ctx),
      _trace: trace,
    };
  }
  if (view === "chase") {
    const snap = await readWithSnapshot({
      db: ctx.db,
      lane: "user",
      accountScope: await accountScope(ctx),
      apiId: "API-170",
      tier: "F5",
      windowSec: FRESHNESS_SECONDS.twoMin,
      params: { view: "chase", pv: 2 },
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
            const card = normalizeBookCard(x, ctx.now());
            if (card) cards.push(card);
            return {
              book_id: bid,
              title,
              author: cleanText(x.author, 100),
              ...latestChapter(x),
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
    const hasMore = offset + page.length < all.length;
    return {
      view,
      total: all.length,
      items: await remoteShelf(ctx, page),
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
      params: { view: "history", pv: 2 },
      forceRefresh: args.force_refresh ?? false,
      now: ctx.now(),
      nowFn: ctx.now,
      signal: ctx.signal,
      fetcher: async (signal) => {
        const list: JsonRecord[] = [];
        const trace: string[] = [];
        let cursor = 0;
        for (let page = 0; page < 100; page++) {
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
          if (!Number.isSafeInteger(next) || next <= cursor || page === 99)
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
                ...normalizeBookCard({ ...x, book_id: bid }, ctx.now()),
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
              ...latestChapter(x),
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
        await withActiveBinding(ctx, async () => {
          await ctx.db
            .prepare(
              "UPDATE tomato_app_state SET history_fetched_at=? WHERE id=1",
            )
            .bind(ctx.now())
            .run();
        });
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
    const hasMore = offset + page.length < all.length;
    return {
      view,
      total: all.length,
      items: await remoteShelf(ctx, page),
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
    const local = await readLocalShelf(ctx, args, offset, limit);
    const hasMore = offset + local.items.length < local.total;
    return {
      view,
      ...searchScope,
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
    const pageKey = shouldEnrich
      ? JSON.stringify([args.group_name, args.query, offset, limit])
      : "bare";
    const flightKey = `shelf:${scope}:${pageKey}:${args.force_refresh ? "force" : "auto"}`;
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
        const shelfArr = decodeShelf(r.json, r.trace);
        if (
          !shelfArr.length &&
          !args.force_refresh &&
          (await sql`SELECT 1 FROM tomato_shelf WHERE in_shelf=1 AND synced_at>=${bindingStart(ctx)} LIMIT 1`
            .prepare(ctx.db)
            .first())
        ) {
          return {
            emptyPreserved: true,
            trace: r.trace,
            completedAt: fetchedAt,
          };
        }

        const now = ctx.now();
        const stmts: D1PreparedStatement[] = [];
        const incoming = new Map<
          string,
          { id: string; group: string; time: number }
        >();
        for (const x of shelfArr) {
          const bid = String(x.book_id);
          incoming.set(bid, {
            id: bid,
            group: String(x.group_name ?? ""),
            time: toInt(x.modify_time ?? x.last_operate_time, 0),
          });
          const sc = Number(x?.serial_count);
          const chapterCount =
            Number.isFinite(sc) && sc > 0 ? Math.floor(sc) : null;
          const creationStatus = bookStatus(x, now) ?? "unknown";
          stmts.push(
            sql`INSERT INTO tomato_books (book_id, title, chapter_count, creation_status, created_at, updated_at)
                 VALUES (${bid}, '', ${chapterCount}, ${creationStatus}, ${now}, ${now})
                 ON CONFLICT(book_id) DO UPDATE SET
                   chapter_count = COALESCE(excluded.chapter_count, tomato_books.chapter_count),
                   creation_status = CASE WHEN excluded.creation_status != 'unknown' THEN excluded.creation_status ELSE tomato_books.creation_status END,
                   updated_at = excluded.updated_at`.prepare(ctx.db),
            sql`INSERT INTO tomato_shelf (book_id, group_id, group_name, in_shelf, add_shelf_time, last_operate_time, modify_time, synced_at)
                 VALUES (${bid},${String(x?.group_id ?? "")},${String(x?.group_name ?? "")},1,${toInt(x?.add_shelf_time, 0)},${toInt(x?.last_operate_time, 0)},${toInt(x?.modify_time ?? x?.last_operate_time, 0)},${now})
                 ON CONFLICT(book_id) DO UPDATE SET group_id=excluded.group_id, group_name=excluded.group_name, in_shelf=1, add_shelf_time=excluded.add_shelf_time, last_operate_time=excluded.last_operate_time, modify_time=excluded.modify_time, synced_at=excluded.synced_at`.prepare(
              ctx.db,
            ),
          );
        }
        const trace = [...r.trace];
        let enrich: "skipped" | "failed" | "partial" | "ok" = "skipped";
        let cards: BookCardRow[] = [];
        if (shouldEnrich) {
          const { page } = shelfPage(
            args,
            offset,
            limit,
            bindingStart(ctx),
            JSON.stringify([...incoming.values()]),
          );
          const missing = await sql`WITH page AS MATERIALIZED (${page})
            SELECT j.book_id FROM page j LEFT JOIN tomato_books b ON b.book_id=j.book_id
            WHERE (b.book_id IS NULL OR b.title='' OR b.author='') AND NOT EXISTS
            (SELECT 1 FROM tomato_snapshots s WHERE s.api_id='API-130' AND s.entity_id=j.book_id AND s.account_scope=${scope} AND s.fetched_at>${now - 86_400_000}) LIMIT 20`
            .prepare(ctx.db)
            .all<{ book_id: string }>();
          const ids = missing.results.map((x) => x.book_id);
          if (ids.length) {
            checkAborted();
            enrich = "failed";
            try {
              const enr = await ctx.api.usr.shelfList("enrich", {
                books: ids.map((book_id) => ({ book_id, item_id: "0" })),
              });
              const details = decodeDetails(enr.json, ids, enr.trace);
              trace.push(...enr.trace);
              cards = details
                .map((d) => {
                  const enrSc =
                    typeof d?.serial_count === "number" ||
                    (typeof d?.serial_count === "string" &&
                      d.serial_count.trim() !== "")
                      ? Number(d.serial_count)
                      : NaN;
                  return {
                    ...normalizeBookCard(d, now),
                    book_id: String(d?.book_id ?? ""),
                    title: cleanText(d?.book_name, 200),
                    author: cleanText(d?.author_name ?? d?.author, 100),
                    cover_url: cleanText(d?.thumb_url, 800),
                    abstract: cleanText(d?.abstract, 1500),
                    category: cleanText(d.category, 80),
                    ...(Number.isSafeInteger(enrSc) && enrSc > 0
                      ? { chapter_count: enrSc }
                      : {}),
                  };
                })
                .filter((c) => Boolean(c.title || c.author || c.abstract));

              enrich = ids.every((id) =>
                cards.some((c) => c.book_id === id && c.title && c.author),
              )
                ? "ok"
                : "partial";
            } catch (e) {
              if (e instanceof TomatoError) {
                if (e.code === "TOOL_NOT_ALLOWED") throw e;
              }
              trace.push(
                ...(e instanceof TomatoError && e.opts.trace?.length
                  ? e.opts.trace
                  : ["API-130:REQUEST_FAILED"]),
              );
            }
          }
        }
        checkAborted();
        let completedAt = now;
        await withActiveBinding(ctx, async () => {
          const currentRows = await ctx.db
            .prepare(
              "SELECT book_id FROM tomato_shelf WHERE in_shelf = 1 AND synced_at >= ?",
            )
            .bind(bindingStart(ctx))
            .all<{ book_id: string }>();
          checkAborted();
          for (let i = 0; i < stmts.length; i += 400) {
            checkAborted();
            await ctx.db.batch(stmts.slice(i, i + 400));
          }
          // Mark removals only after every upsert succeeded so a mid-sync failure cannot hide half the shelf.
          const removedIds = currentRows.results
            .map((row) => String(row.book_id))
            .filter((id) => !incoming.has(id));
          const removalStmts: D1PreparedStatement[] = [];
          for (let i = 0; i < removedIds.length; i += 50) {
            const part = removedIds.slice(i, i + 50);
            removalStmts.push(
              sql`UPDATE tomato_shelf SET in_shelf = 0, modify_time = ${now}, synced_at = ${now} WHERE book_id IN (${sql.list(part)})`.prepare(
                ctx.db,
              ),
            );
          }
          if (removalStmts.length) {
            checkAborted();
            await ctx.db.batch(removalStmts);
          }
          if (cards.length) {
            checkAborted();
            await upsertBooks(ctx.db, cards, now, {
              preserveExistingTitle: true,
            });
            checkAborted();
            await ctx.db.batch(
              cards.map(({ book_id }) =>
                sql`INSERT INTO tomato_snapshots (cache_key, lane, account_scope, api_id, tier, entity_id, payload_json, fetched_at) VALUES (${`enrich:${scope}:${book_id}`}, 'user', ${scope}, 'API-130', 'F5', ${book_id}, '{}', ${now}) ON CONFLICT(cache_key) DO UPDATE SET fetched_at = excluded.fetched_at`.prepare(
                  ctx.db,
                ),
              ),
            );
          }
          checkAborted();
          completedAt = ctx.now();
          await sql`UPDATE tomato_app_state SET shelf_fetched_at = ${completedAt}, updated_at = ${completedAt} WHERE id = 1`
            .prepare(ctx.db)
            .run();
        });
        const extras = new Map(
          asArray(shelfArr)
            .map(asRecord)
            .map((x) => [
              String(x.book_id),
              {
                asterisked: optionalFlag(x.asterisked),
                shelf_tags: x.tags == null ? undefined : parseTags(x.tags),
              },
            ]),
        );
        return { emptyPreserved: false, trace, completedAt, extras, enrich };
      },
      ctx.signal,
    );
    const local = await readLocalShelf(ctx, args, offset, limit);
    const hasMore = offset + local.items.length < local.total;
    if (syncOutcome.emptyPreserved) {
      return {
        view,
        ...searchScope,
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
      ...searchScope,
      total: local.total,
      groups: local.groups,
      items: local.items.map((item) => ({
        ...item,
        ...syncOutcome.extras?.get(item.book_id),
      })),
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
      _enrich: syncOutcome.enrich,
    };
  } catch (e) {
    if (
      e instanceof TomatoError &&
      (e.code === "TOOL_NOT_ALLOWED" ||
        (e.code === "INTERRUPTED" && ctx.signal?.aborted))
    )
      throw e;
    const local = await readLocalShelf(ctx, args, offset, limit);
    if (local.total > 0) {
      const hasMore = offset + local.items.length < local.total;
      return {
        view,
        ...searchScope,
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
    sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bid}, '', ${now}, ${now})`.prepare(
      ctx.db,
    ),
  );
  // Partial mutations must start from column defaults for a previous binding's row.
  stmts.push(
    sql`DELETE FROM tomato_shelf WHERE synced_at < ${bindingStart(ctx)} AND book_id IN (SELECT value FROM json_each(${JSON.stringify(bookIds)}))`.prepare(
      ctx.db,
    ),
  );
  if (action === "add")
    for (const bid of bookIds)
      stmts.push(
        sql`INSERT INTO tomato_shelf (book_id, in_shelf, modify_time, synced_at) VALUES (${bid}, 1, ${now}, ${now})
             ON CONFLICT(book_id) DO UPDATE SET in_shelf = 1, modify_time = excluded.modify_time, synced_at = excluded.synced_at`.prepare(
          ctx.db,
        ),
      );
  else if (action === "remove")
    stmts.push(
      sql`UPDATE tomato_shelf SET in_shelf = 0, modify_time = ${now}, synced_at = ${now} WHERE book_id IN (SELECT value FROM json_each(${JSON.stringify(bookIds)}))`.prepare(
        ctx.db,
      ),
    );
  else
    for (const bid of bookIds)
      stmts.push(
        sql`INSERT INTO tomato_shelf (book_id, group_id, group_name, in_shelf, modify_time, synced_at) VALUES (${bid},${args.group_id ?? ""},${args.group_name!},1,${now},${now})
             ON CONFLICT(book_id) DO UPDATE SET group_id=excluded.group_id, group_name=excluded.group_name, modify_time=excluded.modify_time, synced_at=excluded.synced_at`.prepare(
          ctx.db,
        ),
      );
  stmts.push(
    sql`UPDATE tomato_app_state SET shelf_fetched_at = ${now}, updated_at = ${now} WHERE id = 1`.prepare(
      ctx.db,
    ),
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
