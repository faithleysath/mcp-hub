import { vaultConfigured } from "../policy/app-accounts";
import { hasLibrary } from "../policy/library";
import { hasBucket } from "../policy/files";
import { policy } from "../../shared/policy";
import { formatZodIssues } from "../../shared/issues";
import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import { tomato } from "./tomato";
import { tools as fileTools } from "../../servers/files/tools";
import { tools as aiTools } from "../../servers/ai/tools";
import { netease } from "./netease-music";
import { tools as biliTools } from "../../servers/bilibili/tools";
import { fileHandlers, type FileContext } from "./files";
import { guardFiles } from "../policy/files";
import { Fault } from "../policy/dependencies";
import { makeFreshness } from "../../shared/contracts";
import { reasons, toolFailure, LocalRejection } from "../../shared/failure";
import { type ToolDef, type Handlers, toolPolicy } from "../../shared/mcp";
import { z } from "zod";
import { attachImageBlocks, type ToolResponse } from "../codemode/images";
import type { StagedImage } from "../../shared/files-port";
import { createFilesPort } from "../policy/files";
export type Call = {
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

export async function inline<T extends readonly ToolDef[]>(
  call: Call,
  source: ServiceSlug,
  tools: T,
  handlers: Handlers<T, FileContext, "freshness">,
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
    call.signal.throwIfAborted();
    if (source === "files") guardFiles(call.env);
    // The matched definition owns both the parser and the handler key.
    const run = handlers[def.name as T[number]["name"]] as (
      args: unknown,
      ctx: FileContext,
    ) => Promise<object>;
    const value = await run(parsed.data, {
      env: call.env,
      signal: call.signal,
      raw: !call.internal || !!call.raw,
      files: createFilesPort(call.env, source, images, call.signal),
    });
    const structuredContent = def.output.parse({
      freshness: makeFreshness(0),
      ...value,
    });
    const headers = {
      "X-MCP-Outcome": "ok",
      "X-MCP-Cache": toolPolicy(def.annotations).bypassCache
        ? "bypass"
        : "miss",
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
              text: JSON.stringify(
                toolFailure(code, hint ?? reasons[code], false),
              ),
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
function echo(service: ServiceSlug, tools: typeof aiTools) {
  return adapter(
    (c) =>
      inline(c, service, tools, {
        echo: async ({ message }: { message: string }) => ({
          echo: message,
          service,
        }),
      }),
    () => true,
    service,
  );
}
function adapter(
  invoke: Adapter,
  ready: (env: Env) => boolean,
  placeholder?: ServiceSlug,
) {
  return Object.assign(invoke, { ready, placeholder });
}
export const adapters: Record<ServiceSlug, ReturnType<typeof adapter>> = {
  files: adapter(
    (c) => inline(c, "files", fileTools, fileHandlers),
    (env) => policy.upstreams.r2 !== false && hasBucket(env),
  ),
  "tomato-novel": adapter(
    tomato,
    (env) =>
      !!env.TOMATO_DB &&
      !!env.TOMATO_RUNTIME &&
      vaultConfigured(env) &&
      hasLibrary(env),
  ),
  ai: echo("ai", aiTools),
  bilibili: echo("bilibili", biliTools),
  "netease-music": adapter(
    netease,
    (env) => !!env.NETEASE_DB && vaultConfigured(env),
  ),
};
export function ready(slug: ServiceSlug, env: Env) {
  return (
    !!env.DB &&
    policy.services[slug]?.enabled !== false &&
    adapters[slug].ready(env)
  );
}
