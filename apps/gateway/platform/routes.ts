import type { Env } from "../index";
import { origin, deny, session, login, logout, github } from "./identity";

async function route(r: Request, env: Env) {
  const url = new URL(r.url),
    p = url.pathname;
  if (url.origin !== origin) return deny();
  const key = r.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await env.LOGIN_MINUTE.limit({ key })).success) return deny(429);
  if (p === "/auth/github" && r.method === "GET") return login(env);
  if (p === "/auth/github/callback" && r.method === "GET")
    return github(r, env);
  if (
    !(p === "/api/me" && r.method === "GET") &&
    !(p === "/auth/logout" && r.method === "POST")
  )
    return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (p === "/api/me")
    return Response.json({ login: user.login, csrf: user.csrf });
  if (
    r.headers.get("Origin") !== origin ||
    r.headers.get("X-CSRF-Token") !== user.csrf
  )
    return deny();
  return logout(env, user.hash);
}

export async function platform(r: Request, env: Env) {
  let res;
  try {
    res = await route(r, env);
  } catch {
    res = deny(503);
  }
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
