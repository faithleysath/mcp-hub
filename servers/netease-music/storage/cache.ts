import { selectByIds } from "../../../shared/d1";
import { z } from "zod";
const id = z.string().regex(/^\d{1,24}$/);
const track = z.object({
  id,
  name: z.string().optional(),
  artists: z.array(z.string()).optional(),
  album: z.string().optional(),
  duration_ms: z.int().optional(),
  added_at: z.number().nullable().optional(),
});
const views = {
  tracks: [300, z.array(track)],
  detail: [21600, z.array(track)],
  lyrics: [
    86400,
    z.object({
      lrc: z.string(),
      translation: z.string().optional(),
      romanization: z.string().optional(),
      yrc: z.string().optional(),
    }),
  ],
  daily: [120, z.array(track)],
} as const;
type Scope =
  { lane: "anon"; binding_epoch: 0 } | { lane: "user"; binding_epoch: number };
export function musicCache(db: D1Database, scope: Scope) {
  const prefix = [scope.lane, scope.binding_epoch];
  const key =
    "lane=? AND binding_epoch=? AND resource=? AND view=? AND params=?";
  return {
    async cards(ids: string[]) {
      const rows = await selectByIds<{
        value_json: string;
        fetched_at: number;
      }>(db, ids, {
        before:
          "SELECT value_json,fetched_at FROM netease_cache WHERE lane=? AND binding_epoch=? AND view='detail' AND params='' AND expires_at>? AND resource",
        prefix: [...prefix, Date.now()],
      });
      return rows.map((row) => ({
        item: track.parse(JSON.parse(row.value_json)[0]),
        at: row.fetched_at,
      }));
    },
    async storeCards(items: z.input<typeof track>[]) {
      if (!items.length) return;
      const now = Date.now();
      await db
        .prepare(
          `INSERT INTO netease_cache SELECT ?,?,json_extract(value,'$.id'),'detail','',json_array(json(value)),?,?,? FROM json_each(?) WHERE true ON CONFLICT DO UPDATE SET value_json=excluded.value_json,resource_version=excluded.resource_version,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at WHERE netease_cache.fetched_at<=excluded.fetched_at`,
        )
        .bind(
          ...prefix,
          crypto.randomUUID(),
          now,
          now + 21600000,
          JSON.stringify(views.detail[1].parse(items)),
        )
        .run();
    },
    async lookup<V extends keyof typeof views>(
      resource: string,
      view: V,
      params: string,
    ) {
      if (!Object.hasOwn(views, view)) throw Error("UNCACHEABLE");
      const [ttl, schema] = views[view],
        args = [...prefix, resource, view, params],
        now = Date.now(),
        version = crypto.randomUUID();
      const hit = await db
        .prepare(
          "SELECT value_json,fetched_at FROM netease_cache WHERE " +
            key +
            " AND expires_at>? AND fetched_at>0",
        )
        .bind(...args, now)
        .first<{ value_json: string; fetched_at: number }>();
      if (hit)
        return {
          hit: true as const,
          value: schema.parse(JSON.parse(hit.value_json)) as z.output<
            (typeof views)[V][1]
          >,
          fetched_at: hit.fetched_at,
        };
      await db
        .prepare(
          `INSERT INTO netease_cache VALUES(?,?,?,?,?,'null',?,0,?) ON CONFLICT DO UPDATE SET resource_version=excluded.resource_version,expires_at=excluded.expires_at,fetched_at=0,value_json='null' WHERE netease_cache.expires_at<=? OR netease_cache.fetched_at=0`,
        )
        .bind(...args, version, now + 60000, now)
        .run();
      return {
        hit: false as const,
        async fill(value: z.input<(typeof views)[V][1]>) {
          const fetched = Date.now();
          return (
            (
              await db
                .prepare(
                  "UPDATE netease_cache SET value_json=?,fetched_at=?,expires_at=? WHERE " +
                    key +
                    " AND resource_version=? AND fetched_at=0 AND expires_at>?",
                )
                .bind(
                  JSON.stringify(schema.parse(value)),
                  fetched,
                  fetched + ttl * 1000,
                  ...args,
                  version,
                  fetched,
                )
                .run()
            ).meta.changes === 1
          );
        },
      };
    },
    invalidate: (resource: string) =>
      db
        .prepare(
          "DELETE FROM netease_cache WHERE lane=? AND binding_epoch=? AND resource=?",
        )
        .bind(...prefix, resource)
        .run(),
  };
}
export const cleanCache = (db: D1Database) =>
  db
    .prepare("DELETE FROM netease_cache WHERE expires_at<=?")
    .bind(Date.now())
    .run();
