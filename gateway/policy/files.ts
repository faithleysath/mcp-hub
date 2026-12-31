import { sql } from "../../shared/d1";
import type { Env } from "../env";
import { policy } from "../../shared/policy";
import { start } from "../usage";
import {
  publicUrl,
  publicBody,
  fileDetails,
  type FetchInput,
} from "./fetch-file";
import { Fault, LocalRejection } from "../../shared/failure";

import { sha256Hex } from "../../shared/crypto";
import { sign, presignAvailable } from "./sign";
import type { ServiceSlug } from "../../shared/services";
import type { FilesPort, StagedImage } from "../../shared/files-port";
import { guard } from "./dependencies";
import {
  fileObject,
  upload,
  classifyMime,
  imageMime,
  inferMime,
  limits,
} from "../../shared/files";
import type { z } from "zod";
import { traceId, callId } from "../observability/ids";
export function extendOverflowFiles(
  db: D1Database,
  report: string,
  now: number,
) {
  return sql`UPDATE files SET expires_at=expires_at+1209600000 WHERE state='ready' AND expires_at>${now} AND id IN (SELECT value FROM andon_reports,json_each(overflow_files_json) WHERE andon_reports.id=${report} AND occurrence_count=1)`.prepare(
    db,
  );
}
export function internal(env: Env): Env {
  return env.trace
    ? env
    : {
        ...env,
        trace: { trace_id: traceId(), call_id: callId() },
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
  const range =
    result && typeof result === "object" && "range" in result
      ? result.range
      : null;
  const size =
    range &&
    typeof range === "object" &&
    "length" in range &&
    typeof range.length === "number"
      ? range.length
      : op === "class_b" &&
          result &&
          typeof result === "object" &&
          "size" in result &&
          typeof result.size === "number"
        ? result.size
        : 0;
  await finish("ok", {
    ...(op === "class_b" ? { meta: { read_bytes: size } } : {}),
    units,
    usd:
      op === "write_bytes" || op === "delete"
        ? 0
        : (units * (op === "class_a" ? 4.5 : 0.36)) / 1e6,
  });
  return result;
}
export type Row = z.output<typeof fileObject> & {
  id: string;
  object_key: string;
  state: string;
  max_bytes: number;
  upload_until: number;
};
export const meta = (r: Row) =>
  fileObject.parse({
    file_id: r.id,
    name: r.name,
    mime_type: r.mime_type,
    kind: r.kind,
    source_service: r.source_service,
    size_bytes: r.size_bytes,
    etag: r.etag,
    created_at: r.created_at,
    expires_at: r.expires_at,
  });
export async function ready(env: Env, id: string) {
  const row =
    await sql`SELECT * FROM files WHERE id=${id} AND state='ready' AND expires_at>${Date.now()}`
      .prepare(env.DB)
      .first<Row>();
  if (!row) throw new Fault("NOT_FOUND");
  return row;
}
const maxBytes = 10 * 1024 ** 3,
  maxFiles = 2000;
function shortId(prefix: "f_" | "l_") {
  const bytes = new Uint8Array(16);
  let suffix = "";
  for (;;) {
    for (const byte of crypto.getRandomValues(bytes)) {
      // Each base36 digit has exactly seven representatives below 252.
      if (byte >= 252) continue;
      suffix += (byte % 36).toString(36);
      if (suffix.length === 12) return prefix + suffix;
    }
  }
}

export async function reserve(
  env: Env,
  input: unknown,
  source: ServiceSlug,
  signed: boolean,
) {
  const a = upload.parse(input),
    now = signed ? Math.floor(Date.now() / 1000) * 1000 : Date.now(),
    expires = now + (a.ttl_sec ?? policy.file_ttl_sec) * 1000,
    id = shortId("f_"),
    key =
      "f/" +
      new Date(now).toISOString().slice(0, 7) +
      "/" +
      crypto.randomUUID();
  const kind = classifyMime(a.mime_type);
  const row =
    await sql`INSERT INTO files(id,object_key,name,mime_type,kind,source_service,state,max_bytes,created_at,expires_at,upload_until) SELECT ${id},${key},${a.name},${a.mime_type},${kind},${source},'pending',${a.size_bytes},${now},${expires},${signed ? Math.min(now + 900000, expires) : 0} WHERE (SELECT COALESCE(SUM(max_bytes),0) FROM files)+${a.size_bytes}<=${maxBytes} AND (SELECT COUNT(*) FROM files)<${maxFiles} RETURNING *`
      .prepare(env.DB)
      .first<Row>();
  if (!row) throw new LocalRejection("LIMIT_EXCEEDED");
  return row;
}
let activeFetches = 0;
const partSize = 5 * 1024 * 1024;
export async function fetchFile(
  env: Env,
  input: FetchInput,
  parent: AbortSignal,
) {
  guardFiles(env);
  const download = downloadOrigin(env);
  const url = publicUrl(input.url, download);
  if (activeFetches >= 2) throw new LocalRejection("BUSY");
  const signal = AbortSignal.any([parent, AbortSignal.timeout(30000)]);
  signal.throwIfAborted();
  activeFetches++;
  try {
    const now = Date.now(),
      key =
        "f/" +
        new Date(now).toISOString().slice(0, 7) +
        "/" +
        crypto.randomUUID();
    const row =
      await sql`INSERT INTO files(id,object_key,name,mime_type,kind,source_service,state,max_bytes,created_at,expires_at,upload_until) SELECT ${shortId("f_")},${key},'download.bin','application/octet-stream','binary','files','pending',min(${limits.fetch_max_bytes},${maxBytes}-used),${now},${now + (input.ttl_sec ?? policy.file_ttl_sec) * 1000},0 FROM (SELECT coalesce(sum(max_bytes),0) AS used,count(*) AS slots FROM files) WHERE used<${maxBytes} AND slots<${maxFiles} RETURNING *`
        .prepare(env.DB)
        .first<Row>();
    if (!row) throw new LocalRejection("LIMIT_EXCEEDED");
    return await ingest(env, row, input, url, download, signal);
  } catch (e) {
    if (signal.aborted)
      throw new Fault(parent.aborted ? "INTERRUPTED" : "TIMEOUT");
    throw e instanceof Fault ? e : new Fault("REQUEST_FAILED");
  } finally {
    activeFetches--;
  }
}
async function ingest(
  env: Env,
  row: Row,
  input: FetchInput,
  url: URL,
  download: string,
  signal: AbortSignal,
) {
  const key = row.object_key;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let multipart: R2MultipartUpload | undefined;
  let committing = false;
  const cancel = () => {
    void reader?.cancel().catch(() => {});
  };
  try {
    const remote = await publicBody(url, download, signal);
    reader = remote.reader;
    signal.addEventListener("abort", cancel, { once: true });
    const header = remote.headers.get("content-length");
    if (header !== null && !/^\d+$/.test(header))
      throw new Fault("INVALID_RESPONSE");
    if (Number(header) > row.max_bytes) throw new Fault("LIMIT_EXCEEDED");
    const buffer = new Uint8Array(partSize);
    let used = 0,
      total = 0;
    const parts: R2UploadedPart[] = [];
    let details: ReturnType<typeof fileDetails> | undefined;
    function metadata() {
      details ??= fileDetails(input, remote.headers, buffer.subarray(0, used));
      return { httpMetadata: { contentType: details.type } };
    }
    const write = <T>(fn: () => Promise<T>) =>
      measured(env, "class_a", () => {
        signal.throwIfAborted();
        return fn();
      });
    async function flush() {
      if (!multipart) {
        const options = metadata();
        multipart = await write(() =>
          env.FILES.createMultipartUpload(key, options),
        );
      }
      parts.push(
        await write(() =>
          multipart!.uploadPart(parts.length + 1, buffer.subarray(0, used)),
        ),
      );
      used = 0;
    }
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      total += value.length;
      if (total > row.max_bytes) throw new Fault("LIMIT_EXCEEDED");
      for (let offset = 0; offset < value.length;) {
        if (used === partSize) await flush();
        const count = Math.min(partSize - used, value.length - offset);
        buffer.set(value.subarray(offset, offset + count), used);
        used += count;
        offset += count;
      }
    }
    if (!total || (header !== null && Number(header) !== total))
      throw new Fault("INVALID_RESPONSE");
    const options = metadata();
    if (multipart) await flush();
    signal.throwIfAborted();
    // A lost final acknowledgement can leave a late object. Keep its key for Cron.
    const obj = await write(() => {
      committing = true;
      return multipart
        ? multipart.complete(parts)
        : env.FILES.put(key, buffer.subarray(0, used), {
            ...options,
            onlyIf: { etagDoesNotMatch: "*" },
          });
    });
    committing = false;
    multipart = undefined;
    if (!obj?.etag || obj.size !== total) throw new Fault("INVALID_RESPONSE");
    await measured(env, "write_bytes", async () => true, total);
    signal.throwIfAborted();
    const { name, type } = details!;
    const ready =
      await sql`UPDATE files SET name=${name},mime_type=${type},kind=${classifyMime(type)},etag=${obj.etag},size_bytes=${total},max_bytes=${total},state='ready' WHERE id=${row.id} AND object_key=${key} AND state='pending' AND upload_until=0 AND expires_at>${Date.now()} AND max_bytes>=${total} RETURNING *`
        .prepare(env.DB)
        .first<Row>();
    if (!ready) throw new Fault("INVALID_RESPONSE");
    signal.throwIfAborted();
    return { file: meta(ready) };
  } catch (e) {
    cancel();
    await multipart?.abort().catch(() => {});
    if (!committing) {
      try {
        const claimed =
          await sql`UPDATE files SET state='deleting' WHERE id=${row.id} AND object_key=${key} AND state='pending' AND upload_until=0 RETURNING *`
            .prepare(env.DB)
            .first<Row>();
        if (claimed) await purge(env, [claimed], Date.now());
      } catch {
        console.error("File cleanup deferred");
      }
    }
    throw e;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
export async function prepareUpload(env: Env, input: z.output<typeof upload>) {
  if (!presignAvailable(env)) throw new LocalRejection("MAINTENANCE");
  const row = await reserve(env, input, "files", true);
  const url = await sign(env, row.object_key, {
    mime: row.mime_type,
    created: row.created_at,
    until: row.upload_until,
    size: row.max_bytes,
  });
  env.trace?.telemetry?.issued.add(url);
  return {
    file_id: row.id,
    upload: {
      method: "PUT" as const,
      url,
      headers: [
        { name: "Content-Type", value: row.mime_type },
        { name: "Content-Length", value: String(row.max_bytes) },
        { name: "If-None-Match", value: "*" },
      ],
      expires_at: row.upload_until,
    },
  };
}
export async function complete(
  env: Env,
  id: string,
  expected?: number,
  signal?: AbortSignal,
) {
  const row =
    await sql`SELECT * FROM files WHERE id=${id} AND state IN ('ready','pending') AND expires_at>${Date.now()}`
      .prepare(env.DB)
      .first<Row>();
  if (!row) throw new Fault("NOT_FOUND");
  if (row.state === "ready") return { file: meta(row), changed: false };
  if (
    (!row.upload_until && expected === undefined) ||
    (row.upload_until && row.upload_until <= Date.now())
  )
    throw new Fault("NOT_FOUND");
  const obj = await measured(env, "class_b", () =>
    env.FILES.head(row.object_key),
  );
  if (
    !obj ||
    !obj.etag ||
    obj.size < 1 ||
    obj.size !== row.max_bytes ||
    (expected !== undefined && expected !== obj.size)
  )
    throw new Fault("INVALID_RESPONSE");
  const now = Date.now();
  signal?.throwIfAborted();
  const updated =
    await sql`UPDATE files SET state='ready',size_bytes=${obj.size},max_bytes=${obj.size},etag=${obj.etag} WHERE id=${id} AND state='pending' AND expires_at>${now} AND (upload_until=0 OR upload_until>${now}) RETURNING *`
      .prepare(env.DB)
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
  source: ServiceSlug,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const row = await reserve(
    env,
    { name, mime_type: mime, size_bytes: size, ttl_sec: ttl },
    source,
    false,
  );
  try {
    await measured(env, "class_a", () => {
      signal.throwIfAborted();
      return env.FILES.put(row.object_key, body, {
        httpMetadata: { contentType: mime },
        onlyIf: { etagDoesNotMatch: "*" },
      });
    });
    return (await complete(env, row.id, size, signal)).file;
  } catch (error) {
    const pending = await env.DB.prepare(
      "DELETE FROM files WHERE id=? AND state='pending' AND upload_until=0 RETURNING id",
    )
      .bind(row.id)
      .first();
    if (pending) await discard(env, row.object_key);
    throw error;
  }
}
export function getObject(env: Env, row: Row, range?: R2Range) {
  return measured(env, "class_b", () =>
    env.FILES.get(row.object_key, {
      ...(range ? { range } : {}),
      onlyIf: { etagMatches: row.etag },
    }),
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
  const row =
    await sql`INSERT INTO file_links(id,file_id,token_hash,filename,created_at,expires_at) SELECT ${shortId("l_")},id,${hash},coalesce(${name ?? null},name),${now},min(${now + ttl * 1000},expires_at) FROM files WHERE id=${id} AND state='ready' AND expires_at>${now} RETURNING id link_id,filename,created_at,expires_at`
      .prepare(env.DB)
      .first<{
        link_id: string;
        filename: string;
        created_at: number;
        expires_at: number;
      }>();
  if (!row) throw new Fault("NOT_FOUND");
  env.trace?.telemetry?.issued.add(token);
  return { ...row, url: downloadOrigin(env) + "/d/" + token };
}
async function discard(env: Env, key: string) {
  await measured(env, "delete", () => env.FILES.delete(key)).catch(() =>
    console.error("File cleanup failed"),
  );
}
export function guardFiles(env: Env) {
  guard(hasBucket(env), policy, "files", "r2");
}
export function createFilesPort(
  env: Env,
  source: ServiceSlug,
  staged: StagedImage[],
  signal: AbortSignal,
): FilesPort {
  function check() {
    guardFiles(env);
    signal.throwIfAborted();
  }
  async function checked(
    id: string,
    opts?: Parameters<FilesPort["readBytes"]>[1],
  ) {
    check();
    const row = await ready(env, id);
    if (opts?.expectedKinds && !opts.expectedKinds.includes(row.kind))
      throw new Fault();
    if (row.size_bytes > (opts?.maxBytes ?? limits.max_file_bytes))
      throw new Fault("LIMIT_EXCEEDED");
    return row;
  }
  const save: FilesPort["save"] = async (a) => {
    check();
    const body =
      typeof a.body === "string" ? new TextEncoder().encode(a.body) : a.body;
    const size = body instanceof Uint8Array ? body.length : a.size_bytes;
    if (!size) throw new LocalRejection();
    return put(
      env,
      a.name,
      a.mime_type ?? inferMime(a.name, a.body),
      body,
      size,
      a.ttl_sec ?? policy.file_ttl_sec,
      source,
      signal,
    );
  };
  return {
    save,
    async saveImage(a) {
      check();
      const mime = imageMime(a.bytes);
      if (!mime || (a.mime_type !== undefined && a.mime_type !== mime))
        throw new Fault();
      const file = await save({
        name: a.name,
        mime_type: mime,
        body: a.bytes,
        ttl_sec: a.ttl_sec ?? policy.file_ttl_sec,
      });
      if (
        a.preview !== false &&
        a.bytes.length <= limits.image_preview_max_bytes
      )
        staged.push({ file_id: file.file_id, mime, bytes: a.bytes });
      return file;
    },
    async stat(id) {
      return meta(await checked(id));
    },
    async readBytes(id, opts) {
      const row = await checked(id, opts);
      return {
        file: meta(row),
        bytes: await readBytes(env, row, row.size_bytes),
      };
    },
    async openStream(id, opts) {
      const row = await checked(id, opts);
      const obj = await getObject(env, row, opts?.range);
      if (!obj || !("body" in obj)) throw new Fault("NOT_FOUND");
      return { file: meta(row), stream: obj.body };
    },
    async attachPreview(id) {
      const row = await checked(id, {
        expectedKinds: ["image"],
        maxBytes: limits.image_preview_max_bytes,
      });
      const bytes = await readBytes(env, row, limits.image_preview_max_bytes);
      const mime = imageMime(bytes);
      if (!mime || mime !== row.mime_type) throw new Fault();
      staged.push({ file_id: id, mime, bytes });
      return meta(row);
    },
  };
}
export async function fileStatus(env: Env) {
  const now = Date.now();
  const storage =
    await sql`SELECT coalesce(sum(max_bytes),0) used_bytes,count(*) total_slots_used,
 count(*) FILTER (WHERE state='ready' AND expires_at>${now}) ready_files,
 count(*) FILTER (WHERE state='pending') pending_files,
 count(*) FILTER (WHERE state='deleting') deleting_files,
 (SELECT count(*) FROM file_links l JOIN files f ON f.id=l.file_id WHERE l.revoked_at IS NULL AND l.expires_at>${now} AND f.expires_at>${now} AND f.state='ready') active_links FROM files`
      .prepare(env.DB)
      .first<{
        used_bytes: number;
        total_slots_used: number;
        ready_files: number;
        pending_files: number;
        deleting_files: number;
        active_links: number;
      }>();
  if (!storage) throw new Fault("INVALID_RESPONSE");
  const { results } = await env.DB.prepare(
    "SELECT source_service,count(*) file_count,sum(size_bytes) total_bytes FROM files WHERE state='ready' AND expires_at>? GROUP BY source_service",
  )
    .bind(now)
    .all<{
      source_service: ServiceSlug;
      file_count: number;
      total_bytes: number;
    }>();
  return {
    storage: {
      ...storage,
      max_bytes: maxBytes,
      available_bytes: maxBytes - storage.used_bytes,
      max_files: maxFiles,
    },
    limits: { ...limits, default_ttl_sec: policy.file_ttl_sec },
    presign_available: presignAvailable(env),
    by_service: results,
  };
}
export async function updateFile(
  env: Env,
  a: {
    file_id: string;
    name?: string | undefined;
    mime_type?: string | undefined;
    ttl_sec?: number | undefined;
    append_text?: string | undefined;
  },
  signal: AbortSignal,
) {
  const row = await ready(env, a.file_id);
  const expires = a.ttl_sec
    ? Math.max(row.expires_at, Date.now() + a.ttl_sec * 1000)
    : row.expires_at;
  if (expires > row.created_at + limits.max_ttl_sec * 1000)
    throw new LocalRejection("LIMIT_EXCEEDED");
  const mime = a.mime_type ?? row.mime_type,
    kind = classifyMime(mime);
  let key = row.object_key,
    size = row.size_bytes,
    etag = row.etag;
  let updated: Row | null = null;
  try {
    if (a.append_text !== undefined) {
      if (row.kind !== "text" || kind !== "text") throw new LocalRejection();
      const extra = new TextEncoder().encode(a.append_text);
      size += extra.length;
      if (
        extra.length > limits.put_utf8_max_bytes ||
        size > limits.append_max_bytes
      )
        throw new LocalRejection("LIMIT_EXCEEDED");
      const bytes = new Uint8Array(size);
      bytes.set(await readBytes(env, row, limits.append_max_bytes));
      bytes.set(extra, row.size_bytes);
      signal.throwIfAborted();
      // Keep the original signed key identifiable until its PUT window closes.
      key = row.object_key.split(".")[0] + "." + crypto.randomUUID();
      const obj = await measured(env, "class_a", () =>
        env.FILES.put(key, bytes, {
          httpMetadata: { contentType: mime },
          onlyIf: { etagDoesNotMatch: "*" },
        }),
      );
      if (!obj?.etag || obj.size !== size) throw new Fault("INVALID_RESPONSE");
      etag = obj.etag;
      await measured(env, "write_bytes", async () => true, size);
    }
    signal.throwIfAborted();
    updated =
      await sql`UPDATE files SET object_key=${key},name=${a.name ?? row.name},mime_type=${mime},kind=${kind},expires_at=${expires},size_bytes=${size},max_bytes=${size},etag=${etag}
 WHERE id=${row.id} AND state='ready' AND expires_at>${Date.now()} AND object_key=${row.object_key} AND etag=${row.etag} AND name=${row.name} AND mime_type=${row.mime_type} AND expires_at=${row.expires_at}
 AND (SELECT sum(max_bytes) FROM files)+${size - row.size_bytes}<=${maxBytes} RETURNING *`
        .prepare(env.DB)
        .first<Row>();
    if (!updated) {
      const current = await ready(env, row.id);
      if (
        current.object_key !== row.object_key ||
        current.name !== row.name ||
        current.mime_type !== row.mime_type ||
        current.expires_at !== row.expires_at
      )
        throw new Fault("BUSY");
      throw new Fault("LIMIT_EXCEEDED");
    }
    return { file: meta(updated) };
  } finally {
    if (key !== row.object_key) {
      if (!updated) await discard(env, key);
      else await discard(env, row.object_key);
    }
  }
}
async function purge(env: Env, rows: Row[], now: number) {
  if (!rows.length) return;
  const keys = rows.flatMap((r) =>
    r.upload_until && r.object_key.includes(".")
      ? [r.object_key, r.object_key.slice(0, r.object_key.indexOf("."))]
      : [r.object_key],
  );
  for (let i = 0; i < keys.length; i += 100) {
    const batch = keys.slice(i, i + 100);
    await measured(env, "delete", () => env.FILES.delete(batch), batch.length);
  }
  // A signed PUT can still recreate the object until its window closes.
  const ids = rows.filter((r) => r.upload_until <= now).map((r) => r.id);
  if (ids.length)
    await env.DB.prepare(
      "DELETE FROM files WHERE state='deleting' AND id IN (SELECT value FROM json_each(?))",
    )
      .bind(JSON.stringify(ids))
      .run();
}
export async function removeFiles(env: Env, ids: string[]) {
  const now = Date.now();
  const { results } =
    await sql`UPDATE files SET state='deleting' WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)})) AND expires_at>${now} AND (state='ready' OR (state='pending' AND upload_until>${now})) RETURNING *`
      .prepare(env.DB)
      .all<Row>();
  await purge(env, results, now);
  return {
    deleted_ids: [...new Set(ids)].filter((id) =>
      results.some((r) => r.id === id),
    ),
    deleted_count: results.length,
  };
}
export async function cleanFiles(env: Env) {
  const now = Date.now();
  await sql`DELETE FROM file_links WHERE id IN (SELECT id FROM file_links WHERE expires_at<${now - 86400000} OR revoked_at<${now - 86400000} LIMIT 2000)`
    .prepare(env.DB)
    .run();
  const job = internal(env);
  let cursor = "";
  for (let batch = 0; batch < 10 && Date.now() - now < 60000; batch++) {
    const { results } =
      await sql`UPDATE files SET state='deleting' WHERE id IN (SELECT id FROM files WHERE id>${cursor} AND upload_until<=${now} AND (state='deleting' OR (state='ready' AND expires_at<=${now}) OR (state='pending' AND created_at<${now - 600000})) ORDER BY id LIMIT 100) RETURNING *`
        .prepare(env.DB)
        .all<Row>();
    try {
      await purge(job, results, now);
    } catch {
      console.error("Expired file cleanup failed");
    }
    if (results.length < 100) break;
    cursor = results
      .map((r) => r.id)
      .sort()
      .at(-1)!;
  }
}
