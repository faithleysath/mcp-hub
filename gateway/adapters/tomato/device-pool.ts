import { TomatoError } from "../../../servers/tomato-novel/errors";

export type DeviceRow = {
  slot: number;
  status: string;
  cooldown_until: number;
};

export function usableDeviceSlots(
  rows: readonly DeviceRow[],
  slots: readonly number[],
  now: number,
): number[] {
  const cooling = new Set(
    rows
      .filter((row) => row.status === "cooldown" && row.cooldown_until > now)
      .map((row) => row.slot),
  );
  return slots.filter((slot) => !cooling.has(slot));
}

export function devicePoolCooldownError(
  rows: readonly Pick<DeviceRow, "cooldown_until">[],
  now: number,
): TomatoError {
  const untils = rows
    .map((row) => row.cooldown_until)
    .filter((until) => until > now);
  const next = untils.length ? Math.min(...untils) : 0;
  return new TomatoError("RATE_LIMITED", "Device pool cooling down", {
    retryable: true,
    retryAfterSec: next ? Math.max(1, Math.ceil((next - now) / 1000)) : 30,
  });
}
