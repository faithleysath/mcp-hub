import { defineGatewayTool } from "./mcp";
import { freshnessSchema } from "./tomato";
import { z } from "zod";
const id = z.union([z.string().regex(/^\d{1,20}$/), z.int().nonnegative()]);
export const digestArgs = z.strictObject({
  item_id: id,
  book_id: id.optional().describe("仅作上下文，不参与定位"),
});
const short = (max: number) => z.string().trim().min(1).max(max);
export const digestTerm = z.strictObject({
  name: short(24),
  note: short(24),
});
export const plot = z.strictObject({
  summary: short(260).min(80),
  key_events: z.array(short(48)).min(2).max(5),
  characters: z.array(short(24)).max(8),
  terms: z.array(digestTerm).max(6),
  cliffhanger: short(64).nullable(),
});
export const digestCoverage = z.enum(["full", "sampled", "excerpt"]);
const response = plot.extend({
  item_id: z.string(),
  title: z.string().optional(),
  summary: short(360),
  key_events: z.array(short(150)).min(2).max(5),
  source: z.enum(["ai", "fallback"]),
  coverage: digestCoverage,
  cached: z.boolean(),
  freshness: freshnessSchema,
});
export const digestTool = defineGatewayTool({
  name: "get_chapter_digest",
  title: "章节梗概",
  description:
    "AI 提炼单章剧情、事件、人物、专有设定与悬念（含剧透）；超长章自动分段合并仍按 1 章计费，异常或额度不足时降级原文摘录（source=fallback，coverage=excerpt）。",
  input: digestArgs,
  output: response,
});

export type Digest = z.infer<typeof response>;
const batchId = z
  .union([z.string().regex(/^\d{6,24}$/), z.int().min(100000)])
  .transform(String);
export const digestsArgs = z.strictObject({
  item_ids: z.array(batchId).min(1).max(20),
  book_id: batchId.optional().describe("仅作上下文"),
  max_generate: z
    .int()
    .min(0)
    .max(5)
    .default(3)
    .describe("最多新生成章数；0 仅查缓存"),
});
const count = z.int().min(0).max(20);
export const failedItemSchema = z.strictObject({
  item_id: z.string().regex(/^\d{6,24}$/),
  code: z.string(),
  retryable: z.boolean(),
});
const batchResponse = z.strictObject({
  items: z.array(response).max(20),
  pending_item_ids: z.array(z.string().regex(/^\d{6,24}$/)).max(20),
  failed_items: z.array(failedItemSchema).max(20),
  counts: z.strictObject({
    requested: count,
    cached: count,
    generated: count.max(5),
    fallback: count.max(5),
    failed: count.max(5),
    pending: count,
  }),
  freshness: freshnessSchema,
});
export const digestsTool = defineGatewayTool({
  name: "get_chapter_digests",
  title: "批量章节梗概",
  description:
    "按序去重批量返回章节 AI 梗概（含专有设定，含剧透）；失败章隔离进 failed_items 不扣生成费，余量见 pending_item_ids，异常降级原文摘录。",
  input: digestsArgs,
  output: batchResponse,
});

export const kinds = ["bug", "feature", "question"];
export const feedbackTool = {
  name: "submit_feedback",
  title: "提交公开反馈",
  description:
    "仅反馈工具 Bug、契约异常（如空页仍标有后续、字段矛盾）或明显设计障碍、功能缺口。用户明确要求，或你确认问题并征得用户同意后，才可创建或附议公开 GitHub Issue。附工具名、复现参数、预期与实际差异；勿含隐私、凭据或链接，偶发网络波动勿报。",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  outputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["decision", "message", "number", "url"],
    properties: {
      decision: { type: "string", enum: ["create", "duplicate"] },
      message: { type: "string" },
      number: { type: "integer", minimum: 1 },
      url: { type: "string" },
    },
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "summary", "detail"],
    properties: {
      kind: { type: "string", enum: kinds },
      summary: {
        type: "string",
        minLength: 1,
        maxLength: 80,
      },
      detail: {
        type: "string",
        minLength: 10,
        maxLength: 600,
        description:
          "Actual vs expected; 12–600 chars total across all fields.",
      },
      tool_name: {
        type: "string",
        maxLength: 587,
      },
      repro: {
        type: "string",
        maxLength: 587,
      },
    },
  },
};
export type Feedback = {
  kind: string;
  summary: string;
  detail: string;
  tool_name?: string;
  repro?: string;
};

import { services } from "./services";
export const searchArgs = z.strictObject({
  query: z
    .string()
    .optional()
    .describe("Matches names, aliases, tags, summaries, or definitions."),
  service: z.string().optional(),
  tool: z.string().optional(),
  limit: z.int().min(1).max(50).optional().describe("Default 20."),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional()
    .describe("Previous nextCursor; keep filters."),
  detail: z
    .boolean()
    .optional()
    .describe("Include full schemas instead of signatures."),
});
export const runArgs = z.strictObject({
  code: z.string().min(1).describe("Async JS body; return explicitly."),
});
export const feedbackServices = (slugs: string[]) => ["hub", ...slugs];
export const feedbackTargets = [
  ...feedbackServices(services.map((e) => e.slug)),
  "portal",
];
export const feedbackServiceDescription =
  "hub for gateway/meta/limits/endpoints; else affected service.";
const schema = feedbackTool.inputSchema;
function inputSchema(args: z.ZodObject) {
  const { $schema, ...schema } = z.toJSONSchema(args, { target: "draft-7" });
  return schema;
}
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const tools = [
  {
    name: "search_tools",
    title: "发现可用工具",
    annotations: readOnly,
    description:
      "Space-separated AND search (case-insensitive, - equals _); pass nextCursor to page.",
    inputSchema: inputSchema(searchArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["tools", "total"],
      properties: {
        total: { type: "integer", minimum: 0 },
        nextCursor: { type: "string" },
        notice: { type: "string" },
        tools: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["signature", "title"],
            properties: {
              signature: { type: "string" },
              title: { type: "string" },
              service: { type: "string" },
              name: { type: "string" },
              description: { type: "string" },
              inputSchema: { type: "object" },
              outputSchema: { type: "object" },
            },
          },
        },
      },
    },
  },
  {
    name: "run_code",
    title: "运行只读工具脚本",
    annotations: { ...readOnly, openWorldHint: true, idempotentHint: false },
    description:
      "Use hub.api(), await hub.<service>.<tool>(args) (unwrapped), catch ToolError with try/catch, hub.images.keep(indices); max 16 read-only calls, 60s, 32 KiB {value, logs}; receipts on failure.",
    inputSchema: inputSchema(runArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["value", "logs"],
      properties: {
        value: { description: "return 的 JSON 值，未返回时为 null" },
        logs: { type: "array", items: { type: "string" } },
      },
    },
  },
  {
    ...feedbackTool,
    inputSchema: {
      ...schema,
      required: ["service", ...schema.required],
      properties: {
        ...schema.properties,
        service: {
          type: "string",
          enum: feedbackServices(services.map((e) => e.slug)),
          description: feedbackServiceDescription,
        },
      },
    },
  },
];
export const hub = { slug: "hub", kind: "hub", tools } as const;
