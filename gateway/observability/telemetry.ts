import { collectDrift, type Drift } from "../../shared/drift";
import type { Env } from "../env";
export const flags = { swallowed: 1, retry: 2, limit: 4, degraded: 8 };
export const deliveries = new WeakMap<Response, Telemetry>();
export class Telemetry {
  details: Record<string, unknown> & {
    drift?: Drift[];
    resources?: {
      r2_ops: number;
      class_a: number;
      class_b: number;
      delete: number;
      read_bytes: number;
      write_bytes: number;
      failed: number;
      ai_tokens?: number;
    };
  } = {};
  readonly observe = collectDrift(this.details);
  spans: {
    stage: string;
    offset_ms: number;
    duration_ms: number;
    pacing_ms?: number;
    memory_hit?: boolean;
  }[] = [];
  read = 0;
  written = 0;
  flags = 0;
  stage = "request";
  upstreamHash?: string;
  status?: number;
  code?: string;
  discovery?: unknown;
  logs?: string[];
  applied = false;
  uncertain = false;
  overflowOriginal?: { bytes: number; head: string; tail: string };
  write = false;
  executed = false;
  noWrite = false;
  deliveryFailed = false;
  overflow: string[] = [];
  constructor(
    readonly issued = new Set<string>(),
    readonly started = Date.now(),
  ) {}
  span(stage: string, start: number) {
    this.spans.push({
      stage,
      offset_ms: start - this.started,
      duration_ms: Date.now() - start,
    });
  }
  async timed<T>(stage: string, fn: () => Promise<T>) {
    const start = Date.now();
    try {
      return await fn();
    } catch (err) {
      this.stage = stage;
      throw err;
    } finally {
      this.span(stage, start);
    }
  }
  outcome(failed: boolean) {
    return {
      execution_status: this.executed || !failed ? "ok" : "failed",
      delivery_status: this.deliveryFailed
        ? "failed"
        : this.overflow.length
          ? "overflow"
          : failed
            ? "error"
            : "ok",
      write_effect:
        !this.write || this.noWrite
          ? "none"
          : this.uncertain
            ? "unknown"
            : this.applied || this.executed || !failed
              ? "applied"
              : "unknown",
    };
  }
}
export function traced(env: Env, trace: NonNullable<Env["trace"]>) {
  const t = trace.telemetry;
  const result = { ...env, trace };
  if (!t) return result;
  function count(meta?: D1Meta) {
    t!.read += meta?.rows_read ?? 0;
    t!.written += meta?.rows_written ?? 0;
  }
  for (const name of ["DB", "TOMATO_DB", "NETEASE_DB"] as const) {
    const db = env[name];
    if (!db) continue;
    const native = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
    function wrap(s: D1PreparedStatement): D1PreparedStatement {
      const proxy = new Proxy(s, {
        get(target, key) {
          if (key === "bind")
            return (...args: unknown[]) => wrap(target.bind(...args));
          if (key === "all" || key === "run")
            return () =>
              t!.timed("d1." + name, async () => {
                const r = await target[key]();
                count(r.meta);
                return r;
              });
          if (key === "first" && typeof target.raw === "function")
            return (col?: string) =>
              t!.timed("d1." + name, async () => {
                const r = await target.all();
                count(r.meta);
                const row = r.results[0];
                if (!row) return null;
                if (col === undefined) return row;
                if (!Object.hasOwn(row, col)) throw Error("Missing column");
                return row[col];
              });
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      native.set(proxy, s);
      return proxy;
    }
    result[name] = new Proxy(db, {
      get(target, key) {
        if (key === "prepare")
          return (query: string) => wrap(target.prepare(query));
        if (key === "batch")
          return (stmts: D1PreparedStatement[]) =>
            t!.timed("d1.batch", async () => {
              const rows = await target.batch(
                stmts.map((s) => native.get(s) ?? s),
              );
              for (const row of rows) count(row.meta);
              return rows;
            });
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  return result;
}
