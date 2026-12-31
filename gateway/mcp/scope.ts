import { catalog } from "../../catalog";
import type { RuntimeCatalog } from "./runtime";
export function scope(entries: RuntimeCatalog = catalog) {
  const allowed = new Set<string>(),
    map: Record<string, string[]> = Object.create(null);
  for (const e of entries) {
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
  };
}
export type Scope = Omit<ReturnType<typeof scope>, "entries"> & {
  entries?: RuntimeCatalog;
};
