import type { ServiceSlug } from "../../shared/services";
import type { Env } from "../env";
import { sha256Hex } from "../../shared/crypto";
import { mediaCall } from "../features/media";
import { remote } from "./bilibili";
import { tomato } from "./tomato";
import { netease } from "./netease";

type Call = {
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;
  ip: string;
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
    "netease-music": ({ id, tool, data, miss }) =>
      netease(id, tool, data.params.arguments ?? {}, miss),
    "tomato-novel": ({
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
      ip,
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
        ip,
        miss,
        sandbox,
      ),
    async bilibili({ env, ctx, signal, id, tool, data, body, ip, miss, fail }) {
      if (!["bili_frames", "bili_overview", "bili_transcript"].includes(tool))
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
      return mediaCall(
        env,
        id,
        tool.slice(5),
        data.params.arguments,
        ip.startsWith("user:") ? ip : await sha256Hex(env.IP_SALT + ":" + ip),
        miss,
      );
    },
  };
