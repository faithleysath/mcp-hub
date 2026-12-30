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
export const reasons: Record<FailureCode, string> = {
  BUSY: "服务繁忙",
  RATE_LIMITED: "请求已限流",
  MAINTENANCE: "服务维护中",
  TOOL_NOT_ALLOWED: "请核对入口授权或账号连接",
  TOOL_UNAVAILABLE: "工具暂不可用",
  INTERRUPTED: "执行已中断",
  TIMEOUT: "调用超时",
  INVALID_RESPONSE: "响应无效，请先核对目标状态",
  NOT_FOUND: "未找到资源，请核对资源类型和编号",
  LIMIT_EXCEEDED: "超过限制，请缩小 limit 或分页",
  INVALID_ARGUMENTS: "请核对字段类型和分支条件",
  REQUEST_FAILED: "响应无法确认，请先核对目标状态",
  RESULT_TOO_LARGE: "结果过大，请缩小 limit 或只返回所需字段",
};
export function rootMessage(
  message: string,
  retryable: boolean,
  retry?: number,
) {
  if (!retryable) return message;
  return (
    message +
    (retry !== undefined && Number.isSafeInteger(retry) && retry >= 0
      ? "，请等待 " + retry + " 秒后重试。"
      : "，请稍后重试。")
  );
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
