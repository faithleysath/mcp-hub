/**
 * MCP server definition for tomato-novel-mcp: read-only novel-sound interface tools.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { UpstreamError, type NovelSoundReader } from './client';
import * as N from './normalize';
import { bookIdPattern, resolveLink } from './resolve-link';
import { listInput, listReadApis } from './read-apis';

export interface ServerInfo {
  name: string;
  version: string;
}

/** Keep textual tool results within a context-friendly size. */
const MAX_RESULT_CHARS = 60_000;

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
const outputs = {
  get_homepage: z.looseObject({
    tab_type: num, tab_title: str, items: z.array(work), channels: z.array(z.object({ tab_type: num, title: str })),
    session_id: str, cell_id: str, used_series_feed: bool, next_page_hint: str.optional(), ...cursor,
  }),
  get_categories: z.looseObject({
    category_tab: num, available: bool.optional(), hot_categories: z.array(category).optional(),
    categories: z.array(category.extend({ selection: str.optional(), book_num: num.optional(), cover: str.optional() })),
    ...pageResult,
  }),
  get_hot_search: z.looseObject({
    topics: z.array(z.looseObject({ title: str, hot: str.optional(), reason: str.optional() })),
  }),
  get_rank_catalog: z.looseObject({
    available: bool, rank_id: str, ranks: z.array(z.object({ name: str, algo_type: num })),
    categories: z.array(z.object({ id: str, name: str })),
  }),
  get_rank_board: z.looseObject({
    rank_id: str, rank_name: str.nullable(), algo_type: num, category_id: str, offset: num, count: num,
    items: z.array(work.extend({ rank: num })).optional(), has_more: bool, next_offset: num.nullable().optional(),
  }),
  get_audio_source: z.looseObject({
    book_id: str, item_id: str, tone_id: str, available: bool, message: str.optional(),
    url: str.optional(), backup_url: str.optional(), is_encrypt: bool.optional(), encryption_key: str.optional(),
    duration_seconds: num.optional(), url_valid_seconds: num.optional(),
  }),
  get_chapter_timeline: z.looseObject({
    item_id: str, tone_id: str, genre: num, available: bool, cue_count: num,
    cues: z.array(z.object({ start_ms: num, text: str })), ...pageResult,
  }),
  get_series_detail: z.looseObject({
    series_id: str, title: str.optional(), intro: str.optional(), episode_count: num.optional(),
    episodes: z.array(z.looseObject({
      vid: str.optional(), index: num.optional(), title: str.optional(), duration_seconds: num.optional(),
    })), ...pageResult,
  }),
  get_manga_images: z.looseObject({ item_id: str, book_id: str, count: num, images: z.array(str), ...pageResult }),
  get_book_comments: z.looseObject({
    book_id: str, total_count: num.optional(), offset: num, count: num, has_more: bool, next_offset: num.nullable().optional(),
    comments: z.array(z.looseObject({
      id: str.optional(), text: str.optional(), score: num.optional(), user_name: str.optional(),
    })).optional(),
  }),
  get_chapter_reviews: z.looseObject({
    item_id: str, comment_source: num, available: bool, total: num,
    paragraphs: z.array(z.looseObject({ paragraph_index: num, count: num, comment_ids: z.array(str).optional() })).optional(),
  }),
  get_related_works: z.looseObject({ book_id: str, count: num, items: z.array(work) }),
  get_author_profile: z.looseObject({
    user_id: str.optional(), name: str.optional(), description: str.optional(), follower_count: num.optional(),
    works: z.array(named.partial()), ...pageResult,
  }),
  get_chapter_summaries: z.looseObject({
    book_id: str, summaries: z.array(z.object({ item_id: str, summary: str, truncated: bool })),
    returned: num, missing_item_ids: z.array(str),
  }),
  get_item_info: z.looseObject({
    item_id: str, book_id: str, book_title: str, author: str, title: str,
    chapter_number: num.nullable(), word_count: num.nullable(), version: str,
  }),
  get_book_adaptation: z.looseObject({
    book_id: str, matched: bool, series_id: str.nullable(), last_matched_item_id: str.nullable(),
    chapters: z.array(z.object({ item_id: str, series_id: str, video_id: str })), ...pageResult,
  }),
  get_category_results: z.looseObject({
    items: z.array(z.looseObject({ book_id: str, title: str, author: str, author_id: str, abstract: str })),
    returned: num, next_cursor: z.union([str, num]).nullable(), has_more: bool, filters: z.array(z.unknown()),
  }),
  list_read_apis: z.looseObject({
    total: num, returned: num, ...cursor, categories: z.array(str), usage_tip: str,
    apis: z.array(z.looseObject({
      path: str, category: str, summary: str, path_params: z.array(param), query_params: z.array(param),
    })),
  }),
  call_read_api: z.looseObject({ data: z.unknown().optional(), code: z.unknown().optional(), preview: z.unknown().optional() }),
  resolve_link: z.strictObject({ kind: z.literal('book'), book_id: z.string().regex(bookIdPattern) }),
  search_works: z.looseObject({ query: z.string(), tab_type: z.int(), items: z.array(named.extend({kind: z.string()})), ...cursor }),
  get_book_detail: z.looseObject({ id: z.string(), title: z.string().optional(), author: z.looseObject({name:z.string(), id:z.string()}) }),
  get_book_directory: z.looseObject({ book_id: z.string(), total_chapters: z.int(), offset: z.int(), returned: z.int(),
    chapters: z.array(z.looseObject({index:z.int(), item_id:z.string().optional(), title:z.string().optional()})), ...cursor }),
  get_chapter_content: z.looseObject({ item_id: z.string(), format:z.enum(['text','html']), content: z.string(), offset: z.int(),
    returned_chars: z.int(), total_chars: z.int(), truncated:z.boolean(), ...cursor }),
  get_book_tones: z.looseObject({ book_id: z.string(), tts_tones:z.array(named), audio_tones:z.array(named), offline_tts_tones:z.array(named) }),
};

function rows(value: unknown): N.JsonObject[] {
  if (!Array.isArray(value) || value.some(row => !N.asObject(row)))
    throw new N.ToolError('invalid_response', '上游未返回预期列表', '核对参数或稍后重试', true);
  return value;
}

function cursorPage(data: N.JsonObject, items: N.JsonObject[]) {
  const next_cursor = data.nextCursor ?? null;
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

function fit(value: N.JsonObject, start: number, length: number) {
  // Keep whole entries. Reserve space for the continuation metadata.
  const arrays = Object.entries(value).filter(([, v]) => Array.isArray(v))
    .map(([key, v]) => ({key, list:v as unknown[], size:JSON.stringify(v).length}))
    .sort((a,b) => b.size - a.size);
  let excess = length - MAX_RESULT_CHARS + 256;
  for (const {key, list} of arrays) {
    if (excess <= 0) break;
    while (list.length && excess > 0) excess -= JSON.stringify(list.pop()).length + 1;
    value.truncated = true;
    // Guest cursors identify upstream pages, not offsets into the clipped array.
    if ('next_cursor' in value) {
      if (key === 'items') value.returned = list.length;
      continue;
    }
    if (key === 'summaries') {
      value.returned = list.length;
      value.message = '预览过长，请分批查询。';
      continue;
    }
    const primary = ['chapters','items','works','episodes','images','cues','comments'].includes(key)
      || (key === 'categories' && 'category_tab' in value);
    if (primary || !('has_more' in value)) {
      const more = primary && list.length > 0;
      Object.assign(value, { returned:list.length, has_more:more, next_offset:more ? start + list.length : null });
      if (primary && !more) value.message = '首条数据过大，请缩小查询范围。';
    }
  }
  if (excess <= 0) return;
  for (const field of [value, N.asObject(value.author)]) {
    if (!field) continue;
    for (const [key, v] of Object.entries(field))
      if (key !== 'content' && key !== 'next_cursor' && typeof v === 'string' && v.length > 1000)
        field[key] = N.truncate(v, 1000);
  }
  if (typeof value.content === 'string') {
    const chunk = value.content;
    const budget = MAX_RESULT_CHARS - JSON.stringify({...value,content:''}).length - 64;
    let end = chunk.length;
    while (end && JSON.stringify(chunk.slice(0,end)).length > budget) end = Math.floor(end * 0.9);
    if (end < chunk.length)
      Object.assign(value, {content:chunk.slice(0,end), returned_chars:end, next_offset:start+end, has_more:true});
  }
  value.truncated = true;
}

function result(value: unknown, start = 0, raw = false) {
  let body = JSON.stringify(value ?? null);
  if (body.length > MAX_RESULT_CHARS && !raw) {
    fit(value as N.JsonObject, start, body.length);
    body = JSON.stringify(value);
  }
  if (body.length > MAX_RESULT_CHARS) {
    if (!raw) throw new N.ToolError('too_large', '结果过大', '请缩小查询范围');
    value = { truncated:true, message:'结果过大，仅展示预览，请缩小查询范围。', preview:body.slice(0,8000) };
    body = JSON.stringify(value);
  }
  return {content:[{type:'text' as const, text:body}], structuredContent:value as N.JsonObject};
}

export function fail(error: unknown) {
  let problem = new N.ToolError('upstream_error','上游暂不可用','稍后重试',true);
  if (error instanceof N.ToolError) problem = error;
  else if (error instanceof UpstreamError) {
    if (error.status === 413) problem = new N.ToolError('too_large',error.message.startsWith('上游完整目录') ? '上游完整目录超过 4 MiB，非分页参数问题' : '上游响应过大','改查单章或其他作品，调整分页参数无效');
    else if (error.upstreamCode !== undefined) problem = new N.ToolError('business_' + error.upstreamCode,'上游业务请求失败','核对作品或章节 ID、分类和筛选条件');
    else if (error.status && error.status < 500 && error.status !== 429)
      problem = new N.ToolError('invalid_request','上游不支持此请求','核对 ID、分类令牌和参数；翻页失败时去掉游标重试');
  }
  const {code,message,retryable,next_action} = problem;
  return {isError:true, content:[{type:'text' as const, text:JSON.stringify({code,message,retryable,next_action})}]};
}

async function run(fn: () => Promise<unknown>, start = 0, raw = false) {
  try {
    return result(await fn(), start, raw);
  } catch (error) {
    return fail(error);
  }
}

const API_GUIDE = '优先使用具名工具；确需调用 call_read_api 时，先调用 list_read_apis 查清真实路径模板与参数，勿凭空猜测。';

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;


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


export function createNovelSoundServer(
  client: NovelSoundReader,
  info: ServerInfo = { name: 'tomato-novel-mcp', version: '1.0.0' },

): McpServer {
  const server = new McpServer(info, {
    instructions: [
      API_GUIDE,
      'tomato-novel-mcp 把开源项目 novel-sound（什锦铺）的只读 HTTP 接口包装成 MCP 工具：可搜索番茄小说 / 短剧 / 漫剧 / 漫画 / 听书，获取详情、目录、正文、榜单、字幕与评论。',
      '典型流程：search_works 搜索 → get_book_detail / get_series_detail 看详情 → get_book_directory 拿章节 item_id → get_chapter_content（小说）或 get_manga_images（漫画）或 get_audio_source + get_chapter_timeline（听书）。',
      '所有接口只读；作品 ID、章节 item_id、series_id 都从工具返回中取，不要凭猜测填写。分页时把返回的 next_offset 作为下一次的 offset；get_homepage 还需原样回传 session_id / cell_id。',
      '内容来自上游第三方，仅供参考与个人合法阅读使用。',
    ].join('\n'),
  });

  // -------------------------------------------------------------------------
  // Search & discovery
  // -------------------------------------------------------------------------

  server.registerTool(
    'search_works',
    {
      title: '搜索作品（小说/短剧/漫剧/漫画/听书）',
      description:
        '按关键词搜索番茄小说、听书、漫画、短剧或漫剧。默认 all，剧集选 video；按 kind 区分类型，用 next_offset 翻页。',
      inputSchema: {
        query: z.string().trim().min(1).max(100).describe('搜索关键词，例如“剑来”'),
        tab_type: tab(tabCodes.search, 'all'),
        offset: offset.describe('结果偏移量（取自上一页 next_offset），默认 0'),
        count: z.number().int().min(1).max(20).optional().default(10).describe('每页数量，1–20，默认 10'),
      },
      outputSchema: outputs.search_works,
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject('/api/v1/search', {
          query: args.query,
          tab_type: args.tab_type,
          offset: args.offset,
          count: args.count,
        });
        return N.normalizeSearchResponse(payload, args.tab_type, args.query);
      }, args.offset),
  );

  server.registerTool(
    'get_homepage',
    {
      title: '首页推荐流 / 频道列表',
    outputSchema: outputs.get_homepage,
      description:
        '获取首页频道和推荐作品，默认 book。翻页时将 next_offset 传给 offset，并带回非空的 session_id 和 cell_id。',
      inputSchema: {
        tab_type: tab(tabCodes.home, 'book'),
        offset: offset.describe('翻页偏移，取自上一页 next_offset'),
        session_id: z.string().max(1024).optional().describe('翻页 session_id（上一页返回，原样带回）'),
        cell_id: id.optional().describe('两段式频道的 cell_id（上一页返回，原样带回）'),
        tab_index: z.int().min(0).max(2147483647).optional().describe('官方 tab_index（可选，默认不传）'),
        last_tab_index: z.int().min(0).max(2147483647).optional().describe('官方 last_tab_index（可选，默认不传）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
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
  );

  server.registerTool(
    'get_categories',
    {
      title: '分类页（频道分类）',
    outputSchema: outputs.get_categories,
      description: '获取书城分类页的分类列表（分类 id、名称、书籍数量、封面等）与热门分类。category_tab 默认 1（男生），2 为女生。用 offset/limit 分页；分类选书时传 mode="selection"，将返回的 categories[].selection 原样传给 get_category_results；available=false 表示当前频道没有可用令牌。',
      inputSchema: {
        mode: z.enum(['default', 'selection']).default('default'),
        category_tab: z.number().int().min(1).max(10).optional().default(1).describe('分类页 tab：1 男生，2 女生，默认 1'),
        offset: offset.describe('分类偏移，默认 0'),
        limit: z.int().min(1).max(100).default(30),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject('/api/v1/category', { category_tab: args.category_tab });
        const normalized = args.mode === 'selection'
          ? N.normalizeCategorySelections(payload, args.category_tab)
          : N.normalizeCategory(payload);
        return paginate({ ...normalized, category_tab: args.category_tab }, 'categories', args);
      }, args.offset),
  );

  server.registerTool(
    'get_hot_search',
    {
      title: '热搜榜',
    outputSchema: outputs.get_hot_search,
      description: '获取番茄热搜榜话题列表（标题、热度描述、推荐语）。可用于发现热门作品或作为搜索建议。',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () =>
      run(async () => {
        const payload = await client.getObject('/api/v1/search/hot');
        return N.normalizeHotSearch(payload);
      }),
  );

  server.registerTool(
    'get_rank_catalog',
    {
      title: '排行榜目录（榜单名 / 分类）',
    outputSchema: outputs.get_rank_catalog,
      description:
        '读取榜单目录：rank_id、可选榜单（推荐榜/完本榜/巅峰榜/新书榜/漫剧榜/短剧榜 等及其 algo_type）、可选分类（category_id + 名称）。' +
        '用榜单名或 algo_type 调用 get_rank_board 获取榜单内容。',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () =>
      run(async () => {
        const home = await client.getObject('/api/v1/recommend/homepage', { tab_type: 2, offset: 0 });
        return N.normalizeRankCatalog(home);
      }),
  );

  server.registerTool(
    'get_rank_board',
    {
      title: '排行榜榜单内容',
    outputSchema: outputs.get_rank_board,
      description:
        '获取指定榜单的一页内容。rank_name 例如“推荐榜”“完本榜”“巅峰榜”“新书榜”“漫剧榜”“短剧榜”；也可直接给 algo_type 或 rank_id。' +
        'category_id 用 get_rank_catalog 的 categories[].id（0=全部）。返回带 rank 序号的条目和 has_more，有 next_offset 时可续页。',
      inputSchema: {
        rank_name: z.string().trim().min(1).max(60).optional().describe('榜单名称，默认“推荐榜”'),
        algo_type: z.int().min(0).max(2147483647).optional().describe('榜单 algo_type（可选；给了就忽略 rank_name 匹配）'),
        rank_id: id.optional().describe('榜单 rank_id（可选；默认自动从首页目录获取）'),
        category_id: id.default('0').describe('榜单分类 id，0=全部，默认 0'),
        offset: offset.describe('偏移量，取自上一页 next_offset'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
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
  );

  // -------------------------------------------------------------------------
  // Books & chapters
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_book_detail',
    {
      title: '作品详情（小说/听书/漫画）',
      description:
        '按作品 ID 获取归一化详情：标题、作者、简介、封面、分类/标签、评分、字数、章节数、状态、首末章 item_id、阅读人数等。' +
        'book_id 必须来自 search_works / get_homepage / get_rank_board 等返回的 id（纯数字，1–20 位）。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id），如 search_works 返回的 id'),
      },
      outputSchema: outputs.get_book_detail,
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/detail`);
        const detail = N.normalizeBookDetail(payload);
        if (!detail.id) throw new N.ToolError('book_unavailable','未找到作品','从 search_works 重新选择作品 ID');
        return detail;
      }),
  );

  server.registerTool(
    'get_book_directory',
    {
      title: '作品目录（章节列表）',
      description:
        '获取作品的分卷/章节目录。返回 chapters[].item_id（读正文/字幕/评论要用）、title、word_count、version（段评需要）。' +
        '目录可能很长：用 offset/limit 分页，has_more 指示是否还有更多。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id）'),
        offset: offset.describe('章节偏移，默认 0'),
        limit: z.int().min(1).max(200).default(25),
      },
      outputSchema: outputs.get_book_directory,
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/directory`);
        return N.normalizeDirectory(payload, args.book_id, args.offset, args.limit);
      }, args.offset),
  );

  server.registerTool(
    'get_chapter_content',
    {
      title: '章节正文（含插图的小说图文正文）',
      description:
        '读取一个章节的正文。item_id 是章节目录里的 item_id（不是 book_id）。默认返回去 HTML 后的纯文本；format="html" 返回带 <p>/<img> 的原文。' +
        '优先走 /api/v1/chapters/{item_id}/novel 的已解密图文正文，失败时回退旧的纯文字章节接口。' +
        'max_chars 默认 6000（最大 50000），用 next_offset 续读。',
      inputSchema: {
        item_id: id.describe('章节 item_id（来自 get_book_directory）'),
        format: z.enum(['text', 'html']).optional().default('text').describe('text=纯文本（默认），html=保留段落与插图标签的原文'),
        offset,
        max_chars: z.number().int().min(1).max(50000).optional().default(6000).describe('最大返回字符数，默认 6000，最大 50000'),
        include_images: z.boolean().optional().default(true).describe('text 模式下是否把插图 URL 标成“[插图] url”，默认 true'),
      },
      outputSchema: outputs.get_chapter_content,
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const id = encodeURIComponent(args.item_id);
        let primaryError: unknown = null;
        try {
          const payload = await client.getObject(`/api/v1/chapters/${id}/novel`);
          const data = N.asObject(payload.data) ?? {};
          if (data.content_decrypted !== true || !N.text(data.content)) {
            primaryError = new Error('图文正文尚未解密（content_decrypted != true）');
          } else {
            return { source: 'novel', ...N.normalizeChapterContent(payload, args.item_id, args.max_chars, args.include_images, args.format, args.offset) };
          }
        } catch (error) {
          primaryError = error;
        }

        // Fallback: legacy text-only chapter route (the app does the same).
        try {
          const fallback = await client.getObject(`/api/v1/chapters/${id}`);
          const raw = N.extractTextFromAny(fallback);
          if (raw) {
            return {
              source: 'legacy_text',
              item_id: args.item_id,
              title: '',
              content_decrypted: true,
              format: 'text',
              ...N.contentPage(raw, args.offset, args.max_chars),
              note: '图文接口不可用，已回退纯文字接口。',
            };
          }
        } catch {
          // Report the primary illustrated-content error below.
        }
        throw primaryError instanceof Error ? primaryError : new Error(String(primaryError ?? '章节正文获取失败'));
      }, args.offset),
  );

  // -------------------------------------------------------------------------
  // Audio / timeline
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_book_tones',
    {
      title: '听书音色列表',
      description:
        '获取一本书可用的朗读音色：tts_tones（智能朗读，id/title/description/badge）、audio_tones（真人讲书）、offline_tts_tones、recommend_tone。' +
        '拿到 tone_id 后可用于 get_audio_source 与 get_chapter_timeline。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id）'),
      },
      outputSchema: outputs.get_book_tones,
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/tones`);
        return { book_id: args.book_id, ...N.normalizeTones(payload) };
      }),
  );

  server.registerTool(
    'get_audio_source',
    {
      title: '听书音频地址（单章）',
    outputSchema: outputs.get_audio_source,
      description:
        '获取听书某一章的音频播放信息：主 URL、备用 URL、是否加密、encryption_key、时长、过期时间。book_id 是书籍 ID，item_id 是章节 item_id。' +
        'tone_id 默认 0（可能对纯 TTS 书报 NO_THIS_TONE）；拿不到时先用 get_book_tones 选一个音色再传，例如 97。' +
        'URL 是上游签名地址，会过期；重新调用可刷新。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id）'),
        item_id: id.describe('章节 item_id（目录里的一章）'),
        tone_id: id.default('0').describe('默认 0；建议从 get_book_tones 选取有效音色'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(
          `/api/v1/audio/books/${encodeURIComponent(args.book_id)}/chapters/${encodeURIComponent(args.item_id)}`,
          { tone_id: args.tone_id },
        );
        return N.normalizeAudioSource(payload, args.book_id, args.item_id, args.tone_id);
      }),
  );

  server.registerTool(
    'get_chapter_timeline',
    {
      title: '边听边读字幕轨（时间轴）',
    outputSchema: outputs.get_chapter_timeline,
      description:
        '获取某一章的边听边读字幕轨，返回 cues: [{start_ms, text}]。默认 genre=1、tone_id=0，建议先用 get_book_tones 选择音色。没有字幕是正常情况，会返回 available=false（对应上游 code 1301008）。',
      inputSchema: {
        ...page(100),
        item_id: id.describe('章节 item_id'),
        tone_id: id.default('0').describe('默认 0；建议从 get_book_tones 选取有效音色'),
        genre: z.int().min(0).max(2147483647).optional().default(1).describe('书籍 genre，默认 1（通常小说=1）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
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
          available: cues.length > 0,
          cue_count: cues.length,
          ...(cues.length === 0
            ? { message: code === 1301008 ? '该章节没有可用的字幕轨（上游 code 1301008）。' : '未返回字幕数据。' }
            : {}),
          ...paginate({cues}, 'cues', args),
        };
      }, args.offset),
  );

  // -------------------------------------------------------------------------
  // Series (short drama / manju) & manga
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_series_detail',
    {
      title: '短剧 / 漫剧系列详情',
    outputSchema: outputs.get_series_detail,
      description:
        '获取短剧或漫剧系列的详情：标题、简介、封面、集数、播放量、演员表 cast、分类、原著书卡 original_book，以及分页剧集 episodes（vid/index/title/duration_seconds）。' +
        'series_id 来自 search_works(tab_type=video) 或 get_homepage 条目的 id。',
      inputSchema: {
        ...page(20),
        series_id: id.describe('系列 ID（series_id）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/series/${encodeURIComponent(args.series_id)}`);
        return paginate(N.normalizeSeriesDetail(payload, args.series_id), 'episodes', args);
      }, args.offset),
  );

  server.registerTool(
    'get_manga_images',
    {
      title: '漫画章节图片',
    outputSchema: outputs.get_manga_images,
      description:
        '获取漫画某一话的图片 URL 列表（图片是公开 CDN 地址）。item_id 是漫画章节目录里的 item_id（用 get_book_directory 取，传入漫画的 book_id）。' +
        'book_id 必填：本机实测不传时上游会 500 解析失败。',
      inputSchema: {
        ...page(20),
        item_id: id.describe('漫画章节 item_id（来自 get_book_directory）'),
        book_id: id.describe('漫画作品 ID（book_id，必填）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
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
  );

  // -------------------------------------------------------------------------
  // Comments / reviews / related / authors
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_book_comments',
    {
      title: '书评列表（作品评论）',
    outputSchema: outputs.get_book_comments,
      description:
        '获取一本书的书评列表与统计：total_count（评论数）、score_count（打分人数）、score_context（如“982人点评”）、comments（id/text/score/点赞/回复数/作者名/时间）。' +
        '用 count/offset 分页（next_offset 取自响应）。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id）'),
        count: z.number().int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
        offset: offset.describe('偏移量，取自上一页 next_offset 或 0'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/comments`, {
          count: args.count,
          offset: args.offset,
        });
        return { book_id: args.book_id, ...N.normalizeBookComments(payload, args.count, args.offset) };
      }, args.offset),
  );

  server.registerTool(
    'get_chapter_reviews',
    {
      title: '章评 / 段评（按段落汇总）',
    outputSchema: outputs.get_chapter_reviews,
      description:
        '获取某章的章评/段评汇总（按段落 index 的评论数量与 comment_ids）。默认 comment_source=3 取段评；' +
        'item_version 可从 get_book_directory 的章节 version 拿到（可选）。返回只看有评论的段落（最多 120 条）。' +
        '仅返回段落索引与计数等汇总信息，不含评论正文。',
      inputSchema: {
        item_id: id.describe('章节 item_id'),
        comment_source: z.int().min(0).max(2147483647).optional().default(3).describe('评论来源，默认 3（段评）'),
        item_version: z.string().max(64).optional().describe('章节 version（来自 get_book_directory，可选）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/chapters/${encodeURIComponent(args.item_id)}/reviews`, {
          comment_source: args.comment_source,
          item_version: args.item_version || undefined,
        }, { allowCodes: [103001, 1301008] });
        return { item_id: args.item_id, comment_source: args.comment_source, ...N.normalizeChapterReviews(payload) };
      }),
  );

  server.registerTool(
    'get_related_works',
    {
      title: '关联作品（原著小说 / 改编短剧）',
    outputSchema: outputs.get_related_works,
      description: '获取与作品关联的其它作品：原著小说（kind=book）或改编短剧（kind=video）。可能为空。',
      inputSchema: {
        book_id: id.describe('作品 ID（book_id）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/related`);
        return { book_id: args.book_id, ...N.normalizeRelatedWorks(payload) };
      }),
  );

  server.registerTool(
    'get_author_profile',
    {
      title: '作者主页',
    outputSchema: outputs.get_author_profile,
      description: '将作者 user_id 传入 author_id，获取作者资料（昵称、头像、简介、粉丝数、作品数、等级）及其作品列表。',
      inputSchema: {
        ...page(10),
        author_id: id.describe('作者 user_id（如 book detail 的 author.id / author_id）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/authors/${encodeURIComponent(args.author_id)}`);
        const author = N.normalizeAuthor(payload);
        if (!author.user_id && !author.name && !author.works) throw new N.ToolError('author_unavailable','未找到作者','核对作者 ID');
        return paginate(author, 'works', args);
      }, args.offset),
  );

  // -------------------------------------------------------------------------
  // Chapter, adaptation and category lookups
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_chapter_summaries',
    {
      title: '批量章节预览与摘要',
    outputSchema: outputs.get_chapter_summaries,
      description:
        '按目录中的 item_id 请求上游章节预览/摘要（非 AI 生成，不返回全文）。每次 1–20 章；missing_item_ids 表示暂无预览。',
      inputSchema: { book_id: id, item_ids: z.array(id).min(1).max(20) },
      annotations: READ_ONLY,
    },
    async ({ book_id, item_ids }) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${book_id}/chapters/summary`, { item_ids });
        const entries = rows(N.asObject(payload.data)?.summary_item_data);
        const summaries = entries.flatMap((row) => {
          const item_id = N.text(row.item_id);
          const summary = N.text(row.summary);
          return item_ids.includes(item_id) && summary
            ? [{ item_id, summary: N.truncate(summary, 2000), truncated: summary.length > 2000 }]
            : [];
        });
        return {
          book_id,
          summaries,
          returned: summaries.length,
          missing_item_ids: item_ids.filter((key) => !summaries.some((row) => row.item_id === key)),
        };
      }),
  );

  server.registerTool(
    'get_item_info',
    {
      title: '章节反查所属作品',
    outputSchema: outputs.get_item_info,
      description:
        '用章节 item_id 反查作品、标题和章节信息。book_id 可传 get_book_detail，item_id 可传 get_chapter_content。',
      inputSchema: { item_id: id },
      annotations: READ_ONLY,
    },
    async ({ item_id }) =>
      run(async () => {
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
        };
      }),
  );

  server.registerTool(
    'get_book_adaptation',
    {
      title: '小说改编剧与章节映射',
    outputSchema: outputs.get_book_adaptation,
      description:
        '查询改编短剧或漫剧。matched=false 表示暂无匹配；series_id 可原样传给 get_series_detail。offset/limit 分页查看章节与单集映射。',
      inputSchema: { book_id: id, ...page(20) },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(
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
  );

  server.registerTool(

    'get_category_results',
    {
      title: '分类选书与筛选',
    outputSchema: outputs.get_category_results,
      description:
        '传 get_categories(mode="selection") 的 categories[].selection（不是分类 ID）。filters 为筛选组 id 到 options[].id 的对象；翻页保持筛选条件并原样传 next_cursor，改筛选时清空 cursor。',
      inputSchema: {
        selection: z.string().min(1).max(1024),
        filters: z
          .record(z.string().min(1).max(64), z.string().regex(/^[oi]h?_[A-Za-z0-9_-]{1,30}$/))
          .refine((v) => Object.keys(v).length <= 8)
          .optional(),
        cursor: z
          .string()
          .regex(/^(?:\d{1,6}|1000000)$/)
          .optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ selection, filters, cursor }) =>
      run(async () => {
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
  );

  server.registerTool(
    'resolve_link',
    {
      title: '解析番茄书籍链接',
      description: '本地解析 fanqienovel.com 书页或查询 changdunovel.com/t/ 分享短链，返回可传给 get_book_detail 的字符串 book_id。',
      inputSchema: { url: z.string().describe('完整 HTTPS 书页链接或分享短链') },
      outputSchema: outputs.resolve_link,
      annotations: READ_ONLY,
    },
    async ({ url }) => run(() => resolveLink(url)),
  );

  // Escape hatch
  // -------------------------------------------------------------------------

  server.registerTool(
    'list_read_apis',
    {
      title: '查询只读接口目录',
    outputSchema: outputs.list_read_apis,
      description: '本地查询 call_read_api 可用的补充 GET 路径、参数与限制。支持分类、关键词或路径模板，默认隐藏纯别名。',
      inputSchema: listInput,
      annotations: READ_ONLY,
    },
    async (args) => result(listReadApis(args)),
  );

  server.registerTool(
    'call_read_api',
    {
      title: '通用只读 API 调用（/api/v1/*）',
    outputSchema: outputs.call_read_api,
      description:
        API_GUIDE + '仅允许 /api/v1/ 开头的路径，不提供账号、写入或批量全文接口，' +
        '例如 /api/v1/series/{id}/related、/api/v1/videos/{vid}/danmaku 等。' +
        'path 只接受字母数字和 - _ . /；query 为键值对象。返回原始对象；非对象 JSON 放在 data 中，过长时仅返回 preview。',
      inputSchema: {
        path: z.string().min(1).max(512).describe('以 /api/v1/ 开头的只读路径，例如 /api/v1/series/123/related'),
        query: z
          .record(z.string().max(64), z.union([z.string().max(2048), z.number(), z.boolean()]))
          .optional()
          .describe('查询参数对象，例如 {"count": 10, "offset": 0}'),
        allow_codes: z.array(z.int()).max(32).optional().describe('视为成功的业务 code（可选，例如 [1301008]）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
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
  );

  return server;
}
