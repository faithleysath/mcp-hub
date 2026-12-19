import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { catalog, endpoint, tiers } from "../catalog/index.ts";
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
import { toolsFor } from "./tools.ts";
import { feedback as cap, protection, codeMode } from "../shared/policies.ts";
import type { Entry } from "../catalog/index.ts";
const unified = {
  slug: "hub",
  name: "全站统一入口",
  kind: "hub",
  icon: "✦",
  summary:
    "1 个端点接入全站所有 MCP 工具。先查工具，再用 JavaScript 跨服务编排，图片随结果带回。",
  tags: ["search_tools", "run_code", "submit_feedback"],
} as const;
function card(e: Entry | typeof unified, count: number, detail = false) {
  const all = e.kind === "hub";
  const url = all ? "https://mcp.isok.dev/mcp" : endpoint(e),
    limits = tiers.global;
  const commands = {
    "Claude Code": "claude mcp add --transport http " + e.slug + " " + url,
    Cursor: JSON.stringify({ mcpServers: { [e.slug]: { url } } }, null, 2),
    Codex: "codex mcp add " + e.slug + " --url " + url,
    curl:
      "curl " +
      url +
      " -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '" +
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) +
      "'",
  };
  return `<article data-slug="${e.slug}">
<div class="about"><div class="badge" aria-hidden="true">${escape(e.icon)}</div><div><h2>${escape(e.name)} <small>${escape(e.kind === "service" ? e.service : all ? "Code Mode" : e.slug)}</small></h2><span class="heat"></span></div></div>
<p>${escape(e.summary)}</p><div class="tags">${e.tags.map((t) => "<span># " + escape(t) + "</span>").join("")}</div>
<div class="limit">${all ? "编排 · 每 IP " + codeMode.minute + " 次 / 分钟 · " + codeMode.ip + " 次 / 天" : "共享 · 每 IP " + limits.minute + " 次 / 分钟 · " + limits.burst + " 次 / 10 秒"}</div>
${!detail && e.slug === "bilibili" ? '<p class="note">导览、截帧和转写有独立日限额，详见工具页。</p>' : ""}
<div class="setup"><label>服务端点</label><div class="url"><code>${url}</code><button class="copy" aria-label="复制端点">复制</button></div>
<div class="tabs" role="group" aria-label="客户端">${Object.keys(commands)
    .map(
      (t, i) => '<button aria-pressed="' + (i === 0) + '">' + t + "</button>",
    )
    .join("")}</div>
<div class="cmd"><div class="bar"><b>Claude Code</b><button class="copy" aria-label="复制配置">复制配置</button></div>${Object.values(
    commands,
  )
    .map((c, i) => "<code " + (i ? "hidden" : "") + ">" + escape(c) + "</code>")
    .join("")}</div></div>

${detail || all ? "" : `<a class="more" href="/servers/${e.slug}">查看 ${count} 个工具与参数 ↗</a>`}</article>`;
}

function mailbox(e?: Entry) {
  return `<details id="feedback" class="paper"><summary>✉ ${e ? escape(e.name) : "全站"}意见箱 <small>写反馈</small></summary>
<form><p>提交后可能公开到 GitHub。请勿填写隐私、凭据或链接。</p>
<label>反馈对象${e ? '<span class="locked">◆ ' + escape(e.name) + '</span><input type="hidden" name="service" value="' + e.slug + '">' : '<select name="service"><option value="portal">门户网站</option>' + catalog.map((s) => '<option value="' + s.slug + '">' + escape(s.name) + "</option>").join("") + "</select>"}</label>
<fieldset><legend>类型</legend>${["故障报告", "功能建议", "使用咨询"].map((label, i) => '<label><input type="radio" name="kind" value="' + ["bug", "feature", "question"][i] + '" ' + (!i ? "checked" : "") + "><span>" + label + "</span></label>").join("")}</fieldset>
<label class="wide">一句话概括<input name="summary" required maxlength="80" placeholder="在哪里遇到了什么问题？"></label>
<label class="wide"><span id="counter">0 / 600</span>详细说明 · 与概括合计 12–600 字<textarea rows="4" name="detail" required maxlength="600" placeholder="可以写下工具名、复现步骤、错误码与预期结果"></textarea></label>
<div class="limits"><b>每个 IP</b> · 意见箱 ${cap.minute} 次/分钟，网页 ${cap.web} 次/天，MCP ${cap.mcp} 次/天。<br>
<b>全站共享 · UTC 每日重置</b> · AI 审校 ${cap.ai} 次，新建 ${cap.issues} 单（含 MCP 最多 ${cap.mcpIssues} 单），新建间隔至少 ${cap.cooldown} 秒。<br><strong id="quota"></strong></div>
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
export async function pages() {
  const html = (await readFile("src/index.html", "utf8"))
    .replace("源码与许可 ↗", "GitHub 源码 · AGPL-3.0-or-later ↗")
    .replace('    <script defer src="/main.js"></script>', "")
    .replace("</body>", '<script src="/main.js"></script></body>');
  const sort =
    '<div class="sort" hidden><button aria-pressed="true">按常用</button><button aria-pressed="false">默认顺序</button></div>';
  const page = (title: string, main: string) =>
    html
      .replace(
        /<title>.*?<\/title>/,
        () => "<title>" + escape(title) + " · MCP Hub</title>",
      )
      .replace(/<main>[\s\S]*?<\/main>/, () => "<main>" + main + "</main>");
  const cards: string[] = [],
    files: Record<string, string> = {};
  for (const e of catalog) {
    const tools = await toolsFor(e);
    cards.push(card(e, tools.length));
    const docs = tools
      .map(
        (t) =>
          `<details class="tool" data-tool="${escape(t.name)}"><summary><span>${escape(e.tools.find((x) => x.name === t.name)?.title ?? t.title ?? t.name)}</span><code>${escape(t.name)}</code><span class="heat"></span></summary><p>${escape(t.description ?? "")}</p>${parameters(t.inputSchema)}</details>`,
      )
      .join("");
    files["servers/" + e.slug + ".html"] = page(
      e.name,
      `<div class="directory"><a href="/">← 服务目录</a><hr><b>${tools.length} 个工具</b></div>
 ${card(e, tools.length, true)}
 <div class="paper protection"><b>共享后端保护</b>　${escape(protection[e.slug] ?? "使用全站限流策略")}</div>
 ${mailbox(e)}
 <div class="directory"><h2>工具与参数</h2><hr>${sort}</div><div class="paper tools" data-service="${e.slug}">${docs}</div>`,
    );
  }
  files["index.html"] = html
    .replace(
      "<!--cards-->",
      () =>
        card(unified, 0) +
        '<div class="directory"><h2>单服务接入</h2><hr>' +
        sort +
        '</div><div class="cards">' +
        cards.join("") +
        "</div>" +
        mailbox(),
    )
    .replace("<!--count-->", String(catalog.length));
  files["404.html"] = page(
    "未找到服务",
    `<section><div><div class="sticker">404 · 信号走丢了</div><h1>这条线<br><em>没接上</em>！</h1><a class="more" href="/">← 回到服务目录</a></div>${html.match(/<svg[\s\S]*?<\/svg>/)?.[0]}</section>`,
  ).replace('href="#feedback"', 'href="/#feedback"');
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
    "chevron.svg",
    "_headers",
  ])
    await copyFile("src/" + file, "dist/" + file);
}
