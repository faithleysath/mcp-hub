import { $, all, el, showDialog, button, on } from "./ui.js";
import { base, connect } from "./connect";
import { appAccount } from "./app-account";
export function market() {
  const grid = $("#wall"),
    search = $<HTMLInputElement>("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  const count = $(".library h2 small");
  const empty = el(
    "div",
    grid ? "没有找到相关服务" : "没有找到相关工具",
    "empty",
  );
  empty.prepend($<HTMLTemplateElement>("#bloom").content.cloneNode(true));
  (grid || $("#toolrows")).after(empty);

  function layout() {
    clear.hidden = !search.value;
    const q = search.value.trim().toLowerCase();
    const visible = nodes.filter((n) => {
      const { tags = "", slug = "", search = "" } = n.dataset;
      n.hidden = ![slug, tags, search, n.textContent]
        .join(" ")
        .toLowerCase()
        .includes(q);
      return !n.hidden;
    });
    empty.hidden = !!visible.length;
    if (count) {
      count.textContent = q
        ? `${visible.length} / ${nodes.length}`
        : String(nodes.length);
      count.setAttribute("aria-label", count.textContent + " 个工具");
    }
  }
  function clearSearch() {
    search.value = "";
    search.focus();
    layout();
  }
  empty.append(button("清空搜索", clearSearch, "plain"));
  const clear = $<HTMLButtonElement>(".clear-search");
  on(clear, clearSearch);
  document.addEventListener("keydown", (e) => {
    if (
      e.key !== "/" ||
      e.defaultPrevented ||
      e.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      $("dialog[open]") ||
      !(e.target instanceof HTMLElement) ||
      e.target.isContentEditable ||
      e.target.closest("input,textarea,select")
    )
      return;
    e.preventDefault();
    search.focus();
  });
  search.addEventListener("input", layout);
  if (detail) {
    connect($(".connect"), base + "/" + detail.dataset.slug);
    on($("#connect"), (trigger) => showDialog($("#setup"), trigger));
    if (detail.dataset.slug && $("#manage")) appAccount(detail.dataset.slug);
  }
  layout();
}
