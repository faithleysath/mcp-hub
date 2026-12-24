import { z } from "zod";
export const ttl = z
  .int()
  .min(60)
  .max(2592000)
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
export const kind = z.enum(["image", "audio", "video", "text", "binary"]);
export const id = z.uuid().describe("Private resource identifier");
export const size = z.int().min(1).max(104857600).describe("Exact byte length");
export const file = z.strictObject({
  file_id: id,
  name,
  mime_type: mime,
  kind,
  source_service: z.string(),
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
export const handle = z
  .strictObject({
    $media: z.string().regex(/^mh_[a-f0-9]{32}$/),
    kind: z.literal("image"),
    mime_type: mime,
    size_bytes: size,
    content_index: z.int().optional(),
  })
  .describe("Opaque image handle from this run only");
export const upload = z.strictObject({
  name,
  mime_type: mime,
  size_bytes: size,
  ttl_sec: ttl.optional(),
});
export const linkTTL = z
  .int()
  .min(60)
  .max(86400)
  .default(900)
  .describe("Link lifetime in seconds");
export const linkInput = z.strictObject({
  file_id: id,
  ttl_sec: linkTTL,
  filename: name.optional(),
});
export const listing = z.strictObject({
  kind: kind.optional().describe("Filter by media kind"),
  source_service: z
    .string()
    .max(64)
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
