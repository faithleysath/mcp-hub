import { TomatoError } from "../errors";
export type JsonRecord = Record<string, unknown>;

export function isDecimalId(v: unknown): v is string | number {
  return typeof v === "string"
    ? /^\d{1,24}$/.test(v)
    : typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
export function isOptText(v: unknown): v is string | null | undefined {
  return v == null || typeof v === "string";
}
export function requireJson(
  r: { status: number; json: unknown },
  trace: string[],
) {
  if (r.status !== 200 || r.json == null)
    throw new TomatoError("REQUEST_FAILED", "Upstream HTTP or JSON failure", {
      trace,
      httpStatus: r.status,
      retryable: true,
    });
  return r.json;
}
export function invalidShape(trace: string[]): never {
  throw new TomatoError("REQUEST_FAILED", "Incompatible upstream shape", {
    trace,
  });
}

export function expectTomatoOk(
  json: unknown,
  trace: string[],
  allowStringZero = false,
) {
  if (!isRecord(json)) invalidShape(trace);
  const { code } = json;
  if (typeof code === "number" && Number.isSafeInteger(code) && code !== 0)
    throw new TomatoError(
      code === 110001 ? "RATE_LIMITED" : "REQUEST_FAILED",
      "Upstream rejected request",
      { trace, upstreamCode: code, retryable: code === 110001 },
    );
  if (code !== 0 && !(allowStringZero && code === "0")) invalidShape(trace);
  return json;
}
export function isRecord(v: unknown): v is JsonRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function asRecord(v: unknown): JsonRecord {
  return isRecord(v) ? v : {};
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function optRecord(v: unknown): JsonRecord | undefined {
  return isRecord(v) ? v : undefined;
}

export function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

export function optStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function optNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function bool(v: unknown, fallback = false): boolean {
  return typeof v === "boolean" ? v : fallback;
}

export function dig(v: unknown, ...keys: string[]): unknown {
  let current: unknown = v;
  for (const key of keys) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}
