import { z } from "zod";

export const freshnessSchema = z.strictObject({
  cached: z.boolean().describe("本次是否复用了缓存"),
  age_sec: z.int().min(0).describe("距采集的秒数"),
  ttl_sec: z.int().min(0).describe("采集后可复用的秒数"),
  fetched_at: z.string().describe("采集时刻，ISO格式"),
});

export type Freshness = z.infer<typeof freshnessSchema>;

export function makeFreshness(
  ttlSec: number,
  cached = false,
  fetchedAt = new Date().toISOString(),
  nowMs = Date.now(),
): Freshness {
  const parsed = Date.parse(fetchedAt);
  const age = Number.isFinite(parsed)
    ? Math.max(0, Math.floor((nowMs - parsed) / 1000))
    : 0;
  return {
    cached,
    age_sec: age,
    ttl_sec: Math.max(0, Math.trunc(ttlSec)),
    fetched_at: Number.isFinite(parsed)
      ? new Date(parsed).toISOString()
      : new Date(nowMs).toISOString(),
  };
}

export const resourceIdPattern = /^\d{1,24}$/;
export const resourceId = z.union([
  z.string().regex(resourceIdPattern),
  z.int().nonnegative(),
]);
export function encodeCursor(data: object) {
  return btoa(encodeURIComponent(JSON.stringify(data)));
}
export function decodeCursor<T extends z.ZodType>(
  token: string,
  schema: T,
): z.output<T> {
  return schema.parse(JSON.parse(decodeURIComponent(atob(token))));
}
