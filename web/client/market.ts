import { inspector } from "./inspector";
import { $, all, el, showDialog, button, on } from "./ui.js";
import { base, connect } from "./connect";
import { appAccount } from "./app-account";
async function status() {
  const badges = all(".tag.status");
  if (!badges.length) return;
  try {
    const r = await fetch("/api/status", {
      credentials: "omit",
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw Error();
    const result: Record<string, boolean> = await r.json();
    for (const badge of badges) {
      const online =
        result[badge.closest<HTMLElement>("[data-slug]")!.dataset.slug!];
      if (typeof online !== "boolean") continue;
      badge.dataset.online = String(online);
      badge.textContent = online ? "在线" : "离线";
    }
  } catch {
    for (const badge of badges) badge.textContent = "未知";
  }
}
export function market() {
  void status();
  const grid = $("#wall"),
    search = $<HTMLInputElement>("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  const terms = nodes.map((n) =>
    [n.dataset.slug, n.dataset.search, n.textContent].join(" ").toLowerCase(),
  );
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
    const visible = nodes.filter((n, i) => {
      n.hidden = !terms[i].includes(q);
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
    inspector($("#toolrows"));
    connect($(".connect"), base + "/" + detail.dataset.slug);
    on($("#connect"), (trigger) => showDialog($("#setup"), trigger));
    if (detail.dataset.slug && $("#manage")) appAccount(detail.dataset.slug);
  }
  layout();
}
