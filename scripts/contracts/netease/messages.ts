import { z } from "zod";
import {
  domain,
  o,
  list,
  lit,
  str,
  text,
  n,
  bool,
  id,
  ok,
  pageReq,
  userRef,
} from "./primitives";

const m = domain("messages");

export const messageSpecs = [
  m(
    "unread",
    o({}),
    o({
      code: ok,
      comment: n,
      forward: n,
      notice: n,
      msg: n,
      follow: n.optional(),
      newProgramCount: n.optional(),
    }),
  ),
  m(
    "commentHistory",
    o({
      user_id: id,
      time: n,
      limit: n,
      compose_hot_comment: lit("true"),
      compose_reminder: lit("true"),
    }),
    o({
      code: ok,
      data: o({
        comments: list(
          o({
            commentId: id,
            content: str,
            time: n,
            likedCount: n.optional(),
            resourceType: z.union([z.int(), str]).optional(),
          }),
        ),
        hotComments: list(o({ commentId: id, content: str, time: n })).optional(),
        hasMore: bool.optional(),
        commentCount: n.optional(),
      }),
    }),
    { reason: "requires_target" },
  ),
  m(
    "msgComments",
    o({
      id: id.describe("Path slot :id; stripped from encrypted body by lanes.ts"),
      uid: id,
      beforeTime: z.union([str, z.int()]),
      limit: n,
      total: lit("true"),
    }),
    o({
      code: ok,
      comments: list(
        o({
          commentId: id,
          content: str,
          time: n,
          user: userRef.partial().optional(),
        }),
      ),
      more: bool,
    }),
    { quirks: ["NQ-08"], reason: "requires_target" },
  ),
  m(
    "msgForwards",
    o({ ...pageReq, total: lit("true") }),
    o({
      code: ok,
      forwards: list(o({ id, time: n, json: str.optional() })),
      more: bool,
      newCount: n.optional(),
    }),
    { reason: "requires_target" },
  ),
  m(
    "msgNotices",
    o({ limit: n, time: z.int() }),
    o({
      code: ok,
      notices: list(o({ id, time: n, notice: str.optional() })),
      more: bool,
      lastTime: z.int().optional(),
    }),
    { reason: "requires_target" },
  ),
  m(
    "msgPrivateUsers",
    o({ ...pageReq, total: lit("true") }),
    o({
      code: ok,
      msgs: list(
        o({
          user: o({ id, nickname: str.optional() }),
          fromUser: userRef.partial().optional(),
          toUser: userRef.partial().optional(),
          lastMsgTime: n.optional(),
          newMsgCount: n.optional(),
        }),
      ),
      more: bool,
      newMsgCount: n.optional(),
    }),
    { reason: "requires_target" },
  ),
  m(
    "msgPrivateHistory",
    o({ userId: id, limit: n, time: n, total: lit("true") }),
    o({
      code: ok,
      msgs: list(o({ id, time: n, fromUser: userRef.partial().optional() })),
      more: bool,
    }),
  ),
  m(
    "events",
    o({ pagesize: n, lasttime: z.int() }),
    o({
      code: ok,
      event: list(o({ id, type: z.int().optional(), showTime: n.optional() })),
      lasttime: z.int().optional(),
      more: bool,
    }),
    { reason: "requires_target" },
  ),
];
