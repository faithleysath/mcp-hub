import { z } from "zod";
const id = z.union([z.string().regex(/^\d{1,20}$/), z.int().nonnegative()]);
export const digestArgs = z.strictObject({
  item_id: id.describe("来自 get_book_directory 的章节 ID，长 ID 请用字符串"),
  book_id: id.optional().describe("可选作品 ID，仅作上下文，不参与章节定位"),
});
const short = (max: number) => z.string().trim().min(1).max(max);
export const plot = z.strictObject({
  summary: short(150).min(90),
  key_events: z.array(short(40)).min(2).max(4),
  characters: z.array(short(20)).max(8),
  cliffhanger: short(60).nullable(),
});
const response = plot.extend({
  item_id: z.string(),
  title: z.string().optional(),
  summary: short(320),
  key_events: z.array(short(150)).min(2).max(4),
  source: z.enum(["ai", "fallback"]),
  cached: z.boolean(),
});
export const digestTool = {
  name: "get_chapter_digest",
  title: "章节梗概",
  description:
    "按章节 item_id 提炼约 100–150 字剧情、关键事件、人物与章末悬念（含剧透）。长章采样首尾；额度不足或模型异常时返回原文摘录，source 为 fallback。",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: z.toJSONSchema(digestArgs, { target: "draft-7" }),
  outputSchema: z.toJSONSchema(response, { target: "draft-7" }),
};

export type Digest = z.infer<typeof response>;
const batchId = z
  .union([z.string().regex(/^\d{6,24}$/), z.int().min(100000)])
  .transform(String);
export const digestsArgs = z.strictObject({
  item_ids: z
    .array(batchId)
    .min(1)
    .max(20)
    .describe("1–20 个章节 ID，长 ID 请用字符串"),
  book_id: batchId.optional().describe("可选作品 ID，仅作上下文"),
  max_generate: z
    .int()
    .min(0)
    .max(5)
    .default(3)
    .describe("最多处理几章未缓存正文，0 仅查缓存"),
});
const count = z.int().min(0).max(20);
const batchResponse = z.strictObject({
  items: z.array(response).max(20),
  pending_item_ids: z.array(z.string().regex(/^\d{6,24}$/)).max(20),
  counts: z.strictObject({
    requested: count,
    cached: count,
    generated: count.max(5),
    fallback: count.max(5),
    pending: count,
  }),
});
export const digestsTool = {
  name: "get_chapter_digests",
  title: "批量章节梗概",
  description:
    "按输入顺序去重，批量返回章节剧情、事件、人物和悬念（含剧透）。先查全部缓存，默认再处理 3 章，最多 5 章，0 仅查缓存。额度不足或模型异常时摘录首尾；剩余章节可用 pending_item_ids 继续请求。",
  annotations: digestTool.annotations,
  inputSchema: z.toJSONSchema(digestsArgs, { target: "draft-7", io: "input" }),
  outputSchema: z.toJSONSchema(batchResponse, { target: "draft-7" }),
};
