import { z } from "zod";
import { boundedBody } from "../../shared/crypto";
import tools from "../../catalog/tools.json";
import { expensiveTools } from "../../shared/policy";
import { expire } from "../policy/credits";
import { settings, refreshRuntime } from "../policy/runtime";

import { configSchema } from "../../shared/policy";

const idSchema = z.string().regex(/^[\w-]{1,80}$/);
export async function governance(r: Request, db: D1Database, actor: string) {
  const path = new URL(r.url).pathname.slice("/api/admin/".length);
  const action = r.method + " " + path.replace(/^(users|keys)\/[^/]+/, "$1"),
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
              .map((x) => [
                x.key,
                x.key === "overrides"
                  ? Object.fromEntries(
                      Object.entries(JSON.parse(x.value_json) ?? {}).filter(
                        ([id]) => tools.some((t) => t.id === id),
                      ),
                    )
                  : JSON.parse(x.value_json),
              ]),
          ),
        );
      }
      case "users":
        await db.batch(expire(db, null, now));
        return list(`SELECT id,github_login,status,balance,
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
        ? configSchema
            .refine(
              (c) =>
                c.prices.hit <=
                  Math.min(
                    c.prices.bilibili,
                    c.prices["netease-music"],
                    c.prices["tomato-novel"],
                    ...Object.values(c.overrides),
                  ) &&
                Object.keys(c.overrides).every(
                  (k) =>
                    !expensiveTools.includes(k) &&
                    tools.some((t) => t.id === k),
                ),
            )
            .parse(body)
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
  const credit = /^users\/([\w-]+)\/credits$/.exec(path);
  if (credit && r.method === "POST") {
    const user = idSchema.parse(credit[1]);
    const { delta, reason, idempotencyKey } = z
      .strictObject({
        delta: z
          .int()
          .min(-100000000)
          .max(100000000)
          .refine((n) => n !== 0),
        reason: z.string().trim().min(1).max(160),
        idempotencyKey: idSchema,
      })
      .parse(body);
    const key = "admin:" + idempotencyKey;
    const rows = await db.batch([
      ...expire(db, user, now),
      sql(
        "INSERT INTO credit_ledger SELECT ?,id,?,balance+?,'admin',?,?,? FROM users WHERE id=? AND balance+? BETWEEN 0 AND 9000000000000000 ON CONFLICT(id) DO NOTHING",
        key,
        delta,
        delta,
        idempotencyKey,
        reason,
        now,
        user,
        delta,
      ),
      sql(
        "UPDATE users SET balance=balance+? WHERE id=? AND changes()=1",
        delta,
        user,
      ),
      sql(
        "INSERT INTO admin_audit_logs SELECT ?,?,?,id,json_object('balance',balance-?),json_object('balance',balance,'delta',?,'reason',?),? FROM users WHERE id=? AND changes()=1",
        key,
        actor,
        action,
        delta,
        delta,
        reason,
        now,
        user,
      ),
      sql(
        "SELECT balance_after FROM credit_ledger WHERE id=? AND user_id=? AND delta=? AND note=?",
        key,
        user,
        delta,
        reason,
      ),
    ]);
    return z
      .object({ balance_after: z.number() })
      .parse(rows.at(-1)!.results[0]);
  }
  const match = /^(users|keys)\/([^/]+)(\/keys)?$/.exec(path);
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
