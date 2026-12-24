import type { Env } from "../../gateway/env";
export function audioFixture(DB: D1Database) {
  const file_id = crypto.randomUUID();
  void DB.prepare(
    "INSERT INTO files VALUES(?,?,'voice.mp3','audio/mpeg','audio','files','ready',1,1,'etag',0,?,0)",
  )
    .bind(file_id, "f/2026-12/" + file_id, Date.now() + 120000)
    .run();
  return {
    DB,
    file_id,
    FILES: {},
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "fixture",
    R2_SECRET_ACCESS_KEY: "fixture",
    ELEVENLABS_API_KEY: "fixture",
    BILIBILI_ORIGIN_KEY: "fixture",
  } as unknown as Env & { file_id: string };
}
