import {atIndex} from "../../../shared/indexed";
import { Buffer } from "node:buffer";
import {
  aesEncrypt,
  b64encode,
  hexDecode,
  hexEncode,
  md5buf,
  md5hex,
  pkcs7Pad,
  randomBytesU8,
  sm3,
} from "./crypto";
import { xGorgon } from "./j3/gorgon";
import { assembleHelios } from "./j3/helios";
import { assembleMedusa } from "./j3/medusa";
import { be32, le32 } from "./j3/prim";
import { branchOf } from "./j3/f13";

const LICENSE_ID = "1611921764";
const SDK_VERSION_STR = "v04.04.05-ov-android";
const SDK_VERSION = 134744640;
const SIGN_KEY = hexDecode(
  "ac1adaae95a7af94a5114ab3b3a97dd80050aa0a39314c40528caec95256c28c",
);
const MASK64 = (1n << 64n) - 1n;
const SIMON_Z = 0x3dc94c3a046d678bn;

type SignOptions = Record<string, unknown> & {
  versionName?: string;
  deviceType?: string;
  osVersion?: string;
  aid?: string;
  randVal?: Uint8Array;
  envVarint4?: number;
  channelStr?: string;
  sdkVersionStr?: string;
  sdkVersionInt?: number;
  callType?: number;
  installIdField16?: string;
  nowMs?: number;
  khronos?: number;
  ladonAid?: string;
  ladonRand4?: Uint8Array;
  withHelios?: boolean;
  heliosAid?: string;
};

export type DeviceSignProfile = {
  device_id: string;
  install_id?: string;
  version_name?: string;
  device_type?: string;
  os_version?: string;
};

const ror64 = (v: bigint, n: bigint): bigint => {
  n = n & 63n;
  v &= MASK64;
  return n === 0n ? v : ((v >> n) | ((v << (64n - n)) & MASK64)) & MASK64;
};
const rol64 = (v: bigint, n: bigint): bigint =>
  ror64(v, (64n - BigInt(n)) & 63n);
const le64FromBytes = (b: Uint8Array, off = 0): bigint => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(atIndex(b,off+i));
  return v;
};
const u64ToLeBytes = (v: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  v &= MASK64;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

function simonKeyExpansion(key32: Uint8Array): bigint[] {
  const key = new Array<bigint>(73).fill(0n);
  for (let i = 1; i <= 4; i++) key[i] = le64FromBytes(key32, (i - 1) * 8);
  for (let i = 5; i <= 72; i++) {
    let tmp = ror64(atIndex(key,i - 1), 3n) ^ atIndex(key,i - 3);
    tmp = (tmp ^ ror64(tmp, 1n)) & MASK64;
    const bitI = (SIMON_Z >> BigInt((i - 5) % 62)) & 1n;
    key[i] = ((~atIndex(key,i - 4) & MASK64) ^ tmp ^ bitI ^ 3n) & MASK64;
  }
  return key;
}

function simonEncrypt(data: Uint8Array, key32: Uint8Array): Uint8Array {
  const rks = simonKeyExpansion(key32);
  const out = new Uint8Array(data.length);
  for (let off = 0; off < data.length; off += 16) {
    let x = le64FromBytes(data, off);
    let y = le64FromBytes(data, off + 8);
    for (let i = 1; i <= 72; i++) {
      const rk = atIndex(rks,i);
      const f = rol64(y, 1n) & rol64(y, 8n) & MASK64;
      const ny = (x ^ f ^ rol64(y, 2n) ^ rk) & MASK64;
      x = y;
      y = ny;
    }
    out.set(u64ToLeBytes(x), off);
    out.set(u64ToLeBytes(y), off + 8);
  }
  return out;
}

function ladonExpandHashTable(md5HexStr: string): Uint8Array {
  const ht = new Uint8Array(288);
  for (let i = 0; i < 32; i++) ht[i] = md5HexStr.charCodeAt(i);
  const tempInit = [0, 1, 2, 3].map((i) => le64FromBytes(ht, i * 8));
  let bufB0 = atIndex(tempInit,0),
    bufB8 = atIndex(tempInit,1);
  const queue = [atIndex(tempInit,2), atIndex(tempInit,3)];
  for (let i = 0; i < 34; i++) {
    const x9 = bufB0;
    let x8 = (ror64(bufB8, 8n) + x9) & MASK64;
    x8 = (x8 ^ BigInt(i)) & MASK64;
    queue.push(x8);
    x8 = (x8 ^ rol64(x9, 3n)) & MASK64;
    ht.set(u64ToLeBytes(x8), (i + 1) * 8);
    bufB0 = x8;
    bufB8 = queue.shift()!;
  }
  return ht;
}

export function ladonTable(
  khronos: number,
  licenseId: string,
  aid: string,
  rand4: Uint8Array = randomBytesU8(4),
): string {
  const data = new TextEncoder().encode(`${khronos}-${licenseId}-${aid}`);
  const keygen = new Uint8Array(rand4.length + String(aid).length);
  keygen.set(rand4, 0);
  keygen.set(new TextEncoder().encode(String(aid)), rand4.length);
  const table = ladonExpandHashTable(md5hex(keygen));
  const padded = pkcs7Pad(data, 16);
  const out = new Uint8Array(padded.length);
  for (let off = 0; off < padded.length; off += 16) {
    let d0 = le64FromBytes(padded, off),
      d1 = le64FromBytes(padded, off + 8);
    for (let i = 0; i < 34; i++) {
      const h = le64FromBytes(table, i * 8);
      d1 = (h ^ ((d0 + ror64(d1, 8n)) & MASK64)) & MASK64;
      d0 = (d1 ^ ror64(d0, 61n)) & MASK64;
    }
    out.set(u64ToLeBytes(d0), off);
    out.set(u64ToLeBytes(d1), off + 8);
  }
  const res = new Uint8Array(rand4.length + out.length);
  res.set(rand4, 0);
  res.set(out, rand4.length);
  return b64encode(res);
}

function varint(v: number | bigint): Uint8Array {
  let n = BigInt(v);
  if (n < 0n) n = BigInt.asUintN(32, n);
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number(n & 0x7fn) | 0x80);
    n >>= 7n;
  }
  out.push(Number(n));
  return new Uint8Array(out);
}
const pbTag = (idx: number, wire: number) => varint((idx << 3) | wire);
const pbVarint = (idx: number, val: number | bigint) =>
  concatBytes(pbTag(idx, 0), varint(val));
const pbBytes = (idx: number, data: Uint8Array) =>
  concatBytes(pbTag(idx, 2), varint(data.length), data);
const pbStr = (idx: number, s: string) =>
  pbBytes(idx, new TextEncoder().encode(String(s)));
function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const total = arrs.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}
const sm3Prefix6 = (data: Uint8Array) => sm3(data).slice(0, 6);

export function argusEncrypt(
  queryStr: string,
  tsSec: number,
  device: DeviceSignProfile,
  bodyStubHex = "",
  opts: SignOptions = {},
): string {
  const u = new URLSearchParams(queryStr);
  const deviceId = device.device_id || u.get("device_id") || "";
  const versionName =
    opts.versionName ||
    u.get("version_name") ||
    device.version_name ||
    "7.3.7.33";
  const deviceType =
    opts.deviceType || u.get("device_type") || device.device_type || "P30";
  const osVersion =
    opts.osVersion || u.get("os_version") || device.os_version || "12";
  const aid = opts.aid || u.get("aid") || "1967";

  const bodyHash = sm3Prefix6(
    bodyStubHex ? hexDecode(bodyStubHex) : new Uint8Array(16),
  );
  const queryHash = sm3Prefix6(
    queryStr ? new TextEncoder().encode(queryStr) : new Uint8Array(16),
  );
  const randVal = opts.randVal ?? randomBytesU8(4);
  const randInt =
    (((atIndex(randVal, 0) << 24) |
      (atIndex(randVal, 1) << 16) |
      (atIndex(randVal, 2) << 8) |
      atIndex(randVal, 3)) >>>
      0) &
    0x7fffffff;
  const tsWrap = (tsSec * 2) >>> 0;

  const envField4 = opts.envVarint4 ?? 0x48000000;
  const sub = concatBytes(
    pbStr(1, deviceType),
    pbStr(2, osVersion),
    pbStr(3, opts.channelStr || "googleplay"),
    pbVarint(4, envField4),
  );
  const fields = [
    pbVarint(1, (0x20200929 * 2) >>> 0),
    pbVarint(2, 2),
    pbVarint(3, randInt),
    pbStr(4, aid),
    pbStr(5, deviceId),
    pbStr(6, LICENSE_ID),
    pbStr(7, versionName),
    pbStr(8, opts.sdkVersionStr || SDK_VERSION_STR),
    pbVarint(9, opts.sdkVersionInt || SDK_VERSION),
    pbBytes(10, new Uint8Array(8)),
    pbVarint(11, 0),
    pbVarint(12, tsWrap),
    pbBytes(13, bodyHash),
    pbBytes(14, queryHash),
    pbVarint(20, opts.callType || 738),
    pbBytes(23, sub),
  ];
  if (opts.installIdField16) fields.push(pbStr(16, opts.installIdField16));
  const pb = pkcs7Pad(concatBytes(...fields), 16);
  const salt = new Uint8Array([0xf2, 0x81, 0x61, 0x6f]);
  const innerKey = sm3(concatBytes(SIGN_KEY, salt, SIGN_KEY));
  const encPb = simonEncrypt(pb, innerKey);

  const prefix = hexDecode("f2f7fcfff2f7fcff");
  const d = concatBytes(prefix, encPb);
  for (let i = 8; i < d.length; i++) d[i] = atIndex(d,i) ^ atIndex(d,i%8);
  const rev = d.reverse();
  const head = hexDecode("a66ead9f7701d00c18");
  const plain = concatBytes(head, rev, new Uint8Array([0x61, 0x6f]));
  const aesKey = md5buf(SIGN_KEY.slice(0, 16));
  const aesIv = md5buf(SIGN_KEY.slice(16, 32));
  const ct = aesEncrypt(plain, aesKey, aesIv, true);
  return b64encode(concatBytes(new Uint8Array([0xf2, 0x81]), ct));
}

export function signFourGod(
  url: string,
  bodyBytes: Uint8Array | null,
  device: DeviceSignProfile,
  opts: SignOptions = {},
): Record<string, string> {
  const u = new URL(url);
  const query = u.search.replace(/^\?/, "");
  const nowMs = opts.nowMs ?? Date.now();
  const tsSec = opts.khronos ?? Math.floor(nowMs / 1000);
  const aidInQuery = u.searchParams.get("aid") || "1967";
  const stubHex = bodyBytes && bodyBytes.length ? md5hex(bodyBytes) : "";

  const argus = argusEncrypt(query, tsSec, device, stubHex, {
    envVarint4: opts.envVarint4 ?? 0x48000000,
    ...opts,
  });
  const ladon = ladonTable(
    tsSec,
    LICENSE_ID,
    opts.ladonAid || aidInQuery,
    opts.ladonRand4 ?? opts.randVal,
  );

  const headers: Record<string, string> = {
    "x-khronos": String(tsSec),
    "x-argus": argus,
    "x-ladon": ladon,
    "x-ss-req-ticket": String(nowMs),
    "sdk-version": "2",
    "passport-sdk-version": "50564",
    "x-xs-from-web": "0",
  };
  if (opts.withHelios)
    headers["x-helios"] = ladonTable(
      tsSec,
      LICENSE_ID,
      opts.heliosAid || opts.ladonAid || aidInQuery,
      opts.ladonRand4 ?? opts.randVal,
    );
  if (stubHex) headers["x-ss-stub"] = stubHex;
  return headers;
}

export type J3Entropy = {
  EnvLaunch: number;
  EnvPID: number;
  NowSecs: number;
  MessageRandom: number;
  Random: number;
  PackedRandom: number;
  GorgonRandom: number;
  HeliosRandom: number;
};

export function drawJ3Entropy(
  entBuf: Uint8Array,
  nowMillis: number,
): J3Entropy {
  const dv = new DataView(entBuf.buffer, entBuf.byteOffset, entBuf.byteLength);
  const n = dv.getBigUint64(0, true);
  return {
    EnvLaunch: 100 + Number(n % 21n),
    EnvPID: 10001 + (dv.getUint16(8, true) % 2000),
    NowSecs: Math.trunc(nowMillis / 1000),
    MessageRandom: dv.getUint32(0, true) >>> 0,
    Random: dv.getUint32(4, true) >>> 0,
    PackedRandom: dv.getUint32(8, true) >>> 0,
    GorgonRandom: dv.getUint16(12, true) >>> 0,
    HeliosRandom: dv.getUint32(12, true) >>> 0,
  };
}

export function signNewGen(
  url: string,
  bodyBytes: Uint8Array | null,
  device: DeviceSignProfile,
  opts: {
    nowMillis?: number;
    entropy?: J3Entropy;
    entropyBytes?: Uint8Array;
    versionName?: string | undefined;
  } = {},
): { url: string; headers: Record<string, string> } {
  const u = new URL(url);
  const nowMs = opts.nowMillis ?? Date.now();
  const base = BigInt(nowMs);
  const ent =
    opts.entropy ??
    drawJ3Entropy(opts.entropyBytes ?? randomBytesU8(16), nowMillisSafe(nowMs));
  const hasBody = bodyBytes != null && bodyBytes.length > 0;
  const bodyMD5 = hasBody ? md5buf(bodyBytes!) : new Uint8Array(16);

  const baseParams: [string, string][] = [];
  for (const [k, v] of u.searchParams.entries()) baseParams.push([k, v]);

  let query = "",
    ticket = 0n,
    khronos = 0;
  for (let offset = 0n; offset < 32n; offset++) {
    ticket = base + offset;
    khronos = Number(ticket / 1000n) >>> 0;
    const withTicket: [string, string][] = [
      ...baseParams,
      ["ts", String(khronos)],
      ["_rticket", ticket.toString()],
    ];
    query = withTicket.map(([k, v]) => `${encComp(k)}=${encComp(v)}`).join("&");
    const sum = sm3(new TextEncoder().encode(query));
    if (branchOf(sum, bodyMD5, le32(khronos)) !== 1) break;
  }
  if (ent.NowSecs === 0) ent.NowSecs = khronos;
  const rawURL = `${u.origin}${u.pathname}?${query}`;
  const b64le = (buf: Uint8Array) =>
    Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString("base64");

  const headers: Record<string, string> = {
    Accept: "application/json; charset=utf-8,application/x-protobuf",
    "x-xs-from-web": "0",
    "x-ss-req-ticket": ticket.toString(),
    "x-tt-request-tag": "t=0;n=0",
    "sdk-version": "2",
    "passport-sdk-version": "50561",
    "x-vc-bdturing-sdk-version": "3.7.2.cn",
    "x-khronos": String(khronos),
    "x-ladon": b64le(be32(khronos)),
    "x-argus": b64le(le32(khronos)),
    "x-gorgon": xGorgon(
      query,
      bodyBytes || null,
      hasBody,
      khronos,
      ent.GorgonRandom >>> 0,
    ),
    "x-helios": assembleHelios(khronos, ent.HeliosRandom >>> 0),
    "x-medusa": assembleMedusa(
      rawURL,
      bodyBytes || null,
      hasBody,
      khronos,
      device.device_id || u.searchParams.get("device_id") || "",
      opts.versionName || u.searchParams.get("version_name") || "6.1.7.32",
      ent,
    ),
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json; charset=UTF-8";
    headers["x-ss-stub"] = Buffer.from(bodyMD5).toString("hex").toUpperCase();
  }
  return { url: rawURL, headers };
}

function nowMillisSafe(ms: number): number {
  return ms;
}

function encComp(val: string): string {
  const bytes = new TextEncoder().encode(String(val));
  const UNRES = "-_.!~*'()";
  let out = "";
  for (const c of bytes) {
    if (
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      UNRES.includes(String.fromCharCode(c))
    )
      out += String.fromCharCode(c);
    else out += "%" + c.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

export { hexEncode };
