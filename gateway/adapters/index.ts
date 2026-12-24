import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import { mediaCall } from "../features/media";
import { remote } from "./bilibili";
import { tomato } from "./tomato";
import { netease } from "./netease";

const mediaTools = new Map<string, "frames" | "overview" | "transcript">([
  ["get_frames", "frames"],
  ["get_overview", "overview"],
  ["get_transcript", "transcript"],
]);
type Call = {
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;
  model: string;
  sandbox: boolean;
  id: string | number;
  tool: string;
  data: { params: { arguments: unknown } };
  body: Uint8Array;

  fail: (status: number, message: string) => Response;
};

export const adapters: Record<ServiceSlug, (call: Call) => Promise<Response>> =
  {
    "netease-music": ({ id, tool, data, ctx, signal }) =>
      netease(id, tool, data.params.arguments ?? {}, ctx, signal),
    "tomato-novel": ({
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
      model,
      sandbox,
    }) =>
      tomato(
        env,
        ctx,
        headers,
        signal,
        id,
        tool,
        data.params.arguments,
        body,
        model,
        sandbox,
      ),
    async bilibili({ env, ctx, signal, id, tool, data, body, fail }) {
      const media = mediaTools.get(tool);
      if (!media)
        return remote(signal, env.BILIBILI_ORIGIN_KEY, {
          data,
          body,
          id,
          tool,
          ctx,
        });
      if (String(id).length > 256) return fail(400, "Invalid id");
      if (!env.BILIBILI_ORIGIN_KEY) return fail(503, "Service unavailable");
      return mediaCall(env, id, media, data.params.arguments, signal);
    },
  };
