import { toolFailure, type FailureCode } from "../../shared/failure";
import { type Entry } from "../../catalog";

import { adapters } from "../adapters";
import type { Env } from "../env";
export function error(
  status: number,
  message: string,
  id: string | number | null | undefined,
  retry?: number,
  code = status === 400 ? -32600 : -32000,
  kind?: FailureCode,
) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        data: toolFailure(
          kind ?? status,
          message,
          status === 429 || status >= 500,
          retry,
        ),
      },
    },
    { status, headers: retry ? { "Retry-After": String(retry) } : {} },
  );
}
type Trusted = {
  model: string;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;
  id: string | number;
  modern?: boolean;
  direct?: (result: Record<string, unknown>) => object;
};
export async function invoke(
  trusted: Trusted,
  { e, tool, args }: { e: Entry; tool: string; args: unknown },
) {
  const { env, ctx, headers, id, direct } = trusted;
  const signal = AbortSignal.any([trusted.signal, AbortSignal.timeout(160000)]);
  try {
    signal.throwIfAborted();
    const data = {
      jsonrpc: "2.0",
      method: "tools/call",
      id,
      params: { name: tool, arguments: args },
    };
    const body = new TextEncoder().encode(JSON.stringify(data));
    if (body.length > 65536) return error(413, "64 KiB maximum", id);
    const response = await adapters[e.slug]({
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
      sandbox: !direct,
      model: trusted.model,
      fail: (status, message) =>
        error(
          status,
          message,
          status === 400 ? (trusted.modern ? undefined : null) : id,
        ),
    });
    if (direct && response.status === 200) {
      const msg = await response.json<any>();
      if (msg.result) msg.result = direct(msg.result);
      return Response.json(msg, { headers: response.headers });
    }
    return response;
  } catch {
    return error(502, "Service unavailable", id);
  }
}
