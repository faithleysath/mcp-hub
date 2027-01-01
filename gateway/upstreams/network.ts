import { publicUrl } from "../policy/fetch-file";
import { origin } from "../account/identity";
import { boundedBody } from "../../shared/crypto";
import { headers } from "./model";
export class UpstreamFailure extends Error {
  constructor(
    message: string,
    readonly code?: import("../../shared/failure").FailureCode,
  ) {
    super(message);
  }
}
export function failureReason(stage: string, error: unknown) {
  const reason =
    error instanceof UpstreamFailure
      ? error.message
      : "配置或响应格式不符合协议";
  return stage + "失败，" + reason;
}
export function endpoint(raw: string, base?: URL) {
  try {
    const url = publicUrl(raw, origin, base);
    if (url.origin === origin) throw Error();
    return url;
  } catch {
    throw new UpstreamFailure("请使用允许访问的公网 HTTPS 地址");
  }
}
export function custom(...sets: Record<string, string>[]) {
  const result = new Headers();
  for (const set of sets)
    for (const [key, value] of Object.entries(headers.parse(set))) {
      if (
        !/^[a-z0-9][a-z0-9-]*$/i.test(key) ||
        /^(?:mcp-|cf-|sec-|proxy-|x-forwarded-|host$|connection$|content-|accept$|transfer-encoding$|origin$|referer$|cookie$|set-cookie$|upgrade$|te$|trailer$|forwarded$|expect$|keep-alive$)/i.test(
          key,
        ) ||
        result.has(key) ||
        /[\r\n]/.test(value)
      )
        throw Error();
      result.set(key, value);
    }
  return result;
}
export async function outbound(
  raw: string,
  headers: Headers,
  body?: string,
  signal?: AbortSignal,
  timeoutMs = 14000,
) {
  let url = endpoint(raw);
  const timeout = AbortSignal.timeout(timeoutMs);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, {
      headers,
      method: body === undefined ? "GET" : "POST",
      body: body ?? null,
      redirect: "manual",
      signal: deadline,
    }).catch((err) => {
      signal?.throwIfAborted();
      throw new UpstreamFailure(
        deadline.aborted
          ? "请求超时或已取消"
          : "无法连接上游，请检查域名和 TLS 配置",
        deadline.aborted || err?.name === "TimeoutError"
          ? "TIMEOUT"
          : undefined,
      );
    });
    if (res.status < 300 || res.status >= 400) return res;
    await res.body?.cancel();
    const next = endpoint(res.headers.get("location") ?? "", url);
    if (
      next.origin !== url.origin ||
      (body !== undefined && ![307, 308].includes(res.status))
    )
      throw new UpstreamFailure("上游返回了不允许的重定向");
    url = next;
  }
  throw new UpstreamFailure("上游重定向次数过多");
}
export async function json(res: Response, max = 131072): Promise<unknown> {
  if (!res.ok) throw new UpstreamFailure("HTTP " + res.status);
  return JSON.parse(new TextDecoder().decode(await boundedBody(res, max)));
}
