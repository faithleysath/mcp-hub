import { sql } from "../../shared/d1";
import { services } from "../../shared/services";
import { consent } from "#oauth-consent";
import { consentCsp, pageHeaders } from "../../shared/security";
import { sha256Hex } from "../../shared/crypto";
import { login, session, origin, redirect, deny } from "../account/identity";
import { randomId } from "../../shared/crypto";
import type { Env } from "../env";
import { client, matches } from "./clients";
import { normalizeScope } from "./tokens";
import { externalResource, resourcePath } from "./metadata";

function page(values?: Record<string, string>) {
  const html = consent.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    encodeURIComponent(values?.[key] ?? ""),
  );
  return new Response(html, {
    status: values ? 200 : 400,
    headers: {
      "Content-Type": "text/html;charset=utf-8",
      ...pageHeaders,
      "Content-Security-Policy": consentCsp,
    },
  });
}
type Pending = {
  upstreamId: string | null;
  id: string;
  uri: string;
  state: string | null;
  resource: string;
  challenge: string;
  scope: string;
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
  if (url.search.length > 8192) return deny(400);
  if (new Set(p.keys()).size !== [...p].length) return page();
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
  const target = resource.slice(origin.length),
    external = resource.startsWith(origin)
      ? await externalResource(db, target)
      : null;
  if (!resource.startsWith(origin) || (!resourcePath(target) && !external))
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
  const nonce = randomId(43),
    pending: Pending = {
      upstreamId: external?.id ?? null,
      id,
      uri,
      state,
      resource,
      challenge,
      scope,
    };
  await sql`INSERT INTO oauth_requests VALUES(${await sha256Hex(nonce)},${user.hash},${JSON.stringify(pending)},${Date.now() + 600000})`
    .prepare(db)
    .run();
  const service = services.find((s) => resource === origin + "/mcp/" + s.slug);
  return page({
    nonce,
    app: c.name,
    host: new URL(uri).host,
    resource: service?.name ?? external?.name ?? "全部工具",
    prefix: offline ? "最长 " : "",
    amount: offline ? "90" : "15",
    unit: offline ? "天 · 可离线续期" : "分钟 · 不可续期",
  });
}
export async function decide(r: Request, env: Env, p: URLSearchParams) {
  const db = env.DB,
    user = await session(r, env),
    decision = p.get("decision");
  if (
    !user ||
    r.headers.get("Origin") !== origin ||
    !["allow", "deny"].includes(decision ?? "")
  )
    return deny();
  const now = Date.now();
  const row =
    await sql`DELETE FROM oauth_requests WHERE hash=${await sha256Hex(p.get("nonce") ?? "")} AND session_hash=${user.hash} AND expires_at>${now} RETURNING payload`
      .prepare(db)
      .first<{ payload: string }>();
  if (!row) return deny();
  const { id, uri, state, resource, scope, challenge, upstreamId } = JSON.parse(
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
    sql`INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,upstream_id) SELECT ${grant},id,${resource},${scope},${uri},${challenge},${now},${expires},${upstreamId ?? null} FROM oauth_clients WHERE id=${id} AND (${upstreamId ?? null} IS NULL OR EXISTS(SELECT 1 FROM upstreams WHERE id=${upstreamId ?? null}))`.prepare(
      db,
    ),
    sql`INSERT INTO oauth_tokens(hash,grant_id,kind,expires_at) SELECT ${await sha256Hex(code)},id,'code',${expires} FROM oauth_grants WHERE id=${grant}`.prepare(
      db,
    ),
  ]);
  if (!issued.every((x) => x.meta.changes === 1)) return deny(409);
  return Response.json({ redirectUrl: callback(uri, state, { code }) });
}
