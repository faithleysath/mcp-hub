import { sql, selectByIds } from "../../../../shared/d1";
import { jsonBytes } from "../../../../shared/search-budget";
import { TomatoError, TomatoInputError } from "../../errors";
import { bookWindowSec, FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot } from "../../freshness/coordinator";
import { parseChapterHtml } from "../../protocol/device";
import {
  asArray,
  asRecord,
  bool,
  dig,
  num,
  optNum,
  optStr,
  str,
} from "../../protocol/json";
import {
  readStoredChapter,
  saveChapterBody,
  syncDirectoryRows,
  upsertBooks,
} from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import {
  bookCards,
  detailBook,
  detailFields,
  parseAuthorData,
  parseCategories,
  parseComments,
  optionalFlag,
  optionalInt,
  parseHighlights,
  parseHotTerms,
  parseParaCounts,
  parseSearchBooks,
  parseSuggestions,
  parseTopics,
  parseMallChannels,
  parseTags,
  rawCommunityListLength,
  toInt,
  cleanText,
} from "../parsers";
import {
  accountScope,
  bookRowToCard,
  resolveChapter,
  loadChapterFromR2,
  localMeta,
  pickBase,
  sliceParagraphs,
} from "../shared";
import type { ToolInput } from "../../tools";

type BookRow = {
  book_id: string;
  title: string | null;
  author_id: string | null;
  tags_json: string | null;
  creation_status: string | null;
  detail_fetched_at: number | null;
  toc_fetched_at: number | null;
  [key: string]: string | number | null;
};

function requireId(v: string | undefined, label: string): string {
  if (!v) throw new TomatoInputError(`${label} 不能为空`);
  return v;
}

export async function handleGetBook(
  args: ToolInput<"get_book">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "detail";
  if (view === "resolve_link") {
    if (!args.url) throw new TomatoInputError("url 不能为空");
    const r = await ctx.api.pub.resolveLink(args.url);
    return {
      view,
      resolved: {
        book_id: r.book_id,
        ...(r.item_id ? { item_id: r.item_id } : {}),
        canonical_url: r.canonical_url,
      },
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.year,
        source: r.live ? "upstream" : "local_d1",
        lane: r.live ? "public" : "local",
        cached: !r.live,
      }),
      _trace: r.trace,
    };
  }
  if (view === "detail") {
    const bookId = requireId(args.book_id, "book_id");
    const load = () =>
      sql`SELECT b.*,s.payload_json,h.in_shelf FROM tomato_books b
      LEFT JOIN tomato_snapshots s ON s.cache_key='detail:'||b.book_id AND s.fetched_at=b.detail_fetched_at
      LEFT JOIN tomato_shelf h ON h.book_id=b.book_id AND h.synced_at>=${
        ctx.account && !ctx.account.connected
          ? Number.MAX_SAFE_INTEGER
          : (ctx.account?.connected_at ?? 0)
      }
      WHERE b.book_id=${bookId}`
        .prepare(ctx.db)
        .first<BookRow>();
    const local = await load();
    const card = (row: BookRow) => ({
      ...bookRowToCard(row),
      ...JSON.parse(String(row.payload_json ?? "{}")),
      ...(row.in_shelf != null ? { in_bookshelf: row.in_shelf === 1 } : {}),
    });
    const windowSec = bookWindowSec(local?.creation_status ?? undefined);
    if (
      local &&
      local.title &&
      !args.force_refresh &&
      Number(local.detail_fetched_at) > 0 &&
      ctx.now() - Number(local.detail_fetched_at) <= windowSec * 1000
    ) {
      return {
        view,
        book: card(local),
        ...localMeta(ctx, {
          windowSec,
          fetchedAtMs: Number(local.detail_fetched_at),
        }),
        _trace: [],
      };
    }
    try {
      const r = await ctx.api.pub.bookDetail(bookId);
      const data = asRecord(r.data);
      const now = ctx.now();
      await upsertBooks(ctx.db, [detailBook(bookId, data, now)], now, {
        fullDetail: true,
      });
      await sql`INSERT INTO tomato_snapshots(cache_key,lane,api_id,tier,entity_id,payload_json,fetched_at) VALUES(${"detail:" + bookId},'public','API-088','F2',${bookId},${JSON.stringify(detailFields(data))},${now}) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json,fetched_at=excluded.fetched_at`
        .prepare(ctx.db)
        .run();
      const row = await load();
      if (!row) throw new TomatoError("REQUEST_FAILED", "Book unavailable");
      return {
        view,
        book: card(row),
        ...localMeta(ctx, {
          windowSec: bookWindowSec(row?.creation_status ?? undefined),
          source: "upstream",
          lane: "public",
          cached: false,
        }),
        _trace: r.trace,
      };
    } catch (e) {
      if (local?.title) {
        return {
          view,
          book: card(local),
          ...localMeta(ctx, {
            windowSec,
            stale: true,
            degraded: true,
            refreshErrorCode: "REQUEST_FAILED",
            fetchedAtMs: Number(local.detail_fetched_at) || ctx.now(),
            message: "书籍详情刷新失败，已返回本地资料。",
          }),
          _trace: (e as { opts?: { trace?: string[] } })?.opts?.trace ?? [],
        };
      }
      throw e;
    }
  }

  const apiIdMap: Record<string, string> = {
    related: "API-094",
    author: "API-096",
    share: "API-098",
    short_url: "API-099",
    urge: "API-100",
    short_story: "API-102",
  };
  const windowMap: Record<string, number> = {
    related: FRESHNESS_SECONDS.day,
    author: FRESHNESS_SECONDS.day,
    share: FRESHNESS_SECONDS.day,
    short_url: FRESHNESS_SECONDS.day,
    urge: FRESHNESS_SECONDS.halfHour,
    short_story: FRESHNESS_SECONDS.halfHour,
  };
  if (!apiIdMap[view])
    throw new TomatoError("INVALID_ARGUMENTS", "Unsupported view");

  if (["related", "share", "urge"].includes(view))
    requireId(args.book_id, "book_id");
  if (view === "author" && !args.author_id && !args.book_id)
    throw new TomatoInputError("作者视图需提供 author_id 或 book_id");
  if (view === "short_story") requireId(args.post_id, "post_id");
  let shortUrlTarget: string | undefined;
  if (view === "short_url") {
    if (args.url) {
      shortUrlTarget = String(args.url);
      assertWapShareUrl(shortUrlTarget);
    } else requireId(args.book_id, "book_id");
  }

  const preTrace: string[] = [];
  let authorId = args.author_id;
  if (view === "author" && !authorId && args.book_id) {
    const localBook = await ctx.db
      .prepare("SELECT author_id FROM tomato_books WHERE book_id = ?")
      .bind(args.book_id)
      .first<{ author_id: string | null }>();
    if (localBook?.author_id) authorId = String(localBook.author_id);
    else {
      const d = await ctx.api.pub.bookDetail(args.book_id);
      authorId = String(asRecord(d.data).author_id || "");
      preTrace.push(...d.trace);
    }
    if (/^\d+$/.test(authorId)) authorId = `2_${authorId}`;
  }
  if (view === "author" && !authorId)
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "Could not resolve author_id for book",
    );
  let itemId = args.item_id;
  if (view === "urge" && !itemId) {
    const last = await ctx.db
      .prepare(
        "SELECT item_id FROM tomato_chapters WHERE book_id = ? ORDER BY chapter_order DESC LIMIT 1",
      )
      .bind(args.book_id)
      .first<{ item_id: string }>();
    itemId = last?.item_id;
    if (!itemId)
      throw new TomatoInputError("本地无章节时，催更视图需提供 item_id");
  }

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId: apiIdMap[view],
    entityId: args.book_id ?? args.post_id ?? args.author_id ?? "",
    params: {
      view,
      book_id: args.book_id,
      author_id: authorId,
      post_id: args.post_id,
      item_id: itemId,
      ...(view === "short_url" && shortUrlTarget
        ? { url: shortUrlTarget }
        : {}),
      offset: args.offset ?? 0,
      limit: args.limit ?? 15,
      pv: 4,
    },
    tier: view === "urge" ? "F2" : view === "short_story" ? "F3" : "F1",
    windowSec: windowMap[view]!,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async () => {
      const r = await ctx.api.pub.bookView(
        view as Parameters<TomatoToolContext["api"]["pub"]["bookView"]>[0],
        {
          ...(args.book_id ? { book_id: args.book_id } : {}),
          ...(itemId ? { item_id: itemId } : {}),
          ...(authorId ? { author_id: authorId } : {}),
          ...(args.post_id ? { post_id: args.post_id } : {}),
          ...(args.url ? { url: args.url } : {}),
          limit: args.limit ?? 15,
          offset: args.offset ?? 0,
        },
      );
      const data = asRecord(r.data);
      const value: Record<string, unknown> = {};
      let meaningful = false;
      if (view === "related") {
        const limit = args.limit ?? 15;
        const offset = args.offset ?? 0;
        const all = bookCards(data);
        const cards = all.slice(offset, offset + limit);
        value.related_books = cards;
        value.returned = cards.length;
        value.has_more = offset + cards.length < all.length;
        value.next_offset = value.has_more ? offset + cards.length : null;
        meaningful = all.length > 0;
      } else if (view === "author") {
        value.author = parseAuthorData(authorId ?? "", data);
        meaningful = Boolean((value.author as { name?: string }).name);
      } else if (view === "share") {
        value.share = {
          share_url: data.share_url,
          schema: data.schema,
          copy_text: data.copy_text,
        };
        meaningful = Boolean((value.share as { share_url?: string }).share_url);
      } else if (view === "short_url") {
        value.short_url = data.short_url || "";
        meaningful = Boolean(value.short_url);
      } else if (view === "urge") {
        value.urge = {
          total_count: Number(data.total_count ?? 0),
          item_id: String(itemId),
        };
        meaningful = true;
      } else {
        const html =
          typeof data?.html_content === "string" ? data.html_content : "";
        const parsed = html ? parseChapterHtml(html) : null;
        const text = parsed?.valid
          ? parsed.paragraphs.map((p) => p.text).join("\n")
          : typeof data.content === "string" && !/^\s*[\[{]/.test(data.content)
            ? cleanText(data.content, 20000)
            : "";
        const user = asRecord(data.user_info);
        value.short_story = {
          digg_cnt: optionalInt(data.digg_cnt),
          reply_cnt: optionalInt(data.reply_cnt),
          has_digg: optionalFlag(data.has_digg),
          create_time: optionalInt(data.create_time),
          post_type: optionalInt(data.post_type),
          tags: parseTags(data.tags),
          book_card: bookCards(data.book_card)[0],
          user_info: data.user_info
            ? {
                user_id: cleanText(user.user_id, 32),
                user_name: cleanText(user.user_name, 100),
              }
            : undefined,
          post_id: String(args.post_id ?? ""),
          title: cleanText(data.title, 200) || undefined,
          relate_book_id: cleanText(data.relate_book_id, 24) || undefined,
          relate_item_id: cleanText(data.relate_item_id, 24) || undefined,
          text,
        };
        meaningful = Boolean(text.trim());
      }
      return { value, meaningful, trace: [...preTrace, ...r.trace] };
    },
  });
  return {
    view,
    ...asRecord(snap.value),
    ...pickBase(snap.meta),
    _trace: [...preTrace, ...snap.meta.trace],
  };
}

function assertWapShareUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (
      u.protocol === "https:" &&
      u.hostname === "changdunovel.com" &&
      u.pathname.startsWith("/wap/")
    )
      return u.toString();
  } catch {}
  throw new TomatoError(
    "INVALID_ARGUMENTS",
    "url must be a https://changdunovel.com/wap/ link",
  );
}

function directoryEntry(r: Record<string, unknown>) {
  return {
    item_id: String(r.item_id),
    order: Number(r.chapter_order),
    title: String(r.title ?? ""),
    volume_name: String(r.volume_name ?? ""),
    archived: Boolean(r.active_r2_key),
    word_count: r.word_count != null ? Number(r.word_count) : undefined,
    active_char_count: r.active_char_count ?? undefined,
    active_para_count: r.active_para_count ?? undefined,
    body_fetched_at: r.body_fetched_at || undefined,
    has_version_update:
      r.active_r2_key && r.upstream_version && r.body_source_version
        ? r.upstream_version !== r.body_source_version
        : undefined,
  };
}

async function ensureDirectory(
  ctx: TomatoToolContext,
  bookId: string,
  force = false,
  requireMembers = false,
) {
  const book = await ctx.db
    .prepare(
      "SELECT creation_status,toc_md5,toc_fetched_at,toc_item_ids IS NOT NULL AS published, CASE WHEN toc_item_ids IS NULL THEN EXISTS(SELECT 1 FROM tomato_chapters c WHERE c.book_id=tomato_books.book_id) END AS legacy FROM tomato_books WHERE book_id = ?",
    )
    .bind(bookId)
    .first<{
      creation_status: string;
      toc_fetched_at: number;
      toc_md5: string;
      published: number;
      legacy: number;
    }>();
  let published = !!book?.published;
  let tocMd5 = book?.toc_md5;
  const windowSec = bookWindowSec(book?.creation_status);
  const usable = published || (!requireMembers && !!book?.legacy);
  const freshLocal =
    usable &&
    !force &&
    (book?.toc_fetched_at ?? 0) > 0 &&
    ctx.now() - Number(book!.toc_fetched_at) <= windowSec * 1000;
  let refreshMeta: ReturnType<typeof localMeta> = localMeta(ctx, {
    windowSec,
    fetchedAtMs: Number(book?.toc_fetched_at) || ctx.now(),
  });
  let trace: string[] = [];
  if (!freshLocal) {
    try {
      const r = await ctx.api.pub.directory(bookId);
      await syncDirectoryRows(ctx.db, bookId, r.items, r.tocMd5, ctx.now());
      published = true;
      tocMd5 = r.tocMd5 || tocMd5;
      trace = r.trace;
      refreshMeta = localMeta(ctx, {
        windowSec,
        source: "upstream",
        lane: "public",
        cached: false,
      });
    } catch (e) {
      if (!usable) throw e;
      trace = (e as { opts?: { trace?: string[] } })?.opts?.trace ?? [];
      refreshMeta = localMeta(ctx, {
        windowSec,
        stale: true,
        degraded: true,
        refreshErrorCode: "REQUEST_FAILED",
        fetchedAtMs: Number(book?.toc_fetched_at) || ctx.now(),
        message: "目录刷新失败，已返回本地目录。",
      });
    }
  }
  return { tocMd5, refreshMeta, trace, published };
}

type ChapterRow = Record<string, unknown> & {
  item_id: string;
  chapter_order: number;
  upstream_version: string;
  content_md5: string;
  summary_text: string | null;
  summary_fetched_at: number;
  summary_cache_key: string | null;
};

function summaryKey(row: ChapterRow) {
  if (
    !row.content_md5.trim() &&
    (!row.upstream_version.trim() ||
      row.upstream_version.startsWith("fallback-"))
  )
    return null;
  return JSON.stringify([row.upstream_version, row.content_md5]);
}

export async function handleGetDirectory(
  args: ToolInput<"get_directory">,
  ctx: TomatoToolContext,
) {
  const mode = args.mode ?? "toc";
  if (
    mode !== "summaries" &&
    (args.after_item_id !== undefined || args.max_summary_chars !== undefined)
  )
    throw new TomatoInputError(
      "仅 summaries 接受 after_item_id 和 max_summary_chars",
    );
  if (mode === "toc") {
    const bookId = requireId(args.book_id, "book_id");

    const { tocMd5, refreshMeta, trace, published } = await ensureDirectory(
      ctx,
      bookId,
      args.force_refresh,
    );
    const members = sql`(SELECT toc_item_ids FROM tomato_books WHERE book_id=${bookId})`;
    const fields = sql`c.item_id,c.chapter_order,c.title,c.volume_name,c.active_r2_key,c.word_count,c.active_char_count,c.active_para_count,c.body_fetched_at,c.upstream_version,c.body_source_version`;
    const limit = args.limit ?? 50,
      offset = args.offset ?? 0;
    // Drive lookups from the published order. A chapter reassigned to another
    // book must be absent from both the total and the page.
    const source = published
      ? sql`FROM json_each(${members}) m CROSS JOIN tomato_chapters c ON c.item_id=m.value AND c.book_id=${bookId}`
      : sql`FROM tomato_chapters c WHERE c.book_id=${bookId}`;
    const [stats, rows] = await ctx.db.batch<Record<string, unknown>>([
      (published
        ? sql`SELECT COUNT(*) AS n, COUNT(c.active_r2_key) AS archived ${source}`
        : sql`SELECT COUNT(*) AS n, (SELECT COUNT(*) FROM tomato_chapters WHERE book_id=${bookId} AND active_r2_key IS NOT NULL) AS archived ${source}`
      ).prepare(ctx.db),
      sql`SELECT ${fields} ${source} ORDER BY ${published ? sql`m.key` : sql`c.chapter_order,c.item_id`} LIMIT ${limit} OFFSET ${offset}`.prepare(
        ctx.db,
      ),
    ]);
    const counts = stats!.results[0]!;
    const chapters = rows!.results.map(directoryEntry);
    while (chapters.length > 1 && jsonBytes(chapters) > 18000) chapters.pop();
    const totalN = Number(counts.n);
    const hasMore = (args.offset ?? 0) + chapters.length < totalN;
    return {
      mode,
      book_id: bookId,
      toc_md5: tocMd5 || undefined,
      total_chapters: totalN,
      archived_chapters: Number(counts.archived),
      chapters,
      returned: chapters.length,
      has_more: hasMore,
      next_offset: hasMore ? (args.offset ?? 0) + chapters.length : null,
      ...refreshMeta,
      _trace: trace,
    };
  }

  if (mode === "item_info") {
    const ids = args.item_ids;
    if (!ids?.length) throw new TomatoInputError("item_ids 不能为空");
    const r = await ctx.api.pub.itemInfo(ids, args.book_id);
    const data = asArray(r.data);
    const localRes = await selectByIds<Record<string, unknown>>(ctx.db, ids, {
      before: sql`SELECT item_id,book_id,upstream_version,content_md5, chapter_order, active_r2_key FROM tomato_chapters WHERE item_id`,
    });
    const localMap = new Map(localRes.map((row) => [String(row.item_id), row]));
    const items = data.map((it: unknown, i: number) => {
      const item = asRecord(it);
      const itemId = String(item.item_id || ids[i] || "");
      const local = localMap.get(itemId);
      return {
        item_id: itemId,
        book_id:
          cleanText(item.book_id ?? local?.book_id ?? args.book_id, 24) ||
          undefined,
        content_md5:
          cleanText(item.content_md5 ?? local?.content_md5, 80) || undefined,
        order: local
          ? Number(local.chapter_order)
          : Math.max(
              0,
              toInt(item.order ?? item.chapter_index ?? item.index, i + 1) - 1,
            ),
        title: cleanText(item.title, 200),
        volume_name: cleanText(item.volume_name, 80),
        version: String(item.version || local?.upstream_version || ""),
        ...(item.chapter_word_number !== undefined
          ? { word_count: toInt(item.chapter_word_number) }
          : {}),
        first_pass_time: optionalInt(item.first_pass_time),
        need_unlock: optionalFlag(item.need_unlock),
        ad_for_free: optionalFlag(item.ad_for_free),
        is_review: optionalFlag(item.is_review),
        archived: Boolean(local?.active_r2_key),
      };
    });
    return {
      mode,
      book_id:
        args.book_id ??
        (asRecord(data[0]).book_id
          ? String(asRecord(data[0]).book_id)
          : undefined),
      chapters: items,
      returned: items.length,
      has_more: false,
      next_offset: null,
      ...localMeta(ctx, { source: "upstream", lane: "public", cached: false }),
      _trace: r.trace,
    };
  }

  const bookId = requireId(args.book_id, "book_id");
  const anchor = args.after_item_id;
  const limit = args.limit ?? 50;
  if (
    (args.item_ids !== undefined) === (anchor !== undefined) ||
    (args.item_ids !== undefined &&
      (!Array.isArray(args.item_ids) ||
        !args.item_ids.length ||
        args.item_ids.length > 50)) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    args.offset
  )
    throw new TomatoInputError(
      "summaries 请提供 item_ids（1–50 项）或 after_item_id 二选一，每页至多 50 章",
    );
  if (
    args.max_summary_chars !== undefined &&
    (!Number.isInteger(args.max_summary_chars) ||
      args.max_summary_chars < 1 ||
      args.max_summary_chars > 10000)
  )
    throw new TomatoInputError("max_summary_chars 必须为 1–10000 的整数");
  const directory =
    anchor !== undefined
      ? await ensureDirectory(ctx, bookId, args.force_refresh, true)
      : undefined;
  let more = false;
  let rows: ChapterRow[];
  if (anchor !== undefined) {
    const page = await sql`WITH members AS (
      SELECT key AS position, value AS chapter_id FROM json_each((SELECT toc_item_ids FROM tomato_books WHERE book_id=${bookId}))
    ) SELECT c.* FROM members m CROSS JOIN tomato_chapters c ON c.item_id=m.chapter_id
      WHERE c.book_id=${bookId} AND m.position >= (SELECT position FROM members WHERE chapter_id=${anchor})
      ORDER BY m.position LIMIT ${limit + 2}`
      .prepare(ctx.db)
      .all<ChapterRow>();
    if (page.results[0]?.item_id !== anchor)
      throw new TomatoInputError(
        "after_item_id 不在本书目录，请重新核对阅读进度和目录",
      );
    rows = page.results.slice(1, limit + 1);
    more = page.results.length > limit + 1;
  } else
    rows = await selectByIds<ChapterRow>(ctx.db, args.item_ids!, {
      before: sql`SELECT * FROM tomato_chapters WHERE book_id=${bookId} AND item_id`,
    });
  const ids = args.item_ids ?? rows.map((r) => r.item_id);
  const localMap = new Map(rows.map((r) => [r.item_id, r]));
  const cached = new Map<string, string>();
  let fetchedAt = ctx.now();
  for (const row of rows) {
    if (
      !args.force_refresh &&
      row.summary_fetched_at > 0 &&
      row.summary_text?.trim() &&
      row.summary_cache_key &&
      row.summary_cache_key === summaryKey(row)
    ) {
      cached.set(row.item_id, row.summary_text);
      fetchedAt = Math.min(fetchedAt, row.summary_fetched_at);
    }
  }
  const missing = [...new Set(ids.filter((id) => !cached.has(id)))];
  const r = missing.length
    ? await ctx.api.pub.summaries(bookId, missing)
    : { data: [], trace: [] };
  const rawData = r.data;
  const sdata = Array.isArray(rawData)
    ? rawData
    : (rawData.summary_item_data ?? rawData);
  const hasItemIds =
    Array.isArray(sdata) &&
    sdata.some((x: unknown) => {
      const value = asRecord(x).item_id;
      return value !== undefined && value !== null && String(value) !== "";
    });
  const stmts: D1PreparedStatement[] = [];

  const max = args.max_summary_chars ?? (anchor !== undefined ? 160 : Infinity);
  const chapters = ids.map((id) => {
    const local = localMap.get(id);
    const idx = missing.indexOf(id);
    const raw =
      idx < 0
        ? undefined
        : Array.isArray(sdata)
          ? hasItemIds
            ? sdata.find((x) => String(asRecord(x).item_id) === id)
            : sdata.length === missing.length
              ? sdata[idx]
              : undefined
          : asRecord(sdata)[id];
    const summary =
      cached.get(id) ??
      cleanText(
        raw?.summary ??
          raw?.item_summary ??
          raw?.abstract ??
          raw?.content ??
          (typeof raw === "string" ? raw : ""),
        Number.MAX_SAFE_INTEGER,
      );
    if (local && idx >= 0 && summary) {
      stmts.push(
        sql`UPDATE tomato_chapters SET summary_text=${summary},summary_cache_key=${summaryKey(local)},summary_fetched_at=${ctx.now()},updated_at=${ctx.now()} WHERE item_id=${id} AND book_id=${bookId} AND upstream_version=${local.upstream_version} AND content_md5=${local.content_md5}`.prepare(
          ctx.db,
        ),
      );
    }
    const chars = summary.length > max ? Array.from(summary) : undefined;
    return {
      ...(anchor !== undefined && local
        ? {
            item_id: id,
            order: local.chapter_order,
            title: String(local.title),
            volume_name: String(local.volume_name),
            archived: Boolean(local.active_r2_key),
          }
        : local
          ? {
              ...directoryEntry(local),
              book_id: bookId,
              version: local.upstream_version,
              content_md5: local.content_md5 || undefined,
            }
          : {
              item_id: id,
              book_id: bookId,
              title: cleanText(raw?.title, 200),
              volume_name: cleanText(raw?.volume_name, 80),
              version: cleanText(raw?.version, 80),
              archived: false,
            }),
      is_review: optionalFlag(raw?.is_review),
      ...(summary
        ? {
            summary: chars ? chars.slice(0, max).join("") : summary,
            summary_truncated: !!chars && chars.length > max,
          }
        : {}),
    };
  });
  if (stmts.length) await ctx.db.batch(stmts);
  const page = {
    mode,
    book_id: bookId,
    chapters,
    returned: chapters.length,
    has_more: more,
    next_offset: null,
    ...(anchor !== undefined
      ? { after_item_id: anchor, next_after_item_id: more ? ids.at(-1)! : null }
      : {}),
    ...localMeta(ctx, {
      source: missing.length
        ? cached.size
          ? "local_mixed"
          : "upstream"
        : "local_d1",
      lane: missing.length ? "public" : "local",
      cached: !missing.length,
      fetchedAtMs: fetchedAt,
      stale: directory?.refreshMeta.stale ?? false,
      degraded: directory?.refreshMeta.degraded ?? false,
      message: directory?.refreshMeta.message ?? null,
    }),
    _trace: [...(directory?.trace ?? []), ...r.trace],
  };
  if (anchor !== undefined && args.max_summary_chars === undefined) {
    // Reserve 2 KiB for the call receipt and any additional wrapper fields.
    const budget = 30 * 1024;
    for (const width of [140, 120, 100, 80, 60, 40, 20]) {
      if (jsonBytes({ value: page, logs: [] }) <= budget) break;
      for (const chapter of chapters) {
        if (chapter.summary) {
          const chars = Array.from(chapter.summary);
          if (chars.length > width) {
            chapter.summary = chars.slice(0, width).join("");
            chapter.summary_truncated = true;
          }
        }
        if (width === 20) {
          const title = Array.from(chapter.title);
          if (title.length > 24)
            chapter.title = title.slice(0, 24).join("") + "…";
          chapter.volume_name = "";
        }
      }
    }
  }
  return page;
}

export async function handleGetChapter(
  args: ToolInput<"get_chapter">,
  ctx: TomatoToolContext,
) {
  const itemId = String(args.item_id);
  let { ch, bookId } = await resolveChapter(ctx.db, itemId, args.book_id);
  const trace: string[] = [];
  if (!bookId) {
    const info = await ctx.api.pub.itemInfo([itemId]);
    trace.push(...info.trace);
    const resolved = asRecord(info.data[0]).book_id;
    bookId = resolved ? String(resolved) : undefined;
  }
  if (!bookId)
    throw new TomatoError("NOT_FOUND", "Could not resolve book for chapter");

  const versionChanged =
    ch?.active_r2_key &&
    ch.upstream_version &&
    ch.body_source_version !== ch.upstream_version;
  if (ch?.active_r2_key && !args.force_refresh && !versionChanged) {
    const body = await loadChapterFromR2(ctx, ch!);
    if (body) {
      const { page, nextOffset, hasMore } = sliceParagraphs(
        body.paragraphs,
        args.offset ?? 0,
        args.limit ?? 120,
        args.max_chars ?? 12000,
      );
      return {
        book_id: bookId,
        item_id: itemId,
        title: body.title || String(ch!.title ?? ""),
        total_paragraphs: body.paragraphs.length,
        offset: args.offset ?? 0,
        returned: page.length,
        has_more: hasMore,
        next_offset: nextOffset,
        paragraphs: page,
        images: body.images,
        version: String(ch!.body_source_version || ch!.upstream_version || ""),
        content_hash: String(ch!.active_content_hash || ""),
        ...localMeta(ctx, {
          windowSec: FRESHNESS_SECONDS.year,
          source: "local_r2",
        }),
        _trace: trace,
      };
    }
  }

  try {
    const r = await ctx.api.pub.readChapter(bookId, itemId);
    trace.push(...r.trace);
    const saved = await saveChapterBody(ctx.db, ctx.library, {
      bookId,
      itemId,
      title: ch?.title ? String(ch.title) : r.title,
      upstreamVersion: ch?.upstream_version
        ? String(ch.upstream_version)
        : r.upstreamVersion,
      sourceRoute: r.route,
      parsed: r.parsed,
      now: ctx.now(),
    });
    const { page, nextOffset, hasMore } = sliceParagraphs(
      r.parsed.paragraphs,
      args.offset ?? 0,
      args.limit ?? 120,
      args.max_chars ?? 12000,
    );
    return {
      book_id: bookId,
      item_id: itemId,
      title: (ch?.title ? String(ch.title) : r.title) || "",
      total_paragraphs: r.parsed.paragraphs.length,
      offset: args.offset ?? 0,
      returned: page.length,
      has_more: hasMore,
      next_offset: nextOffset,
      paragraphs: page,
      images: r.parsed.images,
      author_speak: r.author_speak,
      annotation_descriptions: r.annotation_descriptions,
      version: String(ch?.upstream_version || r.upstreamVersion || ""),
      content_hash: saved.contentHash,
      ...localMeta(ctx, {
        windowSec: FRESHNESS_SECONDS.year,
        source: "upstream",
        lane: "public",
        cached: false,
      }),
      _trace: trace,
    };
  } catch (e) {
    if (ch?.active_r2_key) {
      const body = await loadChapterFromR2(ctx, ch!);
      if (body) {
        const { page, nextOffset, hasMore } = sliceParagraphs(
          body.paragraphs,
          args.offset ?? 0,
          args.limit ?? 120,
          args.max_chars ?? 12000,
        );
        return {
          book_id: bookId,
          item_id: itemId,
          title: body.title,
          total_paragraphs: body.paragraphs.length,
          offset: args.offset ?? 0,
          returned: page.length,
          has_more: hasMore,
          next_offset: nextOffset,
          paragraphs: page,
          images: body.images,
          version: String(ch!.body_source_version || ""),
          content_hash: String(ch!.active_content_hash || ""),
          ...localMeta(ctx, {
            windowSec: FRESHNESS_SECONDS.year,
            stale: true,
            degraded: true,
            refreshErrorCode: "REQUEST_FAILED",
            message: "刷新失败，已返回归档章节。",
          }),
          _trace: trace,
        };
      }
    }
    throw e;
  }
}

export async function handleSearchBookText(
  args: ToolInput<"search_book_text">,
  ctx: TomatoToolContext,
) {
  const bookRow = await ctx.db
    .prepare(
      "SELECT creation_status, fulltext_indexed FROM tomato_books WHERE book_id = ?",
    )
    .bind(args.book_id)
    .first<{ creation_status: string; fulltext_indexed: number }>();
  const windowSec =
    bookRow?.creation_status === "completed"
      ? FRESHNESS_SECONDS.day
      : FRESHNESS_SECONDS.halfHour;
  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId: "API-101",
    entityId: args.book_id,
    params: {
      book_id: args.book_id,
      query: args.query,
      offset: args.offset ?? 0,
      limit: args.limit ?? 10,
      pv: 2,
    },
    tier: "F4",
    windowSec,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async () => {
      const offset = args.offset ?? 0;
      const limit = args.limit ?? 10;
      const windowCount = Math.min(100, Math.max(50, (offset + limit) * 2));
      const byItem = new Map<
        string,
        { item_id: string; chapter_title: string; snippets: string[] }
      >();
      const trace: string[] = [];
      let cursor = 0;
      let total = 0;
      let sawRawItems = 0;
      let lastCode: unknown = 0;
      for (let page = 0; page < 4; page++) {
        const r = await ctx.api.pub.searchBookText(
          args.book_id,
          args.query,
          cursor,
          windowCount,
        );
        const j = asRecord(r.json);
        trace.push(...r.trace);
        const d = asRecord(j.data);
        lastCode = j.code ?? 0;
        total = toInt(d.total ?? d.total_count, total);
        const raw =
          d?.search_result ?? d?.search_results ?? (Array.isArray(d) ? d : []);
        const arr = Array.isArray(raw) ? raw : [];
        sawRawItems += arr.length;
        for (const x of arr) {
          const id = String(x?.item_id ?? "");
          if (!id) continue;
          const cur = byItem.get(id) ?? {
            item_id: id,
            chapter_title: cleanText(x?.chapter_title ?? x?.title, 200),
            snippets: [],
          };
          const texts = (
            Array.isArray(x?.search_high_light) ? x.search_high_light : []
          )
            .map((h: unknown) => cleanText(asRecord(h).text, 500))
            .filter(Boolean);
          if (!texts.length && x?.content)
            texts.push(cleanText(x.content, 500));
          for (const t of texts)
            if (t && !cur.snippets.includes(t)) cur.snippets.push(t);
          byItem.set(id, cur);
        }
        const next = toInt(d.nextOffset, cursor);
        const done =
          typeof d.has_more === "boolean"
            ? !d.has_more
            : Number(d.has_more) === 0;
        if (byItem.size >= offset + limit || !(next > cursor) || done) break;
        cursor = next;
      }
      const all = [...byItem.values()].map((c) => ({
        item_id: c.item_id,
        chapter_title: c.chapter_title,
        snippet: c.snippets.join(" / "),
      }));
      const items = all.slice(offset, offset + limit);
      const hasMore = offset + items.length < all.length;
      const upstreamOk = lastCode === 0 || lastCode === "0";
      return {
        value: {
          items,
          total,
          returned: items.length,
          has_more: hasMore,
          next_offset: hasMore ? offset + items.length : null,
        },
        meaningful: upstreamOk && !(sawRawItems > 0 && all.length === 0),
        trace,
      };
    },
  });
  return {
    book_id: args.book_id,
    query: args.query,
    total: snap.value.total ?? 0,
    local_fulltext_available: bookRow?.fulltext_indexed === 1,
    items: snap.value.items ?? [],
    returned: snap.value.returned ?? 0,
    has_more: snap.value.has_more ?? false,
    next_offset: snap.value.next_offset ?? null,
    ...pickBase(snap.meta),
    source: snap.meta.source,
    _trace: snap.meta.trace,
  };
}
