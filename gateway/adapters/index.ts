import { formatZodIssues } from "../../shared/issues";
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
import { toolFailure, LocalRejection } from "../../shared/failure";
import { type ServiceManifest } from "../../shared/mcp";
import { z } from "zod";
import { attachImageBlocks, type ToolResponse } from "../codemode/images";
import type { StagedImage, FilesPort } from "../../shared/files-port";
import { createFilesPort } from "../policy/files";
type Call = {
  internal?: boolean;
  raw?: boolean;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;

  id: string | number;
  tool: string;
  data: { params: { arguments: unknown } };
  body: Uint8Array;
};

export async function inline(
  call: Call,
  source: ServiceSlug,
  tools: ServiceManifest["tools"],
  run: (a: any, ctx: { files: FilesPort }) => Promise<any>,
) {
  const { id, tool, data } = call;
  const images: StagedImage[] = [];
  let hint: string | undefined;
  try {
    const def = tools.find((t) => t.name === tool);
    if (!def) throw new Fault();
    const parsed = def.inputSchemaObj.safeParse(data.params.arguments ?? {});
    if (!parsed.success) {
      hint = formatZodIssues(def.inputSchemaObj, parsed.error);
      throw new LocalRejection();
    }
    const args = parsed.data;
    const value = await run(args, {
      files: createFilesPort(call.env, source, images, call.signal),
    });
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
          content: await attachImageBlocks(structuredContent, images),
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
    const response: ToolResponse = Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(toolFailure(code, hint ?? code, false)),
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
    response.inlineError = {
      code,
      hint,
      noWrite: e instanceof LocalRejection ? true : undefined,
    };
    return response;
  }
}
type Adapter = (c: Call) => Promise<ToolResponse>;
function echo(service: ServiceSlug, tools: ServiceManifest["tools"]): Adapter {
  return (c) =>
    inline(c, service, tools, async ({ message }) => ({
      echo: message,
      service,
    }));
}
export const adapters: Record<ServiceSlug, Adapter> = {
  files: (c) =>
    inline(c, "files", fileTools, (a, ctx) =>
      files(c.env, c.tool, a, ctx.files, c.signal, !c.internal || !!c.raw),
    ),
  ai: echo("ai", aiTools),
  "tomato-novel": (c) => tomato(c),
  bilibili: echo("bilibili", biliTools),
  "netease-music": echo("netease-music", musicTools),
};
