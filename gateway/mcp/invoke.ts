import { accountHint, writeWarning } from "../adapters/failures";
import { toolPolicy } from "../../shared/mcp";
import index from "../../catalog/tools.json";
import {
  failureCode,
  toolFailure,
  type FailureCode,
  reasons,
  rootMessage,
} from "../../shared/failure";
import { type Entry } from "../../catalog";

import { adapters } from "../adapters";
import type { Env } from "../env";
export function writeTool(e: Entry, tool: string) {
  const def = index.find((x) => x.service === e.slug && x.name === tool);
  return def && !toolPolicy(def.annotations).allowReplay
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
  } else message = rootMessage(message, retryable, retry);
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
    "服务暂不可用",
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
  mounted?: ReadonlySet<string>;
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
      return Object.assign(error(413, "工具请求超过 128 KiB", id), {
        inlineError: { code: "LIMIT_EXCEEDED", noWrite: true },
      });
    const telemetry = env.trace?.telemetry;
    if (telemetry) telemetry.write = !!write;
    const began = Date.now();
    const response = await adapters[e.slug]({
      internal: !direct,
      raw: trusted.raw ?? false,
      env,
      ctx,
      headers,
      signal,
      id,
      tool,
      data,
      body,
    });
    if (telemetry) {
      telemetry.span("adapter", began);
      telemetry.noWrite = !!response.inlineError?.noWrite;
      telemetry.executed = response.headers.get("X-MCP-Outcome") === "ok";
    }
    if (direct && write && response.status !== 200)
      return unavailable(
        id,
        write,
        response.status >= 400 ? response.status : 502,
      );
    if (direct && response.status === 200) {
      const msg = await response.json<{
        result?: Record<string, unknown> & {
          content?: { type: string; text: string }[];
        };
        error?: unknown;
      }>();
      if (write) {
        if (msg.error || !Array.isArray(msg.result?.content))
          return unavailable(id, write);
        if (msg.result.isError) {
          const block = msg.result.content[0];
          if (!block || block.type !== "text") return unavailable(id, write);
          const detail: { code?: unknown } = JSON.parse(block.text);
          const code = response.inlineError?.code ?? failureCode(detail.code);
          const account = accountHint(e.slug, response.inlineError?.reason);
          const message = response.inlineError?.noWrite
            ? (response.inlineError.hint ?? account ?? reasons[code])
            : [
                account ??
                  (e.slug === "tomato-novel"
                    ? response.inlineError?.hint
                    : undefined),
                writeWarning(write, false, trusted.mounted),
              ]
                .filter(Boolean)
                .join(" ");
          msg.result.content = [
            {
              type: "text",
              text: JSON.stringify(toolFailure(code, message, false)),
            },
          ];
        }
        response.headers.delete("Retry-After");
      }
      return Response.json(
        msg.result ? { ...msg, result: direct(msg.result) } : msg,
        { headers: response.headers },
      );
    }
    return response;
  } catch {
    return unavailable(id, write);
  }
}
