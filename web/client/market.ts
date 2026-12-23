import { $, all, el, showDialog, button, on } from "./ui.js";
import { base, connect } from "./connect";
import { api } from "./account";
import type { States } from "./ui";
import { TOMATO_LOCAL_TOOLS, TOMATO_PUBLIC_TOOLS } from "../../shared/tomato";
import { NETEASE_LOCAL_TOOLS } from "../../shared/policy";
export async function market(states: States) {
  const grid = $("#wall"),
    search = $<HTMLInputElement>("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  const pricing = detail && (await api("/api/pricing").catch(() => null));
  if (pricing) {
    const { prices: p, ipLimit, overrides } = pricing;
    const notice = el(
      "p",
      "每 IP 每 5 分钟免费 " +
        ipLimit +
        " Credits · 1 Credit = $0.00001 · run_code " +
        p.run_code +
        " 起，子调用另计 · 检索和反馈免费",
      "rate",
    );
    $("aside .rate").replaceWith(notice);
    for (const n of nodes) {
      const slug = detail.dataset.slug!,
        tool = n.dataset.tool ?? "";
      const special: Record<string, string> = {
        get_overview: "命中 " + p.overviewHit + " / 新算 " + p.overview,
        get_frames: "截帧 " + p.frames + " / 预览图 " + p.preview,
        get_transcript:
          "官字 " +
          p.subtitle +
          " / 命中 " +
          p.asrHit +
          " / 新转写 " +
          p.asrBase +
          " + " +
          p.minute +
          " 每分钟（按秒）",
        submit_feedback: "0",
      };
      const defaultOrigin =
        slug === "tomato-novel" &&
        TOMATO_PUBLIC_TOOLS.includes(slug + "." + tool)
          ? p["netease-music"]
          : p[slug];
      const label =
        special[tool] ??
        (tool.startsWith("get_chapter_digest")
          ? "基础 " + p.digest + " + 每新生成一章 " + p.chapter
          : (slug === "tomato-novel" &&
                TOMATO_LOCAL_TOOLS.includes(slug + "." + tool)) ||
              (slug === "netease-music" &&
                NETEASE_LOCAL_TOOLS.includes(slug + "." + tool))
            ? String(overrides[slug + "." + tool] ?? p.hit)
            : "命中 " +
              p.hit +
              " / 回源 " +
              (overrides[slug + "." + tool] ?? defaultOrigin));
      const rate = el("small", label + " Credits", "rate");
      $("summary span", n).append(rate);
    }
  }
  const empty = el("p", "没有匹配结果", "empty");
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
    if (!grid) return;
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
  addEventListener("resize", layout);
  layout();
  const counts = await api("/api/usage");
  for (const n of nodes) {
    const count = Object.values<number>(counts[n.dataset.slug!] || {}).reduce(
      (a, b) => a + Number(b),
      0,
    );
    if (count)
      $(".heat", n).textContent =
        " · 近 7 天 " + count.toLocaleString() + " 次";
  }
  layout();
}
