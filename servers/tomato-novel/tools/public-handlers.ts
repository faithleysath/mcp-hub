import { TomatoError } from "../errors";
import { bookWindowSec, FRESHNESS_SECONDS } from "../freshness/matrix";
import { readWithSnapshot } from "../freshness/coordinator";
import {
  readStoredChapter,
  saveChapterBody,
  syncDirectoryRows,
  upsertBooks,
} from "../storage/library-store";
import type { TomatoToolContext } from "../ports";
import {
  bookCards,
  detailBook,
  parseAuthorData,
  parseCategories,
  parseComments,
  parseHighlights,
  parseHotTerms,
  parseParaCounts,
  parseSearchBooks,
  parseSuggestions,
  parseTopics,
  parseMallChannels,
  parseTags,
  toInt,
  cleanText,
} from "./parsers";
import {
  accountScope,
  bookRowToCard,
  getChapterRow,
  loadChapterFromR2,
  localMeta,
  pickBase,
  sliceParagraphs,
} from "./shared";

function requireId(v: string | undefined, label: string): string {
  if (!v) throw new TomatoError("INVALID_ARGUMENTS", `${label} is required`);
  return v;
}

export async function handleSearchBooks(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const mode = args.mode ?? "search";
  if (["search", "suggest", "character"].includes(mode) && !args.query)
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "query is required for this mode",
    );
  const windowSec =
    mode === "suggest" || mode === "cue"
      ? FRESHNESS_SECONDS.tenMin
      : FRESHNESS_SECONDS.fiveMin;
  const apiId =
    mode === "search"
      ? "API-070"
      : mode === "suggest"
        ? "API-071"
        : mode === "hot"
          ? "API-072"
          : mode === "cue"
            ? "API-073"
            : "API-087";

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId,
    params: {
      mode,
      query: args.query ?? "",
      tab: args.tab ?? "book",
      offset: args.offset ?? 0,
      limit: args.limit ?? 15,
    },
    tier: "F4",
    windowSec,
    forceRefresh: args.force_refresh,
    now: ctx.now(),
    fetcher: async () => {
      const r = await ctx.api.pub.search(mode, {
        query: args.query,
        tab: args.tab ?? "book",
        offset: args.offset ?? 0,
        limit: args.limit ?? 15,
      });
      const j = r.json;
      const payload: Record<string, any> = {};
      let count = 0;
      if (mode === "search") {
        const cards = parseSearchBooks(j).slice(0, args.limit ?? 15);
        if (cards.length) await upsertBooks(ctx.db, cards, ctx.now());
        payload.books = cards;
        count = cards.length;
      } else if (mode === "suggest") {
        payload.suggestions = parseSuggestions(j).slice(0, args.limit ?? 15);
        count = payload.suggestions.length;
      } else if (mode === "hot") {
        payload.hot_terms = parseHotTerms(j).slice(0, args.limit ?? 50);
        count = payload.hot_terms.length;
      } else if (mode === "cue") {
        const text = cleanText(
          j?.data?.text ?? j?.data?.data_v1?.[0]?.text ?? "",
          200,
        );
        const bid = j?.data?.book_id ? String(j.data.book_id) : undefined;
        if (text) payload.cue = { text, ...(bid ? { book_id: bid } : {}) };
        count = text ? 1 : 0;
      } else {
        const cards = bookCards(j).slice(0, args.limit ?? 15);
        payload.characters = cards;
        count = cards.length;
      }
      const hasMore = count >= (args.limit ?? 15);
      payload.returned = count;
      payload.has_more = hasMore;
      payload.next_offset = hasMore ? (args.offset ?? 0) + count : null;
      return {
        value: payload,
        meaningful: count > 0,
        trace: r.trace,
      };
    },
  });
  return {
    mode,
    ...snap.value,
    ...pickBase(snap.meta),
    _trace: snap.meta.trace,
  };
}

export async function handleDiscoverCatalog(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const mode = args.mode;
  if (!mode) throw new TomatoError("INVALID_ARGUMENTS", "mode is required");
  if (mode === "category_books" && !args.selection?.category_id)
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "selection.category_id is required",
    );
  const isCat = mode === "categories";
  const isUser = mode === "mall" && Boolean(args.personalized);
  const windowSec = isCat ? FRESHNESS_SECONDS.day : FRESHNESS_SECONDS.fiveMin;
  const apiId =
    mode === "categories"
      ? "API-077"
      : mode === "category_books"
        ? "API-079"
        : mode === "mall"
          ? isUser
            ? "API-082"
            : "API-081"
          : mode === "rank"
            ? "API-085"
            : "API-086";

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: isUser ? "user" : "public",
    accountScope: isUser ? await accountScope(ctx) : "",
    apiId,
    params: {
      mode,
      gender: args.gender,
      selection: args.selection ?? null,
      personalized: Boolean(args.personalized),
      tab_type: args.tab_type,
      cell_id: args.cell_id ?? "",
      offset: args.offset ?? 0,
      limit: args.limit ?? 15,
    },
    tier: isCat ? "F1" : "F4",
    windowSec,
    forceRefresh: args.force_refresh,
    now: ctx.now(),
    fetcher: async () => {
      const r = await ctx.api.pub.discover(mode, {
        gender: args.gender,
        selection: args.selection,
        personalized: Boolean(args.personalized),
        tab_type: args.tab_type,
        cell_id: args.cell_id,
        offset: args.offset ?? 0,
        limit: args.limit ?? 15,
      });
      const payload: Record<string, any> = {};
      let count = 0;
      let meaningful = false;
      if (isCat) {
        payload.categories = parseCategories(r.json);
        count = payload.categories.length;
        meaningful = count > 0;
      } else if (
        mode === "category_books" ||
        mode === "mall" ||
        mode === "rank"
      ) {
        const cards = bookCards(r.json).slice(0, args.limit ?? 15);
        if (cards.length) await upsertBooks(ctx.db, cards, ctx.now());
        payload.books = cards;
        count = cards.length;
        meaningful = count > 0;
        if (mode === "mall") {
          const { channels, rank_cards } = parseMallChannels(r.json);
          payload.channels = channels;
          payload.rank_cards = rank_cards;
        }
      } else {
        const raw = r.json?.data?.cell_view?.cell_data ?? r.json?.data ?? [];
        const list = Array.isArray(raw) ? raw : [];
        payload.short_stories = list
          .map((x: any) => ({
            post_id: String(
              x?.post_id ?? x?.mixed_data?.post_data?.post_id ?? "",
            ),
            title: cleanText(
              x?.title ?? x?.mixed_data?.post_data?.title ?? x?.abstract,
              120,
            ),
          }))
          .filter((x: any) => x.post_id)
          .slice(0, args.limit ?? 15);
        count = payload.short_stories.length;
        meaningful = count > 0;
      }
      const hasMore = count >= (args.limit ?? 15) && mode !== "categories";
      payload.returned = count;
      payload.has_more = hasMore;
      payload.next_offset = hasMore ? (args.offset ?? 0) + count : null;
      return {
        value: payload,
        meaningful,
        trace: r.trace,
        lane: r.lane,
      };
    },
  });
  return {
    mode,
    ...snap.value,
    ...pickBase(snap.meta),
    _trace: snap.meta.trace,
  };
}

export async function handleGetBook(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "detail";
  if (view === "resolve_link") {
    if (!args.url)
      throw new TomatoError("INVALID_ARGUMENTS", "url is required");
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
      .first<Record<string, any>>();
    const windowSec = bookWindowSec(local?.creation_status);
    if (
      local &&
      local.title &&
      !args.force_refresh &&
      local.detail_fetched_at > 0 &&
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
      await upsertBooks(ctx.db, [detailBook(bookId, r.data)], ctx.now(), {
        fullDetail: true,
      });
      const row = await ctx.db
        .prepare("SELECT * FROM tomato_books WHERE book_id = ?")
        .bind(bookId)
        .first<Record<string, any>>();
      const tags = parseTags(r.data?.tags ?? row?.tags_json);
      return {
        view,
        book: {
          ...bookRowToCard(row),
          author_id: String(row?.author_id ?? r.data?.author_id ?? ""),
          tags,
        },
        ...localMeta(ctx, {
          windowSec,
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
            fetchedAtMs: Number(local.detail_fetched_at) || ctx.now(),
            message: "Book detail refresh failed; serving stored metadata",
          }),
          _trace: (e as any)?.opts?.trace ?? [],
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

  const preTrace: string[] = [];
  let authorId = args.author_id;
  if (view === "author" && !authorId && args.book_id) {
    const d = await ctx.api.pub.bookDetail(args.book_id);
    authorId = String(d.data?.author_id || "");
    preTrace.push(...d.trace);
  }
  let itemId = args.item_id;
  if (view === "urge" && !itemId) {
    const last = await ctx.db
      .prepare(
        "SELECT item_id FROM tomato_chapters WHERE book_id = ? ORDER BY chapter_order DESC LIMIT 1",
      )
      .bind(args.book_id)
      .first<{ item_id: string }>();
    itemId = last?.item_id;
  }

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId: apiIdMap[view],
    entityId: args.book_id ?? "",
    params: {
      view,
      book_id: args.book_id,
      author_id: authorId,
      post_id: args.post_id,
      item_id: itemId,
      offset: args.offset ?? 0,
      limit: args.limit ?? 15,
    },
    tier: view === "urge" ? "F2" : view === "short_story" ? "F3" : "F1",
    windowSec: windowMap[view]!,
    forceRefresh: args.force_refresh,
    now: ctx.now(),
    fetcher: async () => {
      const r = await ctx.api.pub.bookView(view as any, {
        book_id: args.book_id,
        item_id: itemId,
        author_id: authorId,
        post_id: args.post_id ?? args.book_id,
        url: args.url,
        limit: args.limit ?? 15,
        offset: args.offset ?? 0,
      });
      const value: Record<string, any> = {};
      let meaningful = false;
      if (view === "related") {
        const cards = bookCards(r.data).slice(0, args.limit ?? 15);
        value.related_books = cards;
        meaningful = cards.length > 0;
      } else if (view === "author") {
        value.author = parseAuthorData(authorId ?? "", r.data);
        meaningful = Boolean(value.author.name);
      } else if (view === "share") {
        value.share = {
          share_url: r.data.share_url,
          schema: r.data.schema,
          copy_text: r.data.copy_text,
        };
        meaningful = Boolean(value.share.share_url);
      } else if (view === "short_url") {
        value.short_url = r.data.short_url || "";
        meaningful = Boolean(value.short_url);
      } else if (view === "urge") {
        value.urge = {
          total_count: Number(r.data.total_count ?? 0),
          item_id: String(itemId),
        };
        meaningful = true;
      } else {
        value.short_story = {
          post_id: String(args.post_id ?? args.book_id ?? ""),
          text: cleanText(r.data?.content ?? r.data?.text ?? "", 12000),
        };
        meaningful = value.short_story.text.length > 0;
      }
      return { value, meaningful, trace: [...preTrace, ...r.trace] };
    },
  });
  return {
    view,
    ...snap.value,
    ...pickBase(snap.meta),
    _trace: [...preTrace, ...snap.meta.trace],
  };
}

function parseTagsFromJson(s: unknown): string[] {
  try {
    return JSON.parse(String(s || "[]"));
  } catch {
    return [];
  }
}

export async function handleGetDirectory(
  args: Record<string, any>,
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
    let refreshMeta = localMeta(ctx, {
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
        trace = (e as any)?.opts?.trace ?? [];
        refreshMeta = localMeta(ctx, {
          windowSec,
          stale: true,
          degraded: true,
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
      .all<Record<string, any>>();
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
  if (!ids?.length)
    throw new TomatoError("INVALID_ARGUMENTS", "item_ids is required");
  if (mode === "item_info") {
    const r = await ctx.api.pub.itemInfo(ids, args.book_id);
    const items = r.data.map((it: any, i: number) => ({
      item_id: String(it?.item_id || ids[i] || ""),
      order: toInt(it?.order ?? it?.chapter_index ?? it?.index, i),
      title: cleanText(it?.title, 200),
      volume_name: cleanText(it?.volume_name, 80),
      version: String(it?.version || ""),
      ...(it?.chapter_word_number !== undefined
        ? { word_count: toInt(it.chapter_word_number) }
        : {}),
      archived: false,
    }));
    return {
      mode,
      book_id:
        args.book_id ??
        (r.data[0]?.book_id ? String(r.data[0].book_id) : undefined),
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
  const sdata = r.data?.summary_item_data ?? r.data ?? {};
  const stmts: D1PreparedStatement[] = [];
  const chapters = ids.map((id, idx) => {
    const raw = Array.isArray(sdata)
      ? (sdata.find((x: any) => String(x?.item_id) === id) ?? sdata[idx])
      : sdata[id];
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
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const itemId = String(args.item_id);
  let ch = await getChapterRow(ctx.db, itemId);
  let bookId = args.book_id ?? (ch?.book_id ? String(ch.book_id) : undefined);
  const trace: string[] = [];
  if (!bookId) {
    const info = await ctx.api.pub.itemInfo([itemId]);
    trace.push(...info.trace);
    bookId = info.data[0]?.book_id ? String(info.data[0].book_id) : undefined;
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
  args: Record<string, any>,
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
    },
    tier: "F4",
    windowSec,
    forceRefresh: args.force_refresh,
    now: ctx.now(),
    fetcher: async () => {
      const r = await ctx.api.pub.searchBookText(
        args.book_id,
        args.query,
        args.offset ?? 0,
        args.limit ?? 10,
      );
      const d = r.json?.data ?? {};
      const raw =
        d?.search_result ?? d?.search_results ?? (Array.isArray(d) ? d : []);
      const items = (Array.isArray(raw) ? raw : [])
        .map((x: any) => ({
          item_id: String(x?.item_id ?? x?.book_id ?? ""),
          chapter_title: cleanText(x?.chapter_title ?? x?.title, 200),
          snippet: cleanText(
            x?.content ?? x?.abstract ?? x?.text ?? x?.snippet,
            500,
          ),
        }))
        .filter((x: any) => x.snippet || x.chapter_title)
        .slice(0, args.limit ?? 10);
      const total = toInt(d?.total ?? d?.total_count, items.length);
      const hasMore = (args.offset ?? 0) + items.length < total;
      return {
        value: {
          items,
          total,
          returned: items.length,
          has_more: hasMore,
          next_offset: hasMore ? (args.offset ?? 0) + items.length : null,
        },
        meaningful: items.length > 0,
        trace: r.trace,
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
    _trace: snap.meta.trace,
  };
}

const COMMUNITY_API: Record<string, string> = {
  book_reviews: "API-105",
  chapter_comments: "API-109",
  para_counts: "API-110",
  para_comments: "API-111",
  bullet_comments: "API-112",
  replies: "API-113",
  highlights: "API-114",
  excerpts: "API-115",
  circle_topics: "API-116",
  circle_comments: "API-117",
  circle_forum: "API-118",
};

export async function handleListCommunity(
  args: Record<string, any>,
  ctx: TomatoToolContext,
) {
  const kind = String(args.kind);
  const apiId = COMMUNITY_API[kind];
  if (!apiId)
    throw new TomatoError("INVALID_ARGUMENTS", "Unsupported community kind");
  const needsItem = [
    "chapter_comments",
    "para_counts",
    "para_comments",
    "bullet_comments",
  ].includes(kind);
  if (needsItem) requireId(args.item_id, "item_id");
  else if (kind !== "replies") requireId(args.book_id, "book_id");
  if (kind === "replies") {
    requireId(args.comment_id, "comment_id");
    if (!args.book_id) args = { ...args, book_id: args.comment_id };
  }
  if (kind === "para_comments" && args.para_index === undefined)
    throw new TomatoError("INVALID_ARGUMENTS", "para_index is required");

  const itemId = args.item_id ?? "";
  const localCh = itemId ? await getChapterRow(ctx.db, itemId) : null;
  const itemVersion =
    args.item_version ??
    (localCh?.upstream_version ? String(localCh.upstream_version) : "");

  const windowClean =
    kind === "circle_forum" || kind === "highlights" || kind === "excerpts"
      ? 21600
      : FRESHNESS_SECONDS.halfHour;

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId,
    entityId: args.book_id ?? itemId,
    params: {
      kind,
      book_id: args.book_id,
      item_id: args.item_id,
      para_index: args.para_index,
      comment_id: args.comment_id,
      reply_space: args.reply_space,
      sort: args.sort,
      cursor: args.cursor ?? "",
      offset: args.offset ?? 0,
      limit: args.limit ?? 20,
    },
    tier: "F3",
    windowSec: windowClean,
    forceRefresh: args.force_refresh,
    now: ctx.now(),
    fetcher: async () => {
      const r = await ctx.api.pub.communityRead(kind, {
        ...args,
        item_version: itemVersion,
      });
      const value: Record<string, any> = {};
      let meaningful = false;
      let count = 0;
      if (kind === "para_counts") {
        value.para_counts = parseParaCounts(r.json);
        count = value.para_counts.length;
        meaningful = count > 0;
      } else if (kind === "highlights" || kind === "excerpts") {
        value.highlights = parseHighlights(r.json, kind === "excerpts");
        count = value.highlights.length;
        meaningful = count > 0;
      } else if (kind === "circle_topics") {
        value.topics = parseTopics(r.json);
        count = value.topics.length;
        meaningful = count > 0;
      } else if (kind === "circle_forum") {
        const fid = findForumId(r.json);
        if (fid) value.forum_id = fid;
        count = fid ? 1 : 0;
        meaningful = Boolean(fid);
      } else {
        const p = parseComments(r.json);
        value.comments = p.comments.slice(0, args.limit ?? 50);
        count = value.comments.length;
        if (p.total !== undefined) value.total = p.total;
        if (p.score_summary) value.score_summary = p.score_summary;
        meaningful = count > 0;
        value.next_raw_cursor = p.nextRawCursor ?? "";
      }
      const hasMore =
        value.total !== undefined
          ? (args.offset ?? 0) + count < Number(value.total)
          : count >= (args.limit ?? 20);
      value.returned = count;
      value.has_more = hasMore;
      value.next_offset = hasMore ? (args.offset ?? 0) + count : null;
      return { value, meaningful, trace: r.trace };
    },
  });
  const { next_raw_cursor, ...cleanValue } = snap.value as any;
  const nextCursor = next_raw_cursor
    ? btoa(
        encodeURIComponent(
          JSON.stringify({ c: next_raw_cursor, o: snap.value.next_offset }),
        ),
      )
    : null;
  return {
    kind,
    ...cleanValue,
    next_cursor: nextCursor,
    ...pickBase(snap.meta),
    _trace: snap.meta.trace,
  };
}

function findForumId(obj: unknown, depth = 0): string {
  if (!obj || typeof obj !== "object" || depth > 10) return "";
  if (
    !Array.isArray(obj) &&
    Object.prototype.hasOwnProperty.call(obj, "forum_id")
  ) {
    const v = String((obj as any).forum_id ?? "");
    if (/^\d+$/.test(v)) return v;
  }
  for (const v of Object.values(obj)) {
    const f = findForumId(v, depth + 1);
    if (f) return f;
  }
  return "";
}
