import {
  title,
  escape,
  close,
  setup,
  search,
  metrics,
  descriptions,
  mailbox,
} from "../components";
import { I } from "../shell";
import { type Entry } from "../../catalog";
export function detail(
  e: Entry,
  i: number,
  poster: string,
  badge: string,
  tools: unknown[],
  docs: string,
) {
  return `<div class="wrap inner"><a class="crumb row" href="/servers">${I("back", 18)} 服务市场</a>
<section class="detail" data-slug="${e.slug}"><aside>${poster}<div class="row spread"><h1>${title(e)}</h1>${badge}</div><div class="topics">${e.tags.map((tag) => `<span>${escape(tag)}</span>`).join("")}</div><p>${descriptions[i]}</p><div class="row"><button class="primary" id="connect" disabled>${I("plug")}接入服务</button><button class="soft inbox">${I("msg")}反馈</button></div><p class="warn" hidden></p><details class="fold"><summary>价格与使用限制</summary><p class="rate"></p><small>${metrics[e.slug].join(" · ")}</small></details></aside>
<div class="library"><div class="bar"><h2>工具目录 <small aria-label="${tools.length} 个工具">${tools.length}</small></h2>${search("按名称或用途查找")}</div><div id="price-note"></div><div id="toolrows">${docs}</div></div></section>
<dialog id="setup" aria-label="接入${title(e)}"><div class="row spread"><h2>接入${title(e)}</h2>${close}</div>${setup(e.slug)}</dialog>${mailbox(e)}</div>`;
}
