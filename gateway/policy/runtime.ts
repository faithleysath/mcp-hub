import tools from "../../catalog/tools.json";
import {
  settings,
  configSchema,
  expensiveTools,
  type Config,
} from "../../shared/policy";
export {
  settings,
  expensiveTools as expensive,
  type Config,
} from "../../shared/policy";
const ordinary = new Set(
  tools.map((t) => t.id).filter((id) => !expensiveTools.includes(id)),
);
export function filterOverrides(raw: unknown) {
  const entries = Object.entries(raw ?? {});
  const kept = entries.filter(
    ([id, price]) =>
      ordinary.has(id) &&
      configSchema.shape.overrides.valueType.safeParse(price).success,
  );
  return {
    overrides: Object.fromEntries(kept),
    ignored: entries.length - kept.length,
  };
}
const defaults = settings.parse({});
let cache: { db: D1Database; until: number; value: Config } | undefined;
export function refreshRuntime(db: D1Database, value: Config) {
  cache = { db, value, until: Date.now() + 20000 };
}
export async function runtime(db: D1Database) {
  if (cache && cache.db === db && cache.until > Date.now()) return cache.value;
  const previous = cache;
  let value = defaults;
  try {
    const rows = await db
      .prepare("SELECT key,value_json FROM runtime_config")
      .all<{ key: string; value_json: string }>();
    const valid: Record<string, unknown> = Object.create(null);
    for (const { key, value_json } of rows.results) {
      if (!Object.hasOwn(settings.shape, key)) continue;
      try {
        const raw = JSON.parse(value_json);
        const parsed = settings.shape[key as keyof Config].safeParse(
          key === "overrides" ? filterOverrides(raw).overrides : raw,
        );
        if (parsed.success) valid[key] = parsed.data;
      } catch {
        /* malformed row uses its default */
      }
    }
    value = settings.parse(valid);
  } catch {
    if (cache?.db === db && cache) return cache.value;
  }
  if (cache === previous) cache = { db, until: Date.now() + 20000, value };
  return value;
}
