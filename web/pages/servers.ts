import { posters, search } from "../components";
export function servers(cards: string[]) {
  const columns = Array.from({ length: 3 }, () => ({ height: 0, html: "" }));
  cards.forEach((card, i) => {
    const column = columns.reduce((a, b) => (a.height <= b.height ? a : b));
    column.html += card;
    column.height += posters[i].height;
  });
  const wall = columns
    .map(({ html }) => `<div class="column">${html}</div>`)
    .join("");
  return `<div class="wrap inner"><div class="bar"><h1>服务目录<span class="aster" aria-hidden="true">✳</span></h1>${search("搜服务或工具")}</div><div id="wall">${wall}</div></div>`;
}
