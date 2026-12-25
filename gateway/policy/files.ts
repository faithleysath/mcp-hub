import type { Env } from "../env";
import { policy } from "../../shared/policy";
import { start } from "../usage";
import { Fault } from "../../shared/failure";

import { sha256Hex } from "../../shared/crypto";
import { sign } from "./sign";
import { file, upload } from "../../shared/files";
import type { z } from "zod";
export function internal(env: Env): Env {
  return env.trace
    ? env
    : {
        ...env,
        trace: { trace_id: crypto.randomUUID(), call_id: crypto.randomUUID() },
      };
}
export function hasBucket(env: Env) {
  return !!env.FILES;
}
export async function measured<T>(
  env: Env,
  op: "class_a" | "class_b" | "write_bytes" | "delete",
  fn: () => Promise<T>,
  units = 1,
) {
  const finish = await start(
    internal(env),
    "r2",
    op,
    op === "write_bytes" ? "bytes" : "ops",
  );
  let result: T;
  try {
    result = await fn();
  } catch (e) {
    await finish("failed");
    throw e;
  }
  await finish("ok", {
    units,
    usd:
      op === "write_bytes" || op === "delete"
        ? 0
        : (units * (op === "class_a" ? 4.5 : 0.36)) / 1e6,
  });
  return result;
}
export function storage(db: D1Database) {
  return db
    .prepare(
      "SELECT count(*) file_count,coalesce(sum(max_bytes),0) used_bytes,10737418240 max_bytes,2000 max_files FROM files",
    )
    .first();
}
export type Row = z.output<typeof file> & {
  id: string;
  object_key: string;
  state: string;
  max_bytes: number;
  etag: string;
  upload_until: number;
};
export const meta = (r: Row) =>
  file.parse({
    file_id: r.id,
    name: r.name,
    mime_type: r.mime_type,
    kind: r.kind,
    source_service: r.source_service,
    size_bytes: r.size_bytes,
    created_at: r.created_at,
    expires_at: r.expires_at,
  });
export async function ready(env: Env, id: string) {
  const row = await env.DB.prepare(
    "SELECT * FROM files WHERE id=? AND state='ready' AND expires_at>?",
  )
    .bind(id, Date.now())
    .first<Row>();
  if (!row) throw new Fault("NOT_FOUND");
  return row;
}
export async function reserve(
  env: Env,
  input: unknown,
  source: string,
  signed: boolean,
) {
  const a = upload.parse(input),
    now = signed ? Math.floor(Date.now() / 1000) * 1000 : Date.now(),
    expires = now + (a.ttl_sec ?? policy.file_ttl_sec) * 1000,
    id = crypto.randomUUID(),
    key =
      "f/" +
      new Date(now).toISOString().slice(0, 7) +
      "/" +
      crypto.randomUUID();
  const prefix = a.mime_type.split("/")[0],
    kind = ["audio", "video", "text", "image"].includes(prefix)
      ? prefix
      : a.mime_type === "application/json"
        ? "text"
        : "binary";
  const row = await env.DB.prepare(
    "INSERT INTO files(id,object_key,name,mime_type,kind,source_service,state,max_bytes,created_at,expires_at,upload_until) SELECT ?,?,?,?,?,?,'pending',?,?,?,? WHERE (SELECT COALESCE(SUM(max_bytes),0) FROM files)+?<=? AND (SELECT COUNT(*) FROM files)<? RETURNING *",
  )
    .bind(
      id,
      key,
      a.name,
      a.mime_type,
      kind,
      source,
      a.size_bytes,
      now,
      expires,
      signed ? Math.min(now + 300000, expires) : 0,
      a.size_bytes,
      10 * 1024 ** 3,
      2000,
    )
    .first<Row>();
  if (!row) throw new Fault("LIMIT_EXCEEDED");
  return row;
}
export async function prepareUpload(
  env: Env,
  input: z.output<typeof upload>,
  source = "files",
) {
  if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY)
    throw new Fault("MAINTENANCE");
  const row = await reserve(env, input, source, true);
  const url = await sign(env, row.object_key, {
    mime: row.mime_type,
    created: row.created_at,
    until: row.upload_until,
    size: source === "files" ? row.max_bytes : undefined,
  });
  return {
    file_id: row.id,
    upload_url: url,
    expires_at: row.upload_until,
  };
}
export async function complete(
  env: Env,
  id: string,
  expected?: number,
  signal?: AbortSignal,
) {
  const row = await env.DB.prepare(
    "SELECT * FROM files WHERE id=? AND state IN ('ready','pending') AND expires_at>?",
  )
    .bind(id, Date.now())
    .first<Row>();
  if (!row) throw new Fault("NOT_FOUND");
  if (row.state === "ready") return { file: meta(row), changed: false };
  if (row.upload_until && row.upload_until <= Date.now())
    throw new Fault("NOT_FOUND");
  const obj = await measured(env, "class_b", () =>
    env.FILES.head(row.object_key),
  );
  if (
    !obj ||
    !obj.etag ||
    obj.size < 1 ||
    obj.size > row.max_bytes ||
    (expected !== undefined && expected !== obj.size)
  )
    throw new Fault("INVALID_RESPONSE");
  const now = Date.now();
  signal?.throwIfAborted();
  const updated = await env.DB.prepare(
    "UPDATE files SET state='ready',size_bytes=?,max_bytes=?,etag=? WHERE id=? AND state='pending' AND expires_at>? AND (upload_until=0 OR upload_until>?) RETURNING *",
  )
    .bind(obj.size, obj.size, obj.etag, id, now, now)
    .first<Row>();
  if (updated) {
    if (row.upload_until) await measured(env, "class_a", async () => true);
    await measured(env, "write_bytes", async () => true, obj.size);
  }
  return { file: meta(updated ?? (await ready(env, id))), changed: !!updated };
}
export async function put(
  env: Env,
  name: string,
  mime: string,
  body: Uint8Array<ArrayBuffer> | ReadableStream,
  size: number,
  ttl: number,
  source: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const row = await reserve(
    env,
    { name, mime_type: mime, size_bytes: size, ttl_sec: ttl },
    source,
    false,
  );
  signal.throwIfAborted();
  await measured(env, "class_a", () => {
    signal.throwIfAborted();
    return env.FILES.put(row.object_key, body, {
      httpMetadata: { contentType: mime },
      onlyIf: { etagDoesNotMatch: "*" },
    });
  });
  return (await complete(env, row.id, size, signal)).file;
}
export function getObject(env: Env, row: Row, range?: R2Range) {
  return measured(env, "class_b", () =>
    env.FILES.get(row.object_key, { range, onlyIf: { etagMatches: row.etag } }),
  );
}
export async function readBytes(env: Env, row: Row, max: number) {
  if (row.size_bytes > max) throw new Fault("LIMIT_EXCEEDED");
  const obj = await getObject(env, row);
  if (!obj || !("body" in obj)) throw new Fault("NOT_FOUND");
  return new Uint8Array(await obj.arrayBuffer());
}
export const downloadOrigin = (env: Env) =>
  env.DOWNLOAD_ORIGIN ?? "https://dl.isok.dev";
export async function issue(
  env: Env,
  id: string,
  ttl: number,
  name?: string,
  signal?: AbortSignal,
) {
  const token = btoa(
      String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", ""),
    hash = await sha256Hex(token),
    now = Date.now();
  signal?.throwIfAborted();
  const row = await env.DB.prepare(
    "INSERT INTO file_links(id,file_id,token_hash,filename,created_at,expires_at) SELECT ?,id,?,coalesce(?,name),?,min(?,expires_at) FROM files WHERE id=? AND state='ready' AND expires_at>? RETURNING id link_id,filename,created_at,expires_at",
  )
    .bind(
      crypto.randomUUID(),
      hash,
      name ?? null,
      now,
      now + ttl * 1000,
      id,
      now,
    )
    .first();
  if (!row) throw new Fault("NOT_FOUND");
  return { ...row, url: downloadOrigin(env) + "/d/" + token };
}
export async function remove(env: Env, id: string, expired = false) {
  const now = Date.now();
  const row = await env.DB.prepare(
    "UPDATE files SET state='deleting' WHERE id=? AND (state='deleting' OR (state='ready' AND (?=0 OR expires_at<=?)) OR (state='pending' AND upload_until<? AND created_at<?)) RETURNING *",
  )
    .bind(id, Number(expired), now, now, now - 600000)
    .first<Row>();
  if (!row) return false;
  await measured(env, "delete", () => env.FILES.delete(row.object_key));
  // Keep a tombstone until a previously issued PUT can no longer recreate the object.
  if (row.upload_until <= now)
    await env.DB.prepare("DELETE FROM files WHERE id=? AND state='deleting'")
      .bind(id)
      .run();
  return true;
}
export async function cleanFiles(env: Env) {
  const now = Date.now();
  await env.DB.prepare(
    "DELETE FROM file_links WHERE id IN (SELECT id FROM file_links WHERE expires_at<? OR revoked_at<? LIMIT 2000)",
  )
    .bind(now - 86400000, now - 86400000)
    .run();
  const job = internal(env);
  let cursor = "";
  // Each file needs up to four D1 operations and one R2 delete.
  for (let batch = 0; batch < 4; batch++) {
    const rows = await env.DB.prepare(
      "SELECT id FROM files WHERE id>? AND upload_until<? AND (state='deleting' OR (state='ready' AND expires_at<=?) OR (state='pending' AND created_at<?)) ORDER BY id LIMIT 45",
    )
      .bind(cursor, now, now, now - 600000)
      .all<{ id: string }>();
    for (const { id } of rows.results) {
      if (Date.now() - now >= 60000) return;
      cursor = id;
      try {
        await remove(job, id, true);
      } catch {
        console.error("Expired file cleanup failed");
      }
    }
    if (rows.results.length < 45) break;
  }
}
