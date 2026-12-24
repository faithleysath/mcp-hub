import { toolFailure } from "./failure";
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
  meta?: { ttl?: number; wasm?: boolean };
};
export function defineGatewayTool<I extends z.ZodObject>({
  input,
  ...def
}: Definition<I>) {
  return { ...def, inputSchemaObj: input };
}
export function defineTool<I extends z.ZodObject, C>(
  def: Definition<I> & {
    handler: (args: z.output<I>, context: C) => unknown;
  },
) {
  const { handler, ...schema } = def;
  return { ...defineGatewayTool(schema), handler };
}
type Tool<C> = ReturnType<typeof defineGatewayTool> & {
  handler?: (input: any, context: C) => unknown;
};
export type ServiceManifest<C = never> = {
  slug: string;
  serverInfo: { name: string; version: string };
  instructions?: string;
  tools: readonly Tool<C>[];
};
export function toToolSchema(tool: Tool<never>) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    annotations: tool.annotations ?? READ_ONLY,
    inputSchema: z.toJSONSchema(tool.inputSchemaObj, { io: "input" }),
    outputSchema: z.toJSONSchema(tool.output),
  };
}

export class ToolFault extends Error {}
export class TransportFault extends Error {
  constructor(
    readonly status: number,
    message = String(status),
    readonly reason: "BUSY" | "RATE_LIMITED" = "BUSY",
    readonly retryAfter = 10,
  ) {
    super(message);
  }
}
const content = (value: unknown) => [
  { type: "text" as const, text: JSON.stringify(value) },
];
type Data = Record<string, any>;
type Result = {
  content: ReturnType<typeof content>;
} & (
  | { structuredContent: Data; isError?: false }
  | { isError: true; outcome?: "timeout" }
);
type Options<C> = {
  invalid?: string;
  fail?: (error: unknown) => Result;
  aroundRun?: (
    tool: Tool<C>,
    input: Data,
    run: () => Promise<Data>,
  ) => Promise<Data>;
};

export function createExecutor<C>(
  tools: readonly Tool<C>[],
  options: Options<C> = {},
) {
  return async (name: string, args: unknown, context: C): Promise<Result> => {
    try {
      const tool = tools.find((t) => t.name === name);
      const parsed = tool?.inputSchemaObj.safeParse(args);
      if (!tool?.handler || !parsed?.success)
        throw new ToolFault(
          options.invalid ?? "Invalid tool or arguments; check tools/list",
        );
      const run = async () =>
        tool.output.parse(await tool.handler!(parsed.data, context));
      const data = options.aroundRun
        ? await options.aroundRun(tool, parsed.data, run)
        : await run();
      return { content: content(data), structuredContent: data };
    } catch (e) {
      if (e instanceof TransportFault) throw e;
      if (options.fail) return options.fail(e);
      const error =
        e instanceof ToolFault
          ? e.message
          : "Tool execution failed; retry later";
      return {
        isError: true,
        content: content(
          toolFailure(
            e instanceof ToolFault ? "INVALID_ARGUMENTS" : "REQUEST_FAILED",
            error,
            !(e instanceof ToolFault),
          ),
        ),
      };
    }
  };
}

// Only the internal hop speaks this fixed version. Public negotiation lives in gateway/mcp.
export function createRpcHandler<C>(
  manifest: ServiceManifest<C>,
  options: Options<C> & {
    health?: () => Promise<Response>;
    aroundCall?: (tool: Tool<C>, run: () => Promise<Result>) => Promise<Result>;
  } = {},
) {
  const { serverInfo, instructions, tools } = manifest;
  const info = {
    protocolVersion: "2025-11-25",
    capabilities: { tools: {} },
    serverInfo,
    instructions,
  };
  const execute = createExecutor(tools, options);
  return async (req: Request, context: C) => {
    const path = new URL(req.url).pathname;
    if (path === "/health" && req.method === "GET")
      return options.health?.() ?? Response.json({ ok: true });
    if (path !== "/mcp" || req.method !== "POST")
      return new Response(null, { status: 404 });
    const headers = new Headers({ "X-MCP-Outcome": "ok" });
    let id: string | number | null = null;
    const error = (
      code: number,
      message: string,
      status = 200,
      outcome = "error",
      retryAfter = 10,
    ) => {
      headers.set("X-MCP-Outcome", outcome);
      if (status === 429) headers.set("Retry-After", String(retryAfter));
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code,
            message,
            data: toolFailure(
              status === 429 ? outcome : status,
              message,
              status === 429 || status >= 500,
              status === 429 ? retryAfter : undefined,
            ),
          },
        },
        { status, headers },
      );
    };
    const data = await req.json<any>().catch(() => undefined);
    if (data === undefined) return error(-32700, "Parse error", 400);
    if (data?.jsonrpc !== "2.0" || typeof data.method !== "string")
      return error(-32600, "Invalid request", 400);
    if (data.id === undefined)
      return new Response(null, { status: 202, headers });
    if (typeof data.id !== "string" && typeof data.id !== "number")
      return error(-32600, "Invalid id", 400);
    id = data.id;
    let result;
    switch (data.method) {
      case "initialize":
        result = info;
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: tools.map(toToolSchema) };
        break;
      case "tools/call": {
        const { name, arguments: args = {} } = data.params ?? {};
        const tool = tools.find((t) => t.name === name);
        const run = () => execute(name, args, context);
        try {
          result =
            tool?.handler && options.aroundCall
              ? await options.aroundCall(tool, run)
              : await run();
          if (result.isError) {
            headers.set("X-MCP-Outcome", result.outcome ?? "tool_error");
            delete result.outcome;
          }
        } catch (e) {
          const status = e instanceof TransportFault ? e.status : 502;
          const outcome =
            status === 429
              ? e instanceof TransportFault && e.reason === "RATE_LIMITED"
                ? "rate_limited"
                : "busy"
              : status === 504
                ? "timeout"
                : "error";
          return error(
            -32000,
            outcome,
            status,
            outcome,
            e instanceof TransportFault ? e.retryAfter : undefined,
          );
        }
        break;
      }
      default:
        return error(-32601, "Method not found");
    }
    return Response.json({ jsonrpc: "2.0", id, result }, { headers });
  };
}
