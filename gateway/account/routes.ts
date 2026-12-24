import { fileRoute } from "../features/files";
import { authenticate } from "./keys";
import { calls, usage, debug } from "./reports";
import { z } from "zod";
import type { Env } from "../env";
import { origin, deny, session, login, logout, github } from "./identity";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { sha256Hex as digest } from "../../shared/crypto";
import { randomId } from "./keys";
import { health } from "../health";
import { settings, runtime, save } from "../policy/runtime";
import { manage, pairing } from "../oauth/clients";
const label = z.string().trim().min(1).max(64);
const create = z.strictObject({
  label,
  role: z.enum(["mcp", "debug"]).default("mcp"),
});
const fields = "id,label,role,key_prefix,created_at,last_used_at,revoked_at";
async function route(r: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(r.url),
    p = url.pathname,
    method = r.method,
    db = env.DB;
  if (url.origin !== origin) return deny();
  const ip = r.headers.get("CF-Connecting-IP") || "unknown";
  if (p.startsWith("/api/debug/")) {
    if (r.headers.has("X-API-Key")) return deny(401);
    if (method !== "GET") return deny(405);
    const ok = r.headers.has("Authorization")
      ? await authenticate(r.headers, db, ctx, "debug")
      : await session(r, env);
    return ok ? debug(env, url) : deny(401);
  }
  if (r.headers.has("Authorization") || r.headers.has("X-API-Key"))
    return deny(401);
  if (
    p.startsWith("/auth/") &&
    !(await env.AUTH_PERIMETER.limit({ key: ip })).success
  )
    return deny(429);
  if (p === "/auth/github" && method === "GET") return login(env);
  if (p === "/auth/github/callback" && method === "GET") return github(r, env);
  const resource = /^\/api\/me\/(keys|clients|grants)(?:\/([\w-]+))?$/.exec(p);
  if (
    !resource &&
    !/^\/api\/me\/(files|file-links)(\/|$)/.test(p) &&
    ![
      "/api/me",
      "/api/me/config",
      "/api/me/logs",
      "/api/me/usage",
      "/api/me/pairing",
      "/api/me/services",
      "/auth/logout",
    ].includes(p)
  )
    return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (method === "GET") {
    if (p === "/api/me/logs") return calls(db, url.searchParams);
    if (p === "/api/me/usage") return usage(db, url.searchParams);
    if (p === "/api/me")
      return Response.json({
        login: user.login,
        csrf: user.csrf,
        summary: await db
          .prepare(
            "SELECT count(*) calls,count(CASE WHEN status!='ok' THEN 1 END) errors FROM call_logs WHERE created_at>=?",
          )
          .bind(Date.now() - 86_400_000)
          .first(),
      });
    if (p === "/api/me/services") return health(env);
    if (p === "/api/me/config") return Response.json(await runtime(db));
    if (p === "/api/me/pairing")
      return Response.json({ expires_at: await pairing(db) });
  }
  if (
    method !== "GET" &&
    (r.headers.get("Origin") !== origin ||
      r.headers.get("X-CSRF-Token") !== user.csrf)
  )
    return deny();
  if (p === "/auth/logout" && method === "POST") return logout(env, user.hash);
  async function body() {
    const bytes = await boundedBody(r, 8192);
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      return null;
    }
  }

  if (/^\/api\/me\/(files|file-links)(\/|$)/.test(p))
    return fileRoute(r, env, url, body);
  if (method === "PUT" && p === "/api/me/pairing") {
    const input = z.strictObject({ open: z.boolean() }).safeParse(await body());
    if (!input.success) return deny(400);
    const expires_at = input.data.open ? Date.now() + 600000 : 0;
    await save(db, "pairing", expires_at);
    return Response.json({ expires_at });
  }
  if (method === "PUT" && p === "/api/me/config") {
    const input = settings.safeParse(await body());
    if (!input.success) return deny(400);
    await save(db, "settings", input.data);
    return Response.json(input.data);
  }
  if (!resource) return deny(405);
  const [, kind, id] = resource;
  if (kind !== "keys") return manage(db, kind, id, method, body);
  if (method === "GET") {
    const query = "SELECT " + fields + " FROM api_keys";
    if (!id)
      return Response.json(
        (await db.prepare(query + " ORDER BY created_at DESC").all()).results,
      );
    const row = await db
      .prepare(query + " WHERE id=?")
      .bind(id)
      .first();
    return row ? Response.json(row) : deny(404);
  }
  if (id && method === "DELETE") {
    const row = await db
      .prepare(
        "UPDATE api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL RETURNING id",
      )
      .bind(Date.now(), id)
      .first();
    return deny(row ? 204 : 404);
  }
  if (id && method === "PATCH") {
    const data = z.strictObject({ label }).safeParse(await body());
    if (!data.success) return deny(400);
    const row = await db
      .prepare(
        "UPDATE api_keys SET label=? WHERE id=? AND revoked_at IS NULL RETURNING " +
          fields,
      )
      .bind(data.data.label, id)
      .first();
    return row ? Response.json(row) : deny(404);
  }
  if (id || method !== "POST") return deny(405);
  const data = create.safeParse(await body());
  if (!data.success) return deny(400);
  const prefix = randomId(8),
    key =
      (data.data.role === "debug" ? "mcp_dbg_" : "mcp_live_") +
      prefix +
      "_" +
      randomId(32);
  const row = await db
    .prepare(
      "INSERT INTO api_keys(id,label,role,key_prefix,key_hash,created_at) VALUES(?,?,?,?,?,?) RETURNING " +
        fields,
    )
    .bind(
      crypto.randomUUID(),
      data.data.label,
      data.data.role,
      prefix,
      await digest(key),
      Date.now(),
    )
    .first();
  return Response.json({ ...row, key }, { status: 201 });
}
export async function platform(r: Request, env: Env, ctx: ExecutionContext) {
  let res;
  try {
    res = await route(r, env, ctx);
  } catch (err) {
    res = deny(err instanceof TooLarge ? 413 : 503);
  }
  const headers = res.headers;
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
