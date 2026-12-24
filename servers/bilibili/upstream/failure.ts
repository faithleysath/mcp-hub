import { ToolFault } from "../../../shared/mcp";
import { toolFailure, failureCode } from "../../../shared/failure";
export class Fault extends ToolFault {
  constructor(
    message: string,
    readonly code?: number | string,
    public retry?: number,
  ) {
    super(message);
  }
}
export function isRiskBlocked(e: unknown) {
  return (
    e instanceof Fault &&
    [412, 429, -352, -412, -509, -799, "RATE_LIMITED"].includes(e.code!)
  );
}
export function check(code: number, retry?: number) {
  if (!Number.isSafeInteger(code)) throw malformed();
  if (!code) return;
  const e = new Fault("Rate limited; retry later", code, retry ?? 1);
  if (isRiskBlocked(e)) throw e;
  if (code >= 500 || (code <= -500 && code >= -504) || code === -1200)
    throw new Fault("Upstream temporarily unavailable", "MAINTENANCE");
  throw new Fault("Upstream rejected the request (" + code + ")", code);
}
export const malformed = () =>
  new Fault("Invalid upstream response", "INVALID_RESPONSE");
export function fail(e: unknown) {
  const code = isRiskBlocked(e)
    ? "RATE_LIMITED"
    : e instanceof Error && e.name === "TimeoutError"
      ? "TIMEOUT"
      : e instanceof Fault && e.code !== undefined
        ? failureCode(e.code)
        : e instanceof ToolFault
          ? "INVALID_ARGUMENTS"
          : "REQUEST_FAILED";
  const retryable = [
    "RATE_LIMITED",
    "MAINTENANCE",
    "REQUEST_FAILED",
    "TIMEOUT",
    "BUSY",
    "INVALID_RESPONSE",
  ].includes(code);
  const error = toolFailure(
    code,
    e instanceof ToolFault
      ? e.message
      : code === "TIMEOUT"
        ? "Request timed out"
        : "Read failed; retry later",
    retryable,
    e instanceof Fault
      ? (e.retry ?? (code === "RATE_LIMITED" ? 1 : undefined))
      : undefined,
  );
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(error) }],
  };
}
