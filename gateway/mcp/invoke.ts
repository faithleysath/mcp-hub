import { toolFailure, type FailureCode } from "../../shared/failure";
import { type Entry } from "../../catalog";

import { adapters } from "../adapters";
import { Bill, Limited, type Hold } from "../policy/credits";
import { originPrice, expensiveTools } from "../../shared/policy";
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
  bill: Bill;
  env: Env;
  ctx: ExecutionContext;
  signal: AbortSignal;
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
  const { env, ctx, headers, id, direct } = trusted;
  const signal = AbortSignal.any([trusted.signal, AbortSignal.timeout(160000)]);
  const bill = new Bill(
    env.DB,
    trusted.bill.actor,
    trusted.bill.config,
    trusted.bill.runId,
  );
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
    signal.throwIfAborted();
    const key = e.slug + "." + tool;
    const ordinary = !expensiveTools.includes(key);
    const price = originPrice(bill.config, e.slug, tool);
    let pendingHold: Promise<Hold> | undefined;
    const miss = async () => {
      signal.throwIfAborted();
      if (ordinary) await (pendingHold ??= bill.take(key, price));
      signal.throwIfAborted();
    };
    const data = {
      jsonrpc: "2.0",
      method: "tools/call",
      id,
      params: { name: tool, arguments: args },
    };
    const body = new TextEncoder().encode(JSON.stringify(data));
    if (body.length > 65536) return done(error(413, "64 KiB maximum", id));
    let actual = 0,
      response: Response;
    try {
      response = await adapters[e.slug]({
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
        sandbox: !direct,
        fail: (status, message) =>
          error(
            status,
            message,
            status === 400 ? (trusted.modern ? undefined : null) : id,
          ),
      });
      if (ordinary) {
        const hit = response.headers.get("X-MCP-Cache") === "hit";
        const outcome = response.headers.get("X-MCP-Outcome");
        const musicFailure =
          e.slug === "netease-music" && (!response.ok || outcome !== "ok");
        if (!pendingHold && !musicFailure)
          await (pendingHold = bill.take(
            key,
            hit ? bill.config.prices.hit : price,
          ));
        let refund =
          musicFailure ||
          response.status >= 500 ||
          response.status === 429 ||
          outcome === "timeout";
        if (!refund && outcome === "tool_error") {
          const msg = await response.clone().json<any>();
          const text = msg.result?.content?.[0]?.text;
          try {
            const failure = JSON.parse(text);
            const status = failure.status ?? failure.code;
            refund =
              failure.retryable === true ||
              (typeof status === "number" &&
                (status === 429 || (status >= 500 && status < 600)));
          } catch {
            /* Non-JSON validation error. */
          }
        }
        if (!refund) actual = hit ? bill.config.prices.hit : price;
      }
    } finally {
      // 工具可能在 D1 预扣返回前超时，仍须等到凭据再按实际费用结算。
      if (pendingHold) await bill.finish(await pendingHold, actual);
    }
    const metered = new Response(response.body, response);
    metered.headers.set("X-Free-Credits", String(bill.free));
    return done(metered);
  } catch (err) {
    if (err instanceof Limited)
      return done(
        error(429, err.message, id, err.retry, undefined, err.code),
        true,
      );
    return done(error(502, "Service unavailable", id));
  }
}
