import { MusicError } from "../errors";
import { gzipSync } from "node:zlib";
import { Buffer } from "node:buffer";
import { bodyLimit, decode } from "./crypto-eapi";
import { channels, classify } from "../constants";
import { endpoints, type Endpoint } from "./endpoints";
export type RequestSpec = {
  endpoint: Endpoint;
  id?: string;
  body: string;
  cookie: string;
};
export type Reply = { data: unknown; cookies: string[] };
export interface HttpTransport {
  send(spec: RequestSpec, signal: AbortSignal): Promise<Reply>;
}
export class DirectFetchTransport implements HttpTransport {
  async send({ endpoint, id, body, cookie }: RequestSpec, signal: AbortSignal) {
    const spec = endpoints[endpoint];
    const { channel, android } = spec;
    if (spec.path.includes(":id") && (!id || !/^\d{1,24}$/.test(id)))
      throw new MusicError("INVALID_ID");
    const path = spec.path.replace(":id", id ?? "");
    const headers = new Headers({
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": android
        ? "NeteaseMusic/9.5.61"
        : channel === "eapi"
          ? "NeteaseMusicDesktop/3.1.29.205117"
          : "Mozilla/5.0",
      "Accept-Encoding": "identity",
    });
    const audio = endpoint === "fingerprint" || endpoint === "unifymatch";
    if (cookie && !audio) headers.set("Cookie", cookie);
    if (audio) {
      headers.delete("User-Agent");
      if (endpoint === "unifymatch") {
        headers.set("x-aeapi", "true");
        headers.set("Content-Encoding", "gzip");
        headers.set("x-mg-zip", "gzip");
      }
    } else if (channel === "weapi")
      headers.set("Referer", channels.weapi + "/");
    else headers.set("x-aeapi", "true");
    const linked = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    const response = await fetch(
      endpoint === "fingerprint"
        ? channels.android + "/api/" + path
        : endpoint === "unifymatch"
          ? "https://interface3.music.163.com/eapi/" + path
          : channels[android ? "android" : channel] +
            "/" +
            channel +
            "/" +
            path,
      {
        method: "POST",
        headers,
        body: endpoint === "unifymatch" ? gzipSync(body) : body,
        signal: linked,
        redirect: "manual",
        cache: "no-store",
      },
    );
    if (
      !response.ok ||
      Number(response.headers.get("content-length")) > bodyLimit ||
      !response.body
    ) {
      await response.body?.cancel();
      throw new MusicError(
        response.ok
          ? "INVALID_RESPONSE"
          : (classify(response.status, 0) ?? "UPSTREAM_REJECTED"),
        response.status,
      );
    }
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        linked.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        length += part.value.byteLength;
        if (length > bodyLimit) throw new MusicError("RESPONSE_TOO_LARGE");
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel();
    }
    return {
      data: decode(Buffer.concat(chunks), channel === "eapi"),
      cookies: response.headers.getSetCookie(),
    };
  }
}
