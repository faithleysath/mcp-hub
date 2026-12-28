import type { Env } from "../env";
import { sha256Hex } from "../../shared/crypto";
import { Fault } from "../../shared/failure";
const FILES_BUCKET_NAME = "mcp-hub-files";
export const presignAvailable = (env: Env) =>
  !!(
    env.R2_ACCOUNT_ID &&
    /^[a-f0-9]{32}$/.test(env.R2_ACCOUNT_ID) &&
    env.R2_ACCESS_KEY_ID &&
    env.R2_SECRET_ACCESS_KEY
  );
const encode = (s: string) => new TextEncoder().encode(s);
async function mac(key: Uint8Array<ArrayBuffer>, message: string) {
  const k = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, encode(message)));
}
export async function sign(
  env: Env,
  key: string,
  put: { mime: string; size: number; created: number; until: number },
) {
  const {
    R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: id,
    R2_SECRET_ACCESS_KEY: secret,
  } = env;
  if (!account || !/^([a-f0-9]{32})$/.test(account) || !id || !secret)
    throw new Fault("MAINTENANCE");
  const origin = `https://${account}.r2.cloudflarestorage.com`;
  const time = new Date(put.created).toISOString().replace(/[:-]|\.\d+/g, ""),
    date = time.slice(0, 8),
    scope = date + "/auto/s3/aws4_request";
  const path = `/${FILES_BUCKET_NAME}/` + key;
  const headers = new Map([["host", new URL(origin).host]]);
  headers.set("content-type", put.mime);
  headers.set("if-none-match", "*");
  headers.set("content-length", String(put.size));
  const names = [...headers.keys()].sort(),
    signed = names.join(";");
  const query = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": id + "/" + scope,
    "X-Amz-Date": time,
    "X-Amz-Expires": String((put.until - put.created) / 1000),
    "X-Amz-SignedHeaders": signed,
  });
  const canonical = [
    "PUT",
    path,
    query.toString(),
    names.map((n) => n + ":" + headers.get(n) + "\n").join(""),
    signed,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  let k = encode("AWS4" + secret);
  for (const part of scope.split("/")) k = await mac(k, part);
  const sig = await mac(
    k,
    ["AWS4-HMAC-SHA256", time, scope, await sha256Hex(canonical)].join("\n"),
  );
  return (
    origin +
    path +
    "?" +
    query +
    "&X-Amz-Signature=" +
    Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("")
  );
}
