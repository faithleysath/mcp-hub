import { el } from "../ui.js";
import { readRegion } from "../loading";
import { api } from "./api";
export function changes(
  before: unknown,
  after: unknown,
  path: string,
): string[] {
  if (before === after) return [];
  if ([before, after].every((v) => v == null || typeof v === "object")) {
    const from = (before ?? {}) as Record<string, unknown>;
    const to = (after ?? {}) as Record<string, unknown>;
    const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
    if (keys.size || (before && after))
      return [...keys].flatMap((k) => changes(from[k], to[k], path + "." + k));
  }
  const value = (v: unknown) => JSON.stringify(v) ?? "—";
  return [path + "：" + value(before) + " → " + value(after)];
}
export async function audit(root: HTMLElement) {
  root.className = "panel";
  await readRegion(
    root,
    "读取变更记录",
    () => api("audit"),
    (logs) => {
      if (!logs.length) root.append(el("p", "尚无变更"));
      for (const log of logs) {
        const card = el("article", "", "record");
        const fields = changes(
          log.before_json == null ? undefined : JSON.parse(log.before_json),
          JSON.parse(log.after_json),
          log.target,
        );
        const full = el("details", "", "fold");
        full.append(
          el("summary", "完整 JSON"),
          el("code", (log.before_json ?? "—") + " → " + log.after_json),
        );
        card.append(
          el(
            "small",
            new Date(log.created_at).toLocaleString() + " · " + log.actor,
          ),
          el("h3", log.action + " · " + log.target),
          el(
            "p",
            fields.slice(0, 3).join("；") +
              (fields.length > 3 ? " 等 " + fields.length + " 项" : "") ||
              "无变化",
          ),
          full,
        );
        root.append(card);
      }
    },
    { skeleton: true },
  );
}
