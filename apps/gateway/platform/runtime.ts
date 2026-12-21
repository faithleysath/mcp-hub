import { z } from "zod";
import { catalog } from "../../../catalog";
import { tiers, aiBudget } from "../../../shared/policies";

const windowSchema = z.strictObject({
  minute: z.int().min(1).max(1000000),
  burst: z.int().min(1).max(1000000),
});
export type Limits = z.infer<typeof windowSchema>;
const slugs = catalog.map((e) => e.slug);
const serviceKeys = z.enum([...slugs, "hub"]);
export const expensive = [
  "bili_transcript",
  "bili_frames",
  "bili_overview",
  "get_chapter_digest",
  "get_chapter_digests",
];
const service = z.strictObject({
  enabled: z.boolean(),
  maintenanceMessage: z.string().max(240).optional(),
});
export const settings = z.strictObject({
  anonymous: windowSchema.default(tiers.global),
  anonymousByService: z.partialRecord(serviceKeys, windowSchema).default({}),
  globalByService: z.partialRecord(z.enum(slugs), windowSchema).default({}),
  user: windowSchema.default({ minute: 1200, burst: 240 }),
  aiDailyNeuronsCap: z.int().min(0).max(1000000).default(aiBudget.total),
  highCost: z.partialRecord(z.enum(expensive), windowSchema).default({}),
  services: z.partialRecord(z.enum(slugs), service).default({}),
});
export type Config = z.infer<typeof settings>;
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
        const parsed = settings.shape[key as keyof Config].safeParse(
          JSON.parse(value_json),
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
