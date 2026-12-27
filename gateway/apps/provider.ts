import type { Env } from "../env";
import type {
  AppLoginMethod,
  ChallengeResult,
  SafeAccountDto,
} from "../../shared/app-accounts";

export type { AppLoginMethod, ChallengeResult, SafeAccountDto };

export type AppStatusDto = {
  slug: string;
  app_name: string;
  methods: AppLoginMethod[];
  account: SafeAccountDto;
  qr_poll_interval_ms: number;
  qr_ttl_ms: number;
  limits: { cookie_max_chars: number; password_max_chars: number };
};

export type QrStartDto = {
  attempt_id: string;
  method: "qr";
  status: "new";
  size: number;
  matrix: boolean[][];
  expires_at: number;
};

export type QrPollDto = {
  attempt_id: string;
  status: "new" | "scanned" | "confirmed" | "expired" | "failed";
  expires_at: number;
  account: SafeAccountDto | null;
  error_code: string | null;
};

export type ProviderContext = {
  env: Env;
  ownerHash: string;
  signal: AbortSignal;
};

export interface AppAccountProvider {
  readonly slug: string;
  readonly appName: string;
  readonly methods: readonly AppLoginMethod[];
  getStatus(ctx: ProviderContext): Promise<AppStatusDto>;
  startQr?(ctx: ProviderContext): Promise<QrStartDto>;
  pollQr?(ctx: ProviderContext, attemptId: string): Promise<QrPollDto>;
  cancelQr?(ctx: ProviderContext, attemptId: string): Promise<void>;
  passwordLogin?(
    ctx: ProviderContext,
    input: {
      username: string;
      password: string;
      challenge_id?: string;
      captcha_text?: string;
    },
  ): Promise<ChallengeResult>;
  sendSms?(
    ctx: ProviderContext,
    input: { phone: string; area_code: string },
  ): Promise<{
    challenge_id: string;
    expires_at: number;
    resend_after_sec: number;
  }>;
  verifySms?(
    ctx: ProviderContext,
    input: { challenge_id: string; phone: string; code: string },
  ): Promise<ChallengeResult>;
  connectCookie(
    ctx: ProviderContext,
    cookieHeader: string,
  ): Promise<SafeAccountDto>;
  verify(ctx: ProviderContext): Promise<SafeAccountDto>;
  disconnect(
    ctx: ProviderContext,
    upstreamLogout: boolean,
  ): Promise<{
    disconnected: true;
    upstream_logout: "confirmed" | "not_requested" | "unconfirmed";
  }>;
}

export class AppHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}
