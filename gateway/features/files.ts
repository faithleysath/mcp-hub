import type { Env } from "../env";
import { Fault, LocalRejection } from "../../shared/failure";
import { policy } from "../../shared/policy";
import {
  complete,
  fetchFile,
  ready,
  meta,
  guardFiles,
  updateFile,
  fileStatus,
  issue,
  prepareUpload,
  getObject,
  removeFiles,
  type Row,
} from "../policy/files";
import { limits, inferMime } from "../../shared/files";
import type { FilesPort } from "../../shared/files-port";
async function links(env: Env, id: string) {
  return (
    await env.DB.prepare(
      "SELECT id link_id,filename,created_at,expires_at FROM file_links WHERE file_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY created_at DESC",
    )
      .bind(id, Date.now())
      .all()
  ).results;
}
export async function files(
  env: Env,
  tool: string,
  a: any,
  port: FilesPort,
  signal: AbortSignal,
  raw: boolean,
) {
  signal.throwIfAborted();
  const c = policy;
  guardFiles(env);
  const db = env.DB,
    id = a.file_id,
    ttl = a.ttl_sec ?? c.file_ttl_sec;
  const saved = async (file: ReturnType<typeof meta>, changed = true) => ({
    file,
    ...(changed && a.create_link
      ? {
          link: await issue(
            env,
            file.file_id,
            a.link_ttl_sec,
            undefined,
            signal,
          ),
        }
      : {}),
  });
  switch (tool) {
    case "fetch_file":
      return fetchFile(env, a, signal);
    case "put_file": {
      const binary = a.encoding === "base64";
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        bytes = binary
          ? Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0))
          : new TextEncoder().encode(a.content);
      } catch {
        throw new LocalRejection();
      }
      if (
        bytes.length >
        (binary ? limits.put_base64_max_bytes : limits.put_utf8_max_bytes)
      )
        throw new LocalRejection("LIMIT_EXCEEDED");
      return saved(
        await port.save({
          name: a.name,
          mime_type:
            a.mime_type ??
            inferMime(binary ? "" : a.name, binary ? bytes : a.content),
          body: bytes,
          ttl_sec: ttl,
        }),
      );
    }
    case "create_upload":
      return prepareUpload(env, { ...a, ttl_sec: ttl });
    case "complete_upload": {
      const result = await complete(env, id, undefined, signal);
      return saved(result.file, result.changed);
    }
    case "list_files": {
      const [time, last] = a.cursor?.split(":") ?? [null, null];
      const rows = await db
        .prepare(
          "SELECT * FROM files WHERE id GLOB 'f_*' AND state='ready' AND expires_at>? AND kind=coalesce(?,kind) AND source_service=coalesce(?,source_service) AND instr(lower(name),lower(?))>0 AND (? IS NULL OR (created_at,id)<(?,?)) ORDER BY created_at DESC,id DESC LIMIT ?",
        )
        .bind(
          Date.now(),
          a.kind ?? null,
          a.source_service ?? null,
          a.query ?? "",
          time,
          Number(time),
          last,
          a.limit + 1,
        )
        .all<Row>();
      const page = rows.results.slice(0, a.limit),
        tail = page.at(-1);
      return {
        items: page.map(meta),
        next_cursor:
          tail && rows.results.length > a.limit
            ? tail.created_at + ":" + tail.id
            : null,
      };
    }
    case "get_file": {
      if (a.mode === "image")
        return {
          file: await port.attachPreview(id),
          links: await links(env, id),
        };
      const row = await ready(env, id),
        result = { file: meta(row), links: await links(env, id) };
      if (a.mode === "meta") return result;
      if (row.kind !== "text" && row.mime_type !== "image/svg+xml")
        throw new Fault();
      const object = await getObject(env, row);
      if (!object || !("body" in object)) throw new Fault("NOT_FOUND");
      const reader = object.body.getReader(),
        decoder = new TextDecoder();
      // Leave room for metadata and the duplicate, escaped text block in raw mode.
      const metadata = JSON.stringify(result);
      let budget =
        126 * 1024 -
        new TextEncoder().encode(
          raw ? metadata + JSON.stringify(metadata) : metadata,
        ).length;
      let skipped = 0,
        more = false;
      const chars: string[] = [];
      try {
        reading: while (true) {
          const { done, value } = await reader.read();
          for (const ch of decoder.decode(value, { stream: !done })) {
            if (skipped++ < a.offset) continue;
            const cp = ch.codePointAt(0)!;
            const bytes = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
            const cost =
              cp < 32
                ? raw
                  ? 13
                  : 6
                : ch === '"' || ch === "\\"
                  ? raw
                    ? 6
                    : 2
                  : bytes * (raw ? 2 : 1);
            if (chars.length === a.max_chars || cost > budget) {
              more = true;
              break reading;
            }
            budget -= cost;
            chars.push(ch);
          }
          if (done) break;
        }
      } finally {
        await reader.cancel();
      }
      if (more && !chars.length) throw new Fault("RESULT_TOO_LARGE");
      return {
        ...result,
        text: chars.join(""),
        next_offset: more ? a.offset + chars.length : null,
      };
    }
    case "get_status":
      return fileStatus(env);
    case "update_file":
      return updateFile(env, a, signal);
    case "delete_files":
      return removeFiles(env, a.file_ids);
    case "create_link":
      return { link: await issue(env, id, ttl, a.filename, signal) };
    case "revoke_link":
      return {
        revoked: (
          await db
            .prepare(
              "UPDATE file_links SET revoked_at=? WHERE revoked_at IS NULL AND " +
                (id ? "file_id" : "id") +
                "=?",
            )
            .bind(Date.now(), id ?? a.link_id)
            .run()
        ).meta.changes,
      };
    default:
      throw new Fault();
  }
}
