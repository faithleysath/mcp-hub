import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import type { Bill } from "../policy/credits";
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
  bill: Bill;
  id: string | number;
  tool: string;
  data: { params: { arguments: unknown } };
  body: Uint8Array;
  miss: () => Promise<void>;
  sandbox: boolean;
  fail: (status: number, message: string) => Response;
};

export const adapters: Record<ServiceSlug, (call: Call) => Promise<Response>> =
  {
    "netease-music": ({ id, tool, data, miss, ctx, signal }) =>
      netease(id, tool, data.params.arguments ?? {}, miss, ctx, signal),
    "tomato-novel": ({
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
      bill,
      miss,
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
        bill,
        miss,
        sandbox,
      ),
    async bilibili({
      env,
      ctx,
      signal,
      id,
      tool,
      data,
      body,
      bill,
      miss,
      fail,
    }) {
      const media = mediaTools.get(tool);
      if (!media)
        return remote(signal, env.BILIBILI_ORIGIN_KEY, {
          data,
          body,
          id,
          tool,
          ctx,
          miss,
        });
      if (String(id).length > 256) return fail(400, "Invalid id");
      if (!env.IP_SALT || !env.BILIBILI_ORIGIN_KEY)
        return fail(503, "Service unavailable");
      return mediaCall(env, id, media, data.params.arguments, bill, signal);
    },
  };
