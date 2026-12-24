export interface AdminEnv {
  ACCESS_ISSUER: string;
  ACCESS_AUD: string;
  ACCESS_ALLOWED_EMAIL: string;
  SQL: AnalyticsSQLBinding;
}
export interface Env extends AdminEnv {
  DB: D1Database;
  LOGIN_MINUTE: RateLimit;
  DCR_MINUTE: RateLimit;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  LEDGER: DurableObjectNamespace;
  AI: Ai;
  ELEVENLABS_API_KEY?: string;
  FEEDBACK_MINUTE: RateLimit;
  FEEDBACK_GITHUB_TOKEN: string;
  TURNSTILE_SECRET: string;
  BILIBILI_ORIGIN_KEY: string;
  TOMATO_NOVEL: Fetcher;
  EDGE_IP_GUARD: RateLimit;
  EVENTS: AnalyticsEngineDataset;
  IP_SALT: string;
}
