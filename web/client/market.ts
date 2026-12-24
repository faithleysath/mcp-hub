import { $, all, el, showDialog, button, on } from "./ui.js";
import { base, connect } from "./connect";
import { api } from "./account";
import { readRegion, indicator } from "./loading";
import { TOMATO_LOCAL_TOOLS, TOMATO_PUBLIC_TOOLS } from "../../shared/tomato";
import { NETEASE_LOCAL_TOOLS, BILIBILI_LOCAL_TOOLS } from "../../shared/policy";
export function market() {
  const grid = $("#wall"),
    search = $<HTMLInputElement>("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  function prices(pricing: any, shown: boolean) {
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
        id = n.dataset.tool!;
      const special: Record<string, string> = {
        "bilibili.get_overview":
          "命中 " + p.overviewHit + " / 新生成 " + p.overview,
        "bilibili.get_frames": "截帧 " + p.frames + " / 预览图 " + p.preview,
        "bilibili.get_transcript":
          "官方字幕 " +
          p.subtitle +
          " / 命中 " +
          p.asrHit +
          " / 新转写 " +
          p.asrBase +
          " + " +
          p.minute +
          " 每分钟（按秒）",
      };
      const defaultOrigin =
        slug === "tomato-novel" && TOMATO_PUBLIC_TOOLS.includes(id)
          ? p["netease-music"]
          : p[slug];
      const label =
        special[id] ??
        (id.startsWith("tomato-novel.get_chapter_digest")
          ? "基础 " + p.digest + " + 每新生成一章 " + p.chapter
          : (slug === "tomato-novel" && TOMATO_LOCAL_TOOLS.includes(id)) ||
              BILIBILI_LOCAL_TOOLS.includes(id) ||
              (slug === "netease-music" && NETEASE_LOCAL_TOOLS.includes(id))
            ? String(overrides[id] ?? p.hit)
            : "命中 " +
              p.hit +
              " / 未命中 " +
              (overrides[id] ?? defaultOrigin));
      const rate = el(
        "small",
        label + " Credits",
        shown ? "rate arrive" : "rate",
      );
      $(".rate", n).replaceWith(rate);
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
  const cards = grid ? nodes : [detail];
  const note = el("div");
  (grid || detail).before(note);
  readRegion(
    note,
    "核对服务状态",
    () => api("/api/services"),
    (states, shown) => {
      for (const n of cards) {
        const state = states[n.dataset.slug!],
          online = state?.status === "online",
          maintenance = state?.status === "maintenance";
        const badge = $(".status", n);
        badge.className =
          "tag status " +
          (shown ? "arrive " : "") +
          (online ? "online" : "warn");
        badge.textContent = online ? "在线" : maintenance ? "维护" : "异常";
        if (detail) {
          $<HTMLButtonElement>("#connect").disabled = !online;
          const warn = $("aside p.warn");
          warn.hidden = online;
          warn.textContent = maintenance
            ? state.maintenanceMessage || "服务维护中"
            : "服务暂不可用";
        }
      }
    },
    {
      slot: note,
      progress: (slow) => {
        for (const card of cards)
          $(".status", card).replaceChildren(
            indicator(slow ? "仍在核对" : "核对中", true),
          );
      },
      failed: () => {
        for (const card of cards) $(".status", card).textContent = "未确认";
      },
    },
  );
  if (detail) {
    for (const n of nodes)
      $("summary span", n).append(
        el("small", "价格待核对", "rate pending-rate"),
      );
    const price = $("#price-note");
    readRegion(price, "读取工具价格", () => api("/api/pricing"), prices, {
      slot: price,
      mini: true,
      failed: () => {
        for (const n of nodes) $(".rate", n).textContent = "价格暂不可用";
      },
    });
    connect($(".connect"), base + "/" + detail.dataset.slug);
    on($("#connect"), (trigger) => showDialog($("#setup"), trigger));
    layout();
    return;
  }
  addEventListener("resize", layout);
  layout();
  const heat = el("div");
  grid.before(heat);
  readRegion(
    heat,
    "读取近 7 天用量",
    () => api("/api/usage"),
    (counts, shown) => {
      for (const n of nodes) {
        const count = Object.values<number>(
          counts[n.dataset.slug!] || {},
        ).reduce((a, b) => a + Number(b), 0);
        const value = $(".heat", n);
        value.textContent = count
          ? " · 近 7 天 " + count.toLocaleString() + " 次"
          : "";
        if (shown) value.classList.add("arrive");
      }
    },
    {
      slot: heat,
      progress: (slow) => {
        for (const n of nodes)
          $(".heat", n).textContent = slow
            ? " · 仍在读取近 7 天用量…"
            : " · 读取用量…";
      },
      failed: () => {
        for (const n of nodes) $(".heat", n).textContent = "";
      },
    },
  );
}
