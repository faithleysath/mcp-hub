import index from "../../catalog/tools.json";
import {
  toolFailure,
  type FailureCode,
  writeWarning,
  appAccountAuthMessage,
  rootMessage,
  failureCode,
} from "../../shared/failure";
import { type Entry } from "../../catalog";

import { adapters } from "../adapters";
import type { Env } from "../env";
export function writeTool(e: Entry, tool: string) {
  return index.find((x) => x.service === e.slug && x.name === tool)?.annotations
    .readOnlyHint === false
    ? e.slug + "." + tool
    : undefined;
}
export function error(
  status: number,
  message: string,
  id: string | number | null | undefined,
  retry?: number,
  code = status === 400 ? -32600 : -32000,
  kind?: FailureCode,
  write?: string,
) {
  const retryable =
    !write && kind !== "MAINTENANCE" && (status === 429 || status >= 500);
  if (write) {
    message = writeWarning(write);
    retry = undefined;
  } else message = rootMessage(message, retryable);
  return Response.json(
    {
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message,
        data: toolFailure(kind ?? status, message, retryable, retry),
      },
    },
    { status, headers: retry ? { "Retry-After": String(retry) } : {} },
  );
}
export function unavailable(
  id: string | number | null | undefined,
  write?: string,
  status = 502,
) {
  return error(
    status,
    "Service unavailable",
    id,
    undefined,
    undefined,
    undefined,
    write,
  );
}
type Trusted = {
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
  headers: Headers;
  id: string | number;
  raw?: boolean;
  direct?: (result: Record<string, unknown>) => object;
};
export async function invoke(
  trusted: Trusted,
  { e, tool, args }: { e: Entry; tool: string; args: unknown },
) {
  const { env, ctx, headers, id, direct } = trusted;
  const write = writeTool(e, tool);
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
    if (body.length > 131072)
      return Object.assign(error(413, "128 KiB maximum", id), {
        inlineError: { code: "LIMIT_EXCEEDED", noWrite: true },
      });
    const response = await adapters[e.slug]({
      internal: !direct,
      raw: trusted.raw,
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
    });
    if (direct && write && response.status !== 200)
      return unavailable(
        id,
        write,
        response.status >= 400 ? response.status : 502,
      );
    if (direct && response.status === 200) {
      const msg = await response.json<any>();
      if (write) {
        if (msg.error || !Array.isArray(msg.result?.content))
          return unavailable(id, write);
        if (msg.result.isError) {
          const detail = JSON.parse(msg.result.content[0].text);
          const code = response.inlineError?.code ?? failureCode(detail.code);
          const account = appAccountAuthMessage(write, detail.message);
          const message = response.inlineError?.noWrite
            ? (response.inlineError.hint ?? code)
            : [account, writeWarning(write)].filter(Boolean).join(" ");
          msg.result.content = [
            {
              type: "text",
              text: JSON.stringify(toolFailure(code, message, false)),
            },
          ];
        }
        response.headers.delete("Retry-After");
      }
      if (msg.result) msg.result = direct(msg.result);
      return Response.json(msg, { headers: response.headers });
    }
    return response;
  } catch {
    return unavailable(id, write);
  }
}
