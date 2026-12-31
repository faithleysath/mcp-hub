import { catalog } from "../../catalog";
import type { Config } from "../../shared/policy";
import type { RuntimeCatalog } from "./runtime";
export function scope(
  states: Config["services"] = {},
  entries: RuntimeCatalog = catalog,
) {
  const allowed = new Set<string>(),
    map: Record<string, string[]> = Object.create(null);
  let maintenance = false;
  for (const e of entries) {
    if (e.kind !== "upstream" && states[e.slug]?.enabled === false) {
      maintenance = true;
      continue;
    }
    for (const t of e.tools) {
      const key = e.slug + "." + t.name;
      allowed.add(key);
      (map[e.slug] ??= []).push(t.name);
    }
  }
  return {
    entries,
    allowed,
    map,
    notice: maintenance ? "部分工具维护中" : "",
  };
}
export type Scope = Omit<ReturnType<typeof scope>, "entries"> & {
  entries?: RuntimeCatalog;
};
