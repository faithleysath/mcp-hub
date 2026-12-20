import { z } from "zod";
export const label = z.string().regex(/^[a-zA-Z0-9_.-]{1,80}$/);
export const object = z.record(z.string(), z.unknown());
export const manifest = z
  .object({
    bilibili: z.boolean(),
    tools: z
      .array(
        z.object({
          name: label,
          description: z.string().max(2048).optional(),
          inputSchema: z
            .object({
              type: z.literal("object"),
              properties: object.optional(),
              required: z.array(z.string()).optional(),
            })
            .passthrough(),
        }),
      )
      .max(40),
  })
  // Hibernating WebSocket attachments have a 2 KiB budget including the IDs.
  .refine((m) => JSON.stringify(m.tools.map((t) => t.name)).length <= 1500)
  .refine((m) => new Set(m.tools.map((t) => t.name)).size === m.tools.length);
export type Manifest = z.infer<typeof manifest>;
export const output = z.object({
  content: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({
          type: z.literal("image"),
          data: z.string(),
          mimeType: z.string(),
        }),
        z.object({
          type: z.literal("audio"),
          data: z.string(),
          mimeType: z.string(),
        }),
      ]),
    )
    .max(1024),
  structuredContent: object.optional(),
  isError: z.boolean().optional(),
});
export const invocation = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("http"),
      method: z.literal("GET"),
      url: z.string().max(4096),
      credentialProfile: z.literal("bilibili").optional(),
    })
    .strict(),
  z.object({ kind: z.literal("mcp"), name: label, args: object }).strict(),
]);
export type Invocation = z.infer<typeof invocation>;
export const proof = (id: string, time: string, nonce: string) =>
  [
    "mcp-hub:v1",
    "GET",
    "https://mcp.isok.dev/api/devices/ws",
    id,
    time,
    nonce,
  ].join("\n");
export const pairProof = (code: string, key: string) =>
  ["mcp-hub:pair:v1", code, key].join("\n");
export const size = (data: string) => new TextEncoder().encode(data).length;
