/**
 * MCP server definition for tomato-novel-mcp: read-only novel-sound interface tools.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { UpstreamError, type NovelSoundReader } from './client';
import * as N from './normalize';

export interface ServerInfo {
  name: string;
  version: string;
}

/** Keep textual tool results within a context-friendly size. */
const MAX_RESULT_CHARS = 60_000;

type ToolTextResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

function ok(value: unknown): ToolTextResult {
  let body: string;
  if (typeof value === 'string') body = value;
  else body = JSON.stringify(value, null, 2);
  if (body.length > MAX_RESULT_CHARS) {
    body = `${body.slice(0, MAX_RESULT_CHARS)}\n…（结果过长已截断，共 ${body.length} 字符）`;
  }
  return { content: [{ type: 'text', text: body }] };
}

function fail(error: unknown): ToolTextResult {
  let message: string;
  if (error instanceof UpstreamError) {
    message = error.message;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
  };
}

async function run(fn: () => Promise<unknown>): Promise<ToolTextResult> {
  try {
    return ok(await fn());
  } catch (error) {
    return fail(error);
  }
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : String(value ?? '').trim();
}

const SERIES_TABS = new Set([5, 8, 16, 24]);
const HOMEPAGE_HINTS: Record<number, N.MediaKind | undefined> = {
  2: 'book',
  5: 'audio',
  8: 'video',
  9: 'manga',
  16: 'video',
  24: 'manju',
};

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

export interface ServerOptions {
  /** Register the Shuqi source tools. The wasm (fanqie-only) build has no Shuqi. */
  shuqi?: boolean;
}

export function createNovelSoundServer(
  client: NovelSoundReader,
  info: ServerInfo = { name: 'tomato-novel-mcp', version: '1.0.0' },
  options: ServerOptions = {},
): McpServer {
  const server = new McpServer(info, {
    instructions: [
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
        '按关键词搜索 novel-sound 的五类内容。tab_type：1=综合（默认），3=书籍/小说，11=短剧（含漫剧），8=漫画，2=听书，4=社区，5=全文。' +
        '返回归一化后的条目（kind/id/title/author/cover 等）、has_more 与 next_offset；翻页时把 next_offset 传给下一次的 offset。' +
        '注意：11 返回的条目里 kind=manju 表示漫剧，id 是 series_id；kind=video 的 id 也是 series_id，episode_id 是当前集 vid。',
      inputSchema: {
        query: z.string().min(1).describe('搜索关键词，例如“剑来”'),
        tab_type: z
          .number()
          .int()
          .optional()
          .default(1)
          .describe('搜索分类：1 综合，3 书籍，11 短剧/漫剧，8 漫画，2 听书，4 社区，5 全文，13 买书。默认 1'),
        offset: z.number().int().min(0).optional().default(0).describe('结果偏移量（取自上一页 next_offset），默认 0'),
        count: z.number().int().min(1).max(20).optional().default(10).describe('每页数量，1–20，默认 10'),
      },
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
      }),
  );

  server.registerTool(
    'get_homepage',
    {
      title: '首页推荐流 / 频道列表',
      description:
        '获取首页分类推荐流。tab_type：2=推荐/小说（默认），5=听书，8=看剧（短剧），16=视频，24=漫剧，9=漫画。' +
        '返回归一化条目 items、频道列表 channels 以及翻页游标 next_offset / session_id / cell_id（翻页时原样带回）。' +
        '听书/看剧/视频/漫剧频道内部走两段式 series-feed；首次调用会返回 cell_id。若 offset>0 且带上了 cell_id，会直接续页。',
      inputSchema: {
        tab_type: z.number().int().optional().default(2).describe('频道 tab_type：2 推荐，5 听书，8 看剧，16 视频，24 漫剧，9 漫画'),
        offset: z.number().int().min(0).optional().default(0).describe('翻页偏移，取自上一页 next_offset'),
        session_id: z.string().optional().describe('翻页 session_id（上一页返回，原样带回）'),
        cell_id: z.string().optional().describe('两段式频道的 cell_id（上一页返回，原样带回）'),
        tab_index: z.number().int().optional().describe('官方 tab_index（可选，默认不传）'),
        last_tab_index: z.number().int().optional().describe('官方 last_tab_index（可选，默认不传）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const tabType = args.tab_type;
        const offset = args.offset;
        const hint = HOMEPAGE_HINTS[tabType];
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
          await applySeriesFeed(cellId);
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
            throw new Error(
              `未知的 tab_type=${tabType}。可用值：${tabs.map((t) => `${t.tab_type}=${t.title}`).join('，')}`,
            );
          }
          tabTitle = N.text(selected.title);
          items = N.collectMediaFromTree(selected, hint);
          nextOffset = N.int(selected.next_offset);
          sessionId = N.text(selected.session_id) || sessionId;
          hasMore = selected.has_more === true;
          cellId = cellId || deepFindCellId(selected);

          if (seriesTab && cellId) {
            await applySeriesFeed(cellId);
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
      }),
  );

  server.registerTool(
    'get_categories',
    {
      title: '分类页（频道分类）',
      description: '获取书城分类页的分类列表（分类 id、名称、书籍数量、封面等）与热门分类。category_tab 默认 1（男生），2 为女生。分类较多，用 offset/limit 分页。',
      inputSchema: {
        category_tab: z.number().int().min(1).max(10).optional().default(1).describe('分类页 tab：1 男生，2 女生，默认 1'),
        offset: z.number().int().min(0).optional().default(0).describe('分类偏移，默认 0'),
        limit: z.number().int().min(1).max(300).optional().default(100).describe('最多返回多少分类，默认 100'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject('/api/v1/category', { category_tab: args.category_tab });
        const normalized = N.normalizeCategory(payload);
        const all = N.asArray(normalized.categories);
        const start = Math.min(args.offset, all.length);
        const end = Math.min(all.length, start + args.limit);
        return {
          category_tab: args.category_tab,
          total: all.length,
          offset: start,
          has_more: end < all.length,
          categories: all.slice(start, end),
          hot_categories: normalized.hot_categories,
          rule: normalized.rule,
          tabs: normalized.tabs,
        };
      }),
  );

  server.registerTool(
    'get_hot_search',
    {
      title: '热搜榜',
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
      description:
        '获取指定榜单的一页内容。rank_name 例如“推荐榜”“完本榜”“巅峰榜”“新书榜”“漫剧榜”“短剧榜”；也可直接给 algo_type 或 rank_id。' +
        'category_id 用 get_rank_catalog 的 categories[].id（0=全部）。返回带 rank 序号的条目、has_more 与 next_offset。',
      inputSchema: {
        rank_name: z.string().optional().describe('榜单名称，默认“推荐榜”'),
        algo_type: z.number().int().optional().describe('榜单 algo_type（可选；给了就忽略 rank_name 匹配）'),
        rank_id: z.string().optional().describe('榜单 rank_id（可选；默认自动从首页目录获取）'),
        category_id: z.number().int().min(0).optional().default(0).describe('榜单分类 id，0=全部，默认 0'),
        offset: z.number().int().min(0).optional().default(0).describe('偏移量，取自上一页 next_offset'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        let rankId = args.rank_id ?? '';
        let algo = args.algo_type;
        let matchedName = args.rank_name ?? '推荐榜';

        if (!rankId || algo === undefined) {
          const home = await client.getObject('/api/v1/recommend/homepage', { tab_type: 2, offset: 0 });
          const catalog = N.normalizeRankCatalog(home);
          const ranks = N.asArray(catalog.ranks) as Array<{ name: string; algo_type: number }>;
          if (!rankId) rankId = N.text(catalog.rank_id);
          if (algo === undefined) {
            const exact = ranks.find((r) => r.name === args.rank_name || r.name === matchedName);
            const fuzzy = exact ?? ranks.find((r) => r.name.includes(args.rank_name ?? matchedName) || args.rank_name?.includes(r.name) === true);
            if (!fuzzy) {
              throw new Error(
                `找不到榜单“${args.rank_name ?? matchedName}”。可用榜单：${ranks.map((r) => `${r.name}(algo_type=${r.algo_type})`).join('，')}`,
              );
            }
            algo = N.int(fuzzy.algo_type) ?? undefined;
            matchedName = fuzzy.name;
          }
        }
        if (!rankId) throw new Error('无法从首页获取 rank_id，请显式传入 rank_id 或 algo_type。');

        const payload = await client.getObject(`/api/v1/rank/${encodeURIComponent(rankId)}`, {
          algo_type: algo,
          rank_sub_info_id: args.category_id,
          offset: args.offset > 0 ? args.offset : undefined,
        });
        const board = N.normalizeRankBoard(payload, args.offset);
        return { rank_id: rankId, rank_name: matchedName, algo_type: algo, category_id: args.category_id, ...board };
      }),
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
        book_id: z.string().min(1).describe('作品 ID（book_id），如 search_works 返回的 id'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/detail`);
        return N.normalizeBookDetail(payload);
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
        book_id: z.string().min(1).describe('作品 ID（book_id）'),
        offset: z.number().int().min(0).optional().default(0).describe('章节偏移，默认 0'),
        limit: z.number().int().min(1).max(500).optional().default(100).describe('最多返回多少章，1–500，默认 100'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/books/${encodeURIComponent(args.book_id)}/directory`);
        return N.normalizeDirectory(payload, args.book_id, args.offset, args.limit);
      }),
  );

  server.registerTool(
    'get_chapter_content',
    {
      title: '章节正文（含插图的小说图文正文）',
      description:
        '读取一个章节的正文。item_id 是章节目录里的 item_id（不是 book_id）。默认返回去 HTML 后的纯文本；format="html" 返回带 <p>/<img> 的原文。' +
        '优先走 /api/v1/chapters/{item_id}/novel 的已解密图文正文，失败时回退旧的纯文字章节接口。' +
        'max_chars 默认 12000（最大 50000），超过会截断并给出 total_chars。',
      inputSchema: {
        item_id: z.string().min(1).describe('章节 item_id（来自 get_book_directory）'),
        format: z.enum(['text', 'html']).optional().default('text').describe('text=纯文本（默认），html=保留段落与插图标签的原文'),
        max_chars: z.number().int().min(500).max(50000).optional().default(12000).describe('最大返回字符数，默认 12000，最大 50000'),
        include_images: z.boolean().optional().default(true).describe('text 模式下是否把插图 URL 标成“[插图] url”，默认 true'),
      },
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
            return { source: 'novel', ...N.normalizeChapterContent(payload, args.item_id, args.max_chars, args.include_images, args.format) };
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
              content: raw.length > args.max_chars ? raw.slice(0, args.max_chars) : raw,
              total_chars: raw.length,
              truncated: raw.length > args.max_chars,
              note: '图文接口不可用，已回退纯文字接口。',
            };
          }
        } catch {
          // Report the primary illustrated-content error below.
        }
        throw primaryError instanceof Error ? primaryError : new Error(String(primaryError ?? '章节正文获取失败'));
      }),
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
        book_id: z.string().min(1).describe('作品 ID（book_id）'),
      },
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
      description:
        '获取听书某一章的音频播放信息：主 URL、备用 URL、是否加密、encryption_key、时长、过期时间。book_id 是书籍 ID，item_id 是章节 item_id。' +
        'tone_id 默认 0（可能对纯 TTS 书报 NO_THIS_TONE）；拿不到时先用 get_book_tones 选一个音色再传，例如 97。' +
        'URL 是上游签名地址，会过期；重新调用可刷新。',
      inputSchema: {
        book_id: z.string().min(1).describe('作品 ID（book_id）'),
        item_id: z.string().min(1).describe('章节 item_id（目录里的一章）'),
        tone_id: z.string().optional().default('0').describe('音色 id，默认 "0"；可从 get_book_tones 的 tts_tones[].id 获取'),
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
      description:
        '获取某一章的边听边读字幕轨，返回 cues: [{start_ms, text}]。必须显式传 genre 与有效 tone_id（默认 genre=1, tone_id="1" 经常无字幕；' +
        '请先用 get_book_tones 拿音色 id；genre 推荐 1）。没有字幕是正常情况，会返回 available=false（对应上游 code 1301008）。',
      inputSchema: {
        item_id: z.string().min(1).describe('章节 item_id'),
        tone_id: z.string().optional().default('1').describe('音色 id，必须显式传有效值（来自 get_book_tones）'),
        genre: z.number().int().min(0).optional().default(1).describe('书籍 genre，默认 1（通常小说=1）'),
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
          cues: cues.slice(0, 500),
          cues_truncated: cues.length > 500 ? true : undefined,
        };
      }),
  );

  // -------------------------------------------------------------------------
  // Series (short drama / manju) & manga
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_series_detail',
    {
      title: '短剧 / 漫剧系列详情',
      description:
        '获取短剧或漫剧系列的详情：标题、简介、封面、集数、播放量、演员表 cast、分类、原著书卡 original_book，以及全部剧集 episodes（vid/index/title/duration）。' +
        'series_id 来自 search_works(tab_type=11) 或 get_homepage 条目的 id。',
      inputSchema: {
        series_id: z.string().min(1).describe('系列 ID（series_id）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/series/${encodeURIComponent(args.series_id)}`);
        return N.normalizeSeriesDetail(payload, args.series_id);
      }),
  );

  server.registerTool(
    'get_manga_images',
    {
      title: '漫画章节图片',
      description:
        '获取漫画某一话的图片 URL 列表（图片是公开 CDN 地址）。item_id 是漫画章节目录里的 item_id（用 get_book_directory 取，传入漫画的 book_id）。' +
        'book_id 必填：本机实测不传时上游会 500 解析失败。',
      inputSchema: {
        item_id: z.string().min(1).describe('漫画章节 item_id（来自 get_book_directory）'),
        book_id: z.string().min(1).describe('漫画作品 ID（book_id，必填）'),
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
        return { item_id: args.item_id, book_id: args.book_id, count: images.length, images };
      }),
  );

  // -------------------------------------------------------------------------
  // Comments / reviews / related / authors
  // -------------------------------------------------------------------------

  server.registerTool(
    'get_book_comments',
    {
      title: '书评列表（作品评论）',
      description:
        '获取一本书的书评列表与统计：total_count（评论数）、score_count（打分人数）、score_context（如“982人点评”）、comments（id/text/score/点赞/回复数/作者名/时间）。' +
        '用 count/offset 分页（next_offset 取自响应）。',
      inputSchema: {
        book_id: z.string().min(1).describe('作品 ID（book_id）'),
        count: z.number().int().min(1).max(50).optional().default(10).describe('每页条数，1–50，默认 10'),
        offset: z.number().int().min(0).optional().default(0).describe('偏移量，取自上一页 next_offset 或 0'),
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
      }),
  );

  server.registerTool(
    'get_chapter_reviews',
    {
      title: '章评 / 段评（按段落汇总）',
      description:
        '获取某章的章评/段评汇总（按段落 index 的评论数量与 comment_ids）。默认 comment_source=3 取段评；' +
        'item_version 可从 get_book_directory 的章节 version 拿到（可选）。返回只看有评论的段落（最多 120 条）。' +
        '评论正文不在这个接口里；本服务也可用 call_read_api 调 /api/v1/books/{book_id}/reviews 回填。',
      inputSchema: {
        item_id: z.string().min(1).describe('章节 item_id'),
        comment_source: z.number().int().optional().default(3).describe('评论来源，默认 3（段评）'),
        item_version: z.string().optional().describe('章节 version（来自 get_book_directory，可选）'),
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
      description: '获取与作品关联的其它作品：原著小说（kind=book）或改编短剧（kind=video）。可能为空。',
      inputSchema: {
        book_id: z.string().min(1).describe('作品 ID（book_id）'),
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
      description: '按作者 user_id 获取作者资料（昵称、头像、简介、粉丝数、作品数、等级）及其作品列表。',
      inputSchema: {
        author_id: z.string().min(1).describe('作者 user_id（如 book detail 的 author.id / author_id）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = await client.getObject(`/api/v1/authors/${encodeURIComponent(args.author_id)}`);
        return N.normalizeAuthor(payload);
      }),
  );

  // -------------------------------------------------------------------------
  // Shuqi source
  // -------------------------------------------------------------------------

  if (options.shuqi !== false) {

  server.registerTool(
    'shuqi_search',
    {
      title: '书旗书源：搜索',
      description: '使用 novel-sound 内置的“书旗”书源搜索作品（单次返回，不支持分页）。返回 bookId、书名、作者、简介等，可用于 shuqi_book/shuqi_toc/shuqi_chapter。',
      inputSchema: {
        key: z.string().min(1).describe('搜索关键词'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = (await client.getObject('/api/v1/shuqi/search', { key: args.key })) as N.JsonObject;
        const data = N.asArray(payload.data).map((entry) => {
          const b = N.asObject(entry) ?? {};
          return {
            book_id: N.text(b.bookId),
            name: N.text(b.name),
            author: N.text(b.author),
            kind: N.text(b.kind),
            status: N.text(b.status),
            word_count: N.text(b.wordCount),
            last_chapter: N.text(b.lastChapter),
            cover: N.text(b.coverUrl),
            intro: N.truncate(N.text(b.intro), 300),
          };
        });
        return { source: N.text(payload.source) || 'shuqi', count: data.length, items: data };
      }),
  );

  server.registerTool(
    'shuqi_book',
    {
      title: '书旗书源：书籍详情',
      description: '获取书旗书源的书籍详情（书名、作者、简介、总章数、状态、字数等）。',
      inputSchema: {
        book_id: z.string().min(1).describe('书旗 bookId（来自 shuqi_search）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = (await client.getObject('/api/v1/shuqi/book', { book_id: args.book_id })) as N.JsonObject;
        const b = N.asObject(payload.data) ?? {};
        return {
          book_id: N.text(b.bookId),
          name: N.text(b.name),
          author: N.text(b.author),
          kind: N.text(b.kind),
          status: N.text(b.status),
          word_count: N.text(b.wordCount),
          chapter_count: N.int(b.chapterTotalNum) ?? undefined,
          last_chapter: N.text(b.lastChapter),
          cover: N.text(b.coverUrl),
          intro: N.text(b.intro),
        };
      }),
  );

  server.registerTool(
    'shuqi_toc',
    {
      title: '书旗书源：目录',
      description: '获取书旗书源的章节目录（chapterId、标题、是否 VIP）。目录可能上千章，用 offset/limit 分页。',
      inputSchema: {
        book_id: z.string().min(1).describe('书旗 bookId'),
        offset: z.number().int().min(0).optional().default(0).describe('偏移量，默认 0'),
        limit: z.number().int().min(1).max(500).optional().default(200).describe('最多返回多少章，默认 200'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = (await client.getObject('/api/v1/shuqi/toc', { book_id: args.book_id })) as N.JsonObject;
        const data = N.asObject(payload.data) ?? {};
        const all = N.asArray(data.chapters);
        const start = Math.min(args.offset, all.length);
        const end = Math.min(all.length, start + args.limit);
        const chapters = all.slice(start, end).map((entry) => {
          const c = N.asObject(entry) ?? {};
          return {
            chapter_id: N.text(c.chapterId),
            title: N.text(c.title),
            is_vip: c.isVip === true,
            is_pay: c.isPay === true,
          };
        });
        return {
          book_id: args.book_id,
          path: N.text(data.path),
          total: N.int(data.total) ?? all.length,
          offset: start,
          returned: chapters.length,
          has_more: end < all.length,
          chapters,
        };
      }),
  );

  server.registerTool(
    'shuqi_chapter',
    {
      title: '书旗书源：章节正文',
      description: '读取书旗书源的一章正文（纯文本）。book_id 与 chapter_id 来自 shuqi_search / shuqi_toc。',
      inputSchema: {
        book_id: z.string().min(1).describe('书旗 bookId'),
        chapter_id: z.string().min(1).describe('书旗 chapterId（来自 shuqi_toc）'),
        max_chars: z.number().int().min(500).max(50000).optional().default(20000).describe('最大返回字符数，默认 20000'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const payload = (await client.getObject('/api/v1/shuqi/chapter', {
          book_id: args.book_id,
          chapter_id: args.chapter_id,
        })) as N.JsonObject;
        const data = N.asObject(payload.data) ?? {};
        const content = N.text(data.content);
        return {
          book_id: N.text(data.bookId) || args.book_id,
          chapter_id: N.text(data.chapterId) || args.chapter_id,
          path: N.text(data.path),
          total_chars: content.length,
          truncated: content.length > args.max_chars,
          content: content.length > args.max_chars ? content.slice(0, args.max_chars) : content,
        };
      }),
  );

  }

  // -------------------------------------------------------------------------
  // Escape hatch
  // -------------------------------------------------------------------------

  server.registerTool(
    'call_read_api',
    {
      title: '通用只读 API 调用（/api/v1/*）',
      description:
        '调用 novel-sound 适配器的任意只读 GET 接口，仅允许 /api/v1/ 开头的路径。用于上面未单独封装的路由，' +
        '例如 /api/v1/books/{id}/reviews（书评/段评正文）、/api/v1/series/batch、/api/v1/recommend/channels、/api/v1/series/{id}/related、/api/v1/videos/{vid}/danmaku 等。' +
        'path 自己做 URL encode；query 为键值对象。返回原始 JSON（过长会截断）。',
      inputSchema: {
        path: z.string().min(1).describe('以 /api/v1/ 开头的只读路径，例如 /api/v1/books/123/reviews'),
        query: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe('查询参数对象，例如 {"count": 10, "offset": 0}'),
        allow_codes: z.array(z.number().int()).optional().describe('视为成功的业务 code（可选，例如 [1301008]）'),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      run(async () => {
        const path = args.path.trim();
        if (!/^\/api\/v1\/[A-Za-z0-9_\-/.]+$/.test(path) || path.includes('..') || path.includes('//')) {
          throw new Error('只允许 /api/v1/ 开头、由字母数字和 - _ . / 组成的只读路径（不允许 .. 或 //）。');
        }
        const payload = await client.get(path, args.query, { allowCodes: args.allow_codes });
        return payload;
      }),
  );

  return server;
}
