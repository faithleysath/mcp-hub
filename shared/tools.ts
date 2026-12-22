import { z } from "zod";
const id = z.union([z.string().regex(/^\d{1,20}$/), z.int().nonnegative()]);
export const digestArgs = z.strictObject({
  item_id: id.describe("来自 get_book_directory 的章节 ID，长 ID 请用字符串"),
  book_id: id.optional().describe("可选作品 ID，仅作上下文，不参与章节定位"),
});
const short = (max: number) => z.string().trim().min(1).max(max);
export const plot = z.strictObject({
  summary: short(150).min(90),
  key_events: z.array(short(40)).min(2).max(4),
  characters: z.array(short(20)).max(8),
  cliffhanger: short(60).nullable(),
});
const response = plot.extend({
  item_id: z.string(),
  title: z.string().optional(),
  summary: short(320),
  key_events: z.array(short(150)).min(2).max(4),
  source: z.enum(["ai", "fallback"]),
  cached: z.boolean(),
});
export const digestTool = {
  name: "get_chapter_digest",
  title: "章节梗概",
  description:
    "按章节 item_id 提炼约 100–150 字剧情、关键事件、人物与章末悬念（含剧透）。长章采样首尾；额度不足或模型异常时返回原文摘录，source 为 fallback。",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: z.toJSONSchema(digestArgs, { target: "draft-7" }),
  outputSchema: z.toJSONSchema(response, { target: "draft-7" }),
};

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
const batchResponse = z.strictObject({
  items: z.array(response).max(20),
  pending_item_ids: z.array(z.string().regex(/^\d{6,24}$/)).max(20),
  counts: z.strictObject({
    requested: count,
    cached: count,
    generated: count.max(5),
    fallback: count.max(5),
    pending: count,
  }),
});
export const digestsTool = {
  name: "get_chapter_digests",
  title: "批量章节梗概",
  description:
    "按输入顺序去重，批量返回章节剧情、事件、人物和悬念（含剧透）。先查全部缓存，默认再处理 3 章，最多 5 章，0 仅查缓存。额度不足或模型异常时摘录首尾；剩余章节可用 pending_item_ids 继续请求。",
  annotations: digestTool.annotations,
  inputSchema: z.toJSONSchema(digestsArgs, { target: "draft-7", io: "input" }),
  outputSchema: z.toJSONSchema(batchResponse, { target: "draft-7" }),
};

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
      "All space-separated terms must match, ignoring case and treating - and _ as equivalent. Set detail=true for full schemas. Signatures show the automatically unwrapped value you get after await.",
    inputSchema: z.toJSONSchema(searchArgs, { target: "draft-7" }),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["tools"],
      properties: {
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
      "Use return await hub.<service>.<tool>(args) for unwrapped results without JSON.parse; catch ToolError with try/catch. Filter fields in JavaScript to keep {value, logs} within 16 KiB and explicitly return a value or get null. The read-only sandbox allows 6 calls in 25 seconds with no network, timers, or feedback.",
    inputSchema: z.toJSONSchema(runArgs, { target: "draft-7" }),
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
