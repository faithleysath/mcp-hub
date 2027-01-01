import { reservedPlatformName } from "../../shared/platform-tools";
import { z } from "zod";
import { services } from "../../shared/services";
import { sql } from "../../shared/d1";
import type { Env } from "../env";
import { upstreamVault } from "../policy/app-accounts";
const reserved = new Set<string>([
  ...services.map((s) => s.slug),
  "oauth",
  "hub",
  "calls",
  "trace-id",
  "new",
  "probe",
  "call",
  "raw",
  "api",
  "constructor",
  "prototype",
  "then",
  "index",
  "auth",
  "register",
  "token",
  "authorize",
  "revoke",
]);
export const slugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
  .refine((s) => !reserved.has(s) && !reservedPlatformName(s));
export const headers = z.record(z.string(), z.string());
export const secrets = z.strictObject({
  bearer: z.string().optional(),
  headers: headers.optional(),
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  scope: z.string().optional(),
  refresh_token: z.string().optional(),
  token_endpoint: z.string().optional(),
  method: z.string().optional(),
});
export type Secrets = z.infer<typeof secrets>;
export type Row = {
  id: string;
  slug: string;
  name: string;
  summary: string;
  endpoint_url: string;
  enabled: number;
  protocol_version: string | null;
  session_id: string | null;
  auth_kind: "none" | "bearer" | "headers" | "oauth2";
  auth_status: string;
  credential_epoch: number;
  row_version: number;
  public_headers_json: string;
  credentials_enc: string | null;
  token_expires_at: number | null;
  approved_hash: string | null;
  approved_snapshot_json: string | null;
  latest_hash: string | null;
  latest_snapshot_json: string | null;
  review_status: string;
  review_id: string | null;
  review_report_json: string | null;
  review_trigger: string | null;
  review_started_at: number | null;
  reviewed_at: number | null;
  auto_review_day: string;
  auto_review_count: number;
  last_synced_at: number | null;
  last_sync_error: string | null;
};
export function credentials(env: Env, row: Row): Secrets {
  return row.credentials_enc
    ? upstreamVault(env, row.id, secrets).open(
        row.credentials_enc,
        row.credential_epoch,
      )
    : {};
}
export function lookup(db: D1Database, slug: string) {
  return sql`SELECT * FROM upstreams WHERE slug=${slug}`
    .prepare(db)
    .first<Row>();
}
export function blocked(r: Row) {
  if (r.enabled !== 1) return "DISABLED";
  if (r.auth_status !== "ready") return "AUTH_EXPIRED";
  if (
    r.review_status !== "approved" ||
    !r.approved_hash ||
    r.approved_hash !== r.latest_hash ||
    !r.approved_snapshot_json
  )
    return "REVIEW_REQUIRED";
  return null;
}
const hints = z
  .looseObject({
    readOnlyHint: z.boolean().default(false),
    destructiveHint: z.boolean().optional(),
    idempotentHint: z.boolean().default(false),
    openWorldHint: z.boolean().default(true),
  })
  .transform((h) => ({
    ...h,
    destructiveHint: h.destructiveHint ?? !h.readOnlyHint,
  }));
const schema = z.record(z.string(), z.unknown());
export const snapshot = z
  .object({
    serverInfo: z.looseObject({ name: z.string(), version: z.string() }),
    instructions: z.string().default(""),
    tools: z.array(
      z.looseObject({
        name: z
          .string()
          .regex(/^[A-Za-z0-9_.-]{1,128}$/)
          .refine(
            (s) =>
              !reservedPlatformName(s) &&
              !["__proto__", "constructor", "prototype", "then"].includes(s),
          ),
        title: z.string().optional(),
        description: z.string().optional(),
        inputSchema: schema,
        outputSchema: schema.optional(),
        annotations: hints.prefault({}),
      }),
    ),
  })
  .refine(
    (s) =>
      new Set(s.tools.map((t) => t.name.replaceAll("-", "_"))).size ===
      s.tools.length,
  );
export type Snapshot = z.infer<typeof snapshot>;
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
