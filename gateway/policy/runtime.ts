import { settings } from "../../shared/policy";
export { settings, type Config } from "../../shared/policy";
export async function runtime(db: D1Database) {
  const row = await db
    .prepare("SELECT value_json FROM runtime_config WHERE key='settings'")
    .first<string>("value_json");
  try {
    const raw = row ? JSON.parse(row) : {};
    const parsed = settings.safeParse(raw);
    if (parsed.success) return parsed.data;
    const recovered = settings.parse({});
    for (const key of ["services", "upstreams"] as const) {
      for (const [id, value] of Object.entries(raw?.[key] ?? {})) {
        const section = settings.shape[key].safeParse({ [id]: value });
        if (section.success) Object.assign(recovered[key], section.data);
      }
    }
    recovered.models =
      settings.shape.models.safeParse(raw?.models).data ?? recovered.models;
    recovered.file_ttl_sec =
      settings.shape.file_ttl_sec.safeParse(raw?.file_ttl_sec).data ??
      recovered.file_ttl_sec;
    return recovered;
  } catch {
    // Invalid stored JSON must not block the owner from replacing settings.
  }
  return settings.parse({});
}
export async function save(
  db: D1Database,
  key: "settings" | "pairing",
  value: unknown,
) {
  await db
    .prepare(
      "INSERT INTO runtime_config VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",
    )
    .bind(key, JSON.stringify(value), Date.now())
    .run();
}
