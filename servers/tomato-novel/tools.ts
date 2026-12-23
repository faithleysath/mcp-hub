/**
 * MCP server definition for tomato-novel-mcp: read-only novel-sound interface tools.
 */
import { defineTool, ToolFault } from '../../shared/mcp';
import { freshnessSchema, makeFreshness, TOMATO_TTL } from '../../shared/tomato';
import { z } from 'zod';
import { UpstreamError, type NovelSoundReader } from './client';
import * as N from './normalize';
import * as P from './public-apis';
import * as PN from './public-normalize';
import { withPublicBudget } from './public-client';
import { chapterCache, CHAPTER_TTL_MS, directoryCache, DIRECTORY_TTL_MS } from './cache';
import { bookIdPattern, resolveLink } from './resolve-link';
import { listInput, listReadApis } from './read-apis';

/** Keep serialized UTF-8 tool results strictly within 48 KiB (well under Code Mode's 128 KiB limit). */
const MAX_RESULT_BYTES = 48 * 1024;
const te = new TextEncoder();
const utf8Bytes = (s: string) => te.encode(s).length;
function safeSlice(s: string, end: number): string {
  if (end <= 0) return '';
  if (end >= s.length) return s;
  const code = s.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? s.slice(0, end - 1) : s.slice(0, end);
}

const id = z.union([z.string().regex(/^\d{1,20}$/), z.int().nonnegative()]).transform(String);
const offset = z.int().min(0).max(10_000_000).default(0);
const page = (size: number) => ({ offset, limit: z.int().min(1).max(200).default(size) });
const tabCodes = {
  search: { all: 1, audio: 2, book: 3, community: 4, fulltext: 5, user: 6, manga: 8, video: 11, shop: 13 },
  home: { book: 2, audio: 5, drama: 8, manga: 9, video: 16, manju: 24 },
};
function tab(map: Record<string, number>, fallback: string, desc?: string) {
  const schema = z.union([z.enum(Object.keys(map)), z.literal(Object.values(map))])
    .default(fallback).transform(v => typeof v === 'number' ? v : map[v]);
  return desc ? schema.describe(desc) : schema;
}

const cursor = { has_more: z.boolean(), next_offset: z.int().nullable() };
const named = z.looseObject({ id: z.string(), title: z.string().optional() });
const str = z.string(), num = z.number(), bool = z.boolean();
const pageResult = { total: num, offset: num, returned: num, ...cursor };
const work = named.extend({ kind: str, author: str.optional(), cover: str.optional() });
const category = z.looseObject({ id: str.optional(), name: str.optional() });
const param = z.looseObject({ name: str, type: str, description: str });
const replyItem = z.looseObject({
  reply_id: str.optional(),
  text: str,
  user_name: str.optional(),
  commenter_id: str.optional(),
  is_author: bool.optional(),
  digg_count: num.optional(),
  created_at: num.optional(),
});
const commentItem = z.looseObject({
  id: str.optional(),
  item_id: str.optional(),
  text: str.optional(),
  score: num.optional(),
  digg_count: num.optional(),
  reply_count: num.optional(),
  user_name: str.optional(),
  commenter_id: str.optional(),
  is_author: bool.optional(),
  has_author_digg: bool.optional(),
  read_duration: num.optional(),
  created_at: num.optional(),
  replied: bool.optional(),
  replies: z.array(replyItem).optional(),
});
const circleTopicItem = z.looseObject({
  topic_id: str.optional(),
  title: str.optional(),
  content: str.optional(),
  pinned: bool.optional(),
  comment_count: num.optional(),
  digg_count: num.optional(),
  visit_count: num.optional(),
  user_name: str.optional(),
  commenter_id: str.optional(),
  created_at: num.optional(),
});
const fresh = { freshness: freshnessSchema };
const outputs = {
  get_homepage: z.looseObject({
    tab_type: num, tab_title: str, items: z.array(work), channels: z.array(z.object({ tab_type: num, title: str })),
    session_id: str, cell_id: str, used_series_feed: bool, next_page_hint: str.optional(), ...cursor, ...fresh,
  }),
  get_categories: z.looseObject({
    mode: z.enum(['default', 'selection', 'video']).optional(),
    category_tab: num, available: bool.optional(), hot_categories: z.array(category).optional(),
    categories: z.array(category.extend({ selection: str.optional(), book_num: num.optional(), cover: str.optional() })),
    ...pageResult, ...fresh,
  }),
  get_hot_search: z.looseObject({
    mode: z.enum(['rank', 'words', 'tags', 'cues']).optional(),
    topics: z.array(z.looseObject({ title: str, hot: str.optional(), reason: str.optional() })).optional(),
    words: z.array(z.looseObject({ title: str, is_hot: bool.optional(), book_id: str.optional(), tag_type: num.optional() })).optional(),
    tags: z.array(z.looseObject({ title: str, is_hot: bool.optional(), book_id: str.optional(), tag_type: num.optional() })).optional(),
    cues: z.array(z.looseObject({
      text: str, display_text: str.optional(), book_id: str.optional(),
      word_type: num.optional(), is_default: bool.optional(), query_types: z.array(str).optional(),
    })).optional(),
    ...fresh,
  }),
  get_rank_catalog: z.looseObject({
    available: bool, rank_id: str, ranks: z.array(z.object({ name: str, algo_type: num })),
    categories: z.array(z.object({ id: str, name: str })), ...fresh,
  }),
  get_rank_board: z.looseObject({
    rank_id: str, rank_name: str.nullable(), algo_type: num, category_id: str, offset: num, count: num,
    items: z.array(work.extend({ rank: num })).optional(), has_more: bool, next_offset: num.nullable().optional(), ...fresh,
  }),
  get_audio_source: z.looseObject({
    book_id: str, item_id: str, tone_id: str, available: bool, message: str.optional(),
    url: str.optional(), backup_url: str.optional(), is_encrypt: bool.optional(), encryption_key: str.optional(),
    duration_seconds: num.optional(), url_valid_seconds: num.optional(), ...fresh,
  }),
  get_chapter_timeline: z.looseObject({
    item_id: str, tone_id: str, genre: num, view: z.enum(['cues', 'timepoints']).optional(),
    available: bool, cue_count: num,
    cues: z.array(z.object({ start_ms: num, text: str })),
    timepoints: z.array(z.looseObject({
      start_ms: num, para_index: num.optional(), element_index: num.optional(), element_order: num.optional(),
    })).optional(),
    ...pageResult, ...fresh,
  }),
  get_series_detail: z.looseObject({
    series_id: str, view: z.enum(['detail', 'related', 'related_books']).optional(),
    title: str.optional(), intro: str.optional(), episode_count: num.optional(),
    episodes: z.array(z.looseObject({
      vid: str.optional(), index: num.optional(), title: str.optional(), duration_seconds: num.optional(),
    })),
    related_series: z.array(work).optional(),
    related_books: z.array(work).optional(),
    ...pageResult, ...fresh,
  }),
  get_manga_images: z.looseObject({ item_id: str, book_id: str, count: num, images: z.array(str), ...pageResult, ...fresh }),
  get_book_comments: z.looseObject({
    book_id: str, total_count: num.optional(), score_count: num.optional(), score_context: str.optional(),
    session_id: str.optional(), highlight_tags: z.array(str).optional(),
    offset: num, count: num, returned: num.optional(), has_more: bool, next_offset: num.nullable().optional(),
    comments: z.array(commentItem).optional(),
    hot_comments: z.array(commentItem).optional(),
    ...fresh,
  }),
  get_chapter_reviews: z.looseObject({
    item_id: str, comment_source: num, available: bool, total: num,
    paragraphs: z.array(z.looseObject({ paragraph_index: num, count: num, comment_ids: z.array(str).optional() })).optional(), ...fresh,
  }),
  get_related_works: z.looseObject({
    book_id: str,
    mode: z.enum(['related', 'reader', 'rank']).optional(),
    count: num,
    offset: num.optional(),
    returned: num.optional(),
    has_more: bool.optional(),
    next_offset: num.nullable().optional(),
    items: z.array(work.extend({ rank: num.optional(), first_item_id: str.optional() })),
    ...fresh,
  }),
  get_author_profile: z.looseObject({
    user_id: str.optional(), name: str.optional(), description: str.optional(), follower_count: num.optional(),
    works: z.array(named.partial()), ...pageResult, ...fresh,
  }),
  get_chapter_summaries: z.looseObject({
    book_id: str, summaries: z.array(z.object({ item_id: str, summary: str, truncated: bool })),
    returned: num, missing_item_ids: z.array(str), ...fresh,
  }),
  get_item_info: z.looseObject({
    item_id: str, book_id: str, book_title: str, author: str, title: str,
    chapter_number: num.nullable(), word_count: num.nullable(), version: str,
    publish_time: num.nullable().optional(), ...fresh,
  }),
  get_book_adaptation: z.looseObject({
    book_id: str, matched: bool, series_id: str.nullable(), last_matched_item_id: str.nullable(),
    chapters: z.array(z.object({ item_id: str, series_id: str, video_id: str })), ...pageResult, ...fresh,
  }),
  get_category_results: z.looseObject({
    items: z.array(z.looseObject({ book_id: str, title: str, author: str, author_id: str, abstract: str })),
    returned: num, next_cursor: str.nullable(), has_more: bool, filters: z.array(z.unknown()), ...fresh,
  }),
  list_read_apis: z.looseObject({
    total: num, returned: num, ...cursor, categories: z.array(str), usage_tip: str,
    apis: z.array(z.looseObject({
      path: str, category: str, summary: str, path_params: z.array(param), query_params: z.array(param),
    })), ...fresh,
  }),
  call_read_api: z.looseObject({ data: z.unknown().optional(), code: z.unknown().optional(), preview: z.unknown().optional(), ...fresh }),
  resolve_link: z.strictObject({ kind: z.literal('book'), book_id: z.string().regex(bookIdPattern), ...fresh }),
  search_works: z.looseObject({
    query: z.string(), tab_type: z.int(), tab_title: str.optional(),
    items: z.array(named.extend({
      kind: z.string(), cover: str.optional(), word_count: num.optional(), score: num.optional(),
      matches: z.array(z.looseObject({
        item_id: str.optional(), chapter_order: num.optional(), paragraph_id: num.optional(), snippet: str.optional(),
      })).optional(),
    })),
    tabs: z.array(z.object({ tab_type: z.int(), title: str })).optional(),
    unfiltered_next_offset: z.int().optional(),
    ...cursor, ...fresh,
  }),
  get_book_detail: z.looseObject({
    id: z.string(),
    title: z.string().optional(),
    author: z.looseObject({
      name: z.string(),
      id: z.string(),
      avatar: str.optional(),
      description: str.optional(),
      can_follow: bool.optional(),
    }),
    abstract: str.optional(),
    cover: str.optional(),
    category: str.optional(),
    categories: z.array(str).optional(),
    tags: z.array(str).optional(),
    score: num.optional(),
    status: str.optional(),
    creation_status: num.optional(),
    word_count: num.optional(),
    chapter_count: num.optional(),
    read_count: str.optional(),
    read_label: str.optional(),
    listen_count: num.optional(),
    first_chapter_id: str.optional(),
    first_chapter_title: str.optional(),
    last_chapter_id: str.optional(),
    last_chapter_title: str.optional(),
    last_update_time: num.optional(),
    source: str.optional(),
    author_id: str.optional(),
    stats: z.looseObject({
      urge_update_count: num,
      urge_update_text: str.optional(),
    }).optional(),
    ...fresh,
  }),
  get_book_directory: z.looseObject({
    book_id: z.string(),
    book_title: str.optional(),
    author: str.optional(),
    cover: str.optional(),
    view: z.enum(['chapters', 'outline']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    total_chapters: z.int(),
    total_volumes: z.int().optional(),
    offset: z.int(),
    returned: z.int(),
    matched_index: z.int().nullable().optional(),
    matched_item_id: str.optional(),
    prev_item_id: str.nullable().optional(),
    next_item_id: str.nullable().optional(),
    volumes: z.array(z.looseObject({
      volume: str, start_index: z.int(), end_index: z.int(), chapter_count: z.int(),
      first_item_id: str, first_title: str, last_item_id: str, last_title: str,
    })).optional(),
    chapters: z.array(z.looseObject({
      index: z.int(), item_id: z.string().optional(), title: z.string().optional(),
      volume: str.optional(), word_count: num.optional(), version: str.optional(),
    })),
    ...cursor, ...fresh,
  }),
  get_chapter_content: z.looseObject({
    item_id: z.string(), title: str.optional(), content_decrypted: bool.optional(),
    format: z.enum(['text', 'html']), content: z.string(), offset: z.int(),
    returned_chars: z.int(), total_chars: z.int(), truncated: z.boolean(),
    anchor_matched: bool.optional(), anchor_offset: z.int().optional(),
    occurrence: z.int().optional(), total_occurrences: z.int().optional(),
    nav: z.looseObject({
      index: z.int(), total_chapters: z.int(), volume: str.optional(),
      prev_item_id: str.optional(), prev_title: str.optional(),
      next_item_id: str.optional(), next_title: str.optional(),
    }).optional(),
    ...cursor, ...fresh,
  }),
  get_book_tones: z.looseObject({
    book_id: z.string(),
    view: z.enum(['tones', 'detail']).optional(),
    tts_tones: z.array(named),
    audio_tones: z.array(named),
    offline_tts_tones: z.array(named),
    audio_detail: z.looseObject({
      book_id: str.optional(), title: str.optional(), author: str.optional(),
      duration_seconds: num.optional(), listen_count: num.optional(), tone_ids: z.array(str).optional(),
    }).optional(),
    ...fresh,
  }),
  // Phase 1 new tools
  search_in_book: z.looseObject({
    book_id: str, query: str, view: z.enum(['chapters', 'snippets']),
    total_hits: z.int(), offset: z.int(), returned: z.int(), returned_hits: z.int().optional(),
    chapters: z.array(z.looseObject({
      item_id: str, title: str.optional(), order: z.int().optional(), hit_count: z.int(),
      exact_match: bool, snippets: z.array(str),
    })).optional(),
    matches: z.array(z.looseObject({
      item_id: str, chapter_title: str.optional(), order: z.int().optional(), paragraph_index: z.int().optional(),
      text: str, exact_match: bool,
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_book_quotes: z.looseObject({
    book_id: str, mode: z.enum(['highlights', 'excerpts']),
    total: z.int(), offset: z.int(), returned: z.int(),
    highlights: z.array(z.looseObject({
      item_id: str, content: str, comment_count: num.optional(), tag: str.optional(), paragraph_index: z.int().optional(),
    })).optional(),
    excerpts: z.array(z.looseObject({
      id: str.optional(), item_id: str.optional(), chapter_title: str.optional(),
      content: str, digg_count: num.optional(), comment_count: num.optional(),
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_chapter_comments: z.looseObject({
    book_id: str.optional(), item_id: str, mode: z.enum(['comments', 'bullets']),
    total_count: z.int(), offset: z.int(), returned: z.int(),
    comments: z.array(commentItem).optional(),
    bullets: z.array(z.looseObject({
      id: str.optional(), rank: z.int().optional(), is_clock_in: bool.optional(),
      clock_in_at: num.optional(), text: str, user_name: str.optional(),
      commenter_id: str.optional(), digg_count: num.optional(), created_at: num.optional(),
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_book_circle: z.looseObject({
    book_id: str, mode: z.enum(['topics', 'comments']),
    topic_count: num.optional(), total_count: num.optional(),
    offset: z.int(), returned: z.int(),
    topics: z.array(circleTopicItem).optional(),
    discussions: z.array(commentItem).optional(),
    pinned_topics: z.array(circleTopicItem).optional(),
    ...cursor, ...fresh,
  }),
  // Phase 2 new tool
  search_characters: z.looseObject({
    query: str,
    total: z.int(),
    returned: z.int(),
    has_more: bool,
    next_cursor: str.nullable(),
    groups: z.array(z.looseObject({
      book_id: str.optional(),
      book_name: str.optional(),
      characters: z.array(z.looseObject({
        character_id: str.optional(),
        name: str.optional(),
        matched: bool.optional(),
        avatar: str.optional(),
        discussion_count: num.optional(),
        forum_id: str.optional(),
        is_author: bool.optional(),
      })),
    })),
    ...fresh,
  }),
  // Phase 3 new tools
  get_media_comments: z.looseObject({
    book_id: str,
    item_id: str,
    kind: z.enum(['audio', 'comic', 'audio_danmaku']),
    total_count: z.int(),
    offset: z.int().optional(),
    start_time: z.int().optional(),
    cur_end_time: z.int().nullable().optional(),
    next_start_time: z.int().nullable().optional(),
    returned: z.int(),
    comments: z.array(commentItem).optional(),
    danmaku: z.array(z.looseObject({
      id: str.optional(), text: str, user_name: str.optional(), commenter_id: str.optional(),
      digg_count: num.optional(), offset_ms: num.optional(), created_at: num.optional(),
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_series_comments: z.looseObject({
    series_id: str,
    vid: str.optional(),
    comment_id: str.optional(),
    mode: z.enum(['comments', 'hot', 'replies', 'danmaku']),
    available: bool,
    total_count: z.int(),
    returned: z.int(),
    has_more: bool,
    next_cursor: str.nullable(),
    message: str.optional(),
    comments: z.array(commentItem).optional(),
    replies: z.array(commentItem).optional(),
    danmaku: z.array(z.looseObject({
      id: str.optional(), text: str, offset_ms: num.optional(), digg_count: num.optional(),
    })).optional(),
    ...fresh,
  }),
};

function rows(value: unknown): N.JsonObject[] {
  if (!Array.isArray(value) || value.some(row => !N.asObject(row)))
    throw new N.ToolError('invalid_response', '上游未返回预期列表', '核对参数或稍后重试', true);
  return value;
}

function cursorPage(data: N.JsonObject, items: N.JsonObject[]) {
  const next_cursor = N.text(data.nextCursor) || null;
  return {items, returned:items.length, next_cursor, has_more:next_cursor !== null};
}

function paginate(value: N.JsonObject, key: string, args: {offset:number; limit:number}) {
  const all = N.asArray(value[key]);
  const start = Math.min(args.offset, all.length);
  const entries = all.slice(start, start + args.limit);
  const end = start + entries.length;
  return { ...value, [key]: entries, total: all.length, offset:start, returned:entries.length,
    has_more:end < all.length, next_offset:end < all.length ? end : null };
}

const PRIMARY_LIST_KEYS = new Set([
  'chapters',
  'volumes',
  'items',
  'works',
  'episodes',
  'images',
  'cues',
  'comments',
  'highlights',
  'excerpts',
  'topics',
  'discussions',
  'groups',
  'bullets',
  'danmaku',
  'replies',
  'matches',
  'characters',
  'timepoints',
  'related_series',
  'related_books',
]);

function fit(value: N.JsonObject, start: number, bytes: number) {
  // Keep whole entries and stay strictly within 48 KiB UTF-8. Reserve space for continuation metadata.
  const arrays = Object.entries(value)
    .filter(([, v]) => Array.isArray(v))
    .map(([key, v]) => ({ key, list: v as unknown[], size: utf8Bytes(JSON.stringify(v)) }))
    .sort((a, b) => b.size - a.size);
  let excess = bytes - MAX_RESULT_BYTES + 256;
  for (const { key, list } of arrays) {
    if (excess <= 0) break;
    let dropped = 0;
    while (list.length && excess > 0) {
      excess -= utf8Bytes(JSON.stringify(list.pop())) + 1;
      dropped++;
    }
    if (!dropped) continue;
    value.truncated = true;
    const primary = PRIMARY_LIST_KEYS.has(key) || (key === 'categories' && 'category_tab' in value);
    // Opaque upstream cursors identify the next page, so never emit one that would skip dropped entries.
    if ('next_cursor' in value) {
      if (primary) {
        value.returned = list.length;
        value.next_cursor = null;
        value.has_more = true;
        value.message = '结果超过 48 KiB 已截断，请缩小 count/limit 重新获取当前页以避免跳过条目。';
      }
      continue;
    }
    if (key === 'summaries') {
      value.returned = list.length;
      value.message = '预览过长，请分批查询。';
      continue;
    }
    if (primary || !('has_more' in value)) {
      const more = primary && list.length > 0;
      Object.assign(value, { returned: list.length, has_more: more, next_offset: more ? start + list.length : null });
      if ('next_start_time' in value) value.next_start_time = null;
      if (primary && !more) value.message = '首条数据过大，请缩小查询范围。';
    }
  }
  if (utf8Bytes(JSON.stringify(value)) <= MAX_RESULT_BYTES) return;
  for (const field of [value, N.asObject(value.author)]) {
    if (!field) continue;
    for (const [key, v] of Object.entries(field))
      if (key !== 'content' && key !== 'next_cursor' && typeof v === 'string' && v.length > 1000)
        field[key] = N.truncate(v, 1000);
  }
  if (typeof value.content === 'string') {
    const chunk = value.content;
    const baseBytes = utf8Bytes(JSON.stringify({ ...value, content: '' }));
    const budget = Math.max(0, MAX_RESULT_BYTES - baseBytes - 128);
    let lo = 0;
    let hi = chunk.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (utf8Bytes(JSON.stringify(chunk.slice(0, mid))) <= budget) lo = mid;
      else hi = mid - 1;
    }
    if (lo < chunk.length) {
      const safe = safeSlice(chunk, lo);
      Object.assign(value, {
        content: safe,
        returned_chars: safe.length,
        next_offset: start + safe.length,
        has_more: true,
      });
    }
  }
  value.truncated = true;
}

function attachFreshness(toolName: string, value: unknown): unknown {
  const obj = N.asObject(value);
  if (!obj) return value;
  if (!obj.freshness) {
    obj.freshness = makeFreshness(TOMATO_TTL[toolName] ?? 0, false);
  }
  return obj;
}

function result(toolName: string, value: unknown, start = 0, raw = false) {
  attachFreshness(toolName, value);
  let body = JSON.stringify(value ?? null);
  let size = utf8Bytes(body);
  if (size > MAX_RESULT_BYTES && !raw) {
    const obj = value as N.JsonObject;
    const effectiveStart = typeof obj?.offset === 'number' ? obj.offset : start;
    fit(obj, effectiveStart, size);
    // Search cards may expand or be filtered, so returned count cannot advance the source offset.
    if (toolName === 'search_works' && obj.truncated && obj.has_more) {
      obj.has_more = false;
      obj.next_offset = null;
      obj.message = '结果已截断，请减小 count 重查当前页。';
    }
    body = JSON.stringify(value);
    size = utf8Bytes(body);
  }
  if (size > MAX_RESULT_BYTES) {
    if (!raw) throw new N.ToolError('too_large', '结果过大', '请缩小查询范围');
    const preview = safeSlice(body, 6000);
    value = {
      truncated: true,
      message: '结果过大，仅展示预览，请缩小查询范围。',
      preview,
      freshness: makeFreshness(TOMATO_TTL[toolName] ?? 0, false),
    };
  }
  return value;
}

async function fetchDirectoryPayload(client: NovelSoundReader, bookId: string): Promise<N.JsonObject> {
  if (client.cacheEnabled) {
    const cached = directoryCache.get(bookId);
    if (cached) return cached;
  }
  const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(bookId)}/directory`);
  if (client.cacheEnabled) {
    const size = utf8Bytes(JSON.stringify(payload));
    directoryCache.set(bookId, payload, DIRECTORY_TTL_MS, size);
  }
  return payload;
}

async function fetchChapterNovelPayload(
  client: NovelSoundReader,
  itemId: string,
): Promise<{ source: 'novel' | 'legacy_text'; payload: N.JsonObject }> {
  const cacheKey = itemId;
  if (client.cacheEnabled) {
    const cached = chapterCache.get(cacheKey);
    if (cached) {
      return cached as { source: 'novel' | 'legacy_text'; payload: N.JsonObject };
    }
  }
  const encoded = encodeURIComponent(itemId);
  let primaryError: unknown = null;
  try {
    const payload = await client.getObject(`/api/v1/chapters/${encoded}/novel`);
    const data = N.asObject(payload.data) ?? {};
    if (data.content_decrypted !== true || !N.text(data.content)) {
      primaryError = new Error('图文正文尚未解密（content_decrypted != true）');
    } else {
      const entry = { source: 'novel' as const, payload };
      if (client.cacheEnabled) {
        chapterCache.set(cacheKey, entry as unknown as N.JsonObject, CHAPTER_TTL_MS, utf8Bytes(JSON.stringify(payload)));
      }
      return entry;
    }
  } catch (error) {
    primaryError = error;
  }

  // Fallback: legacy text-only chapter route (the app does the same).
  try {
    const fallback = await client.getObject(`/api/v1/chapters/${encoded}`);
    const raw = N.extractTextFromAny(fallback);
    if (raw) {
      const entry = { source: 'legacy_text' as const, payload: { raw } };
      if (client.cacheEnabled) {
        chapterCache.set(cacheKey, entry as unknown as N.JsonObject, CHAPTER_TTL_MS, utf8Bytes(raw));
      }
      return entry;
    }
  } catch {
    // Report the primary illustrated-content error below.
  }
  throw primaryError instanceof Error ? primaryError : new Error(String(primaryError ?? '章节正文获取失败'));
}

export function fail(error: unknown) {
  let problem = new N.ToolError('upstream_error','上游暂不可用','稍后重试',true);
  if (error instanceof ToolFault) problem = new N.ToolError('invalid_arguments',error.message,'按 tools/list 核对工具名、分类、分页和 ID（长 ID 请传字符串）');
  else if (error instanceof N.ToolError) problem = error;
  else if (error instanceof UpstreamError) {
    if (error.status === 413) problem = new N.ToolError('too_large',error.message.startsWith('上游完整目录') ? '上游完整目录超过 4 MiB，非分页参数问题' : '上游响应过大','改查单章或其他作品，调整分页参数无效');
    else if (error.upstreamCode !== undefined) problem = new N.ToolError('business_' + error.upstreamCode,'上游业务请求失败','核对作品或章节 ID、分类和筛选条件');
    else if (error.status && error.status < 500 && error.status !== 429)
      problem = new N.ToolError('invalid_request','上游不支持此请求','核对 ID、分类令牌和参数；翻页失败时去掉游标重试');
  }
  const {code,message,retryable,next_action} = problem;
  return {isError:true as const, content:[{type:'text' as const, text:JSON.stringify({code,message,retryable,next_action})}]};
}

async function run(toolName: string, fn: () => Promise<unknown>, start = 0, raw = false) {
  return result(toolName, await fn(), start, raw);
}

export const API_GUIDE = '优先具名工具，仅缺口时先调 list_read_apis 查路径再 call_read_api。';



const SERIES_TABS = new Set([5, 8, 16, 24]);

/** Deep-find the first non-empty `cell_id_str` (or `cell_id`) string. */
function deepFindCellId(node: unknown, depth = 0): string {
  if (depth > 14 || node === null || node === undefined) return '';
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = deepFindCellId(child, depth + 1);
      if (found) return found;
    }
    return '';
  }
  const map = N.asObject(node);
  if (!map) return '';
  const direct = N.text(map.cell_id_str) || N.text(map.cell_id);
  if (direct) return direct;
  for (const child of Object.values(map)) {
    const found = deepFindCellId(child, depth + 1);
    if (found) return found;
  }
  return '';
}

function seriesFeedQuery(tabType: number, cellId: string, offset: number, sessionId: string) {
  const audio = tabType === 5;
  return {
    cell_id: cellId,
    tab_type: tabType,
    client_template: audio ? 12 : 2,
    client_req_type: 2,
    offset,
    unlimited_selector_change_type: audio ? 1 : offset > 0 ? 1 : 2,
    change_type: audio ? 0 : undefined,
    algo_type: audio ? 167 : undefined,
    session_id: sessionId || undefined,
  };
}


export const tools = [
  // -------------------------------------------------------------------------
  // Search & discovery
  // -------------------------------------------------------------------------

  defineTool({
    name: 'search_works',
    title: '搜索作品（小说/短剧/漫剧/漫画/听书）',
    description:
      '跨品类搜作品。字数与评分只筛当前页，缺对应字段的作品不入选；整页被滤空时可用 unfiltered_next_offset 继续查下一原始页。',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100),
      tab_type: tab(tabCodes.search, 'all', 'fulltext 按正文搜（附 matches[]）'),
      offset,
      count: z.number().int().min(1).max(20).optional().default(10),
      include_cover: z.boolean().default(false),
      include_tabs: z.boolean().default(false).describe('附可用分类编号和名称'),
      min_word_count: z.int().positive().optional(),
      min_score: z.number().positive().max(10).optional(),
    }),
    output: outputs.search_works,
    handler: (args, client: NovelSoundReader) =>
      run('search_works', async () => {
        const payload = await client.getObject('/api/v1/search', {
          query: args.query,
          tab_type: args.tab_type,
          offset: args.offset,
          count: args.count,
        });
        return N.normalizeSearchResponse(payload, args);
      }, args.offset),
  }),

  defineTool({
    name: 'get_homepage',
    title: '首页推荐流 / 频道列表',
    output: outputs.get_homepage,
    description: '获取首页频道表与推荐流。',
    input: z.strictObject({
      tab_type: tab(tabCodes.home, 'book', 'video 短剧，manju 漫剧，drama 剧场'),
      offset,
      session_id: z.string().max(1024).optional(),
      cell_id: id.optional().describe('两段式频道续页令牌'),
      tab_index: z.int().min(0).max(2147483647).optional(),
      last_tab_index: z.int().min(0).max(2147483647).optional(),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_homepage', async () => {
        const tabType = args.tab_type;
        const offset = args.offset;
        const hint = N.HOMEPAGE_TAB_KIND[tabType];
        const seriesTab = SERIES_TABS.has(tabType);

        let items: N.MediaSummary[] = [];
        let tabs: Array<{ tab_type: number; title: string }> = [];
        let tabTitle = '';
        let nextOffset: number | null = null;
        let sessionId = args.session_id ?? '';
        let cellId = args.cell_id ?? '';
        let hasMore = false;
        let usedSeriesFeed = false;

        const applySeriesFeed = async (cell: string): Promise<boolean> => {
          try {
            const feed = await client.getObject(
              '/api/v1/recommend/series-feed',
              seriesFeedQuery(tabType, cell, offset, sessionId),
            );
            const data = N.asObject(feed.data) ?? {};
            items = N.collectMediaFromTree(data, hint);
            nextOffset = N.int(data.next_offset);
            sessionId = N.text(data.session_id) || sessionId;
            hasMore = data.has_more === true;
            usedSeriesFeed = true;
            return true;
          } catch (error) {
            // 听书频道必须依赖第二段；其它频道第二段只是增强。
            if (tabType === 5) throw error;
            return false;
          }
        };

        if (seriesTab && offset > 0 && cellId) {
          // 已经拿到 cell_id：直接续 series-feed（与 App 的续页路径一致）。
          if (!await applySeriesFeed(cellId)) throw new N.ToolError('feed_failed','推荐续页失败','重试或从首页重新获取游标',true);
        } else {
          const home = await client.getObject('/api/v1/recommend/homepage', {
            tab_type: tabType,
            offset,
            session_id: sessionId || undefined,
            tab_index: args.tab_index,
            last_tab_index: args.last_tab_index,
          });
          const data = N.asObject(home.data) ?? {};
          const tabItems = N.asArray(data.tab_item);
          tabs = tabItems
            .map((entry) => N.asObject(entry))
            .filter((entry): entry is N.JsonObject => entry !== null)
            .map((entry) => ({ tab_type: N.int(entry.tab_type) ?? 0, title: N.text(entry.title) }));
          const selected = tabItems
            .map((entry) => N.asObject(entry))
            .find((entry) => entry !== null && N.int(entry.tab_type) === tabType);
          if (!selected) {
            throw new N.ToolError('tab_unavailable','首页频道不可用','改用 book 频道');
          }
          tabTitle = N.text(selected.title);
          items = N.collectMediaFromTree(selected, hint);
          nextOffset = N.int(selected.next_offset);
          sessionId = N.text(selected.session_id) || sessionId;
          hasMore = selected.has_more === true;
          cellId = cellId || deepFindCellId(selected);

          if (seriesTab && cellId) {
            if (!await applySeriesFeed(cellId) && offset > 0) throw new N.ToolError('feed_failed','推荐续页失败','重新获取首页游标',true);
          }
        }

        return {
          tab_type: tabType,
          tab_title: tabTitle,
          items,
          channels: tabs,
          has_more: hasMore,
          next_offset: nextOffset,
          session_id: sessionId,
          cell_id: cellId,
          used_series_feed: usedSeriesFeed,
          next_page_hint: hasMore
            ? '把 next_offset 作为 offset，并把 session_id / cell_id 原样传入下一次 get_homepage。'
            : undefined,
        };
      }, args.offset),
  }),

  defineTool({
    name: 'get_categories',
    title: '分类页（频道分类 / 短剧分类）',
    output: outputs.get_categories,
    description:
      '获取书城或短剧分类；mode="selection" 返回可传给 get_category_results 的 selection 令牌（available=false 表示上游无令牌）。',
    input: z.strictObject({
      mode: z.enum(['default', 'selection', 'video']).default('default').describe('selection 返回选书令牌；video 返回短剧分类'),
      category_tab: z.number().int().min(1).max(10).optional().default(1).describe('1 男生，2 女生（video 忽略）'),
      offset,
      limit: z.int().min(1).max(100).default(30),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_categories', async () => {
        if (args.mode === 'video') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getVideoCategories(signal);
            const normalized = PN.normalizeVideoCategories(payload);
            return paginate({ ...normalized, mode: 'video', category_tab: 0 }, 'categories', args);
          }, client.signal);
        }
        const payload = await client.getObject('/api/v1/category', { category_tab: args.category_tab });
        const normalized = args.mode === 'selection'
          ? N.normalizeCategorySelections(payload, args.category_tab)
          : N.normalizeCategory(payload);
        return paginate({ ...normalized, mode: args.mode, category_tab: args.category_tab }, 'categories', args);
      }, args.offset),
  }),

  defineTool({
    name: 'get_hot_search',
    title: '热搜榜 / 热搜词 / 热标签 / 搜索提示词',
    output: outputs.get_hot_search,
    description: '获取热搜榜、热搜词、热标签或搜索框提示词。',
    input: z.strictObject({
      mode: z.enum(['rank', 'words', 'tags', 'cues']).optional().default('rank').describe('rank 热搜榜；words 热搜词；tags 热标签；cues 提示词'),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_hot_search', async () => {
        if (args.mode === 'words') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getHotSearchWords(signal);
            return { mode: 'words', words: PN.normalizeHotWordEntries(payload) };
          }, client.signal);
        }
        if (args.mode === 'tags') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getHotSearchTags(signal);
            return { mode: 'tags', tags: PN.normalizeHotWordEntries(payload) };
          }, client.signal);
        }
        if (args.mode === 'cues') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getSearchCues(signal);
            return { mode: 'cues', cues: PN.normalizeSearchCues(payload) };
          }, client.signal);
        }
        const payload = await client.getObject('/api/v1/search/hot');
        return { mode: 'rank', ...N.normalizeHotSearch(payload) };
      }),
  }),

  defineTool({
    name: 'get_rank_catalog',
    title: '排行榜目录（榜单名 / 分类）',
    output: outputs.get_rank_catalog,
    description: '读取榜单目录（rank_id、algo_type、分类 ID），供 get_rank_board 使用。',
    input: z.strictObject({}),
    handler: (_, client: NovelSoundReader) =>
      run('get_rank_catalog', async () => {
        const home = await client.getObject('/api/v1/recommend/homepage', { tab_type: 2, offset: 0 });
        return N.normalizeRankCatalog(home);
      }),
  }),

  defineTool({
    name: 'get_rank_board',
    title: '排行榜榜单内容',
    output: outputs.get_rank_board,
    description: '获取指定榜单分页内容（如推荐榜/完本榜/巅峰榜/新书榜/短剧榜），返回带 rank 序号的条目。',
    input: z.strictObject({
      rank_name: z.string().trim().min(1).max(60).optional().describe('缺省推荐榜；传 algo_type 时忽略'),
      algo_type: z.int().min(0).max(2147483647).optional().describe('指定后覆盖 rank_name'),
      rank_id: id.optional().describe('缺省自动取自首页目录'),
      category_id: id.default('0').describe('0 表示全部'),
      offset,
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_rank_board', async () => {
        let rankId = args.rank_id ?? '';
        let algo = args.algo_type;
        let matchedName = algo === undefined ? (args.rank_name ?? '推荐榜') : '';

        if (!rankId || algo === undefined) {
          const home = await client.getObject('/api/v1/recommend/homepage', { tab_type: 2, offset: 0 });
          const catalog = N.normalizeRankCatalog(home);
          const ranks = N.asArray(catalog.ranks) as Array<{ name: string; algo_type: number }>;
          if (!rankId) rankId = N.text(catalog.rank_id);
          if (algo === undefined) {
            const exact = ranks.find((r) => r.name === args.rank_name || r.name === matchedName);
            const fuzzy = exact ?? ranks.find((r) => r.name.includes(args.rank_name ?? matchedName) || args.rank_name?.includes(r.name) === true);
            if (!fuzzy) {
              throw new N.ToolError('rank_unavailable','榜单不存在','用 get_rank_catalog 查询可用榜单');
            }
            algo = N.int(fuzzy.algo_type) ?? undefined;
            matchedName = fuzzy.name;
          } else matchedName = ranks.find(r => r.algo_type === algo)?.name ?? '';
        }
        if (!rankId) throw new N.ToolError('rank_unavailable','无法获取榜单 ID','用 get_rank_catalog 查询可用榜单');

        const payload = await client.getObject(`/api/v1/rank/${encodeURIComponent(rankId)}`, {
          algo_type: algo,
          rank_sub_info_id: args.category_id,
          offset: args.offset > 0 ? args.offset : undefined,
        });
        const board = N.normalizeRankBoard(payload, args.offset);
        return { rank_id: rankId, rank_name: matchedName || null, algo_type: algo, category_id: args.category_id, ...board };
      }, args.offset),
  }),

  // -------------------------------------------------------------------------
  // Books & chapters
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_book_detail',
    title: '作品详情（小说/听书/漫画）',
    description: '获取作品详情（标题、作者、简介、标签、评分、字数、首末章 ID 等）。',
    input: z.strictObject({
      book_id: id,
      include_stats: z.boolean().optional().default(false).describe('附加催更统计（失败不影响详情）'),
    }),
    output: outputs.get_book_detail,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_detail', async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/detail`);
        const detail = N.normalizeBookDetail(payload);
        if (!detail.id) throw new N.ToolError('book_unavailable','未找到作品','从 search_works 重新选择作品 ID');
        if (args.include_stats) {
          try {
            const urge = await withPublicBudget(
              (signal) => P.getUrgeUpdate({ book_id: args.book_id, item_id: N.text(detail.first_chapter_id) || undefined }, signal),
              client.signal,
            );
            const stats = PN.normalizeUrgeUpdate(urge);
            if (stats) detail.stats = stats;
          } catch {
            // Public urge stats are best-effort; never fail book detail.
          }
        }
        return detail;
      }),
  }),

  defineTool({
    name: 'get_book_directory',
    title: '作品目录（章节列表 / 卷章大纲 / 精准定位）',
    description:
      '获取分卷/章节目录；支持 outline 骨架、desc 倒序，或用 index/item_id/title_query 三选一配合 around 定位邻章。',
    input: z.strictObject({
      book_id: id,
      view: z.enum(['chapters', 'outline']).default('chapters').describe('outline 为分卷骨架'),
      order: z.enum(['asc', 'desc']).default('asc').describe('desc 最新章在前'),
      index: z.int().min(1).max(1_000_000).optional().describe('1-based 章序（三选一互斥）'),
      item_id: id.optional().describe('按章 ID 定位（三选一互斥）'),
      title_query: z.string().trim().min(1).max(100).optional().describe('按标题关键词定位（三选一互斥）'),
      around: z.int().min(0).max(50).default(5).describe('定位模式下前后邻章数'),
      offset,
      limit: z.int().min(1).max(200).default(25),
    }),
    output: outputs.get_book_directory,
    handler: (args, client: NovelSoundReader) =>
      run('get_book_directory', async () => {
        const locators = [args.index !== undefined, args.item_id !== undefined, args.title_query !== undefined].filter(Boolean).length;
        if (locators > 1) {
          throw new N.ToolError('invalid_arguments', 'index、item_id、title_query 仅能三选一', '只保留其中一个定位参数重试');
        }
        const payload = await fetchDirectoryPayload(client, args.book_id);
        return N.normalizeDirectory(payload, args.book_id, args.offset, args.limit, {
          view: args.view,
          order: args.order,
          index: args.index,
          item_id: args.item_id,
          title_query: args.title_query,
          around: args.around,
        });
      }, args.offset),
  }),

  defineTool({
    name: 'get_chapter_content',
    title: '章节正文（含插图 / 锚点精读 / 上下章导航）',
    description:
      '读取单章正文；传 anchor 可章内定位精读（忽略 offset/max_chars），同时传 book_id 与 with_nav 可附上下章导航。',
    input: z.strictObject({
      item_id: id,
      format: z.enum(['text', 'html']).optional().default('text').describe('html 保留段落与插图标签'),
      offset,
      max_chars: z.number().int().min(1).max(50000).optional().default(6000),
      include_images: z.boolean().optional().default(true).describe('text 下是否标出插图 URL'),
      anchor: z.string().trim().min(1).max(200).optional().describe('章内锚点词句，开启定位精读'),
      occurrence: z.int().min(1).max(50).optional().default(1).describe('锚点第几次出现（1 起）'),
      context_chars: z.int().min(50).max(4000).optional().default(600).describe('锚点前后保留字符数'),
      book_id: id.optional().describe('仅配合 with_nav 返回导航'),
      with_nav: z.boolean().optional().default(false).describe('附上下章导航（需 book_id）'),
    }),
    output: outputs.get_chapter_content,
    handler: (args, client: NovelSoundReader) =>
      run('get_chapter_content', async () => {
        const fetched = await fetchChapterNovelPayload(client, args.item_id);
        let pageObj: N.JsonObject;
        if (fetched.source === 'novel') {
          const data = N.asObject(fetched.payload.data) ?? {};
          const raw = N.text(data.content);
          const full = args.format === 'html' ? raw : N.htmlToText(raw, args.include_images);
          const slice = args.anchor
            ? N.anchorPage(full, args.anchor, args.occurrence, args.context_chars)
            : N.contentPage(full, args.offset, args.max_chars);
          pageObj = {
            source: 'novel',
            item_id: N.text(data.item_id) || args.item_id,
            title: N.text(data.title),
            content_decrypted: data.content_decrypted === true,
            format: args.format,
            ...slice,
          };
        } else {
          const raw = N.text(fetched.payload.raw);
          const slice = args.anchor
            ? N.anchorPage(raw, args.anchor, args.occurrence, args.context_chars)
            : N.contentPage(raw, args.offset, args.max_chars);
          pageObj = {
            source: 'legacy_text',
            item_id: args.item_id,
            title: '',
            content_decrypted: true,
            format: 'text',
            ...slice,
            note: '图文接口不可用，已回退纯文字接口。',
          };
        }
        if (args.with_nav && args.book_id) {
          try {
            const dirPayload = await fetchDirectoryPayload(client, args.book_id);
            const nav = N.findChapterNav(dirPayload, args.item_id);
            if (nav) pageObj.nav = nav;
          } catch {
            // Keep chapter content even if directory nav lookup fails.
          }
        }
        return pageObj;
      }, args.offset),
  }),

  // Phase 1 pure-TS tools: in-book search, quotes, chapter comments, book circle
  defineTool({
    name: 'search_in_book',
    title: '书内全文检索（定位章节与原句）',
    description:
      '在单本书正文内搜关键词，返回命中章节与片段；按上游原序、页内精确置顶并标 exact_match，exact=true 仅留精确项并有界续扫。',
    input: z.strictObject({
      book_id: id,
      query: z.string().trim().min(1).max(100),
      offset: offset.describe('按命中片段计'),
      count: z.int().min(1).max(50).optional().default(10).describe('按命中片段计'),
      limit: z.int().min(1).max(50).optional().describe('count 别名，传入时优先'),
      view: z.enum(['chapters', 'snippets']).optional().default('chapters').describe('chapters 按章聚合；snippets 平铺片段'),
      exact: z.boolean().optional().default(false).describe('仅留完整含原词项（有界自动多扫）'),
    }),
    output: outputs.search_in_book,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('search_in_book', () =>
        withPublicBudget(async (signal) => {
          const count = args.limit ?? args.count;
          if (!args.exact) {
            const payload = await P.searchReaderContent(
              { book_id: args.book_id, query: args.query, offset: args.offset, count },
              signal,
            );
            return PN.normalizeInBookSearch(payload, {
              book_id: args.book_id,
              query: args.query,
              offset: args.offset,
              count,
              view: args.view,
            });
          }

          const maxPages = 5;
          const deadline = Date.now() + 8_500;
          let cursorOffset = args.offset;
          let totalHits = 0;
          let hasMore = false;
          let nextOffset: number | null = null;
          const collectedMatches: N.JsonObject[] = [];
          const collectedChapters: N.JsonObject[] = [];
          const chapterMap = new Map<string, N.JsonObject>();

          for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
            if (pageIdx > 0 && Date.now() >= deadline) break;
            let payload: N.JsonObject;
            try {
              payload = await P.searchReaderContent(
                { book_id: args.book_id, query: args.query, offset: cursorOffset, count },
                signal,
              );
            } catch (err) {
              if (pageIdx === 0) throw err;
              // Keep exact hits gathered from earlier pages and let caller resume at cursorOffset.
              hasMore = true;
              nextOffset = cursorOffset;
              break;
            }
            const page = PN.normalizeInBookSearch(payload, {
              book_id: args.book_id,
              query: args.query,
              offset: cursorOffset,
              count,
              view: args.view,
            });
            totalHits = Math.max(totalHits, N.int(page.total_hits) ?? 0);

            if (args.view === 'snippets') {
              for (const m of N.asArray(page.matches) as N.JsonObject[]) {
                if (m.exact_match === true) collectedMatches.push(m);
              }
            } else {
              for (const ch of N.asArray(page.chapters) as N.JsonObject[]) {
                if (ch.exact_match !== true) continue;
                const key = N.text(ch.item_id) || N.text(ch.title);
                const prev = key ? chapterMap.get(key) : undefined;
                if (!prev) {
                  const copy = { ...ch, snippets: [...N.asArray(ch.snippets)] };
                  collectedChapters.push(copy);
                  if (key) chapterMap.set(key, copy);
                } else {
                  const merged = N.asArray(prev.snippets) as string[];
                  const seen = new Set(merged);
                  for (const s of N.asArray(ch.snippets) as string[]) {
                    if (!seen.has(s)) {
                      merged.push(s);
                      seen.add(s);
                    }
                  }
                  prev.hit_count = merged.length;
                }
              }
            }

            const pageHasMore = page.has_more === true;
            const pageNext = N.int(page.next_offset);
            if (!pageHasMore || pageNext === null || pageNext <= cursorOffset) {
              hasMore = false;
              nextOffset = null;
              break;
            }
            cursorOffset = pageNext;
            hasMore = true;
            nextOffset = pageNext;

            const gathered = args.view === 'snippets' ? collectedMatches.length : collectedChapters.length;
            if (gathered >= count) break;
          }

          if (args.view === 'snippets') {
            return {
              book_id: args.book_id,
              query: args.query,
              view: 'snippets',
              total_hits: totalHits,
              offset: args.offset,
              returned: collectedMatches.length,
              has_more: hasMore,
              next_offset: nextOffset,
              matches: collectedMatches,
            };
          }

          const returnedHits = collectedChapters.reduce(
            (sum, ch) => sum + (N.int(ch.hit_count) ?? 0),
            0,
          );
          return {
            book_id: args.book_id,
            query: args.query,
            view: 'chapters',
            total_hits: totalHits,
            offset: args.offset,
            returned: collectedChapters.length,
            returned_hits: returnedHits,
            has_more: hasMore,
            next_offset: nextOffset,
            chapters: collectedChapters,
          };
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_book_quotes',
    title: '作品热门划线与书摘',
    description: '获取作品热门划线名场面或书摘。',
    input: z.strictObject({
      book_id: id,
      mode: z.enum(['highlights', 'excerpts']).optional().default('highlights').describe('highlights 热门划线；excerpts 书摘'),
      item_id: id.optional().describe('限定单章'),
      offset,
      limit: z.int().min(1).max(50).optional().default(20),
    }),
    output: outputs.get_book_quotes,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_quotes', () =>
        withPublicBudget(async (signal) => {
          if (args.mode === 'excerpts') {
            const payload = await P.listBookExcerpts(
              { book_id: args.book_id, offset: args.offset, limit: args.limit, item_id: args.item_id },
              signal,
            );
            return PN.normalizeBookExcerpts(payload, {
              book_id: args.book_id,
              offset: args.offset,
              limit: args.limit,
            });
          }
          const payload = await P.getBookHighlights(args.book_id, signal);
          const normalized = PN.normalizeBookHighlights(payload, args.book_id);
          const all = N.asArray(normalized.highlights) as N.JsonObject[];
          const filtered = args.item_id ? all.filter((h) => h.item_id === args.item_id) : all;
          return paginate({ ...normalized, highlights: filtered }, 'highlights', {
            offset: args.offset,
            limit: args.limit,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_chapter_comments',
    title: '章评正文与弹幕段评',
    description: '读取单章评论正文与回复，或弹幕段评；mode="comments" 需同时传 book_id。',
    input: z.strictObject({
      item_id: id,
      book_id: id.optional().describe('comments 模式必填'),
      mode: z.enum(['comments', 'bullets']).optional().default('comments').describe('comments 章评正文；bullets 弹幕段评'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('仅 comments 生效'),
      include_replies: z.boolean().optional().default(true).describe('仅 comments 生效'),
      offset,
      count: z.int().min(1).max(50).optional().default(10),
    }),
    output: outputs.get_chapter_comments,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_chapter_comments', () =>
        withPublicBudget(async (signal) => {
          if (args.mode === 'bullets') {
            const payload = await P.listBulletComments(
              { item_id: args.item_id, offset: args.offset, count: args.count },
              signal,
            );
            return PN.normalizeBulletComments(payload, {
              book_id: args.book_id,
              item_id: args.item_id,
              offset: args.offset,
              count: args.count,
            });
          }
          if (!args.book_id) {
            throw new N.ToolError('invalid_arguments', 'mode="comments" 需同时提供 book_id 与 item_id', '补充 book_id 或改用 mode="bullets"');
          }
          const payload = await P.listChapterComments(
            {
              book_id: args.book_id,
              item_id: args.item_id,
              offset: args.offset,
              count: args.count,
              sort: args.sort,
              include_replies: args.include_replies,
            },
            signal,
          );
          return PN.normalizePublicChapterComments(payload, {
            book_id: args.book_id,
            item_id: args.item_id,
            count: args.count,
            offset: args.offset,
            include_replies: args.include_replies,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_book_circle',
    title: '书圈话题与社区讨论',
    description: '获取作品书圈用户话题或社区讨论流。',
    input: z.strictObject({
      book_id: id,
      mode: z.enum(['topics', 'comments']).optional().default('topics').describe('topics 话题；comments 讨论流'),
      include_pinned: z.boolean().optional().default(false).describe('附带运营置顶（仅 topics）'),
      offset,
      count: z.int().min(1).max(50).optional().default(10),
    }),
    output: outputs.get_book_circle,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_circle', () =>
        withPublicBudget(async (signal) => {
          if (args.mode === 'comments') {
            const payload = await P.listCircleComments(
              { book_id: args.book_id, offset: args.offset, count: args.count },
              signal,
            );
            return PN.normalizeBookCircleComments(payload, {
              book_id: args.book_id,
              offset: args.offset,
              count: args.count,
            });
          }
          const payload = await P.listBookTopics(
            { book_id: args.book_id, offset: args.offset, count: args.count },
            signal,
          );
          return PN.normalizeBookCircleTopics(payload, {
            book_id: args.book_id,
            offset: args.offset,
            count: args.count,
            include_pinned: args.include_pinned,
          });
        }, client.signal),
      args.offset),
  }),

  // -------------------------------------------------------------------------
  // Audio / timeline
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_book_tones',
    title: '听书音色列表 / 有声书详情',
    description: '获取作品朗读音色列表，或有声书详情（时长、热度、关联音色）。',
    input: z.strictObject({
      book_id: id,
      view: z.enum(['tones', 'detail']).optional().default('tones').describe('detail 为有声书详情'),
    }),
    output: outputs.get_book_tones,
    handler: (args, client: NovelSoundReader) =>
      run('get_book_tones', async () => {
        if (args.view === 'detail') {
          const payload = await client.getObject(`/api/v1/audio/books/${encodeURIComponent(args.book_id)}`);
          const audio_detail = N.normalizeAudioBookDetail(payload, args.book_id);
          return {
            book_id: args.book_id,
            view: 'detail',
            tts_tones: [],
            audio_tones: [],
            offline_tts_tones: [],
            audio_detail,
          };
        }
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/tones`);
        return { book_id: args.book_id, view: 'tones', ...N.normalizeTones(payload) };
      }),
  }),

  defineTool({
    name: 'get_audio_source',
    title: '听书音频地址（单章）',
    output: outputs.get_audio_source,
    description:
      '获取单章听书音频签名 URL（会过期，重调可刷新）；若报 NO_THIS_TONE 请先用 get_book_tones 选音色。',
    input: z.strictObject({
      book_id: id,
      item_id: id,
      tone_id: id.default('0').describe('可从 get_book_tones 选取'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_audio_source', async () => {
        const payload = await client.getObject(
          `/api/v1/audio/books/${encodeURIComponent(args.book_id)}/chapters/${encodeURIComponent(args.item_id)}`,
          { tone_id: args.tone_id },
        );
        return N.normalizeAudioSource(payload, args.book_id, args.item_id, args.tone_id);
      }),
  }),

  defineTool({
    name: 'get_chapter_timeline',
    title: '边听边读字幕轨 / 音频段落时间点',
    output: outputs.get_chapter_timeline,
    description:
      '获取边听边读字幕轨或音频-段落毫秒映射；view="timepoints" 需传 book_id；无数据返 available=false。',
    input: z.strictObject({
      ...page(100),
      item_id: id,
      view: z.enum(['cues', 'timepoints']).optional().default('cues').describe('cues 字幕轨；timepoints 段落映射'),
      book_id: id.optional().describe('timepoints 模式必填'),
      tone_id: id.default('0').describe('可从 get_book_tones 选取'),
      genre: z.int().min(0).max(2147483647).optional().default(1).describe('作品类型，小说通常为 1'),
      req_type: z.int().min(1).max(5).optional().default(3).describe('1 智能 2 真人 3 段落→音频 4 段落→文字 5 本地（仅 timepoints）'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_chapter_timeline', async () => {
        if (args.view === 'timepoints') {
          if (!args.book_id) {
            throw new N.ToolError('invalid_arguments', 'view="timepoints" 需要提供 book_id', '补充 book_id 或改用 view="cues"');
          }
          const payload = await client.getObject(
            `/api/v1/chapters/${encodeURIComponent(args.item_id)}/timepoints`,
            { book_id: args.book_id, tone_id: args.tone_id, req_type: args.req_type },
            { allowCodes: [1301008] },
          );
          const timepoints = N.normalizeTimepoints(payload);
          return {
            item_id: args.item_id,
            tone_id: args.tone_id,
            genre: args.genre,
            view: 'timepoints',
            available: timepoints.length > 0,
            cue_count: timepoints.length,
            cues: [],
            ...paginate({ timepoints }, 'timepoints', args),
          };
        }
        const payload = await client.getObject(
          `/api/v1/chapters/${encodeURIComponent(args.item_id)}/timeline`,
          { genre: args.genre, tone_id: args.tone_id },
          { allowCodes: [1301008] },
        );
        let data = N.asObject(payload.data) ?? {};
        if (!('speech_text' in data) && N.asObject(data.data)) data = N.asObject(data.data)!;
        const speech = N.text(data.speech_text);
        const code = N.int(payload.code);
        const cues = N.parseTimeline(speech);
        return {
          item_id: args.item_id,
          tone_id: args.tone_id,
          genre: args.genre,
          view: 'cues',
          available: cues.length > 0,
          cue_count: cues.length,
          ...(cues.length === 0
            ? { message: code === 1301008 ? '该章节没有可用的字幕轨（上游 code 1301008）。' : '未返回字幕数据。' }
            : {}),
          ...paginate({cues}, 'cues', args),
        };
      }, args.offset),
  }),

  // -------------------------------------------------------------------------
  // Series (short drama / manju) & manga
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_series_detail',
    title: '短剧 / 漫剧系列详情与关联推荐',
    output: outputs.get_series_detail,
    description: '获取短剧/漫剧详情与剧集、相关短剧，或关联同类小说。',
    input: z.strictObject({
      ...page(20),
      series_id: id,
      view: z.enum(['detail', 'related', 'related_books']).optional().default('detail').describe('related 相关短剧；related_books 同类小说'),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_series_detail', async () => {
        if (args.view === 'related') {
          const payload = await client.getObject(`/api/v1/series/${encodeURIComponent(args.series_id)}/related`);
          const related_series = N.normalizeRelatedSeries(payload);
          return paginate({ series_id: args.series_id, view: 'related', episodes: [], related_series }, 'related_series', args);
        }
        if (args.view === 'related_books') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getVideoRecommendBooks({ video_series_id: args.series_id }, signal);
            const related_books = PN.normalizePublicBookList(payload, false);
            return paginate({ series_id: args.series_id, view: 'related_books', episodes: [], related_books }, 'related_books', args);
          }, client.signal);
        }
        const payload = await client.getObject(`/api/v1/series/${encodeURIComponent(args.series_id)}`);
        return paginate({ view: 'detail', ...N.normalizeSeriesDetail(payload, args.series_id) }, 'episodes', args);
      }, args.offset),
  }),

  defineTool({
    name: 'get_manga_images',
    title: '漫画章节图片',
    output: outputs.get_manga_images,
    description: '获取漫画单话的公开 CDN 图片 URL 列表。',
    input: z.strictObject({
      ...page(20),
      item_id: id,
      book_id: id,
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_manga_images', async () => {
        const payload = (await client.get('/api/v1/manga/' + encodeURIComponent(args.item_id), {
          book_id: args.book_id,
        })) as unknown;
        const obj = N.asObject(payload) ?? {};
        let images = N.asArray(obj.images).map((v) => N.text(v)).filter(Boolean);
        if (!images.length) {
          // Tolerate wrappers such as {data: {images: [...]}}.
          const data = N.asObject(obj.data) ?? {};
          images = N.asArray(data.images).map((v) => N.text(v)).filter(Boolean);
        }
        return { item_id: args.item_id, book_id: args.book_id, count: images.length, ...paginate({images}, "images", args) };
      }, args.offset),
  }),

  // -------------------------------------------------------------------------
  // Comments / reviews / related / authors
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_book_comments',
    title: '书评列表（作品评论与热评）',
    output: outputs.get_book_comments,
    description: '获取作品书评、评分统计、热评与标签。',
    input: z.strictObject({
      book_id: id,
      sort: z.enum(['hot', 'latest']).optional().default('hot'),
      include_hot: z.boolean().optional().default(false),
      include_replies: z.boolean().optional().default(false),
      session_id: z.string().max(256).optional(),
      count: z.number().int().min(1).max(50).optional().default(10),
      offset,
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_comments', () =>
        withPublicBudget(async (signal) => {
          const payload = await P.listBookComments(
            {
              book_id: args.book_id,
              offset: args.offset,
              count: args.count,
              sort: args.sort,
              include_hot: args.include_hot,
              session_id: args.session_id,
            },
            signal,
          );
          return PN.normalizePublicBookComments(payload, {
            book_id: args.book_id,
            count: args.count,
            offset: args.offset,
            include_replies: args.include_replies,
            include_hot: args.include_hot,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_chapter_reviews',
    title: '章评 / 段评（按段落汇总）',
    output: outputs.get_chapter_reviews,
    description: '获取章节按段落汇总的评论计数与 comment_ids（不含正文，最多 120 段）。',
    input: z.strictObject({
      item_id: id,
      comment_source: z.int().min(0).max(2147483647).optional().default(3).describe('3 为段评'),
      item_version: z.string().max(64).optional().describe('取自目录章节 version'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_chapter_reviews', async () => {
        const payload = await client.getObject(`/api/v1/chapters/${encodeURIComponent(args.item_id)}/reviews`, {
          comment_source: args.comment_source,
          item_version: args.item_version || undefined,
        }, { allowCodes: [103001, 1301008] });
        return { item_id: args.item_id, comment_source: args.comment_source, ...N.normalizeChapterReviews(payload) };
      }),
  }),

  defineTool({
    name: 'get_related_works',
    title: '关联作品 / 同类推荐 / 单书上榜',
    output: outputs.get_related_works,
    description: '获取原著/改编关联作品、阅读器同类推荐或该书所在榜单书籍。',
    input: z.strictObject({
      book_id: id,
      mode: z.enum(['related', 'reader', 'rank']).optional().default('related').describe('related 关联；reader 同类；rank 所在榜单'),
      offset: offset.describe('仅 reader/rank 生效'),
      limit: z.int().min(1).max(30).optional().default(15),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_related_works', async () => {
        if (args.mode === 'reader') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getReaderRecommendBooks(
              { book_id: args.book_id, count: args.limit, offset: args.offset },
              signal,
            );
            const items = PN.normalizePublicBookList(payload, false);
            return {
              book_id: args.book_id,
              mode: 'reader',
              count: items.length,
              offset: args.offset,
              returned: items.length,
              has_more: items.length >= args.limit,
              next_offset: items.length >= args.limit ? args.offset + items.length : null,
              items,
            };
          }, client.signal);
        }
        if (args.mode === 'rank') {
          return withPublicBudget(async (signal) => {
            const payload = await P.getBookDetailRank(args.book_id, signal);
            const items = PN.normalizePublicBookList(payload, true);
            return paginate({ book_id: args.book_id, mode: 'rank', count: items.length, items }, 'items', {
              offset: args.offset,
              limit: args.limit,
            });
          }, client.signal);
        }
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/related`);
        return { book_id: args.book_id, mode: 'related', ...N.normalizeRelatedWorks(payload) };
      }, args.offset),
  }),

  // Phase 2 new tool: character card search
  defineTool({
    name: 'search_characters',
    title: '搜索作品角色卡',
    output: outputs.search_characters,
    description:
      '按角色名全局搜索角色卡并按书分组（不支持按 book_id 过滤；仅当返非空 next_cursor 才可续页）。',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100),
      limit: z.int().min(1).max(30).optional().default(10),
      cursor: z.string().max(256).optional(),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('search_characters', () =>
        withPublicBudget(async (signal) => {
          const payload = await P.searchCharacters(
            { query: args.query, limit: args.limit, cursor: args.cursor },
            signal,
          );
          return PN.normalizeCharacterSearch(payload, args.query);
        }, client.signal),
      ),
  }),

  defineTool({
    name: 'get_author_profile',
    title: '作者主页',
    output: outputs.get_author_profile,
    description: '获取作者资料及作品列表。',
    input: z.strictObject({
      ...page(10),
      author_id: id.describe('作者 user_id（如详情 author.id）'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_author_profile', async () => {
        const payload = await client.getObject(`/api/v1/authors/${encodeURIComponent(args.author_id)}`);
        const author = N.normalizeAuthor(payload);
        if (!author.user_id && !author.name && !author.works) throw new N.ToolError('author_unavailable','未找到作者','核对作者 ID');
        return paginate(author, 'works', args);
      }, args.offset),
  }),

  // -------------------------------------------------------------------------
  // Chapter, adaptation and category lookups
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_chapter_summaries',
    title: '批量章节预览与摘要',
    output: outputs.get_chapter_summaries,
    description:
      '批量获取上游自带章节预览（非 AI、不含全文）；暂无预览的章列于 missing_item_ids。',
    input: z.strictObject({
      book_id: id,
      item_ids: z.array(id).min(1).max(20),
      max_chars: z.int().min(40).max(2000).optional().default(120).describe('每章预览截断字数'),
    }),
    handler: ({ book_id, item_ids, max_chars }, client: NovelSoundReader) =>
      run('get_chapter_summaries', async () => {
        const payload = await client.getObject(`/api/v1/books/${book_id}/chapters/summary`, { item_ids });
        const entries = rows(N.asObject(payload.data)?.summary_item_data);
        const summaries = entries.flatMap((row) => {
          const item_id = N.text(row.item_id);
          const summary = N.text(row.summary);
          return item_ids.includes(item_id) && summary
            ? [{ item_id, summary: N.truncate(summary, max_chars), truncated: summary.length > max_chars }]
            : [];
        });
        return {
          book_id,
          summaries,
          returned: summaries.length,
          missing_item_ids: item_ids.filter((key) => !summaries.some((row) => row.item_id === key)),
        };
      }),
  }),

  // Phase 3 new tools: multimedia & series comments
  defineTool({
    name: 'get_media_comments',
    title: '有声书 / 漫画评论与音频弹幕',
    output: outputs.get_media_comments,
    description:
      '获取听书/漫画单章评论或有声书音频弹幕（audio_danmaku 按时间窗返 next_start_time）。',
    input: z.strictObject({
      book_id: id,
      item_id: id,
      kind: z.enum(['audio', 'comic', 'audio_danmaku']).optional().default('audio').describe('audio 听书评；comic 漫画评；audio_danmaku 音频弹幕'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('仅 audio/comic 生效'),
      offset: offset.describe('audio_danmaku 为当前窗内偏移'),
      count: z.int().min(1).max(50).optional().default(15),
      start_time: z.int().min(0).max(86_400_000).optional().default(0).describe('起始毫秒（仅 audio_danmaku）'),
      total_time: z.int().min(1).max(86_400_000).optional().default(300_000).describe('时间窗毫秒（仅 audio_danmaku）'),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_media_comments', () =>
        withPublicBudget(async (signal) => {
          if (args.kind === 'audio_danmaku') {
            const payload = await P.getAudioItemDanmaku(
              { book_id: args.book_id, item_id: args.item_id, start_time: args.start_time, total_time: args.total_time },
              signal,
            );
            return PN.normalizeAudioDanmaku(payload, {
              book_id: args.book_id,
              item_id: args.item_id,
              start_time: args.start_time,
              offset: args.offset,
              limit: args.count,
            });
          }
          const payload =
            args.kind === 'comic'
              ? await P.getComicItemComments(
                  { book_id: args.book_id, item_id: args.item_id, offset: args.offset, count: args.count, sort: args.sort },
                  signal,
                )
              : await P.getAudioItemComments(
                  { book_id: args.book_id, item_id: args.item_id, offset: args.offset, count: args.count, sort: args.sort },
                  signal,
                );
          return PN.normalizeMediaItemComments(payload, {
            book_id: args.book_id,
            item_id: args.item_id,
            kind: args.kind,
            offset: args.offset,
            count: args.count,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_series_comments',
    title: '短剧 / 漫剧剧评、热评、回复与单集弹幕',
    output: outputs.get_series_comments,
    description:
      '获取短剧/漫剧剧评、热评、回复或单集弹幕；replies 需 comment_id，danmaku 需 vid；未开放返 available=false。',
    input: z.strictObject({
      series_id: id,
      mode: z.enum(['comments', 'hot', 'replies', 'danmaku']).optional().default('comments').describe('comments 剧评；hot 热评；replies 回复；danmaku 弹幕'),
      vid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional().describe('danmaku 必填，hot 可选'),
      comment_id: id.optional().describe('replies 必填'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('仅 comments 生效'),
      cursor: z.string().max(256).optional(),
      count: z.int().min(1).max(50).optional().default(10),
      start_offset_time: z.int().min(0).max(86_400_000).optional().default(0).describe('起始毫秒（仅 danmaku）'),
      playlet_item_duration: z.int().min(0).max(86_400).optional().default(120).describe('单集秒数（仅 danmaku）'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_series_comments', async () => {
        const sid = encodeURIComponent(args.series_id);
        const allowCodes = [110001, 103001, 1301008];
        if (args.mode === 'danmaku') {
          if (!args.vid) {
            throw new N.ToolError('invalid_arguments', 'mode="danmaku" 需要提供单集 vid', '从 get_series_detail 的 episodes[].vid 获取后重试');
          }
          const payload = await client.getObject(
            `/api/v1/videos/${encodeURIComponent(args.vid)}/danmaku`,
            {
              series_id: args.series_id,
              start_offset_time: args.start_offset_time,
              playlet_item_duration: args.playlet_item_duration,
              cursor: args.cursor || undefined,
            },
            { allowCodes },
          );
          return { series_id: args.series_id, vid: args.vid, mode: 'danmaku', ...N.normalizeSeriesCommentsPayload(payload, 'danmaku') };
        }
        if (args.mode === 'replies') {
          if (!args.comment_id) {
            throw new N.ToolError('invalid_arguments', 'mode="replies" 需要提供 comment_id', '从 mode="comments" 结果中获取 comment_id 后重试');
          }
          const payload = await client.getObject(
            `/api/v1/series/${sid}/comments/${encodeURIComponent(args.comment_id)}/replies`,
            { cursor: args.cursor || undefined, count: args.count },
            { allowCodes },
          );
          return { series_id: args.series_id, comment_id: args.comment_id, mode: 'replies', ...N.normalizeSeriesCommentsPayload(payload, 'replies') };
        }
        if (args.mode === 'hot') {
          const payload = await client.getObject(
            `/api/v1/series/${sid}/hot-comments`,
            { vid: args.vid || undefined, server_channel: 17 },
            { allowCodes },
          );
          return { series_id: args.series_id, ...(args.vid ? { vid: args.vid } : {}), mode: 'hot', ...N.normalizeSeriesCommentsPayload(payload, 'hot') };
        }
        const payload = await client.getObject(
          `/api/v1/series/${sid}/comments`,
          {
            cursor: args.cursor || undefined,
            count: args.count,
            sort: args.sort === 'latest' ? 3 : 1,
            need_count: !args.cursor,
          },
          { allowCodes },
        );
        return { series_id: args.series_id, mode: 'comments', ...N.normalizeSeriesCommentsPayload(payload, 'comments') };
      }),
  }),

  defineTool({
    name: 'get_item_info',
    title: '章节反查所属作品',
    output: outputs.get_item_info,
    description: '按章节 item_id 反查所属作品、标题、字数与发布时间戳。',
    input: z.strictObject({ item_id: id }),
    handler: ({ item_id }, client: NovelSoundReader) =>
      run('get_item_info', async () => {
        const payload = await client.getObject(`/api/v1/items/${item_id}`);
        const item = rows(payload.data).find((row) => N.text(row.item_id_str ?? row.item_id ?? item_id) === item_id);
        const book_id = N.text(item?.book_id_str ?? item?.book_id);
        if (!item || !/^\d{1,20}$/.test(book_id))
          throw new N.ToolError('item_unavailable', '未找到所属作品', '从 get_book_directory 核对章节 item_id');
        return {
          item_id,
          book_id,
          book_title: N.text(item.book_name),
          author: N.text(item.author),
          title: N.text(item.title ?? item.chapter_title ?? item.item_title),
          chapter_number: N.int(item.chapter_number),
          word_count: N.int(item.chapter_word_number ?? item.word_number),
          version: N.text(item.version ?? item.item_version),
          publish_time: N.int(item.publish_time ?? item.first_pass_time),
        };
      }),
  }),

  defineTool({
    name: 'get_book_adaptation',
    title: '小说改编剧与章节映射',
    output: outputs.get_book_adaptation,
    description: '查询小说改编短剧/漫剧及章节与单集映射；matched=false 表示无匹配。',
    input: z.strictObject({ book_id: id, ...page(20) }),
    handler: (args, client: NovelSoundReader) =>
        run(
        'get_book_adaptation',
        async () => {
          const data = await client.getObject(`/v1/books/${args.book_id}/adaptation`);
          if (data.seriesId !== '' && !/^\d{1,20}$/.test(N.text(data.seriesId)))
            throw new N.ToolError('invalid_response', '改编结果缺少有效系列 ID', '核对作品 ID 或稍后重试', true);
          const series_id = N.text(data.seriesId) || null;
          const chapters = rows(data.chapters).map((row) => ({
            item_id: N.text(row.chapterId),
            series_id: N.text(row.seriesId),
            video_id: N.text(row.videoId),
          }));
          return paginate(
            {
              book_id: args.book_id,
              matched: !!series_id,
              series_id,
              last_matched_item_id: N.text(data.lastMatchedChapterId) || null,
              chapters,
            },
            'chapters',
            args,
          );
        },
        args.offset,
      ),
  }),

  defineTool({
    name: 'get_category_results',
    title: '分类选书与筛选',
    output: outputs.get_category_results,
    description:
      '按 get_categories(mode="selection") 的 selection 令牌（非分类 ID）筛选选书；filters 传 {组id: 选项id}，改筛选须清空 cursor。',
    input: z.strictObject({
      selection: z.string().min(1).max(1024),
      filters: z
        .record(z.string().min(1).max(64), z.string().regex(/^[oi]h?_[A-Za-z0-9_-]{1,30}$/))
        .refine((v) => Object.keys(v).length <= 8)
        .optional(),
      cursor: z
        .string()
        .regex(/^(?:\d{1,6}|1000000)$/)
        .optional(),
    }),
    handler: ({ selection, filters, cursor }, client: NovelSoundReader) =>
      run('get_category_results', async () => {
        const data = await client.getObject('/v1/category-results', {
          selection,
          filters: JSON.stringify(filters),
          cursor,
        });
        const items = rows(data.items).map((row) => ({
          book_id: N.text(row.bookId),
          title: N.text(row.title),
          author: N.text(row.author),
          author_id: N.text(row.authorId),
          abstract: N.truncate(N.text(row.intro), 160),
          score: row.score,
          tags: row.tags,
          word_count: row.wordNumber,
        }));
        return { ...cursorPage(data, items), filters: data.filters ?? [] };
      }),
  }),

  defineTool({
    name: 'resolve_link',
    title: '解析番茄书籍链接',
    description: '解析 fanqienovel.com 书页或 changdunovel.com/t/ 短链为 book_id。',
    input: z.strictObject({ url: z.string() }),
    output: outputs.resolve_link,
    meta: { wasm: false },
    handler: ({ url }) => run('resolve_link', () => resolveLink(url)),
  }),

  // Escape hatch
  // -------------------------------------------------------------------------

  defineTool({
    name: 'list_read_apis',
    title: '查询只读接口目录',
    output: outputs.list_read_apis,
    description: '本地查询 call_read_api 可用的补充 GET 模板、参数与限制（默认隐藏别名与已转正路由）。',
    input: z.strictObject(listInput),
    meta: { wasm: false },
    handler: (args) => result('list_read_apis', listReadApis(args)),
  }),

  defineTool({
    name: 'call_read_api',
    title: '通用只读 API 调用（/api/v1/*）',
    output: outputs.call_read_api,
    description:
      '调用 /api/v1/* 只读补充接口（模板先查 list_read_apis）；拦截账号、写入及批量全文，非对象 JSON 置于 data，超长仅返 preview。',
    input: z.strictObject({
      path: z.string().min(1).max(512).describe('如 /api/v1/books/123/share'),
      query: z
        .record(z.string().max(64), z.union([z.string().max(2048), z.number(), z.boolean()]))
        .optional(),
      allow_codes: z.array(z.int()).max(32).optional().describe('视为成功的业务码，如 [1301008]'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('call_read_api', async () => {
        const path = args.path.trim();
        if (!/^\/api\/v1\/[A-Za-z0-9_\-/.]+$/.test(path) || path.includes('..') || path.includes('//')) {
          throw new N.ToolError('invalid_path','只允许 /api/v1/ 只读路径','移除 ..、双斜线与特殊字符');
        }
        if (/^\/api\/v1\/(?:account|auth|chapters\/(?:batch|full))(?:\/|$)/.test(path)
          || /\/(?:add|digg|reply)\/?$/.test(path)) {
          throw new N.ToolError('invalid_path','不提供账号、写入或批量全文接口','请使用具名只读工具');
        }
        const payload = await client.get(path, args.query, { allowCodes: args.allow_codes });
        return N.asObject(payload) ?? { data: payload };
      }, 0, true),
  }),

];
