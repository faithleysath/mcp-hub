import { Buffer } from "node:buffer";
import {
  randomBytes,
  createPublicKey,
  createCipheriv,
  publicEncrypt,
  constants,
} from "node:crypto";
const publicKey = createPublicKey({
  format: "der",
  type: "spki",
  key: Buffer.from(
    "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB",
    "base64",
  ),
});
function cbc(text: string, key: string) {
  const cipher = createCipheriv(
    "aes-128-cbc",
    Buffer.from(key),
    Buffer.from("0102030405060708"),
  );
  return Buffer.concat([
    cipher.update(Buffer.from(text)),
    cipher.final(),
  ]).toString("base64");
}
export function weapi(
  input: object,
  key = randomBytes(12).toString("base64url"),
) {
  const block = Buffer.alloc(128);
  Buffer.from(key).reverse().copy(block, 112);
  return {
    params: cbc(cbc(JSON.stringify(input), "0CoJUm6Qyw8W8jud"), key),
    encSecKey: publicEncrypt(
      { key: publicKey, padding: constants.RSA_NO_PADDING },
      block,
    ).toString("hex"),
  };
}
