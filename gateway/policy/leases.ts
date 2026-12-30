import type { AccountSlug } from "../../shared/services";
export type ManagedSlug = Exclude<AccountSlug, "tomato-novel">;
export const dbNow = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
export function createLeasePort(db: D1Database, slug: ManagedSlug) {
  return async (resource: "refresh" | "playlists", ttlMs: number) => {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0)
      throw Error("INVALID_LEASE");
    const key = `app:${slug}:${resource}`,
      holder = crypto.randomUUID();
    const deadline = await db
      .prepare(
        `INSERT INTO leases(key,holder,expires_at) VALUES(?,?,${dbNow}+?) ON CONFLICT(key) DO UPDATE SET holder=excluded.holder,expires_at=excluded.expires_at WHERE leases.expires_at<=${dbNow} RETURNING expires_at`,
      )
      .bind(key, holder, ttlMs)
      .first<number>("expires_at");
    if (!deadline) return null;
    return {
      key,
      holder,
      deadline,
      async check() {
        if (
          Date.now() >= deadline ||
          !(await db
            .prepare(
              `SELECT 1 FROM leases WHERE key=? AND holder=? AND expires_at>${dbNow}`,
            )
            .bind(key, holder)
            .first())
        )
          throw Error("LEASE_LOST");
      },
      release: () =>
        db
          .prepare("DELETE FROM leases WHERE key=? AND holder=?")
          .bind(key, holder)
          .run(),
    };
  };
}
export type Lease = NonNullable<
  Awaited<ReturnType<ReturnType<typeof createLeasePort>>>
>;
