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
export type Principal = { kind: "oauth"; grantId: string; label: string };
export async function bearer(
  db: D1Database,
  headers: Headers,
  path: string,
): Promise<Principal | false> {
  const raw = /^Bearer (mcp_oat_[\w-]{43})$/i.exec(
    headers.get("Authorization") ?? "",
  )?.[1];
  if (!raw) return false;
  const now = Date.now();
  const row = await db
    .prepare(
      `SELECT g.id AS grantId,g.scope,g.last_used_at,(SELECT name FROM oauth_clients WHERE id=g.client_id) AS label FROM oauth_tokens t JOIN oauth_grants g ON t.grant_id=g.id
 WHERE t.hash=? AND t.kind='access' AND t.expires_at>? AND g.expires_at>? AND g.resource=?`,
    )
    .bind(await sha256Hex(raw), now, now, origin + path)
    .first<{
      last_used_at: number | null;
      scope: string;
      grantId: string;
      label: string;
    }>();
  if (!row || !normalizeScope(row.scope)) return false;
  if (!row.last_used_at || now - row.last_used_at >= 60000)
    await db
      .prepare(
        "UPDATE oauth_grants SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at<?)",
      )
      .bind(now, row.grantId, now)
      .run();
  return { kind: "oauth", grantId: row.grantId, label: row.label };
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
    await db
      .prepare(
        "DELETE FROM oauth_grants WHERE client_id=? AND id=(SELECT grant_id FROM oauth_tokens WHERE hash=? AND kind IN ('access','refresh'))",
      )
      .bind(c.id, await sha256Hex(token))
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
  const g = await db
    .prepare(
      `SELECT g.*,t.consumed_by FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id
 WHERE t.hash=? AND t.kind=? AND g.client_id=?`,
    )
    .bind(hash, refresh ? "refresh" : "code", c.id)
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
  const won =
    "EXISTS(SELECT 1 FROM oauth_tokens WHERE hash=? AND consumed_by=?)";
  const insert = (value: string, kind: string, end: number) =>
    db
      .prepare(
        `INSERT INTO oauth_tokens(hash,grant_id,kind,expires_at) SELECT ?,?,?,? WHERE ${won}`,
      )
      .bind(value, g.id, kind, end, hash, accessHash);
  const batch = [
    db
      .prepare(
        `UPDATE oauth_tokens SET consumed_by=? WHERE hash=? AND consumed_by IS NULL AND expires_at>? AND grant_id IN
 (SELECT g.id FROM oauth_grants g WHERE g.id=? AND g.expires_at>?)`,
      )
      .bind(accessHash, hash, now, g.id, now),
    db
      .prepare(`UPDATE oauth_grants SET expires_at=? WHERE id=? AND ${won}`)
      .bind(until, g.id, hash, accessHash),
    insert(accessHash, "access", Math.min(until, now + lifetime)),
  ];
  if (next) batch.push(insert(await sha256Hex(next), "refresh", until));
  // 两次刷新都读到未消费时，输家也必须在轮换事务中撤销整条授权。
  if (refresh)
    batch.unshift(
      db
        .prepare(
          "DELETE FROM oauth_grants WHERE id=? AND EXISTS(SELECT 1 FROM oauth_tokens WHERE hash=? AND consumed_by IS NOT NULL)",
        )
        .bind(g.id, hash),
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
