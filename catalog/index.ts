import { handle } from "../servers/netease-music/index.ts";
import { schemas } from "../servers/netease-music/tools.ts";

export type Entry = {
  slug: string;
  icon: string;
  name: string;
  summary: string;
  tags: string[];
  tools: { name: string; title: string }[];
  tier: "global";
} & (
  | { kind: "service"; binding: "TOMATO_NOVEL"; service: string }
  | { kind: "remote"; origin: "BILIBILI" }
  | { kind: "inline"; handle: (r: Request) => Promise<Response> }
);
export const catalog: Entry[] = [
  {
    slug: "tomato-novel",
    icon: "🍅",
    name: "番茄阅读",
    summary:
      "从热门榜单到章节正文，让 AI 帮你找书、读故事，探索漫画和有声世界。",
    tags: ["小说", "漫画", "听书", "短剧"],
    tools: [
      { name: "search_works", title: "搜索作品（小说/短剧/漫剧/漫画/听书）" },
      { name: "get_homepage", title: "首页推荐流 / 频道列表" },
      { name: "get_categories", title: "分类页（频道分类）" },
      { name: "get_hot_search", title: "热搜榜" },
      { name: "get_rank_catalog", title: "排行榜目录（榜单名 / 分类）" },
      { name: "get_rank_board", title: "排行榜榜单内容" },
      { name: "get_book_detail", title: "作品详情（小说/听书/漫画）" },
      { name: "get_book_directory", title: "作品目录（章节列表）" },
      {
        name: "get_chapter_content",
        title: "章节正文（含插图的小说图文正文）",
      },
      { name: "get_chapter_digest", title: "章节梗概" },
      { name: "get_chapter_digests", title: "批量章节梗概" },
      { name: "get_book_tones", title: "听书音色列表" },
      { name: "get_audio_source", title: "听书音频地址（单章）" },
      { name: "get_chapter_timeline", title: "边听边读字幕轨（时间轴）" },
      { name: "get_series_detail", title: "短剧 / 漫剧系列详情" },
      { name: "get_manga_images", title: "漫画章节图片" },
      { name: "get_book_comments", title: "书评列表（作品评论）" },
      { name: "get_chapter_reviews", title: "章评 / 段评（按段落汇总）" },
      { name: "get_related_works", title: "关联作品（原著小说 / 改编短剧）" },
      { name: "get_author_profile", title: "作者主页" },
      { name: "get_chapter_summaries", title: "批量章节预览与摘要" },
      { name: "get_item_info", title: "章节反查所属作品" },
      { name: "get_book_adaptation", title: "小说改编剧与章节映射" },
      { name: "get_category_results", title: "分类选书与筛选" },
      { name: "resolve_link", title: "解析番茄书籍链接" },
      { name: "list_read_apis", title: "查询只读接口目录" },
      { name: "call_read_api", title: "通用只读 API 调用（/api/v1/*）" },
    ],
    tier: "global",
    kind: "service",
    binding: "TOMATO_NOVEL",
    service: "tomato-novel-mcp",
  },
  {
    slug: "bilibili",
    icon: "📺",
    name: "哔哩哔哩",
    kind: "remote",
    origin: "BILIBILI",
    tier: "global",
    summary: "搜视频、看导览、转写语音、定点截帧，也能查弹幕、番剧和直播间。",
    tags: ["视频", "弹幕", "番剧", "直播"],
    tools: [
      { name: "bili_resolve", title: "解析链接与编号" },
      { name: "bili_search", title: "搜索视频、用户和直播" },
      { name: "bili_hot_search", title: "热搜词" },
      { name: "bili_popular", title: "热门视频" },
      { name: "bili_video", title: "视频详情与分 P" },
      { name: "bili_overview", title: "按画面变化生成视频导览与代表帧" },
      { name: "bili_transcript", title: "读取公开字幕或按分钟分块转写语音" },
      { name: "bili_frames", title: "定点截帧，局部解码失败时返回预览图" },
      { name: "bili_related", title: "相关视频" },
      { name: "bili_comments", title: "一级评论" },
      { name: "bili_danmaku", title: "时间段弹幕" },
      { name: "bili_user", title: "用户资料" },
      { name: "bili_season", title: "番剧与剧集" },
      { name: "bili_live_areas", title: "直播分区" },
      { name: "bili_live_room", title: "直播间信息" },
    ],
  },
  {
    slug: "netease-music",
    icon: "🎵",
    name: "网易云音乐",
    summary: "搜歌曲、歌手和歌单，浏览榜单、专辑、歌词与公开评论。",
    tags: ["音乐", "歌单", "歌词", "榜单"],
    tools: schemas.map(({ name, title }) => ({ name, title })),
    tier: "global",
    kind: "inline",
    handle,
  },
];
export const endpoint = (entry: Entry) =>
  "https://mcp.isok.dev/mcp/" + entry.slug;
export { tiers } from "../shared/policies.ts";
