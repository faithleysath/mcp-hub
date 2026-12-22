import { z } from "zod";
import { services, type ServiceSlug } from "./services.ts";
export const perimeter = { login: 60 };
export const highCostDefault = { minute: 10, burst: 3 };
export const tiers = { global: { minute: 600, burst: 120 } };
export const codeMode = {
  minute: 10,
  ip: 100,
  total: 1000,
  calls: 6,
  parallel: 2,
};
export const aiBudget = { total: 9000, review: 3000 };
export const digestLimits = { ip: 10, neurons: 1500 };
export const feedback = {
  minute: 2,
  web: 5,
  mcp: 2,
  ai: 50,
  issues: 10,
  mcpIssues: 3,
  cooldown: 60,
};
export const media = {
  overview: { minute: 3, ip: 30, total: 300 },
  frames: { ip: 5, total: 50 },
  asr: {
    ip: 20,
    video: 30,
    total: 120,
    neurons: 6000,
    reserved: aiBudget.review,
    perMinute: 50,
  },
  bytes: 2 * 1024 ** 3,
};
export const mediaSummary = `导览每 IP ${media.overview.minute} 次/分、${media.overview.ip} 次/日，全站 ${media.overview.total} 次/日；截帧每 IP ${media.frames.ip} 次/日，全站 ${media.frames.total} 次/日；转写按整分钟分块，每日每 IP ${media.asr.ip} 分钟、每视频 ${media.asr.video} 分钟、全站 ${media.asr.total} 分钟（${media.asr.neurons} Neurons）。香港媒体每日 ${media.bytes / 1024 ** 3} GiB，UTC 零点重置。`;
export const protection: Record<ServiceSlug, string> = {
  "netease-music":
    "公开只读，单次上游请求最多 6 秒、4 MiB，工具总时限 10 秒、输出最多 32 KiB。",
  "tomato-novel": `正文等上游请求单实例串行，最多排队 8 个，含排队 27 秒，上游响应不超过 4 MiB。章节梗概每 IP 每日最多生成 ${digestLimits.ip} 章，全站 ${digestLimits.neurons} Neurons/日，与转写共享 ${aiBudget.total - aiBudget.review} Neurons/日，UTC 零点重置。批量梗概每次最多 20 章，默认生成 3 章，最多 5 章，并发 2；设为 0 仅查缓存。缓存命中不扣费，额度不足时摘录首尾。`,
  bilibili:
    "香港出口并发 3，发起间隔至少 350 ms，每分钟最多 100 次，排队上限 16。部分成功结果缓存 30–60 秒，触发风控后冷却 5 分钟。" +
    mediaSummary,
};

const windowSchema = z.strictObject({
  minute: z.int().min(1).max(1000000),
  burst: z.int().min(1).max(1000000),
});
export type Limits = z.infer<typeof windowSchema>;
const slugs = services.map((e) => e.slug);
const serviceKeys = z.enum([...slugs, "hub"]);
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
export const settings = z.strictObject({
  anonymous: windowSchema.default(tiers.global),
  anonymousByService: z.partialRecord(serviceKeys, windowSchema).default({}),
  globalByService: z.partialRecord(z.enum(slugs), windowSchema).default({}),
  user: windowSchema.default({ minute: 1200, burst: 240 }),
  aiDailyNeuronsCap: z.int().min(0).max(aiBudget.total).default(aiBudget.total),
  highCost: z.partialRecord(z.enum(expensiveTools), windowSchema).default({}),
  services: z.partialRecord(z.enum(slugs), service).default({}),
});
export type Config = z.infer<typeof settings>;

const limits = (minute: number, burst: number) =>
  z.strictObject({
    minute: z.int().min(1).max(minute),
    burst: z.int().min(1).max(burst),
  });
const normal = limits(1500, 300);
export const configSchema = z.strictObject({
  anonymous: normal,
  user: normal,
  anonymousByService: z.partialRecord(z.enum([...slugs, "hub"]), normal),
  globalByService: z.partialRecord(z.enum(slugs), limits(1200, 240)),
  highCost: z.partialRecord(z.enum(expensiveTools), limits(30, 10)),
  aiDailyNeuronsCap: z.int().min(1).max(aiBudget.total),
  services: settings.shape.services.unwrap(),
});
