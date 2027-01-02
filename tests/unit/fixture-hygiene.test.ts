import { readFileSync, readdirSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import {
  decodeDirectory,
  decodeFallback,
  decodeSummaries,
} from "../../servers/tomato-novel/protocol/engine-public";
import { requireJson } from "../../servers/tomato-novel/protocol/json";
import {
  decodeShelf,
  decodeDetails,
} from "../../servers/tomato-novel/tools/user/shelf";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";
import {
  endpoints,
  type BusinessEndpoint,
} from "../../servers/netease-music/protocol/endpoints";
import { checkEnvelope } from "../../servers/netease-music/protocol/lanes";
import {
  decodePlaylist,
  decodePlaylistMetadata,
  decodePlaylistOwner,
  decodeTracks,
  decodeIntelligence,
} from "../../servers/netease-music/tools/playlist";
import { decode } from "../../servers/netease-music/protocol/crypto-eapi";

const big = "9007199254740993";
const root = "tests/fixtures/";
const tomato = ["API-089", "API-092", "API-123", "API-130", "API-157"] as const;
const music = [
  "playlist",
  "privatePlaylist",
  "tracks",
  "intelligence",
] as const;
import {
  variants,
  fixture,
  contractKey,
} from "../../scripts/contracts/registry";
const paths = new Set(variants.map((v) => fixture(v).slice(root.length)));
function samples(id: string) {
  const v = variants.find((x) => x.id === id)!;
  return JSON.parse(readFileSync(fixture(v), "utf8"))[contractKey(v)];
}
const tokens = {
  "API-089":
    '{"code":0,"data":{"item_data_list":[{"item_id":9007199254740993,"title":"章甲","extra":true}],"toc_md5":"a"}}',
  "API-092":
    '{"code":0,"data":[{"item_id":9007199254740993,"summary":"乙"},{"item_id":1,"abstract":"甲"}]}',
  "API-157":
    '{"code":0,"data":{"item_list":[{"id":9007199254740993,"item_title":"章乙"}]}}',
  "API-123":
    '{"code":0,"data":{"book_shelf_info_all":[{"book_id":9007199254740993,"group_name":"组合甲"}]}}',
  "API-130":
    '{"code":"0","data":{"detail_list":[{"book_id":9007199254740993,"book_name":"合成甲","author":"合成乙"}]}}',
  playlist:
    '{"code":200,"playlist":{"id":7,"trackCount":2,"trackIds":[{"id":9007199254740993,"at":1},{"id":1}],"extra":true}}',
  tracks:
    '{"code":200,"songs":[{"id":9007199254740993,"name":"合成音符甲"}],"privileges":[{"id":1,"st":-100},{"id":9007199254740993,"pl":1}]}',
  privatePlaylist:
    '{"code":200,"playlist":{"id":7,"userId":2,"creator":{"userId":2},"trackCount":1,"trackIds":[{"id":9007199254740993}]}}',
  intelligence:
    '{"code":"200","data":{"list":[{"songInfo":{"id":9007199254740993},"recommended":true}]}}',
};
import { unsafe } from "../../scripts/contracts/hygiene";
it("scans every fixture, including escaped values and unregistered files", () => {
  const files = readdirSync(root, { recursive: true, withFileTypes: true });
  const golden = [];
  for (const file of files) {
    if (file.isDirectory()) continue;
    const path = file.parentPath + "/" + file.name;
    expect(file.isFile() && statSync(path).size <= 64 * 1024, path).toBe(true);
    const raw = readFileSync(path, "utf8");
    const decoded = JSON.stringify(JSON.parse(raw));
    expect(unsafe(raw) || unsafe(decoded), path).toBe(false);
    const name = path.slice(root.length);
    if (/^tomato\/[^/]+\.json$/.test(name)) {
      expect(
        /\d{17,}|"encode_user_id":"(?!anon-\d+")|"user_name":"(?!合成读者\d+")/.test(
          decoded,
        ),
        path,
      ).toBe(false);
    } else {
      expect(/https?:\/\//i.test(decoded), path).toBe(false);
      golden.push(name);
    }
  }
  expect(golden.sort()).toEqual([...paths].sort());
});
it("flags external hosts and credential fields", () => {
  for (const s of [
    "cookie",
    "access_token",
    "Bearer x",
    "https://cdn.example.invalid.other/1",
  ])
    expect(unsafe(s)).toBe(true);
});
it.each(tomato)(
  "%s validates fixtures and preserves unquoted integer IDs",
  (key) => {
    const { full, empty, rejected, invalid } = samples(key);
    const read = (raw: unknown) => {
      switch (key) {
        case "API-089":
          return decodeDirectory(raw, []).item_data_list.map((x) =>
            String(x.item_id ?? x.id),
          );
        case "API-157":
          return decodeFallback(raw, []).map((x) => String(x.item_id ?? x.id));
        case "API-092":
          return decodeSummaries(raw, ["1", big], []).map((x) => x.item_id);
        case "API-123":
          return decodeShelf(raw, []).map((x) => String(x.book_id));
        case "API-130":
          return decodeDetails(raw, ["1", big], []).map((x) =>
            String(x.book_id),
          );
      }
    };
    expect(read(full)).toEqual(key === "API-092" ? [big, "1"] : [big]);
    expect(read(parseBigIntJson(tokens[key]))).toEqual(read(full));
    expect(read(empty)).toEqual([]);
    expect(() => read(rejected)).toThrowError(
      expect.objectContaining({
        opts: expect.objectContaining({ upstreamCode: expect.any(Number) }),
      }),
    );
    expect(() => read(invalid)).toThrow(/shape/);
    expect(() => read({ code: 110001 })).toThrowError(
      expect.objectContaining({
        code: "RATE_LIMITED",
        opts: expect.objectContaining({
          retryable: true,
          upstreamCode: 110001,
        }),
      }),
    );
    if (key === "API-092")
      expect(
        [
          '{"code":0,"data":{"summary_item_data":{"1":"甲"}}}',
          '{"code":0,"data":[{"item_id":9007199254740993,"summary":"乙"}]}',
          '{"code":0,"data":{"1":{"item_summary":"甲"}}}',
        ].map((x) => read(parseBigIntJson(x))),
      ).toEqual([["1"], [big], ["1"]]);
    for (const code of [
      null,
      0.5,
      Number.MAX_SAFE_INTEGER + 1,
      "",
      "   ",
      false,
      undefined,
      "110001",
      "103006",
      "1",
      "ok",
      ...(key === "API-130" ? [] : ["0"]),
    ]) {
      const value: { code?: unknown } = { ...(full as object), code };
      if (code === undefined) delete value.code;
      expect(() => read(value)).toThrow(/shape/);
    }
    for (const value of [{}, { code: 0 }, { code: 0, data: null }])
      expect(() => read(value)).toThrow(/shape/);
  },
);
it("ignores summary map metadata without accepting malformed or foreign chapters", () => {
  const read = (data: unknown) => decodeSummaries({ code: 0, data }, ["1"], []);
  const meta = { revision: 5, extra: { enabled: true } };
  expect(read({ ...meta, "1": { summary: "甲" } })).toEqual([
    { item_id: "1", summary: "甲" },
  ]);
  for (const data of [
    {},
    meta,
    { summary_item_data: { summary_item_data: { "1": "甲" } } },
    [
      { item_id: 1, summary: "a" },
      { item_id: "1", summary: "b" },
    ],
    { "1": { summary: "甲", content: null } },
    { ...meta, "1": 42 },
    { ...meta, "2": "乙" },
    { summary_item_data: 42 },
  ])
    expect(() => read(data)).toThrow(/shape/);
});
it("distinguishes HTTP and decoding failures and rejects ambiguous attribution", () => {
  for (const reply of [
    { status: 502, json: { code: 0 } },
    { status: 200, json: null },
  ])
    expect(() => requireJson(reply, [])).toThrow(/HTTP or JSON/);
  for (const data of [
    ["only one"],
    [{ item_id: 3, summary: "x" }],
    { "1": { item_id: 2, summary: "x" } },
    [{ item_id: 1, summary: "a" }, "b"],
  ])
    expect(() => decodeSummaries({ code: 0, data }, ["1", "2"], [])).toThrow(
      /shape/,
    );
  expect(
    decodeSummaries({ code: 0, data: ["a", "b"] }, ["1", "2"], []),
  ).toEqual([
    { item_id: "1", summary: "a" },
    { item_id: "2", summary: "b" },
  ]);
  expect(() =>
    decodeDetails(
      { code: 0, data: { detail_list: [{ book_id: 2, book_name: "甲" }] } },
      ["1"],
      [],
    ),
  ).toThrow(/shape/);
});
it.each(music)(
  "%s resolves by lane and classifies before decoding details",
  (key) => {
    const { full, empty, rejected, invalid } = samples(key);
    expect(endpoints[key]).toMatchObject({
      channel: "eapi",
      lane: key === "tracks" || key === "playlist" ? "anon" : "user",
      write: false,
      auth: false,
    });
    const read = (raw: unknown) => {
      const data = checkEnvelope(raw, { stringCode: key === "intelligence" });
      switch (key) {
        case "tracks":
          return decodeTracks(data, ["1", big]).map((x) => x.id);
        case "intelligence":
          return decodeIntelligence(data).map((x) => x.song.id);
        default:
          return decodePlaylist(data, "7").rows.map((x) => x.id);
      }
    };
    expect(read(full)).toEqual(key === "playlist" ? [big, "1"] : [big]);
    expect(read(decode(Buffer.from(tokens[key]), true))).toEqual(read(full));
    expect(read(empty)).toEqual([]);
    expect(() => read(rejected)).toThrowError(
      expect.objectContaining({ upstreamCode: expect.any(Number) }),
    );
    expect(() => read(invalid)).toThrow(/INVALID_RESPONSE|INCOMPLETE_PLAYLIST/);
    for (const code of [301, 405, -460, 250, -462, 8821])
      expect(() => read({ code })).toThrowError(
        expect.objectContaining({ upstreamCode: code }),
      );
    if (key !== "intelligence")
      expect(() => read({ ...(full as object), code: "200" })).toThrow(
        "INVALID_RESPONSE",
      );
  },
);
it("rejects mismatched playlist identity", () => {
  const p = {
    id: 7,
    trackCount: 0,
    trackIds: [],
    creator: { userId: 1 },
    userId: 2,
  };
  expect(() => decodePlaylist({ playlist: p }, "7")).toThrow(
    "INVALID_RESPONSE",
  );
  expect(() => decodePlaylist({ playlist: { ...p, userId: 1 } }, "8")).toThrow(
    "INVALID_RESPONSE",
  );
});
it("accepts owner-only metadata for management but never as an empty playlist", () => {
  const raw = { code: 200, playlist: { id: 7, userId: 2 } };
  expect(decodePlaylistOwner(raw, "7")).toBe("2");
  expect(() => decodePlaylist(raw, "7")).toThrow("INVALID_RESPONSE");
  expect(() =>
    decodePlaylistOwner(
      { playlist: { ...raw.playlist, creator: { userId: 3 } } },
      "7",
    ),
  ).toThrow("INVALID_RESPONSE");
});
type Assert<T extends true> = T;
export type TypeChecks = [
  Assert<"playlist" | "tracks" extends BusinessEndpoint<"anon"> ? true : false>,
  Assert<
    "privatePlaylist" | "intelligence" extends BusinessEndpoint<"user">
      ? true
      : false
  >,
  Assert<
    Extract<
      BusinessEndpoint<"anon">,
      "privatePlaylist" | "verify" | "like"
    > extends never
      ? true
      : false
  >,
];
it("keeps nullable and safe-integer boundaries distinct across directory and shelf reads", () => {
  const bad = Number.MAX_SAFE_INTEGER + 1;
  for (const row of [
    { id: 1, item_id: null },
    { id: bad },
    { item_id: -1 },
    { id: "1".repeat(25) },
    { id: 1, title: null },
    { id: 1, item_title: 0 },
  ]) {
    expect(() =>
      decodeDirectory({ code: 0, data: { item_data_list: [row] } }, []),
    ).toThrow(/shape/);
    expect(() =>
      decodeFallback(
        { code: 0, data: { item_list: [row], item_data_list: [] } },
        [],
      ),
    ).toThrow(/shape/);
  }
  expect(() =>
    decodeFallback(
      { code: 0, data: { item_list: null, item_data_list: [] } },
      [],
    ),
  ).toThrow(/shape/);
  expect(
    decodeDirectory(
      { code: 0, data: { item_data_list: [{ id: 0 }], toc_md5: null } },
      [],
    ).item_data_list,
  ).toHaveLength(1);
  const shelf = (...rows: unknown[]) =>
    decodeShelf({ code: 0, data: { book_shelf_info_all: rows } }, []);
  expect(() => decodeShelf({ code: 0, data: {} }, [])).toThrow(/shape/);
  expect(() => shelf({ book_id: 1 }, { book_id: "1" })).toThrow(/shape/);
  for (const row of [
    { book_id: 1, group_name: 0 },
    { book_id: 1, serial_count: bad },
    { book_id: null },
  ])
    expect(() => shelf(row)).toThrow(/shape/);
  expect(
    shelf({ book_id: 1, group_name: null, serial_count: -1 }),
  ).toHaveLength(1);
  const detail = (...rows: unknown[]) =>
    decodeDetails({ code: "0", data: { detail_list: rows } }, ["1"], []);
  const book = { book_id: 1, author: "甲", abstract: null, serial_count: "1" };
  expect(detail(book)).toHaveLength(1);
  expect(() => detail(book, book)).toThrow(/shape/);
  for (const row of [
    { ...book, author: " " },
    { ...book, abstract: false },
    { ...book, serial_count: bad },
  ])
    expect(() => detail(row)).toThrow(/shape/);
});
it("separates playlist metadata, completeness, and track membership", () => {
  const p = { id: 7, trackCount: 1 };
  expect(decodePlaylistMetadata({ playlist: p }, "7").trackCount).toBe(1);
  expect(() => decodePlaylist({ playlist: p }, "7")).toThrow(
    "INVALID_RESPONSE",
  );
  for (const playlist of [
    { ...p, trackIds: [] },
    { ...p, trackCount: 2, trackIds: [{ id: 1 }, { id: "1" }] },
  ])
    expect(() => decodePlaylist({ playlist }, "7")).toThrow(
      "INCOMPLETE_PLAYLIST",
    );
  for (const track of [
    { id: null },
    { id: 1, at: 1.2 },
    { id: -1 },
    { id: 1, at: Number.MAX_SAFE_INTEGER + 1 },
  ])
    expect(() =>
      decodePlaylist({ playlist: { ...p, trackIds: [track] } }, "7"),
    ).toThrow("INVALID_RESPONSE");
  for (const songs of [[{ id: 9 }], [{ id: 1 }, { id: "1" }]])
    expect(() => decodeTracks({ songs }, ["1"])).toThrow("INVALID_RESPONSE");
  expect(decodeTracks(samples("tracks").full, [big])).toMatchObject([
    { id: big, privilege: { pl: 1 } },
  ]);
  expect(() => decodeTracks({ songs: [], privileges: [{}] }, [])).toThrow(
    "INVALID_RESPONSE",
  );
});
it("checks envelope and recommendation dialects before consuming members", () => {
  for (const code of [800, 801, 802, 803]) {
    expect(checkEnvelope({ code }, { qr: true }).code).toBe(code);
    expect(() => checkEnvelope({ code })).toThrow();
  }
  for (const code of ["200.0", " 200", "9007199254740993", 1.5])
    expect(() => checkEnvelope({ code }, { stringCode: true })).toThrow(
      "INVALID_RESPONSE",
    );
  expect(() => checkEnvelope({ code: 200, reason: {} })).toThrow(
    "INVALID_RESPONSE",
  );
  expect(() => checkEnvelope({ code: 200, reason: "captcha" })).toThrowError(
    expect.objectContaining({ upstreamCode: 200 }),
  );
  expect(
    checkEnvelope({ code: "0200", reason: {} }, { stringCode: true }).code,
  ).toBe(200);
  const rows = [
    null,
    { songInfo: null },
    { songId: 1, songInfo: null },
    { songInfo: { songId: 2 } },
  ];
  for (const data of [rows, { list: rows }, { songs: rows }])
    expect(decodeIntelligence({ data }).map((x) => x.song.id)).toEqual([
      "1",
      "2",
    ]);
  for (const row of [
    {},
    { songInfo: {} },
    { id: null },
    { id: 1, songInfo: { id: false } },
  ])
    expect(() => decodeIntelligence({ data: [row] })).toThrow(
      "INVALID_RESPONSE",
    );
});
