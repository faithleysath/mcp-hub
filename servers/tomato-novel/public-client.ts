/**
 * Pure TypeScript read-only client for unsigned `reading.snssdk.com` endpoints.
 *
 * Independent of the WASM guest and its serial queue: enforces a 6s per-request
 * timeout, 10s total tool budget, and 4 MiB response body limit.
 */
import { boundedBody, TooLarge } from '../../shared/crypto';
import { UpstreamError, type QueryValue } from './client';
import { ToolError, type JsonObject } from './normalize';

const BASE_URL = 'https://reading.snssdk.com';
const PER_REQUEST_MS = 6_000;
const TOTAL_TOOL_MS = 10_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const PROFILE = {
  aid: '1967',
  app_name: 'com.dragon.read',
  version_code: '74132',
  version_name: '7.4.1.32',
  os: 'android',
  os_api: '33',
  os_version: '13',
  device_platform: 'android',
  model: 'Pixel 7',
  brand: 'google',
  channel: 'default',
  user_agent:
    'com.dragon.read/74132 (Linux; U; Android 13; zh_CN; google; Pixel 7; Build/TQ3A.230805.001)',
} as const;

let isolateDeviceId = '';

function deviceId(): string {
  if (!isolateDeviceId) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let out = String(1 + (bytes[0] % 9));
    for (let i = 1; i < 16; i++) out += String(bytes[i] % 10);
    isolateDeviceId = out;
  }
  return isolateDeviceId;
}

export interface PublicRequestOptions {
  method?: 'GET' | 'POST';
  params?: Record<string, QueryValue>;
  body?: JsonObject;
  allowCodes?: number[];
  signal?: AbortSignal;
}

export function buildPublicUrl(path: string, params?: Record<string, QueryValue>): string {
  const did = deviceId();
  const qs = new URLSearchParams();
  qs.set('aid', PROFILE.aid);
  qs.set('app_name', PROFILE.app_name);
  qs.set('version_code', PROFILE.version_code);
  qs.set('version_name', PROFILE.version_name);
  qs.set('os', PROFILE.os);
  qs.set('os_api', PROFILE.os_api);
  qs.set('os_version', PROFILE.os_version);
  qs.set('device_platform', PROFILE.device_platform);
  qs.set('model', PROFILE.model);
  qs.set('brand', PROFILE.brand);
  qs.set('channel', PROFILE.channel);
  qs.set('device_id', did);
  qs.set('install_id', did);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
  }
  return `${BASE_URL}${path}?${qs.toString()}`;
}

export async function withPublicBudget<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  const budget = AbortSignal.timeout(TOTAL_TOOL_MS);
  const signal = parent ? AbortSignal.any([parent, budget]) : budget;
  try {
    return await fn(signal);
  } catch (err) {
    if (budget.aborted) {
      throw new ToolError('timeout', '工具调用超过 10 秒', '缩小查询范围或稍后重试', true);
    }
    throw err;
  }
}

export async function publicRequest(
  path: string,
  options: PublicRequestOptions = {},
): Promise<JsonObject> {
  const method = options.method ?? 'GET';
  const url = buildPublicUrl(path, options.params);
  const reqTimeout = AbortSignal.timeout(PER_REQUEST_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, reqTimeout]) : reqTimeout;

  const headers: Record<string, string> = {
    'User-Agent': PROFILE.user_agent,
    Accept: 'application/json',
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body,
      signal,
    });
  } catch (err) {
    if (reqTimeout.aborted) {
      throw new ToolError('timeout', '上游公开接口请求超时（6 秒）', '稍后重试或缩小分页', true);
    }
    if (options.signal?.aborted) {
      throw new ToolError('timeout', '工具调用超过 10 秒', '稍后重试', true);
    }
    throw new UpstreamError('上游公开接口网络请求失败', { status: 502 });
  }

  if (res.status < 200 || res.status >= 300) {
    throw new UpstreamError(`上游返回 HTTP ${res.status}`, { status: res.status });
  }

  let bytes: Uint8Array;
  try {
    bytes = await boundedBody(res, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      throw new UpstreamError('上游响应超过 4 MiB', { status: 413 });
    }
    throw new UpstreamError('读取上游响应失败', { status: 502 });
  }

  if (!bytes.length) {
    throw new UpstreamError('上游返回空响应', { status: 502 });
  }

  const rawText = new TextDecoder().decode(bytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new UpstreamError('上游响应非有效 JSON', { status: 502 });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UpstreamError('上游响应结构异常', { status: 502 });
  }

  const obj = parsed as JsonObject;
  const rawCode = obj.code ?? obj.Code ?? (obj.BaseResp as JsonObject | undefined)?.StatusCode;
  if (rawCode !== undefined && rawCode !== null) {
    const code = typeof rawCode === 'number' ? rawCode : Number(rawCode);
    if (!Number.isSafeInteger(code)) {
      throw new UpstreamError('无效业务码', { status: 502 });
    }
    if (code !== 0 && code !== 200 && !options.allowCodes?.includes(code)) {
      throw new UpstreamError('上游业务失败', { upstreamCode: code });
    }
  }

  return obj;
}
