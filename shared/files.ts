import { z } from "zod";
import { services } from "./services";
export const serviceSlugs = services.map((s) => s.slug);
export const defaultFileTtl = 259200;
export const limits = {
  max_file_bytes: 104857600,
  fetch_max_bytes: 52_428_800,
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
  .describe("文件保留时长，单位为秒。");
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
  .describe("文件名，不含路径或首尾空白，按 UTF-8 编码不超过 180 字节。");
export const mime = z
  .string()
  .max(120)
  .regex(/^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/)
  .describe("无参数的小写媒体类型。");
export const fileKind = z.enum(["image", "audio", "video", "text", "binary"]);
export const fileId = z
  .string()
  .regex(/^f_[0-9a-z]{12}$/)
  .describe("文件编号。");
export const linkId = z
  .string()
  .regex(/^l_[0-9a-z]{12}$/)
  .describe("短链编号。");
export const size = z
  .int()
  .min(1)
  .max(limits.max_file_bytes)
  .describe("文件的精确字节数。");
export const fileObject = z.strictObject({
  file_id: fileId,
  name,
  mime_type: mime,
  kind: fileKind,
  source_service: z.enum(serviceSlugs),
  content_index: z.int().min(1).optional(),
  size_bytes: size,
  etag: z.string().min(1).describe("已入库对象的实体标签，不含引号"),
  created_at: z.int(),
  expires_at: z.int(),
});
export const link = z.strictObject({
  link_id: linkId,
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
  wav: "audio/wav",
  m4a: "audio/mp4",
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
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return ext && Object.hasOwn(extensions, ext)
    ? (extensions[ext] ?? "application/octet-stream")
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
  .describe("短链有效时长，单位为秒。");
export const listing = z.strictObject({
  kind: fileKind.optional().describe("按文件类别筛选。"),
  source_service: z
    .enum(serviceSlugs)
    .optional()
    .describe("保存文件的服务标识。"),
  query: z.string().max(180).optional().describe("文件名中包含的文字。"),
  cursor: z
    .string()
    .regex(/^\d{13}:f_[0-9a-z]{12}$/)
    .optional()
    .describe("上一页返回的翻页游标。"),
  limit: z.int().min(1).max(50).default(20).describe("每页显示的文件数。"),
});
