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
function tab(map: Record<string, number>, fallback: string) {
  return z.union([z.enum(Object.keys(map)), z.literal(Object.values(map))])
    .default(fallback).transform(v => typeof v === 'number' ? v : map[v])
    .describe(Object.entries(map).map(([key, value]) => key + '=' + value).join('，'));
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
      kind: z.string(),
      matches: z.array(z.looseObject({
        item_id: str.optional(), chapter_order: num.optional(), paragraph_id: num.optional(), snippet: str.optional(),
      })).optional(),
    })),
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
      item_id: str, title: str.optional(), order: z.int().optional(), hit_count: z.int(), snippets: z.array(str),
    })).optional(),
    matches: z.array(z.looseObject({
      item_id: str, chapter_title: str.optional(), order: z.int().optional(), paragraph_index: z.int().optional(), text: str,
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

export const API_GUIDE = '优先使用具名工具；确需调用 call_read_api 时，先调用 list_read_apis 查清真实路径模板与参数，勿凭空猜测。';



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
      '按关键词搜索番茄小说、听书、漫画、短剧或漫剧。默认 all，剧集选 video，正文搜书选 fulltext（命中正文时附带 matches[] 片段）；按 kind 区分类型，用 next_offset 翻页。',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100).describe('搜索关键词，例如“剑来”'),
      tab_type: tab(tabCodes.search, 'all'),
      offset: offset.describe('结果偏移量（取自上一页 next_offset），默认 0'),
      count: z.number().int().min(1).max(20).optional().default(10).describe('每页数量，1–20，默认 10'),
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
        return N.normalizeSearchResponse(payload, args.tab_type, args.query);
      }, args.offset),
  }),

  defineTool({
    name: 'get_homepage',
    title: '首页推荐流 / 频道列表',
    output: outputs.get_homepage,
    description:
      '获取首页频道和推荐作品，默认 book。翻页时将 next_offset 传给 offset，并带回非空的 session_id 和 cell_id。',
    input: z.strictObject({
      tab_type: tab(tabCodes.home, 'book'),
      offset: offset.describe('翻页偏移，取自上一页 next_offset'),
      session_id: z.string().max(1024).optional().describe('翻页 session_id（上一页返回，原样带回）'),
      cell_id: id.optional().describe('两段式频道的 cell_id（上一页返回，原样带回）'),
      tab_index: z.int().min(0).max(2147483647).optional().describe('官方 tab_index（可选，默认不传）'),
      last_tab_index: z.int().min(0).max(2147483647).optional().describe('官方 last_tab_index（可选，默认不传）'),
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
    description: '获取书城分类页的分类列表（分类 id、名称、书籍数量、封面等）与热门分类。category_tab 默认 1（男生），2 为女生。分类选书传 mode="selection"（原样传 selection 给 get_category_results）；短剧分类枚举传 mode="video"（免签直连）。',
    input: z.strictObject({
      mode: z.enum(['default', 'selection', 'video']).default('default'),
      category_tab: z.number().int().min(1).max(10).optional().default(1).describe('分类页 tab：1 男生，2 女生，默认 1（mode="video" 时忽略）'),
      offset: offset.describe('分类偏移，默认 0'),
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
    description:
      '获取番茄热搜发现信息：mode="rank"（默认，热搜榜话题）、mode="words"（免签热搜词）、mode="tags"（免签热标签）、mode="cues"（免签搜索框提示词）。',
    input: z.strictObject({
      mode: z.enum(['rank', 'words', 'tags', 'cues']).optional().default('rank').describe('rank=热搜榜（默认），words=热搜词，tags=热标签，cues=搜索提示词'),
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
    description:
      '读取榜单目录：rank_id、可选榜单（推荐榜/完本榜/巅峰榜/新书榜/漫剧榜/短剧榜 等及其 algo_type）、可选分类（category_id + 名称）。' +
      '用榜单名或 algo_type 调用 get_rank_board 获取榜单内容。',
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
    description:
      '获取指定榜单的一页内容。rank_name 例如“推荐榜”“完本榜”“巅峰榜”“新书榜”“漫剧榜”“短剧榜”；也可直接给 algo_type 或 rank_id。' +
      'category_id 用 get_rank_catalog 的 categories[].id（0=全部）。返回带 rank 序号的条目和 has_more，有 next_offset 时可续页。',
    input: z.strictObject({
      rank_name: z.string().trim().min(1).max(60).optional().describe('榜单名称，默认“推荐榜”'),
      algo_type: z.int().min(0).max(2147483647).optional().describe('榜单 algo_type（可选；给了就忽略 rank_name 匹配）'),
      rank_id: id.optional().describe('榜单 rank_id（可选；默认自动从首页目录获取）'),
      category_id: id.default('0').describe('榜单分类 id，0=全部，默认 0'),
      offset: offset.describe('偏移量，取自上一页 next_offset'),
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
    description:
      '按作品 ID 获取归一化详情：标题、作者、简介、封面、分类/标签、评分、字数、章节数、状态、首末章 item_id、阅读人数等。可选 include_stats=true 补充公开催更统计。' +
      'book_id 必须来自 search_works / get_homepage / get_rank_board 等返回的 id（纯数字，1–20 位）。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id），如 search_works 返回的 id'),
      include_stats: z.boolean().optional().default(false).describe('是否补充公开催更统计（默认 false）'),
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
      '获取作品的分卷/章节目录。支持 view="outline" 查看 L0 分卷骨架、order="desc" 倒序看最新章，或用互斥定位器（index / item_id / title_query）配合 around 返回目标章及其前后邻章与 prev_item_id/next_item_id。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      view: z.enum(['chapters', 'outline']).default('chapters').describe('chapters=章节列表（默认），outline=分卷大纲骨架'),
      order: z.enum(['asc', 'desc']).default('asc').describe('排序方向：asc 正序（默认），desc 倒序（最新章在前）'),
      index: z.int().min(1).max(1_000_000).optional().describe('按 1-based 章节序号定位（与 item_id/title_query 互斥）'),
      item_id: id.optional().describe('按章节 item_id 定位（与 index/title_query 互斥）'),
      title_query: z.string().trim().min(1).max(100).optional().describe('按章节标题关键词定位（与 index/item_id 互斥）'),
      around: z.int().min(0).max(50).default(5).describe('定位模式下前后各返回的邻章数，默认 5'),
      offset: offset.describe('章节/分卷偏移，默认 0'),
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
      '读取一个章节的正文。item_id 是章节目录里的 item_id（不是 book_id）。支持 anchor + occurrence + context_chars 在章内精准定位原文片段，支持配合 book_id 与 with_nav=true 返回上下章导航。max_chars 默认 6000（最大 50000），用 next_offset 续读。',
    input: z.strictObject({
      item_id: id.describe('章节 item_id（来自 get_book_directory）'),
      format: z.enum(['text', 'html']).optional().default('text').describe('text=纯文本（默认），html=保留段落与插图标签的原文'),
      offset,
      max_chars: z.number().int().min(1).max(50000).optional().default(6000).describe('最大返回字符数，默认 6000，最大 50000'),
      include_images: z.boolean().optional().default(true).describe('text 模式下是否把插图 URL 标成“[插图] url”，默认 true'),
      anchor: z.string().trim().min(1).max(200).optional().describe('可选正文锚点词句，开启章内锚点精读（忽略 offset/max_chars）'),
      occurrence: z.int().min(1).max(50).optional().default(1).describe('锚点第几次出现（1 开始），默认 1'),
      context_chars: z.int().min(50).max(4000).optional().default(600).describe('锚点前后各保留的上下文字符数，默认 600'),
      book_id: id.optional().describe('可选作品 ID，配合 with_nav=true 返回上下章导航'),
      with_nav: z.boolean().optional().default(false).describe('是否附带上一章/下一章导航（需同时提供 book_id）'),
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
      '免签直连检索指定作品正文中的关键词，返回命中章节与上下文高亮片段。view="chapters" 按章聚合，view="snippets" 按命中片段平铺；用返回的 next_offset 翻页。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      query: z.string().trim().min(1).max(100).describe('书内搜索关键词，如人物名、道具或名台词'),
      offset: offset.describe('命中片段偏移量，取自上一页 next_offset，默认 0'),
      count: z.int().min(1).max(50).optional().default(10).describe('每页命中片段数，1–50，默认 10'),
      limit: z.int().min(1).max(50).optional().describe('count 的别名；传入时优先使用 limit'),
      view: z.enum(['chapters', 'snippets']).optional().default('chapters').describe('chapters=按章聚合（默认），snippets=按片段平铺'),
    }),
    output: outputs.search_in_book,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('search_in_book', () =>
        withPublicBudget(async (signal) => {
          const count = args.limit ?? args.count;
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
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_book_quotes',
    title: '作品热门划线与书摘',
    description:
      '免签直连获取作品的高热度划线名场面（mode="highlights"，默认，可按 item_id 筛选）或书摘列表（mode="excerpts"）。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      mode: z.enum(['highlights', 'excerpts']).optional().default('highlights').describe('highlights=热门划线名场面（默认），excerpts=书摘'),
      item_id: id.optional().describe('可选章节 item_id，用于筛选单章划线或书摘'),
      offset: offset.describe('分页偏移，默认 0'),
      limit: z.int().min(1).max(50).optional().default(20).describe('每页条数，1–50，默认 20'),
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
    description:
      '免签直连读取章节评论正文与楼中楼回复（mode="comments"，需同时提供 book_id 和 item_id）或弹幕段评（mode="bullets"，仅需 item_id）。',
    input: z.strictObject({
      item_id: id.describe('章节 item_id（来自 get_book_directory）'),
      book_id: id.optional().describe('作品 ID（mode="comments" 时必填）'),
      mode: z.enum(['comments', 'bullets']).optional().default('comments').describe('comments=章评正文（默认），bullets=弹幕段评'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('排序：hot 最热（默认），latest 最新（仅 comments 模式）'),
      include_replies: z.boolean().optional().default(true).describe('是否附带楼中楼回复（仅 comments 模式），默认 true'),
      offset: offset.describe('分页偏移，取自上一页 next_offset，默认 0'),
      count: z.int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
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
    description:
      '免签直连读取作品书圈的用户话题（mode="topics"，默认，可设 include_pinned=true 附带运营置顶话题）或社区讨论流（mode="comments"）。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      mode: z.enum(['topics', 'comments']).optional().default('topics').describe('topics=书圈话题（默认），comments=社区讨论'),
      include_pinned: z.boolean().optional().default(false).describe('是否附带官方/运营置顶话题（仅 topics 模式），默认 false'),
      offset: offset.describe('分页偏移，取自上一页 next_offset，默认 0'),
      count: z.int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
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
    description:
      '获取一本书可用的朗读音色（view="tones"，默认：tts_tones/audio_tones/offline_tts_tones/recommend_tone）或有声书详情视图（view="detail"：时长、听书热度、关联音色等）。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      view: z.enum(['tones', 'detail']).optional().default('tones').describe('tones=音色列表（默认），detail=有声书详情视图'),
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
      '获取听书某一章的音频播放信息：主 URL、备用 URL、是否加密、encryption_key、时长、过期时间。book_id 是书籍 ID，item_id 是章节 item_id。' +
      'tone_id 默认 0（可能对纯 TTS 书报 NO_THIS_TONE）；拿不到时先用 get_book_tones 选一个音色再传，例如 97。' +
      'URL 是上游签名地址，会过期；重新调用可刷新。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      item_id: id.describe('章节 item_id（目录里的一章）'),
      tone_id: id.default('0').describe('默认 0；建议从 get_book_tones 选取有效音色'),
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
      '获取某一章的边听边读字幕轨（view="cues"，默认，返回 cues: [{start_ms, text}]）或音频毫秒与正文段落映射（view="timepoints"，需同时提供 book_id）。没有数据时返回 available=false。',
    input: z.strictObject({
      ...page(100),
      item_id: id.describe('章节 item_id'),
      view: z.enum(['cues', 'timepoints']).optional().default('cues').describe('cues=字幕轨（默认），timepoints=音频段落时间点映射'),
      book_id: id.optional().describe('作品 ID（view="timepoints" 时必填）'),
      tone_id: id.default('0').describe('默认 0；建议从 get_book_tones 选取有效音色'),
      genre: z.int().min(0).max(2147483647).optional().default(1).describe('书籍 genre，默认 1（通常小说=1）'),
      req_type: z.int().min(1).max(5).optional().default(3).describe('timepoints 模式请求类型（1 智能朗读，2 真人，3 段落匹配音频，4 段落匹配文字，5 本地朗读），默认 3'),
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
    description:
      '获取短剧或漫剧系列的详情与分页剧集（view="detail"，默认）、相关短剧（view="related"）或视频频道关联同类小说（view="related_books"，免签直连）。' +
      'series_id 来自 search_works(tab_type=video) 或 get_homepage 条目的 id。',
    input: z.strictObject({
      ...page(20),
      series_id: id.describe('系列 ID（series_id）'),
      view: z.enum(['detail', 'related', 'related_books']).optional().default('detail').describe('detail=系列详情与剧集（默认），related=相关短剧，related_books=关联同类小说'),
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
    description:
      '获取漫画某一话的图片 URL 列表（图片是公开 CDN 地址）。item_id 是漫画章节目录里的 item_id（用 get_book_directory 取，传入漫画的 book_id）。' +
      'book_id 必填：本机实测不传时上游会 500 解析失败。',
    input: z.strictObject({
      ...page(20),
      item_id: id.describe('漫画章节 item_id（来自 get_book_directory）'),
      book_id: id.describe('漫画作品 ID（book_id，必填）'),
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
    description:
      '免签直连获取一本书的书评列表与统计：total_count、score_count、score_context、session_id、highlight_tags 及每条评论正文/评分/点赞/回复数/commenter_id/阅读时长。支持 sort="hot"|"latest"、include_hot 与 include_replies；翻页带回 next_offset 与 session_id。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('排序：hot 最热（默认），latest 最新'),
      include_hot: z.boolean().optional().default(false).describe('是否请求热评区块，默认 false'),
      include_replies: z.boolean().optional().default(false).describe('是否附带楼中楼回复预览，默认 false'),
      session_id: z.string().max(256).optional().describe('翻页时可带回上一页返回的 session_id'),
      count: z.number().int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
      offset: offset.describe('偏移量，取自上一页 next_offset 或 0'),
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
    description:
      '获取某章的章评/段评汇总（按段落 index 的评论数量与 comment_ids）。默认 comment_source=3 取段评；' +
      'item_version 可从 get_book_directory 的章节 version 拿到（可选）。返回只看有评论的段落（最多 120 条）。' +
      '仅返回段落索引与计数等汇总信息，不含评论正文。',
    input: z.strictObject({
      item_id: id.describe('章节 item_id'),
      comment_source: z.int().min(0).max(2147483647).optional().default(3).describe('评论来源，默认 3（段评）'),
      item_version: z.string().max(64).optional().describe('章节 version（来自 get_book_directory，可选）'),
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
    description:
      '发现与作品相关的其它书剧：mode="related"（默认，原著小说/改编短剧）、mode="reader"（免签阅读器同类书推荐）、mode="rank"（免签该书所在榜单书籍列表）。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      mode: z.enum(['related', 'reader', 'rank']).optional().default('related').describe('related=关联作品（默认），reader=阅读器同类书推荐，rank=单书所在榜单'),
      offset: offset.describe('分页偏移（reader/rank 模式生效），默认 0'),
      limit: z.int().min(1).max(30).optional().default(15).describe('每页条数，1–30，默认 15'),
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
      '免签直连按角色名（如“齐夏”）搜索角色卡，按所属作品分组返回 book_id、book_name、character_id、讨论热度等。注意：上游接口按角色名全局匹配且不支持按 book_id 过滤；仅当上游返回非空 next_cursor 时才可续页。',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100).describe('角色名关键词，例如“齐夏”'),
      limit: z.int().min(1).max(30).optional().default(10).describe('期望返回条数，1–30，默认 10'),
      cursor: z.string().max(256).optional().describe('翻页游标，仅原样传入上一页返回的非空 next_cursor'),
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
    description: '将作者 user_id 传入 author_id，获取作者资料（昵称、头像、简介、粉丝数、作品数、等级）及其作品列表。',
    input: z.strictObject({
      ...page(10),
      author_id: id.describe('作者 user_id（如 book detail 的 author.id / author_id）'),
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
      '按目录中的 item_id 请求上游章节预览/摘要（非 AI 生成，不返回全文）。每次 1–20 章；默认每章紧凑截断至 120 字（可通过 max_chars 放宽至 2000），missing_item_ids 表示暂无预览。',
    input: z.strictObject({
      book_id: id,
      item_ids: z.array(id).min(1).max(20),
      max_chars: z.int().min(40).max(2000).optional().default(120).describe('每章预览最大字数，默认 120（可放宽至 2000）'),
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
      '免签直连获取听书章节评论（kind="audio"）、漫画章节评论（kind="comic"）或有声书音频弹幕（kind="audio_danmaku"）。需提供 book_id 与 item_id。',
    input: z.strictObject({
      book_id: id.describe('作品 ID（book_id）'),
      item_id: id.describe('章节 item_id'),
      kind: z.enum(['audio', 'comic', 'audio_danmaku']).optional().default('audio').describe('audio=听书评论（默认），comic=漫画评论，audio_danmaku=音频弹幕'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('排序：hot 最热，latest 最新（audio/comic 生效）'),
      offset: offset.describe('分页偏移（audio/comic 翻页及 audio_danmaku 当前时间窗内续读），默认 0'),
      count: z.int().min(1).max(50).optional().default(15).describe('每页条数，1–50，默认 15'),
      start_time: z.int().min(0).max(86_400_000).optional().default(0).describe('音频弹幕起始毫秒（audio_danmaku 生效），默认 0'),
      total_time: z.int().min(1).max(86_400_000).optional().default(300_000).describe('音频弹幕时间窗毫秒（audio_danmaku 生效），默认 300000'),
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
      '获取短剧/漫剧的剧评列表（mode="comments"，默认）、热评（mode="hot"）、评论回复（mode="replies"，需传 comment_id）或单集弹幕（mode="danmaku"，需传 vid）。若上游未对该剧开放返回 available=false。',
    input: z.strictObject({
      series_id: id.describe('系列 ID（series_id）'),
      mode: z.enum(['comments', 'hot', 'replies', 'danmaku']).optional().default('comments').describe('comments=剧评，hot=热评，replies=评论回复，danmaku=单集弹幕'),
      vid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional().describe('单集 vid（mode="danmaku" 时必填，mode="hot" 可选）'),
      comment_id: id.optional().describe('主评论 ID（mode="replies" 时必填）'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('排序：hot 智能热度（默认），latest 最新（仅 comments 模式）'),
      cursor: z.string().max(256).optional().describe('翻页游标，取自上一页 next_cursor'),
      count: z.int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
      start_offset_time: z.int().min(0).max(86_400_000).optional().default(0).describe('弹幕起始位置毫秒（danmaku 模式），默认 0'),
      playlet_item_duration: z.int().min(0).max(86_400).optional().default(120).describe('单集时长秒（danmaku 模式），默认 120'),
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
    description:
      '用章节 item_id 反查作品、标题、字数与首次发布时间戳（publish_time）。book_id 可传 get_book_detail，item_id 可传 get_chapter_content。',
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
    description:
      '查询改编短剧或漫剧。matched=false 表示暂无匹配；series_id 可原样传给 get_series_detail。offset/limit 分页查看章节与单集映射。',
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
      '传 get_categories(mode="selection") 的 categories[].selection（不是分类 ID）。filters 为筛选组 id 到 options[].id 的对象；翻页保持筛选条件并原样传 next_cursor，改筛选时清空 cursor。',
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
    description: '本地解析 fanqienovel.com 书页或查询 changdunovel.com/t/ 分享短链，返回可传给 get_book_detail 的字符串 book_id。',
    input: z.strictObject({ url: z.string().describe('完整 HTTPS 书页链接或分享短链') }),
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
    description: '本地查询 call_read_api 可用的补充 GET 路径、参数与限制。支持分类、关键词或路径模板，默认隐藏纯别名。',
    input: z.strictObject(listInput),
    meta: { wasm: false },
    handler: (args) => result('list_read_apis', listReadApis(args)),
  }),

  defineTool({
    name: 'call_read_api',
    title: '通用只读 API 调用（/api/v1/*）',
    output: outputs.call_read_api,
    description:
      API_GUIDE + '仅允许 /api/v1/ 开头的路径，不提供账号、写入或批量全文接口，' +
      '例如 /api/v1/series/{id}/related、/api/v1/videos/{vid}/danmaku 等。' +
      'path 只接受字母数字和 - _ . /；query 为键值对象。返回原始对象；非对象 JSON 放在 data 中，过长时仅返回 preview。',
    input: z.strictObject({
      path: z.string().min(1).max(512).describe('以 /api/v1/ 开头的只读路径，例如 /api/v1/series/123/related'),
      query: z
        .record(z.string().max(64), z.union([z.string().max(2048), z.number(), z.boolean()]))
        .optional()
        .describe('查询参数对象，例如 {"count": 10, "offset": 0}'),
      allow_codes: z.array(z.int()).max(32).optional().describe('视为成功的业务 code（可选，例如 [1301008]）'),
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
