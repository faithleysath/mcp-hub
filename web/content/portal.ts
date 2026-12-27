import { catalog, type Entry } from "../../catalog";
import type { ServiceSlug } from "../../shared/services";
export type AssetUrl = (path: string) => `/${string}`;
export type ParameterSchema = {
  properties?: Record<string, ParameterSchema>;
  required?: string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  anyOf?: ParameterSchema[];
  type?: string;
};
export type Tool = {
  id: string;
  service: string;
  name: string;
  title: string;
  description?: string;
  inputSchema: ParameterSchema;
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
    description: "读图、转写、生成摘要，提取视频画面。",
  },
  bilibili: {
    order: 0,
    height: 350,
    description: "搜视频、读弹幕，按时间截帧或转写语音。",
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
    description: "从一首歌找到相似曲目、歌词和热门评论。",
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
  ai: ["图片 ≤ 4 MiB", "转写 ≤ 60s", "转写并发 1"],
  bilibili: ["媒体 100 GiB/日", "转写并发 1", "香港出口 100 次/分 · 并发 3"],
  "tomato-novel": ["17 个读写分离工具", "双车道串行", "整书慢速归档"],
  "netease-music": ["封面可保存", "上游 ≤ 6s", "输出 ≤ 48 KiB"],
};
