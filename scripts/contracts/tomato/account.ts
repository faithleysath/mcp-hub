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
  web,
  write,
} from "./primitives";
const user = domain("account", "user");
const social = { ...write, reason: "anti_stranger_spam" } as const;
const action = { ...social, receipt: true };
const profile = (["public", "user"] as const).map((lane) =>
  domain("account", lane)(
    "API-174",
    "/novel/commentapi/user/profile/:userId/v1",
    o({
      target_user_id: str.regex(/^(?:2_)?\d{1,24}$/),
      sort: lit("time_desc"),
      tab_type: n.optional(),
      cursor: str.optional(),
    }),
    z.union([
      o({ tabs: list(o({ tab_type: n, name: text })) }),
      o({
        data_list: list(
          z.union([
            o({ data_type: lit(3), post: o({ post_id: id }) }),
            o({ data_type: lit(4), comment: o({ comment_id: id }) }),
            o({ data_type: lit(6), topic: o({ topic_id: id }) }),
          ]),
        ),
      }),
      o({ common_list_info: o({ has_more: lit(false) }) }),
    ]),
    { post: true, variant: lane, reason: "requires_target" },
  ),
);
const modal = { host: web, effect: "auth", quirks: ["TQ-10"] } as const;
const sdk = { aid: lit("2503"), account_sdk_source: lit("web") };
const post = { group_id: dec, text, business_param: o(book) };
export const account = [
  user(
    "API-119",
    "/novel/commentapi/comment/add/v1/",
    o({ ...post, group_type: z.union([lit(1), lit(15)]) }),
    z.union([
      o({ comment_id: id }),
      o({ comment_info: o({ comment_id: id }) }),
      o({ comment: o({ comment_id: id }) }),
      o({ id }),
    ]),
    social,
  ),
  user(
    "API-120",
    "/novel/commentapi/reply/add/v1/",
    o({ ...post, reply_to_comment_id: dec, reply_to_userid: dec }),
    z.union([
      o({ reply_id: id }),
      o({ reply_info: o({ reply_id: id }) }),
      o({ reply: o({ reply_id: id }) }),
    ]),
    social,
  ),
  user(
    "API-122",
    "/novel/commentapi/comment/do_action/v1/",
    o({
      object_id: dec,
      action_type: z.int().min(8).max(11),
      object_type: lit(2),
    }),
    null,
    action,
  ),
  user("API-146", "/passport/web/get_qrcode/", o(sdk), null, {
    ...modal,
    status: true,
    reason: "auth_primitive",
    quirks: ["TQ-10", "TQ-11"],
    root: {
      status: lit(200),
      data: o({
        qrcode_index_url: text,
        expire_time: id.optional(),
        captcha: str.optional(),
      }),
    },
  }),
  user(
    "API-147",
    "/passport/web/check_qrconnect/",
    o({ ...sdk, token: text }),
    o({
      status: z.enum(["success", "confirmed", "scanned", "expired", "new"]),
      redirect_url: str.optional(),
    }),
    { ...modal, reason: "auth_primitive", scenario: "success" },
  ),
  user("API-148", "/passport/web/logout/", o(sdk), null, {
    ...modal,
    post: true,
    status: true,
    reason: "anti_logout",
    root: {
      status: z.union([lit(302), lit(200)]),
      verification: o({ code: lit(-1) }),
    },
  }),
  user(
    "API-149",
    "/api/user/info/v2",
    o({}),
    o({
      id: z.union([z.int().min(2), str.regex(/^(?:[2-9]|[1-9]\d{1,23})$/)]),
      name: str.optional(),
      screen_name: str.optional(),
    }),
    { ...modal, reason: "auth_primitive", quirks: ["TQ-10", "TQ-11"] },
  ),
  user(
    "API-172",
    "/reading/ugc/novel_comment/del/v",
    o({ ...book, comment_id: dec }),
    null,
    action,
  ),
  user(
    "API-173",
    "/reading/ugc/reply/del/v",
    o({ ...book, comment_id: dec, reply_id: dec }),
    null,
    action,
  ),
  ...profile,
];
