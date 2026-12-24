import { media, type Config } from "../../shared/policy";
import type { Env } from "../env";
import { skipFreePool, type Bill, type Hold } from "./credits";

type Pool = "freeDaily" | "paidDaily";
type RequestSlot = {
  key: string;
  n: number;
  paid: boolean;
  batchEstimate?: number;
  batch?: boolean;
  leaseMs?: number;
  config: Config;
};
type Slot = { token: string; pool: Pool };
const day = 86400000;
const midnight = (time: number) => (Math.floor(time / day) + 1) * day;
type AsrBlock = { key: string; n: number };
const periods = (paid: boolean, now: number) => {
  const date = new Date(now);
  return paid
    ? ([{ pool: "paidDaily", expires: midnight(now) }] as const)
    : ([
        { pool: "freeDaily", expires: midnight(now) },
        {
          pool: "freeMonthly",
          expires: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
        },
      ] as const);
};
export class Inference {
  constructor(private store: DurableObjectStorage) {
    const sql = store.sql;
    for (const table of ["digest_cache", "transcript_cache"])
      sql.exec(
        "CREATE TABLE IF NOT EXISTS " +
          table +
          " (k TEXT PRIMARY KEY,data TEXT NOT NULL,expires INTEGER NOT NULL)",
      );
    for (const table of ["digest_cache", "transcript_cache"])
      sql.exec(
        "CREATE INDEX IF NOT EXISTS " +
          table +
          "_expiry ON " +
          table +
          "(expires)",
      );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS asr_usage (pool TEXT PRIMARY KEY,n INTEGER NOT NULL,expires INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS neurons (pool TEXT PRIMARY KEY,n INTEGER NOT NULL,expires INTEGER NOT NULL)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS jobs (k TEXT PRIMARY KEY,token TEXT UNIQUE,asr INTEGER,pool TEXT,n INTEGER,started INTEGER,expires INTEGER)",
    );
  }
  private used(pool: string, now: number) {
    return (
      this.store.sql
        .exec<{ n: number }>(
          "SELECT n FROM neurons WHERE pool=? AND expires>?",
          pool,
          now,
        )
        .toArray()[0]?.n ?? 0
    );
  }
  usage(now = Date.now()) {
    return {
      freeDaily: this.used("freeDaily", now),
      paidDaily: this.used("paidDaily", now),
    };
  }
  lookup(keys: string[], asr: boolean) {
    const table = asr ? "transcript_cache" : "digest_cache";
    return this.store.sql
      .exec<{ k: string; data: string; expires: number }>(
        `SELECT k,data,expires FROM ${table} WHERE expires>? AND k IN (${keys.map(() => "?").join(",")})`,
        Date.now(),
        ...keys,
      )
      .toArray()
      .map((r) => ({
        key: r.k,
        value: JSON.parse(r.data),
        expires: r.expires,
      }));
  }
  startAsr(blocks: AsrBlock[], paid: boolean, now = Date.now()) {
    return this.store.transactionSync(() => {
      const sql = this.store.sql;
      sql.exec("DELETE FROM jobs WHERE expires<=?", now);
      const hits = this.lookup(
        blocks.map((b) => b.key),
        true,
      );
      const missing = blocks.filter((b) => !hits.some((h) => h.key === b.key));
      if (!missing.length) return { hits, jobs: [] };
      if (sql.exec("SELECT 1 FROM jobs WHERE asr=1").toArray().length)
        return { busy: true };
      const total = missing.reduce((sum, b) => sum + b.n, 0);
      const counters = periods(paid, now).map(({ pool, expires }) => {
        const used =
          sql
            .exec<{ n: number }>(
              "SELECT n FROM asr_usage WHERE pool=? AND expires=?",
              pool,
              expires,
            )
            .toArray()[0]?.n ?? 0;
        return { pool, expires, n: used + total };
      });
      if (
        missing.some((b) => !Number.isSafeInteger(b.n) || b.n < 1) ||
        counters.some((c) => c.n > media.asr[c.pool])
      )
        return { denied: true };
      for (const c of counters)
        sql.exec(
          "INSERT OR REPLACE INTO asr_usage VALUES(?,?,?)",
          c.pool,
          c.n,
          c.expires,
        );
      const jobs = missing.map(({ key, n }) => {
        const token = crypto.randomUUID();
        sql.exec(
          "INSERT INTO jobs VALUES(?,?,?,?,?,?,?)",
          key,
          token,
          1,
          paid ? "paidDaily" : "freeDaily",
          n,
          now,
          now + 75000 * missing.length,
        );
        return { key, token };
      });
      return { hits, jobs };
    });
  }
  start(
    { key, n, paid, batchEstimate, batch, leaseMs, config: c }: RequestSlot,
    now = Date.now(),
  ) {
    return this.store.transactionSync(() => {
      const sql = this.store.sql;
      sql.exec("DELETE FROM jobs WHERE expires<=?", now);
      const [hit] = this.lookup([key], false);
      if (hit) return { hit };
      if (sql.exec("SELECT 1 FROM jobs WHERE k=?", key).toArray().length)
        return { busy: true };
      const pool: Pool = paid ? "paidDaily" : "freeDaily";
      const used = this.used(pool, now);
      // Check the batch before dispatch, but reserve only the current job.
      if (n < 1 || used + Math.max(n, batchEstimate ?? 0) > c[pool])
        return { denied: true };
      const token = crypto.randomUUID();
      const baseLease = batch ? 180000 : 30000;
      const lease = Math.min(180000, Math.max(baseLease, leaseMs ?? 0));
      sql.exec(
        "INSERT OR REPLACE INTO neurons VALUES(?,?,?)",
        pool,
        used + n,
        midnight(now),
      );
      sql.exec(
        "INSERT INTO jobs VALUES(?,?,?,?,?,?,?)",
        key,
        token,
        0,
        pool,
        n,
        now,
        now + lease,
      );
      return { token, pool };
    });
  }
  finish({
    token,
    sent,
    used,
    value,
  }: {
    token: string;
    sent: boolean;
    used?: number;
    value?: unknown;
  }) {
    return this.store.transactionSync(() => {
      const sql = this.store.sql,
        now = Date.now();
      const row = sql
        .exec<{
          k: string;
          asr: number;
          pool: string;
          n: number;
          started: number;
        }>("DELETE FROM jobs WHERE token=? RETURNING *", token)
        .toArray()[0];
      if (!row) return false;
      const kept = !sent
        ? 0
        : typeof used === "number" && Number.isFinite(used)
          ? Math.max(0, Math.min(row.n, Math.ceil(used)))
          : row.n;
      const refund = row.n - kept;
      if (row.asr) {
        if (!sent)
          for (const { pool, expires } of periods(
            row.pool === "paidDaily",
            row.started,
          )) {
            sql.exec(
              "UPDATE asr_usage SET n=MAX(0,n-?) WHERE pool=? AND expires=?",
              row.n,
              pool,
              expires,
            );
          }
      } else if (refund > 0) {
        sql.exec(
          "UPDATE neurons SET n=MAX(0, n-?) WHERE pool=? AND expires=?",
          refund,
          row.pool,
          midnight(row.started),
        );
      }
      if (sent && value) {
        const table = row.asr ? "transcript_cache" : "digest_cache";
        sql.exec(
          "DELETE FROM " +
            table +
            " WHERE rowid IN (SELECT rowid FROM " +
            table +
            " WHERE expires<=? LIMIT 32)",
          now,
        );
        sql.exec(
          "INSERT OR REPLACE INTO " + table + " VALUES(?,?,?)",
          row.k,
          JSON.stringify(value),
          now + (row.asr ? 1 : 30) * day,
        );
      }
      return true;
    });
  }
}
export async function ask<T>(env: Env, path: string, data: unknown) {
  const r = await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(
    "https://internal/" + path,
    { method: "POST", body: JSON.stringify(data) },
  );
  if (!r.ok) throw Error("Ledger unavailable");
  return r.json<T>();
}
export function lookup<T>(env: Env, keys: string[], asr = false) {
  return ask<{ key: string; value: T; expires: number }[]>(env, "lookup", {
    keys,
    asr,
  });
}
export class Meter {
  private hold?: Hold;
  private attempted = false;
  batchEstimate = 0;
  private staged: { token: string; value: object; used?: number }[] = [];
  finishResults: { token: string; ok: boolean }[] = [];
  stage(token: string, value: object, used?: number) {
    this.staged.push({ token, value, used });
  }
  private queue = Promise.resolve();
  constructor(
    private env: Env,
    readonly bill: Bill,
    private tool: string,
    private max: number,
  ) {}
  async reserve() {
    this.hold = await this.bill.take(this.tool, this.max, true);
  }
  async startAsr(blocks: AsrBlock[]) {
    const hold = this.hold;
    if (!hold) throw Error();
    const request = () =>
      ask<ReturnType<Inference["startAsr"]>>(this.env, "asr", {
        blocks,
        paid: hold.free_held === 0,
      });
    const result = await request();
    if (
      result.denied &&
      hold.free_held > 0 &&
      (await skipFreePool(this.bill.db, hold))
    )
      return request();
    return result;
  }
  async start(key: string, n: number, leaseMs?: number) {
    // Serialize slot admission, not inference: never switch funding after dispatch.
    const task = this.queue.then(async () => {
      if (!this.hold) return;
      const request = () =>
        ask<
          Partial<Slot> & {
            hit?: { value: any; expires?: number };
            denied?: boolean;
            busy?: boolean;
          }
        >(this.env, "start", {
          key,
          n,
          leaseMs,
          config: this.bill.config,
          batchEstimate: this.attempted ? 0 : this.batchEstimate,
          batch: !!this.batchEstimate,
          paid: this.hold!.free_held === 0,
        });
      let slot = await request();
      if (
        slot.denied &&
        !this.attempted &&
        this.hold.free_held > 0 &&
        (await skipFreePool(this.bill.db, this.hold))
      )
        slot = await request();
      if (slot.token) this.attempted = true;
      return slot;
    });
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  async settle(actual: number) {
    if (!this.hold) return;
    let publish = false;
    try {
      await this.bill.finish(this.hold, actual);
      publish = actual > 0 && !!this.hold.settled;
    } finally {
      const staged = this.staged;
      this.staged = [];
      const results = await Promise.allSettled(
        staged.map(async ({ token, value, used }) => {
          const ok = await ask<boolean>(this.env, "finish", {
            token,
            sent: true,
            used,
            value: publish ? value : undefined,
          });
          return { token, ok: ok === true };
        }),
      );
      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        this.finishResults.push(
          r.status === "fulfilled"
            ? r.value
            : { token: staged[i].token, ok: false },
        );
      }
    }
  }
}
