import type { Env } from "../index";
import { TooLarge } from "../../../shared/body";
import { origin, deny, session, login, logout, github } from "./identity";
import { balance } from "./quota";
import { mount, oauth, protectedRequest, revoke } from "./oauth";

async function route(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  run: () => Promise<Response>,
) {
  const url = new URL(r.url),
    p = url.pathname;
  if (url.origin !== origin) return deny();
  const limiter =
    p === mount
      ? env.AUTH_MINUTE
      : p === "/oauth/register"
        ? env.REGISTER_MINUTE
        : env.LOGIN_MINUTE;
  if (
    !(
      await limiter.limit({
        key: r.headers.get("CF-Connecting-IP") || "unknown",
      })
    ).success
  )
    return deny(429);
  if (p === mount) return protectedRequest(r, env, run);
  if (p.startsWith("/oauth/") || p.startsWith("/.well-known/"))
    return oauth(r, env, ctx, url);
  if (p === "/auth/github" && r.method === "GET") return login(env);
  if (p === "/auth/github/callback" && r.method === "GET")
    return github(r, env);
  if (!p.startsWith("/api/me") && p !== "/auth/logout") return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (r.method === "GET") {
    if (p === "/api/me")
      return Response.json({
        login: user.login,
        csrf: user.csrf,
        remaining: await balance(env, user.id),
      });
    if (p === "/api/me/grants")
      return Response.json(
        (
          await env.DB.prepare(
            "SELECT id,client_id,resource,scope,created_at FROM app_grants WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC",
          )
            .bind(user.id)
            .all()
        ).results,
      );
  }
  if (
    r.headers.get("Origin") !== origin ||
    r.headers.get("X-CSRF-Token") !== user.csrf
  )
    return deny();
  if (p === "/auth/logout" && r.method === "POST")
    return logout(env, user.hash);
  const match = /^\/api\/me\/grants\/([^/]+)$/.exec(p);
  if (match && r.method === "DELETE") return revoke(env, user.id, match[1]);
  return deny(404);
}
export async function platform(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  run: () => Promise<Response>,
) {
  let res;
  try {
    res = await route(r, env, ctx, run);
  } catch (e) {
    res = deny(e instanceof TooLarge ? 413 : 503);
  }
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
