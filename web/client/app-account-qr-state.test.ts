import { describe, expect, it } from "vitest";
import { initialQrState, reduceQr, type QrEvent } from "./app-account-qr-state";

const started = (epoch: number, attemptId = "a"): QrEvent => ({
  type: "started",
  epoch,
  attemptId,
  expiresAt: 10_000,
  pollMs: 100,
  matrix: [[true]],
});

it("drops an old epoch and attempt after closing a QR flow", () => {
  let state = reduceQr(initialQrState(), { type: "start", epoch: 1 });
  state = reduceQr(state, started(1));
  state = reduceQr(state, { type: "close", epoch: 1 });
  const closed = state;
  for (const event of [
    { type: "poll_connected", epoch: 1, attemptId: "a" },
    { type: "poll_scanned", epoch: 1, attemptId: "a" },
    { type: "poll_failed", epoch: 1, attemptId: "a" },
  ] as const)
    expect(reduceQr(state, event)).toEqual(closed);
});

describe("deterministic QR interleavings", () => {
  it("never resurrects a cancelled attempt", () => {
    let seed = 0x9e3779b9;
    const next = () => {
      seed = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b);
      return (seed >>> 0) / 0x1_0000_0000;
    };
    for (let round = 0; round < 1_000; round++) {
      const epoch = round + 1;
      let state = reduceQr(initialQrState(), { type: "start", epoch });
      state = reduceQr(state, started(epoch, `attempt-${round}`));
      const event = next() < 0.5 ? "disconnect" : "close";
      state = reduceQr(state, { type: event, epoch });
      const after = state;
      const late: QrEvent =
        next() < 0.5
          ? { type: "poll_connected", epoch, attemptId: `attempt-${round}` }
          : { type: "poll_failed", epoch, attemptId: `attempt-${round}` };
      expect(reduceQr(state, late)).toEqual(after);
      expect(after.kind).toBe("idle");
    }
  });
});
