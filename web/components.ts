import { catalog } from "../catalog/index.ts";
import type { ServiceSlug } from "../shared/services";
export const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
import type { Entry } from "../catalog/index.ts";
import { I } from "./shell.ts";

const cards: Record<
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
    description: "从榜单找书，按章节阅读正文和书评。",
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
export const title = (e: Entry) => escape(cards[e.slug].title ?? e.name);
export const descriptions = entries.map((e) => cards[e.slug].description);
export const posters = entries.map(({ slug }) => {
  const { order: id, height } = cards[slug];
  return { id, height, file: "files/" + id + ".svg" };
});
export const displayFont = "files/bricolage-grotesque-latin-wght-normal.woff2";
export const staticAssets = [
  displayFont,
  "files/ibm-plex-mono-latin-400-normal.woff2",
  "cat.svg",
  "garden.svg",
  "ink.png",
  ...posters.map((p) => p.file),
];
export const close = `<button class="icon close" type="button" aria-label="关闭">${I("x")}</button>`;
export function address(value: string) {
  return `<div class="addr"><code>${escape(value)}</code><button class="icon copy" aria-label="复制">${I("copy")}</button></div>`;
}
export const search = (hint: string) =>
  `<search class="search">${I("search")}<input type="search" aria-label="${hint}" placeholder="${hint}" aria-keyshortcuts="/"><button class="clear-search icon" type="button" aria-label="清空搜索" hidden>${I("x", 16)}</button></search>`;
export function parameters(schema: any, prefix = ""): string {
  const rows = Object.entries<any>(schema.properties ?? {}).map(([key, p]) => {
    const info = [
      p.description,
      p.enum?.join(" / "),
      p.default !== undefined ? "默认 " + JSON.stringify(p.default) : "",
      p.minimum !== undefined && p.minimum !== Number.MIN_SAFE_INTEGER
        ? "最小 " + p.minimum
        : "",
      p.maximum !== undefined && p.maximum !== Number.MAX_SAFE_INTEGER
        ? "最大 " + p.maximum
        : "",
      p.maxLength ? "最长 " + p.maxLength + " 字" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    function types(v: any): string[] {
      return v.anyOf ? v.anyOf.flatMap(types) : [v.type ?? "见定义"];
    }
    const type = [...new Set(types(p))].join(" / ");
    return `<tr><th scope="row"><code>${escape(prefix + key)}</code></th><td><span class="type">${escape(type)}</span> ${schema.required?.includes(key) ? '<span class="required">必填</span>' : ""}</td><td>${escape(info || "—")}</td></tr>${p.properties ? parameters(p, prefix + key + ".") : ""}`;
  });
  if (prefix) return rows.join("");
  return rows.length
    ? `<table><thead><tr><th>参数</th><th>类型</th><th>说明</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : "无需参数";
}
export const metrics: Record<ServiceSlug, string[]> = {
  files: ["单文件 ≤ 100 MiB", "容量 10 GiB", "最多 2000 个"],
  ai: ["图片 ≤ 4 MiB", "转写 ≤ 60s", "转写并发 1"],
  bilibili: ["媒体 100 GiB/日", "转写并发 1", "香港出口 100 次/分 · 并发 3"],
  "tomato-novel": ["排队 ≤ 8", "超时 27s", "正文请求串行"],
  "netease-music": ["封面可保存", "上游 ≤ 6s", "输出 ≤ 48 KiB"],
};
export function setup(slug = "hub") {
  return `<section class="connect" data-slug="${slug}"><div class="row spread"><small>Streamable HTTP</small></div><div class="addr address"><code></code></div><div class="clients"></div><div class="command"><div><code></code></div></div><a href="/account">首次注册请到我的空间开启 10 分钟配对窗口 ↗</a></section>`;
}
