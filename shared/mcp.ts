import { z } from "zod";

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
type Definition<I extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  annotations?: typeof READ_ONLY;
  input: I;
  output: z.ZodObject;
};
export function defineGatewayTool<I extends z.ZodObject>({
  input,
  ...def
}: Definition<I>) {
  return { ...def, inputSchemaObj: input };
}
type Tool = ReturnType<typeof defineGatewayTool>;
export type ServiceManifest = {
  slug: string;
  serverInfo: { name: string; version: string };
  instructions?: string;
  tools: readonly Tool[];
};
export function toToolSchema(tool: Tool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    annotations: tool.annotations ?? READ_ONLY,
    inputSchema: z.toJSONSchema(tool.inputSchemaObj, { io: "input" }),
    outputSchema: z.toJSONSchema(tool.output),
  };
}
