import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { buildSync } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import { migrate } from "../migrations";
import { createAppAccountPort } from "../../gateway/policy/app-accounts";
import { createLeasePort } from "../../gateway/policy/leases";
import { snapshotStore } from "../../servers/netease-music/storage/snapshots";
import { musicCache } from "../../servers/netease-music/storage/cache";
import { stateStore } from "../../servers/netease-music/storage/state";
import { playlistTagSchema } from "../../servers/netease-music/constants";
import {
  accountSchemas,
  refreshDue,
} from "../../servers/netease-music/account/workflow";
import { get_playlist } from "../../servers/netease-music/tools/playlist";
import { decode } from "../../servers/netease-music/protocol/crypto-eapi";
import { meter } from "../support/d1";
import { bytes, evidence, playlistRows, within } from "../support/scale";
import { createProtocol } from "../../servers/netease-music/protocol/lanes";
let mf: Miniflare, db: D1Database, music: D1Database;
const slug = "netease-music";
const port = (seed = 1) =>
  createAppAccountPort(
    { DB: db, CREDENTIAL_ENC_KEY: Buffer.alloc(32, seed).toString("base64") },
    slug,
    accountSchemas,
  );
const identity = {
  account_id: "123",
  display_name: null,
  credentials: { MUSIC_U: "synthetic-only-value" },
};
const start = async () => ({ secret: { key: "test" }, url: "local" });
const confirmed = async () => ({ status: "confirmed" as const, identity });
beforeAll(async () => {
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 import {Buffer} from 'node:buffer';
 import {weapi} from './servers/netease-music/protocol/crypto-weapi';
 import {eapi,decode} from './servers/netease-music/protocol/crypto-eapi';
 import {guestName} from './servers/netease-music/protocol/device';
 import {createAppAccountPort} from './gateway/policy/app-accounts';
 export default {async fetch(_,env){
 const schema={parse(v){if(typeof v!=='string')throw Error();return v}};
 const vault=createAppAccountPort({DB:env.DB,CREDENTIAL_ENC_KEY:Buffer.alloc(32,3).toString('base64')},'netease-music',{credentials:schema,qr:schema});
 await vault.connectCookie(async()=>({credentials:'synthetic',account_id:'1',display_name:null}));
 const roundTrip=(await vault.current())?.credentials==='synthetic';
 await vault.disconnect();
 return Response.json({roundTrip,web:weapi({x:1},'0123456789abcdef'),app:eapi('/api/test',{x:1}),decoded:decode(Buffer.from('3727608801dc00f6f0bcd388f24799d1d0cb333fb97328516fb0c72cd7db1b8e6aa3b102fbe7296ab0db9ea5c46ad12b','hex'),true),guest:guestName('abc')})}}`,
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      ...compatibility,
      modules: [
        {
          type: "ESModule",
          path: "vectors.mjs",
          contents: bundle.outputFiles[0]!.text,
        },
      ],
      d1Databases: ["DB", "NETEASE_DB"],
    }),
  );
  const get = async (name: string): Promise<D1Database> => {
    const binding: unknown = await mf.getD1Database(name);
    return binding as D1Database;
  };
  db = await get("DB");
  music = await get("NETEASE_DB");
  await migrate(db, "DB");
  await migrate(music, "NETEASE_DB");
  await db
    .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
    .bind("owner", "test", Date.now() + 600000)
    .run();
});
afterAll(async () => mf.dispose());
it("runs fixed protocol vectors including encrypted gzip inside workerd", async () => {
  expect(await (await mf.dispatchFetch("https://example.test")).json()).toEqual(
    {
      roundTrip: true,
      web: {
        params: "3OsEanJwRFCxZOhxVnlUdJpVmZp1qNM08tCT103aK4s=",
        encSecKey:
          "35701388baf89fed412e11269b9c76625d095ecaf17f03fa018abe19ea2d38b949debf242ee39a71ca1f6cda71b1b86a45aa909ee27f7e78e267d34e732f0de948206c3340a788d0003372183e2f753c1f78b66ac23d134ac1fc9b993156520ea826b8aa89a962d4491b4b8d7e08738e1da9b07aa39bf4a7ef0b1c210728cd52",
      },
      app: {
        params:
          "4DC723619A991588865191FD2F319BADAADC72592913FF72DFBC1BC9424CDA069E978D425F818C71D01CBD140BE0E49F57B986419D00275F41501849FC541582E8CCB7AE8E98F504F80252B0A9B85D60",
      },
      decoded: { code: 200 },
      guest: "YWJjIHlmSG5YeDg0YjY0Z3RxZFNhTTlFMUE9PQ==",
    },
  );
});
it("shares short-lived guest registration across calls without sending user credentials", async () => {
  const device = await stateStore(music).device();
  const send = vi.fn(
    async ({ endpoint, cookie }: { endpoint: string; cookie: string }) => {
      if (endpoint === "register")
        return { data: { code: 200 }, cookies: ["MUSIC_A=guest-test"] };
      expect(cookie).toBe("MUSIC_A=guest-test");
      return { data: { code: 200 }, cookies: [] };
    },
  );
  const read = () =>
    createProtocol({ send }, device).anon.request(
      "search",
      {},
      new AbortController().signal,
    );
  await Promise.all([read(), read()]);
  await read();
  expect(
    send.mock.calls.filter(([s]) => s.endpoint === "register"),
  ).toHaveLength(1);
});
it("classifies intelligence errors before inspecting song data", async () => {
  const send = async () => ({
    data: { code: "-460", reason: {} },
    cookies: [],
  });
  const api = createProtocol({ send }, await stateStore(music).device()).user(
    identity.credentials,
    async () => {},
  );
  await expect(
    api.request("intelligence", {}, new AbortController().signal),
  ).rejects.toMatchObject({ code: "RISK_REJECTED", upstreamCode: -460 });
});
it("runs the write guard before dispatch and classifies cloud and social refusals", async () => {
  const device = await stateStore(music).device();
  for (const [endpoint, code] of [
    ["cloudMatch", 400],
    ["nosAlloc", 250],
    ["avatar", 250],
    ["cover", 250],
    ["cloudPublish", 250],
    ["likeResource", 250],
    ["unlikeResource", 250],
    ["followUser", 250],
    ["unfollowUser", 400],
  ] as const) {
    const guard = vi.fn(async () => {});
    const send = vi.fn(async () => ({ data: { code }, cookies: [] }));
    const api = createProtocol({ send }, device).user(
      identity.credentials,
      guard,
    );
    await expect(
      api.request(endpoint, { id: "2" }, new AbortController().signal),
    ).rejects.toMatchObject({
      code: code === 400 ? "UPSTREAM_REJECTED" : "RISK_REJECTED",
      upstreamCode: code,
    });
    expect(guard).toHaveBeenCalledBefore(send);
    expect(send).toHaveBeenCalledOnce();
  }
});
it("rejects unknown tags and never retries mutations", async () => {
  expect(playlistTagSchema.safeParse("华语").success).toBe(true);
  expect(playlistTagSchema.safeParse("unknown").success).toBe(false);
  const send = vi.fn(async () => {
    throw Error("timeout");
  });
  const api = createProtocol({ send }, await stateStore(music).device()).user(
    identity.credentials,
    async () => {},
  );
  const signal = new AbortController().signal;
  await expect(
    api.request("tags", { tags: ["unknown"] }, signal),
  ).rejects.toThrow();
  await expect(
    api.request("playback_url", { ids: Array(6).fill("1") }, signal),
  ).rejects.toThrow();
  await expect(api.request("like", { id: "1" }, signal)).rejects.toThrow(
    "timeout",
  );
  expect(send).toHaveBeenCalledTimes(1);
});
it("claims polls once, fences cancel, replacement and replay", async () => {
  const a = port(),
    b = port();
  await a.disconnect();
  const { attempt_id: id } = await a.startQr("owner", start);
  const unused = vi.fn(confirmed);
  await b.pollQr("other", id, unused);
  await a.pollQr("owner", id, async () => {
    await b.pollQr("owner", id, unused);
    await b.cancelQr("owner", id);
    return confirmed();
  });
  expect(unused).not.toHaveBeenCalled();
  expect(await a.current()).toBeNull();
  const first = await a.startQr("owner", start),
    second = await b.startQr("owner", start);
  expect((await a.pollQr("owner", first.attempt_id, unused)).status).toBe(
    "failed",
  );
  expect((await a.pollQr("owner", second.attempt_id, confirmed)).status).toBe(
    "confirmed",
  );
  expect((await b.pollQr("owner", second.attempt_id, unused)).status).toBe(
    "confirmed",
  );
  expect(unused).not.toHaveBeenCalled();
  await b.disconnect();
  expect(
    (await a.pollQr("owner", second.attempt_id, unused)).account,
  ).toBeNull();
  expect(
    await db
      .prepare("SELECT 1 FROM app_auth_sessions WHERE secret_enc IS NOT NULL")
      .first(),
  ).toBeNull();
});
it("blocks a late QR after logout and a stale cookie verification after disconnect", async () => {
  const a = port();
  await a.disconnect();
  await db
    .prepare("INSERT INTO web_sessions VALUES('temp','test',?)")
    .bind(Date.now() + 60000)
    .run();
  const { attempt_id } = await a.startQr("temp", start);
  await a.pollQr("temp", attempt_id, async () => {
    await db
      .prepare("DELETE FROM web_sessions WHERE session_hash='temp'")
      .run();
    return confirmed();
  });
  expect(await a.current()).toBeNull();
  expect(
    await a.connectCookie(async () => {
      await port().disconnect();
      return identity;
    }),
  ).toBe(false);
});
it("preserves encrypted data on failure and fences late verify, refresh and expiration", async () => {
  const a = port();
  await a.connectCookie(async () => identity);
  const previous = (await a.current())!;
  const cipher = async () =>
    db
      .prepare("SELECT credentials_enc FROM app_accounts")
      .first<string>("credentials_enc");
  const original = await cipher();
  expect(original?.includes(identity.credentials.MUSIC_U)).toBe(false);
  await expect(port(2).current()).rejects.toThrow("CREDENTIAL_UNAVAILABLE");
  await expect(
    a.connectCookie(async () => {
      throw Error("invalid");
    }),
  ).rejects.toThrow();
  expect(await cipher()).toBe(original);
  const lease = (await createLeasePort(db, slug)("refresh", 30000))!;
  expect(await a.refresh(previous, identity, lease)).toBe(true);
  expect((await cipher()) === original).toBe(false);
  expect(await a.invalidate(previous)).toBe(false);
  const fresh = (await a.current())!;
  await a.connectCookie(async () => ({ ...identity, account_id: "456" }));
  expect((await a.current())!.binding_epoch).toBe(fresh.binding_epoch + 1);
  expect(await a.verify(fresh, identity)).toBe(false);
  await a.disconnect();
  expect(await a.refresh(fresh, identity, lease)).toBe(false);
  expect(await a.current()).toBeNull();
  await lease.release();
});
it("refreshes once when due and reuses the resulting credentials", async () => {
  const a = port(),
    b = port();
  await a.connectCookie(async () => identity);
  const current = (await a.current())!;
  const signal = new AbortController().signal;
  await db
    .prepare("UPDATE app_accounts SET connected_at=1 WHERE slug=?")
    .bind(slug)
    .run();
  const refresh = vi.fn(async () => {
    await expect(
      b.refreshIfDue(refreshDue, async () => identity, signal),
    ).rejects.toThrow("BUSY");
    return identity;
  });
  await a.refreshIfDue(refreshDue, refresh, signal);
  const result = await b.refreshIfDue(refreshDue, refresh, signal);
  expect(result?.binding_epoch).toBe(current.binding_epoch);
  expect(result?.row_version).toBe(current.row_version + 1);
  expect(refresh).toHaveBeenCalledTimes(1);
});
it("coordinates separate instances and rejects stale holders", async () => {
  const a = createLeasePort(db, slug),
    b = createLeasePort(db, slug);
  const first = (await a("playlists", 30000))!;
  expect(await b("playlists", 30000)).toBeNull();
  await db
    .prepare("UPDATE leases SET expires_at=0 WHERE key=?")
    .bind(first.key)
    .run();
  const second = (await b("playlists", 30000))!;
  await first.release();
  await expect(first.check()).rejects.toThrow();
  await second.check();
  await second.release();
});
it("isolates projections, invalidates in-flight fills and strips extra response fields", async () => {
  const state = stateStore(music);
  await state.device();
  await state.project(3, 1, "4");
  expect(await state.summary(2)).toBeNull();
  const cache = (epoch: number) =>
    musicCache(
      music,
      epoch
        ? { lane: "user", binding_epoch: epoch }
        : { lane: "anon", binding_epoch: 0 },
    );
  const lookup = (epoch: number) => cache(epoch).lookup("p", "tracks", "");
  const stale = await lookup(1);
  if (stale.hit) throw Error();
  await cache(1).invalidate("p");
  const fresh = await lookup(1);
  if (fresh.hit) throw Error();
  const tracks = [{ id: "1", extra: "private" }];
  expect(await fresh.fill(tracks)).toBe(true);
  expect(await stale.fill([])).toBe(false);
  expect(await lookup(1)).toMatchObject({ hit: true, value: [{ id: "1" }] });
  expect(JSON.stringify(await lookup(1))).not.toContain("private");
  await cache(1).invalidate("p");
  const pending = await lookup(1);
  if (pending.hit) throw Error("expected pending fill in old epoch");
  const next = await lookup(2);
  if (next.hit) throw Error("old cache visible to new epoch");
  expect(await next.fill([{ id: "2" }])).toBe(true);
  expect(await pending.fill(tracks)).toBe(true);
  expect(await lookup(1)).toMatchObject({ hit: true, value: [{ id: "1" }] });
  expect(await lookup(2)).toMatchObject({ hit: true, value: [{ id: "2" }] });
  expect((await lookup(0)).hit).toBe(false);
});
it("scale playlist compares hot keyword and unfiltered journeys", async () => {
  const rows = playlistRows();
  const names = new Map(
    rows.map((x) => [x.id, (x.match ? "中" : "乙") + "测".repeat(158) + "🧩"]),
  );
  const playlist_id = "9200000000000000001";
  const rawIds = (value: unknown) =>
    decode(
      Buffer.from(JSON.stringify(value).replace(/"(\d{19})"/g, "$1")),
      false,
    );
  let duplicate = true;
  const request = vi.fn(
    async (endpoint: string, input: Record<string, unknown>) => {
      if (endpoint === "playlist")
        return rawIds({
          playlist: {
            id: playlist_id,
            trackCount: rows.length,
            trackIds: rows.map(({ id, at }, i) => ({
              id: duplicate && i === 1 ? rows[0]!.id : id,
              at,
            })),
          },
        });
      if (endpoint !== "tracks") throw Error("unexpected");
      const ids = JSON.parse(String(input.c)) as { id: string }[];
      return rawIds({
        songs: ids.reverse().map(({ id }) => ({ id, name: names.get(id) })),
        privileges: ids.slice(2),
      });
    },
  );
  const why = (step: number, category: string, limit: number) =>
    evidence("scale playlist", 2000, step, category, limit);
  const m = meter(music, why(0, "SCAN", 0), ["netease_cache"]);
  const ctx = {
    sessionStatus: "anon",
    readBytes: vi.fn(),
    now: Date.now,
    signal: new AbortController().signal,
    anon: { request },
    user: null,
    publicCache: musicCache(m.db, { lane: "anon", binding_epoch: 0 }),
  };
  const read = (offset: number, keyword: boolean) =>
    get_playlist(
      {
        playlist_id,
        view: keyword ? "filter_tracks" : "tracks",
        ...(keyword ? { query: "中" } : {}),
        offset,
        limit: 30,
      },
      ctx,
    );
  await expect(read(0, true)).rejects.toThrow("INCOMPLETE_PLAYLIST");
  duplicate = false;
  await read(0, true);
  request.mockClear();
  for (const keyword of [false, true]) {
    const expected = rows.filter((x) => !keyword || x.match);
    const limit = keyword ? 4100 : 65;
    const start = m.cost.read,
      writes = m.cost.written;
    let peak = 0,
      offset = 0,
      pages = 0;
    while (offset < expected.length) {
      const before = m.cost.read;
      const page = await read(offset, keyword);
      const msg = why(offset, keyword ? "keyword" : "plain", limit);
      const count = page.items.length;
      within(count, 30, msg);
      bytes(page.items, 14500, why(offset, "compact", 14500));
      expect(
        page.items.map((x) => x.id),
        msg,
      ).toEqual(expected.slice(offset, offset + count).map((x) => x.id));
      expect(
        page.items.every((x) => x.name?.length === 159),
        msg,
      ).toBe(true);
      offset += count;
      expect(page.next_offset, msg).toBe(
        offset === expected.length ? null : offset,
      );
      const readRows = m.cost.read - before;
      within(readRows, limit, msg);
      peak = Math.max(peak, readRows);
      pages++;
    }
    console.info("playlist", keyword, pages, peak, m.cost.read - start);
    const cap = keyword ? 25000 : 5000;
    within(m.cost.read - start, cap, why(pages, "journey", cap));
    expect(m.cost.written, why(pages, "writes", 0)).toBe(writes);
  }
  const dated = await get_playlist(
    { playlist_id, view: "filter_tracks", since: 1, limit: 30 },
    ctx,
  );
  expect(dated.items.map((x) => x.id)).toEqual(
    rows
      .filter((x) => x.at)
      .slice(0, dated.items.length)
      .map((x) => x.id),
  );
  expect(request).not.toHaveBeenCalled();
  await m.explain();
}, 15000);

it("requires a verified ordered snapshot, rejects foreign edits, consumes undo and trims synchronously", async () => {
  const s = snapshotStore(music, 1),
    deadline = Date.now() + 45000;
  const id = await s.prepare("1", "add", ["1"], ["1", "2"]);
  expect(await s.confirm("1", id, ["2", "1"], deadline)).toBe(false);
  expect(await s.list()).toEqual([]);
  expect(await s.confirm("1", id, ["1", "2"], deadline)).toBe(true);
  await expect(
    snapshotStore(music, 2).undo("1", id, ["1", "2"]),
  ).rejects.toThrow();
  await expect(s.undo("1", id, ["2", "1"])).rejects.toThrow();
  const diff = await s.undo("1", id, ["1", "2"]);
  expect(diff.remove).toEqual(["2"]);
  expect(diff.add).toEqual([]);
  expect(diff.reorder).toBe(false);
  expect(await s.confirm("1", await diff.prepare(), ["1"], deadline)).toBe(
    true,
  );
  await expect(s.undo("1", id, ["1", "2"])).rejects.toThrow();
  await music
    .prepare("UPDATE netease_playlist_snapshots SET created_at=0")
    .run();
  expect(await s.list()).toEqual([]);
  for (let i = 0; i < 31; i++) await s.prepare("1", "add", [], ["1"]);
  expect(
    await music
      .prepare("SELECT count(*) n FROM netease_playlist_snapshots")
      .first("n"),
  ).toBe(30);
});
