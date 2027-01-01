import { selectByIds } from "../../../../shared/d1";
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
  parseAuthorData,
  parseCategories,
  parseComments,
  parseHighlights,
  parseHotTerms,
  parseParaCounts,
  parseSearchBooks,
  searchTab,
  optionalFlag,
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
  getChapterRow,
  loadChapterFromR2,
  localMeta,
  pickBase,
  sliceParagraphs,
} from "../shared";
import type { ToolInput } from "../../tools";

function requireId(v: string | undefined, label: string): string {
  if (!v) throw new TomatoInputError(`${label} 不能为空`);
  return v;
}

export async function handleSearchBooks(
  args: ToolInput<"search_books">,
  ctx: TomatoToolContext,
) {
  const mode = args.mode ?? "search";
  if (["search", "suggest", "character"].includes(mode) && !args.query)
    throw new TomatoInputError("该模式需提供 query");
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
      pv: 5,
    },
    tier: "F4",
    windowSec,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async (signal) => {
      const r = await ctx.api.pub.search(mode, {
        ...(args.query ? { query: args.query } : {}),
        tab: args.tab ?? "book",
        offset: args.offset ?? 0,
        limit: args.limit ?? 15,
      });
      const j = asRecord(r.json);
      const payload: Record<string, unknown> = {};
      let count = 0;
      let more: boolean | null = null;
      if (mode === "search") {
        const tabType =
          args.tab === "all" ? 1 : args.tab === "fulltext" ? 5 : 3;
        const tab = searchTab(j, tabType) ?? j;
        const passback = tab.passback;
        more =
          optionalFlag(tab.has_more) ??
          (passback == null ? null : !!passback && passback !== "0");
        const cards = parseSearchBooks(j, tabType).slice(0, args.limit ?? 15);
        if (cards.length) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          await upsertBooks(ctx.db, cards, ctx.now());
        }
        payload.books = cards;
        count = cards.length;
      } else if (mode === "suggest") {
        payload.suggestions = parseSuggestions(j).slice(0, args.limit ?? 15);
        count = (payload.suggestions as string[]).length;
      } else if (mode === "hot") {
        payload.hot_terms = parseHotTerms(j).slice(0, args.limit ?? 50);
        count = (payload.hot_terms as unknown[]).length;
      } else if (mode === "cue") {
        const cueData = asRecord(j.data);
        const cues = asArray(cueData.data_v1)
          .map(asRecord)
          .map((x) => ({
            text: cleanText(x.text, 200),
            book_id: cleanText(x.book_id, 24) || undefined,
          }))
          .filter((x) => x.text);
        const firstCue = asRecord(cues[0]);
        const text = cleanText(cueData.text ?? firstCue.text ?? "", 200);
        const bid =
          cleanText(cueData.book_id ?? firstCue.book_id, 24) || undefined;
        if (text) payload.cue = { text, ...(bid ? { book_id: bid } : {}) };
        if (cues.length) payload.cues = cues.slice(0, args.limit ?? 15);
        count = cues.length
          ? Math.min(cues.length, args.limit ?? 15)
          : text
            ? 1
            : 0;
      } else {
        const data = asRecord(j.data);
        const groups = asArray(data.character_groups).map(asRecord);
        const characters = (groups.length ? groups : [data])
          .flatMap((group) =>
            asArray(group.characters).map((v) => {
              const x = asRecord(v),
                info = asRecord(asRecord(x.user_info).base_info);
              return {
                name: cleanText(
                  info.user_name || asRecord(x.high_light).text,
                  100,
                ),
                description: cleanText(info.description, 300) || undefined,
                book_id: cleanText(group.book_id, 24) || undefined,
                title: cleanText(group.book_name, 120) || undefined,
              };
            }),
          )
          .filter((x) => x.name);
        const start = args.offset ?? 0;
        const page = characters.slice(start, start + (args.limit ?? 15));
        payload.characters = page;
        count = page.length;
        more = start + count < characters.length;
      }
      const hasMore =
        mode === "search" || mode === "character"
          ? more
          : mode === "cue"
            ? false
            : count >= (args.limit ?? 15);
      return {
        value: {
          ...payload,
          returned: count,
          has_more: hasMore,
          next_offset: hasMore && count ? (args.offset ?? 0) + count : null,
        },
        meaningful: count > 0,
        trace: r.trace,
      };
    },
  });
  return {
    mode,
    ...asRecord(snap.value),
    ...pickBase(snap.meta),
    _trace: snap.meta.trace,
  };
}

export async function handleDiscoverCatalog(
  args: ToolInput<"discover_catalog">,
  ctx: TomatoToolContext,
) {
  const mode = args.mode;
  if (!mode) throw new TomatoInputError("mode 不能为空");
  if (mode === "rank" && !args.cell_id)
    throw new TomatoInputError(
      '榜单需提供 cell_id，请从 discover_catalog(mode="mall") 的 rank_cards 中选择',
    );
  if (mode === "category_books" && !args.selection?.category_id)
    throw new TomatoInputError("selection.category_id 不能为空");
  const {
    query_gender,
    book_status,
    sort_by,
    cell_gender,
    list_gender,
    genre_tab,
    algo_type,
    rank_sub_info_id,
  } = args;
  const category = { query_gender, book_status, sort_by },
    rank = { cell_gender, list_gender, genre_tab, algo_type, rank_sub_info_id };
  if (mode !== "rank" && Object.values(rank).some((v) => v !== undefined))
    throw new TomatoInputError("子榜参数仅用于 rank");
  if (
    mode !== "category_books" &&
    Object.values(category).some((v) => v !== undefined)
  )
    throw new TomatoInputError("分类筛选仅用于 category_books");
  const filters = Object.fromEntries(
    Object.entries({ ...category, ...rank }).filter(([, v]) => v !== undefined),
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
      ...filters,
      offset: args.offset ?? 0,
      limit: args.limit ?? 15,
      pv: mode === "short_stories" ? 6 : 5,
    },
    tier: isCat ? "F1" : "F4",
    windowSec,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async (signal) => {
      const r = await ctx.api.pub.discover(mode, {
        ...(args.gender ? { gender: args.gender } : {}),
        ...(args.selection ? { selection: args.selection } : {}),
        personalized: Boolean(args.personalized),
        ...(args.tab_type !== undefined ? { tab_type: args.tab_type } : {}),
        ...(args.cell_id ? { cell_id: args.cell_id } : {}),
        ...filters,
        offset: args.offset ?? 0,
        limit: args.limit ?? 15,
      });
      const payload: Record<string, unknown> = {};
      const j = asRecord(r.json);
      let count = 0;
      let meaningful = false,
        moreCards = false;
      if (isCat) {
        payload.categories = parseCategories(j);
        count = (payload.categories as unknown[]).length;
        meaningful = count > 0;
      } else if (
        mode === "category_books" ||
        mode === "mall" ||
        mode === "rank"
      ) {
        const allCards = bookCards(j);
        const cards = allCards.slice(0, args.limit ?? 15);
        moreCards = allCards.length > cards.length;
        if (cards.length) {
          if (signal.aborted)
            throw new TomatoError("INTERRUPTED", "Request cancelled");
          await upsertBooks(ctx.db, cards, ctx.now());
        }
        payload.books = cards;
        count = cards.length;
        meaningful = count > 0;
        if (mode === "mall") {
          const { channels, rank_cards } = parseMallChannels(j);
          payload.channels = channels;
          payload.rank_cards = rank_cards;
          meaningful ||= rank_cards.length > 0 || channels.length > 0;
        }
      } else {
        const raw =
          asRecord(dig(j, "data", "cell_view")).cell_data ?? j.data ?? [];
        const list = Array.isArray(raw) ? raw : [];
        const stories = list
          .map((x: unknown) => {
            const record = asRecord(x);
            const post = asRecord(dig(record, "mixed_data", "post_data"));
            return {
              author:
                cleanText(asRecord(post.user_info).user_name, 80) || undefined,
              excerpt: cleanText(post.content, 240) || undefined,
              post_id: String(
                record.post_id ??
                  asRecord(dig(record, "mixed_data", "post_data")).post_id ??
                  "",
              ),
              title: cleanText(
                record.title ??
                  asRecord(dig(record, "mixed_data", "post_data")).title ??
                  record.abstract,
                120,
              ),
            };
          })
          .filter((x) => x.post_id);
        moreCards = stories.length > (args.limit ?? 15);
        payload.short_stories = stories.slice(0, args.limit ?? 15);
        count = (payload.short_stories as unknown[]).length;
        meaningful = count > 0;
      }
      const upstreamMore =
        mode === "category_books" || mode === "short_stories"
          ? dig(j, "data", "has_more")
          : mode === "rank"
            ? dig(j, "data", "cell_view", "has_more")
            : undefined;
      const hasMore =
        count > 0 &&
        mode !== "categories" &&
        (typeof upstreamMore === "boolean"
          ? upstreamMore || moreCards
          : count >= (args.limit ?? 15));
      return {
        value: {
          ...payload,
          returned: count,
          has_more: hasMore,
          next_offset: hasMore ? (args.offset ?? 0) + count : null,
        },
        meaningful,
        trace: r.trace,
        lane: r.lane,
      };
    },
  });
  return {
    mode,
    ...asRecord(snap.value),
    ...pickBase(snap.meta),
    _trace: snap.meta.trace,
  };
}
