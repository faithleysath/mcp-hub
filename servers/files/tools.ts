import { z } from "zod";
import { readTool, writeTool } from "../../shared/mcp";
import { freshnessSchema } from "../../shared/contracts";
import {
  fileObject as fileSchema,
  serviceSlugs,
  fileKind,
  size,
  issued as issuedSchema,
  link as linkSchema,
  fileId,
  linkId,
  linkTTL,
  ttl,
  mime,
  name,
  listing,
} from "../../shared/files";

function output<S extends z.ZodRawShape>(shape: S) {
  return z.strictObject({
    ...shape,
    freshness: freshnessSchema.describe("数据采集时间与缓存有效期"),
  });
}
const file = fileSchema.extend({
  kind: fileSchema.shape.kind.describe("决定可用预览方式的文件类别"),
  created_at: fileSchema.shape.created_at.describe("文件创建的毫秒时间戳"),
  expires_at: fileSchema.shape.expires_at.describe("文件失效的毫秒时间戳"),
  mime_type: mime.describe("媒体类型。"),
  size_bytes: size.describe("文件字节数。"),
  content_index: fileSchema.shape.content_index.describe(
    "附带图片在响应内容中的位置，从一开始计数。",
  ),
  source_service:
    fileSchema.shape.source_service.describe("产出文件的服务标识。"),
  file_id: fileId.describe("储物柜内的稳定引用，区别于下载短链。"),
  name: name.describe("入库时保留的名称，不含路径。"),
});
const pending = file
  .omit({ size_bytes: true, etag: true, content_index: true })
  .extend({
    state: z.literal("pending").describe("尚待完成的直传预留"),
    max_bytes: size.describe("已预留的字节数"),
    upload_until: z.int().describe("直传截止时间，毫秒时间戳"),
  });
const inspectable = z.union([file, pending]);
const linkCursor = z.string().regex(/^\d{13}:l_[0-9a-z]{12}$/);
const linkFields = {
  created_at: linkSchema.shape.created_at.describe("签发短链的毫秒时间戳"),
  expires_at: linkSchema.shape.expires_at.describe("短链失效的毫秒时间戳"),
  link_id: linkId.describe("撤销单条分享时使用的标识。"),
  filename: name.describe("下载文件名。"),
};
const link = linkSchema.extend(linkFields);
const issued = issuedSchema.extend({
  ...linkFields,
  url: issuedSchema.shape.url.describe(
    "完整下载地址仅在本次签发时显示。请勿记录到日志或未经授权分享。",
  ),
});
const saved = {
  file: file.describe("入库文件的元数据"),
  link: issued.optional().describe("已签发的下载短链"),
};

export const tools = [
  writeTool({
    name: "fetch_file",
    title: "抓取公开文件",
    description:
      "从用户授权且不含私有数据的公开 HTTPS 地址拉取文件到储物柜，单文件限 50 MiB，最多两路并发。返回文件编号，预览或分享需另行调用工具。",
    input: z.strictObject({
      url: z
        .string()
        .min(1)
        .max(2048)
        .describe("可公开访问的 HTTPS 文件地址。"),
      name: name
        .optional()
        .describe(
          "优先使用此名称，否则取响应头中安全的 UTF-8 filename* 或 filename，缺失或无效时用中性名称。",
        ),
      mime_type: mime
        .optional()
        .describe(
          "小写媒体类型，不含 charset 等参数，须与已识别的文件特征一致。",
        ),
      ttl_sec: ttl.optional().describe("保留时长，单位为秒。"),
    }),
    output: output({ file: file.describe("入库文件的元数据") }),
    openWorld: true,
    destructive: false,
    idempotent: false,
    confirmation: "caller",
  }),
  writeTool({
    name: "put_file",
    title: "直存小文件",
    description:
      "保存小文本或编码内容，返回 file_id，未填媒体类型时自动判断。已有公开 HTTPS 地址用 fetch_file，较大文件用 create_upload。仅明确要求时签链，持链即可下载。",
    input: z.strictObject({
      name: name.describe("带扩展名的文件名，不含路径或首尾空白。"),
      mime_type: mime
        .optional()
        .describe("无参数的小写媒体类型，省略时自动推断。"),
      content: z
        .string()
        .min(1)
        .describe("文件内容，UTF-8 文本限 64 KiB，base64 解码后限 48 KiB。"),
      encoding: z
        .enum(["utf8", "base64"])
        .default("utf8")
        .describe("正文编码方式，二进制内容请先转为 base64。"),
      ttl_sec: ttl.optional().describe("保留时长，单位为秒。"),
      create_link: z
        .boolean()
        .default(false)
        .describe("入库时一并签发下载短链。"),
      link_ttl_sec: linkTTL.describe(
        "短链有效秒数，仅在 create_link 为 true 时生效。",
      ),
    }),
    output: output(saved),
    openWorld: false,
    destructive: false,
    idempotent: false,
    confirmation: "caller",
  }),
  writeTool({
    name: "create_upload",
    title: "申请大文件上传",
    description:
      "为大文件预留空间并获取临时直传请求。原样使用 upload 中的方法、地址与全部请求头上传原文件后，用 complete_upload 入库。",
    input: z.strictObject({
      name: name.describe("带扩展名的文件名，不含路径或首尾空白。"),
      mime_type: mime.describe(
        "无参数的小写媒体类型，须与 upload.headers 中的 Content-Type 一致。",
      ),
      size_bytes: size.describe("原文件的精确字节数，入库时会严格核对。"),
      ttl_sec: ttl.optional().describe("文件保留时长，单位为秒。"),
    }),
    output: output({
      file_id: fileId.describe("预留的文件编号。"),
      upload: z
        .strictObject({
          method: z.literal("PUT").describe("上传使用的 HTTP 方法。"),
          url: z.string().describe("一次性临时上传地址，切勿写入日志。"),
          headers: z
            .array(
              z.strictObject({
                name: z.string().describe("请求头名称。"),
                value: z.string().describe("请求头取值。"),
              }),
            )
            .describe("上传时必须原样携带的全部请求头。"),
          expires_at: z.int().describe("上传地址失效的毫秒时间戳。"),
        })
        .describe("客户端发起直传所需的完整请求参数。"),
    }),
    openWorld: false,
    destructive: false,
    idempotent: false,
    confirmation: "caller",
  }),
  writeTool({
    name: "complete_upload",
    title: "确认上传入库",
    description:
      "直传完成后核验字节数并入库。仅明确要求时签链，持链即可下载。已入库文件重复确认只返回文件信息，不重复签链。",
    input: z.strictObject({
      file_id: fileId.describe("预留上传取得的文件编号。"),
      create_link: z
        .boolean()
        .default(false)
        .describe("确认入库时顺带签发下载短链。"),
      link_ttl_sec: linkTTL.describe(
        "短链有效秒数，仅在 create_link 为 true 时生效。",
      ),
    }),
    output: output(saved),
    openWorld: false,
    destructive: false,
    idempotent: true,
    confirmation: "caller",
  }),
  readTool({
    name: "list_files",
    title: "浏览储物柜文件",
    description:
      "按创建时间倒序查未过期文件或有效直传预留。用 pending 找回上传编号，放弃上传可用 delete_files，查看所有有效分享用 list_links。",
    input: z.strictObject({
      state: z
        .enum(["ready", "pending"])
        .default("ready")
        .describe("默认已入库，pending 只查仍在直传窗口内的预留"),
      kind: fileKind
        .optional()
        .describe(
          "按文件类别筛选。JSON、XML、YAML 等结构化文本归入 text，SVG 归入 image，无法归类的文件归入 binary。",
        ),
      source_service: z
        .enum(serviceSlugs)
        .optional()
        .describe("按产出该文件的来源服务筛选。"),
      query: z
        .string()
        .max(180)
        .optional()
        .describe("文件名包含的子串，忽略英文大小写。"),
      cursor: listing.shape.cursor.describe(
        "翻页游标，填写上一页返回的 next_cursor。",
      ),
      limit: z
        .int()
        .min(1)
        .max(50)
        .default(20)
        .describe("本页返回的文件条数。"),
    }),
    output: output({
      items: z.array(inspectable).describe("本页文件或直传预留"),
      next_cursor: listing.shape.cursor
        .unwrap()
        .nullable()
        .describe("下一页的游标，末页为空。"),
    }),
    openWorld: false,
  }),
  readTool({
    name: "list_links",
    title: "查看有效分享",
    description:
      "按签发时间倒序分页核查所有文件仍有效的下载短链，仅返回摘要，不显示完整地址。查单个文件用 get_file，停止分享用 revoke_link。",
    input: z.strictObject({
      cursor: linkCursor.optional().describe("上一页的 next_cursor，首页省略"),
      limit: z
        .int()
        .min(1)
        .max(50)
        .default(20)
        .describe("本页最多返回的短链数"),
    }),
    output: output({
      items: z
        .array(link.extend({ file_id: fileId.describe("分享源文件编号") }))
        .describe("有效短链及对应文件编号"),
      next_cursor: linkCursor.nullable().describe("下一页游标，末页为空"),
    }),
    openWorld: false,
  }),
  readTool({
    name: "get_file",
    title: "查看与预览文件",
    description:
      "查询文件详情和有效短链摘要（直传预留仅限 meta），或直接预览文本与 2 MiB 内的常见光栅图片（含动图）。SVG 可按文本模式查看源码。签发新地址用 create_link。",
    input: z.strictObject({
      file_id: fileId.describe("要查看的文件编号。"),
      mode: z
        .enum(["meta", "text", "image"])
        .default("meta")
        .describe("查看方式：仅看信息、分页读文本或内联看图。"),
      offset: z
        .int()
        .min(0)
        .default(0)
        .describe("文本预览起始字符偏移，续读时填上次的 next_offset。"),
      max_chars: z
        .int()
        .min(1)
        .max(48000)
        .default(48000)
        .describe("目标字符数，实际长度受响应体积影响。"),
    }),
    output: output({
      file: inspectable.describe("已入库文件或有效直传预留的元数据"),
      links: z.array(link).describe("当前有效的下载短链摘要列表。"),
      text: z.string().optional().describe("文本模式返回的当前分段正文。"),
      has_more: z.boolean().optional().describe("文本模式是否还可续读。"),
      next_offset: z
        .int()
        .nullable()
        .optional()
        .describe("后续分段起始偏移，读完时为空。"),
    }),
    openWorld: false,
  }),
  readTool({
    name: "get_status",
    title: "查看储物柜容量",
    description:
      "查看储物柜当前已用空间、文件槽位、按来源服务的占用分布、大文件直传是否就绪以及各项体积与期限限制。",
    input: z.strictObject({}),
    output: output({
      storage: z
        .strictObject({
          used_bytes: z.int().describe("当前已占用的总字节数。"),
          max_bytes: z.int().describe("储物柜总容量上限字节数。"),
          available_bytes: z.int().describe("当前剩余可用字节数。"),
          ready_files: z.int().describe("已入库且未过期的文件数量。"),
          pending_files: z.int().describe("等待确认的预留上传数量。"),
          deleting_files: z.int().describe("等待清理的删除占位数量。"),
          total_slots_used: z.int().describe("已占用的文件槽位总数。"),
          max_files: z.int().describe("储物柜文件槽位总数上限。"),
          active_links: z.int().describe("当前有效的下载短链数量。"),
        })
        .describe("文件容量与槽位占用"),
      limits: z
        .strictObject({
          fetch_max_bytes: z
            .int()
            .describe("从公开地址拉取的单文件最大字节数。"),
          max_file_bytes: z.int().describe("单文件最大字节数。"),
          put_utf8_max_bytes: z.int().describe("直存 UTF-8 文本的字节上限。"),
          put_base64_max_bytes: z
            .int()
            .describe("直存二进制解码后的字节上限。"),
          append_max_bytes: z.int().describe("支持追加文本的文件总字节上限。"),
          image_preview_max_bytes: z
            .int()
            .describe("单张图片内联预览的字节上限。"),
          default_ttl_sec: z.int().describe("未指定保留期时的默认秒数。"),
          max_ttl_sec: z.int().describe("文件距创建时刻的最长保留秒数。"),
          max_link_ttl_sec: z.int().describe("单条下载短链的最长有效秒数。"),
        })
        .describe("各种存取方式的大小限制"),
      presign_available: z
        .boolean()
        .describe("大文件分步直传能力当前是否可用。"),
      by_service: z
        .array(
          z.strictObject({
            source_service: z.enum(serviceSlugs).describe("来源服务标识。"),
            file_count: z.int().describe("该服务当前有效文件数。"),
            total_bytes: z.int().describe("该服务当前占用字节数。"),
          }),
        )
        .describe("按来源服务汇总的有效文件统计。"),
    }),
    openWorld: false,
  }),
  writeTool({
    name: "update_file",
    title: "更新文件与续期",
    description:
      "修改文件名或媒体类型、延长保留期（最晚至创建后 30 天，不延长已有短链），或向 1 MiB 内的文本文件末尾追加内容。",
    input: z
      .strictObject({
        file_id: fileId.describe("要更新的文件编号。"),
        name: name.optional().describe("新的文件名，不含路径或首尾空白。"),
        mime_type: mime
          .optional()
          .describe("新的小写无参数媒体类型，会同步刷新文件类别。"),
        ttl_sec: ttl
          .optional()
          .describe(
            "从当前时刻起算的保留秒数。较短值不缩短期限，超过创建后 30 天会被拒绝。",
          ),
        append_text: z
          .string()
          .min(1)
          .optional()
          .describe("追加到文本文件末尾的 UTF-8 内容，单次限 64 KiB。"),
      })
      .refine(
        (a) =>
          a.name !== undefined ||
          a.mime_type !== undefined ||
          a.ttl_sec !== undefined ||
          a.append_text !== undefined,
      ),
    output: output({ file: file.describe("入库文件的元数据") }),
    openWorld: false,
    destructive: true,
    idempotent: false,
    confirmation: "caller",
  }),
  writeTool({
    name: "delete_files",
    title: "删除储物柜文件",
    description:
      "确认范围后永久删除文件或取消有效直传预留，关联短链失效，无法撤回。直传窗口关闭后释放预留占用。跳过已过期或不存在的编号。仅停止分享用 revoke_link。",
    input: z.strictObject({
      file_ids: z
        .array(fileId.describe("待删除的文件编号。"))
        .min(1)
        .max(20)
        .describe("待删除的文件编号列表。"),
    }),
    output: output({
      deleted_ids: z
        .array(fileId.describe("已删除的文件编号。"))
        .describe("本次实际完成删除的文件编号列表。"),
      deleted_count: z.int().describe("本次实际删除的文件总数。"),
    }),
    openWorld: false,
    destructive: true,
    idempotent: true,
    confirmation: "caller",
  }),
  writeTool({
    name: "create_link",
    title: "签发下载短链",
    description:
      "为已入库文件签发可撤销的短链，持链即可下载，有效期不超过文件到期时间。完整地址仅显示一次，不记日志。",
    input: z.strictObject({
      file_id: fileId.describe("要分享的文件编号。"),
      ttl_sec: linkTTL.describe("短链有效时长，单位为秒。"),
      filename: name
        .optional()
        .describe("下载时显示的文件名，省略则沿用原名。"),
    }),
    output: output({ link: issued.describe("已签发的下载短链") }),
    openWorld: false,
    destructive: false,
    idempotent: false,
    confirmation: "caller",
  }),
  writeTool({
    name: "revoke_link",
    title: "撤销下载短链",
    description:
      "立即停用指定短链或某文件的全部短链，文件本身保留。link_id 与 file_id 须且仅填其一，执行前先确认撤销范围。",
    input: z
      .strictObject({
        file_id: fileId.optional().describe("要撤销全部短链的文件编号。"),
        link_id: linkId.optional().describe("要单独停用的短链编号。"),
      })
      .refine((a) => !!a.file_id !== !!a.link_id, {
        message: "link_id 或 file_id 二选一，不能同时传入",
        params: { branch: true },
      }),
    output: output({ revoked: z.int().describe("本次实际停用的短链条数。") }),
    openWorld: false,
    destructive: true,
    idempotent: true,
    confirmation: "caller",
  }),
] as const;
