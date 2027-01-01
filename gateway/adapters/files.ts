import { sql } from "../../shared/d1";
import type { Handlers } from "../../shared/mcp";
import type { tools } from "../../servers/files/tools";
import type { Env } from "../env";
import { Fault, LocalRejection } from "../../shared/failure";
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
import { defaultFileTtl, limits, inferMime } from "../../shared/files";
import type { FilesPort } from "../../shared/files-port";
async function links(env: Env, id: string) {
  return (
    await sql`SELECT id link_id,filename,created_at,expires_at FROM file_links WHERE file_id=${id} AND revoked_at IS NULL AND expires_at>${Date.now()} ORDER BY created_at DESC`
      .prepare(env.DB)
      .all<{
        link_id: string;
        filename: string;
        created_at: number;
        expires_at: number;
      }>()
  ).results;
}

function pendingMeta(row: Row) {
  return {
    state: "pending" as const,
    file_id: row.id,
    name: row.name,
    mime_type: row.mime_type,
    kind: row.kind,
    source_service: row.source_service,
    created_at: row.created_at,
    expires_at: row.expires_at,
    max_bytes: row.max_bytes,
    upload_until: row.upload_until,
  };
}
export type FileContext = {
  env: Env;
  files: FilesPort;
  signal: AbortSignal;
  raw: boolean;
};
async function saved(
  { env, signal }: FileContext,
  a: { create_link: boolean; link_ttl_sec: number },
  file: ReturnType<typeof meta>,
  changed = true,
) {
  return {
    file,
    ...(changed && a.create_link
      ? {
          link: await issue(
            env,
            file.file_id,
            a.link_ttl_sec,
            undefined,
            signal,
          ).catch((error) => {
            if (error instanceof LocalRejection) throw new Fault(error.code);
            throw error;
          }),
        }
      : {}),
  };
}
export const fileHandlers = {
  async fetch_file(a, ctx) {
    const { env, signal } = ctx;
    return fetchFile(env, a, signal);
  },
  async put_file(a, ctx) {
    const { files: port } = ctx;
    const ttl = a.ttl_sec ?? defaultFileTtl;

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
      ctx,
      a,
      await port.save({
        name: a.name,
        mime_type:
          a.mime_type ??
          inferMime(binary ? "" : a.name, binary ? bytes : a.content),
        body: bytes,
        ttl_sec: ttl,
      }),
    );
  },
  async create_upload(a, ctx) {
    const { env } = ctx;
    const ttl = a.ttl_sec ?? defaultFileTtl;
    return prepareUpload(env, { ...a, ttl_sec: ttl });
  },
  async complete_upload(a, ctx) {
    const { env, signal } = ctx;
    const id = a.file_id;

    const result = await complete(env, id, undefined, signal);
    return saved(ctx, a, result.file, result.changed);
  },
  async list_files(a, ctx) {
    const db = ctx.env.DB,
      now = Date.now();
    const [time = null, last = null] = a.cursor?.split(":") ?? [null, null];
    const rows =
      await sql`SELECT * FROM files WHERE id GLOB 'f_*' AND state=${a.state} AND (state='ready' OR upload_until>${now}) AND expires_at>${now} AND kind=coalesce(${a.kind ?? null},kind) AND source_service=coalesce(${a.source_service ?? null},source_service) AND instr(lower(name),lower(${a.query ?? ""}))>0 AND (${time} IS NULL OR (created_at,id)<(${Number(time)},${last})) ORDER BY created_at DESC,id DESC LIMIT ${a.limit + 1}`
        .prepare(db)
        .all<Row>();
    const page = rows.results.slice(0, a.limit),
      tail = page.at(-1);
    return {
      items: page.map((row) =>
        row.state === "pending" ? pendingMeta(row) : meta(row),
      ),
      next_cursor:
        tail && rows.results.length > a.limit
          ? tail.created_at + ":" + tail.id
          : null,
    };
  },
  async list_links(a, ctx) {
    const now = Date.now();
    const [time = null, last = null] = a.cursor?.split(":") ?? [];
    const { results } =
      await sql`SELECT l.id link_id,l.file_id,l.filename,l.created_at,l.expires_at
      FROM file_links l JOIN files f ON f.id=l.file_id
      WHERE l.id GLOB 'l_*' AND f.id GLOB 'f_*' AND l.revoked_at IS NULL AND l.expires_at>${now}
      AND f.state='ready' AND f.expires_at>${now} AND (${time} IS NULL OR (l.created_at,l.id)<(${Number(time)},${last}))
      ORDER BY l.created_at DESC,l.id DESC LIMIT ${a.limit + 1}`
        .prepare(ctx.env.DB)
        .all<{
          link_id: string;
          file_id: string;
          filename: string;
          created_at: number;
          expires_at: number;
        }>();
    const items = results.slice(0, a.limit),
      tail = items.at(-1);
    return {
      items,
      next_cursor:
        tail && results.length > a.limit
          ? tail.created_at + ":" + tail.link_id
          : null,
    };
  },
  async get_file(a, ctx) {
    const { env, files: port, raw } = ctx;
    const id = a.file_id;

    if (a.mode === "image")
      return {
        file: await port.attachPreview(id),
        links: await links(env, id),
      };
    if (a.mode === "meta") {
      const now = Date.now();
      const row =
        await sql`SELECT * FROM files WHERE id=${id} AND expires_at>${now} AND (state='ready' OR (state='pending' AND upload_until>${now}))`
          .prepare(env.DB)
          .first<Row>();
      if (!row) throw new Fault("NOT_FOUND");
      if (row.state === "pending") return { file: pendingMeta(row), links: [] };
      return { file: meta(row), links: await links(env, id) };
    }
    const row = await ready(env, id),
      result = { file: meta(row), links: await links(env, id) };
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
      has_more: more,
      next_offset: more ? a.offset + chars.length : null,
    };
  },
  async get_status(a, ctx) {
    const { env } = ctx;
    return fileStatus(env);
  },
  async update_file(a, ctx) {
    const { env, signal } = ctx;
    return updateFile(env, a, signal);
  },
  async delete_files(a, ctx) {
    const { env } = ctx;
    return removeFiles(env, a.file_ids);
  },
  async create_link(a, ctx) {
    const { env, signal } = ctx;
    const id = a.file_id;
    const ttl = a.ttl_sec ?? defaultFileTtl;
    return { link: await issue(env, id, ttl, a.filename, signal) };
  },
  async revoke_link(a, ctx) {
    const db = ctx.env.DB;
    const id = a.file_id;

    return {
      revoked: (
        await sql`UPDATE file_links SET revoked_at=${Date.now()} WHERE revoked_at IS NULL AND ${id ? sql`file_id` : sql`id`}=${id ?? a.link_id!}`
          .prepare(db)
          .run()
      ).meta.changes,
    };
  },
} satisfies Handlers<typeof tools, FileContext, "freshness">;
