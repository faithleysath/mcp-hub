import { z } from "zod";
import { services, type ServiceSlug } from "./services.ts";
export const codeMode = { calls: 16, parallel: 4 };
export const media = {
  bytes: 100 * 1024 ** 3,
};
export const mediaSummary = "香港媒体每日 100 GiB，UTC 零点重置。转写并发 1。";
export const protection: Record<ServiceSlug, string> = {
  "netease-music":
    "公开只读，单次上游请求最多 6 秒、4 MiB，工具总时限 10 秒、输出最多 48 KiB。",
  "tomato-novel":
    "免签公开接口直连（单请求 6 秒、工具总时限 10 秒、4 MiB）；正文/目录等 WASM 请求单实例串行，最多排队 8 个，含排队 27 秒；单次输出上限 48 KiB UTF-8。AI 梗概 16,000 字内直出全章，超长章分段合并，批量最多 20 章（默认生成 3 章，上限 5 章，单章失败隔离）。",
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
  models: z
    .strictObject({
      digest: z
        .string()
        .max(128)
        .regex(/^@cf\/[\w.-]+\/[\w.-]+$/),
    })
    .default({ digest: "@cf/zai-org/glm-4.7-flash" }),
});
export type Config = z.infer<typeof settings>;
