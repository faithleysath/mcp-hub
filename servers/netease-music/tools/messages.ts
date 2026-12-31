import { z } from "zod";
import {
  decodeCursor,
  encodeCursor,
  resourceId,
} from "../../../shared/contracts";
import { MusicError } from "../errors";
import type { MusicHandlers } from "../tools";
import {
  arr,
  array,
  int,
  trimSummaries,
  meta,
  need,
  obj,
  rid,
  str,
  user,
  type Row,
} from "./common";

function summary(raw: unknown) {
  if (typeof raw !== "string") return obj(raw);
  try {
    return obj(JSON.parse(raw));
  } catch {
    return {};
  }
}
function optionalId(value: unknown) {
  const id = resourceId.safeParse(value);
  return id.success ? String(id.data) : null;
}
function plain(value: unknown) {
  if (typeof value !== "string" || /^\s*(?:\{|\[\s*[{"])/.test(value))
    return "";
  return str(value, 400).replace(/[\uD800-\uDBFF]$/, "");
}
function resourceType(v: unknown) {
  return (
    (
      {
        0: "playlist",
        1: "episode",
        2: "event",
        3: "album",
        4: "track",
        5: "mv",
        14: "podcast",
        62: "video",
      } as Record<number, string>
    )[typeof v === "string" && /^\d+$/.test(v) ? Number(v) : (int(v) ?? -1)] ??
    null
  );
}
function threadId(v: unknown) {
  return typeof v === "string" &&
    /^[AR]_[A-Z]{2}_\d{1,3}_\d{1,24}(_\d{1,24})?$/.test(v)
    ? v
    : null;
}
function historyComment(raw: unknown) {
  const x = obj(raw),
    info = summary(x.resourceInfo),
    thread_id = threadId(x.threadId);
  return {
    id: rid(x.commentId),
    text: plain(x.content),
    time_ms: int(x.time),
    liked_count: int(x.likedCount),
    status: int(x.status),
    parent_comment_id: optionalId(x.parentCommentId),
    thread_id,
    resource: {
      type: resourceType(x.resourceType),
      id: optionalId(info.id ?? thread_id?.split("_")[3]),
      name: str(plain(info.name), 48) || null,
      artist: str(plain(obj(array(info.artists)[0]).name), 32) || null,
    },
  };
}
function resourceSummary(view: string, x: Row, body: Row, nested: Row) {
  const source = view === "forwards" ? nested : body;
  for (const type of [
    "song",
    "playlist",
    "album",
    "mv",
    "program",
    "djRadio",
    "event",
    "video",
  ]) {
    const item = obj(source[type]),
      id = optionalId(item.id ?? item.vid);
    if (id || (type === "video" && plain(item.title)))
      return { type, id, name: str(plain(item.name) || plain(item.title), 80) };
  }
  const resource =
    view === "forwards" ? obj(nested.resource) : view === "comments" ? x : null;
  if (!resource) return;
  const data = summary(resource.resourceJson);
  const name = plain(resource.resourceName) || plain(data.name);
  const type = resourceType(data.resourceType ?? resource.resourceType);
  if (name)
    return {
      name: str(name, 80),
      id: optionalId(data.id),
      type,
    };
}
function item(view: string, x: Row, self: string) {
  const conversation = view === "private_users";
  const body = summary(
    view === "notices"
      ? x.notice
      : view === "forwards"
        ? x.json
        : (x.lastMsg ?? x.msg ?? x.json ?? x.resourceJson),
  );
  // 通知和 @我 的外层 userId 是收件人。
  const incoming = view === "notices" || view === "forwards";
  const author = obj(incoming ? body.user : (x.fromUser ?? x.user));
  const author_id = optionalId(
    incoming ? author.userId : (author.userId ?? x.userId),
  );
  const nested =
    view === "forwards"
      ? summary(body.json)
      : view === "notices"
        ? summary(obj(body.track).json)
        : {};
  const type = int(x.type ?? body.type),
    resource = resourceSummary(view, x, body, nested),
    info = obj(x.info);
  return {
    id: rid(conversation ? obj(x.user).id : (x.commentId ?? x.id)),
    type: type === null ? view : String(type),
    text:
      plain(x.content) ||
      plain(body.msg) ||
      plain(body.content) ||
      plain(body.text) ||
      plain(obj(body.comment).content) ||
      plain(nested.msg) ||
      (view === "forwards" && plain(obj(nested.resource).content)) ||
      plain(body.name),
    author: str(author.nickname) || null,
    author_id,
    ...(resource ? { resource } : {}),
    ...(view === "comments"
      ? {
          be_replied_content: str(plain(x.beRepliedContent), 64) || null,
          parent_comment_id: optionalId(x.parentCommentId),
          resource_type: resourceType(x.resourceType ?? body.resourceType),
        }
      : {}),
    ...(view === "events"
      ? {
          thread_id: threadId(info.threadId ?? x.threadId),
          pic_count: Array.isArray(x.pics) ? x.pics.length : null,
          liked: typeof info.liked === "boolean" ? info.liked : undefined,
          liked_count: int(info.likedCount),
          comment_count: int(info.commentCount),
          share_count: int(info.shareCount),
        }
      : {}),
    time_ms: int(x.lastMsgTime ?? x.time ?? x.showTime),
    ...(conversation
      ? {
          peer_uid:
            [
              optionalId(obj(x.fromUser).userId),
              optionalId(obj(x.toUser).userId),
            ].find((id) => id && id !== self) ?? null,
          unread: int(x.newMsgCount),
        }
      : {}),
  };
}

export const list_messages: MusicHandlers["list_messages"] = async (a, c) => {
  const { view, limit = 20 } = a;
  const scope = [view, view === "comment_history" ? user(c).id : a.uid].join(
      ":",
    ),
    byOffset = view === "forwards" || view === "private_users";
  let cursor: number | undefined;
  if (a.cursor) {
    try {
      cursor = decodeCursor(
        a.cursor,
        z.strictObject({ scope: z.literal(scope), value: z.int().positive() }),
      ).value;
    } catch {
      throw new MusicError("INVALID_ARGUMENTS");
    }
  }
  if (view === "events" && a.uid) {
    const d = obj(
      await c.anon.request(
        "userEvents",
        { id: a.uid, time: cursor ?? -1, limit, getcounts: true },
        c.signal,
      ),
    );
    const items = arr(d.events)
      .slice(0, limit)
      .map((x) => item(view, obj(x), ""));
    trimSummaries(items, "text");
    const value = int(d.lasttime);
    return {
      ...meta("anon"),
      items,
      next_cursor:
        d.more &&
        items.length &&
        value &&
        value > 0 &&
        (!cursor || value < cursor)
          ? encodeCursor({ scope, value })
          : null,
    };
  }
  const u = user(c);
  const offset = cursor ?? 0;
  if (view === "unread") {
    const d = obj(await u.api.request("unread", {}, c.signal));
    return {
      ...meta("user"),
      items: [],
      next_cursor: null,
      unread: {
        comments: int(d.comment),
        mentions: int(d.forward),
        notices: int(d.notice),
        private_messages: int(d.msg),
      },
    };
  }
  if (view === "comment_history") {
    const size = Math.min(limit, 15);
    const d = obj(
      obj(
        await u.api.request(
          "commentHistory",
          {
            user_id: u.id,
            time: cursor ?? 0,
            limit: size,
            compose_hot_comment: "true",
            compose_reminder: "true",
          },
          c.signal,
        ),
      ).data,
    );
    if (!Array.isArray(d.comments) && !Array.isArray(d.hotComments))
      throw new MusicError("INVALID_RESPONSE");
    const rows = array(d.comments),
      history = rows.slice(0, size).map(historyComment),
      hot = cursor ? [] : array(d.hotComments).slice(0, 15).map(historyComment);
    trimSummaries([...history, ...hot], "text");
    const value = history.at(-1)?.time_ms;
    return {
      ...meta("user"),
      items: [],
      history,
      ...(!cursor ? { hot_comments: hot } : {}),
      comment_count: int(d.commentCount),
      next_cursor:
        (d.hasMore || rows.length > size) &&
        value &&
        value > 0 &&
        (!cursor || value < cursor)
          ? encodeCursor({ scope, value })
          : null,
    };
  }
  const request = () => {
    switch (view) {
      case "comments":
        return u.api.request(
          "msgComments",
          {
            id: u.id,
            uid: u.id,
            beforeTime: cursor ?? "-1",
            limit,
            total: "true",
          },
          c.signal,
        );
      case "forwards":
      case "private_users":
        return u.api.request(
          view === "forwards" ? "msgForwards" : "msgPrivateUsers",
          { offset, limit, total: "true" },
          c.signal,
        );
      case "notices":
        return u.api.request(
          "msgNotices",
          { limit, time: cursor ?? -1 },
          c.signal,
        );
      case "private_history":
        return u.api.request(
          "msgPrivateHistory",
          { userId: need(a.uid), limit, time: cursor ?? 0, total: "true" },
          c.signal,
        );
      case "events":
        return u.api.request(
          "events",
          { pagesize: limit, lasttime: cursor ?? -1 },
          c.signal,
        );
    }
  };
  const data = obj(await request());
  const list = {
    comments: data.comments,
    forwards: data.forwards,
    notices: data.notices,
    private_users: data.msgs,
    private_history: data.msgs,
    events: data.event,
  }[view];
  const items = arr(list)
    .slice(0, limit)
    .map((x) => item(view, obj(x), u.id));
  trimSummaries(items, "text");
  const value = byOffset
    ? offset + items.length
    : view === "notices"
      ? int(data.lastTime)
      : view === "events"
        ? int(data.lasttime)
        : items.at(-1)?.time_ms;
  return {
    ...meta("user"),
    items,
    ...(byOffset ? { new_count: int(data.newCount ?? data.newMsgCount) } : {}),
    next_cursor:
      data.more &&
      items.length &&
      value &&
      value > 0 &&
      Number.isSafeInteger(value) &&
      (byOffset || cursor === undefined || value < cursor)
        ? encodeCursor({ scope, value })
        : null,
  };
};
