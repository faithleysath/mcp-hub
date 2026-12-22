import { z } from "zod";
import { services, type ServiceSlug } from "./services.ts";
export const perimeter = { login: 60 };
export const codeMode = { calls: 6, parallel: 2 };
export const aiBudget = { public: 3000, guaranteed: 6000, extended: 50000 };
export const feedback = {
  minute: 2,
  web: 5,
  mcp: 2,
  issues: 10,
  mcpIssues: 3,
  cooldown: 60,
};
export const media = { bytes: 2 * 1024 ** 3, asr: { perMinute: 50 } };
export const mediaSummary = "香港媒体每日 2 GiB，UTC 零点重置。转写并发 1。";
export const protection: Record<ServiceSlug, string> = {
  "netease-music":
    "公开只读，单次上游请求最多 6 秒、4 MiB，工具总时限 10 秒、输出最多 32 KiB。",
  "tomato-novel": `正文等上游请求单实例串行，最多排队 8 个，含排队 27 秒，上游响应不超过 4 MiB。批量梗概每次最多 20 章，默认生成 3 章，最多 5 章，并发 2；设为 0 仅查缓存。额度不足时摘录首尾。`,
  bilibili:
    "香港出口并发 3，发起间隔至少 350 ms，每分钟最多 100 次，排队上限 16。部分成功结果缓存 30–60 秒，触发风控后冷却 5 分钟。" +
    mediaSummary,
};

const slugs = services.map((s) => s.slug);
export const expensiveTools = [
  "bili_transcript",
  "bili_frames",
  "bili_overview",
  "get_chapter_digest",
  "get_chapter_digests",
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
  overrides: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,79}$/), price),
  publicDaily: z.int().min(0).max(9000),
  publicHourly: z.int().min(0).max(9000),
  guaranteedDaily: z.int().min(0).max(9000),
  extendedDaily: z.int().min(0).max(100000),
  anonFreeAiEnabled: z.boolean(),
  services: z.partialRecord(z.enum(slugs), service),
});
export const settings = z.strictObject({
  ipLimit: configSchema.shape.ipLimit.default(150),
  prices: configSchema.shape.prices.default(defaults),
  overrides: configSchema.shape.overrides.default({}),
  publicDaily: configSchema.shape.publicDaily.default(aiBudget.public),
  publicHourly: configSchema.shape.publicHourly.default(400),
  guaranteedDaily: configSchema.shape.guaranteedDaily.default(
    aiBudget.guaranteed,
  ),
  extendedDaily: configSchema.shape.extendedDaily.default(aiBudget.extended),
  anonFreeAiEnabled: z.boolean().default(true),
  services: configSchema.shape.services.default({}),
});
export type Config = z.infer<typeof settings>;
export function originPrice(c: Config, slug: ServiceSlug, tool: string) {
  return (
    c.overrides[tool] ??
    (["list_read_apis", "resolve_link"].includes(tool)
      ? c.prices.hit
      : c.prices[slug])
  );
}
