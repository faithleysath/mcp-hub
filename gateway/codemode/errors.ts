import type { FailureCode } from "../../shared/failure";
import type { OverflowInfo } from "./overflow";
// Only fixed diagnostics may reach MCP clients. Never wrap a guest or upstream message.
export type Call = {
  seq: number;
  call_id: string;
  duration_ms: number;
  created_file_id?: string;
  created_link_id?: string;
  overflow_file_id?: string;
  tool: string;
  status: "succeeded" | "failed" | "unconfirmed";
  code?: FailureCode;
};
export class MetaError extends Error {
  call_id?: string;
  constructor(
    message: string,
    readonly receipt?: {
      started: number;
      succeeded: number;
      failed: number;
      unconfirmed: number;
      calls: Call[];
    },
    readonly code: FailureCode = "TOOL_UNAVAILABLE",
    readonly retry_after_seconds?: number,
    readonly replaySafe = true,
    readonly overflow?: OverflowInfo,
  ) {
    super(message);
  }
}
export class ToolError extends Error {
  call_id?: string;
  constructor(
    message: string,
    readonly code: FailureCode = "REQUEST_FAILED",
    readonly retry_after_seconds?: number,
    readonly overflow?: OverflowInfo,
  ) {
    super(message);
  }
}
