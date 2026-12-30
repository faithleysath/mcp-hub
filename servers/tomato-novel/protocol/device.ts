import { TomatoError } from "../errors";
import {
  aesDecrypt,
  aesEncrypt,
  b64decode,
  b64encode,
  concatU8,
  hexEncode,
  maybeDecompress,
  pkcs7Pad,
  pkcs7Unpad,
  randomBytesU8,
  sha512,
  uuid4,
  gzipBytes,
  md5hex,
} from "./crypto";
import { signFourGod, signNewGen } from "./sign";
import { asRecord, str, num } from "./json";
import type { HttpTransport, TransportResponse } from "./transport";

export const REGISTER_KEY_MASTER = b64decode("rCXGfd2POMGzeiNIgo4iLg==");
export const TT_FIXED = b64decode(
  "TdTC5rgxYgkOUrPHpnM7pByyRiuCmrWKGWs521cXdST0m69/COjWjSanLjfBqVovHwWlGJKu8pSXMrYqOKrdWA==",
);
const TT_MAGIC = new Uint8Array([0x74, 0x63, 0x05, 0x10, 0x00, 0x00]);
const DH_REQ_KEY = REGISTER_KEY_MASTER;
const DH_P = BigInt(
  "2410312426921032588552076022197566074856950548502459942654116941958108831682612228890093858261341614673227141477904012196503648957050582631942730706805009223062734745341073406696246014589361659774041027169249453200378729434170325843778659198143763193776859869524088940195577346119843545301547043747207749969763750084308926339295559968882457872412993810129130294592999947926365264059284647209730384947211681434464714438488520940127459844288859336526896320919633919",
);
const CM_PRIME_HEX =
  "ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7edee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf0598da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb9ed529077096966d670c354e4abc9804f1746c08ca237327ffffffffffffffff";
const CM_P = BigInt("0x" + CM_PRIME_HEX);

export type RuntimeDevice = {
  device_id: string;
  install_id: string;
  cdid: string;
  openudid: string;
  clientudid?: string | undefined;
  channel: string;
  version_code: string;
  version_name: string;
  device_type: string;
  device_brand: string;
  os_api: string;
  os_version: string;
  resolution: string;
  dpi: string;
  host_abi?: string | undefined;
  rom_version?: string | undefined;
  keyBytes: Uint8Array;
  keyver: number | string;
  slot?: number;
  refreshKey?: () => Promise<{
    keyBytes: Uint8Array;
    keyver: number | string;
  }>;
};

export function goEscape(s: unknown): string {
  const b = new TextEncoder().encode(String(s));
  let out = "";
  for (const c of b) {
    if (
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 45 ||
      c === 95 ||
      c === 46 ||
      c === 126
    )
      out += String.fromCharCode(c);
    else if (c === 32) out += "+";
    else out += "%" + c.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

export function goEncodePairs(pairs: [string, unknown][], sort = true): string {
  const arr = pairs
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [String(k), String(v)] as [string, string]);
  if (sort) arr.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return arr
    .map(
      ([k, v]) =>
        `${goEscape(k)}=${k === "item_ids" ? goEscape(v).replace(/%2C/g, ",") : goEscape(v)}`,
    )
    .join("&");
}

export const READING724_BAG: Record<string, string> = {
  ac: "wifi",
  channel: "xiaomi_1967_64",
  aid: "1967",
  app_name: "novelapp",
  version_code: "72432",
  version_name: "7.2.4.32",
  device_platform: "android",
  os: "android",
  ssmix: "a",
  device_type: "25053RT47C",
  device_brand: "Redmi",
  language: "zh",
  os_api: "36",
  os_version: "16",
  manifest_version_code: "72432",
  resolution: "1280*2620",
  dpi: "520",
  update_version_code: "72432",
  host_abi: "arm64-v8a",
  dragon_device_type: "phone",
  pv_player: "72432",
  compliance_status: "0",
  need_personal_recommend: "1",
  player_so_load: "1",
  is_android_pad_screen: "0",
  rom_version: "miui_V816_OS3.0.9.0.WOLCNXM",
};

export function reading724(
  device: Partial<RuntimeDevice>,
  biz: Record<string, unknown> = {},
): Record<string, string> {
  const p: Record<string, string> = {
    ...READING724_BAG,
    iid: String(device.install_id ?? ""),
    device_id: String(device.device_id ?? ""),
    cdid: String(device.cdid || ""),
    openudid: String(device.openudid || device.device_id || ""),
  };
  for (const [k, v] of Object.entries(biz)) {
    if (v === undefined || v === null) continue;
    p[k] = String(v);
  }
  return p;
}

export function j3Bag(
  device: Partial<RuntimeDevice>,
  biz: Record<string, unknown> = {},
): Record<string, string> {
  const vc = device.version_code || "61732";
  const p: Record<string, string> = {
    iid: String(device.install_id ?? ""),
    device_id: String(device.device_id ?? ""),
    ac: "wifi",
    channel: device.channel || "xiaomi_1967_64",
    aid: "1967",
    app_name: "novelapp",
    cdid: device.cdid || "",
    version_code: vc,
    version_name: device.version_name || "6.1.7.32",
    device_platform: "android",
    os: "android",
    ssmix: "a",
    device_type: device.device_type || "23127PN0CC",
    device_brand: device.device_brand || "Xiaomi",
    language: "zh",
    os_api: String(device.os_api || "34"),
    os_version: String(device.os_version || "14"),
    manifest_version_code: vc,
    resolution: device.resolution || "1200*2670",
    dpi: String(device.dpi || "460"),
    update_version_code: vc,
    host_abi: "arm64-v8a",
    dragon_device_type: "phone",
    pv_player: vc,
    compliance_status: "0",
    need_personal_recommend: "1",
    player_so_load: "1",
    is_android_pad_screen: "0",
    openudid: device.openudid || "",
  };
  for (const [k, v] of Object.entries(biz)) {
    if (v === undefined || v === null || v === "") continue;
    p[k] = String(v);
  }
  return p;
}

export const UA_CRONET_J3 = (device: Partial<RuntimeDevice>) =>
  `com.dragon.read/${device.version_code || "61732"} (Linux; U; Android ${device.os_version || "14"}; zh_CN; ${device.device_type || "23127PN0CC"}; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)`;
export const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const UA_NOVEL_DETAIL =
  "com.dragon.read/70932 (Linux; U; Android 13; zh_CN; 2112123AC; Build/TKQ1.221114.001; Cronet/TTNetVersion:b9c3e521 2025-09-09 QuicVersion:c67e9834 2025-09-08)";
export const UA_ANDROID_BROWSER = "Mozilla/5.0 (Linux; Android 13)";

export function makeDeviceProfile(): Omit<
  RuntimeDevice,
  "device_id" | "install_id" | "keyBytes" | "keyver"
> {
  return {
    cdid: uuid4(),
    openudid: hexEncode(randomBytesU8(8)),
    clientudid: uuid4(),
    channel: "43536163a",
    version_code: "73733",
    version_name: "7.3.7.33",
    device_type: "P30",
    device_brand: "HUAWEI",
    os_api: "31",
    os_version: "12",
    resolution: "1280*720",
    dpi: "240",
    host_abi: "arm64-v8a",
    rom_version: "S643.217451.03386707",
  };
}

export function commonQuery(
  device: Partial<RuntimeDevice>,
  tsMs = Date.now(),
): Record<string, string> {
  return {
    iid: String(device.install_id ?? ""),
    device_id: String(device.device_id ?? ""),
    ac: "wifi",
    channel: device.channel || "43536163a",
    aid: "1967",
    app_name: "novelapp",
    version_code: device.version_code || "73733",
    version_name: device.version_name || "7.3.7.33",
    device_platform: "android",
    os: "android",
    ssmix: "a",
    device_type: device.device_type || "P30",
    device_brand: device.device_brand || "HUAWEI",
    language: "zh",
    os_api: device.os_api || "31",
    os_version: device.os_version || "12",
    manifest_version_code: device.version_code || "73733",
    resolution: device.resolution || "1280*720",
    dpi: device.dpi || "240",
    update_version_code: device.version_code || "73733",
    _rticket: String(tsMs),
    host_abi: device.host_abi || "arm64-v8a",
    cdid: device.cdid || "",
    openudid: device.openudid || "",
  };
}

const QUERY_ORDER = [
  "iid",
  "device_id",
  "ac",
  "channel",
  "aid",
  "app_name",
  "version_code",
  "version_name",
  "device_platform",
  "os",
  "ssmix",
  "device_type",
  "device_brand",
  "language",
  "os_api",
  "os_version",
  "manifest_version_code",
  "resolution",
  "dpi",
  "update_version_code",
  "_rticket",
  "host_abi",
  "cdid",
  "openudid",
  "item_ids",
  "key_register_ts",
  "book_id",
  "req_type",
];

export function urlEncodeWaylon(s: unknown): string {
  return encodeURIComponent(String(s))
    .replace(/[!'()]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%2A/g, "*")
    .replace(/%2B/g, "+");
}

export function encodeQueryWaylon(params: Record<string, unknown>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  const add = (k: string, v: unknown) => {
    if (v === undefined || v === null || seen.has(k)) return;
    seen.add(k);
    let ev = urlEncodeWaylon(v);
    if (k === "item_ids") ev = ev.replace(/%2C/g, ",");
    parts.push(`${urlEncodeWaylon(k)}=${ev}`);
  };
  for (const k of QUERY_ORDER) if (k in params) add(k, params[k]);
  for (const [k, v] of Object.entries(params)) add(k, v);
  return parts.join("&");
}

export function uaDragon(device: Partial<RuntimeDevice>): string {
  const vc = device.version_code || "73733";
  const rom = (device.rom_version || "S643.217451.03386707").split("+")[0];
  return `com.dragon.read/${vc} (Linux; U; Android ${device.os_version || "12"}; zh_CN; ${device.device_type || "P30"}; Build/${rom}; Cronet/TTNetVersion:8d40f833 2026-03-03)`;
}

function le64Device(deviceId: string): Uint8Array {
  const le = new Uint8Array(16);
  let n = BigInt(deviceId);
  for (let i = 0; i < 8; i++) {
    le[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return le;
}

export async function registerDevice(
  transport: HttpTransport,
  signal: AbortSignal,
): Promise<Omit<RuntimeDevice, "keyBytes" | "keyver">> {
  const prof = makeDeviceProfile();
  const now = Date.now();
  const params = {
    ac: "wifi",
    channel: "43536163a",
    aid: "1967",
    app_name: "novelapp",
    version_code: "73733",
    version_name: "7.3.7.33",
    device_platform: "android",
    ssmix: "a",
    device_type: "P30",
    device_brand: "HUAWEI",
    language: "zh",
    os_api: "31",
    os_version: "12",
    openudid: prof.openudid,
    manifest_version_code: "73733",
    resolution: "1280*720",
    dpi: "240",
    update_version_code: "73733",
    _rticket: String(now),
    cdid: prof.cdid,
  };
  const qs = new URLSearchParams(params).toString();
  const body = {
    magic_tag: "ss_app_log",
    header: {
      display_name: "番茄小说",
      update_version_code: 73733,
      manifest_version_code: 73733,
      aid: 1967,
      channel: "43536163a",
      package: "com.dragon.read",
      app_version: "7.3.7.33",
      version_code: 73733,
      sdk_version: "3.7.2.cn",
      os: "Android",
      os_version: "12",
      os_api: 31,
      device_model: "P30",
      device_brand: "HUAWEI",
      device_manufacturer: "HUAWEI",
      cpu_abi: "arm64-v8a",
      density_dpi: 240,
      resolution: "1280x720",
      language: "zh",
      timezone: 8,
      access: "wifi",
      not_request_sender: 0,
      rom_version: prof.rom_version,
      cdid: prof.cdid,
      openudid: prof.openudid,
      clientudid: prof.clientudid,
      region: "CN",
      tz_name: "Asia/Shanghai",
      tz_offset: 28800,
      sim_region: "cn",
      req_id: uuid4(),
      apk_first_install_time: now - 86400000,
      is_system_app: 0,
      sdk_flavor: "china",
    },
    _gen_time: now,
  };
  const res = await transport.send({
    url: "https://log.snssdk.com/service/2/device_register/?" + qs,
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent":
        "com.dragon.read/73733 (Linux; U; Android 12; zh_CN; P30; Build/S643.217451.03386707;tt-ok/3.12.13.4-tiktok)",
    },
    body: new TextEncoder().encode(JSON.stringify(body)),
    signal,
  });
  let d: unknown = null;
  try {
    d = res.json();
  } catch {
    d = null;
  }
  const deviceRecord = asRecord(d);
  const device_id = String(deviceRecord.device_id_str || deviceRecord.device_id || "");
  const install_id = String(deviceRecord.install_id_str || deviceRecord.install_id || "");
  if (
    res.status !== 200 ||
    !device_id ||
    device_id === "0" ||
    !install_id ||
    install_id === "0"
  )
    throw new TomatoError("RATE_LIMITED", "Device registration unavailable", {
      retryable: true,
      httpStatus: res.status,
    });
  return { ...prof, device_id, install_id };
}

export async function appAlertCheck(
  transport: HttpTransport,
  device: RuntimeDevice,
  signal: AbortSignal,
): Promise<TransportResponse> {
  const q = commonQuery(device);
  delete q._rticket;
  q.ts = String(Math.floor(Date.now() / 1000));
  const url = `https://ichannel.snssdk.com/service/2/app_alert_check/?${new URLSearchParams(q)}`;
  const sig = signFourGod(url, null, device, { profile: "maicy" });
  return transport.send({
    url,
    method: "GET",
    headers: {
      ...sig,
      "content-type": "application/octet-stream;tt-data=a",
      "accept-encoding": "gzip",
      "log-encode-type": "gzip",
      "x-tt-request-tag": "t=0;n=1",
      "user-agent": uaDragon(device),
    },
    signal,
  });
}

export async function activatePrivilege(
  transport: HttpTransport,
  device: RuntimeDevice,
  signal: AbortSignal,
): Promise<TransportResponse> {
  const params = new URLSearchParams({
    aid: "1967",
    app_name: "novelapp",
    channel: "0",
    device_id: device.device_id,
    device_platform: "android",
    device_type: device.device_type || "P30",
    iid: device.install_id,
    os_version: "0",
    version_code: "63932",
    version_name: "6.3.9.32",
    manifest_version_code: "63932",
    update_version_code: "63932",
  });
  const url = `https://api5-normal-sinfonlinea.fqnovel.com/reading/user/privilege/add/v/?${params}`;
  const body = `{"add_count_daily":0,"amount":2592000,"privilege_id":7210376203117531962,"from":8,"unique_key":"${Date.now()}"}`;
  const bytes = new TextEncoder().encode(body);
  const sig = signFourGod(url, bytes, device, { profile: "maicy" });
  return transport.send({
    url,
    method: "POST",
    headers: {
      ...sig,
      "User-Agent": "com.dragon.read",
      "Content-Type": "application/json; charset=utf-8",
    },
    body: bytes,
    signal,
  });
}

export async function j3RegisterKey(
  transport: HttpTransport,
  d: RuntimeDevice,
  signal: AbortSignal,
): Promise<{ keyBytes: Uint8Array; keyver: number | string }> {
  const path = "/reading/crypt/registerkey";
  const ivAscii = randomBytesU8(8);
  const ivStr = hexEncode(ivAscii).slice(0, 16);
  const iv = new TextEncoder().encode(ivStr);
  const masterHex = "ac25c67ddd8f38c1b37a2348828e222e";
  const enc = aesEncrypt(le64Device(d.device_id), masterHex, iv, true);
  const bodyStr = JSON.stringify({
    content: b64encode(concatU8(iv, enc)),
    keyver: 0,
  });
  const bodyBytes = new TextEncoder().encode(bodyStr);
  const q = j3Bag(d, {});
  const tmp = `https://api5-normal-sinfonlinea.fqnovel.com${path}?${new URLSearchParams(q)}`;
  const { url, headers } = signNewGen(tmp, bodyBytes, d, {
    versionName: d.version_name,
  });
  headers["User-Agent"] = UA_CRONET_J3(d);
  const r = await transport.send({
    url,
    method: "POST",
    headers,
    body: bodyBytes,
    timeoutMs: 25000,
    signal,
  });
  const keyB64 = asRecord(asRecord(safeJson(r)).data).key;
  if (!keyB64)
    throw new TomatoError("MAINTENANCE", "Key negotiation failed", {
      retryable: true,
      httpStatus: r.status,
    });
  const raw = b64decode(String(keyB64));
  const keyBytes = aesDecrypt(raw.slice(16), masterHex, raw.slice(0, 16), true);
  const keyver = asRecord(asRecord(safeJson(r)).data).keyver;
  return {
    keyBytes,
    keyver: typeof keyver === "string" || typeof keyver === "number" ? keyver : 0,
  };
}

export async function maicyRegisterKey(
  transport: HttpTransport,
  device: RuntimeDevice,
  signal: AbortSignal,
): Promise<{ keyBytes: Uint8Array; keyver: number | string }> {
  const vcStr = "6.1.5.32";
  const params = new URLSearchParams({
    aid: "1967",
    app_name: "novelapp",
    channel: "0",
    device_id: device.device_id,
    device_platform: "android",
    iid: device.install_id,
    os_version: "0",
    version_code: vcStr,
    version_name: vcStr,
  });
  const sorted = [...params.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const url = `https://reading.snssdk.com/reading/crypt/registerkey?${sorted}`;
  const iv = randomBytesU8(16);
  const le = le64Device(device.device_id);
  const ct = aesEncrypt(pkcs7Pad(le, 16), REGISTER_KEY_MASTER, iv, false);
  const gz = gzipBytes(
    new TextEncoder().encode(
      JSON.stringify({ content: b64encode(concatU8(iv, ct)) }),
    ),
  );
  const sig = signFourGod(url, gz, device, { profile: "maicy" });
  const r = await transport.send({
    url,
    method: "POST",
    headers: {
      ...sig,
      "User-Agent": "com.dragon.read",
      "Content-Type": "application/json; charset=utf-8",
      "Content-Encoding": "gzip",
    },
    body: gz,
    signal,
  });
  const keyB64 = asRecord(asRecord(safeJson(r)).data).key;
  if (!keyB64)
    throw new TomatoError("MAINTENANCE", "Key negotiation failed", {
      retryable: true,
      httpStatus: r.status,
    });
  const raw = b64decode(String(keyB64));
  const keyBytes = pkcs7Unpad(
    aesDecrypt(raw.slice(16), REGISTER_KEY_MASTER, raw.slice(0, 16), false),
  );
  const keyver = asRecord(asRecord(safeJson(r)).data).keyver;
  return { keyBytes, keyver: typeof keyver === "string" || typeof keyver === "number" ? keyver : 0 };
}

function safeJson(r: TransportResponse): unknown {
  try {
    return r.json();
  } catch {
    return null;
  }
}

export function decodeChapterItem(
  item: unknown,
  keyBytes: Uint8Array,
): {
  ok: boolean;
  text?: string;
  puaCount: number;
  length: number;
  title?: string;
} {
  const itemRecord = asRecord(item);
  const contentStr = str(itemRecord.content || itemRecord.origin_content);
  if (!contentStr)
    return { ok: false, puaCount: 0, length: 0 };
  if (!contentStr || contentStr === "Invalid")
    return { ok: false, puaCount: 0, length: 0 };
  try {
    let raw: Uint8Array;
    const status = itemRecord.crypt_status;
    if (num(typeof status === "string" ? Number(status) : status) === 0) {
      const buf = b64decode(contentStr);
      if (buf.length < 17) return { ok: false, puaCount: 0, length: 0 };
      raw = pkcs7Unpad(
        aesDecrypt(buf.slice(16), keyBytes, buf.slice(0, 16), false),
      );
    } else {
      raw = new TextEncoder().encode(contentStr);
    }
    const text = new TextDecoder("utf-8").decode(maybeDecompress(raw));
    const puaCount = (text.match(/[\uE000-\uF8FF]/g) || []).length;
    return {
      ok: text.length > 50,
      text,
      length: text.length,
      puaCount,
      title: str(itemRecord.title),
    };
  } catch {
    return { ok: false, puaCount: 0, length: 0 };
  }
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    exp >>= 1n;
    base = (base * base) % mod;
  }
  return result;
}

function bigIntToBytesBE(n: bigint, javaStyle = false): Uint8Array {
  if (n === 0n) return new Uint8Array(0);
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  let b = Uint8Array.from(hex.match(/.{2}/g)!, (h) => parseInt(h, 16));
  if (javaStyle && b[0]! & 0x80) b = concatU8(new Uint8Array([0]), b);
  return b;
}

export function buildDhRequest(
  itemId: string,
  device: { device_id: string; install_id?: string },
): { url: string; headers: Record<string, string>; priv: bigint } {
  const privBytes = randomBytesU8(32);
  const a = BigInt("0x" + hexEncode(privBytes));
  const A = modPow(2n, a, DH_P);
  const aBytes = pkcs7Pad(bigIntToBytesBE(A, true), 16);
  const iv = randomBytesU8(16);
  const ct = aesEncrypt(aBytes, DH_REQ_KEY, iv, false);
  const yHeader = b64encode(concatU8(iv, ct));
  const url = `https://novel.snssdk.com/api/novel/book/reader/content/v1?aid=13&app_name=novelapp&channel=0&device_platform=android&device_type=25053RT47C&item_id=${encodeURIComponent(itemId)}&os_version=10&support_image=1&version_code=66.9`;
  const sig = signFourGod(url, null, device, { profile: "maicy" });
  return {
    url,
    priv: a,
    headers: {
      ...sig,
      "User-Agent":
        "com.ss.android.article.news/13400 (Linux; U; Android 10; zh_CN; tb8788p1_64_bsp; Build/QQ3A.200805.001; Cronet/TTNetVersion:fc4cebd3 2024-12-10 QuicVersion:d9628e3d 2024-10-11)",
      "Accept-Encoding": "identity",
      y: yHeader,
    },
  };
}

export function decryptDhResponse(
  status: number,
  headers: Headers,
  json: unknown,
  priv: bigint,
): string | null {
  const dataContent = str(asRecord(asRecord(json).data).content);
  if (status !== 200 || !json) return null;
  const yResp = headers.get("y") || "";
  let cResp = headers.get("c") || "";
  if ((cResp === "1" || cResp === "") && dataContent) cResp = dataContent;
  if (yResp && cResp) {
    try {
      const b = BigInt("0x" + hexEncode(b64decode(yResp)));
      const s = modPow(b, priv, DH_P);
      const key = bigIntToBytesBE(s, false).slice(0, 32);
      const contentBuf = b64decode(cResp);
      const plain = pkcs7Unpad(
        aesDecrypt(contentBuf.slice(16), key, contentBuf.slice(0, 16), false),
      );
      return new TextDecoder("utf-8").decode(plain);
    } catch {
      return null;
    }
  }
  if (dataContent.length > 50 && !/^[A-Za-z0-9+/=]{200,}$/.test(dataContent))
    return dataContent;
  return null;
}

export function buildCmRequest(
  bookId: string,
  itemIds: string[],
  device: RuntimeDevice,
): {
  url: string;
  bodyBytes: Uint8Array;
  headers: Record<string, string>;
  priv: bigint;
} {
  const privBytes = randomBytesU8(32);
  let priv = BigInt("0x" + hexEncode(privBytes)) % (CM_P - 1n);
  const pubKey = modPow(2n, priv, CM_P);
  const pubBytes = bigIntToBytesBE(pubKey, false);
  const iv = randomBytesU8(16);
  const ct = aesEncrypt(pkcs7Pad(pubBytes, 16), DH_REQ_KEY, iv, false);
  const keyField = b64encode(concatU8(iv, ct));
  const qs = new URLSearchParams({
    aid: "3040",
    app_name: "novelapp",
    channel: "0",
    device_id: device.device_id,
    device_platform: "android",
    device_type: "UGFFI55",
    iid: device.install_id,
    os_version: "0",
    version_code: "58932",
    version_name: "5.8.9.32",
  }).toString();
  const url = `https://novelfm-hl.snssdk.com/novelfm/playerapi/full/mget/v1/?${qs}`;
  const bodyObj = {
    book_id: String(bookId),
    item_ids: itemIds.map(String),
    key: keyField,
  };
  const bodyBytes = new TextEncoder().encode(JSON.stringify(bodyObj));
  const sig = signFourGod(url, bodyBytes, device, { profile: "maicy" });
  return {
    url,
    bodyBytes,
    priv,
    headers: {
      ...sig,
      "User-Agent": "com.dragon.read",
      "Content-Type": "application/json; charset=utf-8",
    },
  };
}

export function decryptCmResponse(
  json: unknown,
  priv: bigint,
): Record<
  string,
  { ok: boolean; text?: string; puaCount: number; title?: string }
> {
  const out: Record<
    string,
    { ok: boolean; text?: string; puaCount: number; title?: string }
  > = {};
  const itemInfos = asRecord(asRecord(json).data).item_infos;
  if (!itemInfos || typeof itemInfos !== "object") return out;
  const entries: [string, unknown][] = Array.isArray(itemInfos)
    ? itemInfos.map((v, i) => [String(asRecord(v).item_id ?? i), v])
    : Object.entries(asRecord(itemInfos));
  for (const [id, obj] of entries) {
    try {
      const objRecord = asRecord(obj);
      if (!objRecord.key || !objRecord.content) {
        out[id] = { ok: false, puaCount: 0 };
        continue;
      }
      const s = modPow(
        BigInt("0x" + hexEncode(b64decode(str(objRecord.key)))),
        priv,
        CM_P,
      );
      const aesKey = bigIntToBytesBE(s, false).slice(0, 32);
      const contentBuf = b64decode(str(objRecord.content));
      const plain = pkcs7Unpad(
        aesDecrypt(
          contentBuf.slice(16),
          aesKey,
          contentBuf.slice(0, 16),
          false,
        ),
      );
      const text = new TextDecoder("utf-8").decode(plain);
      const puaCount = (text.match(/[\uE000-\uF8FF]/g) || []).length;
      out[id] = { ok: text.length > 30, text, puaCount, title: str(objRecord.title) };
    } catch {
      out[id] = { ok: false, puaCount: 0 };
    }
  }
  return out;
}

export type Paragraph = { idx: number; text: string };
export type ParsedChapter = {
  paragraphs: Paragraph[];
  images: { url: string; alt?: string }[];
  plainText: string;
  puaCount: number;
  valid: boolean;
  reliableIdx: boolean;
};

const HTML_NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  hellip: "…",
};

export function decodeHtmlEntities(s: string): string {
  return s
    .replace(
      /&#(?:x([0-9a-fA-F]+)|(\d+));/g,
      (raw, hex: string | undefined, dec: string | undefined) => {
        const cp = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
        if (
          !Number.isFinite(cp) ||
          cp <= 0 ||
          cp > 0x10ffff ||
          (cp >= 0xd800 && cp <= 0xdfff)
        )
          return raw;
        return String.fromCodePoint(cp);
      },
    )
    .replace(
      /&([a-z]+);/gi,
      (raw, name: string) => HTML_NAMED_ENTITIES[name.toLowerCase()] ?? raw,
    )
    .replace(/&amp;/gi, "&");
}

export function parseChapterHtml(html: string): ParsedChapter {
  const puaCount = (html.match(/[\uE000-\uF8FF]/g) || []).length;
  const images: { url: string }[] = [];
  for (const m of html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    const u = m[1]!;
    if (/^https:\/\//i.test(u)) images.push({ url: u });
  }
  const paragraphs: Paragraph[] = [];
  let sawIdx = false;
  for (const m of html.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    const clean = decodeHtmlEntities(
      inner
        .replace(/<img\b[^>]*>/gi, "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, ""),
    ).trim();
    if (!clean) continue;
    const idxMatch = /\bidx=["']?(\d+)["']?/i.exec(attrs);
    if (idxMatch) sawIdx = true;
    paragraphs.push({
      idx: idxMatch ? Number(idxMatch[1]) : paragraphs.length,
      text: clean,
    });
  }
  if (!paragraphs.length) {
    const text = decodeHtmlEntities(html.replace(/<[^>]+>/g, "")).trim();
    if (text) {
      text
        .split(/\n+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((t, i) => paragraphs.push({ idx: i, text: t }));
    }
  }
  const plainText = paragraphs.map((p) => p.text).join("\n");
  const looksCipher = /^[A-Za-z0-9+/=]{200,}$/.test(plainText.trim());
  return {
    paragraphs,
    images,
    plainText,
    puaCount,
    valid: plainText.trim().length > 0 && puaCount === 0 && !looksCipher,
    reliableIdx: sawIdx,
  };
}
