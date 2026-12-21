import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { catalog } from "../catalog/index.ts";
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
import type { Entry } from "../catalog/index.ts";
import { I, nav, footer } from "../shared/nav.ts";
import { feedbackTool } from "../shared/feedback.ts";
import { media, digestLimits } from "../shared/policies.ts";
const entries = ["bilibili", "tomato-novel", "netease-music"].map((slug) =>
  catalog.find((e) => e.slug === slug)!,
);
const title = (e: Entry) =>
  e.slug === "tomato-novel" ? "番茄小说" : escape(e.name);
const descriptions = [
  "搜视频、读弹幕，按时间截帧或转写语音。",
  "找书、读章节，探索漫画和有声书。",
  "从一首歌找到相似曲目、歌词和热门评论。",
];
const close = `<button class="icon close" type="button" aria-label="关闭">${I("x")}</button>`;
function address(value: string) {
  return `<div class="addr"><code>${escape(value)}</code><button class="icon copy" aria-label="复制">${I("copy")}</button></div>`;
}
const search = (hint: string) =>
  `<label class="search">${I("search")}<input type="search" aria-label="${hint}" placeholder="${hint}"></label>`;
function mailbox(e: Entry) {
  return `<dialog id="feedback"><div class="row spread"><h2>反馈给维护者</h2>${close}</div><small id="quota"></small>
<form><p>提交后可能公开到 GitHub。请勿填写隐私、凭据或链接。</p>
<input type="hidden" name="service" value="${e.slug}">
<fieldset><legend>类型</legend>${["故障报告", "功能建议", "使用咨询"].map((label, i) => '<label><input type="radio" name="kind" value="' + ["bug", "feature", "question"][i] + '" ' + (!i ? "checked" : "") + "><span>" + label + "</span></label>").join("")}</fieldset>
<label class="wide">一句话概括<input type="text" name="summary" required maxlength="80" placeholder="在哪里遇到了什么问题？"></label>
<label class="wide"><span id="counter">0 / 600</span>详细说明 · 与概括合计 12–600 字<textarea rows="4" name="detail" required maxlength="600" placeholder="可以写下工具名、复现步骤、错误码与预期结果"></textarea></label>

<div id="challenge"></div><button class="primary" type="submit" disabled>提交公开反馈 ↗</button>
<output aria-live="polite"></output><a href="https://github.com/faithleysath/mcp-hub/issues/new">手动提交 GitHub Issue ↗</a></form><details><summary>直连工具 · submit_feedback</summary>${parameters(feedbackTool.inputSchema)}</details></dialog>`;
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
function picker() {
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
function setup(slug = "hub") {
  return `<section class="connect" data-slug="${slug}"><div class="row spread"><strong>接入地址</strong><div class="segments auth"></div></div><div class="addr address"><code>https://mcp.isok.dev/mcp${slug === "hub" ? "" : "/" + slug}</code></div><div class="segments clients"></div><div class="addr command"><code></code></div></section>`;
}

export async function pages() {
  const discovery: {
    service: string;
    name: string;
    title: string;
    description?: string;
    inputSchema: unknown;
  }[] = JSON.parse(await readFile("build/discovery.json", "utf8"));
  const html = await readFile("src/index.html", "utf8");
  const files: Record<string, string> = {};
  function page(path: string, name: string, main: string, active = path) {
    files[path + ".html"] = html
      .replace("<!--title-->", () => name)
      .replace("<!--nav-->", () => nav(active))
      .replace("<!--main-->", () => main)
      .replace("<!--footer-->", () => footer);
  }
  page(
    "index",
    "接线花园",
    `<div class="wrap"><section class="hero"><div class="headline"><div class="live"><i></i><span id="online">${entries.length}</span> 个服务在线 <em>/</em> <span id="total">${catalog.flatMap((e) => e.tools).length}</span> 个工具</div><h1>MCP Hub<svg viewBox="0 0 60 54" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" d="M6 26 11 5M25 32 43 12 M35 49 55 44"/></svg></h1><h2>一个入口，接通日常。</h2></div>
<div class="garden"><img src="/garden.svg" alt="黑猫拖着插头尾巴，跳过视频、阅读和音乐三朵花。">${entries.map(({ slug }, i) => `<a class="flower f${i}" data-count="${entries[i].tools.length}" aria-label="查看${title(entries[i])}" title="${title(entries[i])}" href="/servers/${slug}"></a>`).join("")}</div>
<div class="intro"><p>让 AI 帮你读小说、看视频、找音乐。<br>通过 Code Mode，一次接入全部自营 MCP 服务。</p>
${address("https://mcp.isok.dev/mcp")}<div class="actions row"><a href="/servers" class="primary">逛服务市场 ${I("arrow", 22)}</a><button id="guide" class="plain">如何接入 ${I("down", 17)}</button></div></div></section>
<section class="principles">${[
      ["plug", "匿名即用", "复制地址即可连接，无需注册。"],
      ["branch", "同一套工具", "匿名与登录用户分开限流。"],
      ["key", "API Key 鉴权", "登录后只限速，不扣个人额度。"],
    ]
      .map(
        ([icon, title, desc], i) =>
          `<div class="row"><div class="sticker c${i}">${I(icon, 29)}</div><div><h3>${title}</h3><p>${desc}</p></div></div>`,
      )
      .join("")}</section></div>
<dialog id="help"><div class="row spread"><h2>如何接入</h2>${close}</div><h3>复制首页的统一地址</h3><p>在 AI 客户端新增远程 MCP 服务，选择 Streamable HTTP，粘贴地址。</p><h3>匿名直接连接</h3><p>无需请求头。登录后可用 X-API-Key 享受独立限流。</p><a class="primary" href="/account">${I("key")} 管理 API Key</a></dialog>`,
  );
  const cards = entries.map((e, i) => {
    const tools = discovery.filter((t) => t.service === e.slug);
    if (tools.length !== e.tools.length)
      throw Error(e.slug + " 工具目录不完整");
    const poster = `<div class="poster poster${i}"><img src="/files/${i}.svg" alt=""></div>`;
    const badge = '<span class="tag online status">在线</span>';
    const docs = tools
      .map(
        (t) =>
          `<details class="tool" data-tool="${escape(t.name)}"><summary><b>${escape(t.name)}</b><span>${escape(t.title)}</span>${I("plus")}</summary><div class="params"><p>${escape(t.description || "")}</p>${parameters(t.inputSchema)}${address(e.slug + "." + t.name)}</div></details>`,
      )
      .join("");
    page(
      "servers/" + e.slug,
      title(e),
      `<div class="wrap inner"><a class="crumb row" href="/servers">${I("back", 18)} 服务市场</a>
<section class="detail" data-slug="${e.slug}"><aside>${poster}<div class="row spread"><h1>${title(e)} <small>MCP</small></h1>${badge}</div><p>${descriptions[i]}</p><div class="row"><button class="primary" id="connect">${I("plug")}接入服务</button><button class="soft inbox">${I("msg")}反馈</button></div><p class="warn" hidden></p></aside>
<div class="library"><div class="bar"><h2>工具目录 <small aria-label="${tools.length} 个工具">${tools.length}</small></h2>${search("按名称或用途查找")}</div><div id="toolrows">${docs}</div></div></section>
<dialog id="setup"><div class="row spread"><h2>接入${title(e)}</h2>${close}</div><p>Streamable HTTP · ${metrics[e.slug].join(" · ")}</p>${setup(e.slug)}<a href="/account">管理 API Key ↗</a></dialog>${mailbox(e)}</div>`,
      "servers",
    );
    return `<a class="tile" href="/servers/${e.slug}" data-tags="${escape(e.tags.join(" "))}" data-slug="${e.slug}" data-search="${escape(tools.map((t) => t.name + " " + t.title).join(" "))}">${poster}<div class="caption"><div class="row"><h2>${title(e)}</h2>${badge}${I("up", 24)}</div><p>${descriptions[i]}</p><strong>${tools.length} 个工具 <small class="heat"></small></strong></div></a>`;
  });
  page(
    "servers/index",
    "服务市场",
    `<div class="wrap inner"><div class="bar"><h1>服务市场<span class="aster" aria-hidden="true">✳</span></h1>${search("搜服务或工具")}</div><div class="row spread filters"><div class="tabs tags">${["全部", ...new Set(entries.flatMap((e) => e.tags))].map((t) => "<button>" + escape(t) + "</button>").join("")}</div><div class="segments sort"></div></div><div id="wall">${cards.join("")}</div></div>`,
    "servers",
  );
  page(
    "account",
    "我的空间",
    `<div class="wrap inner" id="account">加载中…</div><template id="sticker"><div class="sticker c0">${I("key", 29)}</div></template><template id="editor">${setup()}${picker()}</template>`,
  );
  page(
    "404",
    "404",
    '<div class="wrap inner"><h1>404 · 页面不存在</h1><a href="/">返回首页</a></div>',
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
    "cat.svg",
    "garden.svg",
    "ink.png",
    "files",
    "ui.js",
    "admin.js",
    "admin.css",
    "_headers",
  ])
    await cp("src/" + file, "dist/" + file, { recursive: true });
}
