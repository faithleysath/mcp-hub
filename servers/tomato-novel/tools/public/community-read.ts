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
  parseSuggestions,
  parseTopics,
  parseMallChannels,
  parseTags,
  rawCommunityListLength,
  toInt,
  cleanText,
  optionalFlag,
  optionalInt,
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
  comment_detail: "API-163",
  topic: "API-176",
  topic_comments: "API-177",
  praise_status: "API-178",
  praise_list: "API-179",
};

function decodeCommunityCursor(raw: string | undefined): {
  rawCursor?: string;
  offset?: number;
} {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(decodeURIComponent(atob(raw))) as {
      c?: unknown;
      o?: unknown;
    };
    if (parsed && typeof parsed.c === "string" && parsed.c.length > 0) {
      return {
        rawCursor: parsed.c.slice(0, 512),
        ...(Number.isSafeInteger(parsed.o) && Number(parsed.o) >= 0
          ? { offset: Number(parsed.o) }
          : {}),
      };
    }
  } catch {}
  throw new TomatoError("INVALID_ARGUMENTS", "Invalid cursor");
}

export async function handleListCommunity(
  args: ToolInput<"list_community">,
  ctx: TomatoToolContext,
) {
  const kind = String(args.kind ?? "");
  const apiId = COMMUNITY_API[kind];
  if (!apiId)
    throw new TomatoError("INVALID_ARGUMENTS", "Unsupported community kind");

  let bookId = args.book_id ? String(args.book_id) : undefined;
  const itemId = args.item_id ? String(args.item_id) : "";
  const localCh = itemId ? await getChapterRow(ctx.db, itemId) : null;
  if (!bookId && localCh?.book_id) bookId = String(localCh.book_id);

  if (
    [
      "book_reviews",
      "highlights",
      "excerpts",
      "circle_topics",
      "circle_comments",
      "circle_forum",
      "comment_detail",
    ].includes(kind)
  )
    requireId(bookId, "book_id");
  if (kind === "topic" || kind === "topic_comments")
    requireId(args.topic_id, "topic_id");
  if (kind === "praise_list" || kind === "praise_status")
    requireId(bookId, "book_id");
  if (kind === "comment_detail") requireId(args.comment_id, "comment_id");
  if (kind !== "comment_detail" && args.service_id !== undefined)
    throw new TomatoInputError("service_id 仅用于 comment_detail");
  if (
    [
      "chapter_comments",
      "para_counts",
      "para_comments",
      "bullet_comments",
    ].includes(kind)
  )
    requireId(itemId, "item_id");
  if (kind === "circle_forum") requireId(itemId, "item_id");
  if (kind === "chapter_comments" || kind === "para_comments")
    requireId(bookId, "book_id");
  if (kind === "para_comments" && args.para_index === undefined)
    throw new TomatoInputError("para_index 不能为空");
  if (kind === "replies") {
    requireId(args.comment_id, "comment_id");
    if (!bookId) bookId = String(args.comment_id);
  }

  const cursorInfo = decodeCommunityCursor(args.cursor);
  const effectiveOffset = cursorInfo.offset ?? args.offset ?? 0;
  const limit = args.limit ?? 20;
  let itemVersion =
    args.item_version ??
    (localCh?.upstream_version ? String(localCh.upstream_version) : "");
  if (
    !itemVersion &&
    (kind === "para_comments" || kind === "para_counts") &&
    itemId
  ) {
    const info = await ctx.api.pub.itemInfo([itemId], bookId);
    const version = asRecord(info.data[0]).version;
    if (version) itemVersion = String(version);
  }
  const windowClean =
    kind === "circle_forum" || kind === "highlights" || kind === "excerpts"
      ? 21600
      : FRESHNESS_SECONDS.halfHour;

  const snap = await readWithSnapshot({
    db: ctx.db,
    lane: "public",
    apiId,
    entityId: bookId ?? itemId,
    params: {
      kind,
      book_id: bookId,
      item_id: itemId || undefined,
      para_index: args.para_index,
      topic_id: args.topic_id,
      comment_id: args.comment_id,
      service_id:
        kind === "comment_detail" ? (args.service_id ?? 2) : undefined,
      reply_space: args.reply_space,
      ref_reply_id: args.ref_reply_id,
      author_user_id: args.author_user_id,
      sort: args.sort,
      cursor: cursorInfo.rawCursor ?? "",
      offset: effectiveOffset,
      limit,
      item_version: itemVersion,
      pv: 8,
    },
    tier: "F3",
    windowSec: windowClean,
    forceRefresh: args.force_refresh ?? false,
    now: ctx.now(),
    nowFn: ctx.now,
    signal: ctx.signal,
    fetcher: async () => {
      const r = await ctx.api.pub.communityRead(kind, {
        ...args,
        book_id: bookId,
        item_id: itemId || undefined,
        cursor: cursorInfo.rawCursor,
        offset: effectiveOffset,
        limit,
        item_version: itemVersion,
      });
      const value: Record<string, unknown> = {};
      const j = asRecord(r.json);
      const rawData = j.data;
      const metadata = Array.isArray(rawData) ? {} : asRecord(rawData);
      let meaningful = false;
      let count = 0;
      let more = false;
      const nonPaginated = [
        "para_counts",
        "highlights",
        "circle_forum",
        "comment_detail",
      ].includes(kind);
      if (kind === "topic") {
        const text = cleanText(metadata.pure_content || metadata.content, 6000);
        if (String(metadata.topic_id) !== args.topic_id)
          throw new TomatoError("REQUEST_FAILED", "话题编号不匹配");
        value.topic = {
          topic_id: args.topic_id,
          title: cleanText(metadata.title || metadata.big_title, 160),
          text,
        };
        count = 1;
        meaningful = true;
      } else if (kind === "praise_status" || kind === "praise_list") {
        const status = kind === "praise_status";
        const source = status ? j : metadata;
        const total = optionalInt(source.praise_total_num);
        if (total === undefined)
          throw new TomatoError("REQUEST_FAILED", "无法确认书赞总数");
        const entries = status
          ? undefined
          : asArray(source.praise_list)
              .slice(effectiveOffset, effectiveOffset + limit)
              .map((v) => ({
                create_time: optionalInt(asRecord(v).create_time),
                name: cleanText(asRecord(asRecord(v).User).user_name, 80),
              }));
        value.praise = {
          total,
          enabled: optionalFlag(source.enable_praise),
          entries,
        };
        count = entries?.length ?? 1;
        more =
          !status &&
          effectiveOffset + count < asArray(source.praise_list).length;
        meaningful = true;
      } else if (kind === "para_counts") {
        value.para_counts = parseParaCounts(j);
        count = (value.para_counts as unknown[]).length;
        meaningful = count > 0;
      } else if (kind === "highlights" || kind === "excerpts") {
        value.highlights = parseHighlights(j, kind === "excerpts").slice(
          0,
          limit,
        );
        count = (value.highlights as unknown[]).length;
        meaningful =
          kind === "highlights"
            ? count > 0
            : j?.code === 0 &&
              !(rawCommunityListLength(j, kind) > 0 && count === 0);
        more = kind === "excerpts" && metadata.has_more === true;
      } else if (kind === "circle_topics") {
        value.topics = parseTopics(j).slice(0, limit);
        count = (value.topics as unknown[]).length;
        meaningful =
          j?.code === 0 &&
          !(rawCommunityListLength(j, kind) > 0 && count === 0);
        const useUserTopics = Boolean(asArray(metadata.user_topic).length > 0);
        more = useUserTopics && metadata.has_more === true;
      } else if (kind === "circle_forum") {
        const forum = findForum(metadata.forum_data ?? j);
        if (forum) {
          value.forum_id = String(forum.forum_id);
          value.forum = {
            title: cleanText(forum.title, 120) || undefined,
            cover: cleanText(forum.cover, 512) || undefined,
            join_count: optionalInt(forum.join_count),
            post_count: optionalInt(forum.post_count),
            topic_count: optionalInt(forum.topic_count),
            relative_id: cleanText(forum.relative_id, 24) || undefined,
            relative_type: optionalInt(forum.relative_type),
            deleted: optionalFlag(forum.deleted),
            not_allowed_add_book: optionalFlag(forum.not_allowed_add_book),
            item_related_count: optionalInt(
              metadata.item_related_count ?? j.item_related_count,
            ),
            has_hot_comment: optionalFlag(
              metadata.has_hot_comment ?? j.has_hot_comment,
            ),
          };
          count = 1;
          meaningful = true;
        }
      } else {
        const p = parseComments(j, { lane: "public" });
        value.comments = p.comments.slice(0, limit);
        count = (value.comments as unknown[]).length;
        if (p.total !== undefined) value.total = p.total;
        if (p.score_summary) value.score_summary = p.score_summary;
        meaningful =
          j?.code === 0 &&
          !(rawCommunityListLength(j, kind) > 0 && count === 0);
        if (p.nextRawCursor && count > 0)
          value.next_raw_cursor = p.nextRawCursor;
        const nextOffset = effectiveOffset + count;
        const offsetPagingSupported =
          !["book_reviews", "para_comments", "replies"].includes(kind) ||
          Boolean(r.fallbackUsed);
        if (count > 0) {
          if (p.nextRawCursor) more = p.hasMore ?? true;
          else if (offsetPagingSupported)
            more =
              p.hasMore ??
              (p.total !== undefined
                ? nextOffset < Number(p.total)
                : count >= limit);
          else more = false;
        }
      }
      const nextOffset = effectiveOffset + count;
      value.returned = count;
      value.has_more = !nonPaginated && more && count > 0;
      value.next_offset = value.has_more ? nextOffset : null;
      if (value.has_more && (r.fallbackUsed || kind === "topic_comments")) {
        const fbNext = toInt(metadata.next_offset, 0);
        if (fbNext > effectiveOffset) value.next_offset = fbNext;
      }
      if (!value.has_more) delete value.next_raw_cursor;
      return { value, meaningful, trace: r.trace };
    },
  });
  const { next_raw_cursor, ...cleanValue } = snap.value as Record<
    string,
    unknown
  >;
  const nextCursor =
    cleanValue.has_more && next_raw_cursor
      ? btoa(
          encodeURIComponent(
            JSON.stringify({
              c: next_raw_cursor,
              o: cleanValue.next_offset,
            }),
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

function findForum(
  obj: unknown,
  depth = 0,
): Record<string, unknown> | undefined {
  if (!obj || typeof obj !== "object" || depth > 10) return undefined;
  if (
    !Array.isArray(obj) &&
    Object.prototype.hasOwnProperty.call(obj, "forum_id")
  ) {
    const v = String(asRecord(obj).forum_id ?? "");
    if (/^\d+$/.test(v)) return asRecord(obj);
  }
  for (const v of Object.values(obj)) {
    const f = findForum(v, depth + 1);
    if (f) return f;
  }
  return undefined;
}
