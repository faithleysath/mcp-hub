import { consent } from "#admin-html";
import { adminCsp } from "../../shared/security";
import { sha256Hex } from "../../shared/crypto";
import { login, session, origin, redirect, deny } from "../account/identity";
import { randomId } from "../account/keys";
import type { Env } from "../env";
import { client, matches } from "./clients";
import { normalizeScope } from "./tokens";
import { resourcePath } from "./metadata";

function page(values?: Record<string, string>) {
  const html = consent.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    encodeURIComponent(values?.[key] ?? ""),
  );
  return new Response(html, {
    status: values ? 200 : 400,
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      "Content-Security-Policy": adminCsp,
    },
  });
}
type Pending = {
  id: string;
  uri: string;
  state: string | null;
  resource: string;
  challenge: string;
  scope: string;
  config: string | null;
};
function callback(
  uri: string,
  state: string | null,
  result: Record<string, string>,
) {
  const dest = new URL(uri);
  for (const [k, v] of Object.entries({ ...result, iss: origin }))
    dest.searchParams.set(k, v);
  if (state !== null) dest.searchParams.set("state", state);
  return dest.href;
}
export async function authorize(r: Request, env: Env, url: URL) {
  const p = url.searchParams,
    db = env.DB;
  if (url.search.length > 8192 || new Set(p.keys()).size !== [...p].length)
    return page();
  const id = p.get("client_id"),
    uri = p.get("redirect_uri"),
    state = p.get("state");
  if (!id || !uri) return page();
  const c = await client(db, id);
  if (!c || !matches(uri, JSON.parse(c.redirects))) return page();
  const fail = (error: string) => redirect(callback(uri, state, { error }));
  if (p.get("response_type") !== "code")
    return fail("unsupported_response_type");
  const challenge = p.get("code_challenge") ?? "",
    resource = p.get("resource") ?? "";
  if (
    !/^[\w-]{43}$/.test(challenge) ||
    p.get("code_challenge_method") !== "S256"
  )
    return fail("invalid_request");
  if (
    !resource.startsWith(origin) ||
    !resourcePath(resource.slice(origin.length))
  )
    return fail("invalid_target");
  const scope = normalizeScope(p.get("scope") ?? "mcp:use");
  if (!scope) return fail("invalid_scope");
  const offline = scope.includes("offline_access");
  const user = await session(r, env);
  if (!user) {
    const query = new URLSearchParams({
      client_id: id,
      redirect_uri: uri,
      resource,
      scope,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    if (state !== null) query.set("state", state);
    return login(env, query.toString());
  }
  if (user.status !== "active" || (c.owner && c.owner !== user.id))
    return page();
  const custom = resource.startsWith(origin + "/mcp/c/");
  const endpoint = custom
    ? await db
        .prepare(
          "SELECT name,config_json FROM code_endpoints WHERE user_id=? AND id=?",
        )
        .bind(user.id, resource.slice((origin + "/mcp/c/").length))
        .first<{ name: string; config_json: string }>()
    : null;
  if (custom && !endpoint) return page();
  const nonce = randomId(43),
    pending: Pending = {
      id,
      uri,
      state,
      resource,
      challenge,
      scope,
      config: endpoint?.config_json ?? null,
    };
  await db
    .prepare("INSERT INTO oauth_requests VALUES(?,?,?,?)")
    .bind(
      await sha256Hex(nonce),
      user.hash,
      JSON.stringify(pending),
      Date.now() + 600000,
    )
    .run();
  return page({
    nonce,
    account: user.login,
    app: c.name,
    host: new URL(uri).host,
    resource,
    label: endpoint?.name ?? "",
    duration: offline
      ? "允许应用在你离开后继续使用，最长 90 天。"
      : "本次连接有效期为 15 分钟。",
  });
}
export async function decide(r: Request, env: Env, p: URLSearchParams) {
  const db = env.DB,
    user = await session(r, env),
    decision = p.get("decision");
  if (
    !user ||
    user.status !== "active" ||
    r.headers.get("Origin") !== origin ||
    !["allow", "deny"].includes(decision ?? "")
  )
    return deny();
  const now = Date.now();
  const row = await db
    .prepare(
      "DELETE FROM oauth_requests WHERE hash=? AND session_hash=? AND expires_at>? RETURNING payload",
    )
    .bind(await sha256Hex(p.get("nonce") ?? ""), user.hash, now)
    .first<{ payload: string }>();
  if (!row) return deny();
  const { id, uri, state, resource, scope, challenge, config } = JSON.parse(
    row.payload,
  ) as Pending;
  if (decision === "deny")
    return Response.json({
      redirectUrl: callback(uri, state, { error: "access_denied" }),
    });
  const grant = crypto.randomUUID(),
    code = "mcp_oac_" + randomId(43),
    expires = now + 90000;
  const issued = await db.batch([
    db
      .prepare(
        `INSERT INTO oauth_grants SELECT ?,id,?,?,?,?,?,?,? FROM oauth_clients WHERE id=? AND (owner IS NULL OR owner=?)
 AND (? IS NULL OR EXISTS(SELECT 1 FROM code_endpoints WHERE user_id=? AND id=? AND config_json=?))`,
      )
      .bind(
        grant,
        user.id,
        resource,
        scope,
        uri,
        challenge,
        now,
        expires,
        id,
        user.id,
        config,
        user.id,
        resource.slice((origin + "/mcp/c/").length),
        config,
      ),
    db
      .prepare(
        "INSERT INTO oauth_tokens(hash,grant_id,kind,expires_at) SELECT ?,id,'code',? FROM oauth_grants WHERE id=?",
      )
      .bind(await sha256Hex(code), expires, grant),
  ]);
  if (!issued.every((x) => x.meta.changes === 1)) return deny(409);
  return Response.json({ redirectUrl: callback(uri, state, { code }) });
}
