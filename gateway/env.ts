export const databases = {
  DB: ["mcp-hub-solo", "migrations"],
  TOMATO_DB: ["mcp-hub-tomato", "migrations-tomato"],
  NETEASE_DB: ["mcp-hub-netease", "migrations-netease"],
} as const;

export interface Env extends Record<keyof typeof databases, D1Database> {
  CF_VERSION?: WorkerVersionMetadata;
  trace?: {
    trace_id: string;
    call_id: string;
    telemetry?: import("./observability/telemetry").Telemetry;
  };
  AI?: Ai;
  ASSETS: Fetcher;
  FILES: R2Bucket;
  LIBRARY: R2Bucket;
  TOMATO_RUNTIME: DurableObjectNamespace;
  DOWNLOAD_ORIGIN?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  AUTH_PERIMETER: RateLimit;
  OWNER_GITHUB_ID: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  CREDENTIAL_ENC_KEY?: string;
}
