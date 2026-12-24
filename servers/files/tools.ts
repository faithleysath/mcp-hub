import { z } from "zod";
import { defineGatewayTool } from "../../shared/mcp";
import { freshnessSchema } from "../../shared/contracts";
import {
  file,
  issued,
  link,
  id,
  linkTTL,
  ttl,
  mime,
  name,
  handle,
  upload,
  linkInput,
  listing,
} from "../../shared/files";
function def(
  name: string,
  description: string,
  input: z.ZodObject,
  shape: z.ZodRawShape,
  flags = "0000",
) {
  const [readOnlyHint, destructiveHint, idempotentHint, openWorldHint] = [
    ...flags,
  ].map((x) => x === "1");
  return defineGatewayTool({
    name,
    title: name.replaceAll("_", " "),
    description,
    input,
    output: z.strictObject({ ...shape, freshness: freshnessSchema }),
    annotations: {
      readOnlyHint,
      destructiveHint,
      idempotentHint,
      openWorldHint,
    },
  });
}
const share = {
  create_link: z
    .boolean()
    .default(false)
    .describe("Also issue a temporary link"),
  link_ttl_sec: linkTTL,
};
const saved = { file, link: issued.optional() };
export const tools = [
  def(
    "put_file",
    "Store UTF-8 (48 KiB), base64 binary (32 KiB), or one run_code image handle. Default retention 72 hours.",
    z
      .strictObject({
        name,
        mime_type: mime.optional(),
        content: z
          .string()
          .optional()
          .describe("Text or base64 payload instead of a handle"),
        encoding: z
          .enum(["utf8", "base64"])
          .default("utf8")
          .describe("Encoding of supplied content"),
        media_handle: handle.optional(),
        ttl_sec: ttl.optional(),
        ...share,
      })
      .refine(
        (a) => (a.content === undefined) !== (a.media_handle === undefined),
      ),
    saved,
  ),
  def(
    "create_upload",
    "Reserve capacity and sign a five-minute PUT. Send the exact length and MIME type with If-None-Match: *.",
    upload,
    { file_id: id, upload_url: z.string(), expires_at: z.int() },
  ),
  def(
    "complete_upload",
    "Verify a pending upload. Repeated completion does not issue another link.",
    z.strictObject({ file_id: id, ...share }),
    saved,
    "0010",
  ),
  def(
    "list_files",
    "Page through unexpired private files.",
    listing,
    { items: z.array(file), next_cursor: z.string().nullable() },
    "1010",
  ),
  def(
    "get_file",
    "Read metadata and active link summaries, or preview text or a small image.",
    z.strictObject({
      file_id: id,
      mode: z
        .enum(["meta", "text", "image"])
        .default("meta")
        .describe("Preview mode"),
      offset: z.int().min(0).default(0).describe("First text character"),
      max_chars: z
        .int()
        .min(1)
        .max(48000)
        .default(48000)
        .describe("Text preview length in characters"),
    }),
    {
      file,
      links: z.array(link),
      text: z.string().optional(),
      next_offset: z.int().nullable().optional(),
    },
    "1010",
  ),
  def(
    "extend_file",
    "Reset expiration from now. Requests beyond 30 days from creation fail.",
    z.strictObject({ file_id: id, ttl_sec: ttl }),
    { file },
    "0000",
  ),
  def(
    "delete_file",
    "Delete a private file and invalidate all links.",
    z.strictObject({ file_id: id }),
    { deleted: z.boolean() },
    "0110",
  ),
  def(
    "create_link",
    "Issue a revocable download URL shown only once.",
    linkInput,
    { link: issued },
  ),
  def(
    "revoke_link",
    "Revoke one link or every link for a file.",
    z
      .strictObject({ file_id: id.optional(), link_id: id.optional() })
      .refine((a) => !!a.file_id !== !!a.link_id),
    { revoked: z.int() },
    "0110",
  ),
];
