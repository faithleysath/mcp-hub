import { z } from "zod";
import {
  domain,
  o,
  list,
  lit,
  str,
  text,
  dec,
  id,
  book,
  item,
  csv,
  zero,
  A,
  C,
} from "./primitives";
const read = domain("reader");
const restricted = {
  reason: "upstream_restricted",
  quirks: ["TQ-05"],
} as const;
const content = o({
  content: text,
  title: str.optional(),
  key_version: id.optional(),
  version: id.optional(),
});
const negotiated = o({ key: text, keyver: id });
const posDec = str.regex(/^[1-9]\d{0,23}$/);
const posId = z.union([z.int().positive(), posDec]);
const keyEnvelope = (code: z.ZodType, fields: z.ZodRawShape) =>
  z.union([
    o({ code, ...fields }),
    o({ code: z.null().optional(), code_i32: code, ...fields }),
  ]);
const batch = (entry: z.ZodType) =>
  z.union([list(entry), z.record(dec, entry)]);
const chapter = o({
  item_id: id.optional(),
  id: id.optional(),
  title: str.optional(),
  item_title: str.optional(),
});
const items = list(
  z.union([
    chapter.required({ item_id: true }),
    chapter.required({ id: true }),
  ]),
);
const summary = o({
  item_id: id.optional(),
  summary: str.optional(),
  item_summary: str.optional(),
  abstract: str.optional(),
  content: str.optional(),
});
const entry = z.union([
  str,
  summary.required({ summary: true }),
  summary.required({ item_summary: true }),
  summary.required({ abstract: true }),
  summary.required({ content: true }),
]);
const summaries = z.union([
  list(entry),
  z
    .looseRecord(dec, entry)
    .refine((map) => !Object.hasOwn(map, "summary_item_data"))
    .meta({ not: { required: ["summary_item_data"] } }),
]);
export const reader = [
  read(
    "API-089",
    "/reading/bookapi/directory/all_items/v",
    o({ ...book, book_type: lit("0"), need_version: lit("true") }),
    o({
      item_data_list: items,
      toc_md5: str.nullish(),
      item_data_list_md5: str.nullish(),
    }),
    { quirks: ["TQ-03"] },
  ),
  read(
    "API-090",
    "/reading/bookapi/directory/all_infos/v",
    o({ item_ids: csv, book_id: dec.optional() }),
    batch(
      o({
        item_id: id,
        book_id: id.optional(),
        version: z.union([text, z.int()]),
        title: str.optional(),
      }),
    ),
    { host: C },
  ),
  read(
    "API-092",
    "/reading/reader/item_summary/mget/v",
    o({ ...book, item_ids: csv }),
    z.union([o({ summary_item_data: summaries }), summaries]),
    { quirks: ["TQ-03"] },
  ),
  read(
    "API-101",
    "/reading/bookapi/search/reader_content/v:version/",
    o({ ...book, query: text, nextOffset: dec, count: dec }),
    o({
      search_result: list(
        o({
          item_id: id,
          chapter_title: str,
          search_high_light: list(o({ text })),
        }),
      ),
    }),
    { host: "https://reading.snssdk.com" },
  ),
  read(
    "API-104",
    "/api/novel/book/reader/content/v1",
    o({ ...item, aid: lit("13") }),
    o({ content: text }),
    { ...restricted, host: "https://novel.snssdk.com" },
  ),
  read(
    "API-150",
    "/service/2/device_register/",
    o({
      magic_tag: lit("ss_app_log"),
      header: o({ aid: lit(1967), package: lit("com.dragon.read") }),
    }),
    null,
    {
      host: "https://log.snssdk.com",
      post: true,
      status: true,
      variant: "device",
      effect: "auth",
      reason: "auth_primitive",
      quirks: ["TQ-07", "TQ-11"],
      wire: z.union([
        o({ status: lit(200), device_id_str: posDec, install_id_str: posDec }),
        o({ status: lit(200), device_id: posId, install_id: posId }),
      ]),
    },
  ),
  read(
    "API-151",
    "/service/2/app_alert_check/",
    o({ aid: lit("1967"), device_id: dec, iid: dec, ts: dec }),
    null,
    {
      host: "https://ichannel.snssdk.com",
      status: true,
      variant: "maicy",
      effect: "auth",
      reason: "auth_primitive",
      quirks: ["TQ-07", "TQ-11"],
      root: { status: lit(200), message: lit("success") },
    },
  ),
  read(
    "API-152",
    "/reading/user/privilege/add/v/",
    o({
      add_count_daily: lit(0),
      amount: z.int().positive(),
      privilege_id: id,
      from: z.int().nonnegative(),
      unique_key: dec,
    }),
    null,
    {
      host: A,
      post: true,
      receipt: true,
      variant: "maicy",
      effect: "auth",
      reason: "auth_primitive",
      quirks: ["TQ-07", "TQ-11"],
    },
  ),
  read(
    "API-153",
    "/reading/crypt/registerkey",
    o({ content: text, keyver: lit(0) }),
    null,
    {
      wire: keyEnvelope(zero, { data: negotiated }),
      envelope: keyEnvelope(z.union([z.int(), str.regex(/^-?\d+$/)]), {}),
      host: A,
      post: true,
      variant: "j3",
      effect: "auth",
      reason: "auth_primitive",
      quirks: ["TQ-07"],
    },
  ),
  read(
    "API-154",
    "/reading/reader/full/v",
    o({ ...book, ...item, keyver: dec }),
    content,
    { ...restricted, host: A },
  ),
  read(
    "API-155",
    "/reading/reader/batch_full/v",
    o({ ...book, item_ids: csv, req_type: lit("1") }),
    batch(content.extend({ item_id: id.optional() })),
    { ...restricted, host: A },
  ),
  read(
    "API-156",
    "/novelfm/playerapi/full/mget/v1/",
    o({ ...book, item_ids: list(dec).min(1), key: text }),
    o({ item_infos: batch(o({ item_id: id, key: text, content: text })) }),
    { ...restricted, post: true, host: "https://novelfm-hl.snssdk.com" },
  ),
  read(
    "API-157",
    "/api/novel/book/directory/list/v1/",
    o({ ...book, aid: lit("13") }),
    z.union([
      z.object({ item_list: items }),
      z.object({ item_list: items.optional(), item_data_list: items }),
    ]),
    {
      host: "https://novel.snssdk.com",
      variant: "fallback",
      quirks: ["TQ-03"],
      reason: "fallback_not_taken",
    },
  ),
];
