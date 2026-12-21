import { entries, escape, search } from "../components";
export function servers(cards: string[]) {
  return `<div class="wrap inner"><div class="bar"><h1>服务市场<span class="aster" aria-hidden="true">✳</span></h1>${search("搜服务或工具")}</div><div class="row spread filters"><div class="tabs tags">${["全部", ...new Set(entries.flatMap((e) => e.tags))].map((t) => "<button>" + escape(t) + "</button>").join("")}</div><div class="segments sort"></div></div><div id="wall">${cards.join("")}</div></div>`;
}
