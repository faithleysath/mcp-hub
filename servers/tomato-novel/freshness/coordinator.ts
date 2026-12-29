import { createHash } from "node:crypto";
import { makeFreshness } from "../../../shared/contracts";
import { TomatoError } from "../errors";
import type { BaseMeta, FreshnessTier } from "./matrix";
import { judgeFreshness } from "./matrix";

export type SnapshotMeta = BaseMeta & {
  refreshAttempted: boolean;
  refreshErrorCode: string | null;
  trace: string[];
};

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
  fetcher: () => Promise<{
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
    const freshResult = await opts.fetcher();
    const meaningful =
      freshResult.meaningful &&
      (opts.isMeaningful ? opts.isMeaningful(freshResult.value) : true);
    if (meaningful) {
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
          opts.now,
        )
        .run();
      return {
        value: freshResult.value,
        meta: {
          freshness: makeFreshness(
            opts.windowSec,
            false,
            new Date(opts.now).toISOString(),
            opts.now,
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
          new Date(opts.now).toISOString(),
          opts.now,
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
