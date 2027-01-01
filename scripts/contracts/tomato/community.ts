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
  page,
  limit,
  A,
  sdk,
} from "./primitives";
const read = domain("community");
const common = o({ content: o({ text }) });
const comment = o({ comment_id: id, text });
const nested = o({ comment: o({ comment_id: id, common }) });
const comments = o({ comments: list(comment) });
const thread = o({
  data_list: list(nested),
  common_list_info: o({ has_more: z.boolean(), cursor: str }).optional(),
});
const source = { group_id: dec, count: n, sort: n, cursor: str.optional() };
const fallback = { variant: "fallback", reason: "fallback_not_taken" } as const;
const topic = { topic_id: dec, book_id: lit("11111") };
const variants = (bullet: boolean) =>
  [true, false].map((signed) =>
    read(
      bullet ? "API-112" : "API-117",
      bullet
        ? "/reading/ugc/item/bullet/comment/v:version/"
        : "/reading/ugc/book/circle/comment/v:version/",
      o({
        ...page,
        ...(bullet ? item : book),
        ...(signed ? {} : { aid: lit("1967") }),
      }),
      bullet
        ? o({ comments: list(o({ comment })) })
        : o({ comment: list(comment).nullable() }),
      signed
        ? { variant: "signed" }
        : { variant: "unsigned", host: sdk, reason: "fallback_not_taken" },
    ),
  );
export const community = [
  read(
    "API-105",
    "/novel/commentapi/comment/list/:groupId/v1",
    o({ ...source, group_type: lit(1), business_param: o(book) }),
    thread,
    { post: true, variant: "book" },
  ),
  read(
    "API-106",
    "/reading/ugc/novel_comment/book/v2/",
    o({ ...book, ...page, sort: dec }),
    o({ comment: list(comment) }),
    { ...fallback, host: A },
  ),
  read(
    "API-109",
    "/reading/ugc/novel_comment/item/v2/",
    o({ ...book, ...item, ...page, sort: dec }),
    o({ comment: list(comment) }),
    { host: sdk },
  ),
  read(
    "API-110",
    "/novel/commentapi/idea/list/:itemId/v1/",
    o({ ...item, item_version: str, comment_source: lit(3) }),
    o({
      data: z.union([
        list(o({ count: n })),
        z.record(dec, z.union([n, o({ count: n })])),
      ]),
    }),
    { post: true },
  ),
  read(
    "API-111",
    "/novel/commentapi/comment/list/:groupId/v1",
    o({
      ...source,
      group_type: lit(15),
      business_param: o({ ...book, para_index: n, item_version: str }),
    }),
    thread,
    { post: true, variant: "paragraph" },
  ),
  ...variants(true),
  read(
    "API-113",
    "/novel/commentapi/reply/list/:commentId/v1/",
    o({ comment_id: dec, group_id: dec, count: n, comment_source: n }),
    o({ reply_list: list(o({ reply_id: id, Common: common })) }),
    { post: true },
  ),
  read(
    "API-114",
    "/reading/reader/book/highlight/v:version/",
    o({ ...book, aid: lit("1967") }),
    o({
      highlight_items: list(
        o({ item_id: id, highlight_paras: list(o({ content: text })) }),
      ),
    }),
    { host: sdk, reason: "fallback_not_taken" },
  ),
  read(
    "API-115",
    "/reading/bookapi/excerpt/list/v",
    o({ ...book, ...limit }),
    o({ excerpt_data: list(o({ cell_id: id, cell_abstract: text })) }),
  ),
  read(
    "API-116",
    "/reading/ugc/book/circle/topic/v:version/",
    o({ ...book, ...page }),
    o({ user_topic: list(o({ topic_id: id, topic_title: text })) }),
  ),
  ...variants(false),
  read(
    "API-118",
    "/reading/ugc/item/mix_data/get/v",
    o({ ...book, ...item, author_user_id: dec, source_type: lit(38) }),
    o({ forum_data: o({ forum_id: id, title: text }) }),
    { post: true },
  ),
  read(
    "API-159",
    "/reading/ugc/idea/comment_list/v/",
    o({ ...book, ...item, ...page, para_index: dec, item_version: str }),
    comments,
    fallback,
  ),
  read(
    "API-163",
    "/reading/ugc/novel_comment/book_detail/v/",
    o({ ...book, ...page, comment_id: dec, service_id: dec }),
    o({ comment }),
  ),
  read(
    "API-176",
    "/reading/ugc/topic/content/v1/",
    o(topic),
    o({ topic_id: id, title: text, pure_content: text }),
  ),
  read(
    "API-177",
    "/reading/ugc/novel_comment/topic/v1/",
    o({ ...topic, ...page, sort: z.enum(["create_time", "smart_hot"]) }),
    o({ comment: list(comment).nullable() }),
  ),
  read("API-178", "/reading/ugc/praise/status/v/", o(book), null, {
    wire: z.union([
      o({ code: lit(0), praise_total_num: n }),
      o({ code: lit(0), data: z.null() }),
    ]),
  }),
  read(
    "API-179",
    "/reading/ugc/praise/list/v/",
    o(book),
    o({
      praise_total_num: n,
      praise_list: list(o({ create_time: n, User: o({ user_name: text }) })),
    }),
  ),
];
