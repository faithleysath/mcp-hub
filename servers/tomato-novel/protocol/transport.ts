import { TomatoError } from "../errors";
import { parseBigIntJson } from "./http-json";

export const ALLOWED_UPSTREAM_HOSTS = new Set([
  "api5-normal-sinfonlinea.fqnovel.com",
  "api5-normal-sinfonlineb.fqnovel.com",
  "api5-normal-sinfonlinec.fqnovel.com",
  "api3-normal-sinfonlinea.fqnovel.com",
  "api3-normal-sinfonlineb.fqnovel.com",
  "reading.snssdk.com",
  "novel.snssdk.com",
  "ichannel.snssdk.com",
  "log.snssdk.com",
  "novelfm-hl.snssdk.com",
  "api.fanqiesdk.com",
  "fanqienovel.com",
  "www.fanqienovel.com",
  "changdunovel.com",
  "www.changdunovel.com",
]);

export interface TransportRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs?: number;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: Headers;
  setCookies: string[];
  body: Uint8Array;
  json(): any;
  text(): string;
}

export interface HttpTransport {
  send(req: TransportRequest): Promise<TransportResponse>;
}

export function validateUpstreamUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new TomatoError("INVALID_ARGUMENTS", "Invalid upstream URL");
  }
  const host = u.hostname.toLowerCase();
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    !ALLOWED_UPSTREAM_HOSTS.has(host)
  )
    throw new TomatoError("INVALID_ARGUMENTS", "Upstream host is not allowed");
  if (
    host.endsWith("changdunovel.com") &&
    !/^\/t\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)
  )
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "Short link path is not allowed",
    );
  return u;
}

export class DirectHttpTransport implements HttpTransport {
  async send(req: TransportRequest): Promise<TransportResponse> {
    validateUpstreamUrl(req.url);
    if (req.signal.aborted)
      throw new TomatoError("INTERRUPTED", "Request cancelled");
    const signal = AbortSignal.any([
      req.signal,
      AbortSignal.timeout(req.timeoutMs ?? 20000),
    ]);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) headers.set(k, v);
    let res: Response;
    try {
      res = await fetch(req.url, {
        method: req.method,
        headers,
        body: req.body
          ? (req.body.slice() as Uint8Array<ArrayBuffer>)
          : undefined,
        redirect: "manual",
        signal,
      });
    } catch {
      if (req.signal.aborted)
        throw new TomatoError("INTERRUPTED", "Request cancelled");
      if (signal.aborted)
        throw new TomatoError("TIMEOUT", "Upstream timed out", {
          retryable: true,
        });
      throw new TomatoError("REQUEST_FAILED", "Upstream network error", {
        retryable: true,
      });
    }
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.byteLength > 32 * 1024 * 1024)
      throw new TomatoError("LIMIT_EXCEEDED", "Upstream response too large");
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie")!]
          : [];
    return {
      status: res.status,
      headers: res.headers,
      setCookies,
      body,
      json() {
        return parseBigIntJson(new TextDecoder("utf-8").decode(body));
      },
      text() {
        return new TextDecoder("utf-8").decode(body);
      },
    };
  }
}
