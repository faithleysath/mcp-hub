import { sql, selectByIds } from "../../../shared/d1";
import { z } from "zod";
import { card, lyrics } from "../cards";
const versionPrefix = "4:";
const track = z.object({
  id: card.shape.id,
  added_at: z.int().nullable().optional(),
});
const views = {
  tracks: [300, z.array(track)],
  detail: [21600, z.array(card)],
  lyrics: [86400, z.strictObject({ lyrics, truncated: z.boolean() })],
  daily: [120, z.array(card)],
} as const;
type Scope =
  { lane: "anon"; binding_epoch: 0 } | { lane: "user"; binding_epoch: number };
export function musicCache(db: D1Database, scope: Scope) {
  return {
    async cards(ids: string[]) {
      const rows = await selectByIds<{
        value_json: string;
        fetched_at: number;
      }>(db, ids, {
        before: sql`SELECT value_json,fetched_at FROM netease_cache WHERE lane=${scope.lane} AND binding_epoch=${scope.binding_epoch} AND view='detail' AND params=${versionPrefix} AND expires_at>${Date.now()} AND resource`,
      });
      return rows.map((row) => ({
        item: card.parse(JSON.parse(row.value_json)[0]),
        at: row.fetched_at,
      }));
    },
    async storeCards(items: z.input<typeof card>[]) {
      if (!items.length) return;
      const now = Date.now();
      await sql`INSERT INTO netease_cache SELECT ${scope.lane},${scope.binding_epoch},json_extract(value,'$.id'),'detail',${versionPrefix},json_array(json(value)),${crypto.randomUUID()},${now},${now + 21600000} FROM json_each(${JSON.stringify(views.detail[1].parse(items))}) WHERE true ON CONFLICT DO UPDATE SET value_json=excluded.value_json,resource_version=excluded.resource_version,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at WHERE netease_cache.fetched_at<=excluded.fetched_at`
        .prepare(db)
        .run();
    },
    async lookup<V extends keyof typeof views>(
      resource: string,
      view: V,
      params: string,
    ) {
      if (!Object.hasOwn(views, view)) throw Error("UNCACHEABLE");
      const [ttl, schema] = views[view],
        key = sql`lane=${scope.lane} AND binding_epoch=${scope.binding_epoch} AND resource=${resource} AND view=${view} AND params=${versionPrefix + params}`,
        now = Date.now(),
        version = crypto.randomUUID();
      const hit =
        await sql`SELECT value_json,fetched_at FROM netease_cache WHERE ${key} AND expires_at>${now} AND fetched_at>0`
          .prepare(db)
          .first<{ value_json: string; fetched_at: number }>();
      if (hit)
        return {
          hit: true as const,
          value: schema.parse(JSON.parse(hit.value_json)) as z.output<
            (typeof views)[V][1]
          >,
          fetched_at: hit.fetched_at,
        };
      await sql`INSERT INTO netease_cache VALUES(${scope.lane},${scope.binding_epoch},${resource},${view},${versionPrefix + params},'null',${version},0,${now + 60000}) ON CONFLICT DO UPDATE SET resource_version=excluded.resource_version,expires_at=excluded.expires_at,fetched_at=0,value_json='null' WHERE netease_cache.expires_at<=${now} OR netease_cache.fetched_at=0`
        .prepare(db)
        .run();
      return {
        hit: false as const,
        async fill(value: z.input<(typeof views)[V][1]>) {
          const fetched = Date.now();
          return (
            (
              await sql`UPDATE netease_cache SET value_json=${JSON.stringify(schema.parse(value))},fetched_at=${fetched},expires_at=${fetched + ttl * 1000} WHERE ${key} AND resource_version=${version} AND fetched_at=0 AND expires_at>${fetched}`
                .prepare(db)
                .run()
            ).meta.changes === 1
          );
        },
      };
    },
    invalidate: (resource: string) =>
      sql`DELETE FROM netease_cache WHERE lane=${scope.lane} AND binding_epoch=${scope.binding_epoch} AND resource=${resource}`
        .prepare(db)
        .run(),
  };
}
export const cleanCache = (db: D1Database) =>
  db
    .prepare("DELETE FROM netease_cache WHERE expires_at<=?")
    .bind(Date.now())
    .run();
