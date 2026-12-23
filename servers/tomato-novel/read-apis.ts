import { z } from 'zod';

const categories = ['search', 'recommend', 'book', 'chapter', 'audio', 'series', 'comment'] as const;
export const listInput = {
  category: z.enum(categories).optional(),
  keyword: z.string().trim().min(1).max(100).optional().describe('匹配路径、简介或参数名'),
  path: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe('完整模板优先，否则按前缀'),
  include_aliases: z.boolean().default(false).describe('含纯别名与已转正路由'),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(50).default(20),
};

function param(
  name: string,
  type: 'string' | 'integer' | 'boolean',
  description: string,
  fallback: string | number | boolean | null = null,
  required = false,
) {
  return { name, type, description, required, default: fallback };
}
const pathId = (label: string, name = 'id') => ({ name, type: 'string', description: label + '，1–20 位数字' });
const book = pathId('作品 ID');
const chapter = pathId('章节 item_id');
const series = pathId('系列 ID');
const video = { name: 'vid', type: 'string', description: '单集 vid，1–128 位字母、数字、_ 或 -' };
const cursor = param('cursor', 'string', '上页游标，原样回传');
const offset = param('offset', 'integer', '非负分页偏移', 0);
const session = param('session_id', 'string', '续页时回传会话 ID');
const keywords = [
  param('query', 'string', '关键词，与 q 至少填一个；优先读取 query'),
  param('q', 'string', 'query 为空时使用的关键词'),
  offset,
];
const tone = param('tone_id', 'string', '音色 ID', '0');
const bookId = param('book_id', 'string', '所属作品 ID', null, true);
const inserts = param('insert_comment_ids', 'string', '插入的评论 ID，逗号分隔');
const large = '可能返回完整大目录，超过体积上限时请求失败或仅返回预览。';

type Api = {
  path: string;
  category: (typeof categories)[number];
  summary: string;
  path_params: (typeof book)[];
  query_params: ReturnType<typeof param>[];
  alias_of?: string;
  promoted?: boolean;
  preferred_tool?: string;
  caution?: string;
};

// PR #648 (7731950e): novel_profile.rs gates paths/methods; router.rs and
// endpoints/*.rs consume the raw query forwarded by this build.
const routes: Api[] = [
  {
    path: '/api/v1/search/catalog',
    category: 'search',
    summary: '网页目录搜索',
    path_params: [],
    query_params: keywords,
    preferred_tool: 'search_works',
  },
  {
    path: '/api/v1/search/cue',
    category: 'search',
    summary: '书城搜索框轮播提示词',
    promoted: true,
    preferred_tool: 'get_hot_search',
    path_params: [],
    query_params: [
      param('cue_type', 'integer', '提示词类型', 0),
      param('tab_type', 'integer', '书城频道', 2),
      param('tab_name', 'string', '频道名称'),
    ],
  },
  {
    path: '/api/v1/recommend/channels',
    category: 'recommend',
    summary: '查询书城频道表',
    path_params: [],
    query_params: [param('tab_type', 'integer', '当前频道', 16), param('last_tab_type', 'integer', '上次频道', -1)],
  },
  {
    path: '/api/v1/recommend/ugc-stories',
    category: 'recommend',
    summary: '用户投稿故事推荐流',
    path_params: [],
    query_params: [offset, session],
  },
  {
    path: '/api/v1/books/{id}/video-match',
    category: 'book',
    summary: '小说与改编剧的原始章节映射',
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_adaptation',
    caution: '映射可能很大，优先使用具名工具分页。',
  },
  {
    path: '/api/v1/books/{id}/share',
    category: 'book',
    summary: '作品分享信息或摘录',
    path_params: [book],
    query_params: [param('mode', 'string', 'share 或 both 均只查分享信息；excerpt 查摘录', 'both')],
  },
  {
    path: '/api/v1/books/{id}/directory/novel',
    category: 'book',
    summary: '小说目录（新闻客户端来源）',
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_directory',
    caution: large,
  },
  {
    path: '/api/v1/books/{id}/directory/catalog',
    category: 'book',
    summary: '作品目录（网页来源）',
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_directory',
    caution: large,
  },
  {
    path: '/api/v1/novels/{id}',
    category: 'book',
    summary: '用户投稿详情',
    path_params: [pathId('帖子 post_id，非书籍 ID')],
    query_params: [],
  },
  {
    path: '/api/v1/chapters/{id}/timepoints',
    category: 'chapter',
    summary: '音频毫秒与正文段落字符位置的映射',
    promoted: true,
    preferred_tool: 'get_chapter_timeline',
    path_params: [chapter],
    query_params: [
      bookId,
      tone,
      param('req_type', 'integer', '1 智能朗读，2 真人，3 段落匹配音频，4 段落匹配文字，5 本地朗读', 3),
    ],
  },
  {
    path: '/api/v1/audio/books/{id}',
    category: 'audio',
    summary: '有声书详情',
    promoted: true,
    preferred_tool: 'get_book_tones',
    path_params: [book],
    query_params: [],
  },
  {
    path: '/api/v1/audio/play',
    category: 'audio',
    summary: '查询音频播放信息',
    path_params: [],
    query_params: [
      bookId,
      param('item_ids', 'string', '章节 ID，多个用逗号分隔', null, true),
      param('tone_id', 'integer', '音色编号', 0),
    ],
    preferred_tool: 'get_audio_source',
    caution: '外层 code=0 不保证可播放；检查 video_info，可能被上游拒绝（401/403/429）。',
  },
  {
    path: '/api/v1/audio/wkcontent/{id}',
    category: 'audio',
    summary: '查询听书语音文本',
    path_params: [chapter],
    query_params: [param('genre', 'integer', '作品类型', 4), param('tone_id', 'string', '音色 ID', '99')],
    preferred_tool: 'get_chapter_timeline',
  },
  {
    path: '/api/v1/series/{id}/related',
    category: 'series',
    summary: '查询相关短剧',
    promoted: true,
    preferred_tool: 'get_series_detail',
    path_params: [series],
    query_params: [],
  },
  {
    path: '/api/v1/series/{id}/share',
    category: 'series',
    summary: '短剧分享信息',
    path_params: [series],
    query_params: [
      param('album_id', 'string', '专辑 ID', '路径 id'),
      param('current_chapter_id', 'string', '当前集 ID'),
      param('first_chapter_id', 'string', '首集 ID'),
      param('share_timestamp', 'string', '分享时间戳'),
      param('entrance', 'string', '分享入口'),
      param('video_type', 'string', '视频类型'),
    ],
  },
  {
    path: '/api/v1/videos/{vid}',
    category: 'series',
    summary: '查询单集视频播放信息',
    path_params: [video],
    query_params: [
      param('mode', 'string', 'WASM 固定使用 stream，传其他值无效', 'stream'),
      param('transcode', 'string', '仅支持自行转码 bytevc2 时传 1'),
      param('_playback_purpose', 'string', '播放用途标记：foreground 或 prefetch，其他归为 other', 'other'),
    ],
    caution: '可能触发多次上游请求，部分视频无可播放资源或超时。',
  },
  {
    path: '/api/v1/videos/{vid}/danmaku',
    category: 'comment',
    summary: '读取单集弹幕',
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [video],
    query_params: [
      param('series_id', 'string', '所属系列 ID', null, true),
      param('start_offset_time', 'integer', '起始位置（毫秒）', 0),
      param('playlet_item_duration', 'integer', '单集时长（秒，处理器乘 1000）', 0),
      cursor,
    ],
  },
  {
    path: '/api/v1/series/{id}/comments',
    category: 'comment',
    summary: '短剧剧评列表',
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series],
    query_params: [
      cursor,
      param('count', 'integer', '每页条数', 10),
      param('sort', 'integer', '1 智能热度，3 最新', 1),
      param('need_count', 'boolean', '是否请求总数', '无 cursor 时 true，否则 false'),
      param('tag', 'string', '评论标签'),
      inserts,
    ],
  },
  {
    path: '/api/v1/series/{id}/comments/{comment_id}/replies',
    category: 'comment',
    summary: '短剧剧评的回复列表',
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series, pathId('评论 ID', 'comment_id')],
    query_params: [
      cursor,
      param('count', 'integer', '每页条数，限制在 1–50', 5),
      param('ref_reply_id', 'string', '定位目标回复 ID'),
      param('insert_reply_ids', 'string', '回复 ID，逗号分隔；仅定位时生效', '定位时默认 ref_reply_id'),
    ],
  },
  {
    path: '/api/v1/series/{id}/hot-comments',
    category: 'comment',
    summary: '短剧热评和评论总数',
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series],
    query_params: [
      param('vid', 'string', '单集 vid，不传则使用系列 ID', '路径 id'),
      param('server_channel', 'integer', '评论频道', 17),
      inserts,
    ],
  },
  {
    path: '/api/v1/comments/short-url',
    category: 'comment',
    summary: '查询分享目标的短链接',
    path_params: [],
    query_params: [param('target', 'string', '目标分享链接', null, true)],
  },
  {
    path: '/api/v1/books/{id}/reviews',
    category: 'comment',
    summary: '作品原始评论列表',
    path_params: [book],
    preferred_tool: 'get_book_comments',
    caution: '实测段评请求返回 Code: 110001；不要依赖此接口读取段评正文。',
    query_params: [
      param('group_id', 'string', '评论容器 ID', '路径 id'),
      param('group_type', 'integer', '容器类型', 1),
      param('comment_source', 'integer', '评论来源', 1),
      param('comment_type', 'integer', '评论类型', 2),
      param('server_channel', 'integer', '评论频道', 7),
      param('para_index', 'integer', '段落编号', 0),
      param('item_version', 'string', '章节版本', ''),
      inserts,
      param('item_count', 'integer', '条目计数', 0),
      param('count', 'integer', '每页条数', 20),
      param('sort', 'integer', '排序方式', 1),
      param('fold_type', 'integer', '折叠类型', 1),
      cursor,
    ],
  },
  {
    path: '/api/v1/search/media',
    category: 'search',
    summary: '媒体搜索',
    alias_of: '/api/v1/search',
    preferred_tool: 'search_works',
    path_params: [],
    query_params: [
      ...keywords,
      param('search_type', 'string', 'catalog 切换到网页目录搜索，否则走普通搜索'),
      param('count', 'integer', '请求条数', 0),
      param('tab_type', 'integer', '搜索分类', 1),
      param('passback', 'string', '翻页回传值', 'offset'),
    ],
  },
  {
    path: '/api/v1/recommend/media-home',
    category: 'recommend',
    summary: '媒体首页推荐',
    alias_of: '/api/v1/recommend/homepage',
    preferred_tool: 'get_homepage',
    path_params: [],
    query_params: [
      param('client_template', 'integer', '客户端模板', 0),
      param('client_req_type', 'integer', '请求类型', 1),
      param('tab_type', 'integer', '频道类型', 2),
      param('tab_index', 'integer', '频道序号', 0),
      param('last_tab_index', 'integer', '上次频道序号', 'tab_index'),
      offset,
      session,
    ],
  },
  {
    path: '/api/v1/books/{id}',
    category: 'book',
    summary: '作品详情',
    alias_of: '/api/v1/books/{id}/detail',
    preferred_tool: 'get_book_detail',
    path_params: [book],
    query_params: [],
  },
  {
    path: '/api/v1/videos/{id}/detail',
    category: 'series',
    summary: '系列视频详情',
    alias_of: '/api/v1/series/{id}',
    preferred_tool: 'get_series_detail',
    path_params: [series],
    query_params: [
      param('video_platform', 'integer', '视频平台'),
      param('video_id_type', 'integer', '视频 ID 类型', 1),
      param('source', 'integer', '来源', 5),
    ],
  },
  {
    path: '/api/v1/manga/videos/{id}',
    category: 'series',
    summary: '剧集条目目录',
    alias_of: '/api/v1/books/{id}/directory',
    preferred_tool: 'get_book_directory',
    path_params: [series],
    query_params: [],
    caution: large,
  },
];

export const promotedReadApiPaths: readonly string[] = routes
  .filter((api) => api.promoted)
  .map((api) => api.path);

export function listReadApis(args: z.infer<z.ZodObject<typeof listInput>>) {
  const keyword = args.keyword?.toLowerCase();
  let matches = routes.filter(
    (api) =>
      (args.include_aliases || (!api.alias_of && !api.promoted)) &&
      (!args.category || args.category === api.category) &&
      (!keyword ||
        [api.path, api.summary, ...api.path_params.map((p) => p.name), ...api.query_params.map((p) => p.name)].some(
          (value) => value.toLowerCase().includes(keyword),
        )),
  );
  const path = args.path;
  if (path) {
    const exact = matches.find((api) => api.path === path);
    matches = exact ? [exact] : matches.filter((api) => api.path.startsWith(path));
  }
  const apis = matches.slice(args.offset, args.offset + args.limit);
  const next = args.offset + apis.length;
  return {
    total: matches.length,
    returned: apis.length,
    next_offset: next < matches.length ? next : null,
    has_more: next < matches.length,
    categories,
    apis,
    usage_tip:
      '优先具名工具。替换路径占位符后用 call_read_api GET；query 仅填需要的参数，default=null 表示无固定默认值。别名需 include_aliases=true；离线可分发不保证上游成功。',
  };
}
