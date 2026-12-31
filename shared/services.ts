type Registration = {
  slug: string;
  fileIO?: true;
  account?: { appName: string };
  icon: string;
  name: string;
  summary: string;
  tags: readonly string[];
} & (
  | { kind: "service"; binding: string; service: string }
  | { kind: "remote"; origin: string }
  | { kind: "inline" }
);
export const services = [
  {
    slug: "tomato-novel",
    account: { appName: "番茄小说" },
    icon: "🍅",
    name: "番茄阅读",
    summary: "搜书找榜、追更读正文、管理书架进度与本地永久书库。",
    tags: ["小说", "书架", "永久书库"],
    kind: "inline",
  },
  {
    slug: "bilibili",
    icon: "📺",
    name: "哔哩哔哩",
    kind: "inline",
    summary: "占位服务，目前仅提供 echo 连通性测试。",
    tags: ["占位", "连通性测试"],
  },
  {
    slug: "netease-music",
    fileIO: true,
    icon: "🎵",
    name: "网易云音乐",
    account: { appName: "网易云音乐" },
    summary:
      "听歌识曲、搜歌查歌词，管理歌单和收藏，单挂附带文件工具，可换封面、头像和上传云盘。",
    tags: ["音乐", "歌单", "听歌记录"],
    kind: "inline",
  },
  {
    slug: "files",
    icon: "📦",
    name: "临时储物柜",
    summary: "暂存文件，按需分享可撤销的下载短链。",
    tags: ["文件", "短链", "上传"],
    kind: "inline",
  },
  {
    slug: "ai",
    icon: "🐈",
    name: "模型与算法",
    summary: "占位服务，目前仅提供 echo 连通性测试。",
    tags: ["占位", "连通性测试"],
    kind: "inline",
  },
] as const satisfies readonly Registration[];
if (services.some(({ slug }: Registration) => slug === "oauth"))
  throw Error("Reserved MCP service: oauth");
export type ServiceSlug = (typeof services)[number]["slug"];
export type AccountSlug = Extract<
  (typeof services)[number],
  { account: unknown }
>["slug"];
export type Service = Registration & { slug: ServiceSlug };
export const endpoint = (entry: Service) =>
  "https://mcp.isok.dev/mcp/" + entry.slug;
