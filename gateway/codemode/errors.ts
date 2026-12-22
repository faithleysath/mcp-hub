// Only fixed diagnostics may reach MCP clients. Never wrap a guest or upstream message.
export type Call = {
  tool: string;
  status: "succeeded" | "failed" | "unconfirmed";
  code?: string;
  retryAfter?: number;
};
export class MetaError extends Error {
  constructor(
    message: string,
    readonly receipt?: {
      started: number;
      succeeded: number;
      failed: number;
      unconfirmed: number;
      calls: Call[];
    },
  ) {
    super(message);
  }
}
export class ToolError extends Error {}
