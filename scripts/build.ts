import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { catalog, endpoint } from "../catalog/index.ts";
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
import { toolsFor } from "./tools.ts";
import type { Entry } from "../catalog/index.ts";
import { nav } from "../shared/nav.ts";
import { media, digestLimits } from "../shared/policies.ts";
function mailbox(e?: Entry) {
  return `<details id="feedback" class="paper"><summary>✉ ${e ? escape(e.name) : "全站"}意见箱 <small id="quota"></small></summary>
<form><p>提交后可能公开到 GitHub。请勿填写隐私、凭据或链接。</p>
<label>反馈对象${e ? '<span class="locked">◆ ' + escape(e.name) + '</span><input type="hidden" name="service" value="' + e.slug + '">' : '<select name="service"><option value="portal">门户网站</option>' + catalog.map((s) => '<option value="' + s.slug + '">' + escape(s.name) + "</option>").join("") + "</select>"}</label>
<fieldset><legend>类型</legend>${["故障报告", "功能建议", "使用咨询"].map((label, i) => '<label><input type="radio" name="kind" value="' + ["bug", "feature", "question"][i] + '" ' + (!i ? "checked" : "") + "><span>" + label + "</span></label>").join("")}</fieldset>
<label class="wide">一句话概括<input name="summary" required maxlength="80" placeholder="在哪里遇到了什么问题？"></label>
<label class="wide"><span id="counter">0 / 600</span>详细说明 · 与概括合计 12–600 字<textarea rows="4" name="detail" required maxlength="600" placeholder="可以写下工具名、复现步骤、错误码与预期结果"></textarea></label>

<div id="challenge"></div><button class="copy" type="submit" disabled>提交公开反馈 ↗</button>
<output aria-live="polite"></output><a href="https://github.com/faithleysath/mcp-hub/issues/new">手动提交 GitHub Issue ↗</a></form></details>`;
}
function parameters(schema: any) {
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
const metrics: Record<string, string[]> = {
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
const pills = (items: string[]) =>
  items.map((x) => '<span class="pill">' + escape(x) + "</span>").join("");
function picker() {
  return (
    '<div class="picker">' +
    catalog
      .map(
        (e) =>
          `<section data-service="${e.slug}"><div class="row"><button role="switch" aria-checked="true">${e.icon} ${escape(e.name)}</button><small></small></div><div class="row chips">${e.tools.map((t) => `<button data-id="${e.slug}.${escape(t.name)}" title="${escape(t.name)}" aria-pressed="true">${escape(t.title.split(/[（，、/]/)[0].trim())}</button>`).join("")}</div></section>`,
      )
      .join("") +
    "</div>"
  );
}
function setup(slug = "hub") {
  return `<section class="connect" data-slug="${slug}"><div class="row spread"><strong>接入地址</strong><div class="row auth"></div></div><div class="row address"><code>https://mcp.isok.dev/mcp${slug === "hub" ? "" : "/" + slug}</code></div><div class="row clients"></div><div class="row command"><code></code></div></section>`;
}
export async function pages() {
  const html = (await readFile("src/index.html", "utf8")).replace(
    "<!--nav-->",
    nav,
  );
  const page = (title: string, main: string) =>
    html
      .replace("<title>MCP Hub", () => "<title>" + escape(title) + " · MCP Hub")
      .replace("<main></main>", () => "<main>" + main + "</main>")
      .replace(
        'href="/#feedback"',
        main.includes('id="feedback"')
          ? 'href="#feedback"'
          : 'href="/#feedback"',
      );
  const files: Record<string, string> = {},
    cards: string[] = [];
  for (const e of catalog) {
    const tools = await toolsFor(e);
    cards.push(
      `<article data-slug="${e.slug}" data-tags="${escape(e.tags.join(" "))}"><h2>${e.icon} ${escape(e.name)} <i class="dot"></i></h2><small class="heat">7d · —</small><p>${escape(e.summary.split("。")[0])}。</p><div class="row">${pills(e.tools.slice(0, e.kind === "service" ? 5 : e.kind === "remote" ? 4 : 3).map((t) => t.title.split(/[（，、/]/)[0]))}</div><div class="row actions"><button data-url="${endpoint(e)}">复制地址</button><a href="/servers/${e.slug}">全部 ${tools.length} 工具 →</a></div></article>`,
    );
    const docs = tools
      .map(
        (t) =>
          `<details class="tool" data-tool="${escape(t.name)}"><summary><span>${escape(e.tools.find((x) => x.name === t.name)?.title ?? t.title ?? t.name)}</span><code>${escape(t.name)}</code><span class="heat"></span></summary><p>${escape(t.description ?? "")}</p>${parameters(t.inputSchema)}</details>`,
      )
      .join("");

    files["servers/" + e.slug + ".html"] = page(
      e.name,
      `<a href="/servers">← 服务市场</a><h1>${e.icon} ${escape(e.name)}</h1><p class="warn" hidden></p>${setup(e.slug)}<div class="row">${pills(metrics[e.slug] ?? [])}</div><div class="row spread"><h2>${tools.length} 个工具</h2><input type="search" aria-label="过滤工具" placeholder="🔍 工具名"></div><div class="tools" data-service="${e.slug}">${docs}</div>${mailbox(e)}`,
    );
  }
  files["servers/index.html"] = page(
    "服务市场",
    `<h1>服务市场</h1><div class="row spread"><input type="search" placeholder="🔍 搜索服务" aria-label="即时过滤"><div class="row sort"></div></div><div class="row tags">${["全部", ...new Set(catalog.flatMap((e) => e.tags))].map((t) => "<button>" + escape(t) + "</button>").join("")}</div><div class="cards">${cards.join("")}</div>`,
  );
  files["index.html"] = page(
    "Code Mode",
    `<div class="row spread"><h1>Code Mode</h1><div class="row" id="save"></div></div>${setup()}${picker()}<a href="/servers">浏览服务市场 →</a>${mailbox()}`,
  );
  files["account.html"] = page(
    "账号 / Key",
    `<div id="account">加载中…</div><template>${setup()}${picker()}</template>`,
  );
  files["404.html"] = page(
    "404",
    '<h1>404 · 页面不存在</h1><a href="/">返回首页</a>',
  );
  return files;
}
if (import.meta.main) {
  const files = await pages();
  await rm("dist", { recursive: true, force: true });
  await mkdir("dist/servers", { recursive: true });
  for (const [file, body] of Object.entries(files))
    await writeFile("dist/" + file, body);
  for (const file of [
    "style.css",
    "main.js",
    "flower.svg",
    "ui.js",
    "admin.js",
    "admin.css",
    "_headers",
  ])
    await copyFile("src/" + file, "dist/" + file);
}
