export type AppLoginMethod = "qr" | "cookie";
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
  limits: { cookie_max_chars: number };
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

export type ProviderStatus = Omit<
  AppStatusDto,
  "slug" | "app_name" | "methods" | "upstream_logout"
>;
export type DisconnectDto = {
  disconnected: true;
  upstream_logout: "confirmed" | "not_requested" | "unconfirmed";
};
