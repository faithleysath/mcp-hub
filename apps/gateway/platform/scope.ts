import { z } from "zod";
import { catalog } from "../../../catalog";
import type { Config } from "./runtime";
const names = catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name));
const services = catalog.map((e) => e.slug);
const tool = z.enum(names);
export const selection = z.strictObject({
  services: z.array(z.enum(services)).min(1).max(services.length).optional(),
  tools: z.array(tool).min(1).max(names.length).optional(),
  exclude: z.array(tool).min(1).max(names.length).optional(),
});
export type Selection = z.infer<typeof selection>;
export function query(url: URL) {
  if (url.search.length > 2048) return null;
  const data: Record<string, string[]> = Object.create(null);
  for (const [k, v] of url.searchParams) {
    if (!Object.hasOwn(selection.shape, k) || Object.hasOwn(data, k))
      return null;
    data[k] = v.split(",");
  }
  return selection.safeParse(data).data ?? null;
}
export function scope(filter: Selection = {}, states: Config["services"] = {}) {
  const allowed = new Set<string>(),
    map: Record<string, string[]> = Object.create(null);
  const notes = new Set<string>();
  for (const e of catalog)
    for (const t of e.tools) {
      const key = e.slug + "." + t.name;
      if (
        (filter.services || filter.tools) &&
        !filter.services?.includes(e.slug) &&
        !filter.tools?.includes(key)
      )
        continue;
      if (filter.exclude?.includes(key)) continue;
      const state = states[e.slug];
      if (state?.enabled === false) {
        notes.add(e.slug + ": " + (state.maintenanceMessage || "服务维护中"));
        continue;
      }
      allowed.add(key);
      (map[e.slug] ??= []).push(t.name);
    }
  return {
    allowed,
    map,
    notice:
      [...notes].join("; ") || (!allowed.size ? "此端点暂无可用工具" : ""),
  };
}
export type Scope = ReturnType<typeof scope>;
