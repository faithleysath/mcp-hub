import { type Entry } from "../../catalog";

import { adapters } from "../adapters";
import { limiter, Limited } from "../policy/limits";
import type { Env } from "../env";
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
    return done(
      await adapters[e.slug]({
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
        sandbox: !direct,
        fail: (status, message) =>
          error(
            status,
            message,
            status === 400 ? (trusted.modern ? undefined : null) : id,
          ),
      }),
    );
  } catch (err) {
    if (err instanceof Limited)
      return done(error(429, err.message, id, err.retry), true);
    return done(error(502, "Service unavailable", id));
  }
}
