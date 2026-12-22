import { sha256Hex } from "../../shared/crypto";
import type { Config } from "../../shared/policy";
export type Actor = { ipHash: string; userId?: string };
export function network(ip: string) {
  if (!ip.includes(":")) return ip;
  const parts = new URL("http://[" + ip + "]/").hostname
    .slice(1, -1)
    .split("::");
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts[1]?.split(":") ?? [];
  return (
    [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
      .slice(0, 4)
      .join(":") + "::/64"
  );
}
export function hashIP(ip: string, salt: string) {
  if (!salt) throw Error("Missing IP salt");
  return sha256Hex(salt + ":" + network(ip));
}
export class Limited extends Error {
  constructor(public retry: number) {
    super("BUDGET_EXHAUSTED: Credits 不足");
  }
}
const windowMs = 300000;
const query =
  (db: D1Database) =>
  (s: string, ...params: unknown[]) =>
    db.prepare(s).bind(...params);
export function expire(db: D1Database, user: string | null, now: number) {
  const sql = query(db),
    where = (user ? "user_id=? AND " : "") + "status='open' AND expires_at<=?",
    args = user ? [user, now] : [now];
  return [
    sql(
      `UPDATE ip_windows SET used=used-x.n FROM (SELECT ip_hash AS ip,free_window AS w,sum(free_held) n FROM credit_holds WHERE ${where} GROUP BY ip_hash,free_window) x WHERE ip_hash=x.ip AND window_id=x.w AND window_id=?`,
      ...args,
      Math.floor(now / windowMs),
    ),
    sql(
      `UPDATE users SET balance=balance+x.n FROM (SELECT user_id,sum(paid_held) n FROM credit_holds WHERE ${where} GROUP BY user_id) x WHERE id=x.user_id AND x.n>0`,
      ...args,
    ),
    sql(`UPDATE credit_holds SET status='expired' WHERE ${where}`, ...args),
  ];
}
export async function wallet(
  db: D1Database,
  user: string,
  ip: string,
  limit: number,
  now = Date.now(),
) {
  const w = Math.floor(now / windowMs),
    sql = query(db);
  const rows = await db.batch<Record<string, number>>([
    ...expire(db, user, now),
    sql(
      "SELECT balance,coalesce((SELECT used FROM ip_windows WHERE ip_hash=? AND window_id=?),0) used FROM users WHERE id=?",
      ip,
      w,
      user,
    ),
  ]);
  return { ...rows.at(-1)!.results[0], limit, resetsAt: (w + 1) * windowMs };
}
type Split = { free_held: number; paid_held: number };
export type Hold = Split & {
  id: string;
  actor: Actor;
  window: number;
  open: boolean;
  tool: string;
  defer: boolean;
};
export async function reserve(
  db: D1Database,
  actor: Actor,
  tool: string,
  cost: number,
  limit: number,
  { open = false, skipFree = false, defer = false, now = Date.now() } = {},
): Promise<Hold> {
  if (!Number.isSafeInteger(cost) || cost < 1) throw Error("Invalid cost");
  const { userId: user, ipHash: ip } = actor,
    id = crypto.randomUUID(),
    w = Math.floor(now / windowMs),
    sql = query(db),
    ttl = now + 180000;
  const failure = new Limited(Math.ceil(((w + 1) * windowMs - now) / 1000));
  const base = { id, actor, window: w, open, tool, defer };
  if (!user) {
    const take = sql(
      `INSERT INTO ip_windows SELECT ?,?,? WHERE ?<=?
 ON CONFLICT(ip_hash) DO UPDATE SET window_id=excluded.window_id,used=excluded.used+CASE WHEN window_id=excluded.window_id THEN used ELSE 0 END
 WHERE window_id<excluded.window_id OR (window_id=excluded.window_id AND used+excluded.used<=?) RETURNING used`,
      ip,
      w,
      cost,
      cost,
      limit,
      limit,
    );
    const [result] = await db.batch(
      open
        ? [
            take,
            sql(
              "INSERT INTO credit_holds SELECT ?,'',?,?,?,?,0,?,'open' WHERE changes()=1",
              id,
              ip,
              tool,
              w,
              cost,
              ttl,
            ),
          ]
        : [take],
    );
    if (!result.results.length) throw failure;
    return { ...base, free_held: cost, paid_held: 0 };
  }
  const free = skipFree ? 0 : limit;
  const commands = [
    ...expire(db, user, now),
    sql(
      "INSERT INTO ip_windows VALUES(?,?,0) ON CONFLICT(ip_hash) DO UPDATE SET window_id=excluded.window_id,used=0 WHERE window_id<excluded.window_id",
      ip,
      w,
    ),
    sql(
      `INSERT INTO credit_holds SELECT ?,u.id,w.ip_hash,?,w.window_id,min(?,max(0,?-w.used)),max(0,?-max(0,?-w.used)),?,?
 FROM users u JOIN ip_windows w ON w.ip_hash=? WHERE u.id=? AND u.status='active' AND w.window_id=? AND max(0,?-w.used)+u.balance>=? RETURNING free_held,paid_held`,
      id,
      tool,
      cost,
      free,
      cost,
      free,
      ttl,
      open ? "open" : "ephemeral",
      ip,
      user,
      w,
      free,
      cost,
    ),
    sql(
      "UPDATE ip_windows SET used=used+h.free_held FROM credit_holds h WHERE h.id=? AND ip_windows.ip_hash=h.ip_hash AND h.free_held>0",
      id,
    ),
    sql(
      "UPDATE users SET balance=balance-h.paid_held FROM credit_holds h WHERE h.id=? AND users.id=h.user_id AND h.paid_held>0",
      id,
    ),
  ];
  if (!open) {
    if (!defer)
      commands.push(
        sql(
          "INSERT INTO credit_ledger SELECT h.id,u.id,-paid_held,balance,'tool',tool,NULL,? FROM users u JOIN credit_holds h ON u.id=h.user_id WHERE h.id=? AND paid_held>0",
          now,
          id,
        ),
      );
    commands.push(
      sql("DELETE FROM credit_holds WHERE id=? AND status='ephemeral'", id),
    );
  }
  const split = (await db.batch<Split>(commands))[4].results[0];
  if (!split) throw failure;
  return { ...base, ...split };
}
// Upgrade the same hold without releasing the guaranteed fallback budget to competing requests.
export async function skipFreePool(db: D1Database, h: Hold) {
  const sql = query(db),
    uid = h.actor.userId;
  if (!uid || !h.open || !h.free_held) return false;
  const [result] = await db.batch([
    sql(
      "UPDATE credit_holds SET paid_held=paid_held+free_held,free_held=0 WHERE id=? AND user_id=? AND status='open' AND free_held=? AND EXISTS(SELECT 1 FROM users WHERE id=? AND status='active' AND balance>=?) RETURNING id",
      h.id,
      uid,
      h.free_held,
      uid,
      h.free_held,
    ),
    sql(
      "UPDATE users SET balance=balance-? WHERE id=? AND changes()=1",
      h.free_held,
      uid,
    ),
    sql(
      "UPDATE ip_windows SET used=used-? WHERE ip_hash=? AND window_id=? AND changes()=1",
      h.free_held,
      h.actor.ipHash,
      h.window,
    ),
  ]);
  if (!result.results.length) return false;
  h.paid_held += h.free_held;
  h.free_held = 0;
  return true;
}
export async function settleHold(
  db: D1Database,
  h: Hold,
  actual: number,
  now = Date.now(),
) {
  const { id, free_held: free, paid_held: paid, actor, window: w } = h;
  if (!Number.isSafeInteger(actual) || actual < 0 || actual > free + paid)
    throw Error("Invalid settlement");
  const net = Math.max(0, actual - free),
    back = paid - net,
    unused = Math.max(0, free - actual),
    sql = query(db);
  if (!h.open) {
    if (actual === free + paid) return paid;
    const commands = [];
    if (unused && Math.floor(now / windowMs) === w)
      commands.push(
        sql(
          "UPDATE ip_windows SET used=used-? WHERE ip_hash=? AND window_id=?",
          unused,
          actor.ipHash,
          w,
        ),
      );
    if (back) {
      commands.push(
        sql(
          "UPDATE users SET balance=balance+? WHERE id=?",
          back,
          actor.userId,
        ),
      );
      if (!h.defer)
        commands.push(
          sql(
            "INSERT INTO credit_ledger SELECT ?,id,?,balance,'refund',?,NULL,? FROM users WHERE id=?",
            "refund:" + id,
            back,
            h.tool,
            now,
            actor.userId,
          ),
        );
    }
    if (commands.length) await db.batch(commands);
    return net;
  }
  const guard =
    " AND EXISTS(SELECT 1 FROM credit_holds WHERE id=? AND status='open')";
  const commands = [];
  if (back)
    commands.push(
      sql(
        "UPDATE users SET balance=balance+? WHERE id=?" + guard,
        back,
        actor.userId,
        id,
      ),
    );
  if (unused && Math.floor(now / windowMs) === w)
    commands.push(
      sql(
        "UPDATE ip_windows SET used=used-? WHERE ip_hash=? AND window_id=?" +
          guard,
        unused,
        actor.ipHash,
        w,
        id,
      ),
    );
  if (net && !h.defer)
    commands.push(
      sql(
        "INSERT INTO credit_ledger SELECT ?,id,?,balance,'tool',?,NULL,? FROM users WHERE id=?" +
          guard,
        id,
        -net,
        h.tool,
        now,
        actor.userId,
        id,
      ),
    );
  commands.push(
    sql(
      "UPDATE credit_holds SET status='settled' WHERE id=? AND status='open' RETURNING id",
      id,
    ),
  );
  return (await db.batch(commands)).at(-1)!.results.length ? net : 0;
}
export class Bill {
  paid = 0;
  free = 0;
  constructor(
    readonly db: D1Database,
    readonly actor: Actor,
    readonly config: Config,
    readonly nested = false,
  ) {}
  take(tool: string, n: number, open = false, skipFree = false) {
    return reserve(this.db, this.actor, tool, n, this.config.ipLimit, {
      open,
      skipFree,
      defer: this.nested,
    });
  }
  async finish(h: Hold, n: number) {
    const paid = await settleHold(this.db, h, n);
    this.free += Math.min(n, h.free_held);
    this.paid += paid;
  }
  async flush() {
    if (this.paid > 0)
      await query(this.db)(
        "INSERT INTO credit_ledger SELECT ?,id,?,balance,'sandbox','run_code',NULL,? FROM users WHERE id=?",
        crypto.randomUUID(),
        -this.paid,
        Date.now(),
        this.actor.userId,
      ).run();
  }
}
