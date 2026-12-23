import { defineGatewayTool } from "./mcp";
import { freshnessSchema } from "./tomato";
import { z } from "zod";
const id = z.union([z.string().regex(/^\d{1,20}$/), z.int().nonnegative()]);
export const digestArgs = z.strictObject({
  item_id: id.describe("来自 get_book_directory 的章节 ID，长 ID 请用字符串"),
  book_id: id.optional().describe("可选作品 ID，仅作上下文，不参与章节定位"),
});
const short = (max: number) => z.string().trim().min(1).max(max);
export const plot = z.strictObject({
  summary: short(260).min(80),
  key_events: z.array(short(48)).min(2).max(5),
  characters: z.array(short(24)).max(8),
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
    "按章节 item_id 高密度提炼核心剧情、关键事件推进、人物与关系变化、伏笔线索与真实章末悬念（含剧透）。约 16,000 字内直出全章 coverage=full，超长章按序分段提炼再合并仍仅按 1 章计费；额度不足或模型异常时返回原文摘录（source=fallback，coverage=excerpt）。",
  input: digestArgs,
  output: response,
});

export type Digest = z.infer<typeof response>;
const batchId = z
  .union([z.string().regex(/^\d{6,24}$/), z.int().min(100000)])
  .transform(String);
export const digestsArgs = z.strictObject({
  item_ids: z
    .array(batchId)
    .min(1)
    .max(20)
    .describe("1–20 个章节 ID，长 ID 请用字符串"),
  book_id: batchId.optional().describe("可选作品 ID，仅作上下文"),
  max_generate: z
    .int()
    .min(0)
    .max(5)
    .default(3)
    .describe("最多处理几章未缓存正文，0 仅查缓存"),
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
    "按输入顺序去重，批量返回章节剧情、关键事件、人物与悬念（含剧透）。先查全部缓存，默认再处理 3 章，最多 5 章，0 仅查缓存。单章正文读取失败隔离进 failed_items 且不扣生成费；额度不足或模型异常时降级原文摘录；剩余章节可用 pending_item_ids 续查。",
  input: digestsArgs,
  output: batchResponse,
});

export const kinds = ["bug", "feature", "question"];
export const feedbackTool = {
  name: "submit_feedback",
  title: "提交公开反馈",
  description:
    "Only open or endorse a public GitHub issue with the user's explicit consent. Never include private information, credentials, or links.",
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
      kind: { type: "string", enum: kinds, description: "Feedback category." },
      summary: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description: "One-sentence summary.",
      },
      detail: {
        type: "string",
        minLength: 10,
        maxLength: 600,
        description:
          "Actual and expected behavior. Use 12–600 characters across all feedback text.",
      },
      tool_name: {
        type: "string",
        maxLength: 587,
        description: "Affected tool name.",
      },
      repro: {
        type: "string",
        maxLength: 587,
        description: "Steps to reproduce.",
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
    .describe(
      "Keywords in service names, aliases, tags, summaries, or tool definitions.",
    ),
  service: z.string().optional().describe("Exact service slug."),
  tool: z.string().optional().describe("Exact tool name."),
  limit: z.int().min(1).max(50).optional().describe("Page size (default 20)."),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional()
    .describe("Use nextCursor with the same filters."),
  detail: z
    .boolean()
    .optional()
    .describe(
      "Include full tool schemas instead of just titles and signatures.",
    ),
});
export const runArgs = z.strictObject({
  code: z
    .string()
    .min(1)
    .describe("Async JavaScript function body; explicitly return the result."),
});
export const feedbackServices = (slugs: string[]) => ["hub", ...slugs];
export const feedbackTargets = [
  ...feedbackServices(services.map((e) => e.slug)),
  "portal",
];
export const feedbackServiceDescription =
  "Use hub for search_tools, run_code, protocol, rate limits or custom endpoints; otherwise choose the affected service.";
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
      "Find tools by all space-separated terms (case-insensitive, - equals _); use nextCursor to page and detail=true for schemas.",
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
      "Discover with hub.api(), return await hub.<service>.<tool>(args) for unwrapped data, catch ToolError with try/catch, and select images with hub.images.keep(indices); 16 read-only calls, 60 seconds, 32 KiB for {value, logs}, receipts on failure.",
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
