export type AppLoginMethod = "qr" | "password" | "sms" | "cookie";
export type SafeAccountDto = {
  connected: boolean;
  auth_method?: AppLoginMethod | null;
  session_status: "unbound" | "active" | "expired" | "unknown";
  display_name: string | null;
  account_id: string | null;
  connected_at: number | null;
  last_verified_at: number | null;
  last_error_code: string | null;
};

export type AppStatusDto = {
  slug: string;
  app_name: string;
  upstream_logout: boolean;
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

export type ChallengeResult =
  | { status: "connected"; account: SafeAccountDto }
  | {
      status: "challenge_required";
      challenge_id: string;
      challenge_kind: "captcha" | "sms" | "confirm";
      expires_at: number;
      message: string;
    };

export type ProviderStatus = Omit<
  AppStatusDto,
  "slug" | "app_name" | "methods" | "upstream_logout"
>;
export type SmsStartDto = {
  challenge_id: string;
  expires_at: number;
  resend_after_sec: number;
};
export type DisconnectDto = {
  disconnected: true;
  upstream_logout: "confirmed" | "not_requested" | "unconfirmed";
};
