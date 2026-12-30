import { selectByIds } from "../../../../shared/d1";
import { TomatoError, TomatoInputError } from "../../errors";
import { bookWindowSec, FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot } from "../../freshness/coordinator";
import { parseChapterHtml } from "../../protocol/device";
import { asArray, asRecord, bool, dig, num, optNum, optStr, str } from "../../protocol/json";
import { readStoredChapter, saveChapterBody, syncDirectoryRows, upsertBooks } from "../../storage/library-store";
import type { TomatoToolContext } from "../../ports";
import { bookCards, detailBook, parseAuthorData, parseCategories, parseComments, parseHighlights, parseHotTerms, parseParaCounts, parseSearchBooks, parseSuggestions, parseTopics, parseMallChannels, parseTags, rawCommunityListLength, toInt, cleanText } from "../parsers";
import { accountScope, bookRowToCard, getChapterRow, loadChapterFromR2, localMeta, pickBase, sliceParagraphs } from "../shared";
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
  if (!v) throw new TomatoInputError(`${label} is required`);
  return v;
}

export async function handleGetBook(
  args: ToolInput<"get_book">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "detail";
  if (view === "resolve_link") {
    if (!args.url) throw new TomatoInputError("url is required");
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
    const local = await ctx.db
      .prepare("SELECT * FROM tomato_books WHERE book_id = ?")
      .bind(bookId)
      .first<BookRow>();
    const windowSec = bookWindowSec(local?.creation_status ?? undefined);
    if (
      local &&
      local.title &&
      !args.force_refresh &&
      Number(local.detail_fetched_at) > 0 &&
      ctx.now() - Number(local.detail_fetched_at) <= windowSec * 1000
    ) {
      let tags: string[] = [];
      try {
        tags = JSON.parse(local.tags_json || "[]");
      } catch {
        tags = [];
      }
      return {
        view,
        book: {
          ...bookRowToCard(local),
          author_id: String(local.author_id ?? ""),
          tags,
        },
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
      await upsertBooks(ctx.db, [detailBook(bookId, data)], ctx.now(), {
        fullDetail: true,
      });
      const row = await ctx.db
        .prepare("SELECT * FROM tomato_books WHERE book_id = ?")
        .bind(bookId)
        .first<BookRow>();
      const tags = parseTags(data.tags ?? row?.tags_json ?? undefined);
      return {
        view,
        book: {
          ...bookRowToCard(row),
          author_id: String(row?.author_id ?? data.author_id ?? ""),
          tags,
        },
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
          book: {
            ...bookRowToCard(local),
            author_id: String(local.author_id ?? ""),
            tags: parseTagsFromJson(local.tags_json),
          },
          ...localMeta(ctx, {
            windowSec,
            stale: true,
            degraded: true,
            refreshErrorCode: "REQUEST_FAILED",
            fetchedAtMs: Number(local.detail_fetched_at) || ctx.now(),
            message: "Book detail refresh failed; serving stored metadata",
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
    throw new TomatoInputError(
      "author_id or book_id is required for author view",
    );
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
      throw new TomatoInputError(
        "item_id is required for urge view when no local chapters exist",
      );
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
      pv: 2,
    },
    tier: view === "urge" ? "F2" : view === "short_story" ? "F3" : "F1",
    windowSec: windowMap[view]!,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async () => {
      const r = await ctx.api.pub.bookView(view as Parameters<TomatoToolContext["api"]["pub"]["bookView"]>[0], {
        ...(args.book_id ? { book_id: args.book_id } : {}),
        ...(itemId ? { item_id: itemId } : {}),
        ...(authorId ? { author_id: authorId } : {}),
        ...(args.post_id ? { post_id: args.post_id } : {}),
        ...(args.url ? { url: args.url } : {}),
        limit: args.limit ?? 15,
        offset: args.offset ?? 0,
      });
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
        const text = parsed
          ? parsed.paragraphs.map((p) => p.text).join("\n")
          : "";
        value.short_story = {
          post_id: String(args.post_id ?? ""),
          text,
        };
        meaningful = Boolean(parsed?.valid && text.trim());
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

function parseTagsFromJson(s: unknown): string[] {
  try {
    return JSON.parse(String(s || "[]"));
  } catch {
    return [];
  }
}

export async function handleGetDirectory(
  args: ToolInput<"get_directory">,
  ctx: TomatoToolContext,
) {
  const mode = args.mode ?? "toc";
  if (mode === "toc") {
    const bookId = requireId(args.book_id, "book_id");
    let book = await ctx.db
      .prepare(
        "SELECT creation_status, toc_fetched_at FROM tomato_books WHERE book_id = ?",
      )
      .bind(bookId)
      .first<{ creation_status: string; toc_fetched_at: number }>();
    const windowSec = bookWindowSec(book?.creation_status);
    const localCount = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ?")
      .bind(bookId)
      .first<{ n: number }>();
    const freshLocal =
      (localCount?.n ?? 0) > 0 &&
      !args.force_refresh &&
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
        trace = r.trace;
        refreshMeta = localMeta(ctx, {
          windowSec,
          source: "upstream",
          lane: "public",
          cached: false,
        });
      } catch (e) {
        if (!(localCount?.n ?? 0)) throw e;
        trace = (e as { opts?: { trace?: string[] } })?.opts?.trace ?? [];
        refreshMeta = localMeta(ctx, {
          windowSec,
          stale: true,
          degraded: true,
          refreshErrorCode: "REQUEST_FAILED",
          fetchedAtMs: Number(book?.toc_fetched_at) || ctx.now(),
          message: "Directory refresh failed; serving local directory",
        });
      }
    }
    const total = await ctx.db
      .prepare("SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ?")
      .bind(bookId)
      .first<{ n: number }>();
    const arch = await ctx.db
      .prepare(
        "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND active_r2_key IS NOT NULL",
      )
      .bind(bookId)
      .first<{ n: number }>();
    const rows = await ctx.db
      .prepare(
        "SELECT item_id, chapter_order, title, volume_name, upstream_version, word_count, active_r2_key FROM tomato_chapters WHERE book_id = ? ORDER BY chapter_order ASC LIMIT ? OFFSET ?",
      )
      .bind(bookId, args.limit ?? 50, args.offset ?? 0)
      .all<Record<string, unknown>>();
    const chapters = rows.results.map((r) => ({
      item_id: String(r.item_id),
      order: Number(r.chapter_order),
      title: String(r.title ?? ""),
      volume_name: String(r.volume_name ?? ""),
      version: String(r.upstream_version ?? ""),
      ...(r.word_count !== null && r.word_count !== undefined
        ? { word_count: Number(r.word_count) }
        : {}),
      archived: Boolean(r.active_r2_key),
    }));
    const totalN = total?.n ?? 0;
    const hasMore = (args.offset ?? 0) + chapters.length < totalN;
    return {
      mode,
      book_id: bookId,
      total_chapters: totalN,
      archived_chapters: arch?.n ?? 0,
      chapters,
      returned: chapters.length,
      has_more: hasMore,
      next_offset: hasMore ? (args.offset ?? 0) + chapters.length : null,
      ...refreshMeta,
      _trace: trace,
    };
  }

  const ids = args.item_ids as string[] | undefined;
  if (!ids?.length) throw new TomatoInputError("item_ids is required");
  if (mode === "item_info") {
    const r = await ctx.api.pub.itemInfo(ids, args.book_id);
    const data = asArray(r.data);
    const localRes = await selectByIds<Record<string, unknown>>(ctx.db, ids, {
      before:
        "SELECT item_id, chapter_order, active_r2_key FROM tomato_chapters WHERE item_id",
    });
    const localMap = new Map(localRes.map((row) => [String(row.item_id), row]));
    const items = data.map((it: unknown, i: number) => {
      const item = asRecord(it);
      const itemId = String(item.item_id || ids[i] || "");
      const local = localMap.get(itemId);
      return {
        item_id: itemId,
        order: local
          ? Number(local.chapter_order)
          : Math.max(
              0,
              toInt(item.order ?? item.chapter_index ?? item.index, i + 1) - 1,
            ),
        title: cleanText(item.title, 200),
        volume_name: cleanText(item.volume_name, 80),
        version: String(item.version || ""),
        ...(item.chapter_word_number !== undefined
          ? { word_count: toInt(item.chapter_word_number) }
          : {}),
        archived: Boolean(local?.active_r2_key),
      };
    });
    return {
      mode,
      book_id:
        args.book_id ??
        (asRecord(data[0]).book_id ? String(asRecord(data[0]).book_id) : undefined),
      chapters: items,
      returned: items.length,
      has_more: false,
      next_offset: null,
      ...localMeta(ctx, { source: "upstream", lane: "public", cached: false }),
      _trace: r.trace,
    };
  }
  const bookId = requireId(args.book_id, "book_id");
  const r = await ctx.api.pub.summaries(bookId, ids);
  const rawData = r.data;
  const sdata = Array.isArray(rawData) ? rawData : rawData.summary_item_data ?? rawData;
  const hasItemIds = Array.isArray(sdata) && sdata.some((x: unknown) => {
    const value = asRecord(x).item_id;
    return value !== undefined && value !== null && String(value) !== "";
  });
  const stmts: D1PreparedStatement[] = [];
  const chapters = ids.map((id, idx) => {
    const raw = Array.isArray(sdata)
      ? hasItemIds
        ? sdata.find((x: unknown) => String(asRecord(x).item_id) === id)
        : sdata[idx]
      : asRecord(sdata)[id];
    const summary = cleanText(
      raw?.summary ??
        raw?.item_summary ??
        raw?.abstract ??
        raw?.content ??
        (typeof raw === "string" ? raw : ""),
      1000,
    );
    if (summary) {
      stmts.push(
        ctx.db
          .prepare(
            "UPDATE tomato_chapters SET summary_text = ?, summary_fetched_at = ?, updated_at = ? WHERE item_id = ?",
          )
          .bind(summary, ctx.now(), ctx.now(), id),
      );
    }
    return {
      item_id: id,
      order: idx,
      title: cleanText(raw?.title, 200),
      volume_name: "",
      version: "",
      archived: false,
      ...(summary ? { summary } : {}),
    };
  });
  if (stmts.length) await ctx.db.batch(stmts);
  return {
    mode,
    book_id: bookId,
    chapters,
    returned: chapters.length,
    has_more: false,
    next_offset: null,
    ...localMeta(ctx, { source: "upstream", lane: "public", cached: false }),
    _trace: r.trace,
  };
}

export async function handleGetChapter(
  args: ToolInput<"get_chapter">,
  ctx: TomatoToolContext,
) {
  const itemId = String(args.item_id);
  let ch = await getChapterRow(ctx.db, itemId);
  let bookId = args.book_id ?? (ch?.book_id ? String(ch.book_id) : undefined);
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
            message:
              "Upstream refresh failed; serving archived chapter version",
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

