import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { sha256Hex } from "../../shared/crypto";
import { randomId } from "../account/keys";
import { deny } from "../account/identity";

const local = /^http:\/\/(127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?]|$)/;
export function validRedirect(s: string) {
  if (!/^[!-~]+$/.test(s) || /[#\\]/.test(s) || !URL.canParse(s)) return false;
  const u = new URL(s);
  if (
    u.username ||
    u.password ||
    !u.hostname ||
    s.split(/[/?]/)[2]?.includes("@")
  )
    return false;
  if (["code", "iss", "error", "state"].some((k) => u.searchParams.has(k)))
    return false;
  return /^https:\/\/[^/?]/.test(s) || local.test(s);
}
export function matches(uri: string, registered: string[]) {
  if (!validRedirect(uri)) return false;
  const strip = (s: string) => s.replace(local, "http://$1");
  return registered.some(
    (x) =>
      x === uri ||
      (local.test(uri) && local.test(x) && strip(x) === strip(uri)),
  );
}
export const methods = [
  "none",
  "client_secret_basic",
  "client_secret_post",
] as const;
const schema = z.object({
  client_name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u)
    .default("未命名应用"),
  redirect_uris: z
    .array(z.string().max(2048).refine(validRedirect))
    .min(1)
    .max(24),
  token_endpoint_auth_method: z.enum(methods).default("client_secret_basic"),
  grant_types: z
    .array(z.enum(["authorization_code", "refresh_token"]))
    .optional(),
  response_types: z.array(z.literal("code")).optional(),
});
export const failure = (error: string, status = 400) =>
  Response.json({ error }, { status });
export async function register(
  db: D1Database,
  input: unknown,
  windowUntil?: number,
) {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return failure(
      parsed.error.issues.some((i) => i.path[0] === "redirect_uris")
        ? "invalid_redirect_uri"
        : "invalid_client_metadata",
    );
  const {
    client_name,
    redirect_uris,
    token_endpoint_auth_method: method,
  } = parsed.data;
  const id = randomId(32),
    secret = method === "none" ? undefined : randomId(48),
    now = Date.now();
  const insert = db
    .prepare(
      `INSERT INTO oauth_clients(id,dynamic,name,redirects,method,secret_hash,created_at)
SELECT ?,?,?,?,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM runtime_config WHERE key='pairing' AND value_json=? AND CAST(value_json AS INTEGER)>?)`,
    )
    .bind(
      id,
      Number(windowUntil !== undefined),
      client_name,
      JSON.stringify(redirect_uris),
      method,
      secret ? await sha256Hex(secret) : null,
      now,
      windowUntil ?? null,
      String(windowUntil),
      Date.now(),
    );
  if (windowUntil === undefined) await insert.run();
  else {
    const [result] = await db.batch([
      insert,
      db
        .prepare(
          "DELETE FROM runtime_config WHERE key='pairing' AND EXISTS(SELECT 1 FROM oauth_clients WHERE id=?)",
        )
        .bind(id),
    ]);
    if (!result.meta.changes) return deny();
  }
  return Response.json(
    {
      client_id: id,
      client_name,
      redirect_uris,
      token_endpoint_auth_method: method,
      client_id_issued_at: Math.floor(now / 1000),
      client_secret: secret,
      client_secret_expires_at: secret ? 0 : undefined,
    },
    { status: 201 },
  );
}
export function client(db: D1Database, id: string) {
  return db.prepare("SELECT * FROM oauth_clients WHERE id=?").bind(id).first<{
    id: string;
    name: string;
    redirects: string;
    method: string;
    secret_hash: string | null;
  }>();
}
export async function identify(
  db: D1Database,
  p: URLSearchParams,
  auth: string | null,
) {
  let id = p.get("client_id"),
    secret = p.get("client_secret");
  if (auth !== null) {
    if (secret !== null || !/^Basic [A-Za-z0-9+/]+=*$/i.test(auth)) return null;
    try {
      const pair = atob(auth.slice(6)).split(":");
      if (pair.length !== 2 || (id !== null && id !== pair[0])) return null;
      [id, secret] = pair;
    } catch {
      return null;
    }
  }
  if (!id) return null;
  const c = await client(db, id);
  if (!c) return null;
  if (c.method === "none") return secret === null ? c : null;
  if (
    (c.method === "client_secret_basic") !== (auth !== null) ||
    !secret ||
    !c.secret_hash
  )
    return null;
  return timingSafeEqual(
    Buffer.from(await sha256Hex(secret)),
    Buffer.from(c.secret_hash),
  )
    ? c
    : null;
}
export async function manage(
  db: D1Database,
  kind: string,
  id: string | undefined,
  method: string,
  body: () => Promise<unknown>,
) {
  const clients = kind === "clients";
  if (!id && method === "POST" && clients) return register(db, await body());
  if (!id && method === "GET") {
    const stmt = clients
      ? db.prepare(
          "SELECT id,name,redirects,method FROM oauth_clients ORDER BY created_at DESC",
        )
      : db
          .prepare(
            `SELECT g.id,c.name,g.resource,g.redirect_uri,g.scope,g.created_at FROM oauth_grants g JOIN oauth_clients c ON c.id=g.client_id WHERE g.expires_at>? ORDER BY g.created_at DESC`,
          )
          .bind(Date.now());
    return Response.json((await stmt.all()).results);
  }
  if (id && method === "DELETE") {
    const stmt = db.prepare(
      clients
        ? "DELETE FROM oauth_clients WHERE id=? RETURNING id"
        : "DELETE FROM oauth_grants WHERE id=? RETURNING id",
    );
    return deny((await stmt.bind(id).first()) ? 204 : 404);
  }
  return deny(405);
}

export async function pairing(db: D1Database) {
  const until = Number(
    await db
      .prepare("SELECT value_json FROM runtime_config WHERE key='pairing'")
      .first("value_json"),
  );
  return until > Date.now() ? until : 0;
}
