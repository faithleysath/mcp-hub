import { it, expect, vi } from "vitest";
import { personal, personalTools } from "../servers/bilibili/personal";
import { egressFetch } from "../apps/gateway/platform/egress";
import { policy } from "../packages/node-core/egress";
import { sign } from "../servers/bilibili/wbi";
import { createHash } from "node:crypto";
import type { Env } from "../apps/gateway";
it("five read-only tools use only the user channel, keyed signatures and schema checks", async () => {
  const responses: Record<string, unknown> = {
    "/x/web-interface/nav": {
      mid: 1,
      wbi_img: {
        img_url: "https://i/" + "a".repeat(32) + ".png",
        sub_url: "https://i/" + "b".repeat(32) + ".png",
      },
    },
    "/x/player/wbi/v2": {
      subtitle: {
        subtitles: [
          {
            lan: "ai-zh",
            subtitle_url: "//aisubtitle.hdslb.com/bfs/ai_subtitle/test.json",
          },
        ],
      },
    },
    "/x/web-interface/view/conclusion/get": {
      model_result: { summary: "ok", outline: [] },
    },
    "/x/v3/fav/folder/created/list-all": {
      list: [{ id: 3, title: "private" }],
      count: 1,
    },
    "/x/v3/fav/resource/list": { medias: [], has_more: false },
    "/x/v2/history/toview": { list: [], count: 0 },
    "/x/web-interface/history/cursor": {
      list: [],
      cursor: { max: 1, view_at: 1, business: "archive", ps: 20 },
    },
  };
  let key: string | null = null;
  const calls: string[] = [];
  const env = {
    get EVENTS() {
      throw Error("analytics");
    },
    USERS: {
      idFromName: (u: string) => u,
      get: (u: string) => ({
        fetch: async (_url: string, init: { body: string }) => {
          expect(u).toBe("user");
          const job = JSON.parse(init.body);
          if (job.op === "wbi") {
            key = job.key ?? key;
            return Response.json(key);
          }
          const { url, api } = policy(job.request);
          calls.push(url.pathname);
          if (url.searchParams.has("aid"))
            expect(url.searchParams.get("w_rid")).toMatch(/^[0-9a-f]{32}$/);
          return Response.json({
            data: api
              ? { code: 0, data: responses[url.pathname] }
              : { body: [{ from: 0, to: 1, content: "text" }] },
          });
        },
      }),
    },
  } as unknown as Env;
  const e = egressFetch(env, "user", "device");
  vi.stubGlobal("caches", {
    get default() {
      throw Error("cache");
    },
  });
  try {
    expect(personalTools).toHaveLength(5);
    for (const [i, t] of personalTools.entries())
      await personal(
        t.name,
        [{ aid: 1, cid: 2 }, { aid: 1, cid: 2, up_mid: 3 }, {}, {}, {}][i],
        e,
      );
    await personal("bili_my_favorites", { media_id: 3 }, e);
    expect(calls.filter((p) => p.endsWith("/nav"))).toHaveLength(2);
    responses["/x/v2/history/toview"] = { list: [{ cookie: "discard" }] };
    await expect(personal("bili_my_toview", {}, e)).rejects.toThrow();
    const url = new URL("https://api.bilibili.com/?z=3&a=2");
    sign(url, "abc");
    expect(url.searchParams.get("w_rid")).toBe(
      createHash("md5")
        .update("a=2&wts=" + url.searchParams.get("wts") + "&z=3abc")
        .digest("hex"),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
