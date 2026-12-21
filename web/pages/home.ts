import { close, title, entries, address } from "../components";
import { I } from "../shell";
import { catalog } from "../../catalog";
export function home() {
  return `<div class="wrap"><section class="hero"><div class="headline"><div class="live"><i></i><span id="online">${entries.length}</span> 个服务在线 <em>/</em> <span id="total">${catalog.flatMap((e) => e.tools).length}</span> 个工具</div><h1>MCP Hub<svg viewBox="0 0 60 54" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round" d="M6 26 11 5M25 32 43 12 M35 49 55 44"/></svg></h1><h2>一个入口，接通日常。</h2></div>
<div class="garden"><img width="724" height="531" src="/garden.svg" alt="黑猫拖着插头尾巴，跳过视频、阅读和音乐三朵花。">${entries.map(({ slug }, i) => `<a class="flower f${i}" data-count="${entries[i].tools.length}" aria-label="查看${title(entries[i])}" title="${title(entries[i])}" href="/servers/${slug}"></a>`).join("")}</div>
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
<dialog id="help" aria-label="如何接入"><div class="row spread"><h2>如何接入</h2>${close}</div><h3>复制首页的统一地址</h3><p>在 AI 客户端新增远程 MCP 服务，选择 Streamable HTTP，粘贴地址。</p><h3>匿名直接连接</h3><p>无需请求头。登录后可用 X-API-Key 享受独立限流。</p><a class="primary" href="/account">${I("key")} 管理 API Key</a></dialog>`;
}
