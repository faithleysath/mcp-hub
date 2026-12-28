import { z } from "zod";
import { services } from "./services";
export const serviceSlugs = services.map((s) => s.slug);
export const limits = {
  max_file_bytes: 104857600,
  put_utf8_max_bytes: 65536,
  put_base64_max_bytes: 49152,
  append_max_bytes: 1048576,
  image_preview_max_bytes: 2097152,
  max_ttl_sec: 2592000,
  max_link_ttl_sec: 86400,
};
export const ttl = z
  .int()
  .min(60)
  .max(limits.max_ttl_sec)
  .describe("File retention in seconds, normally 72 hours");
export const name = z
  .string()
  .min(1)
  .refine(
    (s) =>
      new TextEncoder().encode(s).length <= 180 &&
      !/[\/\\\p{Cc}\p{Bidi_Control}]/u.test(s) &&
      s.trim() === s &&
      s !== "." &&
      s !== "..",
  )
  .describe("Filename without paths, up to 180 UTF-8 bytes");
export const mime = z
  .string()
  .max(120)
  .regex(/^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/)
  .describe("Lowercase media type without parameters");
export const fileKind = z.enum(["image", "audio", "video", "text", "binary"]);
export const id = z.uuid().describe("Private resource identifier");
export const size = z
  .int()
  .min(1)
  .max(limits.max_file_bytes)
  .describe("Exact byte length");
export const fileObject = z.strictObject({
  file_id: id,
  name,
  mime_type: mime,
  kind: fileKind,
  source_service: z.enum(serviceSlugs),
  content_index: z.int().min(1).optional(),
  size_bytes: size,
  created_at: z.int(),
  expires_at: z.int(),
});
export const link = z.strictObject({
  link_id: id,
  filename: name,
  created_at: z.int(),
  expires_at: z.int(),
});
export const issued = link.extend({ url: z.string() });
export type FileObject = z.output<typeof fileObject>;
export type FileKind = FileObject["kind"];
export function classifyMime(mime: string): FileKind {
  const prefix = mime.split("/")[0];
  if (
    prefix === "audio" ||
    prefix === "video" ||
    prefix === "image" ||
    prefix === "text"
  )
    return prefix;
  return /^application\/(json|ld\+json|ndjson|xml|yaml|x-yaml|toml|javascript|typescript|sql|graphql|x-sh)$/.test(
    mime,
  )
    ? "text"
    : "binary";
}
export function imageMime(b: Uint8Array) {
  const at = (i: number, s: string) =>
    Array.from(s).every((c, j) => b[i + j] === c.charCodeAt(0));
  if (at(0, "\xff\xd8\xff")) return "image/jpeg";
  if (at(0, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
}
const extensions: Record<string, string> = {
  md: "text/markdown",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  csv: "text/csv",
  xml: "application/xml",
  svg: "image/svg+xml",
  html: "text/html",
  js: "text/javascript",
  ts: "text/typescript",
  sql: "application/sql",
  sh: "application/x-sh",
  graphql: "application/graphql",
  ndjson: "application/ndjson",
  txt: "text/plain",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  flac: "audio/flac",
  webm: "video/webm",
  mp4: "video/mp4",
};
export function inferMime(name: string, body: unknown) {
  if (body instanceof Uint8Array) {
    const image = imageMime(body);
    if (image) return image;
    if (String.fromCharCode(...body.subarray(0, 5)) === "%PDF-")
      return "application/pdf";
  }
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  return ext && Object.hasOwn(extensions, ext)
    ? extensions[ext]
    : typeof body === "string"
      ? "text/plain"
      : "application/octet-stream";
}
export const upload = z.strictObject({
  name,
  mime_type: mime,
  size_bytes: size,
  ttl_sec: ttl.optional(),
});
export const linkTTL = z
  .int()
  .min(60)
  .max(limits.max_link_ttl_sec)
  .default(900)
  .describe("Link lifetime in seconds");
export const listing = z.strictObject({
  kind: fileKind.optional().describe("Filter by media kind"),
  source_service: z
    .enum(serviceSlugs)
    .optional()
    .describe("Service that saved the file"),
  query: z.string().max(180).optional().describe("Filename substring"),
  cursor: z
    .string()
    .regex(/^\d{13}:[a-f0-9-]{36}$/)
    .describe("Cursor returned by the previous page")
    .optional(),
  limit: z.int().min(1).max(50).default(20).describe("Page size"),
});
