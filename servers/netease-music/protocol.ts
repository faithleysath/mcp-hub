// SPDX-License-Identifier: AGPL-3.0-or-later
import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  publicEncrypt,
  constants,
  randomBytes,
} from "node:crypto";
// WEAPI 公布的 RSA SubjectPublicKeyInfo，实例初始化时解析一次。
const weapiPublic = createPublicKey({
  format: "der",
  type: "spki",
  key: Buffer.from(
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB",
    "base64",
  ),
});
export const deviceId = "8F4C2A1E9B7D0635A2C8E4F1B3D57901";
const eKey = Buffer.from("e82ckenh8dichen8");
const md5 = (bytes: Buffer) => createHash("md5").update(bytes).digest();
const padded = (bytes: Buffer) =>
  bytes.toString("base64").replaceAll("+", "-").replaceAll("/", "_");
export function guestName() {
  const mask = Buffer.from("3go8&$8*3*3h0k(2)2");
  const bytes = Buffer.from(deviceId);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % mask.length];
  return padded(Buffer.from(deviceId + " " + padded(md5(bytes))));
}
function cbc(value: string, key: string) {
  const c = createCipheriv(
    "aes-128-cbc",
    Buffer.from(key),
    Buffer.from("0102030405060708"),
  );
  return Buffer.concat([c.update(Buffer.from(value)), c.final()]).toString(
    "base64",
  );
}
export function weapi(args: object) {
  const key = randomBytes(12).toString("base64url");
  const block = Buffer.alloc(128);
  Buffer.from(key).reverse().copy(block, 112);
  return {
    params: cbc(
      cbc(JSON.stringify({ ...args, csrf_token: "" }), "0CoJUm6Qyw8W8jud"),
      key,
    ),
    encSecKey: publicEncrypt(
      { key: weapiPublic, padding: constants.RSA_NO_PADDING },
      block,
    ).toString("hex"),
  };
}
export function eapi(path: string, args: object) {
  const header = JSON.stringify({
    os: "pc",
    appver: "3.0.15.202863",
    deviceId,
    requestId: Date.now() + "_" + randomBytes(2).toString("hex"),
  });
  const json = JSON.stringify({ ...args, e_r: false, header });
  const route = "/api/" + path;
  const hash = md5(
    Buffer.from("nobody" + route + "use" + json + "md5forencrypt"),
  ).toString("hex");
  const c = createCipheriv("aes-128-ecb", eKey, null);
  const input = Buffer.from([route, json, hash].join("-36cd479b6b5-"));
  return {
    params: Buffer.concat([c.update(input), c.final()])
      .toString("hex")
      .toUpperCase(),
  };
}
export function eapiResDecrypt(body: Uint8Array) {
  const d = createDecipheriv("aes-128-ecb", eKey, null);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8");
}
