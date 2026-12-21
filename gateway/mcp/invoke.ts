import { type Entry } from "../../catalog";

import { tomato, sendTomato } from "../adapters/tomato";

import { remote } from "../adapters/bilibili";

import { mediaCall } from "../features/media";

import { limiter, Limited } from "../policy/limits";

import { netease } from "../adapters/netease";
import type { Env } from "../env";
import { sha256Hex as digest } from "../../shared/crypto";
import { handleRpc } from "../adapters/netease";
export function dispatch(
  e: Entry,
  env: Env,
  data: unknown,
  headers: Headers,
  body: Uint8Array,
  signal: AbortSignal,
) {
  return e.kind === "service"
    ? sendTomato(env, headers, body, signal)
    : handleRpc(data);
}
export function error(
  status: number,
  message: string,
  id: string | number | null,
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
  id: string | number | null;
  direct?: { data: any; body: Uint8Array };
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
  const done = (res: Response, limited = false) =>
    trusted.finish(res, limited, e, tool, id, start);
  try {
    const miss = () => trusted.limits.miss(e.slug);
    if (!direct) {
      await trusted.limits.entry(e.slug, tool, true);
      signal.throwIfAborted();
    }
    const data = direct?.data ?? {
      jsonrpc: "2.0",
      method: "tools/call",
      id,
      params: { name: tool, arguments: args },
    };
    const body = direct?.body ?? new TextEncoder().encode(JSON.stringify(data));
    if (body.length > 65536) return done(error(413, "64 KiB maximum", id));
    if (e.kind === "inline" && id !== null)
      return done(await netease(id, tool, args ?? {}, miss));
    if (e.slug === "tomato-novel" && id !== null && data.id === id)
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
      if (id === null || String(id).length > 256)
        return done(error(400, "Invalid id", null));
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

    if (e.kind === "service") await miss();
    return done(
      e.kind === "remote"
        ? await remote(signal, env.BILIBILI_ORIGIN_KEY, {
            data,
            body,
            id,
            tool,
            ctx,
            miss,
          })
        : await dispatch(e, env, data, headers, body, signal),
    );
  } catch (err) {
    if (err instanceof Limited)
      return done(error(429, err.message, id, err.retry), true);
    return done(error(502, "Service unavailable", id));
  }
}
