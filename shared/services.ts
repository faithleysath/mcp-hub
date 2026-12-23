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
    summary:
      "从热门榜单到章节正文，让 AI 帮你找书、读故事，探索漫画和有声世界。",
    tags: ["小说", "漫画", "听书", "短剧"],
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
] as const satisfies readonly Registration[];
if (services.some(({ slug }: Registration) => slug === "oauth"))
  throw Error("Reserved MCP service: oauth");
export type ServiceSlug = (typeof services)[number]["slug"];
export type Service = Registration & { slug: ServiceSlug };
export const endpoint = (entry: Service) =>
  "https://mcp.isok.dev/mcp/" + entry.slug;
