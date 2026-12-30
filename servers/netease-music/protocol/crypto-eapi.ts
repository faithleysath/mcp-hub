import { MusicError } from "../errors";
import { Buffer } from "node:buffer";
import { createHash, createCipheriv, createDecipheriv } from "node:crypto";
import { gunzipSync } from "node:zlib";
const key = Buffer.from("e82ckenh8dichen8");
export const bodyLimit = 4 * 1024 * 1024;
export function eapi(path: string, input: object) {
  const json = JSON.stringify(input);
  const digest = createHash("md5")
    .update("nobody" + path + "use" + json + "md5forencrypt")
    .digest("hex");
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return {
    params: Buffer.concat([
      cipher.update(Buffer.from([path, json, digest].join("-36cd479b6b5-"))),
      cipher.final(),
    ])
      .toString("hex")
      .toUpperCase(),
  };
}
function inflate(b: Buffer) {
  return b[0] === 31 && b[1] === 139
    ? gunzipSync(b, { maxOutputLength: bodyLimit })
    : b;
}
export function decode(body: Buffer, encrypted: boolean): unknown {
  try {
    if (body.length > bodyLimit) throw Error();
    let bytes = inflate(body);
    const raw = bytes.toString("utf8").trim();
    if (encrypted) {
      if (raw.startsWith("{") || raw.startsWith("[")) {
        try {
          return parse(raw);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      const cipher = createDecipheriv("aes-128-ecb", key, null);
      bytes = inflate(
        Buffer.concat([
          cipher.update(
            /^[a-f0-9]+$/i.test(raw) ? Buffer.from(raw, "hex") : bytes,
          ),
          cipher.final(),
        ]),
      );
    }
    return parse(bytes.toString());
  } catch {
    throw new MusicError("INVALID_RESPONSE");
  }
}
function parse(text: string): unknown {
  return JSON.parse(text, (_, v: unknown, context?: { source?: string }) => {
    if (
      typeof v === "number" &&
      Number.isInteger(v) &&
      !Number.isSafeInteger(v)
    ) {
      if (context?.source && /^\d{1,24}$/.test(context.source))
        return context.source;
      throw Error();
    }
    return v;
  });
}
