type Registration = {
  slug: string;
  icon: string;
  name: string;
  summary: string;
  tags: readonly string[];
  tier: "global";
} & (
  | { kind: "service"; binding: string; service: string }
  | { kind: "remote"; origin: string }
  | { kind: "inline" }
);
export const services = [
  {
    slug: "tomato-novel",
    icon: "🍅",
    name: "番茄阅读",
    summary: "从热门榜单到章节正文，让 AI 帮你找书、读故事，查看章节提要。",
    tags: ["小说", "书评", "章节提要"],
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
  },
  {
    slug: "netease-music",
    icon: "🎵",
    name: "网易云音乐",
    summary: "搜歌曲、歌手和歌单，浏览榜单、专辑、歌词与公开评论。",
    tags: ["音乐", "歌单", "歌词", "榜单"],
    tier: "global",
    kind: "inline",
  },
  {
    slug: "files",
    icon: "📦",
    name: "临时储物柜",
    summary: "暂存文件，按需分享可撤销的下载短链。",
    tags: ["文件", "短链", "上传"],
    tier: "global",
    kind: "inline",
  },
  {
    slug: "ai",
    icon: "🐈",
    name: "模型与算法",
    summary: "总结文本、理解图片、转写音频、分析视频，还能向量化与重排。",
    tags: ["摘要", "转写", "视觉", "向量"],
    tier: "global",
    kind: "inline",
  },
] as const satisfies readonly Registration[];
if (services.some(({ slug }: Registration) => slug === "oauth"))
  throw Error("Reserved MCP service: oauth");
export type ServiceSlug = (typeof services)[number]["slug"];
export type Service = Registration & { slug: ServiceSlug };
export const endpoint = (entry: Service) =>
  "https://mcp.isok.dev/mcp/" + entry.slug;
