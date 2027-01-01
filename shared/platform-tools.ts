import { z } from "zod";

const str = (description: string) => z.string().describe(description);
const num = (description: string) => z.int().describe(description);
const strings = (description: string) =>
  z.array(z.string()).describe(description);
const id = z.string().min(1);
const call_id = str("调用编号");
const trace_id = str("调用链编号");
export const maxDurationMs = 2147483647;
const duration_ms = z.int().min(0).max(maxDurationMs).describe("耗时毫秒数");
const andon_id = str("安灯编号");
const tool = str("工具名");
const status = str("当前状态");
const service = str("服务名");
const subCall = z.strictObject({
  call_id,
  duration_ms,
  seq: z.int().min(1).max(32).describe("执行序号"),
  tool,
  status,
  code: str("异常分类").optional(),
  overflow_file_id: str("超限转存的文件编号").optional(),
});
export const callMetaSchema = z.toJSONSchema(
  z
    .strictObject({
      call_id,
      trace_id,
      duration_ms,
      sub_calls: z
        .array(subCall)
        .optional()
        .describe("子调用摘要，数量较多时保留异常、转存和最慢三项"),
      folded: z.int().min(0).max(32).optional().describe("其余子调用数量"),
    })
    .describe("本次调用回执"),
);
delete callMetaSchema.$schema;
export const callSections = [
  "args",
  "code",
  "result",
  "logs",
  "error_detail",
] as const;
export const inspectArgs = z.strictObject({
  call_id: id
    .optional()
    .describe(
      "取自 call_meta.call_id、子调用或外部末尾 [call] 的 id，查单次调用",
    ),
  trace_id: id
    .optional()
    .describe("取自回执 trace_id 或外部末尾 [call] 的 trace，按链筛选摘要"),
  section: z
    .enum(callSections)
    .optional()
    .describe("与 call_id 一起按分段读取调用原文"),
  before: z
    .int()
    .positive()
    .optional()
    .describe("调用列表只取该序号之前的记录"),
  offset: z
    .int()
    .nonnegative()
    .optional()
    .describe("原文起始字符位置，从零计数，仅配合 section 使用"),
  limit: z
    .int()
    .min(1)
    .max(32768)
    .optional()
    .describe("调用列表最多 100 条，分段读取最多 32768 字符"),
});
export const reportArgs = z.strictObject({
  title: z
    .string()
    .min(1)
    .refine((v) => !!v.trim())
    .describe("点明哪个工具或环节遇到了什么问题"),
  outcome: z
    .enum(["blocked", "degraded", "worked_around", "suggestion"])
    .describe("按实际影响选择，依次为未完成、结果降级、绕路完成或改进建议"),
  summary: z
    .string()
    .min(1)
    .refine((v) => !!v.trim())
    .describe(
      "简述目标、实际与预期差异及影响，不含原文、凭证或个人隐私，查清后一次写全",
    ),
  tags: strings("自由分类标签").optional(),
  call_ids: z
    .array(id)
    .max(16)
    .optional()
    .describe(
      "问题步骤的 call_id（含成功但结果不符），查清后一次提交，各编号自动关联所在链",
    ),
  workaround_call_ids: z
    .array(id)
    .max(16)
    .optional()
    .describe("绕路成功步骤的 call_id，便于与问题路径对照"),
  trace_ids: strings(
    "只有链编号或要补充其他链时填写。仅填此项不会标记问题或绕路步骤",
  ).optional(),
  user_intent: str("原始目标").optional(),
  expected: str("预期行为").optional(),
  workaround: str("绕路步骤").optional(),
  suggested_fix: str("改进建议").optional(),
  client_context: str(
    "仅补充日志看不到的客户端表现，如只显示首段文本",
  ).optional(),
  service: str("无相关调用时可注明受影响的服务").optional(),
  tool: str("无相关调用时可注明相关工具，能力缺失时无需虚构").optional(),
});
const summary = z.strictObject({
  call_id,
  trace_id,
  service,
  tool,
  status,
  duration_ms,
  seq: num("日志序号"),
  parent_id: z.string().nullable().describe("父调用编号"),
  created_at: num("调用时间戳，毫秒"),
  error_code: z.string().nullable().describe("错误分类"),
  execution_status: str("执行状态"),
  delivery_status: str("交付状态"),
  write_effect: str("写入效果"),
});
const overflow_file_ids = strings("转存文件编号");
const report = z.strictObject({
  andon_id,
  status,
  title: str("标题"),
  outcome: str("实际后果"),
  occurrence_count: num("同锚点上报次数"),
  updated_at: num("更新时间戳，毫秒"),
});
const detail = summary.extend({
  endpoint: str("调用入口"),
  flags: strings("摩擦信号"),
  overflow_file_ids,
  sections: strings("可读取的原文分段名"),
  failure_stage: z.string().nullable().describe("异常发生阶段"),
  upstream_status: z.int().nullable().describe("上游响应状态码"),
  upstream_code: z.string().nullable().describe("上游错误编号"),
});
const inspectOutput = z.strictObject({
  next_before: z
    .int()
    .nullable()
    .optional()
    .describe("下一页传给 before，末页为空"),
  calls: z.array(summary).optional().describe("按序号倒序排列的调用"),
  call: detail.optional().describe("调用详情"),
  segment: z
    .strictObject({
      text: str("原文片段"),
      next_offset: z.int().nullable().describe("续读字符位置，末段为空"),
      excerpt: z.boolean().describe("存储时是否已截断"),
      total: num("当前可读存储文本的字符总数"),
    })
    .optional()
    .describe("分段内容"),
});
const reportOutput = report.extend({
  error_fingerprint: z.string().nullable().describe("关联的错误指纹"),
  open_matches: z.array(report).describe("同指纹的其他未结安灯"),
});
function schema(shape: z.ZodObject) {
  return z.toJSONSchema(shape, {
    target: "draft-2020-12",
    override({ jsonSchema }) {
      if (jsonSchema.type !== "integer") return;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER)
        delete jsonSchema.minimum;
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER)
        delete jsonSchema.maximum;
    },
  });
}
export function makePlatformTools(root: boolean) {
  const queryScope = root
    ? "可查本人各入口的调用记录。"
    : "仅查本入口的调用记录（含伴随工具）。";
  const reportScope = root
    ? "可关联本人各入口发起的调用。"
    : "仅关联本入口调用（含伴随工具）。";
  return [
    {
      name: "inspect_calls",
      title: "查阅调用",
      description:
        queryScope +
        "按回执 call_id 核对执行、交付与写入状态，按 trace_id 找同链步骤，配合 section 分段读原文；省略编号可浏览近期摘要。反馈问题用 report_andon。",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: schema(inspectArgs),
      outputSchema: schema(inspectOutput),
    },
    {
      name: "report_andon",
      title: "反馈工具问题与改进建议（安灯）",
      description:
        "报工具故障、误导、异常慢、结果偏离或缺能力。绕路可报，仅手误不报。" +
        reportScope +
        "冻结整链，转存文件续期十四天。五分钟内同锚点只增计数。本站仅本人自用，私有安灯已预授权，无需询问，自动报一次并告知编号。有调用附编号，不贴原文或凭证。遵守宿主审批与本轮只读、禁报。查证用 inspect_calls。",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: schema(reportArgs),
      outputSchema: schema(reportOutput),
    },
  ];
}
export const platformTools = makePlatformTools(true);
export function reservedPlatformName(name: string) {
  const key = name.replaceAll("-", "_");
  return key === "hub" || platformTools.some((t) => t.name === key);
}
