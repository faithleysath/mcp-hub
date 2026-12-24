import { defineTool } from "../../../shared/mcp";
import { core, outputs } from "../contracts";
import { snapshot } from "../pagination";
import { invalid, resolve, videoId } from "../resolve";
import type { Api } from "../upstream/client";
import { Fault, malformed } from "../upstream/failure";

export const card = (v: any) => ({
  aid: String(v.aid),
  bvid: v.bvid,
  title: v.title,
  author: v.owner?.name,
  uid: String(v.owner?.mid),
  views: v.stat?.view,
  cover: v.pic ?? "",
  duration: v.duration,
});
export const videoTools = [
  defineTool({
    name: "get_video",
    title: "Video details and parts",
    description:
      "Read metadata, statistics, tags and a page of parts. The selected part is returned independently of pagination.",
    input: core.get_video,
    output: outputs.get_video,
    async handler(a, get: Api) {
      const signal = AbortSignal.timeout(18000),
        params = videoId(a.video, a.part);
      const selection = a.part ?? resolve(a.video).part ?? 1;
      let detail;
      try {
        detail = await get("/x/web-interface/wbi/view/detail", params, signal);
        if (!detail.View) throw malformed();
      } catch (e) {
        if (
          !(e instanceof Fault) ||
          !["INVALID_RESPONSE", "MAINTENANCE", -404, 404].includes(e.code!)
        )
          throw e;
        detail = { View: await get("/x/web-interface/view", params, signal) };
      }
      const v = detail.View,
        s = v.stat,
        c = v.ugc_season;
      if (!Array.isArray(v.pages) || !v.pages.length) throw malformed();
      const parts = v.pages.map((p: any) => ({
        cid: String(p.cid),
        part: p.page,
        title: p.part,
        duration: p.duration,
      }));
      const selected_part =
        parts.find((p: any) => p.part === selection) ?? invalid();
      return {
        ...card(v),
        description: v.desc ?? "",
        published_at: v.pubdate,
        likes: s.like,
        coins: s.coin,
        favorites: s.favorite,
        shares: s.share,
        danmaku: s.danmaku,
        replies: s.reply,
        tags: (detail.Tags ?? []).map((t: any) => t.tag_name),
        ...(c
          ? {
              collection: {
                id: String(c.id),
                title: c.title,
                total: c.ep_count,
              },
            }
          : {}),
        selected_part,
        ...snapshot(parts, a),
      };
    },
  }),
  defineTool({
    name: "get_related",
    title: "Related videos",
    description:
      "Page through video recommendations for a BV or AV identifier.",
    input: core.get_related,
    output: outputs.get_related,
    async handler(a, get: Api) {
      const list = await get(
        "/x/web-interface/archive/related",
        videoId(a.video),
        AbortSignal.timeout(18000),
      );
      if (!Array.isArray(list)) throw malformed();
      return snapshot(list.map(card), a);
    },
  }),
  defineTool({
    name: "get_online",
    title: "Current viewers",
    description:
      "Read live viewer indicators for one video part. Values may be rounded.",
    input: core.get_online,
    output: outputs.get_online,
    async handler(a, get: Api) {
      const d = await get(
        "/x/player/online/total",
        { ...videoId(a.video), cid: a.cid },
        AbortSignal.timeout(18000),
      );
      if (d.total == null || d.count == null) throw malformed();
      return {
        cid: a.cid,
        total: String(d.total),
        web_online: String(d.count),
      };
    },
  }),
];
