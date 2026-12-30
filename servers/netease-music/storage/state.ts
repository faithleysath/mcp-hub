import { sql } from "../../../shared/d1";
import { randomBytes } from "node:crypto";
export function stateStore(db: D1Database) {
  return {
    async device() {
      await sql`INSERT OR IGNORE INTO netease_app_state(id,device_id,s_device_id,updated_at) VALUES(1,${randomBytes(16).toString("hex").toUpperCase()},${crypto.randomUUID()},${Date.now()})`
        .prepare(db)
        .run();
      const row = await db
        .prepare(
          "SELECT device_id AS deviceId,s_device_id AS sDeviceId FROM netease_app_state WHERE id=1",
        )
        .first<{ deviceId: string; sDeviceId: string }>();
      if (!row) throw Error("DEVICE_UNAVAILABLE");
      return row;
    },
    summary: (epoch: number) =>
      db
        .prepare(
          "SELECT vip_type,liked_playlist_id FROM netease_app_state WHERE id=1 AND binding_epoch=?",
        )
        .bind(epoch)
        .first<{ vip_type: number | null; liked_playlist_id: string | null }>(),
    project: (epoch: number, vip: number | null, liked: string | null) =>
      sql`UPDATE netease_app_state SET binding_epoch=${epoch},vip_type=${vip},liked_playlist_id=${liked},updated_at=${Date.now()} WHERE id=1 AND coalesce(binding_epoch,0)<=${epoch}`
        .prepare(db)
        .run(),
  };
}
