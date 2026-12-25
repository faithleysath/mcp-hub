import { catalog } from "../../catalog";
import type { Config } from "../../shared/policy";
export function scope(states: Config["services"] = {}) {
  const allowed = new Set<string>(),
    map: Record<string, string[]> = Object.create(null);
  let maintenance = false;
  for (const e of catalog) {
    if (states[e.slug]?.enabled === false) {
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
    allowed,
    map,
    notice: maintenance ? "Some tools are under maintenance" : "",
  };
}
export type Scope = ReturnType<typeof scope>;
