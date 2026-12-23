import { z } from "zod";
import { catalog } from "../../catalog";
import type { Config } from "../policy/runtime";
const names = catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name));
const services = catalog.map((e) => e.slug);
const tool = z.enum(names);
export const selection = z.strictObject({
  services: z.array(z.enum(services)).min(1).max(services.length).optional(),
  tools: z.array(tool).min(1).max(names.length).optional(),
  exclude: z.array(tool).min(1).max(names.length).optional(),
});
export type Selection = z.infer<typeof selection>;
export function scope(filter: Selection = {}, states: Config["services"] = {}) {
  const allowed = new Set<string>(),
    map: Record<string, string[]> = Object.create(null);
  let maintenance = false;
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
        maintenance = true;
        continue;
      }
      allowed.add(key);
      (map[e.slug] ??= []).push(t.name);
    }
  return {
    allowed,
    map,
    notice: maintenance
      ? "Some tools are under maintenance"
      : !allowed.size
        ? "No tools available on this endpoint"
        : "",
  };
}
export type Scope = ReturnType<typeof scope>;
