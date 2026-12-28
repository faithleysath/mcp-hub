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
export const cards: Record<
  ServiceSlug,
  { order: number; description: string; title?: string; height: number }
> = {
  files: {
    order: 3,
    height: 252,
    description: "暂存文件、预览内容，随时撤销下载短链。",
  },
  ai: {
    order: 4,
    height: 275,
    description: "占位服务，目前仅提供 echo 连通性测试。",
  },
  bilibili: {
    order: 0,
    height: 350,
    description: "占位服务，目前仅提供 echo 连通性测试。",
  },
  "tomato-novel": {
    order: 1,
    height: 225,
    title: "番茄小说",
    description: "搜书找榜、读正文管书架，建本地永久书库。",
  },
  "netease-music": {
    order: 2,
    height: 262,
    description: "占位服务，目前仅提供 echo 连通性测试。",
  },
};
export const entries = catalog.toSorted(
  (a, b) => cards[a.slug].order - cards[b.slug].order,
);
export const title = (e: Entry) => cards[e.slug].title ?? e.name;
export const posterFile = (slug: ServiceSlug) =>
  "files/" + cards[slug].order + ".svg";
export const displayFont = "files/bricolage-grotesque-latin-wght-normal.woff2";
export const staticAssets = [
  displayFont,
  "files/ibm-plex-mono-latin-400-normal.woff2",
  "cat.svg",
  "garden.svg",
  "ink.png",
  ...entries.map((e) => posterFile(e.slug)),
];
export const metrics: Record<ServiceSlug, string[]> = {
  files: ["单文件 ≤ 100 MiB", "容量 10 GiB", "最多 2000 个"],
  ai: ["仅供测试", "原样回显", "不访问外部服务"],
  bilibili: ["仅供测试", "原样回显", "不访问外部服务"],
  "tomato-novel": ["17 个读写分离工具", "双车道串行", "整书慢速归档"],
  "netease-music": ["仅供测试", "原样回显", "不访问外部服务"],
};
