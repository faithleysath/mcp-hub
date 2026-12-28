import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import { tomato } from "./tomato";
import { tools as fileTools } from "../../servers/files/tools";
import { tools as aiTools } from "../../servers/ai/tools";
import { tools as musicTools } from "../../servers/netease-music/tools";
import { tools as biliTools } from "../../servers/bilibili/tools";
import { files } from "../features/files";
import { Fault } from "../policy/dependencies";
import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { type ServiceManifest } from "../../shared/mcp";
import { z } from "zod";
import { encodeImage, type Media, type ToolResponse } from "../codemode/vault";
type Call = {
  internal?: boolean;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;

  id: string | number;
  tool: string;
  data: { params: { arguments: unknown } };
  body: Uint8Array;
};

async function inline(
  call: Call,
  tools: ServiceManifest["tools"],
  run: (a: any, images: Media[]) => Promise<any>,
) {
  const { id, tool, data } = call;
  const images: Media[] = [];
  try {
    const def = tools.find((t) => t.name === tool);
    if (!def) throw new Fault();
    const parsed = def.inputSchemaObj.safeParse(data.params.arguments ?? {});
    if (!parsed.success) throw new Fault();
    const args = parsed.data;
    if (args.media_handle && !call.env.media) throw new Fault();
    const value = await run(args, images);
    if (value instanceof Response) return value;
    const structuredContent = def.output.parse({
      freshness: makeFreshness(0),
      ...value,
    });
    const headers = {
      "X-MCP-Outcome": "ok",
      "X-MCP-Cache": value.freshness?.cached ? "hit" : "miss",
    };
    if (call.internal)
      return Object.assign(new Response(null, { headers }), {
        inline: { structuredContent, images },
      });
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          structuredContent,
          content: [
            { type: "text", text: JSON.stringify(structuredContent) },
            ...images.map(encodeImage),
          ],
        },
      },
      { headers },
    );
  } catch (e) {
    const code =
      e instanceof Fault
        ? e.code
        : e instanceof z.ZodError
          ? "INVALID_RESPONSE"
          : "REQUEST_FAILED";
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(toolFailure(code, code, false)),
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
  }
}
type Adapter = (c: Call) => Promise<ToolResponse>;
function echo(service: ServiceSlug, tools: ServiceManifest["tools"]): Adapter {
  return (c) =>
    inline(c, tools, async ({ message }) => ({ echo: message, service }));
}
export const adapters: Record<ServiceSlug, Adapter> = {
  files: (c) =>
    inline(c, fileTools, (a, i) => files(c.env, c.tool, a, i, c.signal)),
  ai: echo("ai", aiTools),
  "tomato-novel": (c) => tomato(c),
  bilibili: echo("bilibili", biliTools),
  "netease-music": echo("netease-music", musicTools),
};
