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
  const table = "netease_playlist_snapshots";
  const where =
    "binding_epoch=? AND playlist_id=? AND snapshot_id=? AND created_at>=?";
  // Include every status so a later edit cannot expose an older matching fingerprint.
  const latest = `rowid=(SELECT max(rowid) FROM ${table} WHERE binding_epoch=? AND playlist_id=?)`;
  const beforeDeadline = "CAST(unixepoch('subsec')*1000 AS INTEGER) < ?";
  async function save(
    playlist: string,
    action: Action,
    before: string[],
    after: string[],
    original: string | null,
  ) {
    const id = crypto.randomUUID();
    const insert = db
      .prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?,'pending',?,?)`)
      .bind(
        id,
        epoch,
        playlist,
        action,
        JSON.stringify(ids.parse(before)),
        fingerprint(after),
        original,
        before.length,
        Date.now(),
      );
    // Keep the source of an undo until its result can be checked, even at the retention limit.
    const prune = original
      ? db
          .prepare(
            `DELETE FROM ${table} WHERE created_at<? OR rowid IN (SELECT rowid FROM ${table} WHERE snapshot_id!=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 29)`,
          )
          .bind(cutoff(), original)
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
      await db
        .prepare(
          `DELETE FROM ${table} WHERE binding_epoch=? AND playlist_id=? AND ${beforeDeadline}`,
        )
        .bind(epoch, playlist, deadline)
        .run();
    },
    async pending(playlist: string) {
      return db
        .prepare(
          `SELECT snapshot_id,expected_after_fingerprint FROM ${table} WHERE ${latest} AND status='pending' AND created_at>=?`,
        )
        .bind(epoch, playlist, cutoff())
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
      const ready = db
        .prepare(
          `UPDATE ${table} SET status='ready' WHERE ${where} AND status='pending' AND expected_after_fingerprint=? AND ${latest} AND ${beforeDeadline} AND
 (undo_of IS NULL OR EXISTS(SELECT 1 FROM ${table} original WHERE original.snapshot_id=${table}.undo_of AND original.binding_epoch=? AND original.playlist_id=? AND original.status='ready' AND original.created_at>=?))`,
        )
        .bind(
          epoch,
          playlist,
          id,
          since,
          hash,
          epoch,
          playlist,
          deadline,
          epoch,
          playlist,
          since,
        );
      const consume = db
        .prepare(
          `UPDATE ${table} SET status='consumed' WHERE changes()=1 AND status='ready' AND snapshot_id=(SELECT undo_of FROM ${table} WHERE ${where} AND status='ready' AND expected_after_fingerprint=?)`,
        )
        .bind(epoch, playlist, id, since, hash);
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
      await db
        .prepare(
          `UPDATE ${table} SET status='rejected' WHERE ${where} AND status='pending' AND ${latest} AND ${beforeDeadline}`,
        )
        .bind(
          epoch,
          playlist,
          pending.snapshot_id,
          cutoff(),
          epoch,
          playlist,
          deadline,
        )
        .run();
      return false;
    },
    async list() {
      return (
        await db
          .prepare(
            `SELECT snapshot_id,playlist_id,action,track_count,created_at FROM ${table} WHERE binding_epoch=? AND created_at>=? AND status='ready' ORDER BY created_at DESC,rowid DESC LIMIT 30`,
          )
          .bind(epoch, cutoff())
          .all<Summary>()
      ).results;
    },
    async undo(playlist: string, id: string, current: string[]) {
      const row = await db
        .prepare(
          `SELECT before_track_ids_json,expected_after_fingerprint FROM ${table} WHERE ${where} AND status='ready'`,
        )
        .bind(epoch, playlist, id, cutoff())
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
