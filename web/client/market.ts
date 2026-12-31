import { upstreams } from "./upstreams";
import { problem } from "./ui";
import { inspector } from "./inspector";
import { toolSearch } from "./tool-search";
import { type Service } from "./ticket";
import { $, all, el, showDialog, on } from "./ui.js";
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
      badge.dataset.state = online ? "online" : "off";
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
  if (grid) {
    void upstreams(grid).catch(problem);
    return;
  }
  if (detail) {
    const root = $("#toolrows");
    const refreshSearch = toolSearch(root);
    refreshSearch();
    inspector(root);
    const hub = detail.dataset.slug === "hub";
    connect($(".connect"), hub ? base : base + "/" + detail.dataset.slug);
    if (hub) {
      const refresh = () => void members().catch(() => {});
      refresh();
      addEventListener("pageshow", (e) => {
        if (e.persisted) refresh();
      });
    }
    on($("#connect"), (trigger) => showDialog($("#setup"), trigger));
    if (detail.dataset.slug && $("#manage")) appAccount(detail.dataset.slug);
  }
}

async function members() {
  const result = await fetch("/api/me/upstreams", { cache: "no-store" });
  if (!result.ok) return;
  const services: Service[] = await result.json();
  const panel = $("#members"),
    links = el("div", "外部", "members");
  for (const s of services) {
    if (s.blocked || s.review_status !== "approved") continue;
    const link = el("a", s.name);
    link.href = "/servers/" + s.slug;
    links.append(link);
  }
  if (links.childElementCount) panel.append(links);
  panel.hidden = false;
  addEventListener("pagehide", () => {
    panel.hidden = true;
    links.remove();
  });
}
