import { z } from "zod";
import { defineTool } from "../../../shared/mcp";
import { core, outputs } from "../contracts";
import { snapshot, pages, cursor } from "../pagination";
import type { Api } from "../upstream/client";
import { malformed } from "../upstream/failure";

function comments(d: any) {
  if (d.replies === null) return [];
  if (!Array.isArray(d.replies)) throw malformed();
  return d.replies.map((r: any) => ({
    rpid: String(r.rpid_str ?? r.rpid),
    uid: String(r.member?.mid ?? r.mid),
    author: r.member?.uname,
    text: r.content?.message,
    likes: r.like,
    replies: r.rcount ?? 0,
    published_at: r.ctime,
  }));
}
export function danmaku(xml: string, a: z.output<typeof core.get_danmaku>) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !/<i>[\s\S]*<\/i>/.test(xml))
    throw malformed();
  const items = [];
  for (const m of xml.matchAll(/<d\s+p="([\d.]+),[^"]*"[^>]*>([^<]*)<\/d>/g)) {
    const time = Number(m[1]);
    if (time < a.start || time >= a.start + a.duration) continue;
    const text = m[2]
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'")
      .replaceAll("&amp;", "&");
    if (!a.query || text.includes(a.query)) items.push({ time, text });
  }
  return snapshot(
    items.sort((a, b) => a.time - b.time),
    a,
  );
}
export const communityTools = [
  defineTool({
    name: "get_comments",
    title: "Video comments",
    description:
      "Read a full native page of top-level video comments. Follow next_cursor with the same aid and order.",
    input: core.get_comments,
    output: outputs.get_comments,
    async handler(a, get: Api) {
      const token = cursor("comments:" + a.aid + ":" + a.order),
        offset = a.cursor ? token.read(a.cursor) : "";
      const d = await get(
        "/x/v2/reply/wbi/main",
        {
          oid: a.aid,
          type: 1,
          mode: a.order === "hot" ? 3 : 2,
          plat: 1,
          pagination_str: JSON.stringify({ offset }),
        },
        AbortSignal.timeout(18000),
      );
      const c = d.cursor,
        items = comments(d),
        returned = items.length;
      if (typeof c?.is_end !== "boolean") throw malformed();
      const next = c.pagination_reply?.next_offset;
      if (!c.is_end && (typeof next !== "string" || !next || next === offset))
        throw malformed();
      const degraded =
        !a.cursor &&
        returned > 0 &&
        returned <= 3 &&
        c.is_end &&
        c.all_count !== returned;
      return {
        items,
        returned,
        next_cursor: c.is_end ? null : token.write(next),
        ...(degraded
          ? {
              degraded: true,
              notice:
                "Only a limited preview was returned; more comments may exist.",
            }
          : {}),
      };
    },
  }),
  defineTool({
    name: "get_comment_replies",
    title: "Comment replies",
    description: "Page through replies to one top-level video comment.",
    input: core.get_comment_replies,
    output: outputs.get_comment_replies,
    async handler(a, get: Api) {
      const signal = AbortSignal.timeout(18000);
      return pages(a, 20, async (pn, ps) => {
        const d = await get(
          "/x/v2/reply/reply",
          { type: 1, oid: a.aid, root: a.root_rpid, pn, ps },
          signal,
        );
        return { items: comments(d), total: d.page?.count };
      });
    },
  }),
  defineTool({
    name: "get_danmaku",
    title: "Timed danmaku",
    description:
      "Filter a part’s scrolling comments by time and literal text, then page in chronological order.",
    input: core.get_danmaku,
    output: outputs.get_danmaku,
    async handler(a, get: Api) {
      return danmaku(
        await get(
          "/x/v1/dm/list.so",
          { oid: a.cid },
          AbortSignal.timeout(18000),
        ),
        a,
      );
    },
  }),
];
