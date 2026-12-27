import { z } from "zod";

export const appLoginMethodSchema = z.enum(["qr", "password", "sms", "cookie"]);
export type AppLoginMethod = z.infer<typeof appLoginMethodSchema>;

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

export const appStartBodySchema = z.strictObject({
  method: appLoginMethodSchema,
  phone: z
    .string()
    .regex(/^[0-9+\- ]{5,24}$/)
    .optional(),
  area_code: z
    .string()
    .regex(/^\+\d{1,4}$/)
    .default("+86"),
});

export const appSubmitBodySchema = z.strictObject({
  method: appLoginMethodSchema,
  cookie: z.string().min(20).max(16384).optional(),
  username: z.string().max(128).optional(),
  password: z.string().max(512).optional(),
  challenge_id: z.string().max(128).optional(),
  captcha_text: z.string().max(64).optional(),
  phone: z.string().max(24).optional(),
  code: z.string().max(16).optional(),
});

export const appAccounts = {
  "tomato-novel": { appName: "番茄小说" },
} as const;

export const appPollBodySchema = z.strictObject({
  attempt_id: z.string().min(1).max(64),
});
