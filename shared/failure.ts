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
export function writeWarning(tool: string, confirmed = false) {
  const check = tool.endsWith(".post_community")
    ? "Check list_community first."
    : tool.startsWith("files.")
      ? "Check list_files or get_file first."
      : "Verify state with a read tool first.";
  return (
    (confirmed ? "Write succeeded. " : "Write outcome unconfirmed. ") +
    "Do not replay automatically. " +
    check
  );
}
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
  "-403": "INVALID_ARGUMENTS",
  "-32602": "INVALID_ARGUMENTS",
  INVALID_REQUEST: "INVALID_ARGUMENTS",
  INVALID_LINK: "INVALID_ARGUMENTS",
  INVALID_ARGUMENT: "INVALID_ARGUMENTS",
  TAB_UNAVAILABLE: "INVALID_ARGUMENTS",
  "404": "NOT_FOUND",
  "-404": "NOT_FOUND",
  BOOK_UNAVAILABLE: "NOT_FOUND",
  AUTHOR_UNAVAILABLE: "NOT_FOUND",
  RANK_UNAVAILABLE: "NOT_FOUND",
  ITEM_UNAVAILABLE: "NOT_FOUND",
  CHAPTER_UNAVAILABLE: "NOT_FOUND",
  "413": "LIMIT_EXCEEDED",
  TOO_LARGE: "LIMIT_EXCEEDED",
  TRUNCATED: "LIMIT_EXCEEDED",
  "429": "RATE_LIMITED",
  "412": "RATE_LIMITED",
  "-352": "RATE_LIMITED",
  COOLDOWN: "BUSY",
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
    (Object.hasOwn(aliases, key) ? aliases[key] : "REQUEST_FAILED")
  );
}
export function appAccountAuthMessage(
  toolId: string | undefined,
  message: unknown,
): string | null {
  if (!toolId || !toolId.startsWith("tomato-novel.")) return null;
  if (
    message ===
    "Connect tomato-novel account at https://mcp.isok.dev/servers/tomato-novel"
  )
    return message;
  if (message === "Tomato account session expired; reconnect the account")
    return message + " at https://mcp.isok.dev/servers/tomato-novel";
  return null;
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
