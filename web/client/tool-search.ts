import { $, all, button, el } from "./ui";

export function highlight(node: HTMLElement, query: string) {
  const text = node.textContent;
  const index = query ? text.toLowerCase().indexOf(query) : -1;
  if (index < 0) {
    if (node.childElementCount) node.textContent = text;
    return false;
  }
  node.replaceChildren(
    text.slice(0, index),
    el("mark", text.slice(index, index + query.length)),
    text.slice(index + query.length),
  );
  return true;
}

export function toolSearch(root: HTMLElement) {
  const search = $<HTMLInputElement>("input[type=search]"),
    clear = $(".clear-search"),
    count = $(".library h2 small");
  const empty = el("div", "没有找到相关工具", "empty");
  empty.prepend($<HTMLTemplateElement>("#bloom").content.cloneNode(true));
  root.after(empty);
  const reset = () => {
    search.value = "";
    search.focus();
    search.dispatchEvent(new Event("input"));
  };
  empty.append(button("清空搜索", reset, "plain"));
  clear.addEventListener("click", reset);
  let filter = () => {};
  search.addEventListener("input", () => filter());
  return () => {
    const groups = Array.from(
      root.querySelectorAll<HTMLDetailsElement>("details.companion"),
    );
    const tools = all(".tool", root).map((node) => {
      const group = groups.find((g) => g.contains(node));
      const terms = [
        node.dataset.search,
        node.textContent,
        group?.querySelector("summary")?.textContent,
      ]
        .join(" ")
        .toLowerCase();
      return { node, group, terms };
    });
    const main = tools.filter((t) => !t.group).length;
    let saved: boolean[] | undefined;
    filter = () => {
      const q = search.value.trim().toLowerCase();
      clear.hidden = !search.value;
      let hits = 0;
      for (const { node, terms } of tools) {
        node.hidden = !terms.includes(q);
        if (node.hidden) continue;
        hits++;
        node.querySelector(".match")?.remove();
        let marked = false;
        for (const part of all(".tool-title code,.tool-title .zh", node))
          marked = highlight(part, q) || marked;
        const brief = node.querySelector<HTMLElement>(".brief");
        if (brief) highlight(brief, q);
        if (q && !marked) {
          const hint = el("mark", q, "match");
          node.querySelector(".zh")?.append(hint);
        }
      }
      if (q) saved ??= groups.map((g) => g.open);
      groups.forEach((group, i) => {
        group.hidden = !!q && !group.querySelector(".tool:not([hidden])");
        if (q) group.open = !group.hidden;
        else if (saved) group.open = !!saved[i];
      });
      if (!q) saved = undefined;
      empty.hidden = !q || !!hits;
      count.textContent = q ? hits + " / " + tools.length : String(main);
      count.setAttribute("aria-label", count.textContent + " 个工具");
    };
    filter();
  };
}
