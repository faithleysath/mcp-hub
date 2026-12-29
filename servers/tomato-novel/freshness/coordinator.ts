import { createHash } from "node:crypto";
import { makeFreshness } from "../../../shared/contracts";
import { TomatoError } from "../errors";
import type { BaseMeta, FreshnessTier } from "./matrix";
import { judgeFreshness } from "./matrix";

export type SnapshotMeta = BaseMeta & {
  source: "local_d1" | "upstream";
  refreshAttempted: boolean;
  refreshErrorCode: string | null;
  trace: string[];
};

type FlightEntry<T> = {
  promise: Promise<T>;
  waiters: number;
  controller: AbortController;
};

const inFlightByDb = new WeakMap<
  D1Database,
  Map<string, FlightEntry<unknown>>
>();

function flightMap(db: D1Database): Map<string, FlightEntry<unknown>> {
  let map = inFlightByDb.get(db);
  if (!map) {
    map = new Map();
    inFlightByDb.set(db, map);
  }
  return map;
}

// Coalesce concurrent identical read-only refreshes per db instance with per-waiter cancellation isolation.
export function runSingleflight<T>(
  db: D1Database,
  key: string,
  fn: (signal: AbortSignal) => Promise<T>,
  waiterSignal?: AbortSignal,
): Promise<T> {
  if (waiterSignal?.aborted)
    return Promise.reject(new TomatoError("INTERRUPTED", "Cancelled"));
  const inFlight = flightMap(db);
  let flight = inFlight.get(key) as FlightEntry<T> | undefined;
  if (!flight) {
    const controller = new AbortController();
    const created: FlightEntry<T> = {
      promise: Promise.resolve(undefined as T),
      waiters: 0,
      controller,
    };
    const promise = Promise.resolve()
      .then(() => fn(controller.signal))
      .finally(() => {
        if (inFlight.get(key) === created) inFlight.delete(key);
      });
    // Prevent unhandledRejection if every waiter cancels before settlement.
    promise.catch(() => {});
    created.promise = promise;
    flight = created;
    inFlight.set(key, created as FlightEntry<unknown>);
  }
  const active = flight;
  active.waiters++;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      active.waiters--;
      if (active.waiters <= 0) {
        if (inFlight.get(key) === active) inFlight.delete(key);
        active.controller.abort();
      }
      reject(new TomatoError("INTERRUPTED", "Cancelled"));
    };
    waiterSignal?.addEventListener("abort", onAbort, { once: true });
    active.promise.then(
      (value) => {
        waiterSignal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        active.waiters--;
        resolve(value);
      },
      (err) => {
        waiterSignal?.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        active.waiters--;
        reject(err);
      },
    );
  });
}

export function snapshotKey(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function messageForError(code: string): string {
  switch (code) {
    case "RATE_LIMITED":
      return "Upstream rate limited the refresh; serving stored snapshot";
    case "TIMEOUT":
      return "Upstream refresh timed out; serving stored snapshot";
    case "TOOL_NOT_ALLOWED":
      return "Account session needs reconnect; serving local snapshot";
    default:
      return "Upstream refresh failed; serving stored snapshot";
  }
}

export async function readWithSnapshot<T>(opts: {
  db: D1Database;
  lane: "public" | "user";
  accountScope?: string;
  apiId: string;
  entityId?: string;
  params: unknown;
  tier: FreshnessTier;
  windowSec: number;
  forceRefresh?: boolean;
  now: number;
  nowFn?: () => number;
  signal?: AbortSignal;
  fetcher: (signal: AbortSignal) => Promise<{
    value: T;
    meaningful: boolean;
    trace?: string[];
    lane?: "public" | "user";
  }>;
  isMeaningful?: (v: T) => boolean;
}): Promise<{ value: T; meta: SnapshotMeta }> {
  const accountScope =
    opts.lane === "user" ? (opts.accountScope ?? "bound") : "";
  const cacheKey = `${opts.lane}:${opts.apiId}:${accountScope}:${opts.entityId ?? ""}:${snapshotKey(opts.params)}`;
  const row = await opts.db
    .prepare(
      "SELECT payload_json, stale_hint, fetched_at, lane FROM tomato_snapshots WHERE cache_key = ? AND lane = ?",
    )
    .bind(cacheKey, opts.lane)
    .first<{
      payload_json: string;
      stale_hint: number;
      fetched_at: number;
      lane: string;
    }>();

  const fetchedMs = row?.fetched_at ?? opts.now;
  const { ageSec, fresh } = judgeFreshness({
    fetchedAtMs: fetchedMs,
    windowSec: opts.windowSec,
    nowMs: opts.now,
    forceRefresh: Boolean(opts.forceRefresh),
    staleHint: Boolean(row?.stale_hint),
  });

  const localMeta = (
    stale: boolean,
    degraded: boolean,
    message: string | null,
    refreshAttempted: boolean,
    refreshErrorCode: string | null,
    trace: string[] = [],
  ): SnapshotMeta => ({
    freshness: {
      ...makeFreshness(
        opts.windowSec,
        true,
        new Date(fetchedMs).toISOString(),
        opts.now,
      ),
      age_sec: ageSec,
    },
    source: "local_d1",
    lane: "local",
    stale,
    degraded,
    message,
    refreshAttempted,
    refreshErrorCode,
    trace,
  });

  if (row && fresh) {
    const value = JSON.parse(row.payload_json) as T;
    return {
      value,
      meta: localMeta(
        opts.windowSec > 0 && ageSec > opts.windowSec,
        false,
        null,
        false,
        null,
      ),
    };
  }

  try {
    const outcome = await runSingleflight(
      opts.db,
      cacheKey,
      async (flightSignal) => {
        if (flightSignal.aborted)
          throw new TomatoError("INTERRUPTED", "Cancelled");
        const freshResult = await opts.fetcher(flightSignal);
        if (flightSignal.aborted)
          throw new TomatoError("INTERRUPTED", "Cancelled");
        const fetchedAtMs = opts.nowFn ? opts.nowFn() : opts.now;
        const meaningful =
          freshResult.meaningful &&
          (opts.isMeaningful ? opts.isMeaningful(freshResult.value) : true);
        if (meaningful) {
          if (flightSignal.aborted)
            throw new TomatoError("INTERRUPTED", "Cancelled");
          await opts.db
            .prepare(
              "INSERT INTO tomato_snapshots (cache_key, lane, account_scope, api_id, tier, entity_id, payload_json, stale_hint, fetched_at) VALUES (?,?,?,?,?,?,?,0,?) ON CONFLICT(cache_key) DO UPDATE SET payload_json=excluded.payload_json, stale_hint=0, fetched_at=excluded.fetched_at",
            )
            .bind(
              cacheKey,
              opts.lane,
              accountScope,
              opts.apiId,
              opts.tier,
              opts.entityId ?? "",
              JSON.stringify(freshResult.value),
              fetchedAtMs,
            )
            .run();
        }
        return { freshResult, meaningful, fetchedAtMs };
      },
      opts.signal,
    );
    const { freshResult, meaningful, fetchedAtMs } = outcome;
    if (meaningful) {
      return {
        value: freshResult.value,
        meta: {
          freshness: makeFreshness(
            opts.windowSec,
            false,
            new Date(fetchedAtMs).toISOString(),
            fetchedAtMs,
          ),
          source: "upstream",
          lane: freshResult.lane ?? opts.lane,
          stale: false,
          degraded: false,
          message:
            freshResult.lane && freshResult.lane !== opts.lane
              ? "Served from a fallback upstream channel"
              : null,
          refreshAttempted: true,
          refreshErrorCode: null,
          trace: freshResult.trace ?? [],
        },
      };
    }
    if (row)
      return {
        value: JSON.parse(row.payload_json) as T,
        meta: localMeta(
          true,
          true,
          "Upstream returned an empty payload; preserved last valid snapshot",
          true,
          "UPSTREAM_EMPTY",
          freshResult.trace ?? [],
        ),
      };
    return {
      value: freshResult.value,
      meta: {
        freshness: makeFreshness(
          opts.windowSec,
          false,
          new Date(fetchedAtMs).toISOString(),
          fetchedAtMs,
        ),
        source: "upstream",
        lane: opts.lane,
        stale: false,
        degraded: true,
        message: "Upstream returned an empty result",
        refreshAttempted: true,
        refreshErrorCode: "UPSTREAM_EMPTY",
        trace: freshResult.trace ?? [],
      },
    };
  } catch (e) {
    if (
      e instanceof TomatoError &&
      e.code === "INTERRUPTED" &&
      opts.signal?.aborted
    )
      throw e;
    const err =
      e instanceof TomatoError
        ? e
        : new TomatoError("REQUEST_FAILED", "Refresh failed", {
            trace: [`${opts.apiId}:LOCAL_ERROR`],
          });
    // Never mask a required user login failure with a cached personal snapshot.
    if (err.code === "TOOL_NOT_ALLOWED") throw err;
    if (row)
      return {
        value: JSON.parse(row.payload_json) as T,
        meta: localMeta(true, true, messageForError(err.code), true, err.code, [
          ...(err.opts.trace ?? []),
        ]),
      };
    throw err;
  }
}
