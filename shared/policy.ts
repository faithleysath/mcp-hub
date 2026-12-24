import { z } from "zod";
import { services, type ServiceSlug } from "./services.ts";
import { models, upstreams } from "./models.ts";
export const codeMode = { calls: 16, parallel: 4 };
export const media = {
  bytes: 100 * 1024 ** 3,
};
export const mediaSummary = "香港媒体每日 100 GiB，UTC 零点重置。转写并发 1。";
export const protection: Record<ServiceSlug, string> = {
  "netease-music":
    "公开只读，单次上游请求最多 6 秒、4 MiB，工具总时限 10 秒、输出最多 48 KiB。",
  "tomato-novel":
    "免签公开接口直连（单请求 6 秒、工具总时限 10 秒、4 MiB）；正文/目录等 WASM 请求单实例串行，最多排队 8 个，含排队 27 秒；单次输出上限 48 KiB UTF-8。",
  files: "单文件最大 100 MiB，共 10 GiB、2000 个文件，最长保留 30 天。",
  ai: "语音每次最多 60 秒；图片不超过 4 MiB。",
  bilibili:
    "香港出口并发 3，发起间隔至少 350 ms，每分钟最多 100 次，排队上限 16。按工具缓存有效结果，触发风控后冷却 5 分钟。" +
    mediaSummary,
};

const slugs = services.map((s) => s.slug);
const service = z.strictObject({
  enabled: z.boolean(),
  maintenanceMessage: z.string().max(240).optional(),
});
export const settings = z.strictObject({
  services: z.partialRecord(z.enum(slugs), service).default({}),
  upstreams: z.partialRecord(z.enum(upstreams), z.boolean()).default({}),
  file_ttl_sec: z.int().min(60).max(2592000).default(259200),
  models: z
    .strictObject({
      summary: z.enum(models.summary).default(models.summary[0]),
      vision: z.enum(models.vision).default(models.vision[0]),
      embedding: z.enum(models.embedding).default(models.embedding[0]),
      rerank: z.enum(models.rerank).default(models.rerank[0]),
      transcription: z
        .enum(models.transcription)
        .default(models.transcription[0]),
    })
    .prefault({}),
});
export type Config = z.infer<typeof settings>;
