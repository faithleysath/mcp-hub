import { describe, expect, it } from "vitest";
import { LaneScheduler } from "../../gateway/adapters/tomato/lane-scheduler";
import {
  devicePoolCooldownError,
  usableDeviceSlots,
} from "../../gateway/adapters/tomato/device-pool";
import { runSingleflight } from "../../servers/tomato-novel/freshness/coordinator";
import { invokeRuntimeMethod } from "../../gateway/adapters/tomato/rpc-types";

describe("tomato deterministic concurrency models", () => {
  it.each([
    ...["__proto__", "constructor", "toString", undefined, "other"].map(
      (target) => ({ target, method: "constructor", args: [] }),
    ),
    ...["pub", "usr"].flatMap((target) =>
      ["__proto__", "constructor", "toString"].map((method) => ({
        target,
        method,
        args: [],
      })),
    ),
    { target: "pub", method: "shelfList", args: [] },
    { target: "usr", method: "search", args: [] },
    { target: "pub", method: ["search"], args: [] },
    { target: "pub", method: "search", args: {} },
  ])("rejects invalid RPC request %j without retry", async (req) => {
    await expect(invokeRuntimeMethod({} as never, req)).resolves.toMatchObject({
      ok: false,
      code: "INVALID_ARGUMENTS",
      retryable: false,
    });
  });

  it.each([
    ["pub", "search"],
    ["usr", "shelfList"],
  ] as const)("dispatches %s.%s with its arguments", async (target, method) => {
    const engine = { [target]: { [method]: async (value: string) => value } };
    await expect(
      invokeRuntimeMethod(engine as never, { target, method, args: ["ok"] }),
    ).resolves.toEqual({ ok: true, value: "ok" });
  });

  it("releases an exclusive slot before delivering a synchronous failure or success", async () => {
    const lane = new LaneScheduler({ queueLimit: 1 });
    await expect(
      lane.run(
        () => {
          throw new Error("sync");
        },
        { exclusive: true },
      ),
    ).rejects.toThrow("sync");
    expect(lane.snapshot).toEqual({ active: 0, exclusive: false, queued: 0 });
    expect(await lane.run(async () => 1)).toBe(1);
    expect(await lane.run(async () => 2)).toBe(2);
  });
  it("keeps singleflight cancellation isolated and aborts the final waiter", async () => {
    for (let round = 0; round < 1_000; round++) {
      const db = {} as D1Database;
      const upstream = new Promise<void>(() => undefined);
      let signal: AbortSignal | undefined;
      const first = new AbortController();
      const second = new AbortController();
      const fetcher = (incoming: AbortSignal) => {
        signal = incoming;
        return upstream.then(() => round);
      };
      const a = runSingleflight(db, "key", fetcher, first.signal).catch(
        () => -1,
      );
      const b = runSingleflight(db, "key", fetcher, second.signal).catch(
        () => -1,
      );
      await Promise.resolve();
      first.abort();
      expect(signal?.aborted ?? false).toBe(false);
      second.abort();
      expect(signal?.aborted ?? false).toBe(true);
      expect(await Promise.all([a, b])).toEqual([-1, -1]);
    }
  });

  it("enforces lane limits, cancellation progress, and cooldown selection", async () => {
    for (let round = 0; round < 1_000; round++) {
      let now = 0;
      const scheduler = new LaneScheduler({
        now: () => now,
        maxConcurrency: 1,
        queueLimit: 16,
      });
      let release!: () => void;
      const blocker = new Promise<void>((resolve) => {
        release = resolve;
      });
      const running = scheduler.run(() => blocker);
      const cancelled = new AbortController();
      const skipped = scheduler.run(async () => 2, {
        signal: cancelled.signal,
      });
      cancelled.abort();
      expect(scheduler.snapshot.active).toBe(1);
      release();
      await running;
      await expect(skipped).rejects.toMatchObject({ code: "INTERRUPTED" });
      expect(scheduler.snapshot.active).toBe(0);
      const rows = [
        { slot: 0, status: "cooldown", cooldown_until: now + 10 },
        { slot: 1, status: "active", cooldown_until: 0 },
      ];
      expect(usableDeviceSlots(rows, [0, 1], now)).toEqual([1]);
      expect(usableDeviceSlots(rows, [0, 1], now + 10)).toEqual([0, 1]);
      expect(
        devicePoolCooldownError([{ cooldown_until: now + 2_000 }], now).opts
          .retryAfterSec,
      ).toBe(2);
      now += round % 2;
    }
  });
});
