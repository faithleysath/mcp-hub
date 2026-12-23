import { z } from "zod";
import type { Env } from "../env";
import { origin, deny, session, login, logout, github } from "./identity";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { sha256Hex as digest } from "../../shared/crypto";
import { randomId } from "./keys";
import { wallet, hashIP } from "../policy/credits";
import { runtime } from "../policy/runtime";
import { manage } from "../oauth/clients";
import { selection, scope } from "../mcp/scope";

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
  const resource =
    /^\/api\/me\/(keys|endpoints|clients|grants)(?:\/([\w-]+))?$/.exec(p);
  if (
    !resource &&
    p !== "/api/me" &&
    p !== "/api/me/ledger" &&
    p !== "/auth/logout"
  )
    return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (user.status === "disabled" && p !== "/auth/logout")
    return Response.json({ status: "disabled" }, { status: 401 });
  if (p === "/api/me" && method === "GET")
    return Response.json({
      ...(await wallet(
        db,
        user.id,
        await hashIP(
          r.headers.get("CF-Connecting-IP") || "127.0.0.1",
          env.IP_SALT,
        ),
        (await runtime(db)).ipLimit,
      )),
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
  if (p === "/api/me/ledger" && method === "GET")
    return Response.json(
      (
        await db
          .prepare(
            "SELECT delta,balance_after,kind,ref,note,created_at FROM credit_ledger WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100",
          )
          .bind(uid)
          .all()
      ).results,
    );
  if (!resource) return deny(405);
  if (user.status !== "active") return deny();
  if (resource[1] === "clients" || resource[1] === "grants")
    return manage(db, uid, resource[1], resource[2], method, body);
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
    if (!keys) {
      const [removed] = await db.batch([
        stmt,
        db
          .prepare("DELETE FROM oauth_grants WHERE user_id=? AND resource=?")
          .bind(uid, origin + "/mcp/c/" + id),
      ]);
      return deny(removed.results.length ? 204 : 404);
    }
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
  const old = id
    ? await db
        .prepare(
          "SELECT config_json FROM code_endpoints WHERE id=? AND user_id=?",
        )
        .bind(id, uid)
        .first<{ config_json: string }>()
    : null;
  if (id && !old) return deny(404);
  const stmt = id
    ? db
        .prepare(
          "UPDATE code_endpoints SET name=?,config_json=?,updated_at=? WHERE " +
            owner +
            " AND id=? AND config_json=? RETURNING " +
            fields,
        )
        .bind(data.data.name, config, now, uid, uid, id, old!.config_json)
    : db
        .prepare(
          `INSERT INTO code_endpoints SELECT ?,id,?,?,?,? FROM users WHERE id=? AND status='active'
 AND (SELECT count(*) FROM code_endpoints WHERE user_id=?)<10 RETURNING ` +
            fields,
        )
        .bind("pf_" + randomId(12), data.data.name, config, now, now, uid, uid);
  if (old) {
    const prior = scope(JSON.parse(old.config_json)).allowed;
    const expands = [...scope(data.data.config).allowed].some(
      (x) => !prior.has(x),
    );
    const statements = [stmt];
    if (expands)
      statements.push(
        db
          .prepare(
            "DELETE FROM oauth_grants WHERE user_id=? AND resource=? AND changes()=1",
          )
          .bind(uid, origin + "/mcp/c/" + id),
      );
    const [updated] = await db.batch<Record<string, unknown>>(statements);
    return updated.results[0]
      ? Response.json(present(updated.results[0]))
      : deny(409);
  }
  const row = await stmt.first();
  return row ? Response.json(present(row), { status: 201 }) : deny(409);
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
