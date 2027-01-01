import { z } from "zod";
import {
  domain,
  tier,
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
const keyEnvelope = (code: z.ZodType, fields: z.ZodRawShape) =>
  z.union([
    o({ code, ...fields }),
    o({ code: z.null().optional(), code_i32: code, ...fields }),
  ]);
const batch = (entry: z.ZodType) =>
  z.union([list(entry), z.record(dec, entry)]);
export const reader = [
  tier(
    "API-089",
    "reader",
    o({ ...book, book_type: lit("0"), need_version: lit("true") }),
    "TQ-03",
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
  tier("API-092", "reader", o({ ...book, item_ids: csv }), "TQ-03"),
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
  tier(
    "API-157",
    "reader",
    o({ ...book, aid: lit("13") }),
    "TQ-03",
    "fallback_not_taken",
  ),
];
