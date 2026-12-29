import {atIndex} from "../../../shared/indexed";
import { Buffer } from "node:buffer";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { gunzipSync, gzipSync, inflateSync } from "node:zlib";

const rol32 = (x: number, n: number) => ((x << n) | (x >>> (32 - n))) >>> 0;
const T = Array.from(
  { length: 64 },
  (_, j) => (j < 16 ? 0x79cc4519 : 0x7a879d8a) >>> 0,
);

export function sm3(input: Uint8Array | string): Uint8Array {
  const bytes =
    typeof input === "string"
      ? new TextEncoder().encode(input)
      : new Uint8Array(input);
  const P0 = (x: number) => (x ^ rol32(x, 9) ^ rol32(x, 17)) >>> 0;
  const P1 = (x: number) => (x ^ rol32(x, 15) ^ rol32(x, 23)) >>> 0;
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const withPadLen = bytes.length + 1;
  const zeros = (56 - (withPadLen % 64) + 64) % 64;
  const msg = new Uint8Array(withPadLen + zeros + 8);
  msg.set(bytes, 0);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(msg.length - 8, bitLenHi, false);
  dv.setUint32(msg.length - 4, bitLenLo, false);
  let v: [number,number,number,number,number,number,number,number] = [
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa,
    0xe38dee4d, 0xb0fb0e4e,
  ];
  const w = new Uint32Array(68);
  const w1 = new Uint32Array(64);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false) >>> 0;
    for (let i = 16; i < 68; i++)
      w[i] =
        (P1((atIndex(w,i - 16) ^ atIndex(w,i - 9) ^ rol32(atIndex(w,i - 3), 15)) >>> 0) ^
          rol32(atIndex(w,i - 13), 7) ^
          atIndex(w,i - 6)) >>>
        0;
    for (let i = 0; i < 64; i++) w1[i] = (atIndex(w,i) ^ atIndex(w,i + 4)) >>> 0;
    let [a, b, c, d, e, f, g, hh] = v;
    for (let j = 0; j < 64; j++) {
      const ss1 = rol32((rol32(a, 12) + e + rol32(atIndex(T,j), j % 32)) >>> 0, 7);
      const ss2 = (ss1 ^ rol32(a, 12)) >>> 0;
      const ff =
        j < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (a & c) | (b & c)) >>> 0;
      const gg = j < 16 ? (e ^ f ^ g) >>> 0 : ((e & f) | (~e & g)) >>> 0;
      const tt1 = (ff + d + ss2 + atIndex(w1,j)) >>> 0;
      const tt2 = (gg + hh + ss1 + atIndex(w,j)) >>> 0;
      d = c;
      c = rol32(b, 9);
      b = a;
      a = tt1;
      hh = g;
      g = rol32(f, 19);
      f = e;
      e = P0(tt2);
    }
    v = [
      (a ^ v[0]) >>> 0,
      (b ^ v[1]) >>> 0,
      (c ^ v[2]) >>> 0,
      (d ^ v[3]) >>> 0,
      (e ^ v[4]) >>> 0,
      (f ^ v[5]) >>> 0,
      (g ^ v[6]) >>> 0,
      (hh ^ v[7]) >>> 0,
    ];
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  v.forEach((x, i) => odv.setUint32(i * 4, x, false));
  return out;
}

export const b64encode = (buf: Uint8Array): string =>
  Buffer.from(buf).toString("base64");
export const b64decode = (s: string): Uint8Array =>
  new Uint8Array(Buffer.from(s, "base64"));
export const hexEncode = (buf: Uint8Array): string =>
  Buffer.from(buf).toString("hex");
export const hexDecode = (s: string): Uint8Array =>
  new Uint8Array(Buffer.from(s, "hex"));
export const md5hex = (buf: Uint8Array | string): string =>
  createHash("md5").update(buf).digest("hex");
export const md5buf = (buf: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("md5").update(buf).digest());
export const sha256hex = (buf: Uint8Array | string): string =>
  createHash("sha256").update(buf).digest("hex");
export const sha512 = (buf: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha512").update(buf).digest());

export function pkcs7Pad(data: Uint8Array, block = 16): Uint8Array {
  const u = new Uint8Array(data);
  const pad = block - (u.length % block);
  const out = new Uint8Array(u.length + pad);
  out.set(u, 0);
  out.fill(pad, u.length);
  return out;
}

export function pkcs7Unpad(data: Uint8Array): Uint8Array {
  const u = new Uint8Array(data);
  if (!u.length) return u;
  const pad = atIndex(u,u.length - 1);
  if (pad >= 1 && pad <= 16 && pad <= u.length) {
    for (let i = u.length - pad; i < u.length; i++) if (u[i] !== pad) return u;
    return u.slice(0, u.length - pad);
  }
  return u;
}

function cipherName(key: Uint8Array): string {
  return key.length === 32
    ? "aes-256-cbc"
    : key.length === 24
      ? "aes-192-cbc"
      : "aes-128-cbc";
}

export function aesEncrypt(
  data: Uint8Array,
  key: Uint8Array | string,
  iv: Uint8Array | string,
  autoPad = true,
): Uint8Array {
  const k = typeof key === "string" ? hexDecode(key) : key;
  const ivb = typeof iv === "string" ? new TextEncoder().encode(iv) : iv;
  const c = createCipheriv(cipherName(k), k, ivb);
  c.setAutoPadding(autoPad);
  return new Uint8Array(Buffer.concat([c.update(data), c.final()]));
}

export function aesDecrypt(
  data: Uint8Array,
  key: Uint8Array | string,
  iv: Uint8Array | string,
  autoPad = true,
): Uint8Array {
  const k = typeof key === "string" ? hexDecode(key) : key;
  const ivb = typeof iv === "string" ? new TextEncoder().encode(iv) : iv;
  const d = createDecipheriv(cipherName(k), k, ivb);
  d.setAutoPadding(autoPad);
  return new Uint8Array(Buffer.concat([d.update(data), d.final()]));
}

export function aesDecryptRaw(
  data: Uint8Array,
  key: Uint8Array | string,
  iv: Uint8Array | string,
): Uint8Array {
  try {
    return pkcs7Unpad(aesDecrypt(data, key, iv, false));
  } catch {
    return aesDecrypt(data, key, iv, true);
  }
}

export function maybeDecompress(buf: Uint8Array): Uint8Array {
  const u = new Uint8Array(buf);
  try {
    if (u[0] === 0x1f && u[1] === 0x8b) return new Uint8Array(gunzipSync(u));
    if (u[0] === 0x78) return new Uint8Array(inflateSync(u));
  } catch {
    return u;
  }
  return u;
}

export const gunzipBytes = (data: Uint8Array): Uint8Array =>
  new Uint8Array(gunzipSync(data));
export const gzipBytes = (data: Uint8Array): Uint8Array =>
  new Uint8Array(gzipSync(data, { level: 6 }));
export const randomBytesU8 = (n: number): Uint8Array =>
  new Uint8Array(randomBytes(n));
export const uuid4 = (): string => crypto.randomUUID();
export const concatU8 = (...arrs: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const total = arrs.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
};
