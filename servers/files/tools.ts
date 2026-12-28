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
const ttlDesc = "文件要保留多久，以秒为单位。";
const linkTtlDesc = "短链的有效期，以秒为单位。";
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
const issued = issuedSchema.extend({
  ...linkFields,
  url: issuedSchema.shape.url.describe(
    "完整下载地址仅在本次签发时显示。请勿记录到日志或未经授权分享。",
  ),
});
const saved = { file, link: issued.optional() };

const fileId = (text: string) => desc(id, text);

export const tools = [
  def(
    "put_file",
    "暂存文本与图片",
    "直接保存小文件，返回的 file_id 可用于读取和分享，未指定期限时保留 72 小时。保存文本或二进制内容请填 content，保存本次生成的图片请填 media_handle，二者必须且只能填一个。",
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
          .describe(
            "直接写文本时按 UTF-8 保存，二进制内容请先编码成 base64 再选择该模式。使用图片句柄时忽略此项。",
          ),
        media_handle: desc(
          handle.optional(),
          "请原样传入本次 run_code 调用结果中 images 里的图片句柄对象。",
        ),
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
    "文件太大无法直接保存时，先申请上传地址，有效期约五分钟且不晚于文件到期时间。请向 upload_url 发送一次 PUT 请求上传整个文件，再调用 complete_upload 确认入库。",
    z.strictObject({
      ...upload.shape,
      name: desc(name, fileNameDesc),
      mime_type: desc(
        mime,
        "无参数的小写 MIME 类型，须与 PUT 的 Content-Type 一致。",
      ),
      size_bytes: desc(
        upload.shape.size_bytes,
        "填写原文件的准确字节数，入库时会核对。",
      ),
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
    "上传结束后，核对文件大小并将文件转为可读取状态。重复确认已入库文件不会再次签发短链。",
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
      kind: desc(
        listing.shape.kind,
        "按媒体类别筛选。application/json 归入 text，未归入图片、音频、视频或文本的文件归入 binary。",
      ),
      source_service: desc(
        listing.shape.source_service,
        "保存文件的服务标识。",
      ),
      query: desc(listing.shape.query, "文件名片段，忽略英文大小写。"),
      cursor: desc(listing.shape.cursor, "上一页的 next_cursor。"),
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
        .describe(
          "meta 只查文件信息和有效短链摘要。预览时须选择与文件类型相符的模式，图片不能超过 4 MiB。",
        ),
      offset: z
        .int()
        .min(0)
        .default(0)
        .describe("从哪个字符开始预览文本，续读时填上次返回的 next_offset。"),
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
    "为文件续期，最晚可保留到创建后的第 30 天。已经签发的短链不会随之延期。",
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
    "请先确认用户确实要永久删除文件，删除后所有关联短链都会失效。已过期或已删除时返回 deleted=false。",
    z.strictObject({
      file_id: fileId("待删除文件编号。"),
    }),
    { deleted: z.boolean() },
    "0110",
  ),
  def(
    "create_link",
    "签发下载短链",
    "为已入库的文件签发下载短链，之后可以随时撤销。完整地址只返回一次，请勿写入日志，仅在用户明确要求时分享。",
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
    "确认撤销范围后立即停用短链，文件仍然保留。只撤销一条时填 link_id，撤销某个文件的全部短链时填 file_id，两个编号必须且只能填一个。",
    z
      .strictObject({
        file_id: desc(id, "要停止分享的文件编号。").optional(),
        link_id: desc(
          id,
          "短链编号，可从签发结果或 get_file 返回的 links 中获取。",
        ).optional(),
      })
      .refine((a) => !!a.file_id !== !!a.link_id),
    { revoked: z.int() },
    "0110",
  ),
];
