import { settings } from "../../shared/policy";
export { settings, type Config } from "../../shared/policy";
export async function runtime(db: D1Database) {
  const row = await db
    .prepare("SELECT value_json FROM runtime_config WHERE key='settings'")
    .first<string>("value_json");
  return settings.parse(row ? JSON.parse(row) : {});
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
