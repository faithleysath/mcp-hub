import { afterEach, expect, it, vi } from "vitest";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { invoke, valid } from "../../servers/netease-music";
import {
  eapi,
  eapiResDecrypt,
  guestName,
  weapi,
} from "../../servers/netease-music/protocol";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const run = (key: string, args: object) => invoke(key, args);
it("encrypts WEAPI with fresh keys and signs the exact EAPI path and payload", () => {
  const a = weapi({ id: 1 });
  expect(a.encSecKey).toMatch(/^[a-f0-9]{256}$/);
  expect(a.params).not.toBe(weapi({ id: 1 }).params);
  const key = Buffer.from("e82ckenh8dichen8");
  const dec = createDecipheriv("aes-128-ecb", key, null);
  const bytes = Buffer.from(
    eapi("v2/resource/comments", { id: 1 }).params,
    "hex",
  );
  const [path, body, digest] = Buffer.concat([dec.update(bytes), dec.final()])
    .toString()
    .split("-36cd479b6b5-");
  expect(path).toBe("/api/v2/resource/comments");
  expect(JSON.parse(body)).toMatchObject({ id: 1, e_r: false });
  expect(digest).toBe(
    createHash("md5")
      .update(Buffer.from("nobody" + path + "use" + body + "md5forencrypt"))
      .digest("hex"),
  );
  const c = createCipheriv("aes-128-ecb", key, null);
  expect(
    eapiResDecrypt(
      Buffer.concat([c.update(Buffer.from('{"code":200}')), c.final()]),
    ),
  ).toBe('{"code":200}');
  expect(Buffer.from(guestName(), "base64url").toString()).toMatch(
    / [\w-]{22}==$/,
  );
});
it("reuses completed anonymous artist credentials; cools down after risk codes", async () => {
  vi.useFakeTimers();
  const f = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("register/anonimous"))
      return Response.json(
        { code: 200 },
        {
          headers: [
            ["Set-Cookie", "MUSIC_A=guest; Path=/"],
            ["Set-Cookie", "NMTID=visitor; Path=/"],
          ],
        },
      );
    if (url.includes("/simiArtist")) {
      expect(new Headers(init.headers).get("Cookie")).toContain(
        "NMTID=visitor",
      );
      return Response.json(
        url.endsWith("=3")
          ? { code: -460 }
          : { code: 200, artists: [{ id: 2, name: "乙" }] },
      );
    }
    expect(new Headers(init.headers).get("Cookie")).toBeNull();
    return Response.json({ code: 200, list: [] });
  });
  vi.stubGlobal("fetch", f);
  const lookup = (artist_id: string) =>
    run("get_artist", { action: "similar", artist_id });
  const pair = [await lookup("1"), await lookup("2")];
  expect(pair.every((r) => !r.isError)).toBe(true);
  expect(f).toHaveBeenCalledTimes(3);
  await run("get_charts", {});
  expect((await lookup("3")).isError).toBe(true);
  expect((await lookup("1")).content[0].text).toContain("BUSY");
  expect(f).toHaveBeenCalledTimes(5);
  vi.advanceTimersByTime(61000);
  expect((await lookup("1")).isError).not.toBe(true);
  expect(new Headers(f.mock.calls[5][1].headers).get("Cookie")).toBe(
    "NMTID=visitor",
  );
});
it("restricts every short-link hop and never fetches long URLs", async () => {
  const f = vi.fn();
  vi.stubGlobal("fetch", f);
  for (const input of [
    "file://music.163.com/song?id=1",
    "https://music.163.com.evil.test/song?id=1",
    "https://music.163.com@127.0.0.1/song?id=1",
    "http://[::1]/",
    "http://163cn.tv:8080/a",
  ])
    expect((await run("resolve_link", { input })).isError).toBe(true);
  expect(
    await run("resolve_link", {
      input: "分享 https://music.163.com/#/song?id=123。",
    }),
  ).toMatchObject({ structuredContent: { id: "123", type: "song" } });
  expect(f).not.toHaveBeenCalled();
  for (const location of [
    "http://169.254.169.254/",
    "//localhost/",
    "javascript:void(0)",
    "https://example.org/",
  ]) {
    f.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location } }),
    );
    expect(
      (await run("resolve_link", { input: "https://163cn.tv/a" })).isError,
    ).toBe(true);
  }
  expect(f).toHaveBeenCalledTimes(4);
  f.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { location: "https://y.music.163.com/m/song?id=1" },
    }),
  );
  expect(
    await run("resolve_link", { input: "分享《甲》 https://163cn.tv/a" }),
  ).toMatchObject({ structuredContent: { id: "1" } });
  expect(f.mock.calls[0][1].redirect).toBe("manual");
});
it("only accepts exact template identifiers and projects public fields", async () => {
  const f = vi.fn(async () =>
    Response.json({
      code: 200,
      result: [
        {
          id: 1,
          name: "甲",
          url: "private",
          mp3Url: "private",
          brs: ["private"],
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", f);
  for (const args of [
    { api_id: "../login" },
    { api_id: "constructor" },
    { api_id: "__proto__" },
    { api_id: "song/enhance/player/url" },
    { api_id: "mv_picks", path: "/user" },
    { api_id: "playlist_stats", id: "../1" },
    { api_id: "mv_picks", url: "https://localhost/" },
  ])
    expect((await run("call_read_api", args)).isError).toBe(true);
  expect(f).not.toHaveBeenCalled();
  expect(
    (await run("call_read_api", { api_id: "exclusive_titles" })).content[0]
      .text,
  ).not.toContain("private");
  expect(f).toHaveBeenCalledOnce();
});
it("rejects poisoned, incomplete and empty data and defers cache writes", async () => {
  for (const value of [
    { items: [] },
    { name: "Разные артисты.." },
    { partial: true },
  ])
    expect(valid(value)).toBe(false);
  const f = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: -462 }))
    .mockResolvedValueOnce(
      Response.json({
        code: 200,
        playlist: { id: 1, name: "甲", trackCount: 20, trackIds: [] },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        code: 200,
        data: { artist: { name: "Разные артисты..", musicSize: 0 } },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ code: 200, list: [{ id: 1, name: "甲" }] }),
    );
  vi.stubGlobal("fetch", f);
  const store = {
    match: vi.fn(async () => undefined),
    put: vi.fn(async () => {}),
  };
  for (const [key, args] of [
    ["get_charts", {}],
    ["get_playlist", { playlist_id: "1" }],
    ["get_artist", { artist_id: "1" }],
  ] as const)
    expect((await invoke(key, args, store)).isError).toBe(true);
  expect(store.put).not.toHaveBeenCalled();
  const waitUntil = vi.fn();
  await invoke("get_charts", {}, store, undefined, undefined, {
    waitUntil,
  } as unknown as ExecutionContext);
  expect(waitUntil).toHaveBeenCalledOnce();
  expect(store.put).toHaveBeenCalledWith(
    expect.stringMatching(/\/[a-f\d]{64}$/),
    expect.any(Response),
  );
});
it("keeps separate timestamp tracks and bounds a single oversize UTF-8 line", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      code: 200,
      yrc: { lyric: "[1000,20](1000,20,0)字" },
      ytlrc: { lyric: "[00:01]甲" },
      yromalrc: { lyric: "[00:01]zi" },
      lrc: { lyric: "🎵".repeat(50000) },
    }),
  );
  expect(
    await run("get_lyrics", { song_id: "1", mode: "word_by_word" }),
  ).toMatchObject({
    structuredContent: {
      format: "yrc",
      items: ["[1000,20](1000,20,0)字"],
      translation_lines: ["[00:01]甲"],
      romanization_lines: ["[00:01]zi"],
    },
  });
  const r = await run("get_lyrics", { song_id: "1" });
  expect(r).toMatchObject({ structuredContent: { truncated: true } });
  expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(48 * 1024);
  expect(r.content[0].text).not.toContain("�");
});
