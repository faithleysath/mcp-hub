import { mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { catalog, endpoint, tiers } from "../catalog/index.ts";
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
await rm("dist", { recursive: true, force: true });
await mkdir("dist");
const cards = catalog
  .map((e) => {
    const url = endpoint(e),
      limits = tiers[e.tier];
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
<div class="about"><div class="badge" aria-hidden="true">${escape(e.icon)}</div><div><h2>${escape(e.name)} <small>${escape(e.kind === "service" ? e.service : e.slug)}</small></h2><span class="status">检测中</span></div></div>
<p>${escape(e.summary)}</p><div class="tags">${e.tags.map((t) => "<span># " + escape(t) + "</span>").join("")}</div>
<div class="limit">每个 IP · ${limits.minute} 次 / 分钟 · ${limits.burst} 次 / 10 秒</div>
<div class="setup"><label>服务端点</label><div class="url"><code>${url}</code><button class="copy" aria-label="复制端点">复制</button></div>
<div class="tabs" role="group" aria-label="客户端">${Object.keys(commands)
      .map(
        (t, i) => '<button aria-pressed="' + (i === 0) + '">' + t + "</button>",
      )
      .join("")}</div>
<div class="cmd">${Object.values(commands)
      .map(
        (c, i) => "<code " + (i ? "hidden" : "") + ">" + escape(c) + "</code>",
      )
      .join(
        "",
      )}<button class="copy" aria-label="复制配置">复制配置</button></div></div>
<details><summary>查看全部 ${e.tools.length} 个工具</summary><dl>${e.tools.map((t) => "<div><dt>" + escape(t.name) + "</dt><dd>" + escape(t.title) + "</dd></div>").join("")}</dl></details></article>`;
  })
  .join("");
await writeFile(
  "dist/index.html",
  (await readFile("src/index.html", "utf8"))
    .replace("<!--cards-->", cards)
    .replace("<!--count-->", String(catalog.length)),
);
for (const file of ["style.css", "main.js", "_headers"])
  await copyFile("src/" + file, "dist/" + file);
