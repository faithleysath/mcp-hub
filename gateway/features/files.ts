import type { Env } from "../env";
import { Fault, guard } from "../policy/dependencies";
import { policy } from "../../shared/policy";
import {
  complete,
  ready,
  meta,
  put,
  issue,
  prepareUpload,
  readBytes,
  getObject,
  remove,
  internal,
  type Row,
} from "../policy/files";
import { listing, upload, linkInput } from "../../shared/files";
import type { Media } from "../codemode/vault";
export function imageMime(b: Uint8Array) {
  const at = (i: number, s: string) =>
    Array.from(s).every((c, j) => b[i + j] === c.charCodeAt(0));
  if (at(0, "\xff\xd8\xff")) return "image/jpeg";
  if (at(0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  throw new Fault();
}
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
  images: Media[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const c = policy;
  guard(env, c, "files", "r2");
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
    case "put_file": {
      let bytes: Uint8Array<ArrayBuffer>,
        mime = a.mime_type;
      if (a.media_handle) {
        if (!env.media || (mime && mime !== env.media.mime)) throw new Fault();
        bytes = env.media.bytes;
        mime = env.media.mime;
      } else {
        const binary = a.encoding === "base64";
        try {
          bytes = binary
            ? Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0))
            : new TextEncoder().encode(a.content);
        } catch {
          throw new Fault();
        }
        if (bytes.length > (binary ? 32768 : 49152))
          throw new Fault("LIMIT_EXCEEDED");
        if (!bytes.length) throw new Fault();
        mime ??= binary ? "application/octet-stream" : "text/plain";
      }
      return saved(
        await put(env, a.name, mime, bytes, bytes.length, ttl, "files", signal),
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
          "SELECT * FROM files WHERE state='ready' AND expires_at>? AND kind=coalesce(?,kind) AND source_service=coalesce(?,source_service) AND instr(lower(name),lower(?))>0 AND (? IS NULL OR (created_at,id)<(?,?)) ORDER BY created_at DESC,id DESC LIMIT ?",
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
      const row = await ready(env, id),
        result = { file: meta(row), links: await links(env, id) };
      if (a.mode === "meta") return result;
      if (row.kind !== a.mode) throw new Fault();
      if (a.mode === "image") {
        const bytes = await readBytes(env, row, 4194304);
        images.push({ bytes, mime: imageMime(bytes) });
        return result;
      }
      const object = await getObject(env, row);
      if (!object || !("body" in object)) throw new Fault("NOT_FOUND");
      const reader = object.body.getReader(),
        decoder = new TextDecoder();
      // Leave room for metadata and the duplicate, escaped text block in raw mode.
      const metadata = JSON.stringify(result);
      let budget =
        126 * 1024 -
        new TextEncoder().encode(metadata + JSON.stringify(metadata)).length;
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
              cp < 32 ? 13 : ch === '"' || ch === "\\" ? 6 : bytes * 2;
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
    case "extend_file": {
      const now = Date.now(),
        expires = now + ttl * 1000;
      if (expires > (await ready(env, id)).created_at + 2592000000)
        throw new Fault("LIMIT_EXCEEDED");
      signal.throwIfAborted();
      const r = await db
        .prepare(
          "UPDATE files SET expires_at=? WHERE id=? AND state='ready' AND expires_at>? RETURNING *",
        )
        .bind(expires, id, now)
        .first<Row>();
      if (!r) throw new Fault("NOT_FOUND");
      return { file: meta(r) };
    }
    case "delete_file":
      return { deleted: await remove(env, id) };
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
export async function fileRoute(
  r: Request,
  e: Env,
  url: URL,
  body: () => Promise<unknown>,
) {
  const env = internal(e),
    [, path, id, action] =
      /^\/api\/me\/(files|file-links)(?:\/([\w-]+)(\/links)?)?$/.exec(
        url.pathname,
      ) ?? [];
  const call = async (tool: string, args: unknown) =>
    Response.json(await files(env, tool, args, [], r.signal));
  try {
    if (path === "files" && !id) {
      if (r.method === "GET") {
        const page = await files(
          env,
          "list_files",
          listing.parse({
            cursor: url.searchParams.get("cursor") ?? undefined,
          }),
          [],
          r.signal,
        );
        if ("items" in page && page.items)
          return Response.json({
            ...page,
            items: await Promise.all(
              page.items.map(async (f) => ({
                ...f,
                links: await links(env, f.file_id),
              })),
            ),
          });
      }
      if (r.method === "POST" && r.body) {
        const c = policy;
        guard(env, c, "files", "r2");
        const a = upload.parse({
          name: url.searchParams.get("name"),
          mime_type:
            r.headers.get("Content-Type")?.split(";")[0] ||
            "application/octet-stream",
          size_bytes: Number(r.headers.get("Content-Length")),
        });
        if (a.size_bytes > 4194304) return new Response(null, { status: 413 });
        return Response.json({
          file: await put(
            env,
            a.name,
            a.mime_type,
            r.body,
            a.size_bytes,
            c.file_ttl_sec,
            "files",
            r.signal,
          ),
        });
      }
    }
    if (path === "files" && id && action && r.method === "POST")
      return await call(
        "create_link",
        linkInput.parse({ ...((await body()) as object), file_id: id }),
      );
    if (id && !action && r.method === "DELETE")
      return await (path === "files"
        ? call("delete_file", { file_id: id })
        : call("revoke_link", { link_id: id }));
  } catch (e) {
    if (e instanceof Fault)
      return new Response(null, {
        status: e.code === "MAINTENANCE" ? 503 : 400,
      });
    if (!(e instanceof Error && e.name === "ZodError")) throw e;
  }
  return new Response(null, { status: 400 });
}
