export type QueryValue = string | number | boolean | null | undefined | Array<string | number>;

export class UpstreamError extends Error {
  readonly status?: number;
  readonly code?: "directory_too_large";
  readonly upstreamCode?: number;

  constructor(message: string, options: { status?: number; upstreamCode?: number; code?: "directory_too_large" } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = options.status;
    this.code = options.code;
    this.upstreamCode = options.upstreamCode;
  }
}

export interface RequestOptions {
  /** Accept these `code` values as successful instead of throwing. */
  allowCodes?: number[];
  timeoutMs?: number;
}

export interface NovelSoundReader {
  readonly signal?: AbortSignal;
  readonly cacheEnabled?: boolean;
  get(
    path: string,
    query?: Record<string, QueryValue>,
    options?: RequestOptions,
  ): Promise<unknown>;
  getObject(
    path: string,
    query?: Record<string, QueryValue>,
    options?: RequestOptions,
  ): Promise<Record<string, unknown>>;
}

