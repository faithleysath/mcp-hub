export class Busy extends Error {}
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
    release: () =>
      db
        .prepare("DELETE FROM leases WHERE key=? AND holder=?")
        .bind(key, holder)
        .run(),
  };
}
