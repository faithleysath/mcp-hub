import { z } from "zod";
import { defineGatewayTool } from "../../shared/mcp";
import { freshnessSchema } from "../../shared/contracts";
import {
  file as fileSchema,
  issued as issuedSchema,
  link as linkSchema,
  id,
  linkTTL,
  ttl,
  mime,
  name,
  handle as handleSchema,
  upload,
  linkInput,
  listing,
} from "../../shared/files";

const desc = <T extends z.ZodType>(schema: T, text: string): T =>
  schema.describe(text) as T;

function def(
  name: string,
  title: string,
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
    title,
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

const fileNameDesc = "带扩展名的文件名，勿含路径或首尾空白。";
const ttlDesc = "文件保留秒数。";
const linkTtlDesc = "短链有效秒数。";
const share = {
  create_link: z.boolean().default(false).describe("入库时一并签发下载短链。"),
  link_ttl_sec: desc(linkTTL, linkTtlDesc),
};
const media = {
  mime_type: mime.describe("媒体类型。"),
  size_bytes: fileSchema.shape.size_bytes.describe("文件字节数。"),
};
const handle = handleSchema.extend({
  ...media,
  content_index:
    handleSchema.shape.content_index.describe("图片在内容中的位置。"),
});
const file = fileSchema.extend({
  ...media,
  file_id: id.describe("文件编号。"),
  name: name.describe("文件名。"),
});
const linkFields = {
  link_id: id.describe("短链编号。"),
  filename: name.describe("下载文件名。"),
};
const link = linkSchema.extend(linkFields);
const issued = issuedSchema.extend(linkFields);
const saved = { file, link: issued.optional() };

const fileId = (text: string) => desc(id, text);

export const tools = [
  def(
    "put_file",
    "暂存文本与图片",
    "直接暂存文本、二进制或图片，content 和 media_handle 只选其一。",
    z
      .strictObject({
        name: desc(name, fileNameDesc),
        mime_type: desc(
          mime.optional(),
          "无参数的小写 MIME 类型，文本按 text/plain、二进制按 application/octet-stream 推断，图片须与句柄一致。",
        ),
        content: z
          .string()
          .optional()
          .describe("UTF-8 文本限 48 KiB，base64 解码后限 32 KiB。"),
        encoding: z
          .enum(["utf8", "base64"])
          .default("utf8")
          .describe("仅指定内容串的编码。"),
        media_handle: desc(handle.optional(), "本次 run_code 的完整图片句柄。"),
        ttl_sec: desc(ttl.optional(), ttlDesc),
        ...share,
      })
      .refine(
        (a) => (a.content === undefined) !== (a.media_handle === undefined),
      ),
    saved,
  ),
  def(
    "create_upload",
    "创建分步上传",
    "超出直存限额时预留空间并获取上传地址。上传窗口约五分钟，最晚随文件到期。",
    z.strictObject({
      ...upload.shape,
      name: desc(name, fileNameDesc),
      mime_type: desc(
        mime,
        "无参数的小写 MIME 类型，须与 PUT 的 Content-Type 一致。",
      ),
      size_bytes: desc(upload.shape.size_bytes, "须与上传正文一致的字节数。"),
      ttl_sec: desc(ttl.optional(), ttlDesc),
    }),
    {
      file_id: id.describe("预留文件编号。"),
      upload_url: z.string(),
      expires_at: z.int(),
    },
  ),
  def(
    "complete_upload",
    "确认上传入库",
    "校验上传字节数并开放读取。重复确认已入库文件不会再次签发短链。",
    z.strictObject({
      file_id: fileId("预留时取得的文件编号。"),
      ...share,
    }),
    saved,
    "0010",
  ),
  def(
    "list_files",
    "浏览储物柜文件",
    "从新到旧列出已入库且未过期的文件。",
    z.strictObject({
      kind: desc(listing.shape.kind, "媒体类别。"),
      source_service: desc(
        listing.shape.source_service,
        "保存文件的服务标识。",
      ),
      query: desc(listing.shape.query, "文件名片段，忽略英文大小写。"),
      cursor: desc(
        listing.shape.cursor,
        "上一页的 next_cursor。",
      ),
      limit: desc(listing.shape.limit, "每页文件数。"),
    }),
    { items: z.array(file), next_cursor: z.string().nullable() },
    "1010",
  ),
  def(
    "get_file",
    "读取与预览文件",
    "查看文件信息和有效短链摘要，或预览文本与图片。",
    z.strictObject({
      file_id: fileId("待读文件编号。"),
      mode: z
        .enum(["meta", "text", "image"])
        .default("meta")
        .describe("按文件类别选择预览方式，图片限 4 MiB 以内。"),
      offset: z
        .int()
        .min(0)
        .default(0)
        .describe("文本起始字符位置，续读用 next_offset。"),
      max_chars: z
        .int()
        .min(1)
        .max(48000)
        .default(48000)
        .describe("目标字符数，可能受响应大小限制。"),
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
    "延长文件保留期",
    "延长文件保留期，最晚到创建后第 30 天，已签发短链不顺延。",
    z.strictObject({
      file_id: fileId("待续期文件编号。"),
      ttl_sec: desc(ttl, "从现在起算的保留秒数。"),
    }),
    { file },
    "0000",
  ),
  def(
    "delete_file",
    "删除储物柜文件",
    "永久删除文件并使其全部短链失效。已过期或已删除时返回 deleted=false。",
    z.strictObject({
      file_id: fileId("待删除文件编号。"),
    }),
    { deleted: z.boolean() },
    "0110",
  ),
  def(
    "create_link",
    "签发下载短链",
    "为已入库文件另行签发可撤销的下载短链。",
    z.strictObject({
      ...linkInput.shape,
      file_id: fileId("待分享文件编号。"),
      ttl_sec: desc(linkTTL, linkTtlDesc),
      filename: desc(name.optional(), "下载时显示的名称，不指定则沿用原名。"),
    }),
    { link: issued },
  ),
  def(
    "revoke_link",
    "撤销下载短链",
    "立即停用下载短链，保留文件。两种编号只选其一。",
    z
      .strictObject({
        file_id: desc(id, "停用该文件全部有效短链。").optional(),
        link_id: desc(id, "停用单条短链，编号见签发结果或 links。").optional(),
      })
      .refine((a) => !!a.file_id !== !!a.link_id),
    { revoked: z.int() },
    "0110",
  ),
];
