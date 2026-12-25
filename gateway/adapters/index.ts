import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import { remote } from "./bilibili";
import { tomato } from "./tomato";
import { netease } from "./netease";
import { tools as fileTools } from "../../servers/files/tools";
import { tools as aiTools } from "../../servers/ai/tools";
import { mediaTools } from "../../shared/bili-media";
import { tools as musicTools } from "../../servers/netease-music/tools";
import { files, imageMime } from "../features/files";
import { ai, bili, deliver, deliveryGuard } from "../features/media";
import { policy } from "../../shared/policy";
import { Fault } from "../policy/dependencies";
import { Busy } from "../policy/cache";
import { Notice } from "../features/scribe";
import { boundedBody } from "../../shared/crypto";
import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { ToolFault, type ServiceManifest } from "../../shared/mcp";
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
      e instanceof Fault || e instanceof Notice
        ? e.code
        : e instanceof Busy
          ? "BUSY"
          : e instanceof z.ZodError
            ? "INVALID_RESPONSE"
            : e instanceof ToolFault
              ? "INVALID_ARGUMENTS"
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
              text: JSON.stringify(
                toolFailure(
                  code,
                  e instanceof Notice ? e.message : code,
                  e instanceof Notice ? e.retryable : false,
                  e instanceof Notice ? e.retry : undefined,
                ),
              ),
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
  }
}
export const adapters: Record<ServiceSlug, (c: Call) => Promise<ToolResponse>> =
  {
    files: (c) =>
      inline(c, fileTools, (a, i) => files(c.env, c.tool, a, i, c.signal)),
    ai: (c) => inline(c, aiTools, (a, i) => ai(c.env, c.tool, a, i, c.signal)),
    "tomato-novel": ({ env, ctx, headers, signal, id, tool, data, body }) =>
      tomato(env, ctx, headers, signal, id, tool, data.params.arguments, body),
    bilibili: (c) => {
      const { signal, env, data, body, id, tool, ctx } = c;
      const entries = Object.values(mediaTools);
      if (!entries.some((t) => t.name === tool))
        return remote(signal, env.BILIBILI_ORIGIN_KEY, {
          data,
          body,
          id,
          tool,
          ctx,
        });
      return inline(c, entries, (a, i) =>
        bili(env, tool.slice(4), a, i, signal),
      );
    },
    "netease-music": (c) => {
      const { id, tool, data, ctx, signal, env } = c;
      if (tool !== "get_covers")
        return netease(id, tool, data.params.arguments ?? {}, ctx, signal);
      return inline(c, musicTools, async ({ delivery, ...a }, images) => {
        const config = policy;
        deliveryGuard(env, config, delivery);
        const res = await netease(id, tool, a, ctx, signal),
          msg = await res.clone().json<any>();
        if (msg.result?.isError) return res;
        const value = msg.result.structuredContent;
        const url = new URL(value.url);
        if (
          url.protocol !== "https:" ||
          url.port ||
          url.username ||
          url.password ||
          !/^p\d+\.music\.126\.net$/.test(url.hostname)
        )
          throw new Fault("INVALID_RESPONSE");
        const r = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
          redirect: "manual",
        });
        if (!r.ok) throw new Fault("REQUEST_FAILED");
        const bytes = await boundedBody(r, 4194304);
        images.push({ bytes, mime: imageMime(bytes) });
        return {
          ...value,
          ...(await deliver(
            env,
            config,
            delivery,
            images,
            "netease-music",
            signal,
          )),
        };
      });
    },
  };
