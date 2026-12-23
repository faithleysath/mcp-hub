/**
 * In-Worker host for the fqapi_core wasm32-wasip1 build.
 *
 * Provenance: novel-sound PR #648 `Plugin/fanqie-category` (GPL-3.0), built with
 *   cargo build --locked --release --target wasm32-wasip1 \
 *     --no-default-features --features novel-wasm-fanqie-json --lib
 * plus a one-line patch in novel_profile.rs::query() that passes the caller's
 * query string through unchanged (the plugin build otherwise forced
 * `/api/v1/search` to tab_type=3/count=10 and dropped unknown query keys).
 *
 * The guest needs only:
 *   - 7 wasi_snapshot_preview1 functions (clock/environ/fd_write/poll_oneoff/
 *     proc_exit/random_get),
 *   - the fq_novel_v1 host capability: invoke(op, ptr, len) + receive(ptr, len).
 *     op 0 = HTTPS request (JSON in, JSON out), op 1..3 = device-pool storage.
 *
 * Workers' JSPI (`WebAssembly.Suspending` / `WebAssembly.promising`) lets the
 * guest's synchronous call into `invoke` suspend while we await fetch() / KV.
 * A single wasm instance is shared per isolate, so calls are serialized by a
 * small promise mutex.
 */
import { metrics } from "./guard";
import { boundedBody, TooLarge } from "../../shared/crypto";
import wasmModule from "./wasm/fqapi_core.wasm";
import { UpstreamError, type QueryValue } from "./client";

const td = new TextDecoder();
const te = new TextEncoder();

interface WasmExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  novel_alloc: (len: number) => number;
  novel_free: (ptr: number, len: number) => void;
  novel_request: (ptr: number, len: number) => bigint;
}

let memory: WebAssembly.Memory | null = null;
let reply: Uint8Array = new Uint8Array(0);
let novelAlloc: ((len: number) => number) | null = null;
let novelFree: ((ptr: number, len: number) => void) | null = null;
let novelRequest: ((ptr: number, len: number) => Promise<bigint>) | null = null;
let initPromise: Promise<void> | null = null;

/** KV used to persist the wasm guest's device pool (set from the request env). */
let kvStore: KVNamespace | undefined;
/** In-isolate first-level storage cache (also shields against KV eventual consistency). */
const storage = new Map<string, Uint8Array>();

export function setWasmStorage(kv: KVNamespace | undefined): void {
  kvStore = kv;
}

function dv(): DataView {
  return new DataView(memory!.buffer);
}
function u8(ptr: number, len: number): Uint8Array {
  return new Uint8Array(memory!.buffer, ptr, len);
}

function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const wasi = {
  clock_time_get(_clockId: number, _precision: number, outPtr: number): number {
    dv().setBigUint64(outPtr, BigInt(Date.now()) * 1_000_000n, true);
    return 0;
  },
  environ_sizes_get(numPtr: number, sizePtr: number): number {
    dv().setUint32(numPtr, 0, true);
    dv().setUint32(sizePtr, 0, true);
    return 0;
  },
  environ_get(): number {
    return 0;
  },
  fd_write(
    _fd: number,
    iovs: number,
    iovsLen: number,
    nwrittenPtr: number,
  ): number {
    let total = 0;
    const d = dv();
    for (let i = 0; i < iovsLen; i += 1) {
      const ptr = d.getUint32(iovs + i * 8, true);
      const len = d.getUint32(iovs + i * 8 + 4, true);

      total += len;
    }
    d.setUint32(nwrittenPtr, total, true);
    return 0;
  },
  random_get(ptr: number, len: number): number {
    crypto.getRandomValues(u8(ptr, len));
    return 0;
  },
  proc_exit(code: number): void {
    throw new Error(`wasm proc_exit ${code}`);
  },
  poll_oneoff: new (WebAssembly as any).Suspending(
    async (inPtr: number, outPtr: number, count: number, eventsPtr: number) => {
      const d = dv();
      if (count !== 1 || d.getUint8(inPtr + 8) !== 0) return 28;
      const userdata = d.getBigUint64(inPtr, true);
      const sleepNs = d.getBigUint64(inPtr + 24, true);
      const ms = Number(sleepNs / 1_000_000n);
      if (ms > 0 && !active.aborted)
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            active.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, Math.min(ms, 30000));
          active.addEventListener("abort", done, { once: true });
        });
      const ev = new Uint8Array(32);
      new DataView(ev.buffer).setBigUint64(0, userdata, true);
      u8(outPtr, 32).set(ev);
      d.setUint32(eventsPtr, 1, true);
      return 0;
    },
  ),
};

async function readStorage(name: string): Promise<Uint8Array | null> {
  const cached = storage.get(name);
  if (cached) return cached;
  if (kvStore) {
    try {
      const ab = await kvStore.get(`wasm:${name}`, { type: "arrayBuffer" });
      if (ab) {
        const bytes = new Uint8Array(ab);
        storage.set(name, bytes);
        return bytes;
      }
    } catch {
      stats.readsFailed++;
    }
  }
  return null;
}

async function writeStorage(name: string, value: Uint8Array): Promise<void> {
  storage.set(name, value);
  if (kvStore) {
    try {
      await kvStore.put(`wasm:${name}`, value);
    } catch {
      stats.writesFailed++;
    }
  }
}

async function deleteStorage(name: string): Promise<void> {
  storage.delete(name);
  if (kvStore) {
    try {
      await kvStore.delete(`wasm:${name}`);
    } catch {
      stats.writesFailed++;
    }
  }
}

/** fqapi_core.wasm forwards rank_sub_info_id but drops category_id and pins rank_sub_info_type=0. */
export function normalizeRankRequestUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  if (url.pathname !== "/reading/bookapi/bookmall/cell/change/v1/") return rawUrl;
  const subId = url.searchParams.get("rank_sub_info_id");
  if (!subId || subId === "0" || !/^\d+$/.test(subId)) return rawUrl;
  url.searchParams.set("rank_sub_info_type", "1");
  url.searchParams.set("category_id", subId);
  return url.toString();
}

async function invoke(
  operation: number,
  pointer: number,
  size: number,
): Promise<number> {
  try {
    active.throwIfAborted();
    const input = u8(pointer, size);
    if (operation === 0) {
      const req = JSON.parse(td.decode(input)) as {
        method?: string;
        url: string;
        headers?: Array<[string, string]>;
        body?: string;
        timeoutMs?: number;
      };
      const headers: Record<string, string> = {};
      for (const [k, v] of req.headers ?? []) headers[k] = v;
      const timeout = Math.max(
        1_000,
        Math.min(req.timeoutMs ?? 30_000, 30_000),
      );
      const method = req.method ?? "GET";
      const targetUrl =
        method.toUpperCase() === "GET" ? normalizeRankRequestUrl(req.url) : req.url;
      const res = await fetch(targetUrl, {
        method,
        headers,
        body: req.body ? b64decode(req.body) : undefined,
        signal: AbortSignal.any([active, AbortSignal.timeout(timeout)]),
      });
      const buf = await boundedBody(res, 4 * 1024 * 1024);
      reply = te.encode(
        JSON.stringify({
          status: res.status,
          headers: [...res.headers.entries()],
          body: b64encode(buf),
        }),
      );
      return reply.length;
    }
    if (operation === 1) {
      const found = await readStorage(td.decode(input));
      if (!found) return -1;
      reply = found;
      return reply.length;
    }
    if (operation === 2) {
      const zero = input.indexOf(0);
      const name = td.decode(input.subarray(0, zero));
      await writeStorage(name, Uint8Array.from(input.subarray(zero + 1)));
      reply = new Uint8Array(0);
      return 0;
    }
    if (operation === 3) {
      await deleteStorage(td.decode(input));
      reply = new Uint8Array(0);
      return 0;
    }

    return -1;
  } catch (error) {
    if (error instanceof TooLarge) stats.oversized++;
    return -1;
  }
}

const fqCapability = {
  invoke: new (WebAssembly as any).Suspending(invoke),
  receive(pointer: number, size: number): number {
    if (reply.length !== size) return -1;
    if (size) u8(pointer, size).set(reply);
    return size;
  },
};

export async function initWasm(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const instance = await WebAssembly.instantiate(
      wasmModule as unknown as WebAssembly.Module,
      {
        wasi_snapshot_preview1: wasi,
        fq_novel_v1: fqCapability,
      },
    );
    const exports = instance.exports as unknown as WasmExports;
    memory = exports.memory;
    exports._initialize?.();
    novelAlloc = exports.novel_alloc;
    novelFree = exports.novel_free;
    novelRequest = (WebAssembly as any).promising(exports.novel_request) as (
      ptr: number,
      len: number,
    ) => Promise<bigint>;
  })();
  try {
    await initPromise;
  } catch (error) {
    initPromise = null;
    throw error;
  }
}

/** Serialize guest calls: one wasm instance (one memory/reply buffer) per isolate. */
let stats = metrics();
let active: AbortSignal;
export function setSignal(
  signal: AbortSignal,
  current: ReturnType<typeof metrics>,
) {
  stats = current;
  active = signal;
}
export function encodeQuery(query?: Record<string, QueryValue>): string {
  if (!query) return "";
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length) usp.set(key, value.join(","));
    } else {
      usp.set(key, String(value));
    }
  }
  return usp.toString();
}

export interface WasmGuestResult {
  status: number;
  json: unknown;
}

/** Call the wasm guest with one GET request (path + query) and parse its JSON reply. */
export async function wasmCall(
  path: string,
  query?: Record<string, QueryValue>,
): Promise<WasmGuestResult> {
  active.throwIfAborted();
  await initWasm();
  const input = te.encode(
    JSON.stringify({
      method: "GET",
      path,
      query: encodeQuery(query),
      body: null,
    }),
  );
  const ptr = novelAlloc!(input.length);
  const previous = stats.oversized;
  let ret: bigint;
  try {
    u8(ptr, input.length).set(input);
    ret = await novelRequest!(ptr, input.length);
  } finally {
    novelFree!(ptr, input.length);
  }

  const len = Number(ret & 0xffffffffn);
  const hi = Number(ret >> 32n);
  if (stats.oversized > previous) {
    if (hi && len) novelFree!(hi, len);
    throw new UpstreamError(
      "Upstream response exceeds 4 MiB",
      { status: 413, code: path.endsWith("/directory") ? "directory_too_large" : undefined },
    );
  }
  if (!hi || !len) throw new UpstreamError(`Empty WASM response for ${path}`);
  const frame = u8(hi, len).slice();
  novelFree!(hi, len);

  const status = new DataView(frame.buffer).getInt32(0, false);
  const jsonText = td.decode(frame.subarray(4));
  let json: unknown;
  try {
    json = JSON.parse(jsonText);
  } catch {
    throw new UpstreamError("Invalid upstream response");
  }
  return { status, json };
}
