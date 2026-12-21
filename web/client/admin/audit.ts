import { el, row } from "../ui.js";
import { api } from "./api";
export async function audit(root: HTMLElement) {
  root.className = "panel";
  const logs = await api("audit");
  if (!logs.length) root.append(el("p", "尚无变更"));
  for (const log of logs) {
    const card = el("article", "", "record");
    card.append(
      el(
        "small",
        new Date(log.created_at).toLocaleString() + " · " + log.actor,
      ),
      el("h3", log.action + " · " + log.target),
      row(
        el("code", log.before_json || "—", "pill"),
        "→",
        el("code", log.after_json || "—", "pill"),
      ),
    );
    root.append(card);
  }
}
