export class Busy extends Error {}
export async function lookup<T>(db: D1Database, keys: string[]) {
  if (!keys.length) return [];
  const rows = await db
    .prepare(
      `SELECT cache_key,value_json,expires_at FROM ai_cache WHERE expires_at>? AND cache_key IN (${keys.map(() => "?").join(",")})`,
    )
    .bind(Date.now(), ...keys)
    .all<{ cache_key: string; value_json: string; expires_at: number }>();
  return rows.results.map((r) => ({
    key: r.cache_key,
    value: JSON.parse(r.value_json) as T,
    expires: r.expires_at,
  }));
}
export async function acquire(db: D1Database, key: string, ttl: number) {
  const holder = crypto.randomUUID(),
    now = Date.now();
  const won = await db
    .prepare(
      `INSERT INTO leases(key,holder,expires_at) VALUES(?,?,?)
 ON CONFLICT(key) DO UPDATE SET holder=excluded.holder,expires_at=excluded.expires_at
 WHERE leases.expires_at < ? RETURNING holder`,
    )
    .bind(key, holder, now + ttl, now)
    .first();
  if (!won) throw new Busy();
  return {
    async put(cacheKey: string, kind: "digest" | "transcript", value: unknown) {
      const created = Date.now(),
        expires = created + (kind === "digest" ? 30 : 1) * 86400000;
      const result = await db
        .prepare(
          `INSERT OR REPLACE INTO ai_cache(cache_key,kind,value_json,created_at,expires_at)
 SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM leases WHERE key=? AND holder=? AND expires_at>?)`,
        )
        .bind(
          cacheKey,
          kind,
          JSON.stringify(value),
          created,
          expires,
          key,
          holder,
          created,
        )
        .run();
      if (!result.meta.changes) throw new Busy();
      return expires;
    },
    release: () =>
      db
        .prepare("DELETE FROM leases WHERE key=? AND holder=?")
        .bind(key, holder)
        .run(),
  };
}
