/**
 * Normalizers for unsigned `reading.snssdk.com` endpoints.
 */
import { asArray, asObject, int, normalizeMediaItem, text, truncate, type JsonObject } from './normalize';

function compact<T extends JsonObject>(obj: T): T {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    if (typeof v === 'string' && v.length === 0) continue;
    out[k] = v;
  }
  return out as T;
}

function asBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v > 0;
  if (typeof v === 'string') return ['1', 'true', 'yes'].includes(v.trim().toLowerCase());
  return false;
}

function stripHighlightTags(raw: string): string {
  return raw.replace(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi, '');
}

function containsQuery(raw: string, needleLower: string): boolean {
  return needleLower.length > 0 && stripHighlightTags(raw).toLowerCase().includes(needleLower);
}

function stablePinExact<T extends JsonObject>(items: T[]): T[] {
  const exact: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (item.exact_match === true) exact.push(item);
    else rest.push(item);
  }
  return [...exact, ...rest];
}

export function normalizeInBookSearch(
  payload: JsonObject,
  args: { book_id: string; query: string; offset: number; count: number; view: 'chapters' | 'snippets' },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const rawResults = asArray(data.search_result);
  const totalHits = int(data.total) ?? 0;
  // Upstream returns has_more as an integer (remaining hits), not a boolean!
  const remainingRaw = data.has_more;
  const hasMore = asBool(remainingRaw);
  const upstreamNext = int(data.nextOffset ?? data.next_offset);
  const needleLower = stripHighlightTags(args.query.trim()).toLowerCase();

  const chapters: JsonObject[] = [];
  const matches: JsonObject[] = [];
  let rawMatchCount = 0;

  for (const entry of rawResults) {
    const ch = asObject(entry);
    if (!ch) continue;
    const item_id = text(ch.item_id);
    const title = text(ch.chapter_title ?? ch.title);
    const titleExact = containsQuery(title, needleLower);
    const order = int(ch.order_id ?? ch.order) ?? undefined;
    const rawHighlights = asArray(ch.search_high_light);
    const exactSnippets: string[] = [];
    const fuzzySnippets: string[] = [];

    for (const h of rawHighlights) {
      const ho = asObject(h);
      if (!ho) continue;
      const snippetText = text(ho.text);
      if (!snippetText) continue;
      rawMatchCount++;
      const snippetExact = containsQuery(snippetText, needleLower);
      const exactMatch = titleExact || snippetExact;
      const clipped = truncate(snippetText, 240);
      if (snippetExact) exactSnippets.push(clipped);
      else fuzzySnippets.push(clipped);
      const posList = asArray(ho.content_highlight_list);
      const firstPos = asObject(posList[0]);
      const redir = asObject(firstPos?.content_redirect_position);
      const paraIndex = int(redir?.startParaId);
      matches.push(
        compact({
          item_id,
          chapter_title: title,
          order,
          paragraph_index: paraIndex ?? undefined,
          text: clipped,
          exact_match: exactMatch,
        }),
      );
    }

    if (item_id || title) {
      const snippets = [...exactSnippets, ...fuzzySnippets];
      const chapterExact = titleExact || exactSnippets.length > 0;
      chapters.push(
        compact({
          item_id,
          title,
          order,
          hit_count: snippets.length,
          exact_match: chapterExact,
          snippets,
        }),
      );
    }
  }

  const nextOffset =
    hasMore && upstreamNext !== null && upstreamNext > args.offset
      ? upstreamNext
      : hasMore && rawMatchCount > 0
        ? args.offset + rawMatchCount
        : null;

  if (args.view === 'snippets') {
    const orderedMatches = stablePinExact(matches);
    return {
      book_id: args.book_id,
      query: args.query,
      view: 'snippets',
      total_hits: totalHits,
      offset: args.offset,
      returned: orderedMatches.length,
      has_more: nextOffset !== null,
      next_offset: nextOffset,
      matches: orderedMatches,
    };
  }

  const orderedChapters = stablePinExact(chapters);
  return {
    book_id: args.book_id,
    query: args.query,
    view: 'chapters',
    total_hits: totalHits,
    offset: args.offset,
    returned: orderedChapters.length,
    returned_hits: rawMatchCount,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    chapters: orderedChapters,
  };
}

export function normalizeBookHighlights(payload: JsonObject, book_id: string): JsonObject {
  const data = asObject(payload.data) ?? {};
  const highlights: JsonObject[] = [];
  for (const rawItem of asArray(data.highlight_items)) {
    const item = asObject(rawItem);
    if (!item) continue;
    const item_id = text(item.item_id);
    const totalItemComments = int(item.highlight_comment_num) ?? undefined;
    for (const rawPara of asArray(item.highlight_paras)) {
      const para = asObject(rawPara);
      if (!para) continue;
      const content = text(para.content);
      if (!content) continue;
      const tag = asObject(para.tag);
      const pos = asObject(para.position);
      const paraIndex = int(pos?.start_container_index);
      highlights.push(
        compact({
          item_id,
          content: truncate(content, 400),
          comment_count: int(para.comment_cnt) ?? totalItemComments,
          tag: text(tag?.text) || undefined,
          paragraph_index: paraIndex ?? undefined,
        }),
      );
    }
  }
  return {
    book_id,
    mode: 'highlights',
    highlights,
  };
}

export function normalizeBookExcerpts(
  payload: JsonObject,
  args: { book_id: string; offset: number; limit: number },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const excerpts: JsonObject[] = [];
  for (const raw of asArray(data.excerpt_data)) {
    const item = asObject(raw);
    if (!item) continue;
    const content = text(item.content ?? item.text ?? item.excerpt_content);
    if (!content) continue;
    excerpts.push(
      compact({
        id: text(item.excerpt_id ?? item.id) || undefined,
        item_id: text(item.item_id) || undefined,
        chapter_title: text(item.chapter_title ?? item.title) || undefined,
        content: truncate(content, 500),
        digg_count: int(item.digg_count ?? item.like_count) ?? undefined,
        comment_count: int(item.comment_count ?? item.comment_cnt) ?? undefined,
      }),
    );
  }
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && excerpts.length > 0
        ? args.offset + excerpts.length
        : null;
  return {
    book_id: args.book_id,
    mode: 'excerpts',
    total: int(data.count) ?? excerpts.length,
    offset: args.offset,
    returned: excerpts.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    excerpts,
  };
}

function normalizeReply(raw: unknown): JsonObject | null {
  const r = asObject(raw);
  if (!r) return null;
  const user = asObject(r.user_info) ?? {};
  const body = text(r.text);
  if (!body) return null;
  return compact({
    reply_id: text(r.reply_id ?? r.comment_id) || undefined,
    text: truncate(body, 400),
    user_name: text(user.user_name ?? user.name) || undefined,
    commenter_id: text(user.user_id) || undefined,
    is_author: user.is_author === true ? true : undefined,
    digg_count: int(r.digg_count) ?? undefined,
    created_at: int(r.create_timestamp) ?? undefined,
  });
}

export function normalizePublicComment(raw: unknown, includeReplies = false): JsonObject | null {
  const c = asObject(raw);
  if (!c) return null;
  const user = asObject(c.user_info) ?? {};
  const replies = includeReplies
    ? asArray(c.reply_list)
        .map(normalizeReply)
        .filter((x): x is JsonObject => x !== null)
        .slice(0, 5)
    : undefined;
  const score = int(c.score);
  return compact({
    id: text(c.comment_id) || undefined,
    item_id: text(c.item_id) || undefined,
    text: truncate(text(c.text), 800),
    score: score !== null && score > 0 ? score : undefined,
    digg_count: int(c.digg_count) ?? undefined,
    reply_count: int(c.reply_count ?? c.reply_cnt) ?? undefined,
    user_name: text(user.user_name ?? user.name) || undefined,
    commenter_id: text(user.user_id) || undefined,
    is_author: user.is_author === true ? true : undefined,
    has_author_digg: c.has_author_digg === true ? true : undefined,
    read_duration: int(c.read_duration) ?? undefined,
    created_at: int(c.create_timestamp) ?? undefined,
    replied: c.has_reply === true ? true : undefined,
    replies: replies?.length ? replies : undefined,
  });
}

export function normalizePublicBookComments(
  payload: JsonObject,
  args: { book_id: string; count: number; offset: number; include_replies: boolean; include_hot: boolean },
): JsonObject {
  let data = asObject(payload.data) ?? {};
  if (!Array.isArray(data.comment) && asObject(data.data)) data = asObject(data.data)!;
  const comments = asArray(data.comment)
    .map((c) => normalizePublicComment(c, args.include_replies))
    .filter((x): x is JsonObject => x !== null);
  const hotComments = args.include_hot
    ? asArray(data.hot_comment ?? data.hot_comments)
        .map((c) => normalizePublicComment(c, args.include_replies))
        .filter((x): x is JsonObject => x !== null)
    : undefined;
  const highlightTags = asArray(data.highlight_tags)
    .map((t) => (typeof t === 'string' ? t.trim() : text(asObject(t)?.text ?? asObject(t)?.name)))
    .filter(Boolean)
    .slice(0, 12);
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && comments.length > 0
        ? args.offset + comments.length
        : null;
  return {
    book_id: args.book_id,
    ...compact({
      total_count: int(data.comment_cnt) ?? undefined,
      score_count: int(data.score_cnt) ?? undefined,
      score_context: text(data.context) || undefined,
      session_id: text(data.session_id) || undefined,
      highlight_tags: highlightTags.length ? highlightTags : undefined,
      hot_comments: hotComments?.length ? hotComments : undefined,
    }),
    offset: args.offset,
    count: args.count,
    returned: comments.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    comments,
  };
}

export function normalizePublicChapterComments(
  payload: JsonObject,
  args: { book_id: string; item_id: string; count: number; offset: number; include_replies: boolean },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const comments = asArray(data.comment)
    .map((c) => normalizePublicComment(c, args.include_replies))
    .filter((x): x is JsonObject => x !== null);
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && comments.length > 0
        ? args.offset + comments.length
        : null;
  return {
    book_id: args.book_id,
    item_id: args.item_id,
    mode: 'comments',
    total_count: int(data.comment_cnt ?? data.show_comment_cnt) ?? comments.length,
    offset: args.offset,
    returned: comments.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    comments,
  };
}

export function normalizeBulletComments(
  payload: JsonObject,
  args: { book_id?: string; item_id: string; offset: number; count: number },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const bullets: JsonObject[] = [];
  for (const raw of asArray(data.comments)) {
    const entry = asObject(raw);
    if (!entry) continue;
    const inner = asObject(entry.comment) ?? {};
    const user = asObject(inner.user_info) ?? {};
    const body = text(inner.text ?? entry.text);
    if (!body) continue;
    bullets.push(
      compact({
        id: text(entry.comment_id ?? inner.comment_id) || undefined,
        rank: int(entry.rank) ?? undefined,
        is_clock_in: entry.is_clock_in_comment === true ? true : undefined,
        clock_in_at: int(entry.clock_in_time) ?? undefined,
        text: truncate(body, 400),
        user_name: text(user.user_name ?? user.name) || undefined,
        commenter_id: text(user.user_id) || undefined,
        digg_count: int(inner.digg_count) ?? undefined,
        created_at: int(inner.create_timestamp) ?? undefined,
      }),
    );
  }
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && bullets.length > 0
        ? args.offset + bullets.length
        : null;
  return {
    ...(args.book_id ? { book_id: args.book_id } : {}),
    item_id: args.item_id,
    mode: 'bullets',
    total_count: int(data.count) ?? bullets.length,
    offset: args.offset,
    returned: bullets.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    bullets,
  };
}

function normalizeCircleTopic(raw: unknown, pinned = false): JsonObject | null {
  const t = asObject(raw);
  if (!t) return null;
  const title = text(t.topic_title ?? t.title ?? t.big_title);
  const content = text(t.pure_content ?? t.topic_content);
  if (!title && !content) return null;
  const user = asObject(t.user_info) ?? {};
  return compact({
    topic_id: text(t.topic_id) || undefined,
    title: title ? truncate(title, 160) : undefined,
    content: content ? truncate(content, 400) : undefined,
    pinned: pinned ? true : undefined,
    comment_count: int(t.comment_count) ?? undefined,
    digg_count: int(t.digg_count) ?? undefined,
    visit_count: int(t.visit_count) ?? undefined,
    user_name: text(user.user_name ?? user.name) || undefined,
    commenter_id: text(user.user_id ?? t.user_id) || undefined,
    created_at: int(t.create_time ?? t.create_timestamp) ?? undefined,
  });
}

export function normalizeBookCircleTopics(
  payload: JsonObject,
  args: { book_id: string; offset: number; count: number; include_pinned?: boolean },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const topics = asArray(data.user_topic)
    .map((x) => normalizeCircleTopic(x, false))
    .filter((x): x is JsonObject => x !== null);
  const pinned = args.include_pinned
    ? asArray(data.op_topic)
        .map((x) => normalizeCircleTopic(x, true))
        .filter((x): x is JsonObject => x !== null)
        .slice(0, 10)
    : undefined;
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && topics.length > 0
        ? args.offset + topics.length
        : null;
  return {
    book_id: args.book_id,
    mode: 'topics',
    topic_count: int(data.topic_count) ?? topics.length,
    offset: args.offset,
    returned: topics.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    topics,
    ...(pinned?.length ? { pinned_topics: pinned } : {}),
  };
}

export function normalizeBookCircleComments(
  payload: JsonObject,
  args: { book_id: string; offset: number; count: number },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const commentContainer = asObject(data.comment);
  const rawList = Array.isArray(data.comment)
    ? data.comment
    : asArray(commentContainer?.comment);
  const discussions = rawList
    .map((c) => normalizePublicComment(c, true))
    .filter((x): x is JsonObject => x !== null);
  const pinned = asArray(data.op_topic)
    .map((x) => normalizeCircleTopic(x, true))
    .filter((x): x is JsonObject => x !== null)
    .slice(0, 8);
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && discussions.length > 0
        ? args.offset + discussions.length
        : null;
  return {
    book_id: args.book_id,
    mode: 'comments',
    ...(int(data.topic_count) !== null ? { topic_count: int(data.topic_count)! } : {}),
    total_count: int(data.count) ?? discussions.length,
    offset: args.offset,
    returned: discussions.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    discussions,
    ...(pinned.length ? { pinned_topics: pinned } : {}),
  };
}

// Phase 2 normalizers

export function normalizeCharacterSearch(payload: JsonObject, query: string): JsonObject {
  const data = asObject(payload.data) ?? {};
  const groups: JsonObject[] = [];
  for (const rawGroup of asArray(data.character_groups)) {
    const g = asObject(rawGroup);
    if (!g) continue;
    const book_id = text(g.book_id);
    const book_name = text(g.book_name);
    const characters: JsonObject[] = [];
    for (const rawChar of asArray(g.characters)) {
      const c = asObject(rawChar);
      if (!c) continue;
      const info = asObject(c.user_info) ?? {};
      const base = asObject(info.base_info) ?? {};
      const expandExtra = asObject(info.expand_extra) ?? {};
      const stat = asObject(c.user_stat) ?? {};
      const statExtra = asObject(stat.extra) ?? {};
      const tag = asObject(c.user_tag) ?? {};
      const hl = asObject(c.high_light) ?? {};
      const character_id =
        text(expandExtra.pack_user_id) || text(base.user_id) || text(info.user_id) || text(c.user_id);
      const name = text(base.user_name) || text(hl.text);
      if (!character_id && !name) continue;
      characters.push(
        compact({
          character_id: character_id || undefined,
          name: name || undefined,
          matched: text(hl.text) ? true : undefined,
          avatar: text(base.user_avatar) || undefined,
          discussion_count: int(statExtra.discussion_count) ?? undefined,
          forum_id: text(statExtra.related_forum_id) || undefined,
          is_author: tag.is_author === true ? true : undefined,
        }),
      );
    }
    if (book_id || book_name || characters.length) {
      groups.push(
        compact({
          book_id: book_id || undefined,
          book_name: book_name || undefined,
          characters,
        }),
      );
    }
  }
  const hasMore = asBool(data.has_more);
  const rawNextCursor = text(data.next_cursor);
  // Never fabricate a fake next_cursor when upstream omits it.
  const nextCursor = hasMore && rawNextCursor ? rawNextCursor : null;
  return {
    query,
    total: int(data.total) ?? groups.length,
    returned: groups.length,
    has_more: hasMore,
    next_cursor: nextCursor,
    groups,
  };
}

export function normalizePublicBookList(payload: JsonObject, ranked = false): JsonObject[] {
  const rawList = Array.isArray(payload.data)
    ? payload.data
    : asArray(asObject(payload.data)?.data ?? asObject(payload.data)?.book_info);
  const items: JsonObject[] = [];
  let rank = 0;
  for (const entry of rawList) {
    const obj = asObject(entry);
    if (!obj) continue;
    const item = normalizeMediaItem(obj, 'book');
    if (!item) continue;
    rank++;
    const first_item_id = text(obj.first_chapter_item_id ?? obj.first_pass_item) || undefined;
    items.push(
      compact({
        ...item,
        rank: ranked ? rank : undefined,
        first_item_id,
      }),
    );
  }
  return items;
}

export function normalizeHotWordEntries(payload: JsonObject): JsonObject[] {
  const items: JsonObject[] = [];
  const seen = new Set<string>();
  const rawList = Array.isArray(payload.data) ? payload.data : asArray(asObject(payload.data)?.data);
  for (const raw of rawList) {
    const obj = asObject(raw);
    if (!obj) continue;
    const title = text(obj.tag_title ?? obj.word ?? obj.keyword ?? obj.title);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    const dataVal = text(obj.data);
    items.push(
      compact({
        title,
        is_hot: asBool(obj.is_hot) ? true : undefined,
        book_id: /^\d{6,24}$/.test(dataVal) ? dataVal : undefined,
        tag_type: int(obj.tag_type) ?? undefined,
      }),
    );
  }
  return items;
}

export function normalizeSearchCues(payload: JsonObject): JsonObject[] {
  const list = Array.isArray(payload.data_v1) && payload.data_v1.length
    ? payload.data_v1
    : asObject(payload.data)
      ? [payload.data]
      : [];
  const cues: JsonObject[] = [];
  for (const raw of list) {
    const obj = asObject(raw);
    if (!obj) continue;
    const body = text(obj.text ?? obj.display_text);
    if (!body) continue;
    const queryTypes = asArray(obj.query_types).map((x) => text(x)).filter(Boolean);
    cues.push(
      compact({
        text: body,
        display_text: text(obj.display_text) || undefined,
        book_id: /^\d{6,24}$/.test(text(obj.book_id)) ? text(obj.book_id) : undefined,
        word_type: int(obj.word_type) ?? undefined,
        is_default: obj.is_default === true ? true : undefined,
        query_types: queryTypes.length ? queryTypes : undefined,
      }),
    );
  }
  return cues;
}

export function normalizeUrgeUpdate(payload: JsonObject): JsonObject | undefined {
  const data = asObject(payload.data);
  if (!data) return undefined;
  const total = int(data.total_cnt);
  const urgeText = text(data.urged_text);
  if (total === null && !urgeText) return undefined;
  return compact({
    urge_update_count: total ?? 0,
    urge_update_text: urgeText ? truncate(urgeText, 120) : undefined,
  });
}

export function normalizeVideoCategories(payload: JsonObject): JsonObject {
  const data = asObject(payload.data) ?? {};
  const categories: JsonObject[] = [];
  for (const raw of asArray(data.category_list)) {
    const obj = asObject(raw);
    if (!obj) continue;
    const name = text(obj.name ?? obj.category_name);
    if (!name) continue;
    categories.push(
      compact({
        id: text(obj.category_id ?? obj.id) || undefined,
        name,
      }),
    );
  }
  return {
    available: categories.length > 0,
    categories,
  };
}

// Phase 3 normalizers

export function normalizeMediaItemComments(
  payload: JsonObject,
  args: { book_id: string; item_id: string; kind: 'audio' | 'comic'; offset: number; count: number },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const comments = asArray(data.comment)
    .map((c) => normalizePublicComment(c, true))
    .filter((x): x is JsonObject => x !== null);
  const hasMore = asBool(data.has_more);
  const nextRaw = int(data.next_offset);
  const nextOffset =
    hasMore && nextRaw !== null && nextRaw > args.offset
      ? nextRaw
      : hasMore && comments.length > 0
        ? args.offset + comments.length
        : null;
  return {
    book_id: args.book_id,
    item_id: args.item_id,
    kind: args.kind,
    total_count: int(data.comment_cnt) ?? comments.length,
    offset: args.offset,
    returned: comments.length,
    has_more: nextOffset !== null,
    next_offset: nextOffset,
    comments,
  };
}

export function normalizeAudioDanmaku(
  payload: JsonObject,
  args: { book_id: string; item_id: string; start_time: number; offset: number; limit: number },
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const all = asArray(data.comments)
    .map((raw): JsonObject | null => {
      const c = asObject(raw);
      if (!c) return null;
      const body = text(c.text);
      if (!body) return null;
      const user = asObject(c.user_info) ?? {};
      return compact({
        id: text(c.comment_id) || undefined,
        text: truncate(body, 300),
        user_name: text(user.user_name ?? user.name) || undefined,
        commenter_id: text(user.user_id) || undefined,
        digg_count: int(c.digg_count) ?? undefined,
        offset_ms: int(c.start_time ?? c.offset_time ?? c.progress) ?? undefined,
        created_at: int(c.create_timestamp) ?? undefined,
      });
    })
    .filter((x): x is JsonObject => x !== null);
  const start = Math.max(0, Math.min(args.offset, all.length));
  const danmaku = all.slice(start, start + args.limit);
  const end = start + danmaku.length;
  const moreInWindow = end < all.length;
  const upstreamMore = asBool(data.has_more);
  const nextStart = int(data.next_start_time);
  const nextWindowStart = !moreInWindow && upstreamMore && nextStart !== null ? nextStart : null;
  return {
    book_id: args.book_id,
    item_id: args.item_id,
    kind: 'audio_danmaku',
    total_count: all.length,
    start_time: args.start_time,
    cur_end_time: int(data.cur_end_time),
    next_start_time: nextWindowStart,
    offset: start,
    returned: danmaku.length,
    has_more: moreInWindow || nextWindowStart !== null,
    next_offset: moreInWindow ? end : null,
    danmaku,
  };
}
