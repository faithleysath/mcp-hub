import { z } from "zod";
import type { Env } from "../env";
import { origin, deny, session, login, logout, github } from "./identity";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { sha256Hex as digest } from "../../shared/crypto";
import { randomId } from "./keys";
import { selection } from "../mcp/scope";

const name = z.string().trim().min(1).max(64);
const keyBody = z.strictObject({ label: name });
const endpointBody = z.strictObject({ name, config: selection });
const keyFields = "id,label,key_prefix,created_at,last_used_at,revoked_at";
const endpointFields = "id,name,config_json,created_at,updated_at";
function present(row: Record<string, unknown>) {
  const { config_json, ...fields } = row;
  return typeof config_json === "string"
    ? { ...fields, config: JSON.parse(config_json) }
    : fields;
}
async function route(r: Request, env: Env) {
  const url = new URL(r.url),
    p = url.pathname,
    method = r.method,
    db = env.DB;
  if (url.origin !== origin) return deny();
  const key = r.headers.get("CF-Connecting-IP") || "unknown";
  if (!(await env.LOGIN_MINUTE.limit({ key })).success) return deny(429);
  if (p === "/auth/github" && method === "GET") return login(env);
  if (p === "/auth/github/callback" && method === "GET") return github(r, env);
  const resource = /^\/api\/me\/(keys|endpoints)(?:\/([\w-]+))?$/.exec(p);
  if (
    !resource &&
    p !== "/api/me" &&
    p !== "/api/me/activate" &&
    p !== "/auth/logout"
  )
    return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (user.status === "disabled" && p !== "/auth/logout")
    return Response.json({ status: "disabled" }, { status: 401 });
  if (p === "/api/me" && method === "GET")
    return Response.json({
      login: user.login,
      status: user.status,
      csrf: user.csrf,
    });
  if (
    method !== "GET" &&
    (r.headers.get("Origin") !== origin ||
      r.headers.get("X-CSRF-Token") !== user.csrf)
  )
    return deny();
  if (p === "/auth/logout" && method === "POST") return logout(env, user.hash);
  const uid = user.id,
    now = Date.now();
  async function body() {
    const bytes = await boundedBody(r, 8192);
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      return null;
    }
  }
  if (p === "/api/me/activate" && method === "POST") {
    if (user.status !== "pending") return deny(409);
    const input = z
      .strictObject({ code: z.string().min(1).max(256) })
      .safeParse(await body());
    if (!input.success) return deny(400);
    // D1 batch executes both statements in one transaction on the same connection.
    const [, activated] = await db.batch([
      db
        .prepare(
          `UPDATE invite_codes SET used_count=used_count+1 WHERE code_hash=? AND used_count<max_uses AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)
 AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='pending')`,
        )
        .bind(await digest(input.data.code), now, uid),
      db
        .prepare(
          "UPDATE users SET status='active' WHERE id=? AND status='pending' AND changes()=1 RETURNING id",
        )
        .bind(uid),
    ]);
    return activated.results.length
      ? Response.json({ status: "active" })
      : deny(400);
  }
  if (!resource) return deny(405);
  if (user.status !== "active") return deny();
  const keys = resource[1] === "keys",
    id = resource[2],
    table = keys ? "api_keys" : "code_endpoints",
    fields = keys ? keyFields : endpointFields;
  const owner =
    "user_id=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active')";
  if (method === "GET") {
    const stmt = db.prepare(
      "SELECT " +
        fields +
        " FROM " +
        table +
        " WHERE " +
        owner +
        (id ? " AND id=?" : " ORDER BY created_at DESC"),
    );
    if (id) {
      const row = await stmt.bind(uid, uid, id).first();
      return row ? Response.json(present(row)) : deny(404);
    }
    const rows = await stmt.bind(uid, uid).all();
    return Response.json(rows.results.map(present));
  }
  if (id && method === "DELETE") {
    const stmt = keys
      ? db
          .prepare(
            "UPDATE api_keys SET revoked_at=? WHERE " +
              owner +
              " AND id=? AND revoked_at IS NULL RETURNING id",
          )
          .bind(now, uid, uid, id)
      : db
          .prepare(
            "DELETE FROM code_endpoints WHERE " +
              owner +
              " AND id=? RETURNING id",
          )
          .bind(uid, uid, id);
    return deny((await stmt.first()) ? 204 : 404);
  }
  if (method !== (id ? (keys ? "PATCH" : "PUT") : "POST")) return deny(405);
  const input = await body();
  if (keys) {
    const data = keyBody.safeParse(input);
    if (!data.success) return deny(400);
    const { label } = data.data;
    if (id) {
      const row = await db
        .prepare(
          "UPDATE api_keys SET label=? WHERE " +
            owner +
            " AND id=? AND revoked_at IS NULL RETURNING " +
            fields,
        )
        .bind(label, uid, uid, id)
        .first();
      return row ? Response.json(row) : deny(404);
    }
    const prefix = randomId(8),
      raw = "mcp_live_" + prefix + "_" + randomId(32);
    const row = await db
      .prepare(
        `INSERT INTO api_keys(id,user_id,label,key_prefix,key_hash,created_at)
 SELECT ?,id,?,?,?,? FROM users WHERE id=? AND status='active'
 AND (SELECT count(*) FROM api_keys WHERE user_id=? AND revoked_at IS NULL)<5 RETURNING ` +
          fields,
      )
      .bind(
        crypto.randomUUID(),
        label,
        prefix,
        await digest(raw),
        now,
        uid,
        uid,
      )
      .first();
    return row
      ? Response.json({ ...row, key: raw }, { status: 201 })
      : deny(409);
  }
  const data = endpointBody.safeParse(input);
  if (!data.success) return deny(400);
  const config = JSON.stringify(data.data.config);
  const stmt = id
    ? db
        .prepare(
          "UPDATE code_endpoints SET name=?,config_json=?,updated_at=? WHERE " +
            owner +
            " AND id=? RETURNING " +
            fields,
        )
        .bind(data.data.name, config, now, uid, uid, id)
    : db
        .prepare(
          `INSERT INTO code_endpoints SELECT ?,id,?,?,?,? FROM users WHERE id=? AND status='active'
 AND (SELECT count(*) FROM code_endpoints WHERE user_id=?)<10 RETURNING ` +
            fields,
        )
        .bind("pf_" + randomId(12), data.data.name, config, now, now, uid, uid);
  const row = await stmt.first();
  return row
    ? Response.json(present(row), { status: id ? 200 : 201 })
    : deny(id ? 404 : 409);
}
export async function platform(r: Request, env: Env) {
  let res;
  try {
    res = await route(r, env);
  } catch (err) {
    res = deny(err instanceof TooLarge ? 413 : 503);
  }
  const headers = res.headers;
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
