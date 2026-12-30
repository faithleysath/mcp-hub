import { sql } from "../shared/d1";
import type { Env } from "./env";
import { sha256Hex } from "../shared/crypto";
import { internal, getObject, type Row } from "./policy/files";
import { policy } from "../shared/policy";
export const missing = () =>
  new Response(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
export async function download(r: Request, env: Env, token: string) {
  if (!/^[\w-]{43}$/.test(token)) return missing();
  if (
    !(
      await env.AUTH_PERIMETER.limit({
        key: "download:" + (r.headers.get("CF-Connecting-IP") ?? "unknown"),
      })
    ).success
  )
    return new Response(null, {
      status: 429,
      headers: { "Retry-After": "60", "Cache-Control": "private, no-store" },
    });
  const c = policy;
  if (c.services.files?.enabled === false || c.upstreams.r2 === false)
    return missing();
  const hash = await sha256Hex(token),
    now = Date.now();
  const row =
    await sql`SELECT f.*,l.filename FROM file_links l JOIN files f ON l.file_id=f.id WHERE l.token_hash=${hash} AND l.revoked_at IS NULL AND l.expires_at>${now} AND f.state='ready' AND f.expires_at>${now}`
      .prepare(env.DB)
      .first<Row & { filename: string }>();
  if (!row) return missing();
  const name = row.filename,
    ascii = name.replace(/[^a-zA-Z0-9._ -]/g, "_"),
    encoded = encodeURIComponent(name).replace(
      /['()*]/g,
      (s) => "%" + s.charCodeAt(0).toString(16),
    );
  const h = new Headers({
    "Content-Disposition":
      'attachment; filename="' + ascii + "\"; filename*=UTF-8''" + encoded,
    "Content-Security-Policy":
      "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "Content-Type":
      /^(?:image\/(?:jpeg|png|webp|gif)|audio\/(?:mpeg|ogg|wav|mp4|flac|aac|webm)|video\/(?:mp4|webm)|text\/(?:plain|markdown|csv)|application\/(?:pdf|json))$/.test(
        row.mime_type,
      )
        ? row.mime_type
        : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "private, no-store, no-transform",
    "X-Robots-Tag": "noindex, nofollow",
    "Accept-Ranges": "bytes",
  });
  const size = row.size_bytes,
    etag = '"' + row.etag + '"',
    condition = r.headers.get("If-Range"),
    range =
      condition === null || condition === etag ? r.headers.get("Range") : null;
  h.set("ETag", etag);
  let offset = 0,
    length = size;
  if (range !== null) {
    const m = /^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i.exec(range);
    offset = m?.[1] ? Number(m[1]) : Math.max(0, size - Number(m?.[2]));
    const end = m?.[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (!m || !Number.isSafeInteger(offset) || offset > end) {
      h.set("Content-Range", "bytes */" + size);
      return new Response(null, { status: 416, headers: h });
    }
    length = end - offset + 1;
    h.set("Content-Range", "bytes " + offset + "-" + end + "/" + size);
  }
  h.set("Content-Length", String(length));
  const init = { status: range ? 206 : 200, headers: h };
  if (r.method === "HEAD") return new Response(null, init);
  const body = await getObject(
    internal(env),
    row,
    range ? { offset, length } : undefined,
  );
  return body && "body" in body ? new Response(body.body, init) : missing();
}
