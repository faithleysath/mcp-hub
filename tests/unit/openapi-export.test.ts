import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { z } from "zod";
import { observedEndpoints } from "../../shared/drift";
import { contracts } from "../../servers/tomato-novel/protocol/contracts";
import { existsSync } from "node:fs";
import {
  variants,
  type Variant,
  grouped,
  fixture,
  contractKey,
  describe,
} from "../../scripts/contracts/registry";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import { document, entries, render, route } from "../../scripts/export-openapi";
import { ALL_UPSTREAM_IDS } from "../../servers/tomato-novel/protocol/catalog-ids";
import { endpoints } from "../../servers/netease-music/protocol/endpoints";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";

import { declaredExample } from "../../scripts/contracts/synthesize";
import {
  parseComments,
  parseHotTerms,
  parseHighlights,
  parseSuggestions,
  parseSearchBooks,
  parseMessageItems,
  parseTopics,
  parseParaCounts,
} from "../../servers/tomato-novel/tools/parsers";
import { DatabaseSync } from "node:sqlite";
import { migrations } from "../migrations";
import { sqliteD1 } from "../support/d1";
import { handleDiscoverCatalog } from "../../servers/tomato-novel/tools/public/search-catalog";

import { PublicRecipes } from "../../servers/tomato-novel/protocol/engine-public";
import { UserRecipes } from "../../servers/tomato-novel/protocol/engine-user";
import { handleListMarks } from "../../servers/tomato-novel/tools/user/marks-messages";
const doc = JSON.parse(render());
const schemas = doc.components.schemas;
const ajv = new Ajv2020({ strict: false });
function compile(name: string) {
  return ajv.getSchema("urn:hub:contracts#/components/schemas/" + name)!;
}
const quirks = readFileSync("servers/tomato-novel/protocol/QUIRKS.md", "utf8");
const groupedFiles = new Map<
  string,
  Record<string, Record<string, Record<string, unknown>>>
>();
ajv.addSchema({ components: { schemas } }, "urn:hub:contracts");
it.each(entries.filter(grouped))(
  "checks declared $id $variant cases against exported schemas",
  (v) => {
    const path = fixture(v),
      k = contractKey(v);
    if (!groupedFiles.has(path))
      groupedFiles.set(path, JSON.parse(readFileSync(path, "utf8")));
    const file = groupedFiles.get(path)!;
    expect(Object.keys(file).sort()).toEqual(
      entries
        .filter((x) => fixture(x) === path)
        .map(contractKey)
        .sort(),
    );
    const rows = file[k]!;
    expect(Object.keys(rows).sort()).toEqual(
      describe(v)
        .cases.map((c) => c.name)
        .sort(),
    );
    if (v.id === "API-147")
      for (const state of ["new", "scanned", "confirmed", "success", "expired"])
        expect(rows[state]).toMatchObject({ data: { status: state } });
    const success = compile(k + "Success"),
      refused = compile(k + "Refusal");
    for (const [name, x] of Object.entries(rows)) {
      const valid = name !== "rejected" && name !== "invalid";
      expect(success(x)).toBe(valid);
      expect(v.wire.safeParse(x).success).toBe(valid);
      expect(refused(x)).toBe(name === "rejected");
      if (name !== "invalid")
        expect(v.envelope!.safeParse(x).success).toBe(true);
    }
    if (v.id === "API-153") {
      const alt = { code_i32: 0, data: rows.full!.data };
      expect(success(alt) && v.wire.safeParse(alt).success).toBe(true);
      expect(refused(alt)).toBe(false);
      expect(refused({ code_i32: 110001 })).toBe(true);
      expect(refused({ ...alt, code: 110001 })).toBe(true);
    }
    const replay: Record<string, (x: unknown) => unknown[]> = {
      "API-070": parseSearchBooks,
      "API-071": parseSuggestions,
      "API-072": parseHotTerms,
      "API-110": parseParaCounts,
      "API-114": (x) => parseHighlights(x, false),
      "API-115": (x) => parseHighlights(x, true),
      "API-116": parseTopics,
      "API-166": (x) => parseMessageItems("notifications", x).items,
      "API-167": (x) => parseMessageItems("comments", x).items,
    };
    const consume =
      replay[v.id] ??
      ([
        "API-105",
        "API-106",
        "API-109",
        "API-111",
        "API-112",
        "API-113",
        "API-117",
        "API-159",
        "API-177",
      ].includes(v.id)
        ? (x: unknown) => parseComments(x, { lane: "public" }).comments
        : undefined);
    if (consume) {
      expect(consume(rows.full)).toHaveLength(1);
      expect(consume(rows.empty)).toHaveLength(0);
    }
  },
);
function checkBoth(
  id: string,
  value: unknown,
  expected: boolean,
  side: "Request" | "Success" = "Success",
) {
  const v = entries.find((x) => x.id === id)!;
  const zod = side === "Request" ? v.request! : v.wire;
  expect(zod.safeParse(value).success, id).toBe(expected);
  expect(compile(id + side)(value), id).toBe(expected);
}
const big = "9007199254740993";
it.each(["070", "072"])(
  "accepts stored search %s but rejects malformed members",
  (number) => {
    const name = number === "070" ? "search_070_tab5" : "search_072_hot";
    const wire = JSON.parse(
      readFileSync("tests/fixtures/tomato/" + name + ".json", "utf8"),
    );
    const id = "API-" + number;
    checkBoth(id, wire, true);
    if (number === "070") {
      wire.search_tabs.push({ tab_type: 3, title: "旁支" });
      checkBoth(id, wire, true);
      delete wire.search_tabs[0].data[0].book_data[0].book_id;
    } else {
      delete wire.data[0].search_tag_data[0].tag_id;
      checkBoth(id, wire, true);
      delete wire.data[0].search_tag_data[0].tag_title;
    }
    checkBoth(id, wire, false);
  },
);
it("checks actual shelf add placement and redirect resolution", async () => {
  const recipe = new PublicRecipes({} as never, new AbortController().signal);
  const redirect = JSON.parse(
    readFileSync("tests/fixtures/tomato/specs/catalog.json", "utf8"),
  )["API-103"].confirmed;
  let location = redirect.location;
  let body: unknown;
  recipe.run = async (spec) => {
    body = spec.bodyObj;
    return {
      headers: new Headers({ location }),
      status: spec.apiId === "API-103" ? redirect.status : 200,
      code: 0,
      json: { code: 0 },
    } as never;
  };
  const resolve = () => recipe.resolveLink("https://changdunovel.com/t/sample");
  expect(await resolve()).toMatchObject({ book_id: big, live: true });
  location = "plain-text";
  checkBoth("API-103", { ...redirect, location }, false);
  await expect(resolve()).rejects.toMatchObject({ code: "NOT_FOUND" });
  await new UserRecipes(recipe).shelfWrite("add", [big], {
    now: 1700000000000,
  });
  checkBoth("API-134", body, true, "Request");
  const { identify_data } = body as { identify_data: object[] };
  checkBoth(
    "API-134",
    { identify_data: [{ ...identify_data[0], add_book_source: 0 }] },
    false,
    "Request",
  );
});
it("checks folder omissions, panel identities and message dialects", () => {
  const data = (n: number, data: unknown, valid = true) =>
    checkBoth("API-" + n, { code: 0, data }, valid);
  data(126, { folder_count: 0 });
  data(126, { folder_count: 1 }, false);
  data(126, {}, false);
  data(126, { folder_count: 0, folder_list: null }, false);
  for (const item of [{ book_id: big }, {}]) {
    data(127, { book_list: [item] }, "book_id" in item);
    data(181, [item], "book_id" in item);
  }
  data(
    145,
    { has_more: false, bookmark_data: [{ bookmark_id: big, item_id: big }] },
    false,
  );
  data(147, { status: "confirmed" });
  data(147, { status: "bogus" }, false);
  data(165, {
    comment_and_at_me_count: "1",
    im_digg_count: "1",
    notification_count: "1",
  });
  data(
    165,
    {
      comment_and_at_me_count: "bad",
      im_digg_count: "1",
      notification_count: "1",
    },
    false,
  );
  const notification = {
    MsgId: "m1",
    CreateTime: "1700000000",
    Content: { title: "标题", content: "通知" },
  };
  const reply = {
    msg: {
      msg_id: "u1",
      create_time: "1700000000",
      ugc_msg_content: { content: { body: "回复" } },
    },
  };
  data(166, { data: [notification] });
  data(167, { messages: [reply] });
  data(166, { data: [reply] }, false);
  data(167, { messages: [notification] }, false);
  for (const n of [145, 168])
    for (const bookmark_id of [
      0,
      "0",
      "9223372036854775808",
      "9223372036854775807",
      1,
    ]) {
      data(
        n,
        {
          has_more: false,
          bookmark_data: [{ bookmark_id, book_id: big, item_id: big }],
        },
        bookmark_id === 1 || bookmark_id === "9223372036854775807",
      );
    }
});
it("replays 145 through remote marks including malformed and cross-book pages", async () => {
  const full = JSON.parse(
    readFileSync("tests/fixtures/tomato/specs/activity.json", "utf8"),
  )["API-145"].full;
  const row = full.data.bookmark_data[0];
  for (const [index, data] of [
    full.data,
    { bookmark_data: [row] },
    { has_more: false, bookmark_data: [{ ...row, bookmark_id: 0 }] },
    { has_more: false, bookmark_data: [{ ...row, book_id: "1" }] },
  ].entries()) {
    const sql = new DatabaseSync(":memory:");
    try {
      sql.exec(migrations("TOMATO_DB").join("\n"));
      const json = { code: 0, data };
      if (index !== 3) checkBoth("API-145", json, index === 0);
      const ctx = {
        db: sqliteD1(sql),
        now: () => 1700000000000,
        signal: new AbortController().signal,
        api: {
          usr: {
            marksRemote: async () => ({
              json,
              trace: [],
              status: 200,
              code: 0,
            }),
          },
        },
      };
      const page = await handleListMarks(
        { origin: "remote", book_id: big, view: "items" },
        ctx as never,
      );
      expect(page).toMatchObject({
        degraded: index !== 0,
        returned: index === 0 ? 1 : 0,
      });
    } finally {
      sql.close();
    }
  }
});
it("accounts for all numbered routes and documented exceptions", () => {
  const all = variants.filter((v) => v.service === "tomato");
  expect(
    all
      .map((v) => v.id)
      .filter((id, i, a) => a.indexOf(id) === i)
      .sort(),
  ).toEqual([...ALL_UPSTREAM_IDS].sort());
  expect(new Set(all.map(contractKey)).size).toBe(93);
  for (const v of all) {
    if (!v.wire) {
      expect(v.source && v.resolution).toBeTruthy();
      continue;
    }
    const operation =
      doc.paths[route(v.path!, v.slots).template][v.method!.toLowerCase()];
    const lane = operation["x-lanes"].find(
      (x: Variant) =>
        x.id === v.id && x.lane === v.lane && x.variant === v.variant,
    );
    const prefix = "#/components/schemas/" + contractKey(v);
    expect(lane["x-decoded-request"].$ref).toBe(prefix + "Request");
    expect(lane.response.oneOf.map((x: { $ref: string }) => x.$ref)).toEqual([
      prefix + "Success",
      prefix + "Refusal",
    ]);
    const request = compile(contractKey(v) + "Request");
    const input = declaredExample(v.request!);
    for (const x of [input, {}, null]) {
      expect(request(x), v.id).toBe(x === input);
      expect(v.request!.safeParse(x).success, v.id).toBe(x === input);
    }
    expect(describe(v).fixture_tested).toBe(true);
    expect(v.quirkRefs?.length).toBeGreaterThan(0);
    for (const q of v.quirkRefs!) expect(quirks).toContain("**" + q + "**");
  }
});
it("replays nested 086 posts and respects the explicit end of a full page", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    sql.exec(migrations("TOMATO_DB").join("\n"));
    const v = entries.find((x) => x.id === "API-086")!;
    const json = JSON.parse(readFileSync(fixture(v), "utf8"))[v.id].full;
    const ctx = {
      db: sqliteD1(sql),
      now: () => 1700000000000,
      signal: new AbortController().signal,
      api: {
        pub: { discover: async () => ({ json, trace: [], lane: "public" }) },
      },
    };
    const page = await handleDiscoverCatalog(
      { mode: "short_stories", limit: 1 },
      ctx as never,
    );
    expect(page).toMatchObject({
      short_stories: [{ post_id: "9007199254740993" }],
      has_more: false,
      next_offset: null,
    });
    const cells = json.data.cell_view.cell_data;
    cells.push({
      mixed_data: {
        post_data: { ...cells[0].mixed_data.post_data, post_id: "1" },
      },
    });
    expect(
      await handleDiscoverCatalog(
        { mode: "short_stories", limit: 1, force_refresh: true },
        ctx as never,
      ),
    ).toMatchObject({ has_more: true, next_offset: 1 });
  } finally {
    sql.close();
  }
});
const marker = "Cookie: MUSIC_U=sentinel Bearer sentinel";
it.each(entries.filter((v) => !grouped(v) && describe(v).fixture_tested))(
  "agrees on decoded $id successes, extensions, refusals and malformed lists",
  (entry) => {
    const { wire, id, encrypted } = entry;
    const [ok, empty, rejected] = parseBigIntJson(
      readFileSync(fixture(entry), "utf8"),
    ) as Record<string, unknown>[];
    const validate = compile(contractKey(entry) + "Success");
    const refusal = compile(contractKey(entry) + "Refusal");
    const key =
      id === "tracks"
        ? "songs"
        : id.toLowerCase().includes("playlist")
          ? "playlist"
          : "data";
    for (const sample of [ok, empty, { ...ok, [marker]: marker }]) {
      expect(wire.safeParse(sample).success).toBe(true);
      expect(validate(sample)).toBe(true);
      expect(refusal(sample)).toBe(false);
    }
    expect(refusal(rejected)).toBe(true);
    if (encrypted) expect(refusal({ code: 200, reason: "captcha" })).toBe(true);
    const invalid: unknown[] = [
      { ...ok, code: null },
      { code: ok!.code },
      rejected,
      { ...ok, [key]: false },
    ];
    if (key === "playlist")
      invalid.push({ code: 200, playlist: { id: 7, trackCount: 0 } });
    if (id === "API-092") {
      invalid.push({ code: 0, data: { summary_item_data: null } });
      // Empty maps fail during ID attribution, after structural validation.
      const map = { code: 0, data: {} };
      expect(wire.safeParse(map).success).toBe(true);
      expect(validate(map)).toBe(true);
    }
    for (const sample of invalid) {
      expect(wire.safeParse(sample).success).toBe(false);
      expect(validate(sample)).toBe(false);
    }
  },
);
it("exports only the covered private reads with resolvable components and distinct lanes", () => {
  const raw = render();
  expect(raw).toBe(render());
  expect(raw).not.toMatch(
    /MUSIC_U|Bearer|Cookie|sentinel|9007199254740993|合成音符|fixtures|csrf_token/,
  );
  expect(doc.openapi).toBe("3.1.0");
  expect(doc.jsonSchemaDialect).toBe(
    "https://json-schema.org/draft/2020-12/schema",
  );
  expect(document([...variants].reverse()).info.version).toBe(doc.info.version);
  for (const o of [doc.paths, schemas])
    expect(Object.keys(o)).toEqual(Object.keys(o).sort());
  const refs = [...raw.matchAll(/"\$ref": "([^"]+)"/g)];
  expect(refs.length).toBeGreaterThan(18);
  for (const [, ref] of refs) {
    expect(ref).toMatch(/^#\/components\/schemas\//);
    expect(schemas[ref!.split("/").at(-1)!]).toBeDefined();
  }
  const playlist = doc.paths["/eapi/v6/playlist/detail"].post;
  expect(playlist["x-lanes"].map((x: { id: string }) => x.id)).toEqual([
    "playlist",
    "privatePlaylist",
  ]);
  expect(
    playlist.requestBody.content["application/x-www-form-urlencoded"].schema
      .required,
  ).toEqual(["params"]);
  const operations = Object.values(doc.paths).flatMap((p) =>
    Object.values(p as Record<string, any>),
  );
  expect(new Set(operations.map((op) => op.operationId)).size).toBe(
    operations.length,
  );
  expect(
    doc.paths["/reading/bookapi/bookmall/tab/v"].get["x-lanes"].map(
      (x: any) => x.lane,
    ),
  ).toEqual(["public", "user"]);
  expect(
    doc.paths["/reading/bookapi/read_history/list/v:version/"].get.parameters,
  ).toEqual([]);
  expect(
    doc.paths["/reading/ugc/item/bullet/comment/v:version/"].get["x-lanes"],
  ).toHaveLength(2);
  expect(
    doc.paths["/weapi/playlist/create"].post.requestBody.content[
      "application/x-www-form-urlencoded"
    ].schema.required,
  ).toEqual(["params", "encSecKey"]);
  for (const op of operations) {
    expect(op.operationId).toBeTruthy();
    expect(op["x-direct-call"]).toBe(false);
    expect(op.responses[200]).toBeDefined();
  }
  const coverage = doc["x-coverage"];
  const registered = [...ALL_UPSTREAM_IDS, ...Object.keys(endpoints)].sort();
  expect(registered).toHaveLength(224);
  expect(coverage.registered).toEqual(registered);
  const runtime = [
    ...Object.keys(contracts),
    ...Object.entries(endpoints)
      .filter(([, e]) => "contract" in e)
      .map(([k]) => k),
  ].sort();
  expect(runtime.length).toBeLessThanOrEqual(20);
  expect(coverage.runtime_enforced).toEqual(runtime);
  expect(coverage.observed).toEqual([...observedEndpoints].sort());
  expect(coverage.shaped).toEqual(
    [...new Set(entries.map((v) => v.id))].sort(),
  );
  expect(coverage.fixture_tested).toEqual(
    [
      ...new Set(
        entries
          .filter(
            (v) =>
              existsSync(fixture(v)) &&
              (grouped(v)
                ? Object.keys(
                    JSON.parse(readFileSync(fixture(v), "utf8"))[
                      contractKey(v)
                    ],
                  ).length >= 3
                : JSON.parse(readFileSync(fixture(v), "utf8")).length >= 4),
          )
          .map((v) => v.id),
      ),
    ].sort(),
  );
  const subset = JSON.parse(render("index", "tomato"));
  expect(subset["x-coverage"].excluded).toEqual(Object.keys(endpoints).sort());
  for (const service of ["tomato", "netease"] as const) {
    const index = JSON.parse(render("index", service));
    const summary = index["x-coverage"].live_verification;
    for (const status of [
      "live_captured",
      "live_empty_only",
      "live_non_vip_tier",
      "static_from_parser",
    ])
      expect(summary[status]).toBe(
        index.variants.filter(
          (v: { evidence: { status: string } }) => v.evidence.status === status,
        ).length,
      );
    expect(
      Object.values(summary.blockedReason).reduce(
        (a: number, b) => a + Number(b),
        0,
      ),
    ).toBe(summary.static_from_parser);
  }
  expect(() => document([...entries, entries[0]!])).toThrow(/conflict/);
  const lane = endpoints.playlist;
  const validate = ajv.compile({
    components: { schemas },
    ...playlist.responses["200"].content["application/json"].schema.anyOf[0]
      .oneOf[0],
  });
  const body = {
    code: 200,
    playlist: { id: "1", trackCount: 0, trackIds: [] },
  };
  expect(lane.contract.wire.safeParse(body).success).toBe(true);
  expect(validate(body)).toBe(true);
  expect(validate({ ...body, reason: "captcha" })).toBe(false);
  expect(route("/v:version/:id")).toEqual({
    template: "/v:version/:id",
    parameters: [],
  });
  expect(route("/artist/:id", ["id"])).toEqual({
    template: "/artist/{id}",
    parameters: [
      expect.objectContaining({ name: "id", in: "path", required: true }),
    ],
  });
});
it("isolates app and web components and fixture claims across subsets", () => {
  const pair = variants
    .filter((v) => v.id === "API-133")
    .map((v) => ({
      ...v,
      wire: z.object({ code: z.literal(0), data: z.literal(v.variant) }),
    }));
  const both = document(pair);
  expect(new Set(pair.map(fixture)).size).toBe(2);
  for (const v of pair) {
    const read = (d: ReturnType<typeof document>) =>
      (d.paths[v.path!]!.get as any)["x-lanes"][0].response.oneOf[0].$ref;
    const ref = read(both);
    expect(read(document([v]))).toBe(ref);
    const check = ajv.compile({ components: both.components, $ref: ref });
    for (const other of pair)
      expect(check({ code: 0, data: other.variant })).toBe(other === v);
  }
});
it("keeps offline dependencies outside the Worker and stays within upload budget", async () => {
  const { metafile } = await build({
    entryPoints: ["gateway/worker.ts"],
    platform: "node",
    external: ["cloudflare:*", "*.wasm"],
    format: "esm",
    bundle: true,
    metafile: true,
    write: false,
  });
  const leaks = Object.keys(metafile.inputs).filter((p) =>
    /(^|\/)(scripts\/contracts|tests\/fixtures|node_modules\/(ajv|@modelcontextprotocol\/sdk))\//.test(
      p,
    ),
  );
  expect(leaks, "Remove Worker imports of " + leaks.join(", ")).toEqual([]);
  const output = execFileSync(
    "node_modules/.bin/wrangler",
    ["deploy", "--dry-run", "-c", "gateway/wrangler.jsonc"],
    { encoding: "utf8" },
  );
  expect(Number(/gzip:\s*([\d.]+) KiB/.exec(output)?.[1])).toBeLessThanOrEqual(
    Math.min(929.95 + 32, 1024),
  );
}, 30000);
