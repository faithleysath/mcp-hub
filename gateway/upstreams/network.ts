import { publicUrl } from "../policy/fetch-file";
import { origin } from "../account/identity";
import { boundedBody } from "../../shared/crypto";
import { headers } from "./model";
export function endpoint(raw: string, base?: URL) {
  const url = publicUrl(raw, origin, base);
  if (url.origin === origin) throw Error();
  return url;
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
    });
    if (res.status < 300 || res.status >= 400) return res;
    await res.body?.cancel();
    const next = endpoint(res.headers.get("location") ?? "", url);
    if (
      next.origin !== url.origin ||
      (body !== undefined && ![307, 308].includes(res.status))
    )
      throw Error();
    url = next;
  }
  throw Error();
}
export async function json(res: Response, max = 131072): Promise<unknown> {
  if (!res.ok) throw Error();
  return JSON.parse(new TextDecoder().decode(await boundedBody(res, max)));
}
