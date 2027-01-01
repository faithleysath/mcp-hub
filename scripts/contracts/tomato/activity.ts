import { z } from "zod";
import {
  domain,
  o,
  list,
  lit,
  str,
  text,
  n,
  id,
  dec,
  book,
  item,
  limit,
  card,
  web,
  C,
  write,
} from "./primitives";
const activity = domain("activity", "user");
const progress = list(
  o({
    book_id: id,
    item_id: id,
    read_timestamp_ms: id,
    page_progress_rate: z
      .union([z.number(), str.regex(/^-?\d+(?:\.\d+)?$/)])
      .optional(),
  }),
);
// Generate the same inclusive decimal bound for Zod and JSON Schema.
const max = String(2n ** 63n - 1n);
const prefixes = Array.from(max, (digit, i) => {
  const min = i === 0 ? 1 : 0;
  return Number(digit) > min
    ? max.slice(0, i) +
        "[" +
        min +
        "-" +
        (Number(digit) - 1) +
        "]\\d{" +
        (max.length - i - 1) +
        "}"
    : null;
}).filter(Boolean);
const bookmarkId = z.union([
  str.regex(
    new RegExp("^(?:[1-9]\\d{0,17}|" + [...prefixes, max].join("|") + ")$"),
  ),
  z.int().positive(),
]);
const mark = o({
  bookmark_id: bookmarkId,
  item_id: id,
  book_id: id,
  notes: str.optional(),
});
const read = list(z.union([o({ item_id: id }), id]));
const messageId = z.union([text, n]);
const body = z.union([
  text,
  o({ content: text }),
  o({ body: text }),
  o({ text }),
]);
const notification = z.union([
  o({ msg_id: messageId, content: body, create_time: id }),
  o({ MsgId: messageId, Content: body, CreateTime: id }),
]);
const ugc = o({
  msg_id: messageId,
  create_time: id,
  ugc_msg_content: o({ content: body }),
});
const message = z.union([
  o({ msg: ugc }),
  ugc,
  o({ msg_id: messageId, content: text, create_time: id }),
]);
export const activitySpecs = [
  activity(
    "API-137",
    "/reading/bookapi/read_progress/list/v1/",
    o({ limit: lit("0") }),
    z.union([
      o({ data_list: progress }),
      progress,
      o({ progress_list: progress }),
      o({ list: progress }),
    ]),
  ),
  activity("API-140", "/api/reader/book/read_item_list", o(book), read, {
    host: web,
    reason: "requires_target",
  }),
  activity(
    "API-142",
    "/reading/bookapi/read_progress/upload/v",
    o({
      books: list(
        o({
          ...book,
          ...item,
          read_timestamp_ms: n,
          page_progress_rate: z.number(),
          paragraph_id: dec,
          paragraph_offset: n,
        }),
      ).length(1),
    }),
    null,
    { ...write, receipt: true },
  ),
  activity(
    "API-144",
    "/reading/reader/bookmark/personal_list/",
    o({ ...limit, iid: lit("0") }),
    o({ personal_bookmark_data: list(o({ data: card })) }),
    { host: web, reason: "zero_device_placeholder" },
  ),
  activity(
    "API-145",
    "/reading/reader/bookmark/list/",
    o({ ...book, ...limit }),
    o({ bookmark_data: list(mark), has_more: z.boolean() }),
  ),
  activity(
    "API-164",
    "/reading/bookapi/read_progress/get/v1/",
    o({ book_ids: o({ "0": list(id).min(1).max(50) }) }),
    progress,
    { post: true },
  ),
  activity(
    "API-165",
    "/reading/msgapi/getnewmsggroupcount/v",
    o({ skip_cache: z.enum(["true", "false"]), msg_group_list_type: lit("2") }),
    o({
      comment_and_at_me_count: id,
      im_digg_count: id,
      notification_count: id,
    }),
    { host: C },
  ),
  activity(
    "API-166",
    "/reading/msgapi/getnotification/v2/",
    o({ offset: dec, count: dec, msg_group_type: lit("5") }),
    o({ data: list(notification) }),
    { host: C, reason: "requires_target" },
  ),
  activity(
    "API-167",
    "/reading/msgapi/get_ugc_message/v:version/",
    o({ cursor: str, count: dec, msg_group_type: z.enum(["11", "12", "3"]) }),
    o({ messages: list(message) }),
    { host: C, reason: "requires_target" },
  ),
  activity(
    "API-168",
    "/reading/reader/bookmark/add/",
    o({
      bookmark_data: list(o({ ...book, ...item, bookmark_type: n }))
        .min(1)
        .max(5),
    }),
    o({
      bookmark_data: list(
        o({ bookmark_id: bookmarkId, book_id: id.optional() }),
      ).min(1),
    }),
    write,
  ),
  activity(
    "API-169",
    "/reading/reader/bookmark/del/",
    o({ bookmark_ids: list(id).min(1).max(100) }),
    o({ del_count: z.union([z.int().positive(), str.regex(/^[1-9]\d*$/)]) }),
    write,
  ),
  activity(
    "API-175",
    "/reading/bookapi/read_stat_detail/v:version/",
    o(book),
    o({ total_read_time: n, word_num: n, read_day: n }),
  ),
  activity(
    "API-182",
    "/reading/bookapi/read_progress/read_item_list/v1/",
    o({ ...book, book_type: lit(0), clientItemProgressTime: list(n).max(0) }),
    z.union([o({ item_progress_list: read }), read]),
    { post: true, reason: "fallback_not_taken" },
  ),
];
