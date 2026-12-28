import { z } from "zod";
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
export const searchArgs = z.strictObject({
  query: z
    .string()
    .optional()
    .describe("Matches names, aliases, tags, summaries, or definitions."),
  service: z
    .string()
    .optional()
    .describe("Service slug; omit query to browse."),
  tool: z.string().optional().describe("Exact service.tool ID or short name."),
  limit: z.int().min(1).max(50).optional().describe("Default 20."),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional()
    .describe("Previous next_cursor; keep filters."),
  detail: z
    .boolean()
    .optional()
    .describe("Include descriptions and full schemas alongside signatures."),
});
export const runArgs = z.strictObject({
  code: z.string().min(1).describe("Async JS body; return explicitly."),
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
      "Space-separated AND search (case-insensitive, - equals _); pass next_cursor to page.",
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
      "Use hub.api() or search_tools. Never translate user queries. Max 16 calls, 60s, 32 KiB output. Catch ToolError, not MetaError. Return image handles to export; handles work in this run only.",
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
];
export const hub = { slug: "hub", kind: "hub", tools } as const;
