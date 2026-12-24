import { search } from "../components";
export function servers(cards: string[]) {
  return `<div class="wrap inner"><div class="bar"><h1>服务目录<span class="aster" aria-hidden="true">✳</span></h1>${search("搜服务或工具")}</div><div id="wall">${cards.join("")}</div></div>`;
}
