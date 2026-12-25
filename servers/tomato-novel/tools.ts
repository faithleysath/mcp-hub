import {toolFailure} from "../../shared/failure";
import {listContract} from '../../shared/lists';
import {resourceId,resourceIdPattern,encodeCursor,decodeCursor} from '../../shared/contracts';
/**
 * MCP server definition for tomato-novel-mcp: read-only novel-sound interface tools.
 */
import { defineTool, READ_ONLY, ToolFault } from '../../shared/mcp';
import { freshnessSchema, makeFreshness, TOMATO_TTL } from '../../shared/tomato';
import { z } from 'zod';
import { UpstreamError, type NovelSoundReader } from './client';
import * as N from './normalize';
import * as P from './public-apis';
import * as PN from './public-normalize';
import { withPublicBudget } from './public-client';
import { chapterCache, CHAPTER_TTL_MS, directoryCache, DIRECTORY_TTL_MS } from './cache';
import { bookIdPattern, resolveLink } from './resolve-link';
import { homeTabs,callInput,callReadApi,apiIds,projection,listReadApis } from './read-apis';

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

const id=resourceId.transform(String);
const offset = z.int().min(0).max(10_000_000).default(0).describe('Zero-based start position');
const page = (size: number) => ({ offset, limit: z.int().min(1).max(200).default(size).describe('Items per page') });
const tabCodes = {
search:{book:3,fulltext:5},
  home:homeTabs,
};
function tab(map: Record<string, number>, fallback: string, desc?: string) {
  const schema = z.enum(Object.keys(map))
    .default(fallback).transform(v => map[v]);
  return desc ? schema.describe(desc) : schema;
}

const cursor = { has_more: z.boolean(), next_offset: z.int().nullable() };
const named = z.object({ id: z.string(), title: z.string().optional() });
const str = z.string(), num = z.number(), bool = z.boolean();
const pageResult = { total: num, offset: num, returned: num, ...cursor };
const bookFields = {
  author: str.optional(), cover: str.optional(), abstract: str.optional(), category: str.optional(),
  categories: z.array(str).optional(), tags: z.array(str).optional(), score: num.optional(), status:z.enum(["completed","ongoing","hiatus","updated_today","unknown"]).optional(),
  chapter_count: num.optional(), word_count: num.optional(), read_count: str.optional(),
};
const work = named.extend({
kind:z.literal('book'),...bookFields,read_label:str.optional(),source:str.optional(),
});
const category = z.object({ id: str.optional(), name: str.optional() });

const replyItem = z.object({
  reply_id: str.optional(),
  text: str,
  user_name: str.optional(),
  commenter_id: str.optional(),
  is_author: bool.optional(),
  digg_count: num.optional(),
  created_at: num.optional(),
});
const commentItem = z.object({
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
const circleTopicItem = z.object({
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
const fresh = { freshness: freshnessSchema, truncated: bool.optional(), message: str.optional() };
const outputs = {
  get_homepage: z.object({
    returned: num.optional(), tab_type: str, tab_title: str, items: z.array(work), channels: z.array(z.object({ tab_type: str, title: str })),
next_cursor:str.nullable(),...fresh,
  }),
  list_categories: z.object({
    mode: z.enum(['default', 'selection']).optional(),
    category_tab: num, available: bool.optional(), hot_categories: z.array(category).optional(),
    tabs: z.array(z.object({ name: str.optional(), value: str.optional(), category_tab: num.optional() })).optional(),
    dims: z.array(z.object({ name: str, value: str })).optional(),
    categories: z.array(category.extend({
      selection: str.optional(), book_num: num.optional(), cover: str.optional(), dim: str.optional(), hot: bool.optional(),
      description: str.optional(), genre_type: num.optional(), book_type: num.optional(), group: str.optional(), category_type: num.optional(),
    })),
    ...pageResult, ...fresh,
  }),
  get_hot_search: z.object({
    mode: z.enum(['rank', 'words', 'tags', 'cues']).optional(),
    topics: z.array(z.object({ title: str, hot: str.optional(), reason: str.optional(), tag: str.optional(), source_id: str.optional(), url: str.optional() })).optional(),
    words: z.array(z.object({ title: str, is_hot: bool.optional(), book_id: str.optional(), tag_type: num.optional() })).optional(),
    tags: z.array(z.object({ title: str, is_hot: bool.optional(), book_id: str.optional(), tag_type: num.optional() })).optional(),
    cues: z.array(z.object({
      text: str, display_text: str.optional(), book_id: str.optional(),
      word_type: num.optional(), is_default: bool.optional(), query_types: z.array(str).optional(),
    })).optional(),
    ...fresh,
  }),
  get_rank_catalog: z.object({
    available: bool, rank_id: str, ranks: z.array(z.object({ name: str, algo_type: num })),
    categories: z.array(z.object({ id: str, name: str })), ...fresh,
  }),
  get_rank_board: z.object({
    returned: num.optional(), session_id: str.optional(), rank_id: str, rank_name: str.nullable(), algo_type: num, category_id: str, offset: num, count: num,
    items: z.array(work.extend({ rank: num })).optional(), has_more: bool, next_offset: num.nullable().optional(), ...fresh,
  }),
  get_book_comments: z.object({
    book_id: str, total: num.optional(), score_count: num.optional(), score_context: str.optional(),
    session_id: str.optional(), highlight_tags: z.array(str).optional(),
    offset: num, count: num, returned: num.optional(), has_more: bool, next_offset: num.nullable().optional(),
    comments: z.array(commentItem).optional(),
    hot_comments: z.array(commentItem).optional(),
    ...fresh,
  }),
  get_chapter_reviews: z.object({
    item_id: str, comment_source: num, available: bool, total: num,
    item_version: str.optional(), returned: num.optional(), has_more: bool.optional(), next_offset: z.null().optional(),
    paragraphs_truncated: bool.optional(),
    paragraphs: z.array(z.object({ paragraph_index: num, count: num, is_author: bool.optional(), comment_ids: z.array(str).optional() })).optional(), ...fresh,
  }),
  get_related_works: z.object({
    book_id: str,
    mode: z.enum(['reader', 'rank']).optional(),
    count: num,
    offset: num.optional(),
    returned: num.optional(),
    has_more: bool.optional(),
    next_offset: num.nullable().optional(),
    items: z.array(work.extend({ rank: num.optional(), first_item_id: str.optional() })),
    ...fresh,
  }),
  get_author_profile: z.object({
    user_id: str.optional(), name: str.optional(), description: str.optional(), follower_count: num.optional(),
    work_count: num.optional(), level: str.optional(), avatar: str.optional(),
    works: z.array(named.partial().extend({ ...bookFields,  read_label: str.optional() })), ...pageResult, ...fresh,
  }),
  get_chapter_summaries: z.object({
    book_id: str, summaries: z.array(z.object({ item_id: str, summary: str, truncated: bool })),
    returned: num, missing_item_ids: z.array(str), ...fresh,
  }),
  get_item_info: z.object({
    item_id: str, book_id: str, book_title: str, author: str, title: str,
    chapter_number: num.nullable(), word_count: num.nullable(), version: str,
    publish_time: num.nullable().optional().describe('Publication time in Unix seconds'), ...fresh,
  }),
  get_category_results: z.object({
    items: z.array(z.object({ book_id: str, title: str, author: str, author_id: str, abstract: str,
      score: z.union([str, num]).nullish(), tags: z.array(str).nullish(), word_count: num.nullish() })),
    returned: num, next_cursor: str.nullable(), has_more: bool, filters:z.array(z.object({id:str,name:str.optional(),title:str.optional(),options:z.array(z.object({id:str,name:str.optional(),title:str.optional()}))})), ...fresh,
  }),
  list_read_apis:z.object({items:z.array(z.object({api_id:z.enum(apiIds),title:str,required:str.nullable(),optional:z.array(str)})),total:num,limit:num,returned:num,...fresh}),
call_read_api:z.object({api_id:z.enum(apiIds),items:z.array(projection),limit:num,returned:num,offset:num.optional(),session_id:str.optional(),next_offset:num.nullable().optional(),...fresh}),
resolve_link: z.strictObject({ kind: z.literal('book'), book_id: z.string().regex(bookIdPattern), ...fresh }),
  search_works: z.object({
    query: z.string(), tab_type: str, tab_title: str.optional(),
    items: z.array(work.extend({
      matches: z.array(z.object({
        item_id: str.optional(), chapter_order: num.optional(), paragraph_id: num.optional(), snippet: str.optional(),
      })).optional(),
    })),
    tabs: z.array(z.object({ tab_type: str, title: str })).optional(),
    returned: num.optional(), unfiltered_next_offset: z.int().optional(),
    ...cursor, ...fresh,
  }),
  get_book_detail: z.object({
    id: z.string(),
    title: z.string().optional(),
    author: z.object({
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
    status:z.enum(["completed","ongoing","hiatus","updated_today","unknown"]).optional(),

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
    stats: z.object({
      urge_update_count: num,
      urge_update_text: str.optional(),
    }).optional(),
    ...fresh,
  }),
  get_book_directory: z.object({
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
    volumes: z.array(z.object({
      volume: str, start_index: z.int(), end_index: z.int(), chapter_count: z.int(),
      first_item_id: str, first_title: str, last_item_id: str, last_title: str,
    })).optional(),
    chapters: z.array(z.object({
      index: z.int(), item_id: z.string().optional(), title: z.string().optional(),
      volume: str.optional(), word_count: num.optional(), version: str.optional(),
    })),
    ...cursor, ...fresh,
  }),
  get_chapter_content: z.object({
    item_id: z.string(), title: str.optional(), content_decrypted: bool.optional(),
    source: z.enum(['novel', 'legacy_text']), note: str.optional(),
    format: z.enum(['text', 'html']), content: z.string(), offset: z.int(),
    returned_chars: z.int(), total_chars: z.int(),
    anchor_matched: bool.optional(), anchor_offset: z.int().optional(),
    occurrence: z.int().optional(), total_occurrences: z.int().optional(),
    nav: z.object({
      index: z.int(), total_chapters: z.int(), volume: str.optional(),
      prev_item_id: str.optional(), prev_title: str.optional(),
      next_item_id: str.optional(), next_title: str.optional(),
    }).optional(),
    ...cursor, ...fresh, truncated: bool,
  }),
  // Phase 1 new tools
  search_in_book: z.object({
    book_id: str, query: str, view: z.enum(['chapters', 'snippets']),
    total_hits: z.int(), offset: z.int(), returned: z.int(), returned_hits: z.int().optional(),
    chapters: z.array(z.object({
      item_id: str, title: str.optional(), order: z.int().optional(), hit_count: z.int(),
      exact_match: bool, snippets: z.array(str),
    })).optional(),
    matches: z.array(z.object({
      item_id: str, chapter_title: str.optional(), order: z.int().optional(), paragraph_index: z.int().optional(),
      text: str, exact_match: bool,
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_book_quotes: z.object({
    book_id: str, mode: z.enum(['highlights', 'excerpts']),
    total: z.int().optional(), offset: z.int(), returned: z.int(),
    highlights: z.array(z.object({
      item_id: str, content: str, comment_count: num.optional(), tag: str.optional(), paragraph_index: z.int().optional(),
    })).optional(),
    excerpts: z.array(z.object({
      id: str.optional(), item_id: str.optional(), chapter_title: str.optional(),
      content: str, digg_count: num.optional(), comment_count: num.optional(),
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_chapter_comments: z.object({
    book_id: str.optional(), item_id: str, mode: z.enum(['comments', 'bullets']),
    total: z.int().optional(), offset: z.int(), returned: z.int(),
    comments: z.array(commentItem).optional(),
    bullets: z.array(z.object({
      id: str.optional(), rank: z.int().optional(), is_clock_in: bool.optional(),
      clock_in_at: num.optional(), text: str, user_name: str.optional(),
      commenter_id: str.optional(), digg_count: num.optional(), created_at: num.optional(),
    })).optional(),
    ...cursor, ...fresh,
  }),
  get_book_circle: z.object({
    book_id: str, mode: z.enum(['topics', 'comments']),
    topic_count: num.optional(), total: num.optional(),
    offset: z.int(), returned: z.int(),
    topics: z.array(circleTopicItem).optional(),
    discussions: z.array(commentItem).optional(),
    pinned_topics: z.array(circleTopicItem).optional(),
    ...cursor, ...fresh,
  }),
  // Phase 2 new tool
  search_characters: z.object({
    query: str,
    total: z.int().optional(),
    returned: z.int(),
    has_more: bool,
    next_cursor: str.nullable(),
    groups: z.array(z.object({
      book_id: str.optional(),
      book_name: str.optional(),
      characters: z.array(z.object({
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
};

function rows(value: unknown): N.JsonObject[] {
  if (!Array.isArray(value) || value.some(row => !N.asObject(row)))
    throw new N.ToolError('invalid_response', 'Expected list missing from upstream response', 'Check arguments or retry later', true);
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
  'images',
  'cues',
  'comments',
  'highlights',
  'excerpts',
  'topics',
  'discussions',
  'groups',
  'bullets',
  'replies',
  'matches',
  'characters',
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
        value.message = 'Truncated at 48 KiB. Retry this page with a smaller limit to avoid skipping items.';
      }
      continue;
    }
    if (key === 'summaries') {
      value.returned = list.length;
      value.message = 'Preview too long; request smaller batches.';
      continue;
    }
    if (primary || !('has_more' in value)) {
      const more = primary && list.length > 0;
      Object.assign(value, { returned: list.length, has_more: more, next_offset: more ? start + list.length : null });
      if ('next_start_time' in value) value.next_start_time = null;
      if (primary && !more) value.message = 'First item too large; narrow the query.';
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

function result(toolName: string, value: unknown, start = 0) {
  attachFreshness(toolName, value);
  let body = JSON.stringify(value ?? null);
  let size = utf8Bytes(body);
  if (size > MAX_RESULT_BYTES) {
    const obj = value as N.JsonObject;
    const effectiveStart = typeof obj?.offset === 'number' ? obj.offset : start;
    fit(obj, effectiveStart, size);
    // Search cards may expand or be filtered, so returned count cannot advance the source offset.
    if (toolName === 'search_works' && obj.truncated && obj.has_more) {
      obj.has_more = false;
      obj.next_offset = null;
      obj.message = 'Results truncated. Retry this page with a smaller limit.';
    }
    body = JSON.stringify(value);
    size = utf8Bytes(body);
  }
  if (size > MAX_RESULT_BYTES) {
    throw new N.ToolError('too_large', 'Result too large', 'Narrow the query');
  }
  return value;
}

async function fetchDirectoryPayload(client: NovelSoundReader, bookId: string) {
  if (client.cacheEnabled) {
    const cached = directoryCache.get(bookId);
    if (cached) return { payload: cached.value, freshness: makeFreshness(TOMATO_TTL.get_book_directory, true, cached.fetchedAt) };
  }
  const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(bookId)}/directory`);
  const now = Date.now();
  if (client.cacheEnabled) {
    const size = utf8Bytes(JSON.stringify(payload));
    directoryCache.set(bookId, payload, DIRECTORY_TTL_MS, size, now);
  }
  return { payload, freshness: makeFreshness(TOMATO_TTL.get_book_directory, false, new Date(now).toISOString()) };
}

async function fetchChapterNovelPayload(
  client: NovelSoundReader,
  itemId: string,
) {
  const ttl = TOMATO_TTL.get_chapter_content;
  const cacheKey = itemId;
  if (client.cacheEnabled) {
    const cached = chapterCache.get(cacheKey);
    if (cached) {
      return { ...cached.value, freshness: makeFreshness(ttl, true, cached.fetchedAt) };
    }
  }
  const encoded = encodeURIComponent(itemId);
  let primaryError: unknown = null;
  try {
    const payload = await client.getObject(`/api/v1/chapters/${encoded}/novel`);
    const data = N.asObject(payload.data) ?? {};
    if (data.content_decrypted !== true || !N.text(data.content)) {
      primaryError = new Error('Illustrated chapter not decrypted (content_decrypted != true)');
    } else {
      const entry = { source: 'novel' as const, payload };
      const now = Date.now();
      if (client.cacheEnabled) {
        chapterCache.set(cacheKey, entry, CHAPTER_TTL_MS, utf8Bytes(JSON.stringify(payload)), now);
      }
      return { ...entry, freshness: makeFreshness(ttl, false, new Date(now).toISOString()) };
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
      const now = Date.now();
      if (client.cacheEnabled) {
        chapterCache.set(cacheKey, entry, CHAPTER_TTL_MS, utf8Bytes(raw), now);
      }
      return { ...entry, freshness: makeFreshness(ttl, false, new Date(now).toISOString()) };
    }
  } catch {
    // Report the primary illustrated-content error below.
  }
  throw primaryError instanceof Error ? primaryError : new Error(String(primaryError ?? 'Chapter read failed'));
}

export function fail(error: unknown) {
  let problem = new N.ToolError('upstream_error','Upstream unavailable','Retry later',true);
  if (error instanceof ToolFault) problem = new N.ToolError('invalid_arguments',error.message,'Check tool name, category, pagination and IDs against tools/list. Pass long IDs as strings.');
  else if (error instanceof N.ToolError) problem = error;
  else if (error instanceof UpstreamError) {
    if (error.code === 'directory_too_large')
      problem = new N.ToolError('too_large','The full directory exceeds 4 MiB','Request a single chapter or another book. Changing pagination will not help.');
    else if (error.status === 413) problem = new N.ToolError('too_large','Upstream response too large','Try a smaller resource');
    else if (error.status === 429) problem = new N.ToolError('rate_limited','Upstream rate limit reached','Retry later',true);
    else if (error.status === 404) problem = new N.ToolError('not_found','Resource not found','Check the ID');
    else if (error.upstreamCode !== undefined) problem = new N.ToolError('business_' + error.upstreamCode,'Upstream rejected the request','Check the book or chapter ID, category and filters');
    else if (error.status && error.status < 500)
      problem = new N.ToolError('invalid_request','Unsupported upstream request','Check IDs, category tokens and arguments. If pagination fails, retry without the cursor.');
  }
  const {code,message,retryable,next_action} = problem;
  return {isError:true as const, content:[{type:'text' as const, text:JSON.stringify(toolFailure(code,message+". "+next_action,retryable))}]};
}

async function run(toolName: string, fn: () => Promise<unknown>, start = 0) {
  return result(toolName, await fn(), start);
}

export const API_GUIDE = 'Prefer named tools. Use list_read_apis for supplemental GET templates before call_read_api. No accounts, writes or bulk chapter text.';



const collections: Record<string,string> = {
  get_hot_search: 'topics words tags cues',
  get_rank_catalog: 'ranks',
  search_works: 'items',
  get_homepage: 'items',
  list_categories: 'categories',
  get_rank_board: 'items',
  get_book_directory: 'chapters volumes',
  search_in_book: 'matches chapters',
  get_book_quotes: 'highlights excerpts',
  get_chapter_comments: 'comments bullets',
  get_book_circle: 'topics discussions',
  get_book_comments: 'comments',
  get_chapter_reviews: 'paragraphs',
  get_related_works: 'items',
  search_characters: 'groups',
  get_author_profile: 'works',
  get_chapter_summaries: 'summaries',
  get_category_results: 'items',
};
export const tools = [
  // -------------------------------------------------------------------------
  // Search & discovery
  // -------------------------------------------------------------------------

  defineTool({
    name: 'search_works',
    title: 'Search works',
description:'Search novels by title, author or full text. Filter by rating or word count.',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100).describe('Search text'),
      tab_type: tab(tabCodes.search, 'book', 'Search tab; fulltext returns matching passages'),
      offset,
      limit: z.number().int().min(1).max(20).optional().default(10).describe('Items per page'),
      include_cover: z.boolean().default(false).describe('Include cover image URLs'),
      include_tabs: z.boolean().default(false).describe('Include available search tab IDs and names'),
      min_word_count: z.int().positive().optional().describe('Keep works meeting this word count on the current page'),
      min_score: z.number().positive().max(10).optional().describe('Keep works meeting this rating on the current page'),
    }),
    output: outputs.search_works,
    handler: (args, client: NovelSoundReader) =>
      run('search_works', async () => {
        const payload = await client.getObject('/api/v1/search', {
          query: args.query,
          tab_type: args.tab_type,
          offset: args.offset,
          count: args.limit,
        });
        return N.normalizeSearchResponse(payload, args);
      }, args.offset),
  }),

  defineTool({
    name: 'get_homepage',
    title: 'Homepage feeds',
    output: outputs.get_homepage,
    description: 'List channels and recommendations. Pass next_cursor as cursor to continue.',
    input: z.strictObject({
        tab_type: tab(tabCodes.home, 'book', 'Novel recommendation channel'),
      cursor: str.max(12000).optional().describe("Previous next_cursor"),
      tab_index: z.int().min(0).max(2147483647).optional().describe('Current channel index'),
      last_tab_index: z.int().min(0).max(2147483647).optional().describe('Previous channel index'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_homepage', async () => {
        const tabType = args.tab_type;
let state={offset:0,session:''};
        if (args.cursor !== undefined) {
          try {
            state = decodeCursor(args.cursor, z.strictObject({
offset:z.int().nonnegative(),session:str.max(1024),
            }));
          } catch {
            throw new ToolFault('Invalid cursor');
          }
        }
        const { offset } = state;

        let items: N.MediaSummary[] = [];
        let tabs: Array<{ tab_type: number; title: string }> = [];
        let tabTitle = '';
        let nextOffset: number | null = null;
        let sessionId = state.session;
        let hasMore = false;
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
.filter(e=>N.int(e.tab_type)===tabType).map(entry=>({tab_type:tabType,title:N.text(entry.title)}));
          const selected = tabItems
            .map((entry) => N.asObject(entry))
            .find((entry) => entry !== null && N.int(entry.tab_type) === tabType);
          if (!selected) {
            throw new N.ToolError('tab_unavailable','Homepage channel unavailable','Use the book channel');
          }
          tabTitle = N.text(selected.title);
          items = N.collectMediaFromTree(selected);
          nextOffset = N.int(selected.next_offset);
          sessionId = N.text(selected.session_id) || sessionId;
          hasMore = selected.has_more === true;

        return {
          tab_type: tabType,
          tab_title: tabTitle,
          items,
          channels: tabs,
          has_more: hasMore,
          next_cursor: hasMore && nextOffset !== null
? encodeCursor({offset:nextOffset,session:sessionId})
            : null,
        };
      }),
  }),

  defineTool({
    name: 'list_categories',
    title: 'Browse categories',
    output: outputs.list_categories,
    description: 'List novel categories. Use selection mode for tokens accepted by get_category_results; available=false means no token.',
    input: z.strictObject({
      mode: z.enum(['default', 'selection']).default('default').describe('Selection returns tokens'),
      category_tab: z.number().int().min(1).max(10).optional().default(1).describe('1 male, 2 female audience'),
      offset,
      limit: z.int().min(1).max(100).default(30).describe('Items per page'),
    }),
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('list_categories', async () => {
        const payload = await client.getObject('/api/v1/category', { category_tab: args.category_tab });
        const normalized = args.mode === 'selection'
          ? N.normalizeCategorySelections(payload, args.category_tab)
          : N.normalizeCategory(payload);
        return paginate({ ...normalized, mode: args.mode, category_tab: args.category_tab }, 'categories', args);
      }, args.offset),
  }),

  defineTool({
    name: 'get_hot_search',
    title: 'Trending searches',
    output: outputs.get_hot_search,
    description: 'Read the search chart, popular terms, hot tags or search box prompts.',
    input: z.strictObject({
      mode: z.enum(['rank', 'words', 'tags', 'cues']).optional().default('rank').describe('Chart, popular terms, tags or rotating prompts'),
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
    title: 'Ranking catalog',
    output: outputs.get_rank_catalog,
    description: 'Find rank_id, algorithm and category IDs for get_rank_board.',
    input: z.strictObject({}),
    handler: (_, client: NovelSoundReader) =>
      run('get_rank_catalog', async () => {
        const home = await client.getObject('/api/v1/recommend/homepage', { tab_type: 2, offset: 0 });
        return N.normalizeRankCatalog(home);
      }),
  }),

  defineTool({
    name: 'get_rank_board',
    title: 'Ranked works',
    output: outputs.get_rank_board,
    description: 'Page through recommendations, completed books, Peak rankings, new books with rank numbers.',
    input: z.strictObject({
      rank_name: z.string().trim().min(1).max(60).optional().describe('Chart name; recommendations if omitted, ignored with algo_type'),
      algo_type: z.int().min(0).max(2147483647).optional().describe('Ranking algorithm overriding rank_name'),
      rank_id: id.optional().describe('Chart ID; fetched from homepage if omitted'),
      category_id: id.default('0').describe('Category ID; 0 selects all'),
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
              throw new N.ToolError('rank_unavailable','Ranking not found','Use get_rank_catalog to list rankings');
            }
            algo = N.int(fuzzy.algo_type) ?? undefined;
            matchedName = fuzzy.name;
          } else matchedName = ranks.find(r => r.algo_type === algo)?.name ?? '';
        }
        if (!rankId) throw new N.ToolError('rank_unavailable','Ranking ID not found','Use get_rank_catalog to list rankings');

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
    title: 'Book details',
    description: 'Read title, author, synopsis, tags, rating, word count and first and last chapter IDs for novels.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      include_stats: z.boolean().optional().default(false).describe('Include update requests when available'),
    }),
    output: outputs.get_book_detail,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_detail', async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/detail`);
        const detail = N.normalizeBookDetail(payload);
        if (!detail.id) throw new N.ToolError('book_unavailable','Book not found','Select a book ID from search_works');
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
    title: 'Chapter directory',
    description: 'List chapters or volumes. To locate neighboring chapters, supply exactly one of index, item_id or title_query with around.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      view: z.enum(['chapters', 'outline']).default('chapters').describe('Chapter list or volume outline'),
      order: z.enum(['asc', 'desc']).default('asc').describe('Use desc for newest first'),
      index: z.int().min(1).max(1_000_000).optional().describe('One-based chapter number; use one locator'),
      item_id: id.optional().describe('Locate by chapter ID alone'),
      title_query: z.string().trim().min(1).max(100).optional().describe('Locate by title substring alone'),
      around: z.int().min(0).max(50).default(5).describe('Adjacent chapters on each side'),
      offset,
      limit: z.int().min(1).max(200).default(25).describe('Items per page'),
    }),
    output: outputs.get_book_directory,
    handler: (args, client: NovelSoundReader) =>
      run('get_book_directory', async () => {
        const locators = [args.index !== undefined, args.item_id !== undefined, args.title_query !== undefined].filter(Boolean).length;
        if (locators > 1) {
          throw new N.ToolError('invalid_arguments', 'Only one of index, item_id and title_query is allowed', 'Keep one locator and retry');
        }
        const { payload, freshness } = await fetchDirectoryPayload(client, args.book_id);
        return { freshness, ...N.normalizeDirectory(payload, args.book_id, args.offset, args.limit, {
          view: args.view,
          order: args.order,
          index: args.index,
          item_id: args.item_id,
          title_query: args.title_query,
          around: args.around,
        }) };
      }, args.offset),
  }),

  defineTool({
    name: 'get_chapter_content',
    title: 'Chapter content',
    description: 'Read illustrated chapter text. An anchor selects a passage instead of offset and max_chars. Supply book_id with navigation enabled for adjacent chapters.',
    input: z.strictObject({
      item_id: id.describe('Chapter ID from the book directory'),
      format: z.enum(['text', 'html']).optional().default('text').describe('HTML retains paragraph and image markup'),
      offset: offset.describe('Zero-based character offset; ignored with anchor'),
      max_chars: z.number().int().min(1).max(50000).optional().default(6000).describe('Requested characters; about 15k Chinese characters fit in 48 KiB'),
      include_images: z.boolean().optional().default(true).describe('Show image URLs in plain text'),
      anchor: z.string().trim().min(1).max(200).optional().describe('Phrase to locate in this chapter'),
      occurrence: z.int().min(1).max(50).optional().default(1).describe('One-based occurrence of the phrase'),
      context_chars: z.int().min(50).max(4000).optional().default(600).describe('Context characters on each side'),
      book_id: id.optional().describe('Book ID for chapter navigation only'),
      include_nav: z.boolean().optional().default(false).describe('Include adjacent chapters; needs book_id'),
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
            note: 'Illustrated chapter unavailable. Showing text only.',
          };
        }
        if (args.include_nav && args.book_id) {
          try {
            const { payload: dirPayload } = await fetchDirectoryPayload(client, args.book_id);
            const nav = N.findChapterNav(dirPayload, args.item_id);
            if (nav) pageObj.nav = nav;
          } catch {
            // Keep chapter content even if directory nav lookup fails.
          }
        }
        return { ...pageObj, freshness: fetched.freshness };
      }, args.offset),
  }),

  // Phase 1 pure-TS tools: in-book search, quotes, chapter comments, book circle
  defineTool({
    name: 'search_in_book',
    title: 'Search within a book',
    description: 'Find chapters and passages. Exact matches rank first within each page; include_exact_only=true scans a bounded number of pages and keeps literal matches only.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      query: z.string().trim().min(1).max(100).describe('Search text'),
      offset: offset.describe('Start position in matching snippets'),
      limit: z.int().min(1).max(50).optional().default(10).describe('Matching snippets per page'),
      view: z.enum(['chapters', 'snippets']).optional().default('chapters').describe('Group by chapter or list snippets'),
      include_exact_only: z.boolean().optional().default(false).describe('Only literal matches; bounded scan'),
    }),
    output: outputs.search_in_book,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('search_in_book', () =>
        withPublicBudget(async (signal) => {
          const count = args.limit;
          if (!args.include_exact_only) {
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
    title: 'Reader highlights and excerpts',
    description: 'Get popular highlighted passages or selected book excerpts, optionally for one chapter.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      mode: z.enum(['highlights', 'excerpts']).optional().default('highlights').describe('Popular reader highlights or excerpts'),
      item_id: id.optional().describe('Restrict to one chapter'),
      offset,
      limit: z.int().min(1).max(50).optional().default(20).describe('Items per page'),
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
    title: 'Chapter comments',
    description: 'Read comments with replies or scrolling paragraph comments (duanping). Supply book_id in comments mode.',
    input: z.strictObject({
      item_id: id.describe('Chapter ID from the book directory'),
      book_id: id.optional().describe('Book ID needed for comments mode'),
      mode: z.enum(['comments', 'bullets']).optional().default('comments').describe('Chapter text comments or scrolling paragraph comments'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('Order for comments only'),
      include_replies: z.boolean().optional().default(true).describe('Include replies in comments mode'),
      offset,
      limit: z.int().min(1).max(50).optional().default(10).describe('Items per page'),
    }),
    output: outputs.get_chapter_comments,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_chapter_comments', () =>
        withPublicBudget(async (signal) => {
          if (args.mode === 'bullets') {
            const payload = await P.listBulletComments(
              { item_id: args.item_id, offset: args.offset, count: args.limit },
              signal,
            );
            return PN.normalizeBulletComments(payload, {
              book_id: args.book_id,
              item_id: args.item_id,
              offset: args.offset,
              count: args.limit,
            });
          }
          if (!args.book_id) {
            throw new N.ToolError('invalid_arguments', 'Both book_id and item_id are required for mode="comments"', 'Provide book_id or switch to mode="bullets"');
          }
          const payload = await P.listChapterComments(
            {
              book_id: args.book_id,
              item_id: args.item_id,
              offset: args.offset,
              count: args.limit,
              sort: args.sort,
              include_replies: args.include_replies,
            },
            signal,
          );
          return PN.normalizePublicChapterComments(payload, {
            book_id: args.book_id,
            item_id: args.item_id,
            count: args.limit,
            offset: args.offset,
            include_replies: args.include_replies,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_book_circle',
    title: 'Book community',
    description: 'Browse reader topics or the discussion feed for a book community (book circle).',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      mode: z.enum(['topics', 'comments']).optional().default('topics').describe('Topics or discussion feed'),
      include_pinned: z.boolean().optional().default(false).describe('Include pinned topics in topics mode'),
      offset,
      limit: z.int().min(1).max(50).optional().default(10).describe('Items per page'),
    }),
    output: outputs.get_book_circle,
    meta: { wasm: false },
    handler: (args, client: NovelSoundReader) =>
      run('get_book_circle', () =>
        withPublicBudget(async (signal) => {
          if (args.mode === 'comments') {
            const payload = await P.listCircleComments(
              { book_id: args.book_id, offset: args.offset, count: args.limit },
              signal,
            );
            return PN.normalizeBookCircleComments(payload, {
              book_id: args.book_id,
              offset: args.offset,
              count: args.limit,
            });
          }
          const payload = await P.listBookTopics(
            { book_id: args.book_id, offset: args.offset, count: args.limit },
            signal,
          );
          return PN.normalizeBookCircleTopics(payload, {
            book_id: args.book_id,
            offset: args.offset,
            count: args.limit,
            include_pinned: args.include_pinned,
          });
        }, client.signal),
      args.offset),
  }),

  // -------------------------------------------------------------------------
  // Comments / reviews / related / authors
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_book_comments',
    title: 'Book reviews',
    output: outputs.get_book_comments,
    description: 'Read book reviews, rating statistics, popular comments and tags.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      sort: z.enum(['hot', 'latest']).optional().default('hot').describe('Review order'),
      include_hot: z.boolean().optional().default(false).describe('Include popular reviews'),
      include_replies: z.boolean().optional().default(false).describe('Include review replies'),
      session_id: z.string().max(256).optional().describe('Reuse the session ID from the previous page'),
      limit: z.number().int().min(1).max(50).optional().default(10).describe('Items per page'),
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
              count: args.limit,
              sort: args.sort,
              include_hot: args.include_hot,
              session_id: args.session_id,
            },
            signal,
          );
          return PN.normalizePublicBookComments(payload, {
            book_id: args.book_id,
            count: args.limit,
            offset: args.offset,
            include_replies: args.include_replies,
            include_hot: args.include_hot,
          });
        }, client.signal),
      args.offset),
  }),

  defineTool({
    name: 'get_chapter_reviews',
    title: 'Paragraph comment counts',
    output: outputs.get_chapter_reviews,
    description: 'Get paragraph comments (duanping) grouped by paragraph: counts and IDs only, no text. Limited to 120 paragraphs without continuation.',
    input: z.strictObject({
      item_id: id.describe('Chapter ID from the book directory'),
      comment_source: z.int().min(0).max(2147483647).optional().default(3).describe('Comment source; 3 selects paragraph comments'),
      item_version: z.string().max(64).optional().describe('Chapter version from the directory'),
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
    title: 'Related works',
    output: outputs.get_related_works,
    description: 'Find reader recommendations or other books on the same chart.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      mode: z.enum(['reader', 'rank']).optional().default('reader').describe('Reader picks or chart peers'),
      offset: offset.describe('Start position for reader or rank mode'),
      limit: z.int().min(1).max(30).optional().default(15).describe('Items per page'),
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
        return withPublicBudget(async (signal) => {
            const payload = await P.getBookDetailRank(args.book_id, signal);
            const items = PN.normalizePublicBookList(payload, true);
            return paginate({ book_id: args.book_id, mode: 'rank', count: items.length, items }, 'items', {
              offset: args.offset,
              limit: args.limit,
            });
          }, client.signal);
      }, args.offset),
  }),

  // Phase 2 new tool: character card search
  defineTool({
    name: 'search_characters',
    title: 'Find characters',
    output: outputs.search_characters,
    description: 'Search character cards globally by name, grouped by book. No book filter. Continue only with a nonempty next_cursor.',
    input: z.strictObject({
      query: z.string().trim().min(1).max(100).describe('Character name'),
      limit: z.int().min(1).max(30).optional().default(10).describe('Items per page'),
      cursor: z.string().max(256).optional().describe('Reuse next_cursor unchanged'),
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
    title: 'Author profile',
    output: outputs.get_author_profile,
    description: 'Read an author biography, follower count and paged list of works.',
    input: z.strictObject({
      ...page(10),
      author_id: id.describe('Author user ID from book details'),
    }),
    handler: (args, client: NovelSoundReader) =>
      run('get_author_profile', async () => {
        const payload = await client.getObject(`/api/v1/authors/${encodeURIComponent(args.author_id)}`);
        const author = N.normalizeAuthor(payload);
        if (!author.user_id && !author.name && !author.works) throw new N.ToolError('author_unavailable','Author not found','Check the author ID');
        return paginate(author, 'works', args);
      }, args.offset),
  }),

  // -------------------------------------------------------------------------
  // Chapter and category lookups
  // -------------------------------------------------------------------------

  defineTool({
    name: 'get_chapter_summaries',
    title: 'Chapter previews',
    output: outputs.get_chapter_summaries,
    description: 'Batch non-AI chapter previews, not full text. Chapters without previews appear in missing_item_ids.',
    input: z.strictObject({
      book_id: id.describe('Book ID from search or a resolved link'),
      item_ids: z.array(id).min(1).max(20).describe('Chapter IDs to preview'),
      max_chars: z.int().min(40).max(2000).optional().default(120).describe('Preview characters per chapter'),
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

  defineTool({
    name: 'get_item_info',
    title: 'Chapter lookup',
    output: outputs.get_item_info,
    description: 'Find the parent book, title, word count and publication time (Unix seconds) by chapter ID.',
    input: z.strictObject({ item_id: id.describe('Chapter ID to trace to its parent book') }),
    handler: ({ item_id }, client: NovelSoundReader) =>
      run('get_item_info', async () => {
        const payload = await client.getObject(`/api/v1/items/${item_id}`);
        const item = rows(payload.data).find((row) => N.text(row.item_id_str ?? row.item_id ?? item_id) === item_id);
        const book_id = N.text(item?.book_id_str ?? item?.book_id);
        if (!item || !resourceIdPattern.test(book_id))
          throw new N.ToolError('item_unavailable', 'Parent book not found', 'Check item_id with get_book_directory');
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
    name: 'get_category_results',
    title: 'Filter category results',
    output: outputs.get_category_results,
    description: 'Use a selection token from list_categories, not a category ID. Map filter group IDs to option IDs and clear cursor when filters change.',
    input: z.strictObject({
      selection: z.string().min(1).max(1024).describe('Token from list_categories in selection mode, not a category ID'),
      filters: z
        .record(z.string().min(1).max(64), z.string().regex(/^[oi]h?_[A-Za-z0-9_-]{1,30}$/))
        .refine((v) => Object.keys(v).length <= 8)
        .optional().describe('Map group IDs to option IDs; clear cursor after changes'),
      cursor: z
        .string()
        .regex(/^(?:\d{1,6}|1000000)$/)
        .optional().describe('Reuse next_cursor unchanged'),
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
    title: 'Resolve a book link',
    description: 'Extract the book ID from a Fanqie book page or Changdu short link, including links in share text.',
    input: z.strictObject({ url: z.string().trim().min(1).describe('HTTPS book page, Changdu short link or share text containing one') }),
    output: outputs.resolve_link,
    meta: { wasm: false },
    handler: ({ url }) => run('resolve_link', () => resolveLink(url)),
  }),

  defineTool({
    name: 'list_read_apis',
    annotations: { ...READ_ONLY, openWorldHint: false },
    title: 'List read templates',
    description: 'List supplemental read templates and their supported parameters for call_read_api.',
    input: z.strictObject({}),
    output: outputs.list_read_apis,
    meta: { wasm: false },
    handler: () => result('list_read_apis', listReadApis()),
  }),
  defineTool({
    name: 'call_read_api',
    title: 'Call a read template',
    description: 'Read a fixed supplemental template by api_id from list_read_apis. Supply only its listed parameters.',
    input: callInput,
    output: outputs.call_read_api,
    handler: (a, client: NovelSoundReader) => run('call_read_api', () => callReadApi(client, a)),
  }),
].map(tool => {
  if (!Object.hasOwn(collections, tool.name)) return tool;
  const page = listContract(tool.output, collections[tool.name].split(' '));
  return {
    ...tool,
    output: page.schema,
    handler: async (args: any, client: NovelSoundReader) => {
      const data = await tool.handler(args, client) as N.JsonObject;
      if (tool.name === 'search_works' || tool.name === 'get_homepage') {
        const codes = tool.name === 'search_works' ? tabCodes.search : tabCodes.home;
        const tabName = (id: unknown) => Object.entries(codes).find(([, code]) => code === id)?.[0] ?? 'unknown';
        data.tab_type = tabName(data.tab_type);
        for (const row of rows(data.tabs ?? data.channels ?? [])) row.tab_type = tabName(row.tab_type);
      }
      return page.project(data, args);
    },
  };
});
