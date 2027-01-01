import { readFileSync, readdirSync, statSync } from "node:fs";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  contracts,
  consume,
  decodeFallback,
  decodeDetails,
  decodeShelf,
  decodeSummaries,
  requireJson,
  type ReadContract,
} from "../../servers/tomato-novel/protocol/contracts";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";
import {
  endpoints,
  resolveRead,
  type CoveredRead,
  type BusinessEndpoint,
} from "../../servers/netease-music/protocol/endpoints";
import { decodeEnvelope } from "../../servers/netease-music/protocol/contracts";
import { decode } from "../../servers/netease-music/protocol/crypto-eapi";

const big = "9007199254740993";
const root = "tests/fixtures/";
const tomato = Object.keys(contracts) as (keyof typeof contracts)[];
const music = [
  "playlist",
  "privatePlaylist",
  "tracks",
  "intelligence",
] as const;
const paths = [
  ...tomato.map((k) => `tomato/contracts/${k}.json`),
  ...music.map((k) => `netease/${k}.json`),
];
function unsafe(s: string) {
  return (
    /cookie|authorization|bearer\s|token|password|secret|session[_-]?id|music_[au]\b|csrf|api[_-]?key|private[_ -]?key|[\w.+-]+@[\w.-]+\.|\b1[3-9]\d{9}\b|\beyJ[\w-]+\.[\w-]+\.|[A-Za-z0-9+/=_-]{80,}/i.test(
      s,
    ) || /https?:\/\/(?!cdn\.example\.invalid\/\d+(?:["\s]|$))/i.test(s)
  );
}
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
function checkWire(wire: z.ZodType, rows: unknown[], expected: boolean[]) {
  expect(
    z.toJSONSchema(wire, { io: "input", target: "draft-2020-12" }).type,
  ).toBe("object");
  expect(rows.map((row) => wire.safeParse(row).success)).toEqual(expected);
}
it.each(tomato)(
  "%s validates independent wire examples and consumption",
  (key) => {
    const rows = parseBigIntJson(
      readFileSync(`${root}tomato/contracts/${key}.json`, "utf8"),
    ) as unknown[];
    const [full, empty, rejected, invalid] = rows;
    const { wire } = contracts[key];
    checkWire(
      wire,
      rows,
      key === "API-092"
        ? [true, true, false, true, true, true, true]
        : [true, true, false, false],
    );
    const read = (raw: unknown) => {
      switch (key) {
        case "API-089":
          return consume(contracts[key].wire, raw, []).data.item_data_list.map(
            (x) => String(x.item_id ?? x.id),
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
    expect(read(empty)).toEqual([]);
    expect(() => read(rejected)).toThrowError(
      expect.objectContaining({
        opts: expect.objectContaining({ upstreamCode: expect.any(Number) }),
      }),
    );
    expect(() => read(invalid)).toThrow(/shape/);
    if (key === "API-092")
      expect(rows.slice(4).map(read)).toEqual([["1"], [big], ["1"]]);
    for (const code of [
      null,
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
    meta,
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
    const spec = endpoints[key];
    expect(resolveRead(spec.lane, spec.channel, spec.path)).toBe(key);
    const rows = decode(
      readFileSync(`${root}netease/${key}.json`),
      true,
    ) as unknown[];
    const [full, empty, rejected, invalid] = rows;
    checkWire(spec.contract.wire, rows, [
      true,
      true,
      false,
      key === "privatePlaylist" || key === "tracks",
    ]);
    const read = (raw: unknown) => {
      const data = decodeEnvelope(spec.contract.envelope, raw);
      switch (key) {
        case "tracks":
          return endpoints[key].contract
            .decode(data, ["1", big])
            .map((x) => x.id);
        case "intelligence":
          return endpoints[key].contract.decode(data).map((x) => x.song.id);
        default:
          return endpoints[key].contract
            .decode(data, "7")
            .rows.map((x) => x.id);
      }
    };
    expect(read(full)).toEqual(key === "playlist" ? [big, "1"] : [big]);
    expect(read(empty)).toEqual([]);
    expect(() => read(rejected)).toThrowError(
      expect.objectContaining({ upstreamCode: expect.any(Number) }),
    );
    expect(() => read(invalid)).toThrow(/INVALID_RESPONSE|INCOMPLETE_PLAYLIST/);
    for (const code of [301, 405, -460, 250])
      expect(() => read({ code })).toThrowError(
        expect.objectContaining({ upstreamCode: code }),
      );
    if (key !== "intelligence")
      expect(() => read({ ...(full as object), code: "200" })).toThrow(
        "INVALID_RESPONSE",
      );
  },
);
it("keeps opaque reads, writes and auth outside covered routes", () => {
  for (const s of [endpoints.search, endpoints.like, endpoints.verify])
    expect(resolveRead(s.lane, s.channel, s.path)).toBeUndefined();
  const p = {
    id: 7,
    trackCount: 0,
    trackIds: [],
    creator: { userId: 1 },
    userId: 2,
  };
  expect(() =>
    endpoints.privatePlaylist.contract.decode({ playlist: p }, "7"),
  ).toThrow("INVALID_RESPONSE");
  expect(() =>
    endpoints.playlist.contract.decode({ playlist: { ...p, userId: 1 } }, "8"),
  ).toThrow("INVALID_RESPONSE");
});
it("accepts owner-only metadata for management but never as an empty playlist", () => {
  const { ownerWire, decodeOwner, decode } = endpoints.privatePlaylist.contract;
  const raw = { code: 200, playlist: { id: 7, userId: 2 } };
  checkWire(
    ownerWire,
    [raw, { code: 200, playlist: { id: 7 } }],
    [true, false],
  );
  expect(decodeOwner(raw, "7")).toBe("2");
  expect(() => decode(raw, "7")).toThrow("INVALID_RESPONSE");
  expect(() =>
    decodeOwner({ playlist: { ...raw.playlist, creator: { userId: 3 } } }, "7"),
  ).toThrow("INVALID_RESPONSE");
});
type Assert<T extends true> = T;
type DirectoryLane = ReadContract<"API-089">["route"]["lane"];
export type TypeChecks = [
  Assert<
    (typeof contracts)["API-089"] extends ReadContract<"API-089"> ? true : false
  >,
  Assert<
    typeof endpoints.playlist extends CoveredRead<"playlist"> ? true : false
  >,
  Assert<
    Extract<
      BusinessEndpoint<"anon">,
      "privatePlaylist" | "verify" | "like"
    > extends never
      ? true
      : false
  >,
  // @ts-expect-error public directory cannot enter the user lane
  Assert<"user" extends DirectoryLane ? true : false>,
  // @ts-expect-error unknown endpoint remains opaque
  ReadContract<"API-090">,
  Assert<
    typeof endpoints.playlist extends CoveredRead<"privatePlaylist">
      ? false
      : true
  >,
  Assert<
    typeof endpoints.like extends CoveredRead<"intelligence"> ? false : true
  >,
  Assert<
    typeof endpoints.verify extends CoveredRead<"intelligence"> ? false : true
  >,
  Assert<"write" extends ReadContract<"API-130">["effect"] ? false : true>,
  // @ts-expect-error no declaration for this read
  CoveredRead<"search">,
];
