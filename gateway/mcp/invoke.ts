import { type Entry } from "../../catalog";

import { tomato } from "../adapters/tomato";

import { remote } from "../adapters/bilibili";

import { mediaCall } from "../features/media";

import { limiter, Limited } from "../policy/limits";

import { netease } from "../adapters/netease";
import type { Env } from "../env";
import { sha256Hex as digest } from "../../shared/crypto";
export function error(
  status: number,
  message: string,
  id: string | number | null | undefined,
  retry?: number,
  code = status === 400 ? -32600 : -32000,
) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: { code, message },
    },
    { status, headers: retry ? { "Retry-After": String(retry) } : {} },
  );
}
type Trusted = {
  limits: ReturnType<typeof limiter>;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  ip: string;
  headers: Headers;
  id: string | number;
  modern?: boolean;
  direct?: (result: Record<string, unknown>) => object;
  finish: (
    res: Response,
    limited: boolean,
    e: Entry,
    tool: string,
    id: string | number | null,
    start: number,
  ) => Promise<Response>;
};
export async function invoke(
  trusted: Trusted,
  { e, tool, args }: { e: Entry; tool: string; args: unknown },
) {
  const { env, ctx, signal, ip, headers, id, direct } = trusted;
  const start = Date.now();
  const done = async (res: Response, limited = false) => {
    // Project only the external response, never cached values or run_code children.
    if (direct && res.status === 200) {
      const msg = await res.json<any>();
      if (msg.result) msg.result = direct(msg.result);
      res = Response.json(msg, { headers: res.headers });
    }
    return trusted.finish(res, limited, e, tool, id, start);
  };
  try {
    const miss = () => trusted.limits.miss(e.slug);
    if (!direct) {
      await trusted.limits.entry(e.slug, tool, true);
      signal.throwIfAborted();
    }
    const data = {
      jsonrpc: "2.0",
      method: "tools/call",
      id,
      params: { name: tool, arguments: args },
    };
    const body = new TextEncoder().encode(JSON.stringify(data));
    if (body.length > 65536) return done(error(413, "64 KiB maximum", id));
    if (e.kind === "inline")
      return done(await netease(id, tool, args ?? {}, miss));
    if (e.kind === "service")
      return done(
        await tomato(
          env,
          ctx,
          headers,
          signal,
          id,
          tool,
          data.params?.arguments,
          body,
          ip,
          miss,
          !direct,
        ),
      );
    if (
      e.slug === "bilibili" &&
      ["bili_frames", "bili_overview", "bili_transcript"].includes(tool)
    ) {
      if (String(id).length > 256)
        return done(
          error(400, "Invalid id", trusted.modern ? undefined : null),
        );
      if (!env.IP_SALT || !env.BILIBILI_ORIGIN_KEY)
        return done(error(503, "Service unavailable", id));
      return done(
        await mediaCall(
          env,
          id,
          tool.slice(5),
          data.params.arguments,
          ip.startsWith("user:") ? ip : await digest(env.IP_SALT + ":" + ip),
          miss,
        ),
      );
    }

    return done(
      await remote(signal, env.BILIBILI_ORIGIN_KEY, {
        data,
        body,
        id,
        tool,
        ctx,
        miss,
      }),
    );
  } catch (err) {
    if (err instanceof Limited)
      return done(error(429, err.message, id, err.retry), true);
    return done(error(502, "Service unavailable", id));
  }
}
