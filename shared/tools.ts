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
    "AI 提炼单章剧情、事件、人物、设定与悬念（剧透），长章仍按一章计费。异常或直调额度不足降级原文摘录；run_code 额度不足直接抛 BUDGET_EXHAUSTED，不降级。",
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
    "按序去重批量返回 AI 梗概（剧透）；failed_items 不扣生成费，余量见 pending_item_ids。异常或直调额度不足降级原文摘录；run_code 额度不足直接抛 BUDGET_EXHAUSTED，不降级。",
  input: digestsArgs,
  output: batchResponse,
});

export const kinds = ["bug", "feature", "question"];
export const feedbackTool = {
  name: "submit_feedback",
  title: "Submit public feedback",
  description:
    "Create or upvote a public GitHub issue only with explicit user consent. Use 12–600 characters total for summary, detail, tool_name and repro, including spaces between fields. No secrets, links, domains or email addresses.",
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
      kind: { type: "string", enum: kinds, description: "Issue category." },
      summary: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description: "Brief issue title.",
      },
      detail: {
        type: "string",
        minLength: 10,
        maxLength: 600,
        description: "Expected and actual behavior, or the requested change.",
      },
      tool_name: {
        type: "string",
        description: "Affected tool name.",
        maxLength: 587,
      },
      repro: {
        type: "string",
        description: "Steps and sanitized arguments to reproduce the issue.",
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
  service: z
    .string()
    .optional()
    .describe("Service slug; omit query to browse."),
  tool: z.string().optional().describe("Exact tool name."),
  limit: z.int().min(1).max(50).optional().describe("Default 20."),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional()
    .describe("Previous nextCursor; keep filters."),
  detail: z
    .boolean()
    .optional()
    .describe("Include descriptions and full schemas alongside signatures."),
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
    title: "Find tools",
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
    title: "Run read-only JavaScript",
    annotations: { ...readOnly, openWorldHint: true, idempotentHint: false },
    description:
      "Use hub.api() or search_tools (short English terms, detail=true). Never translate user queries. Max 16 read-only calls, 60s, 32 KiB output; catch ToolError with try/catch. MetaError is uncatchable. hub.images.keep(indices) selects images.",
    inputSchema: inputSchema(runArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["value", "logs"],
      properties: {
        value: { description: "Returned JSON value, or null if omitted." },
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
