import { authError } from "./error";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { origin, deny } from "../account/identity";
import type { Env } from "../env";
import { clientDocument } from "../upstreams/oauth";
import { metadata, externalResource } from "./metadata";
import { authorize, decide } from "./authorize";
import { register, failure, pairing } from "./clients";
import { exchange } from "./tokens";

async function route(r: Request, env: Env, url: URL) {
  const path = url.pathname,
    ip = r.headers.get("CF-Connecting-IP") || "unknown";
  if (url.origin !== origin) return deny();
  if (path !== "/authorize" && r.method === "OPTIONS")
    return new Response(null, { status: 204 });
  if (path.startsWith("/.well-known/"))
    return r.method !== "GET"
      ? deny(405)
      : path === "/.well-known/mcp-client.json"
        ? Response.json(clientDocument)
        : metadata(
            path,
            path.startsWith("/.well-known/oauth-protected-resource/") &&
              !!(await externalResource(
                env.DB,
                path.slice("/.well-known/oauth-protected-resource".length),
              )),
          );
  if (!(await env.AUTH_PERIMETER.limit({ key: ip })).success) return deny(429);
  if (path === "/authorize" && r.method === "GET")
    return authorize(r, env, url);
  if (r.method !== "POST") return deny(405);
  const type = r.headers
    .get("Content-Type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (path === "/register") {
    const until = await pairing(env.DB);
    if (!until) return deny();
    if (type !== "application/json") return failure("invalid_request");
    const body = new TextDecoder().decode(await boundedBody(r, 65536));
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return failure("invalid_client_metadata");
    }
    return register(env.DB, data, until);
  }
  if (type !== "application/x-www-form-urlencoded")
    return failure("invalid_request");
  const params = new URLSearchParams(
    new TextDecoder().decode(await boundedBody(r, 16384)),
  );
  if (new Set(params.keys()).size !== [...params].length)
    return failure("invalid_request");
  if (path === "/authorize") return decide(r, env, params);
  return exchange(
    env.DB,
    params,
    r.headers.get("Authorization"),
    path === "/revoke",
  );
}
export async function oauth(r: Request, env: Env) {
  const url = new URL(r.url);
  let res;
  try {
    res = await route(r, env, url);
  } catch (e) {
    res =
      e instanceof TooLarge
        ? failure("invalid_request", 413)
        : failure("server_error", 503);
  }
  if (
    r.method === "GET" &&
    url.pathname === "/authorize" &&
    res.status >= 400 &&
    !res.headers.get("Content-Type")?.startsWith("text/html")
  )
    return authError(res.status);
  res.headers.set("Cache-Control", "private, no-store, no-transform");
  res.headers.set("Referrer-Policy", "no-referrer");
  res.headers.set("X-Content-Type-Options", "nosniff");
  if (url.pathname !== "/authorize") {
    res.headers.set("Access-Control-Allow-Origin", "*");
    res.headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, MCP-Protocol-Version",
    );
    res.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  return res;
}
export async function cleanup(db: D1Database) {
  const now = Date.now();
  const expired = [
    "web_sessions",
    "oauth_requests",
    "upstream_oauth_flows",
    "oauth_grants",
    "oauth_pairing",
    "leases",
  ];
  await db.batch([
    ...expired.map((table) =>
      db
        .prepare(
          `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at<=? LIMIT 200)`,
        )
        .bind(now),
    ),
    // Keep spent refresh tokens until grant expiry for replay detection.
    db
      .prepare(
        "DELETE FROM oauth_tokens WHERE rowid IN (SELECT rowid FROM oauth_tokens WHERE kind!='refresh' AND expires_at<=? LIMIT 200)",
      )
      .bind(now),
    db
      .prepare(
        "DELETE FROM oauth_clients WHERE id IN (SELECT id FROM oauth_clients WHERE dynamic=1 AND created_at<? AND NOT EXISTS(SELECT 1 FROM oauth_grants WHERE client_id=oauth_clients.id) LIMIT 200)",
      )
      .bind(now - 90 * 86400000),
  ]);
}
