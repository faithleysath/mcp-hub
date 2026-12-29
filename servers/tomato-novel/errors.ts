import type { FailureCode } from "../../shared/failure";

export class TomatoError extends Error {
  constructor(
    readonly code: FailureCode,
    readonly safeMessage: string,
    readonly opts: {
      reason?: "connect" | "expired" | undefined;
      retryable?: boolean;
      retryAfterSec?: number | undefined;
      httpStatus?: number | undefined;
      upstreamCode?: number | string | undefined;
      topCode?: number;
      trace?: string[] | undefined;
    } = {},
  ) {
    super(safeMessage);
  }

  get retryable(): boolean {
    return this.opts.retryable ?? false;
  }
  get retryAfterSec(): number | undefined {
    return this.opts.retryAfterSec;
  }
}

export class TomatoInputError extends TomatoError {
  constructor(hint: string) {
    super("INVALID_ARGUMENTS", hint);
  }
}
export function toTomatoError(e: unknown): TomatoError {
  if (e instanceof TomatoError) return e;
  return new TomatoError("REQUEST_FAILED", "Upstream request failed", {
    retryable: true,
  });
}
