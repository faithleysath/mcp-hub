import type { Env } from "../index";
import { boundedBody, TooLarge } from "../../../shared/body";
import { origin, deny, session, login, logout, github } from "./identity";
import { manage, pair, connect } from "./devices";
import { personalRpc } from "./mounts";
import { balance } from "./quota";
import {
  mounts,
  choices,
  readPack,
  resolveTools,
  selection,
  maxTools,
} from "./registry";
import { oauth, protectedRequest, revoke } from "./oauth";

type Run = (
  user: string,
  tools: ReturnType<typeof resolveTools>,
) => Promise<Response>;
async function route(r: Request, env: Env, ctx: ExecutionContext, run: Run) {
  const url = new URL(r.url),
    p = url.pathname;
  if (url.origin !== origin) return deny();
  const mount = mounts.find((m) => m.path === p);
  if (!mount && p.startsWith("/mcp/me/")) return deny(404);
  const limiter = mount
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
  if (p === "/api/devices/pair" && r.method === "POST") return pair(r, env);
  if (p === "/api/devices/ws" && r.method === "GET") return connect(r, env);
  if (mount && (mount.key === "private" || mount.key === "bilibili-personal"))
    return protectedRequest(r, env, mount, (user) =>
      personalRpc(r, env, user, mount.key),
    );
  if (mount)
    return protectedRequest(r, env, mount, async (user) =>
      run(
        user,
        resolveTools(
          mount,
          mount.key === "pack" ? (await readPack(env, user)).tools : undefined,
        ),
      ),
    );
  if (p.startsWith("/oauth/") || p.startsWith("/.well-known/"))
    return oauth(r, env, ctx, url);
  if (p === "/auth/github" && r.method === "GET") return login(env);
  if (p === "/auth/github/callback" && r.method === "GET")
    return github(r, env);
  if (!p.startsWith("/api/me") && p !== "/auth/logout") return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (r.method === "GET") {
    if (p === "/api/me/devices") return manage(r, env, user.id, p);
    if (p === "/api/me/pack")
      return Response.json({
        ...(await readPack(env, user.id)),
        choices,
        maxTools,
        mounts,
      });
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
  if (p.startsWith("/api/me/devices")) return manage(r, env, user.id, p);
  if (p === "/api/me/pack" && r.method === "PUT") {
    const bytes = await boundedBody(r, 8192);
    let tools;
    try {
      tools = selection(JSON.parse(new TextDecoder().decode(bytes))?.tools);
    } catch {
      return deny(400);
    }
    if (!tools) return deny(400);
    const row = await env.DB.prepare(
      "INSERT INTO user_packs(user_id,revision,tools_json,updated_at) VALUES(?,2,?,?) ON CONFLICT(user_id) DO UPDATE SET revision=revision+1,tools_json=excluded.tools_json,updated_at=excluded.updated_at RETURNING revision",
    )
      .bind(user.id, JSON.stringify(tools), Date.now())
      .first<{ revision: number }>();
    if (!row) return deny(503);
    return Response.json({ revision: row.revision, tools });
  }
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
  run: Run,
) {
  let res;
  try {
    res = await route(r, env, ctx, run);
  } catch (e) {
    res = deny(e instanceof TooLarge ? 413 : 503);
  }
  if (res.status === 101) return res;
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
