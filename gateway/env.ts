export interface Env {
  media?: import("./codemode/vault").Media;
  trace?: { trace_id: string; call_id: string; onUnknownSpeech?: () => void };
  DB: D1Database;
  TOMATO_DB: D1Database;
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
  AI: Ai;
  ELEVENLABS_API_KEY?: string;
  BILIBILI_ORIGIN_KEY: string;
  CREDENTIAL_ENC_KEY?: string;
}
