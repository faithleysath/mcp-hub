import { sql } from "../../shared/d1";
import { sha256Hex, s256 } from "../../shared/crypto";
import { randomId } from "../../shared/crypto";
import { origin } from "../account/identity";
import { failure, identify } from "./clients";
const day = 86400000,
  lifetime = 900000;
export function normalizeScope(value: string) {
  const scopes = value.split(" ");
  if (
    !scopes.includes("mcp:use") ||
    scopes.some((x) => x !== "mcp:use" && x !== "offline_access")
  )
    return null;
  return scopes.includes("offline_access")
    ? "mcp:use offline_access"
    : "mcp:use";
}
export type Principal = {
  kind: "oauth";
  grantId: string;
  clientId: string;
  label: string;
};
export async function bearer(
  db: D1Database,
  headers: Headers,
  path: string,
  upstreamId: string | null = null,
): Promise<Principal | false> {
  const raw = /^Bearer (mcp_oat_[\w-]{43})$/i.exec(
    headers.get("Authorization") ?? "",
  )?.[1];
  if (!raw) return false;
  const now = Date.now();
  const row =
    await sql`SELECT g.id AS grantId,g.client_id AS clientId,g.scope,g.last_used_at,(SELECT name FROM oauth_clients WHERE id=g.client_id) AS label FROM oauth_tokens t JOIN oauth_grants g ON t.grant_id=g.id
 WHERE t.hash=${await sha256Hex(raw)} AND t.kind='access' AND t.expires_at>${now} AND g.expires_at>${now} AND g.resource=${origin + path} AND g.upstream_id IS ${upstreamId}`
      .prepare(db)
      .first<{
        last_used_at: number | null;
        scope: string;
        grantId: string;
        clientId: string;
        label: string;
      }>();
  if (!row || !normalizeScope(row.scope)) return false;
  if (!row.last_used_at || now - row.last_used_at >= 60000)
    await sql`UPDATE oauth_grants SET last_used_at=${now} WHERE id=${row.grantId} AND (last_used_at IS NULL OR last_used_at<${now})`
      .prepare(db)
      .run();
  return {
    kind: "oauth",
    grantId: row.grantId,
    clientId: row.clientId,
    label: row.label,
  };
}
export async function exchange(
  db: D1Database,
  p: URLSearchParams,
  auth: string | null,
  revoke: boolean,
) {
  const c = await identify(db, p, auth);
  if (!c)
    return Response.json(
      { error: "invalid_client" },
      { status: 401, headers: { "WWW-Authenticate": 'Basic realm="MCP"' } },
    );
  if (revoke) {
    const token = p.get("token");
    if (!token) return failure("invalid_request");
    await sql`DELETE FROM oauth_grants WHERE client_id=${c.id} AND id=(SELECT grant_id FROM oauth_tokens WHERE hash=${await sha256Hex(token)} AND kind IN ('access','refresh'))`
      .prepare(db)
      .run();
    return new Response(null);
  }
  const type = p.get("grant_type"),
    refresh = type === "refresh_token";
  if (!refresh && type !== "authorization_code")
    return failure("unsupported_grant_type");
  const raw = p.get(refresh ? "refresh_token" : "code"),
    resource = p.get("resource");
  if (!raw?.startsWith(refresh ? "mcp_ort_" : "mcp_oac_"))
    return failure("invalid_grant");
  const hash = await sha256Hex(raw),
    now = Date.now();
  const g =
    await sql`SELECT g.*,t.consumed_by FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
 WHERE t.hash=${hash} AND t.kind=${refresh ? "refresh" : "code"} AND g.client_id=${c.id}`
      .prepare(db)
      .first<{
        id: string;
        created_at: number;
        resource: string;
        scope: string;
        challenge: string;
        redirect_uri: string;
        consumed_by: string | null;
      }>();
  if (!g) return failure("invalid_grant");
  if (g.consumed_by) {
    if (refresh)
      await db.prepare("DELETE FROM oauth_grants WHERE id=?").bind(g.id).run();
    return failure("invalid_grant");
  }
  if (resource !== g.resource) return failure("invalid_target");
  if (p.has("scope") && normalizeScope(p.get("scope")!) !== g.scope)
    return failure("invalid_scope");
  if (!refresh) {
    const verifier = p.get("code_verifier") ?? "";
    if (
      p.get("redirect_uri") !== g.redirect_uri ||
      !/^[-.\w~]{43,128}$/.test(verifier) ||
      (await s256(verifier)) !== g.challenge
    )
      return failure("invalid_grant");
  }
  const offline = g.scope.includes("offline_access"),
    access = "mcp_oat_" + randomId(43),
    next = offline ? "mcp_ort_" + randomId(43) : undefined;
  const accessHash = await sha256Hex(access),
    until = Math.min(
      g.created_at + 90 * day,
      now + (offline ? 30 * day : lifetime),
    );
  // 每次尝试用新 access 哈希标记赢家；同一事务内只有赢家能延长授权、插入后继。
  const won = sql`EXISTS(SELECT 1 FROM oauth_tokens WHERE hash=${hash} AND consumed_by=${accessHash})`;
  const insert = (value: string, kind: string, end: number) =>
    sql`INSERT INTO oauth_tokens(hash,grant_id,kind,expires_at) SELECT ${value},${g.id},${kind},${end} WHERE ${won}`.prepare(
      db,
    );
  const batch = [
    sql`UPDATE oauth_tokens SET consumed_by=${accessHash} WHERE hash=${hash} AND consumed_by IS NULL AND expires_at>${now} AND grant_id IN
 (SELECT g.id FROM oauth_grants g WHERE g.id=${g.id} AND g.expires_at>${now})`.prepare(
      db,
    ),
    sql`UPDATE oauth_grants SET expires_at=${until} WHERE id=${g.id} AND ${won}`.prepare(
      db,
    ),
    insert(accessHash, "access", Math.min(until, now + lifetime)),
  ];
  if (next) batch.push(insert(await sha256Hex(next), "refresh", until));
  // 两次刷新都读到未消费时，输家也必须在轮换事务中撤销整条授权。
  if (refresh)
    batch.unshift(
      sql`DELETE FROM oauth_grants WHERE id=${g.id} AND EXISTS(SELECT 1 FROM oauth_tokens WHERE hash=${hash} AND consumed_by IS NOT NULL)`.prepare(
        db,
      ),
    );
  const result = await db.batch(batch);
  if (!result.slice(refresh ? 1 : 0).every((x) => x.meta.changes === 1))
    return failure("invalid_grant");
  return Response.json({
    access_token: access,
    token_type: "Bearer",
    expires_in: Math.min(900, Math.floor((until - now) / 1000)),
    refresh_token: next,
    scope: g.scope,
  });
}
