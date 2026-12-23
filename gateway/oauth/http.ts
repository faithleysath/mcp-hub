import { boundedBody, TooLarge } from "../../shared/crypto";
import { origin, deny } from "../account/identity";
import type { Env } from "../env";
import { metadata } from "./metadata";
import { authorize, decide } from "./authorize";
import { register, failure } from "./clients";
import { exchange } from "./tokens";

async function route(r: Request, env: Env, url: URL) {
  const path = url.pathname,
    ip = r.headers.get("CF-Connecting-IP") || "unknown";
  if (url.origin !== origin) return deny();
  if (path !== "/authorize" && r.method === "OPTIONS")
    return new Response(null, { status: 204 });
  if (path.startsWith("/.well-known/"))
    return r.method === "GET" ? metadata(path) : deny(405);
  if (path === "/authorize") {
    if (!(await env.LOGIN_MINUTE.limit({ key: ip })).success) return deny(429);
    if (r.method === "GET") return authorize(r, env, url);
  }
  if (r.method !== "POST") return deny(405);
  const type = r.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (path === "/register") {
    if (!(await env.DCR_MINUTE.limit({ key: ip })).success)
      return failure("temporarily_unavailable", 429);
    if (type !== "application/json") return failure("invalid_request");
    const body = new TextDecoder().decode(await boundedBody(r, 65536));
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      return failure("invalid_client_metadata");
    }
    return register(env.DB, data);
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
  res.headers.set("Cache-Control", "private, no-store");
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
  await db.batch([
    db.prepare("DELETE FROM oauth_requests WHERE expires_at<=?").bind(now),
    db
      .prepare(
        "DELETE FROM oauth_tokens WHERE kind!='refresh' AND expires_at<=?",
      )
      .bind(now),
    db.prepare("DELETE FROM oauth_grants WHERE expires_at<=?").bind(now),
    db
      .prepare(
        "DELETE FROM oauth_clients WHERE owner IS NULL AND created_at<? AND NOT EXISTS(SELECT 1 FROM oauth_grants WHERE client_id=oauth_clients.id)",
      )
      .bind(now - 90 * 86400000),
  ]);
}
