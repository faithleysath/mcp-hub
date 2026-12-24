import { z } from "zod";
import { services, type ServiceSlug } from "./services.ts";
import { TOMATO_LOCAL_TOOLS, TOMATO_PUBLIC_TOOLS } from "./tomato.ts";
export const perimeter = { login: 60 };
export const codeMode = { calls: 16, parallel: 4 };
export const aiBudget = { free: 9000, paid: 50000 };
export const feedback = {
  minute: 2,
  daily: 10,
  issues: 50,
  cooldown: 15,
};
export const media = {
  bytes: 100 * 1024 ** 3,
  asr: { freeDaily: 2160, freeMonthly: 64800, paidDaily: 7200 },
};
export const mediaSummary = "香港媒体每日 100 GiB，UTC 零点重置。转写并发 1。";
export const protection: Record<ServiceSlug, string> = {
  "netease-music":
    "公开只读，单次上游请求最多 6 秒、4 MiB，工具总时限 10 秒、输出最多 48 KiB。",
  "tomato-novel":
    "免签公开接口直连（单请求 6 秒、工具总时限 10 秒、4 MiB）；正文/目录等 WASM 请求单实例串行，最多排队 8 个，含排队 27 秒；单次输出上限 48 KiB UTF-8。AI 梗概 16,000 字内直出全章，超长章分段合并仍按 1 章计费，批量最多 20 章（默认生成 3 章，上限 5 章，单章失败隔离不扣费）。",
  bilibili:
    "香港出口并发 3，发起间隔至少 350 ms，每分钟最多 100 次，排队上限 16。按工具缓存有效结果，触发风控后冷却 5 分钟。" +
    mediaSummary,
};

const slugs = services.map((s) => s.slug);
export const expensiveTools = [
  "bilibili.get_transcript",
  "bilibili.get_frames",
  "bilibili.get_overview",
  "tomato-novel.get_chapter_digest",
  "tomato-novel.get_chapter_digests",
];
const service = z.strictObject({
  enabled: z.boolean(),
  maintenanceMessage: z.string().max(240).optional(),
});
const price = z.int().min(1).max(10000);
export const defaults = {
  hit: 1,
  "netease-music": 5,
  "tomato-novel": 10,
  bilibili: 15,
  overviewHit: 5,
  overview: 50,
  frames: 80,
  preview: 20,
  subtitle: 15,
  asrHit: 5,
  asrBase: 10,
  minute: 100,
  digest: 5,
  chapter: 100,
  run_code: 10,
};
export const configSchema = z.strictObject({
  ipLimit: z.int().min(0).max(1000000),
  prices: z.record(
    z.enum(Object.keys(defaults) as (keyof typeof defaults)[]),
    price,
  ),
  overrides: z.record(
    z.string().regex(/^[a-z-]+\.[a-z][a-z0-9_]{0,79}$/),
    price,
  ),
  freeDaily: z.int().min(0).max(aiBudget.free),
  paidDaily: z.int().min(0).max(aiBudget.paid),
  services: z.partialRecord(z.enum(slugs), service),
});
export const settings = z.strictObject({
  ipLimit: configSchema.shape.ipLimit.default(500),
  prices: configSchema.shape.prices.default(defaults),
  overrides: configSchema.shape.overrides.default({}),
  freeDaily: configSchema.shape.freeDaily.default(aiBudget.free),
  paidDaily: configSchema.shape.paidDaily.default(aiBudget.paid),
  services: configSchema.shape.services.default({}),
});
export type Config = z.infer<typeof settings>;
export const NETEASE_LOCAL_TOOLS: readonly string[] = [
  "netease-music.list_read_apis",
  "netease-music.resolve_link",
];
export const BILIBILI_LOCAL_TOOLS: readonly string[] = [
  "bilibili.resolve_link",
];
export function originPrice(c: Config, slug: ServiceSlug, tool: string) {
  if (c.overrides[slug + "." + tool] !== undefined)
    return c.overrides[slug + "." + tool];
  if (slug === "bilibili" && BILIBILI_LOCAL_TOOLS.includes(slug + "." + tool))
    return c.prices.hit;
  if (slug === "tomato-novel") {
    if (TOMATO_LOCAL_TOOLS.includes(slug + "." + tool)) return c.prices.hit;
    if (TOMATO_PUBLIC_TOOLS.includes(slug + "." + tool))
      return c.prices["netease-music"];
  }
  if (
    slug === "netease-music" &&
    NETEASE_LOCAL_TOOLS.includes(slug + "." + tool)
  ) {
    return c.prices.hit;
  }
  return c.prices[slug];
}
