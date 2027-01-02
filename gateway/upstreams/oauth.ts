import { z } from "zod";
import { origin, redirect } from "../account/identity";
import { randomId, s256, sha256Hex } from "../../shared/crypto";
import { sql } from "../../shared/d1";
import type { Env } from "../env";
import { upstreamVault } from "../policy/app-accounts";
import { createLeasePort, dbNow } from "../policy/leases";
import { credentials, lookup, secrets, type Row, type Secrets } from "./model";
import { endpoint, outbound, json, UpstreamFailure } from "./network";
const callback = origin + "/auth/upstreams/callback";
export const clientDocument = {
  client_id: origin + "/.well-known/mcp-client.json",
  client_name: "MCP Hub",
  redirect_uris: [callback],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};
const get = async (url: string) =>
  json(await outbound(url, new Headers({ Accept: "application/json" })));
const metadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  registration_endpoint: z.string().optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
});
export async function discover(raw: string, challenge?: string) {
  const url = endpoint(raw);
  const paths = challenge
    ? [challenge]
    : [
        url.origin + "/.well-known/oauth-protected-resource" + url.pathname,
        url.origin + "/.well-known/oauth-protected-resource",
      ];
  let issuer = "";
  let failure: unknown;
  for (const path of paths) {
    const data = await get(endpoint(path).href).catch((error) => {
      failure = error;
      return null;
    });
    if (!data) continue;
    const info = z
      .object({
        resource: z.string(),
        authorization_servers: z.array(z.string()).min(1),
      })
      .parse(data);
    if (endpoint(info.resource).href !== url.href)
      throw new UpstreamFailure("OAuth 资源地址不匹配");
    issuer = info.authorization_servers[0]!;
    break;
  }
  if (!issuer && failure instanceof UpstreamFailure) throw failure;
  const authority = endpoint(issuer);
  if (authority.search || issuer.includes("#"))
    throw new UpstreamFailure("OAuth 颁发者地址无效");
  const response = await outbound(
    authority.origin +
      "/.well-known/oauth-authorization-server" +
      authority.pathname.replace(/\/$/, ""),
    new Headers({ Accept: "application/json" }),
  );
  const oidc = response.status === 404;
  if (oidc) await response.body?.cancel();
  const info = metadata.parse(
    oidc
      ? await get(
          issuer.replace(/\/$/, "") + "/.well-known/openid-configuration",
        )
      : await json(response),
  );
  if (
    info.issuer !== issuer ||
    ((oidc || info.code_challenge_methods_supported) &&
      !info.code_challenge_methods_supported?.includes("S256"))
  )
    throw new UpstreamFailure("授权服务器元数据不符合 OAuth 要求");
  endpoint(info.authorization_endpoint);
  endpoint(info.token_endpoint);
  if (info.registration_endpoint) endpoint(info.registration_endpoint);
  return info;
}
const flow = z.strictObject({
  verifier: z.string(),
  requireIssuer: z.boolean(),
  config: secrets,
  resource: z.string(),
});
const bearer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
  token_type: z.string().regex(/^bearer$/i),
});
async function token(config: Secrets, values: Record<string, string>) {
  const h = new Headers({
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  });
  const body = new URLSearchParams(values);
  if (config.client_secret && config.method !== "client_secret_post") {
    h.set(
      "Authorization",
      "Basic " +
        btoa(
          encodeURIComponent(config.client_id!) +
            ":" +
            encodeURIComponent(config.client_secret),
        ),
    );
  } else {
    body.set("client_id", config.client_id!);
    if (config.client_secret) body.set("client_secret", config.client_secret);
  }
  const t = bearer.parse(
    await json(await outbound(config.token_endpoint!, h, body.toString())),
  );
  return {
    value: {
      ...config,
      bearer: t.access_token,
      refresh_token: t.refresh_token ?? config.refresh_token,
    },
    expires: t.expires_in ? Date.now() + Math.floor(t.expires_in * 1000) : null,
  };
}
export async function begin(
  env: Env,
  row: Row,
  owner: string,
  challenge?: string,
) {
  const info = await discover(row.endpoint_url, challenge);
  const stored = credentials(env, row);
  const config: Secrets = {
    scope: stored.scope,
    token_endpoint: info.token_endpoint,
  };
  if (info.client_id_metadata_document_supported)
    config.client_id = clientDocument.client_id;
  else if (info.registration_endpoint) {
    const { client_id: _, ...doc } = clientDocument;
    const reg = await outbound(
      info.registration_endpoint,
      new Headers({ "Content-Type": "application/json" }),
      JSON.stringify(doc),
    )
      .then((r) => json(r))
      .catch(() => null);
    const client = z
      .object({
        client_id: z.string().min(1),
        client_secret: z.string().optional(),
        token_endpoint_auth_method: z.string().optional(),
      })
      .safeParse(reg);
    if (client.success)
      Object.assign(config, {
        client_id: client.data.client_id,
        client_secret: client.data.client_secret,
        method: client.data.token_endpoint_auth_method,
      });
  }
  if (!config.client_id) {
    if (
      !stored.client_id ||
      (stored.token_endpoint && stored.token_endpoint !== info.token_endpoint)
    )
      return Response.json({ manual: true });
    Object.assign(config, {
      client_id: stored.client_id,
      client_secret: stored.client_secret,
      method: info.token_endpoint_auth_methods_supported?.includes(
        "client_secret_basic",
      )
        ? "client_secret_basic"
        : "client_secret_post",
    });
  }
  const state = randomId(43),
    hash = await sha256Hex(state),
    verifier = randomId(64);
  const secret = upstreamVault(env, row.id, flow, "flow").seal(
    {
      verifier,
      config,
      resource: row.endpoint_url,
      requireIssuer:
        info.authorization_response_iss_parameter_supported === true,
    },
    hash,
    owner,
    info.issuer,
  );
  await sql`INSERT INTO upstream_oauth_flows(state_hash,upstream_id,owner_hash,expected_issuer,secret_enc,credential_epoch,expires_at) VALUES(${hash},${row.id},${owner},${info.issuer},${secret},${row.credential_epoch},${Date.now() + 600000})`
    .prepare(env.DB)
    .run();
  const url = endpoint(info.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: config.client_id!,
    redirect_uri: callback,
    state,
    resource: row.endpoint_url,
    code_challenge_method: "S256",
    code_challenge: await s256(verifier),
    scope: config.scope ?? "",
  }))
    if (v) url.searchParams.set(k, v);
  return Response.json({ url: url.href });
}
export async function complete(
  env: Env,
  p: URLSearchParams,
  owner: string,
  sync: (row: Row) => Promise<void>,
) {
  if (
    !p.get("state") ||
    !p.get("code") ||
    p.has("error") ||
    new Set(p.keys()).size !== p.size
  )
    throw Error();
  const hash = await sha256Hex(p.get("state")!);
  const saved =
    await sql`DELETE FROM upstream_oauth_flows WHERE state_hash=${hash} AND owner_hash=${owner} AND expires_at>${Date.now()} RETURNING *`
      .prepare(env.DB)
      .first<{
        upstream_id: string;
        credential_epoch: number;
        expected_issuer: string;
        secret_enc: string;
      }>();
  if (!saved) throw Error();
  const id = saved.upstream_id;
  const { config, resource, verifier, requireIssuer } = upstreamVault(
    env,
    id,
    flow,
    "flow",
  ).open(saved.secret_enc, hash, owner, saved.expected_issuer);
  if ((requireIssuer || p.has("iss")) && p.get("iss") !== saved.expected_issuer)
    throw Error();
  const row =
    await sql`SELECT * FROM upstreams WHERE id=${id} AND credential_epoch=${saved.credential_epoch} AND auth_kind='oauth2'`
      .prepare(env.DB)
      .first<Row>();
  if (!row || row.endpoint_url !== resource) throw Error();
  const t = await token(config, {
    grant_type: "authorization_code",
    code: p.get("code")!,
    redirect_uri: callback,
    code_verifier: verifier,
    resource,
  });
  const enc = upstreamVault(env, id, secrets).seal(
    t.value,
    row.credential_epoch + 1,
  );
  const updated =
    await sql`UPDATE upstreams SET credentials_enc=${enc},token_expires_at=${t.expires},auth_status='ready',credential_epoch=credential_epoch+1,row_version=row_version+1,session_id=NULL,protocol_version=NULL,review_status='pending',review_id=NULL,latest_hash=NULL,latest_snapshot_json=NULL WHERE id=${id} AND row_version=${row.row_version} AND credential_epoch=${row.credential_epoch} RETURNING *`
      .prepare(env.DB)
      .first<Row>();
  if (!updated) throw Error();
  await sync(updated);
  return redirect("/servers/" + row.slug);
}
export async function current(env: Env, row: Row) {
  if (
    row.auth_kind !== "oauth2" ||
    !row.token_expires_at ||
    row.token_expires_at > Date.now() + 30000
  )
    return row;
  const acquire = createLeasePort(env.DB, `upstream:${row.id}`);
  const lease = await acquire("refresh", 20000);
  if (!lease) {
    const until = Date.now() + 1500;
    for (const ms of [50, 100, 200, 400, 700]) {
      if (Date.now() + ms > until) break;
      await new Promise((resolve) => setTimeout(resolve, ms));
      const next = await lookup(env.DB, row.slug);
      if (
        !next ||
        next.id !== row.id ||
        next.credential_epoch !== row.credential_epoch ||
        next.auth_status !== "ready"
      )
        throw Error();
      if (
        next.row_version !== row.row_version &&
        (!next.token_expires_at || next.token_expires_at > Date.now() + 30000)
      )
        return next;
    }
    throw Error("BUSY");
  }
  try {
    const latest = await lookup(env.DB, row.slug);
    if (
      !latest ||
      latest.id !== row.id ||
      latest.credential_epoch !== row.credential_epoch ||
      latest.auth_status !== "ready"
    )
      throw Error();
    if (
      !latest.token_expires_at ||
      latest.token_expires_at > Date.now() + 30000
    )
      return latest;
    const config = credentials(env, latest);
    const result = config.refresh_token
      ? await token(config, {
          grant_type: "refresh_token",
          refresh_token: config.refresh_token,
          resource: latest.endpoint_url,
        }).catch(() => null)
      : null;
    const enc = result
      ? upstreamVault(env, row.id, secrets).seal(
          result.value,
          row.credential_epoch,
        )
      : latest.credentials_enc;
    const next =
      await sql`UPDATE upstreams SET credentials_enc=${enc},auth_status=${result ? "ready" : "expired"},token_expires_at=${result?.expires ?? null},row_version=row_version+1 WHERE id=${row.id} AND credential_epoch=${row.credential_epoch} AND row_version=${latest.row_version} AND EXISTS(SELECT 1 FROM leases WHERE key=${lease.key} AND holder=${lease.holder} AND expires_at>${dbNow}) RETURNING *`
        .prepare(env.DB)
        .first<Row>();
    if (!next) throw Error();
    if (!result) throw new UpstreamFailure("请重新连接", "TOOL_NOT_ALLOWED");
    return next;
  } finally {
    await lease.release();
  }
}
