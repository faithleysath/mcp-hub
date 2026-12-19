/**
 * NovelSoundReader backed by the in-Worker wasm32-wasip1 core.
 *
 * It maps the existing `/api/v1/*` reads onto the same guest calls used by the
 * tunnel client, so the MCP tools and normalizers stay unchanged.
 */
import { UpstreamError, type QueryValue, type RequestOptions, type NovelSoundReader } from './client';
import { wasmCall } from './wasm-core';

export class WasmNovelClient implements NovelSoundReader {
  async get(path: string, query?: Record<string, QueryValue>, options: RequestOptions = {}): Promise<unknown> {
    const { status, json } = await wasmCall(path, query);
    if (status < 200 || status >= 300) throw new UpstreamError('上游请求失败', { status });
    const raw = (json as { code?: unknown } | null)?.code;
    if (raw != null) {
      const code = Number(raw);
      if (!Number.isSafeInteger(code)) throw new UpstreamError('无效业务码');
      if (code !== 0 && !options.allowCodes?.includes(code))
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
