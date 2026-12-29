import { z } from "zod";

export const appLoginMethodSchema = z.enum(["qr", "password", "sms", "cookie"]);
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

export const appPollBodySchema = z.strictObject({
  attempt_id: z.string().min(1).max(64),
});

const nullableText = z.string().nullable();
export const accountSchema = z.strictObject({
  connected: z.boolean(),
  auth_method: appLoginMethodSchema.nullish(),
  session_status: z.enum(["unbound", "active", "expired", "unknown"]),
  display_name: nullableText,
  account_id: nullableText,
  connected_at: z.number().nullable(),
  last_verified_at: z.number().nullable(),
  last_error_code: nullableText,
});
export const statusSchema = z.strictObject({
  slug: z.string(),
  app_name: z.string(),
  methods: z.array(appLoginMethodSchema),
  upstream_logout: z.boolean(),
  account: accountSchema,
  qr_poll_interval_ms: z.number(),
  qr_ttl_ms: z.number(),
  limits: z.strictObject({
    cookie_max_chars: z.number(),
    password_max_chars: z.number(),
  }),
});
export const qrStartSchema = z.strictObject({
  attempt_id: z.string(),
  method: z.literal("qr"),
  status: z.literal("new"),
  size: z.int(),
  matrix: z.array(z.array(z.boolean())),
  expires_at: z.number(),
});
export const qrPollSchema = z.strictObject({
  attempt_id: z.string(),
  status: z.enum(["new", "scanned", "confirmed", "expired", "failed"]),
  expires_at: z.number(),
  account: accountSchema.nullable(),
  error_code: nullableText,
});
export const challengeSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("connected"), account: accountSchema }),
  z.strictObject({
    status: z.literal("challenge_required"),
    challenge_id: z.string(),
    challenge_kind: z.enum(["captcha", "sms", "confirm"]),
    expires_at: z.number(),
    message: z.string(),
  }),
]);
export const smsSchema = z.strictObject({
  challenge_id: z.string(),
  expires_at: z.number(),
  resend_after_sec: z.number(),
});
export const disconnectSchema = z.strictObject({
  disconnected: z.literal(true),
  upstream_logout: z.enum(["confirmed", "not_requested", "unconfirmed"]),
});
