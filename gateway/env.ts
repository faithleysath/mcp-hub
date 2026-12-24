export interface Env {
  trace?: { trace_id: string; call_id: string; onUnknownSpeech?: () => void };
  DB: D1Database;
  AUTH_PERIMETER: RateLimit;
  OWNER_GITHUB_ID: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  AI: Ai;
  ELEVENLABS_API_KEY?: string;
  BILIBILI_ORIGIN_KEY: string;
  TOMATO_NOVEL: Fetcher;
}
