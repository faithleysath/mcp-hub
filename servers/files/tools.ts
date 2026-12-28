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

const fileNameDesc = "文件名（含扩展名，不含目录路径、斜杠或首尾空白）。";
const ttlDesc =
  "文件保留秒数；省略时保留 72 小时，到期后文件与所有短链一并失效。";
const linkTtlDesc =
  "所签发短链的寿命秒数；短链到期时间不会超过文件自身的到期时间。";
const share = {
  create_link: z
    .boolean()
    .default(false)
    .describe("同时签发一条下载短链，链接完整地址只在本次响应出现一次。"),
  link_ttl_sec: desc(linkTTL, linkTtlDesc),
};
const saved = { file, link: issued.optional() };

const fileId = (text: string) => desc(id, text);

export const tools = [
  def(
    "put_file",
    "暂存文本与图片",
    "直存 UTF-8 文本（不超 48 KiB）、base64 二进制（解码后不超 32 KiB）或本次运行的图片句柄，可选顺带签发下载短链。体量超出直存限额时改用 create_upload。",
    z
      .strictObject({
        name: desc(name, fileNameDesc),
        mime_type: desc(
          mime.optional(),
          "小写 MIME 类型（不带参数）；文本省略按 text/plain、二进制省略按 application/octet-stream，传句柄时需与图片一致或省略。",
        ),
        content: z
          .string()
          .optional()
          .describe(
            "要保存的文本或 base64 字符串；与 media_handle 二选一传入。",
          ),
        encoding: z
          .enum(["utf8", "base64"])
          .default("utf8")
          .describe(
            "content 的编码格式：utf8 为纯文本、base64 为编码后的二进制；用 media_handle 时忽略。",
          ),
        media_handle: desc(
          handle.optional(),
          "本次 run_code 结果中 images 项的图片句柄对象（含 $media）；与 content 二选一，跨次运行失效。",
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
    "为大文件或二进制预留空间并返回签名上传地址 upload_url，上传窗口约 5 分钟且不晚于文件到期时间。适合超出 put_file 直存限额的文件。",
    z.strictObject({
      ...upload.shape,
      name: desc(name, fileNameDesc),
      mime_type: desc(
        mime,
        "文件的小写 MIME 类型；后续 PUT 上传时 Content-Type 需与此一致。",
      ),
      size_bytes: desc(
        upload.shape.size_bytes,
        "待上传文件的精确字节数，用于预留空间与入库校验；PUT 请求体大小需一致。",
      ),
      ttl_sec: desc(
        ttl.optional(),
        ttlDesc + " 设置过短时上传窗口也随之缩短。",
      ),
    }),
    { file_id: id, upload_url: z.string(), expires_at: z.int() },
  ),
  def(
    "complete_upload",
    "确认上传入库",
    "确认 upload_url 的 PUT 已完成并校验文件字节数，转为可读取、可分享的文件。重复确认幂等：已入库文件重调不会重复签发短链。",
    z.strictObject({
      file_id: fileId("create_upload 返回的待入库文件编号。"),
      ...share,
    }),
    saved,
    "0010",
  ),
  def(
    "list_files",
    "浏览储物柜文件",
    "按媒体大类、来源服务或文件名子串分页查找未过期且已入库的文件，按创建时间从新到旧排列；不包含尚未完成上传的预留记录。",
    z.strictObject({
      kind: desc(
        listing.shape.kind,
        "按媒体大类筛选：image 图片、audio 音频、video 视频、text 文本、binary 二进制。",
      ),
      source_service: desc(
        listing.shape.source_service,
        "按保存来源筛选，如 files 表示通过储物柜工具直接存入的文件。",
      ),
      query: desc(
        listing.shape.query,
        "匹配文件名中包含的子串，不区分英文大小写。",
      ),
      cursor: desc(
        listing.shape.cursor,
        "上一页返回的 next_cursor 原样回传；翻页时保持筛选条件不变。",
      ),
      limit: desc(listing.shape.limit, "每页返回的文件条数。"),
    }),
    { items: z.array(file), next_cursor: z.string().nullable() },
    "1010",
  ),
  def(
    "get_file",
    "读取与预览文件",
    "查看文件元数据与仍有效的短链摘要，或用 text 预览文本片段、image 预览图片。这里不重复返回完整下载地址，需要地址时调 create_link。",
    z.strictObject({
      file_id: fileId(
        "目标文件编号，取自 list_files、put_file 或 complete_upload；过期或已删会报未找到。",
      ),
      mode: z
        .enum(["meta", "text", "image"])
        .default("meta")
        .describe(
          "meta 只取信息；text 读文本片段（限 text 类文件）；image 预览图片（限 image 类且不超 4 MiB）。",
        ),
      offset: z
        .int()
        .min(0)
        .default(0)
        .describe("mode=text 时的起始字符位置，续页传上一页 next_offset。"),
      max_chars: z
        .int()
        .min(1)
        .max(48000)
        .default(48000)
        .describe(
          "mode=text 的目标预览字符数；也会受单次返回体积预算约束，未读完看 next_offset。",
        ),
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
    "把未过期文件的到期时间重设为从当前起算的 ttl_sec；新到期时间不能越过文件创建后 30 天，已签发短链的到期时间不变。",
    z.strictObject({
      file_id: fileId("要延寿的文件编号，来自 list_files 或 get_file。"),
      ttl_sec: desc(
        ttl,
        "从当前时刻重新计算的保留秒数；越过文件创建后 30 天边界会被拒绝。",
      ),
    }),
    { file },
    "0000",
  ),
  def(
    "delete_file",
    "删除储物柜文件",
    "彻底删除文件内容与记录，并使该文件的所有下载短链失效。操作不可恢复；已过期或已删除的文件返回 deleted=false。",
    z.strictObject({
      file_id: fileId("要彻底删除的文件编号，确认不再需要取回或下载。"),
    }),
    { deleted: z.boolean() },
    "0110",
  ),
  def(
    "create_link",
    "签发下载短链",
    "为有效文件生成可撤销的下载短链，完整地址只在本次响应展示一次。链接到期不超过文件自身到期时间，此后可用 link_id 撤销。",
    z.strictObject({
      ...linkInput.shape,
      file_id: fileId("要签发短链的文件编号，来自 list_files 或 get_file。"),
      ttl_sec: desc(linkTTL, linkTtlDesc),
      filename: desc(
        name.optional(),
        "下载时展示给接收者的文件名；省略沿用文件原名。",
      ),
    }),
    { link: issued },
  ),
  def(
    "revoke_link",
    "撤销下载短链",
    "撤销一条指定短链或某文件的全部有效短链（两者只传其一）。撤销后立即无法下载，不影响文件本体与保留期限。",
    z
      .strictObject({
        file_id: desc(
          id,
          "撤销该文件下全部有效短链时传入；与 link_id 二选一。",
        ).optional(),
        link_id: desc(
          id,
          "只撤销单条短链时传，取签发结果或 get_file 的 links 项；与 file_id 二选一。",
        ).optional(),
      })
      .refine((a) => !!a.file_id !== !!a.link_id),
    { revoked: z.int() },
    "0110",
  ),
];
