import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { z } from "zod";
import { observedEndpoints } from "../../shared/drift";
import { contracts } from "../../servers/tomato-novel/protocol/contracts";
import { existsSync } from "node:fs";
import {
  variants,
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

const doc = JSON.parse(render());
const schemas = doc.components.schemas;
const ajv = new Ajv2020({ strict: false });
function compile(name: string) {
  return ajv.compile({
    components: { schemas },
    $ref: "#/components/schemas/" + name,
  });
}
const marker = "Cookie: MUSIC_U=sentinel Bearer sentinel";
it.each(entries.filter((v) => describe(v).fixture_tested))(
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
              JSON.parse(readFileSync(fixture(v), "utf8")).length >= 4,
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
