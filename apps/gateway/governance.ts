import { z } from "zod";
import { boundedBody } from "../../shared/body";
import { digest } from "./feedback";
import { randomId } from "./platform/keys";
import { settings, expensive, refreshRuntime } from "./platform/runtime";
import { catalog } from "../../catalog";
import { aiBudget } from "../../shared/policies";

const slugs = catalog.map((e) => e.slug);
const limits = (minute: number, burst: number) =>
  z.strictObject({
    minute: z.int().min(1).max(minute),
    burst: z.int().min(1).max(burst),
  });
const normal = limits(1500, 300);
const configSchema = z.strictObject({
  anonymous: normal,
  user: normal,
  anonymousByService: z.partialRecord(z.enum([...slugs, "hub"]), normal),
  globalByService: z.partialRecord(z.enum(slugs), limits(1200, 240)),
  highCost: z.partialRecord(z.enum(expensive), limits(30, 10)),
  aiDailyNeuronsCap: z.int().min(1).max(aiBudget.total),
  services: settings.shape.services.unwrap(),
});
const note = z.string().trim().max(160).default("");
const login = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/);
const invite = z.strictObject({
  maxUses: z.int().min(1).max(100).default(1),
  expiresAt: z.int().min(1).optional(),
  note,
});
const idSchema = z.string().regex(/^[\w-]{1,80}$/);
export async function governance(r: Request, db: D1Database, actor: string) {
  const path = new URL(r.url).pathname.slice("/api/admin/".length);
  const action =
      r.method +
      " " +
      path.replace(/^(users|keys|allowlist|invites)\/[^/]+/, "$1"),
    now = Date.now();
  const sql = (query: string, ...args: unknown[]) =>
    db.prepare(query).bind(...args);
  const list = async (query: string) => (await db.prepare(query).all()).results;
  if (r.method === "GET") {
    switch (path) {
      case "config": {
        const rows = await db
          .prepare("SELECT key,value_json FROM runtime_config")
          .all<{ key: string; value_json: string }>();
        return settings.parse(
          Object.fromEntries(
            rows.results
              .filter((x) => Object.hasOwn(settings.shape, x.key))
              .map((x) => [x.key, JSON.parse(x.value_json)]),
          ),
        );
      }
      case "invites":
        return list("SELECT * FROM invite_codes ORDER BY created_at DESC");
      case "allowlist":
        return list("SELECT * FROM allowlist ORDER BY created_at DESC");
      case "users":
        return list(`SELECT id,github_login,status,
(SELECT count(*) FROM api_keys WHERE user_id=u.id AND revoked_at IS NULL) AS active_keys,
(SELECT count(*) FROM code_endpoints WHERE user_id=u.id) AS endpoints,
(SELECT json_group_array(json_object('id',id,'prefix',key_prefix)) FROM api_keys WHERE user_id=u.id AND revoked_at IS NULL) AS keys_json
FROM users u ORDER BY created_at DESC`);
      case "audit":
        return list(
          "SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT 100",
        );
    }
    return;
  }
  const bytes = await boundedBody(r, 16384);
  const body: unknown = bytes.byteLength
    ? JSON.parse(new TextDecoder().decode(bytes))
    : {};
  // Read the actual prior state in the same D1 transaction as the mutation.
  function audit(
    target: string,
    after: unknown,
    source = "NULL",
    ...args: unknown[]
  ) {
    return sql(
      "INSERT INTO admin_audit_logs SELECT ?,?,?,?,*,?,? FROM (SELECT " +
        source +
        ")",
      crypto.randomUUID(),
      actor,
      action,
      target,
      JSON.stringify(after),
      now,
      ...args,
    );
  }
  async function change(log: D1PreparedStatement, write: D1PreparedStatement) {
    const [result] = await db.batch([log, write]);
    return result.meta.changes ? { ok: true } : undefined;
  }
  const route = r.method + " " + path;
  if (route === "PUT config" || route === "POST config/reset") {
    const config =
      route === "PUT config"
        ? configSchema.parse(body)
        : settings.parse(z.strictObject({}).parse(body));
    await db.batch(
      Object.entries(config).flatMap(([key, value]) => [
        audit(
          key,
          value,
          "(SELECT value_json FROM runtime_config WHERE key=?)",
          key,
        ),
        sql(
          "INSERT INTO runtime_config VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,updated_by=excluded.updated_by",
          key,
          JSON.stringify(value),
          now,
          actor,
        ),
      ]),
    );
    refreshRuntime(db, config);
    return config;
  }
  if (route === "POST invites") {
    const { maxUses, expiresAt, note: label } = invite.parse(body);
    if (expiresAt !== undefined)
      z.int()
        .min(now + 1)
        .max(now + 365 * 86400000)
        .parse(expiresAt);
    const code = randomId(32),
      prefix = code.slice(0, 8);
    await change(
      audit(prefix, { prefix, maxUses, expiresAt, note: label }),
      sql(
        "INSERT INTO invite_codes(code_hash,code_prefix,note,max_uses,expires_at,created_at) VALUES(?,?,?,?,?,?)",
        await digest(code),
        prefix,
        label,
        maxUses,
        expiresAt ?? null,
        now,
      ),
    );
    return { code };
  }
  if (route === "POST allowlist") {
    const data = z.strictObject({ login, note }).parse(body);
    return change(
      audit(
        data.login,
        data,
        "(SELECT json_object('note',note) FROM allowlist WHERE github_login=?)",
        data.login,
      ),
      sql(
        "INSERT INTO allowlist VALUES(?,?,?) ON CONFLICT(github_login) DO UPDATE SET note=excluded.note",
        data.login,
        data.note,
        now,
      ),
    );
  }
  const match = /^(users|keys|allowlist|invites)\/([^/]+)(\/keys)?$/.exec(path);
  if (!match) return;
  const [, kind, raw, suffix] = match;
  const id = idSchema.parse(raw);
  if (!suffix && kind === "users" && r.method === "PATCH") {
    const data = z
      .strictObject({ status: z.enum(["active", "disabled"]) })
      .parse(body);
    return change(
      audit(id, data, "json_object('status',status) FROM users WHERE id=?", id),
      sql("UPDATE users SET status=? WHERE id=?", data.status, id),
    );
  }
  if (r.method !== "DELETE" || Boolean(suffix) !== (kind === "users")) return;
  z.strictObject({}).parse(body);
  if (kind === "invites") {
    z.string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(id);
    return change(
      audit(
        id,
        { revoked_at: now },
        "json_object('prefix',code_prefix,'used',used_count) FROM invite_codes WHERE code_hash=? AND revoked_at IS NULL",
        id,
      ),
      sql(
        "UPDATE invite_codes SET revoked_at=? WHERE code_hash=? AND revoked_at IS NULL",
        now,
        id,
      ),
    );
  }
  if (kind === "allowlist") {
    const name = login.parse(id);
    return change(
      audit(
        name,
        null,
        "json_object('login',github_login,'note',note) FROM allowlist WHERE github_login=?",
        name,
      ),
      sql("DELETE FROM allowlist WHERE github_login=?", name),
    );
  }
  const where =
    (kind === "users" ? "user_id" : "id") + "=? AND revoked_at IS NULL";
  return change(
    audit(
      id,
      { revoked_at: now },
      "json_group_array(id) FROM api_keys WHERE " +
        where +
        " HAVING count(*)>0",
      id,
    ),
    sql("UPDATE api_keys SET revoked_at=? WHERE " + where, now, id),
  );
}
