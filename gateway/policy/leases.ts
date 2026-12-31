import { sql } from "../../shared/d1";
import type { AccountSlug } from "../../shared/services";

export const dbNow = sql`CAST(unixepoch('subsec')*1000 AS INTEGER)`;
export function createLeasePort(
  db: D1Database,
  slug: AccountSlug | `upstream:${string}`,
) {
  return async (resource: "refresh" | "playlists" | "sync", ttlMs: number) => {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0)
      throw Error("INVALID_LEASE");
    const key = `app:${slug}:${resource}`,
      holder = crypto.randomUUID();
    const deadline =
      await sql`INSERT INTO leases(key,holder,expires_at) VALUES(${key},${holder},${dbNow}+${ttlMs}) ON CONFLICT(key) DO UPDATE SET holder=excluded.holder,expires_at=excluded.expires_at WHERE leases.expires_at<=${dbNow} RETURNING expires_at`
        .prepare(db)
        .first<number>("expires_at");
    if (!deadline) return null;
    return {
      key,
      holder,
      deadline,
      async check() {
        if (
          Date.now() >= deadline ||
          !(await sql`SELECT 1 FROM leases WHERE key=${key} AND holder=${holder} AND expires_at>${dbNow}`
            .prepare(db)
            .first())
        )
          throw Error("LEASE_LOST");
      },
      release: () =>
        sql`DELETE FROM leases WHERE key=${key} AND holder=${holder}`
          .prepare(db)
          .run(),
    };
  };
}
export type Lease = NonNullable<
  Awaited<ReturnType<ReturnType<typeof createLeasePort>>>
>;
