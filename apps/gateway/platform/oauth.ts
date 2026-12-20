import { OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../index";
import { digest } from "../feedback";
import { deny, login, origin, redirect, session } from "./identity";
import { balance, ledger } from "./quota";
import { boundedBody } from "../../../shared/body";

import { mounts, type Mount } from "./registry";

const metadata = "/.well-known/oauth-protected-resource";
const resources = mounts.map((m) => origin + m.path);
const target = (resource: string | null) =>
  mounts.find((m) => origin + m.path === resource);
const server = new OAuthAuthorizationServer<Env>({
  issuer: origin,
  resources,
  authorizeEndpoint: "/oauth/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: mounts.map((m) => m.scope),
  accessTokenTTL: 900,
  refreshTokenTTL: 2592000,
  clientRegistrationTTL: 2592000,
  onError: () => {},
  clientRegistrationCallback({ clientMetadata: m }) {
    if (
      !Array.isArray(m.redirect_uris) ||
      !m.redirect_uris.length ||
      m.redirect_uris.length > 5 ||
      !m.redirect_uris.every(validCallback) ||
      m.token_endpoint_auth_method !== "none" ||
      typeof m.client_name !== "string" ||
      !m.client_name.trim() ||
      m.client_name.length > 100
    )
      return {
        code: "invalid_client_metadata",
        description: "Public PKCE client and safe redirects required",
      };
  },
});
function validCallback(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 1024 ||
    /[\\#\s]/.test(value) ||
    !URL.canParse(value)
  )
    return false;
  const u = new URL(value);
  return (
    !u.username &&
    !u.password &&
    !u.searchParams.has("code") &&
    !u.searchParams.has("state") &&
    (u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
  );
}
function escape(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
const failure = (error = "invalid_request") =>
  Response.json({ error }, { status: 400 });
const unique = (params: URLSearchParams) =>
  new Set(params.keys()).size === Array.from(params.keys()).length;
async function authorize(r: Request, env: Env, url: URL) {
  const q = url.searchParams;
  const resource = q.get("resource"),
    mount = target(resource);
  if (
    !unique(q) ||
    q.get("response_type") !== "code" ||
    !resource ||
    !mount ||
    q.has("audience") ||
    q.has("aud") ||
    q.get("code_challenge_method") !== "S256" ||
    !/^[a-zA-Z0-9_-]{43}$/.test(q.get("code_challenge") ?? "") ||
    !validCallback(q.get("redirect_uri"))
  )
    return failure();
  const { scope } = mount;
  if (q.has("scope") && q.get("scope") !== scope)
    return failure("invalid_scope");
  const user = await session(r, env);
  if (!user) return r.method === "GET" ? login(env, url.search) : deny();
  const proof = await digest(user.csrf + url.search);
  if (r.method === "POST") {
    const form = new URLSearchParams(
      new TextDecoder().decode(await boundedBody(r, 1024)),
    );
    if (r.headers.get("Origin") !== origin || form.get("consent") !== proof)
      return deny();
  } else if (r.method !== "GET") return deny(405);
  const api = server.getOAuthApi(env);
  let request;
  try {
    request = await api.parseAuthRequest(r);
  } catch {
    return failure();
  }
  if (r.method === "GET") {
    return new Response(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>应用授权 · MCP Hub</title><link rel="stylesheet" href="/style.css"><main class="paper account"><h1>允许访问？</h1><p>@${escape(user.login)}，应用 <b>${escape(request.clientId)}</b> 想使用你的账户额度访问 <b>${escape(mount.name)}</b>。${escape(mount.description)}</p><p>${escape(resource)} · ${escape(scope)}</p><p>授权后返回：${escape(request.redirectUri)}</p><p>仅在你信任该应用和回调地址时允许。可随时在首页撤销。</p><form method="post"><button name="consent" value="${proof}">${mount.key === "private" ? "允许调用" : "允许只读访问"}</button>　<a href="/">取消</a></form></main></html>`,
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        },
      },
    );
  }
  const { redirectTo } = await api.completeAuthorization({
    request,
    userId: user.id,
    scope: [scope],
    metadata: { resource },
    props: { resource },
    revokeExistingGrants: false,
  });
  const code = new URL(redirectTo).searchParams.get("code")!;
  const [uid, id] = code.split(":");
  if (
    uid !== user.id ||
    !id ||
    !(await ledger<boolean>(env, uid, { id, next: await digest(code) }))
  )
    return deny(503);
  await env.DB.prepare(
    "INSERT INTO app_grants(id,user_id,client_id,resource,scope,created_at) VALUES(?,?,?,?,?,?)",
  )
    .bind(id, uid, request.clientId, resource, scope, Date.now())
    .run();
  return redirect(redirectTo);
}
function active(
  env: Env,
  user: string,
  id: string,
  client: string,
  resource: string,
) {
  return env.DB.prepare(
    "SELECT g.scope FROM app_grants g JOIN users u ON u.id=g.user_id WHERE g.user_id=? AND g.id=? AND g.client_id=? AND g.resource=? AND g.revoked_at IS NULL AND u.status='active'",
  )
    .bind(user, id, client, resource)
    .first<{ scope: string }>();
}
export async function revoke(env: Env, user: string, id: string) {
  const row = await env.DB.prepare(
    "UPDATE app_grants SET revoked_at=COALESCE(revoked_at,?) WHERE user_id=? AND id=? RETURNING id",
  )
    .bind(Date.now(), user, id)
    .first();
  if (!row) return deny(404);
  await server.getOAuthApi(env).revokeGrant(id, user);
  return new Response(null, { status: 204 });
}
async function exchange(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  revoking: boolean,
) {
  if (
    !r.headers
      .get("Content-Type")
      ?.startsWith("application/x-www-form-urlencoded")
  )
    return failure();
  const params = new URLSearchParams(
    new TextDecoder().decode(await boundedBody(r, 16384)),
  );
  const client = params.get("client_id"),
    kind = params.get("grant_type");
  if (!client || !unique(params) || params.has("audience") || params.has("aud"))
    return failure();
  const requested = target(params.get("resource"));
  if (revoking) {
    if (params.has("grant_type") || !params.get("token")) return failure();
  } else {
    if (!requested) return failure("invalid_target");
    if (params.has("scope") && params.get("scope") !== requested.scope)
      return failure("invalid_scope");
    if (kind === "authorization_code") {
      if (
        !validCallback(params.get("redirect_uri")) ||
        !/^[-a-zA-Z0-9._~]{43,128}$/.test(params.get("code_verifier") ?? "")
      )
        return failure();
    } else if (kind !== "refresh_token") return failure();
  }
  const value =
    params.get(
      revoking
        ? "token"
        : kind === "authorization_code"
          ? "code"
          : "refresh_token",
    ) ?? "";
  const [user, id, secret] = value.split(":");
  const invalid = () =>
    revoking ? new Response(null) : failure("invalid_grant");
  if (!user || !id || !secret) return invalid();
  const mount = revoking
    ? target(
        (
          await env.DB.prepare(
            "SELECT resource FROM app_grants WHERE user_id=? AND id=? AND client_id=?",
          )
            .bind(user, id, client)
            .first<{ resource: string }>()
        )?.resource ?? null,
      )
    : requested;
  if (!mount) return invalid();
  const resource = origin + mount.path;
  if ((await active(env, user, id, client, resource))?.scope !== mount.scope)
    return invalid();
  const previous = await digest(value);
  const current = await ledger<boolean>(env, user, { id, previous });
  if (
    current !== true &&
    (!revoking || !(await server.validateToken(resource, value, env)))
  )
    return invalid();
  const response = await server.fetch(
    new Request(origin + "/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    }),
    env,
    ctx,
  );
  if (!response.ok) return response;
  if (revoking) {
    await revoke(env, user, id);
    return response;
  }
  const pair = await response.clone().json<{ refresh_token: string }>();
  if (
    !pair.refresh_token ||
    !(await ledger<boolean>(env, user, {
      id,
      previous,
      next: await digest(pair.refresh_token),
    })) ||
    (await active(env, user, id, client, resource))?.scope !== mount.scope
  )
    return invalid();
  return response;
}
export async function protectedRequest(
  r: Request,
  env: Env,
  mount: Mount,
  run: (user: string) => Promise<Response>,
) {
  const resource = origin + mount.path,
    scope = mount.scope;
  const challenge = (status: number) =>
    new Response(null, {
      status,
      headers: {
        "WWW-Authenticate":
          `Bearer resource_metadata="${origin + metadata + mount.path}", scope="${scope}"` +
          (status === 403 ? ', error="insufficient_scope"' : ""),
      },
    });
  const token = /^Bearer ([^\s]+)$/i.exec(
    r.headers.get("Authorization") ?? "",
  )?.[1];
  if (!token || !/^[-\w]+:[-\w]+:[-\w]+$/.test(token)) return challenge(401);
  const auth = await server.getOAuthApi(env).unwrapToken(token);
  if (!auth || auth.audience !== resource) return challenge(401);
  const grant = await active(
    env,
    auth.userId,
    auth.grantId,
    auth.grant.clientId,
    resource,
  );
  if (!grant) return challenge(401);
  if (grant.scope !== scope || !auth.scope?.includes(scope))
    return challenge(403);
  const quota = await balance(env, auth.userId, true);
  if (quota.allowed !== true) return deny(quota.allowed === false ? 429 : 503);
  return run(auth.userId);
}
export async function oauth(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
) {
  const path = url.pathname;
  const mount = mounts.find((m) => path === metadata + m.path);
  if (mount && r.method === "GET")
    return Response.json(
      {
        resource: origin + mount.path,
        authorization_servers: [origin],
        scopes_supported: [mount.scope],
        bearer_methods_supported: ["header"],
      },
      { headers: { "Access-Control-Allow-Origin": "*" } },
    );
  if (
    path === "/.well-known/oauth-authorization-server" &&
    r.method === "GET"
  ) {
    const res = await server.fetch(r, env, ctx);
    return Response.json(
      {
        ...(await res.json<object>()),
        protected_resources: resources,
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint: origin + "/oauth/revoke",
      },
      { headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
  if (path === "/oauth/authorize") return authorize(r, env, url);
  if (path === "/oauth/register" && r.method === "POST") {
    const body = await boundedBody(r, 8192);
    return server.fetch(
      new Request(r.url, { method: "POST", headers: r.headers, body }),
      env,
      ctx,
    );
  }
  if (
    (path === "/oauth/token" || path === "/oauth/revoke") &&
    r.method === "POST"
  )
    return exchange(r, env, ctx, path === "/oauth/revoke");
  return deny(404);
}
