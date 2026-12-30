import { failureCodes } from "./failure";
import { z } from "zod";
export const searchArgs = z.strictObject({
  query: z.string().optional(),
  service: z.string().optional(),
  tool: z.string().optional(),
  limit: z.int().min(1).max(50).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional(),
  detail: z.boolean().optional(),
});
export const runArgs = z.strictObject({
  code: z.string().min(1),
});
function inputSchema(args: z.ZodObject) {
  const { $schema, ...schema } = z.toJSONSchema(args, {
    target: "draft-2020-12",
    io: "input",
  });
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
    annotations: readOnly,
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
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: inputSchema(runArgs),
    outputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["value", "logs"],
      properties: {
        value: {},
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
