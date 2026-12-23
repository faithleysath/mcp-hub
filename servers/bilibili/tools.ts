import { toolFailure } from "../../shared/failure";
import { makeFreshness, freshnessSchema } from "../../shared/contracts";
import {
  createExecutor,
  defineGatewayTool,
  defineTool,
  READ_ONLY,
  ToolFault,
  TransportFault,
} from "../../shared/mcp";
import { z } from "zod";

import { api, Fault, isRiskBlocked } from "./upstream";
import { id, bv, video, limit } from "./shared";
import { mediaOutputs } from "../../shared/media";
const page = {
  offset: z.int().nonnegative().default(0).describe("Zero-based result offset"),
  limit: limit(50, 20),
};
const str = z.string(),
  num = z.number(),
  vid = z.object({ bvid: str, aid: str, title: str, author: str, views: num });
const ids = z.object({
  bvid: str.optional(),
  aid: str.optional(),
  uid: str.optional(),
  cid: str.optional(),
  ep: str.optional(),
  ss: str.optional(),
  md: str.optional(),
  room: str.optional(),
  fid: str.optional(),
  part: num.optional(),
});
const mediaBase = {
  video: str
    .trim()
    .min(1)
    .max(512)
    .describe("BV or AV code or full Bilibili URL"),
  part: z.int().min(1).max(10000).default(1).describe("One-based video part"),
};
const start = z
  .int()
  .min(0)
  .max(7199)
  .default(0)
  .describe("Start time in seconds");
const mediaInputs = {
  overview: {
    ...mediaBase,
    start,
    duration: limit(7200, 7200).describe("Analysis window in seconds"),
    frames: limit(12, 8).describe("Number of representative frames"),
    include_images: z
      .boolean()
      .default(true)
      .describe("Include a contact sheet"),
  },
  transcript: {
    ...mediaBase,
    start,
    duration: z
      .int()
      .min(5)
      .max(60)
      .default(60)
      .describe("Transcript window in seconds"),
    source: z
      .enum(["auto", "subtitle", "asr"])
      .default("auto")
      .describe("Caption or speech recognition strategy"),
    language: str
      .regex(/^[a-z]{2}$/)
      .default("zh")
      .describe("Two-letter subtitle language code"),
  },
  frames: {
    ...mediaBase,
    timestamps: z
      .array(z.int().min(0).max(3599))
      .min(1)
      .max(4)
      .describe("Whole seconds spanning no more than 60 seconds"),
    quality: z
      .enum(["360p", "480p"])
      .default("360p")
      .describe("Requested frame resolution"),
  },
};
const inputs = {
  ...mediaInputs,
  resolve: {
    input: z
      .union([str.trim().min(1).max(512), id])
      .describe(
        "Full link or BV/AV/UID/CID/EP/SS/MD/room/fid code; bare numbers mean aid",
      ),
  },
  search: {
    query: str.trim().min(1).max(80).describe("Search keywords"),
    type: z
      .enum(["video", "user", "live"])
      .default("video")
      .describe("Search target"),
    limit: limit(),
  },
  hot_search: { limit: limit() },
  popular: { limit: limit() },
  video: {
    video,
    include_tags: z.boolean().default(false).describe("Include video tags"),
    limit: limit(50, 20),
  },
  related: { video, limit: limit() },
  comments: { aid: id.describe("Numeric video ID"), limit: limit() },
  danmaku: {
    cid: id.describe("Video part ID from get_video"),
    start: z
      .int()
      .min(0)
      .max(86400)
      .default(0)
      .describe("Window start in seconds"),
    duration: limit(300, 60).describe("Window length in seconds"),
    limit: limit(100, 50),
  },
  user: {
    uid: id.describe("User ID"),
    include_stats: z
      .boolean()
      .default(false)
      .describe("Include following count"),
    include_profile: z.boolean().default(false).describe("Include user level"),
  },
  season: {
    ss: id.optional().describe("Season ID instead of ep"),
    ep: id.optional().describe("Episode ID instead of ss"),
    ...page,
  },
  live_areas: page,
  live_room: {
    room: id.describe("Live room ID"),
    include_master: z.boolean().default(false).describe("Include host name"),
  },
};
const outputs: Record<keyof typeof inputs, z.ZodObject> = {
  related: z.object({ items: z.array(vid) }),
  live_areas: z.object({
    total: num,
    items: z.array(z.object({ id: str, parent: str, name: str })),
  }),
  danmaku: z.object({ items: z.array(z.object({ time: num, text: str })) }),
  ...mediaOutputs,
  resolve: ids,
  search: z.object({
    items: z.array(z.object({ id: str, title: str, author: str })),
    type: z.enum(["video", "user", "live"]),
  }),
  hot_search: z.object({ items: z.array(str) }),
  popular: z.object({ items: z.array(vid) }),
  video: vid.extend({
    pages: z.array(z.object({ cid: str, part: num, title: str })),
    tags: z.array(str),
  }),
  comments: z.object({
    items: z.array(
      z.object({ rpid: str, uid: str, author: str, text: str.max(1000) }),
    ),
  }),
  user: z.object({
    uid: str,
    name: str,
    sign: str,
    followers: num,
    following: num.optional(),
    level: num.optional(),
  }),
  season: z.object({
    ss: str,
    title: str,
    total: num,
    items: z.array(z.object({ ep: str, cid: str, title: str })),
  }),
  live_room: z.object({
    room: str,
    title: str,
    uid: str,
    description: str,
    status: z.enum(["live", "offline", "replay", "unknown"]),
    online: num,
    master: str.optional(),
  }),
};
function invalid(): never {
  throw new Fault("Invalid ID or URL; use a full link, not a short link");
}
export function resolve(input: string) {
  const out: Record<string, string> = {};
  if (/^https?:\/\//i.test(input)) {
    const u = new URL(input);
    if (!/(^|\.)bilibili\.com$/.test(u.hostname)) invalid();
    const path = u.pathname.split("/").filter(Boolean);
    if (u.hostname === "live.bilibili.com") out.room = path.at(-1) ?? "";
    if (u.hostname === "space.bilibili.com") out.uid = path[0];
    if (path.includes("favlist"))
      out.fid = u.searchParams.get("fid") ?? path.at(-1) ?? "";
    for (const k of ["aid", "bvid", "cid", "uid", "fid", "p"])
      if (u.searchParams.has(k)) out[k] = u.searchParams.get(k)!;
    input = path.find((s) => bv.test(s) || /^(av|ep|ss|md)\d+$/i.test(s)) ?? "";
  }
  const part = /[?&#\s]+p=?(\d+)$/i.exec(input);
  if (part) {
    out.p = part[1];
    input = input.slice(0, part.index);
  }
  if (bv.test(input)) out.bvid = input;
  else if (input) {
    const m =
      /^(av|aid|uid|cid|ep|ss|md|room|live|直播间|fid|收藏夹)?[:：\s]*(\d+)$/i.exec(
        input,
      ) ?? invalid();
    const k = m[1]?.toLowerCase() ?? "aid";
    out[
      (
        { av: "aid", live: "room", 直播间: "room", 收藏夹: "fid" } as Record<
          string,
          string
        >
      )[k] ?? k
    ] = m[2];
  }
  if (
    !Object.keys(out).some((k) => k !== "p") ||
    Object.entries(out).some(
      ([k, v]) => !(k === "bvid" ? bv : /^[1-9]\d{0,23}$/).test(v),
    )
  )
    invalid();
  const { p, ...rest } = out;
  if (p && Number(p) > 10000) invalid();
  return { ...rest, ...(p ? { part: Number(p) } : {}) } as z.infer<typeof ids>;
}
const clip = (v: unknown, n = 160) =>
  Array.from(String(v ?? "").slice(0, n * 2))
    .slice(0, n)
    .join("");
const clean = (v: unknown, n = 160) =>
  clip(String(v ?? "").replace(/<[^>]{0,1024}>/g, ""), n);
const n = (v: any) => Number(v) || 0;
const rows = (a: any): any[] => (Array.isArray(a) ? a : []);
const card = (v: any) => ({
  aid: clip(v?.aid),
  bvid: clip(v?.bvid),
  title: clean(v?.title),
  author: clip(v?.owner?.name, 60),
  views: n(v?.stat?.view),
});
export function danmaku(xml: string, a: any) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Fault("Invalid upstream XML", "INVALID_RESPONSE");
  const items = [];
  for (const m of xml.matchAll(/<d\s+p="([\d.]+),[^"]*">([^<]*)<\/d>/g)) {
    const time = Number(m[1]);
    if (time >= a.start && time < a.start + a.duration)
      items.push({
        time,
        text: clip(
          m[2]
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&amp;", "&"),
          300,
        ),
      });
    if (items.length >= a.limit) break;
  }
  return { items };
}
type Api = typeof api;
function helpers(a: any, fetcher: Api) {
  const signal = AbortSignal.timeout(18000);
  const get = async (path: string, p: Record<string, string | number> = {}) => {
    const data = await fetcher(path, p, signal);
    signal.throwIfAborted();
    return data;
  };
  const web = "/x/web-interface/",
    live = "https://api.live.bilibili.com/";
  const v: Record<string, string> = bv.test(a.video)
    ? { bvid: a.video }
    : { aid: a.video?.replace(/^av/i, "") };
  const take = (list: any) => rows(list).slice(0, a.limit);
  const slice = (list: any) => rows(list).slice(a.offset, a.offset + a.limit);
  return { get, web, live, v, take, slice, signal };
}
export const mediaTools = {
  overview: defineGatewayTool({
    name: "get_overview",
    title: "Visual video overview",
    description:
      "Segment video by scene changes and return time coverage, peaks and keyframes. Set include_images=false to skip the contact sheet.",
    input: z.strictObject(inputs.overview),
    output: outputs.overview,
  }),
  transcript: defineGatewayTool({
    name: "get_transcript",
    title: "Subtitles and transcription",
    description:
      "Read captions in a language or transcribe speech in windows of up to 60 seconds. Auto mode uses ASR if captions are absent.",
    input: z.strictObject(inputs.transcript),
    output: outputs.transcript,
  }),
  frames: defineGatewayTool({
    name: "get_frames",
    title: "Video frames",
    description:
      "Capture up to four frames within 60 seconds. Preview images may replace failed decodes; actual gives capture time.",
    input: z.strictObject(inputs.frames),
    output: outputs.frames,
  }),
};
export const tools = [
  defineTool({
    name: "resolve_link",
    title: "Resolve Bilibili IDs",
    description:
      "Extract string IDs and part number from a full Bilibili URL or code. Short links are unsupported.",
    input: z.strictObject(inputs.resolve),
    output: outputs.resolve,
    handler: (a) => resolve(a.input),
    annotations: { ...READ_ONLY, openWorldHint: false },
  }),
  defineTool({
    name: "search",
    title: "Search Bilibili",
    description:
      "Search videos, users or live rooms by keyword and return the first matches with IDs, titles and authors.",
    input: z.strictObject(inputs.search),
    output: outputs.search,
    handler: async (a, fetcher: Api) => {
      const { get, web, take } = helpers(a, fetcher);
      const d = await get(web + "wbi/search/type", {
        search_type: (
          { video: "video", user: "bili_user", live: "live_room" } as Record<
            string,
            string
          >
        )[a.type],
        keyword: a.query,
        page: 1,
      });
      return {
        type: a.type,
        items: take(d.result).map((x) => ({
          id: clip(x?.bvid ?? x?.roomid ?? x?.mid),
          title: clean(x?.title ?? x?.uname),
          author: clean(x?.author ?? x?.uname, 60),
        })),
      };
    },
  }),
  defineTool({
    name: "get_hot_search",
    title: "Trending searches",
    description: "List current search terms for query suggestions.",
    input: z.strictObject(inputs.hot_search),
    output: outputs.hot_search,
    handler: async (a, fetcher: Api) => {
      const { get, web, take, signal } = helpers(a, fetcher);
      const d = await get(web + "search/square", { limit: a.limit }).catch(
        (err) => {
          if (
            err instanceof TransportFault ||
            isRiskBlocked(err) ||
            signal.aborted
          )
            throw err;
          return {};
        },
      );
      const list = rows(d.trending?.list);
      return {
        items: take(
          list.length
            ? list
            : await get("https://s.search.bilibili.com/main/hotword"),
        )
          .map((x) => clip(x?.keyword ?? x?.show_name))
          .filter(Boolean),
      };
    },
  }),
  defineTool({
    name: "get_popular",
    title: "Popular videos",
    description:
      "List popular videos with BV and AV IDs, titles, creators and views.",
    input: z.strictObject(inputs.popular),
    output: outputs.popular,
    handler: async (a, fetcher: Api) => {
      const { get, web, take } = helpers(a, fetcher);
      return {
        items: take((await get(web + "popular", { pn: 1, ps: 20 })).list).map(
          card,
        ),
      };
    },
  }),
  defineTool({
    name: "get_video",
    title: "Video details and parts",
    description:
      "Read metadata and part IDs by BV or AV, optionally with tags. Use each cid for danmaku.",
    input: z.strictObject(inputs.video),
    output: outputs.video,
    handler: async (a, fetcher: Api) => {
      const { get, web, v, take } = helpers(a, fetcher);
      const d = await get(web + "wbi/view", v);
      return {
        ...card(d),
        pages: take(d.pages).map((x) => ({
          cid: clip(x?.cid),
          part: n(x?.page),
          title: clean(x?.part),
        })),
        tags: a.include_tags
          ? rows(await get(web + "view/detail/tag", v))
              .slice(0, 20)
              .map((x) => clip(x?.tag_name, 60))
          : [],
      };
    },
  }),
  ...Object.values(mediaTools),
  defineTool({
    name: "get_related",
    title: "Related videos",
    description: "Find recommended videos and view counts by BV or AV.",
    input: z.strictObject(inputs.related),
    output: outputs.related,
    handler: async (a, fetcher: Api) => {
      const { get, web, v, take } = helpers(a, fetcher);
      return { items: take(await get(web + "archive/related", v)).map(card) };
    },
  }),
  defineTool({
    name: "get_comments",
    title: "Video comments",
    description:
      "Read the first top-level comments with author UIDs and text by video aid.",
    input: z.strictObject(inputs.comments),
    output: outputs.comments,
    handler: async (a, fetcher: Api) => {
      const { get, take } = helpers(a, fetcher);
      return {
        items: take(
          (await get("/x/v2/reply", { type: 1, oid: a.aid, pn: 1, ps: 20 }))
            .replies,
        ).map((x) => ({
          rpid: clip(x?.rpid_str ?? x?.rpid),
          uid: clip(x?.member?.mid ?? x?.mid),
          author: clip(x?.member?.uname, 60),
          text: clip(x?.content?.message, 500),
        })),
      };
    },
  }),
  defineTool({
    name: "get_danmaku",
    title: "Timed danmaku",
    description:
      "Read scrolling comments for a part by cid and time window, with timestamps in seconds.",
    input: z.strictObject(inputs.danmaku),
    output: outputs.danmaku,
    handler: async (a, fetcher: Api) => {
      const { get } = helpers(a, fetcher);
      return danmaku(
        await get("https://comment.bilibili.com/" + a.cid + ".xml"),
        a,
      );
    },
  }),
  defineTool({
    name: "get_user",
    title: "User profile",
    description:
      "Look up nickname, bio and followers by UID, optionally including following count and level.",
    input: z.strictObject(inputs.user),
    output: outputs.user,
    handler: async (a, fetcher: Api) => {
      const { get, web } = helpers(a, fetcher);
      const d = await get(web + "card", { mid: a.uid }),
        s = a.include_stats
          ? await get("/x/relation/stat", { vmid: a.uid })
          : {},
        p = a.include_profile
          ? await get("/x/space/wbi/acc/info", { mid: a.uid })
          : {};
      return {
        uid: a.uid,
        name: clip(p.name ?? d.card?.name),
        sign: clip(p.sign ?? d.card?.sign, 500),
        followers: n(s.follower ?? d.follower),
        ...(a.include_stats ? { following: n(s.following) } : {}),
        ...(a.include_profile ? { level: n(p.level) } : {}),
      };
    },
  }),
  defineTool({
    name: "get_season",
    title: "Bangumi seasons and episodes",
    description:
      "Supply either ss or ep to page through an anime or series season with title, episode count and IDs.",
    input: z.strictObject(inputs.season),
    output: outputs.season,
    handler: async (a, fetcher: Api) => {
      const { get, web, slice } = helpers(a, fetcher);
      if (!!a.ss === !!a.ep)
        throw new Fault("Exactly one of ss or ep is required");
      const d = await get(
        "/pgc/view/web/season",
        a.ss ? { season_id: a.ss } : { ep_id: a.ep! },
      );
      return {
        ss: clip(d.season_id ?? a.ss),
        title: clean(d.title),
        total: rows(d.episodes).length,
        items: slice(d.episodes).map((x) => ({
          ep: clip(x?.id),
          cid: clip(x?.cid),
          title: clean(x?.share_copy ?? x?.long_title ?? x?.title),
        })),
      };
    },
  }),
  defineTool({
    name: "list_live_areas",
    title: "Live categories",
    description:
      "Page through live streaming categories with IDs, names and parent categories.",
    input: z.strictObject(inputs.live_areas),
    output: outputs.live_areas,
    handler: async (a, fetcher: Api) => {
      const { get, live, slice } = helpers(a, fetcher);
      const list = rows(await get(live + "room/v1/Area/getList")).flatMap((x) =>
        rows(x?.list).map((y) => ({
          id: clip(y?.id),
          parent: clip(x?.name),
          name: clip(y?.name),
        })),
      );
      return { total: list.length, items: slice(list) };
    },
  }),
  defineTool({
    name: "get_live_room",
    title: "Live room",
    description:
      "Read streaming status, audience and host UID by room ID, optionally including host name.",
    input: z.strictObject(inputs.live_room),
    output: outputs.live_room,
    handler: async (a, fetcher: Api) => {
      const { get, live } = helpers(a, fetcher);
      const init = await get(live + "room/v1/Room/room_init", { id: a.room }),
        room = clip(init.room_id),
        uid = clip(init.uid);
      const d = await get(live + "room/v1/Room/get_info", { room_id: room });
      return {
        room,
        uid,
        title: clean(d.title),
        description: clean(d.description, 500),
        status:
          (["offline", "live", "replay"] as const)[Number(d.live_status)] ??
          "unknown",
        online: n(d.online),
        ...(a.include_master
          ? {
              master: clip(
                (await get(live + "live_user/v1/Master/info", { uid })).info
                  ?.uname,
              ),
            }
          : {}),
      };
    },
  }),
].map((tool) => {
  const list = "items" in tool.output.shape;
  const output = tool.output.extend({
    freshness: freshnessSchema,
    ...(list
      ? {
          returned: num,
          limit: num,
          offset: num,
          next_offset:
            "offset" in tool.inputSchemaObj.shape ? num.nullable() : z.null(),
        }
      : {}),
  });
  if (!("handler" in tool)) return tool;
  return {
    ...tool,
    output,
    handler: async (a: any, api: Api) => {
      const data = (await tool.handler!(a, api)) as Record<string, any>;
      const offset = a.offset ?? 0,
        returned = data.items?.length;
      return {
        ...data,
        freshness: makeFreshness(0),
        ...(list
          ? {
              limit: a.limit,
              returned,
              offset,
              next_offset:
                offset + returned < data.total ? offset + returned : null,
            }
          : {}),
      };
    },
  };
});
export function fail(e: unknown) {
  const timeout = e instanceof Error && e.name === "TimeoutError";
  const error = timeout
    ? "Timeout; retry later"
    : e instanceof ToolFault
      ? e.message
      : "Read failed; check arguments or retry later";
  const code = timeout
    ? "TIMEOUT"
    : e instanceof Fault
      ? (e.code ?? "INVALID_ARGUMENTS")
      : e instanceof ToolFault
        ? "INVALID_ARGUMENTS"
        : "REQUEST_FAILED";
  const retryable =
    timeout ||
    (typeof code === "number" && (code === 429 || (code >= 500 && code < 600)));
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(toolFailure(code, error, retryable)),
      },
    ],
    ...(timeout ? { outcome: "timeout" as const } : {}),
  };
}
const execute = createExecutor<Api>(tools, { fail });
export function invoke(name: string, args: unknown, fetcher: Api = api) {
  return execute(name, args, fetcher);
}
