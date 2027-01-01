import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import { document, entries, render, route } from "../../scripts/export-openapi";
import { ALL_UPSTREAM_IDS } from "../../servers/tomato-novel/protocol/catalog-ids";
import { endpoints } from "../../servers/netease-music/protocol/endpoints";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";

const doc = JSON.parse(render());
const schemas = doc.components.schemas;
const ajv = new Ajv2020({ strict: false });
const marker = "Cookie: MUSIC_U=sentinel Bearer sentinel";
it.each(entries)(
  "agrees on decoded $id successes, extensions, refusals and malformed lists",
  ({ wire, id, encrypted }) => {
    const dir = encrypted ? "netease" : "tomato/contracts";
    const [ok, empty, rejected] = parseBigIntJson(
      readFileSync(`tests/fixtures/${dir}/${id}.json`, "utf8"),
    ) as Record<string, unknown>[];
    const validate = ajv.compile(schemas[id + "Success"]);
    const refusal = ajv.compile(schemas[id + "Refusal"]);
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
  expect(document([...entries].reverse()).info.version).toBe(doc.info.version);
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
  expect(operations).toHaveLength(8);
  expect(new Set(operations.map((op) => op.operationId)).size).toBe(8);
  for (const op of operations) {
    expect(op.operationId).toBeTruthy();
    expect(op["x-direct-call"]).toBe(false);
    expect(op.responses[200]).toBeDefined();
  }
  const coverage = doc["x-coverage"];
  const ids = [
    "API-089",
    "API-092",
    "API-123",
    "API-130",
    "API-157",
    "intelligence",
    "playlist",
    "privatePlaylist",
    "tracks",
  ];
  const registered = [
    ...new Set([...ALL_UPSTREAM_IDS, ...Object.keys(endpoints)]),
  ].sort();
  expect(coverage.registered).toEqual(registered);
  for (const dim of ["shaped", "fixture-tested", "observed", "exported"])
    expect(coverage[dim]).toEqual(ids);
  expect(coverage.uncovered).toEqual(
    registered
      .filter((id) => !ids.includes(id))
      .map((id) => ({ id, reason: "no_read_contract" })),
  );
  expect(() =>
    document([...entries, { ...entries[0]!, id: "collision" }]),
  ).toThrow(/conflict/);
  expect(route("/artist/:id")).toEqual({
    template: "/artist/{id}",
    parameters: [
      expect.objectContaining({ name: "id", in: "path", required: true }),
    ],
  });
});
