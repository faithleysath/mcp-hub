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
function resourceSummary(view: string, x: Row, body: Row, nested: Row) {
  const source = view === "forwards" ? nested : body;
  for (const type of ["song", "playlist", "album"]) {
    const item = obj(source[type]),
      id = optionalId(item.id);
    if (id && plain(item.name))
      return { type, id, name: str(plain(item.name), 80) };
  }
  const resource =
    view === "forwards" ? obj(nested.resource) : view === "comments" ? x : null;
  if (!resource) return;
  const data = summary(resource.resourceJson);
  const name = plain(resource.resourceName) || plain(data.name);
  const type = int(data.resourceType ?? resource.resourceType);
  if (name)
    return {
      name: str(name, 80),
      id: optionalId(data.id),
      type: type === null ? null : String(type),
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
    ...(view === "events"
      ? {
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
  const u = user(c),
    { view, limit = 20 } = a;
  const scope = [view, a.uid].join(":"),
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
  const offset = cursor ?? 0;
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
