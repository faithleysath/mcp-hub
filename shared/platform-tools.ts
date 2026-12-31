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
export const inspectArgs = z.strictObject({
  resource: z
    .enum(["calls", "andon"])
    .optional()
    .describe("选择调用或安灯列表"),
  call_id: id
    .optional()
    .describe("查单次调用，配合安灯编号和分段名可读冻结原文"),
  trace_id: id.optional().describe("按调用链筛选"),
  error_fingerprint: id.optional().describe("按错误指纹筛选调用"),
  andon_id: id.optional().describe("查看安灯详情及冻结证据"),
  section: z
    .enum(["args", "code", "result", "logs", "error_detail", "discovery"])
    .optional()
    .describe("按调用编号读取参数、代码、结果、日志、错误详情或发现现场"),
  before: z
    .int()
    .positive()
    .optional()
    .describe("调用列表只取该序号之前的记录"),
  offset: z
    .int()
    .nonnegative()
    .optional()
    .describe("原文起始字符位置或安灯列表偏移，从零计数"),
  limit: z
    .int()
    .min(1)
    .max(32768)
    .optional()
    .describe("分段字符数或调用、安灯列表条数，列表至多一百条"),
});
export const reportArgs = z.strictObject({
  title: z
    .string()
    .min(1)
    .refine((v) => !!v.trim())
    .describe("问题短标题"),
  outcome: z
    .enum(["blocked", "degraded", "worked_around", "suggestion"])
    .describe("实际后果，依次为受阻、降级、绕路完成或改进建议"),
  summary: z
    .string()
    .min(1)
    .refine((v) => !!v.trim())
    .describe("可复现的现象及影响"),
  tags: strings("自由分类标签").optional(),
  call_ids: z.array(id).max(16).optional().describe("异常路径的调用编号"),
  workaround_call_ids: z
    .array(id)
    .max(16)
    .optional()
    .describe("成功绕路的调用编号"),
  trace_ids: strings("需要冻结的调用链编号").optional(),
  user_intent: str("原始目标").optional(),
  expected: str("预期行为").optional(),
  workaround: str("绕路步骤").optional(),
  suggested_fix: str("改进建议").optional(),
  client_context: str("客户端环境").optional(),
  service: service.optional(),
  tool: tool.optional(),
});
const summary = z.strictObject({
  call_id,
  trace_id,
  service,
  tool,
  status,
  duration_ms,
  seq: num("日志序号"),
  client_label: str("授权时登记的客户端名称，缺失时显示破折号"),
  mcp_version: z
    .string()
    .nullable()
    .describe("本次请求的 MCP 协议版本，未确定时为空"),
  endpoint: str("调用入口"),
  created_at: num("调用时间戳，毫秒"),
  flags: strings("摩擦信号"),
  error_code: z.string().nullable().describe("错误分类"),
  error_fingerprint: z.string().nullable().describe("错误指纹"),
  regression_of: z.string().nullable().describe("疑似回归对应的安灯编号"),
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
const discovery = z.strictObject({
  candidates: z
    .array(z.strictObject({ id: str("候选工具编号"), rank: num("匹配等级") }))
    .describe("排序后的候选工具"),
  offset: num("页首偏移"),
  limit: num("请求条数"),
  total: num("匹配总数"),
  returned: num("本页条数"),
  truncated: z.boolean().describe("是否有后续页"),
  stage: str("预算裁剪阶段"),
  budget: num("预算字节数"),
  bytes: num("本页业务字节数"),
});
const detail = summary.extend({
  parent_id: z.string().nullable().describe("父调用编号"),
  CF_VERSION: z.string().nullable().describe("构建版本"),
  worker_colo: z.string().nullable().describe("边缘机房"),
  isolate_cold_start: z.boolean().describe("是否冷启动"),
  approved_hash: z.string().nullable().describe("上游已审版本摘要"),
  d1_rows_read: num("数据库读取行数"),
  d1_rows_written: num("数据库写入行数"),
  occurrences_24h: num("近一天同指纹次数"),
  overflow_file_ids,
  spans: z
    .array(
      z.strictObject({
        stage: str("阶段名"),
        offset_ms: num("相对起始毫秒数"),
        duration_ms,
        pacing_ms: num("调度等待毫秒数").optional(),
      }),
    )
    .describe("各阶段耗时"),
  discovery: discovery.optional().describe("查找工具时的候选排序和预算现场"),
  failure_stage: z.string().nullable().describe("异常发生阶段"),
  upstream_status: z.int().nullable().describe("上游响应状态码"),
  upstream_code: z.string().nullable().describe("上游错误编号"),
  client_id: str("发起调用的 OAuth 客户端注册编号").optional(),
  user_agent: str("本次请求中客户端声明的软件标识，最多 256 个字符").optional(),
  has_payload: z.boolean().describe("是否保留分段原文"),
  metadata_json: str("完整索引和分段大小，格式为 JSON"),
});
const inspectOutput = z.strictObject({
  calls: z.array(summary).optional().describe("按序号倒序排列的调用"),
  call: detail.optional().describe("调用详情"),
  next_offset: z
    .int()
    .nullable()
    .optional()
    .describe("安灯列表续页偏移，末页为空"),
  reports: z.array(report).optional().describe("安灯列表"),
  andon: report
    .extend({
      overflow_file_ids,
      evidence: z
        .array(
          z.strictObject({
            call: summary
              .extend({
                parent_id: z.string().nullable().describe("父调用编号"),
              })
              .describe("冻结调用摘要"),
            overflow_file_ids,
            log_json: str("完整冻结索引，格式为 JSON"),
            events_json: str("用量明细，格式为 JSON"),
            spans: detail.shape.spans,
            sizes_json: str("原文字节数与摘录标记，格式为 JSON"),
          }),
        )
        .describe("冻结调用树"),
      regression_call_ids: strings("结单后在新版本疑似复发的调用编号"),
      report_json: str("完整上报现场与处置记录，格式为 JSON"),
      failure: strings("异常路径调用编号"),
      workaround: strings("绕路路径调用编号"),
      only_failure: strings("仅异常路径出现的步骤编号"),
      only_workaround: strings("仅绕路路径出现的步骤编号"),
    })
    .optional()
    .describe("安灯取证包"),
  segment: z
    .strictObject({
      text: str("原文片段"),
      next_offset: z.int().nullable().describe("续读字符位置，末段为空"),
      total: num("原文字符总数"),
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
  });
}
export function makePlatformTools(root: boolean) {
  const queryScope = root
    ? "可查本人各入口的调用和问题记录（安灯）。"
    : "仅查本入口的调用（含伴随工具）和问题记录（安灯）。";
  const reportScope = root
    ? "可关联本人各入口发起的调用。"
    : "仅关联经本入口发起的调用（含伴随工具）。";
  return [
    {
      name: "inspect_calls",
      title: "查阅调用与安灯",
      description:
        queryScope +
        "排查错误、耗时或写入结果时，按调用编号查看详情。省略编号可浏览近期摘要。安灯详情保留冻结调用树，可按分段续读证据。",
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
      title: "上报安灯",
      description:
        "上报工具受阻、降级、绕路或改进建议。" +
        reportScope +
        "关联调用会冻结整条调用链，转存文件续期十四天。五分钟内同锚点合并计数。查阅已有记录用 inspect_calls。",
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
