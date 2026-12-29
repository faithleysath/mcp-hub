import { failureCodes } from "./failure";
import { z } from "zod";
export const searchArgs = z.strictObject({
  query: z
    .string()
    .optional()
    .describe("按名称、别名、标签、摘要或工具定义搜索。"),
  service: z
    .string()
    .optional()
    .describe("服务标识，省略关键词可浏览该服务的工具。"),
  tool: z.string().optional().describe("完整的“服务.工具”标识或工具短名。"),
  limit: z.int().min(1).max(50).optional().describe("每页显示的工具数。"),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional()
    .describe("翻页时填写上一页的 next_cursor，保持筛选条件不变。"),
  detail: z
    .boolean()
    .optional()
    .describe("同时返回工具说明和完整的输入输出结构。"),
});
export const runArgs = z.strictObject({
  code: z
    .string()
    .min(1)
    .describe("填写异步 JavaScript 函数体，用 return 返回结果。"),
});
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
      "用空格分隔关键词，结果须匹配所有词。搜索忽略大小写，连字符与下划线等价。翻页时填写上一页的 next_cursor。",
    inputSchema: inputSchema(searchArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: [
        "items",
        "total",
        "limit",
        "returned",
        "cursor",
        "next_cursor",
        "service_instructions",
      ],
      properties: {
        total: { type: "integer", minimum: 0 },
        limit: { type: "integer" },
        returned: { type: "integer" },
        cursor: { type: ["string", "null"] },
        next_cursor: { type: ["string", "null"] },
        notice: { type: "string" },
        service_instructions: {
          type: "object",
          additionalProperties: { type: "string" },
        },
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "signature", "title"],
            properties: {
              signature: { type: "string" },
              title: { type: "string" },
              id: { type: "string" },
              service: { type: "string" },
              name: { type: "string" },
              description: { type: "string" },
              annotations: {
                type: "object",
                additionalProperties: false,
                required: Object.keys(readOnly),
                properties: Object.fromEntries(
                  Object.keys(readOnly).map((key) => [
                    key,
                    { type: "boolean" },
                  ]),
                ),
              },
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
    title: "Run JavaScript",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
    description:
      "用 hub.api() 或 search_tools 查找工具，搜索时保留用户原文。每次运行限 16 次调用、60 秒，输出限 32 KiB。已确认失败的调用列在 failed_calls 中。可捕获 ToolError，MetaError 会终止执行。跨工具传递文件编号，返回本次生成或预览的图片文件对象即可附图。",
    inputSchema: inputSchema(runArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["value", "logs"],
      properties: {
        value: { description: "脚本返回的 JSON 值，未返回时为 null。" },
        logs: { type: "array", items: { type: "string" } },
        failed_calls: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["seq", "tool", "code"],
            properties: {
              seq: { type: "integer", minimum: 1, maximum: 16 },
              tool: { type: "string" },
              code: { type: "string", enum: [...failureCodes] },
            },
          },
        },
      },
    },
  },
];
export const hub = { slug: "hub", kind: "hub", tools } as const;
