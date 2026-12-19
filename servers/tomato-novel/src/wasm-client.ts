/**
 * NovelSoundReader backed by the in-Worker wasm32-wasip1 core.
 *
 * Supports native /api/v1 reads and named, structured /v1 reads.
 */
import { UpstreamError, type QueryValue, type RequestOptions, type NovelSoundReader } from './client';
import { wasmCall } from './wasm-core';

export class WasmNovelClient implements NovelSoundReader {
  async get(path: string, query?: Record<string, QueryValue>, options: RequestOptions = {}): Promise<unknown> {
    const { status, json } = await wasmCall(path, query);
    if (status < 200 || status >= 300) throw new UpstreamError('上游请求失败', { status });
    // /v1 returns its object directly; both families use success:false on guest failure.
    const body = json as { code?: unknown; Code?: unknown; BaseResp?: { StatusCode?: unknown }; success?: boolean } | null;
    if (body?.success === false) throw new UpstreamError('书源请求失败');
    const raw = body?.code ?? body?.Code ?? body?.BaseResp?.StatusCode;
    if (raw != null) {
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^-?\d+$/.test(raw)))
        throw new UpstreamError('无效业务码');
      const code = Number(raw);
      if (!Number.isSafeInteger(code)) throw new UpstreamError('无效业务码');
      if (code !== 0 && code !== 200 && !options.allowCodes?.includes(code))
        throw new UpstreamError('上游业务失败', { upstreamCode: code });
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
      throw new UpstreamError(`wasm guest 返回了意外的响应类型: ${path}`);
    }
    return payload as Record<string, unknown>;
  }
}
