/**
 * NovelSoundReader backed by the in-Worker wasm32-wasip1 core.
 *
 * Supports native /api/v1 reads and named, structured /v1 reads.
 * Enforces serialized WASM access even when invoked from hybrid tools.
 */
import { UpstreamError, type QueryValue, type RequestOptions, type NovelSoundReader } from './client';
import { wasmCall } from './wasm-core';

export type WasmLocker = <T>(fn: () => Promise<T>) => Promise<T>;

export interface WasmClientOptions {
  signal?: AbortSignal;
  cacheEnabled?: boolean;
  acquireWasm?: WasmLocker;
}

export class WasmNovelClient implements NovelSoundReader {
  readonly signal?: AbortSignal;
  readonly cacheEnabled: boolean;
  private readonly acquireWasm?: WasmLocker;
  /** Per-request re-entrancy flag set only while this request holds `serialize()`. */
  locked = false;

  constructor(options: WasmClientOptions = {}) {
    this.signal = options.signal;
    this.cacheEnabled = options.cacheEnabled ?? false;
    this.acquireWasm = options.acquireWasm;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    if (this.locked || !this.acquireWasm) return fn();
    return this.acquireWasm(async () => {
      this.locked = true;
      try {
        return await fn();
      } finally {
        this.locked = false;
      }
    });
  }

  async get(path: string, query?: Record<string, QueryValue>, options: RequestOptions = {}): Promise<unknown> {
    const { status, json } = await this.runSerialized(() => wasmCall(path, query));
    if (status < 200 || status >= 300) throw new UpstreamError('Upstream request failed', { status });
    // /v1 returns its object directly; both families use success:false on guest failure.
    const body = json as { code?: unknown; Code?: unknown; BaseResp?: { StatusCode?: unknown }; success?: boolean } | null;
    if (body?.success === false) throw new UpstreamError('Book source request failed');
    const raw = body?.code ?? body?.Code ?? body?.BaseResp?.StatusCode;
    if (raw != null) {
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^-?\d+$/.test(raw)))
        throw new UpstreamError('Invalid API code');
      const code = Number(raw);
      if (!Number.isSafeInteger(code)) throw new UpstreamError('Invalid API code');
      if (code !== 0 && code !== 200 && !options.allowCodes?.includes(code))
        throw new UpstreamError('Upstream API error', { upstreamCode: code });
    }
    return json;
  }

  async getObject(
    path: string,
    query?: Record<string, QueryValue>,
    options: RequestOptions = {},
  ): Promise<Record<string, unknown>> {
    const payload = await this.get(path, query, options);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new UpstreamError(`Unexpected WASM response type: ${path}`);
    }
    return payload as Record<string, unknown>;
  }
}
