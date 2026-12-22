import type { ServiceSlug } from "../shared/services";
import { catalog } from "../catalog/index.ts";
export const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
import type { Entry } from "../catalog/index.ts";
import { I } from "./shell.ts";
import { feedbackTool } from "../shared/tools.ts";
import { media, digestLimits } from "../shared/policy.ts";
const cards: Record<
  ServiceSlug,
  { order: number; description: string; title?: string; poster?: number }
> = {
  bilibili: {
    order: 0,
    poster: 0,
    description: "搜视频、读弹幕，按时间截帧或转写语音。",
  },
  "tomato-novel": {
    order: 1,
    poster: 1,
    title: "番茄小说",
    description: "找书、读章节，探索漫画和有声书。",
  },
  "netease-music": {
    order: 2,
    poster: 2,
    description: "从一首歌找到相似曲目、歌词和热门评论。",
  },
};
export const entries = catalog.toSorted(
  (a, b) => cards[a.slug].order - cards[b.slug].order,
);
export const title = (e: Entry) => escape(cards[e.slug].title ?? e.name);
export const descriptions = entries.map((e) => cards[e.slug].description);
export const posters = entries.map((e) => cards[e.slug].poster ?? 0);
export const close = `<button class="icon close" type="button" aria-label="关闭">${I("x")}</button>`;
export function address(value: string) {
  return `<div class="addr"><code>${escape(value)}</code><button class="icon copy" aria-label="复制">${I("copy")}</button></div>`;
}
export const search = (hint: string) =>
  `<div class="search">${I("search")}<input type="search" aria-label="${hint}" placeholder="${hint}" aria-keyshortcuts="/"><button class="clear-search icon" type="button" aria-label="清空搜索" hidden>${I("x", 16)}</button></div>`;
export function mailbox(e: Entry) {
  return `<dialog id="feedback" aria-label="反馈给维护者"><div class="row spread"><h2>反馈给维护者</h2>${close}</div><small id="quota"></small>
<form><p>提交后可能公开到 GitHub。请勿填写隐私、凭据或链接。</p>
<input type="hidden" name="service" value="${e.slug}">
<fieldset><legend>类型</legend>${["故障报告", "功能建议", "使用咨询"].map((label, i) => '<label><input type="radio" name="kind" value="' + ["bug", "feature", "question"][i] + '" ' + (!i ? "checked" : "") + "><span>" + label + "</span></label>").join("")}</fieldset>
<label class="wide">一句话概括<input type="text" name="summary" autofocus required maxlength="80" placeholder="在哪里遇到了什么问题？"></label>
<label class="wide"><span id="counter">0 / 600</span>详细说明 · 与概括合计 12–600 字<textarea rows="4" name="detail" required maxlength="600" placeholder="可以写下工具名、复现步骤、错误码与预期结果"></textarea></label>

<div id="challenge"></div><button class="primary" type="submit" disabled>提交公开反馈 ↗</button>
<output aria-live="polite"></output><a href="https://github.com/faithleysath/mcp-hub/issues/new">手动提交 GitHub Issue ↗</a></form><details><summary>直连工具 · submit_feedback</summary>${parameters(feedbackTool.inputSchema)}</details></dialog>`;
}
export function parameters(schema: any) {
  const rows = Object.entries<any>(schema.properties ?? {}).map(([key, p]) => {
    const info = [
      p.description,
      p.enum?.join(" / "),
      p.default !== undefined ? "默认 " + JSON.stringify(p.default) : "",
      p.minimum !== undefined ? "最小 " + p.minimum : "",
      p.maximum !== undefined ? "最大 " + p.maximum : "",
      p.maxLength ? "最长 " + p.maxLength + " 字" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    function types(v: any): string[] {
      return v.anyOf ? v.anyOf.flatMap(types) : [v.type ?? "见定义"];
    }
    const type = [...new Set(types(p))].join(" / ");
    return `<tr><th scope="row"><code>${escape(key)}</code></th><td><span class="type">${escape(type)}</span> ${schema.required?.includes(key) ? '<span class="required">必填</span>' : "<span>可选</span>"}</td><td>${escape(info || "—")}</td></tr>`;
  });
  return rows.length
    ? `<table><thead><tr><th>参数</th><th>类型</th><th>说明</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : "无需参数";
}
export const metrics: Record<ServiceSlug, string[]> = {
  bilibili: [
    "并发 3",
    "缓存 30–60s",
    "香港 2 GiB/日",
    "转写 " + media.asr.total + " 分钟/日",
  ],
  "tomato-novel": [
    "串行回源",
    "排队 ≤ 8",
    "超时 27s",
    "梗概 " + digestLimits.neurons + " Neurons/日",
  ],
  "netease-music": ["只读", "上游 ≤ 6s", "输出 ≤ 32 KiB"],
};
export function picker() {
  return (
    '<div class="picker">' +
    catalog
      .map(
        (e) =>
          `<section data-service="${e.slug}"><div class="row"><button role="switch" aria-checked="true">${title(e)}</button><small></small></div><div class="row chips">${e.tools.map((t) => `<button data-id="${e.slug}.${escape(t.name)}" title="${escape(t.name)}" aria-pressed="true">${escape(t.title.split(/[（，、/]/)[0].trim())}</button>`).join("")}</div></section>`,
      )
      .join("") +
    "</div>"
  );
}
export function setup(slug = "hub") {
  return `<section class="connect" data-slug="${slug}"><div class="row spread"><strong>接入地址</strong><div class="segments auth"></div></div><div class="addr address"><code>https://mcp.isok.dev/mcp${slug === "hub" ? "" : "/" + slug}</code></div><div class="segments clients"></div><div class="addr command"><code></code></div></section>`;
}
