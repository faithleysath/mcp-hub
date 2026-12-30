import { z } from "zod";
import { freshnessSchema } from "../../../shared/contracts";

export type FreshnessTier = "F0" | "F1" | "F2" | "F3" | "F4" | "F5";

export const FRESHNESS_SECONDS = {
  year: 31_536_000,
  sevenDays: 604_800,
  day: 86_400,
  halfDay: 43_200,
  hour: 3_600,
  halfHour: 1_800,
  quarterHour: 900,
  tenMin: 600,
  fiveMin: 300,
  twoMin: 120,
} as const;

export const baseOutputShape = {
  freshness: freshnessSchema.describe("数据采集时间与缓存有效期"),
  source: z
    .enum(["local_d1", "local_r2", "local_mixed", "upstream"])
    .describe("数据来自本地存储或平台"),
  lane: z
    .enum(["public", "user", "local", "mixed"])
    .describe("本次读取所用的身份通道"),
  stale: z.boolean().describe("数据是否已超过有效期"),
  degraded: z.boolean().describe("是否因异常退回旧数据或部分结果"),
  message: z.string().nullable().describe("降级原因或操作提示"),
};

export const tomatoFreshnessSchema = freshnessSchema;
export type BaseMeta = z.infer<z.ZodObject<typeof baseOutputShape>>;

export function bookWindowSec(
  creationStatus: string | undefined,
  opts: { today?: boolean } = {},
): number {
  if (creationStatus === "completed") return FRESHNESS_SECONDS.sevenDays;
  if (creationStatus === "hiatus") return FRESHNESS_SECONDS.halfDay;
  if (opts.today || creationStatus === "updated_today")
    return FRESHNESS_SECONDS.quarterHour;
  return FRESHNESS_SECONDS.hour;
}

export function judgeFreshness(input: {
  fetchedAtMs: number;
  windowSec: number;
  nowMs: number;
  forceRefresh?: boolean;
  staleHint?: boolean;
}) {
  const ageSec = Math.max(
    0,
    Math.floor((input.nowMs - input.fetchedAtMs) / 1000),
  );
  const fresh =
    !input.forceRefresh &&
    !input.staleHint &&
    (input.windowSec <= 0 || ageSec <= input.windowSec);
  return { ageSec, fresh };
}
