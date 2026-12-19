export type Entry = {
  slug: string;
  name: string;
  summary: string;
  tags: string[];
  tools: { name: string; title: string }[];
  tier: "global";
} & (
  | { kind: "service"; binding: "TOMATO_NOVEL"; service: string }
  | { kind: "inline"; handle: (r: Request) => Promise<Response> }
);
export const catalog: Entry[] = [
  {
    slug: "tomato-novel",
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
      { name: "get_paragraph_reviews", title: "段评正文" },
      { name: "get_category_results", title: "分类选书与筛选" },
      { name: "call_read_api", title: "通用只读 API 调用（/api/v1/*）" },
    ],
    tier: "global",
    kind: "service",
    binding: "TOMATO_NOVEL",
    service: "tomato-novel-mcp",
  },
];
export const endpoint = (entry: Entry) =>
  "https://mcp.isok.dev/mcp/" + entry.slug;
export const tiers = { global: { minute: 600, burst: 120 } };
