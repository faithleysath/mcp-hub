export const failureCodes = [
  "BUSY",
  "RATE_LIMITED",
  "MAINTENANCE",
  "TOOL_NOT_ALLOWED",
  "TOOL_UNAVAILABLE",
  "NOT_FOUND",
  "LIMIT_EXCEEDED",
  "INVALID_ARGUMENTS",
  "TIMEOUT",
  "INVALID_RESPONSE",
  "REQUEST_FAILED",
  "RESULT_TOO_LARGE",
  "INTERRUPTED",
] as const;
export type FailureCode = (typeof failureCodes)[number];
export class Fault extends Error {
  constructor(readonly code: FailureCode = "INVALID_ARGUMENTS") {
    super(code);
  }
}
export class LocalRejection extends Fault {}
export function rootMessage(message: string, retryable: boolean) {
  return retryable ? message + " Retry later." : message;
}
export type ToolFailure = {
  trace_id?: string;
  code: FailureCode;
  message: string;
  retryable: boolean;
  retry_after_seconds?: number;
};
const aliases: Record<string, FailureCode> = {
  "400": "INVALID_ARGUMENTS",
  "422": "INVALID_ARGUMENTS",
  "-32602": "INVALID_ARGUMENTS",
  "404": "NOT_FOUND",
  "413": "LIMIT_EXCEEDED",
  "429": "RATE_LIMITED",
  "412": "RATE_LIMITED",
  "503": "MAINTENANCE",
  "504": "TIMEOUT",
  "401": "TOOL_NOT_ALLOWED",
  "403": "TOOL_NOT_ALLOWED",
};
export function failureCode(raw: unknown): FailureCode {
  if (typeof raw !== "string" && typeof raw !== "number")
    return "REQUEST_FAILED";
  const key = String(raw).toUpperCase();
  return (
    failureCodes.find((c) => c === key) ??
    (Object.hasOwn(aliases, key)
      ? (aliases[key] ?? "REQUEST_FAILED")
      : "REQUEST_FAILED")
  );
}
export function toolFailure(
  raw: unknown,
  message: string,
  retryable: boolean,
  retry?: number,
): ToolFailure {
  return {
    code: failureCode(raw),
    message,
    retryable,
    ...(retry !== undefined && Number.isSafeInteger(retry) && retry >= 0
      ? { retry_after_seconds: retry }
      : {}),
  };
}
