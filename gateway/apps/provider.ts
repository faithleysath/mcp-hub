import type { Env } from "../env";
import type {
  AppLoginMethod,
  ChallengeResult,
  SafeAccountDto,
  ProviderStatus,
  SmsStartDto,
  DisconnectDto,
  QrStartDto,
  QrPollDto,
} from "../../shared/app-account-types";
export type ProviderContext = {
  env: Env;
  ownerHash: string;
  signal: AbortSignal;
};

export interface AppAccountProvider {
  readonly slug: string;
  readonly appName: string;
  readonly upstreamLogout?: boolean;
  getStatus(ctx: ProviderContext): Promise<ProviderStatus>;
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
  ): Promise<SmsStartDto>;
  verifySms?(
    ctx: ProviderContext,
    input: { challenge_id: string; phone: string; code: string },
  ): Promise<ChallengeResult>;
  connectCookie?(
    ctx: ProviderContext,
    cookieHeader: string,
  ): Promise<SafeAccountDto>;
  verify(ctx: ProviderContext): Promise<SafeAccountDto>;
  disconnect(
    ctx: ProviderContext,
    upstreamLogout: boolean,
  ): Promise<DisconnectDto>;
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

export function loginMethods(p: AppAccountProvider) {
  const methods: AppLoginMethod[] = [];
  if (p.startQr && p.pollQr && p.cancelQr) methods.push("qr");
  if (p.passwordLogin) methods.push("password");
  if (p.sendSms && p.verifySms) methods.push("sms");
  if (p.connectCookie) methods.push("cookie");
  return methods;
}
