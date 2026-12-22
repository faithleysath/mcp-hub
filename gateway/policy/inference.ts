import type { Config } from "../../shared/policy";
import type { Env } from "../env";
import { skipFreePool, type Bill, type Hold } from "./credits";

type Pool = "publicDaily" | "guaranteedDaily" | "extendedDaily";
type RequestSlot = {
  key: string;
  asr: boolean;
  n: number;
  paid: boolean;
  batchEstimate?: number;
  batch?: boolean;
  config: Config;
};
type Slot = { token: string; pool: Pool };
const day = 86400000,
  hour = 3600000;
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
    return Object.fromEntries(
      ["publicDaily", "publicHourly", "guaranteedDaily", "extendedDaily"].map(
        (p) => [p, this.used(p, now)],
      ),
    );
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
  start(
    { key, asr, n, paid, batchEstimate, batch, config: c }: RequestSlot,
    now = Date.now(),
  ) {
    return this.store.transactionSync(() => {
      const sql = this.store.sql;
      sql.exec("DELETE FROM jobs WHERE expires<=?", now);
      const [hit] = this.lookup([key], asr);
      if (hit) return { hit };
      if (
        sql
          .exec(
            "SELECT 1 FROM jobs WHERE k=? OR (asr=1 AND ?=1)",
            key,
            Number(asr),
          )
          .toArray().length
      )
        return { busy: true };
      const u = this.usage(now);
      const pool: Pool = paid
        ? u.guaranteedDaily + n <= c.guaranteedDaily
          ? "guaranteedDaily"
          : "extendedDaily"
        : "publicDaily";
      if (
        n < 1 ||
        u[pool] + n > c[pool] ||
        (!paid &&
          (u.publicHourly + n > c.publicHourly ||
            !c.anonFreeAiEnabled ||
            u.publicDaily >= c.publicDaily * 0.6 ||
            u.publicHourly >= c.publicHourly * 0.6))
      )
        return { denied: true };
      // Choose one funding source before dispatch; charge Neurons only for individual jobs.
      if (
        !paid &&
        batchEstimate &&
        batchEstimate > n &&
        (u.publicDaily + batchEstimate > c.publicDaily * 0.6 ||
          u.publicHourly + batchEstimate > c.publicHourly * 0.6)
      )
        return { switchPool: true };
      const token = crypto.randomUUID();
      for (const p of pool === "publicDaily"
        ? [pool, "publicHourly"]
        : [pool]) {
        const period = p === "publicHourly" ? hour : day;
        sql.exec(
          "INSERT OR REPLACE INTO neurons VALUES(?,?,?)",
          p,
          u[p] + n,
          (Math.floor(now / period) + 1) * period,
        );
      }
      sql.exec(
        "INSERT INTO jobs VALUES(?,?,?,?,?,?,?)",
        key,
        token,
        Number(asr),
        pool,
        n,
        now,
        now + (asr ? 75000 : batch ? 180000 : 30000),
      );
      return { token, pool };
    });
  }
  finish({
    token,
    sent,
    value,
  }: {
    token: string;
    sent: boolean;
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
      if (!sent) {
        for (const p of row.pool === "publicDaily"
          ? [row.pool, "publicHourly"]
          : [row.pool]) {
          const period = p === "publicHourly" ? hour : day;
          sql.exec(
            "UPDATE neurons SET n=n-? WHERE pool=? AND expires=?",
            row.n,
            p,
            (Math.floor(row.started / period) + 1) * period,
          );
        }
      } else if (value) {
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
  private staged: { token: string; value: object }[] = [];
  stage(token: string, value: object) {
    this.staged.push({ token, value });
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
  async start(key: string, n: number, asr = false) {
    // Serialize slot admission, not inference: never switch funding after dispatch.
    const task = this.queue.then(async () => {
      if (!this.hold) return;
      const request = (estimate = this.attempted ? 0 : this.batchEstimate) =>
        ask<
          Partial<Slot> & {
            hit?: { value: any };
            denied?: boolean;
            switchPool?: boolean;
            busy?: boolean;
          }
        >(this.env, "start", {
          key,
          n,
          asr,
          config: this.bill.config,
          batchEstimate: estimate,
          batch: !!this.batchEstimate,
          paid: !this.hold!.free_held,
        });
      let slot = await request();
      if (
        (slot.denied || slot.switchPool) &&
        !this.attempted &&
        this.hold.free_held &&
        this.bill.actor.userId
      ) {
        if (await skipFreePool(this.bill.db, this.hold)) slot = await request();
      }
      if (slot.switchPool) slot = await request(0);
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
      await Promise.allSettled(
        this.staged.map(({ token, value }) =>
          ask(this.env, "finish", {
            token,
            sent: true,
            value: publish ? value : undefined,
          }),
        ),
      );
    }
  }
}
