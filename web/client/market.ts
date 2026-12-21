import { $, all, el, showDialog, button, segment, on } from "./ui.js";
import { base, connect } from "./connect";
import { api } from "./account";
import type { States } from "./ui";
export async function market(states: States) {
  const grid = $("#wall"),
    search = $<HTMLInputElement>("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  const empty = el("p", "没有匹配结果", "empty");
  (grid || $("#toolrows")).after(empty);
  let hot = false,
    tag = "全部";
  function layout() {
    clear.hidden = !search.value;
    const q = search.value.trim().toLowerCase();
    const visible = nodes.filter((n) => {
      const { tags = "", slug = "", search = "" } = n.dataset;
      n.hidden =
        !(tag === "全部" || tags.split(" ").includes(tag)) ||
        ![slug, tags, search, n.textContent]
          .join(" ")
          .toLowerCase()
          .includes(q);
      return !n.hidden;
    });
    empty.hidden = !!visible.length;
    if (!grid) return;
    if (hot)
      visible.sort((a, b) => Number(b.dataset.count) - Number(a.dataset.count));
    const cols = Array.from(
      {
        length: innerWidth < 650 ? 1 : innerWidth < 980 ? 2 : 3,
      },
      () => el("div", "", "column"),
    );
    grid.replaceChildren(...cols);
    for (const n of visible)
      cols
        .reduce((a, b) => (a.offsetHeight <= b.offsetHeight ? a : b))
        .append(n);
  }
  function clearSearch() {
    search.value = "";
    search.focus();
    layout();
  }
  empty.append(
    button(
      "重置筛选",
      () => {
        if (grid) $(".tags button").click();
        clearSearch();
      },
      "plain",
    ),
  );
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
  for (const n of grid ? nodes : [detail]) {
    const down = states[n.dataset.slug!];
    if (down?.status === "online") continue;
    const badge = $(".status", n);
    badge.className = "tag status warn";
    badge.textContent = down?.status === "maintenance" ? "维护" : "异常";
    if (detail) {
      $<HTMLButtonElement>("#connect").disabled = true;
      const warn = $("aside p.warn");
      warn.hidden = false;
      warn.textContent =
        down?.status === "maintenance"
          ? down.maintenanceMessage || "服务维护中"
          : "服务暂不可用";
    }
  }
  if (detail) {
    connect($(".connect"), base + "/" + detail.dataset.slug);
    on($("#connect"), (trigger) => showDialog($("#setup"), trigger));
    layout();
    return;
  }
  segment($(".sort"), ["默认", "热度"], "默认", (v) => {
    hot = v === "热度";
    layout();
  });
  segment(
    $(".tags"),
    all(".tags button").map((b) => b.textContent!),
    tag,
    (v) => {
      tag = v;
      layout();
    },
  );
  addEventListener("resize", layout);
  layout();
  const counts = await api("/api/usage");
  for (const n of nodes) {
    const count = Object.values<number>(counts[n.dataset.slug!] || {}).reduce(
      (a, b) => a + Number(b),
      0,
    );
    n.dataset.count = String(count);
    if (count)
      $(".heat", n).textContent = " · 7d " + count.toLocaleString() + " 次";
  }
  layout();
}
