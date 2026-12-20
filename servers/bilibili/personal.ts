import { z } from "zod";
import { id, limit } from "./shared";
import { mix, sign } from "./wbi";
type Egress = {
  get: (url: URL) => Promise<unknown>;
  key: (value?: string) => Promise<string | null>;
};
const page = { pn: limit(10000, 1), ps: limit(20, 20) },
  video = { aid: id, cid: id };
const inputs = {
  bili_my_subtitle: z.strictObject({
    ...video,
    language: z.string().max(30).optional(),
  }),
  bili_ai_conclusion: z.strictObject({ ...video, up_mid: id }),
  bili_my_favorites: z.strictObject({ media_id: id.optional(), ...page }),
  bili_my_toview: z.strictObject({}),
  bili_my_history: z.strictObject({
    max: id.optional(),
    view_at: id.optional(),
    business: z
      .string()
      .regex(/^[a-z_]{1,32}$/)
      .optional(),
    ps: limit(30, 20),
  }),
};
const titles = [
  "登录后读取完整字幕，优先 AI 中文",
  "官方 AI 总结及分段大纲",
  "我的收藏夹（含私密）；传 media_id 列内容",
  "稍后再看",
  "观看历史，按返回的游标翻页",
];
export const personalTools = Object.entries(inputs).map(([name, s], i) => ({
  name,
  description: titles[i],
  inputSchema: z.toJSONSchema(s, { io: "input" }),
}));
const text = z.string().max(16384),
  num = z.number(),
  identifier = z.union([num, text]);
const item = z.object({
  id: identifier,
  title: text,
  bvid: text.optional(),
  media_count: num.optional(),
  attr: num.optional(),
});
const nav = "/x/web-interface/nav";
export async function personal(name: string, args: unknown, e: Egress) {
  async function api(
    path: string,
    params: Record<string, unknown> = {},
    signed = false,
  ) {
    const url = new URL(path, "https://api.bilibili.com");
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    if (signed) {
      let key = await e.key();
      if (!key) {
        const { wbi_img } = z
          .object({ wbi_img: z.object({ img_url: text, sub_url: text }) })
          .parse(await api(nav));
        key = mix(wbi_img.img_url, wbi_img.sub_url);
        await e.key(key);
      }
      sign(url, key);
    }
    return z
      .object({ code: z.literal(0), data: z.unknown() })
      .parse(await e.get(url)).data;
  }
  switch (name) {
    case "bili_my_subtitle": {
      const { language, ...v } = inputs.bili_my_subtitle.parse(args);
      const {
        subtitle: { subtitles },
      } = z
        .object({
          subtitle: z.object({
            subtitles: z
              .array(z.object({ lan: text, subtitle_url: text }))
              .max(100),
          }),
        })
        .parse(await api("/x/player/wbi/v2", v, true));
      const track =
        subtitles.find((x) => x.lan === (language ?? "ai-zh")) ??
        (!language ? subtitles[0] : undefined);
      if (!track) throw Error("NO_SUBTITLE");
      const url = new URL(track.subtitle_url, "https://aisubtitle.hdslb.com");
      if (
        url.origin !== "https://aisubtitle.hdslb.com" ||
        url.username ||
        url.password
      )
        throw Error("CDN");
      return z
        .object({
          body: z
            .array(z.object({ from: num, to: num, content: text }))
            .max(30000),
        })
        .parse(await e.get(url));
    }
    case "bili_ai_conclusion":
      return z
        .object({
          model_result: z.object({
            summary: text,
            outline: z
              .array(
                z.object({
                  title: text,
                  timestamp: num,
                  part_outline: z
                    .array(z.object({ timestamp: num, content: text }))
                    .optional(),
                }),
              )
              .nullish(),
          }),
        })
        .parse(
          await api(
            "/x/web-interface/view/conclusion/get",
            inputs.bili_ai_conclusion.parse(args),
            true,
          ),
        );
    case "bili_my_favorites": {
      const params = inputs.bili_my_favorites.parse(args);
      if (params.media_id)
        return z
          .object({ medias: z.array(item).nullable(), has_more: z.boolean() })
          .parse(await api("/x/v3/fav/resource/list", params));
      const { mid } = z.object({ mid: id }).parse(await api(nav));
      return z
        .object({ list: z.array(item).nullable(), count: num })
        .parse(await api("/x/v3/fav/folder/created/list-all", { up_mid: mid }));
    }
    case "bili_my_toview":
      inputs.bili_my_toview.parse(args);
      return z
        .object({
          list: z
            .array(
              z.object({
                aid: identifier,
                bvid: text,
                title: text,
                progress: num.optional(),
              }),
            )
            .nullable(),
          count: num,
        })
        .parse(await api("/x/v2/history/toview"));
    case "bili_my_history":
      return z
        .object({
          cursor: z.object({
            max: identifier,
            view_at: num,
            business: text,
            ps: num,
          }),
          list: z.array(
            z.object({
              title: text,
              view_at: num,
              progress: num,
              history: z.object({
                oid: identifier,
                bvid: text.optional(),
                business: text,
              }),
            }),
          ),
        })
        .parse(
          await api(
            "/x/web-interface/history/cursor",
            inputs.bili_my_history.parse(args),
          ),
        );
    default:
      throw Error("UNKNOWN_TOOL");
  }
}
