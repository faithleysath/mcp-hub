/**
 * NovelSoundReader backed by the in-Worker wasm32-wasip1 core.
 *
 * It maps the existing `/api/v1/*` reads onto the same guest calls used by the
 * tunnel client, so the MCP tools and normalizers stay unchanged.
 */
import { UpstreamError, type QueryValue, type RequestOptions, type NovelSoundReader } from './client';
import { wasmCall } from './wasm-core';

export class WasmNovelClient implements NovelSoundReader {
  async get(
    path: string,
    query?: Record<string, QueryValue>,
    _options: RequestOptions = {},
  ): Promise<unknown> {
    const { status, json } = await wasmCall(path, query);
    if (status < 200 || status >= 300) {
      const obj = json && typeof json === 'object' ? (json as Record<string, unknown>) : null;
      const message = String(obj?.error ?? obj?.message ?? '').trim();
      throw new UpstreamError(`wasm guest HTTP ${status} · ${path}${message ? ` · ${message}` : ''}`, { status });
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
