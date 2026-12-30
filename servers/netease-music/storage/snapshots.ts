import { sql } from "../../../shared/d1";
import { MusicError } from "../errors";
import { createHash } from "node:crypto";
import { z } from "zod";
const ids = z
  .array(z.string().regex(/^\d{1,24}$/))
  .refine((a) => new Set(a).size === a.length);
const fingerprint = (a: string[]) =>
  createHash("sha256")
    .update(JSON.stringify(ids.parse(a)))
    .digest("hex");
const cutoff = () => Date.now() - 14 * 86400000;
const trim = (db: D1Database) =>
  db
    .prepare(
      "DELETE FROM netease_playlist_snapshots WHERE created_at<? OR rowid IN (SELECT rowid FROM netease_playlist_snapshots ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 30)",
    )
    .bind(cutoff());
export const cleanSnapshots = (db: D1Database) => trim(db).run();
type Action = "add" | "remove" | "reorder" | "undo";
type Summary = {
  snapshot_id: string;
  playlist_id: string;
  action: Action;
  track_count: number;
  created_at: number;
};
export function snapshotStore(db: D1Database, epoch: number) {
  const table = sql`netease_playlist_snapshots`;
  const where = (playlist: string, id: string, since: number) =>
    sql`binding_epoch=${epoch} AND playlist_id=${playlist} AND snapshot_id=${id} AND created_at>=${since}`;
  // Include every status so a later edit cannot expose an older matching fingerprint.
  const latest = (playlist: string) =>
    sql`rowid=(SELECT max(rowid) FROM ${table} WHERE binding_epoch=${epoch} AND playlist_id=${playlist})`;
  const beforeDeadline = (deadline: number) =>
    sql`CAST(unixepoch('subsec')*1000 AS INTEGER) < ${deadline}`;
  async function save(
    playlist: string,
    action: Action,
    before: string[],
    after: string[],
    original: string | null,
  ) {
    const id = crypto.randomUUID();
    const insert =
      sql`INSERT INTO ${table} VALUES(${id},${epoch},${playlist},${action},${JSON.stringify(ids.parse(before))},${fingerprint(after)},${original},'pending',${before.length},${Date.now()})`.prepare(
        db,
      );
    // Keep the source of an undo until its result can be checked, even at the retention limit.
    const prune = original
      ? sql`DELETE FROM ${table} WHERE created_at<${cutoff()} OR rowid IN (SELECT rowid FROM ${table} WHERE snapshot_id!=${original} ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 29)`.prepare(
          db,
        )
      : trim(db);
    await db.batch([insert, prune]);
    return id;
  }
  return {
    async prepare(
      playlist: string,
      action: Exclude<Action, "undo">,
      before: string[],
      after: string[],
    ) {
      return save(playlist, action, before, after, null);
    },
    async discard(playlist: string, deadline: number) {
      await sql`DELETE FROM ${table} WHERE binding_epoch=${epoch} AND playlist_id=${playlist} AND ${beforeDeadline(deadline)}`
        .prepare(db)
        .run();
    },
    async pending(playlist: string) {
      return sql`SELECT snapshot_id,expected_after_fingerprint FROM ${table} WHERE ${latest(playlist)} AND status='pending' AND created_at>=${cutoff()}`
        .prepare(db)
        .first<{ snapshot_id: string; expected_after_fingerprint: string }>();
    },
    async confirm(
      playlist: string,
      id: string,
      actual: string[],
      deadline: number,
    ) {
      const hash = fingerprint(actual),
        since = cutoff();
      const ready =
        sql`UPDATE ${table} SET status='ready' WHERE ${where(playlist, id, since)} AND status='pending' AND expected_after_fingerprint=${hash} AND ${latest(playlist)} AND ${beforeDeadline(deadline)} AND
 (undo_of IS NULL OR EXISTS(SELECT 1 FROM ${table} original WHERE original.snapshot_id=${table}.undo_of AND original.binding_epoch=${epoch} AND original.playlist_id=${playlist} AND original.status='ready' AND original.created_at>=${since}))`.prepare(
          db,
        );
      const consume =
        sql`UPDATE ${table} SET status='consumed' WHERE changes()=1 AND status='ready' AND snapshot_id=(SELECT undo_of FROM ${table} WHERE ${where(playlist, id, since)} AND status='ready' AND expected_after_fingerprint=${hash})`.prepare(
          db,
        );
      const [result] = await db.batch([ready, consume]);
      return result?.meta.changes === 1;
    },
    async reconcile(
      playlist: string,
      pending: { snapshot_id: string; expected_after_fingerprint: string },
      actual: string[],
      deadline: number,
    ) {
      if (fingerprint(actual) === pending.expected_after_fingerprint)
        return this.confirm(playlist, pending.snapshot_id, actual, deadline);
      await sql`UPDATE ${table} SET status='rejected' WHERE ${where(playlist, pending.snapshot_id, cutoff())} AND status='pending' AND ${latest(playlist)} AND ${beforeDeadline(deadline)}`
        .prepare(db)
        .run();
      return false;
    },
    async list() {
      return (
        await sql`SELECT snapshot_id,playlist_id,action,track_count,created_at FROM ${table} WHERE binding_epoch=${epoch} AND created_at>=${cutoff()} AND status='ready' ORDER BY created_at DESC,rowid DESC LIMIT 30`
          .prepare(db)
          .all<Summary>()
      ).results;
    },
    async undo(playlist: string, id: string, current: string[]) {
      const row =
        await sql`SELECT before_track_ids_json,expected_after_fingerprint FROM ${table} WHERE ${where(playlist, id, cutoff())} AND status='ready'`
          .prepare(db)
          .first<{
            before_track_ids_json: string;
            expected_after_fingerprint: string;
          }>();
      if (!row || fingerprint(current) !== row.expected_after_fingerprint)
        throw new MusicError("SNAPSHOT_CONFLICT");
      const target = ids.parse(JSON.parse(row.before_track_ids_json)),
        old = new Set(target),
        now = new Set(current);
      const remove = current.filter((x) => !old.has(x)),
        add = target.filter((x) => !now.has(x));
      const remaining = current.filter((x) => old.has(x));
      const before = current.slice();
      return {
        add,
        remove,
        target,
        prepare: () => save(playlist, "undo", before, target, id),
        reorder: add.length > 0 || remaining.some((x, i) => x !== target[i]),
      };
    },
  };
}
