import { catalog, type Entry } from "../../catalog";
import type { ServiceSlug } from "../../shared/services";
export type AssetUrl = (path: string) => `/${string}`;
export type Tool = {
  id: string;
  service: string;
  name: string;
  title: string;
  description: string;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  inputSchema: object;
  outputSchema: object;
};
const echoMetrics = () => ["仅供测试", "原样回显", "不访问外部服务"];
export const cards: Record<
  ServiceSlug,
  {
    order: number;
    description?: string;
    metrics: (entry: Entry) => string[];
    title?: string;
    height: number;
  }
> = {
  files: {
    metrics: () => ["单文件 ≤ 100 MiB", "容量 10 GiB", "最多 2000 个"],
    order: 3,
    height: 252,
    description: "暂存文件、预览内容，随时撤销下载短链。",
  },
  ai: {
    order: 4,
    height: 275,
    metrics: echoMetrics,
  },
  bilibili: {
    order: 0,
    height: 350,
    metrics: echoMetrics,
  },
  "tomato-novel": {
    metrics: (entry) => [
      entry.tools.length + " 个读写分离工具",
      "双车道串行",
      "整书慢速归档",
    ],
    order: 1,
    height: 225,
    title: "番茄小说",
    description: "搜书找榜、读正文管书架，建本地永久书库。",
  },
  "netease-music": {
    order: 2,
    height: 262,
    metrics: (entry) => [
      entry.tools.length + " 个音乐工具",
      "扫码连接",
      "曲目可撤回",
    ],
  },
};
export const entries = catalog.toSorted(
  (a, b) => cards[a.slug].order - cards[b.slug].order,
);
export const hubEntry = {
  slug: "hub",
  name: "MCP Hub 聚合入口",
  tags: ["/mcp", "Code Mode"],
  summary: "接入一次，跨服务查找和调用工具。",
  account: undefined,
} as const;
export type PortalEntry = Entry | typeof hubEntry;
export const title = (e: PortalEntry) =>
  e.slug === "hub" ? e.name : (cards[e.slug].title ?? e.name);
export const posterFile = (slug: ServiceSlug) =>
  "files/" + cards[slug].order + ".svg";
export const displayFont = "files/bricolage-grotesque-latin-wght-normal.woff2";
export const covers = ["notebook", "lens", "tasks", "design", "plug"];
export const staticAssets = [
  ...covers.map((k) => "files/" + k + ".svg"),
  displayFont,
  "files/ibm-plex-mono-latin-400-normal.woff2",
  "cat.svg",
  "garden.svg",
  "ink.png",
  ...entries.map((e) => posterFile(e.slug)),
];
