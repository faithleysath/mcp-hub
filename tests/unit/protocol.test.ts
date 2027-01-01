import { it, expect } from "vitest";
import { catalog } from "../../catalog";
import { directInstructions } from "../../shared/wire-catalog";
import { hub } from "../../shared/tools";
import { makePlatformTools } from "../../shared/platform-tools";
import type { External } from "../../gateway/mcp/runtime";
import { scope } from "../../gateway/mcp/scope";
import {
  companionNames,
  negotiate,
  protocol,
} from "../../gateway/mcp/protocol";

import {
  InitializeResultSchema,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
it("compiles modern wire schemas and matches the structured legacy projection", () => {
  const validator = new Ajv2020({ strict: false });
  const access = scope();
  for (const endpoint of [hub, ...catalog]) {
    const current = protocol(endpoint, "2026-07-28");
    const legacy = protocol(endpoint, "2025-11-25");
    const list = (current.control("tools/list", access) as any).tools;
    expect(list).toEqual((legacy.control("tools/list", access) as any).tools);
    expect(
      (current.control("server/discover", access) as any).instructions,
    ).toBe((legacy.control("initialize", access) as any).instructions);
    for (const t of list)
      for (const schema of [t.inputSchema, t.outputSchema]) {
        expect(schema.$schema).toBe(
          "https://json-schema.org/draft/2020-12/schema",
        );
        expect(validator.compile(schema)).toBeTypeOf("function");
      }
  }
});
import { Ajv2020 } from "ajv/dist/2020.js";
it("omits companion files when storage service is disabled", () => {
  const entry = catalog.find((e) => e.slug === "netease-music")!;
  const access = scope(catalog.filter((e) => e.slug !== "files"));
  const result = protocol(entry, "2025-11-25").control("tools/list", access);
  expect(result).toMatchObject({
    tools: [
      ...entry.tools,
      { name: "inspect_calls" },
      { name: "report_andon" },
    ],
  });
});
it("preserves third-party content and appends the receipt after images", () => {
  const value = {
    structuredContent: { vendor: true },
    content: [{ type: "image", data: "abc", mimeType: "image/png" }],
  };
  const receipt = { call_id: "c_test", trace_id: "t_test", duration_ms: 4 };
  const result = protocol(hub, "2026-07-28").call(value, receipt, true);
  expect(result).toMatchObject({
    structuredContent: value.structuredContent,
    _meta: { "dev.isok/call": receipt },
    content: [
      ...value.content,
      { type: "text", text: "[call] id=c_test trace=t_test ms=4" },
    ],
  });
  expect(value.content).toHaveLength(1);
});
it("keeps endpoint scope, file order and external output contracts on tools/list", () => {
  const service = catalog.find((e) => e.fileIO)!;
  const vendorSchema = {
    type: "object",
    properties: { value: { type: "string" } },
  };
  const vendor = {
    id: "vendor.lookup",
    service: "vendor",
    name: "lookup",
    title: "Lookup",
    description: "Lookup",
    inputSchema: { type: "object" },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  };
  const external: External = {
    kind: "upstream",
    slug: "vendor",
    name: "Vendor",
    id: "vendor",
    summary: "",
    hash: "fixture",
    status: null,
    serverInfo: undefined,
    instructions: "",
    tools: [
      { ...vendor, outputSchema: vendorSchema },
      { ...vendor, name: "ping", id: "vendor.ping" },
    ],
  };
  const access = scope([...catalog, external]);
  const feedback = directInstructions("inline", " ");
  expect(feedback).toContain("report_andon");
  expect(directInstructions("upstream", "\t")).toBe(feedback);
  const original = "  approved\ntext ";
  expect(directInstructions("inline", original)).toBe(
    original + "\n" + feedback,
  );
  for (const [version, method] of [
    ["2025-11-25", "initialize"],
    ["2026-07-28", "server/discover"],
  ] as const) {
    const upstream = protocol({ ...external, instructions: original }, version);
    expect(upstream.control(method, access)).toMatchObject({
      instructions: feedback + "\n上游服务说明\n" + original,
    });
    expect(protocol(service, version).control(method, access)).toMatchObject({
      instructions: expect.stringContaining("\n" + feedback),
    });
  }
  function list(entry: Parameters<typeof protocol>[0]) {
    return (
      protocol(entry, "2025-11-25").control("tools/list", access) as {
        tools: { name: string; description: string; outputSchema?: object }[];
      }
    ).tools;
  }
  const root = list(hub),
    direct = list(service),
    upstream = list(external);
  const platform = makePlatformTools(false);
  expect(direct.slice(service.tools.length).map((t) => t.name)).toEqual([
    "fetch_file",
    "put_file",
    "create_upload",
    "complete_upload",
    "get_file",
    "create_link",
    ...platform.map((t) => t.name),
  ]);
  expect(upstream.slice(2)).toEqual(direct.slice(-platform.length));
  expect(upstream[0]?.outputSchema).toEqual(vendorSchema);
  expect(upstream[1]).not.toHaveProperty("outputSchema");
  for (const tool of [...root, ...direct]) {
    expect(tool.outputSchema).toHaveProperty("properties.call_meta");
  }
  for (const { name, description } of platform) {
    const rootDescription = root.find((t) => t.name === name)?.description;
    expect(rootDescription).toBe(
      makePlatformTools(true).find((t) => t.name === name)?.description,
    );
    expect(rootDescription).not.toBe(description);
    expect(direct.find((t) => t.name === name)?.description).toBe(description);
  }
});
const versions = [
  "2024-10-07",
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
];
const prefix = "io.modelcontextprotocol/";
const current = versions[5];
if (!current) throw Error("Missing version");
const meta = {
  [prefix + "protocolVersion"]: current,
  [prefix + "clientCapabilities"]: {},
};
it.each(versions)(
  "projects tools and results without mutating shared data: %s",
  (version) => {
    const modern = version === current;
    const structured = version >= "2025-06-18";
    // Official modelcontextprotocol/modelcontextprotocol schema/<version>/schema.json.
    // October is SDK-only; the gateway projects November fields for it.
    const dir = process.env.MCP_SCHEMA_DIR;
    const validate = (() => {
      if (!dir) return;
      const schema = JSON.parse(
        readFileSync(
          dir +
            "/" +
            (version === "2024-10-07" ? "2024-11-05" : version) +
            ".json",
          "utf8",
        ),
      );
      const Validator = schema.$defs ? Ajv2020 : Ajv;
      const key = schema.$defs ? "$defs" : "definitions";
      return new Validator({ strict: false, validateFormats: false }).compile({
        [key]: schema[key],
        $ref:
          "#/" + key + "/" + (modern ? "DiscoverResult" : "InitializeResult"),
      });
    })();
    const input = {
      structuredContent: { ok: true },
      content: [{ type: "text", text: '{"ok":true}' }],
      ttlMs: 99,
      cacheScope: "public",
      resultType: "complete",
    };
    for (const e of [...catalog, hub]) {
      const access = scope();
      const wire = protocol(e, version);
      const hello = JSON.parse(
        JSON.stringify(
          wire.control(modern ? "server/discover" : "initialize", access),
        ),
      );
      if (e.kind === "hub") {
        expect(hello.instructions).toContain("search_tools");
        expect(hello.instructions).toContain("run_code");
      }
      if (!modern) {
        expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(version);
        expect(InitializeResultSchema.parse(hello).instructions).toBe(
          hello.instructions,
        );
      }
      if (validate)
        expect(validate(hello), JSON.stringify(validate.errors)).toBe(true);
      const list: any = wire.control("tools/list", access);
      const companion =
        "fileIO" in e && e.fileIO
          ? (catalog
              .find((s) => s.slug === "files")
              ?.tools.map((t) => t.name)
              .filter((name) => companionNames.has(name)) ?? [])
          : [];
      expect(list.tools.map((t: any) => t.name)).toEqual([
        ...e.tools.map((t) => t.name),
        ...companion,
        ...(e.kind === "hub" ? [] : ["inspect_calls", "report_andon"]),
      ]);
      for (const t of list.tools) {
        expect(!!t.annotations).toBe(version >= "2025-03-26");
        expect(!!t.title).toBe(structured);
        expect(t.inputSchema.type).toBe("object");
        if (!structured) expect(t).not.toHaveProperty("outputSchema");
        else expect(t.outputSchema.type).toBe("object");
      }
      expect(!!list.tools.at(-1).outputSchema).toBe(structured);
      const call: any = wire.call(input);
      expect(!!call.structuredContent).toBe(structured);
      expect(call.content).toEqual(input.content);
      expect(call).not.toHaveProperty("ttlMs");
      expect(call).not.toHaveProperty("cacheScope");
      expect(wire.call({ ...input, isError: true })).not.toHaveProperty(
        "structuredContent",
      );
      if (modern) {
        expect(call.resultType).toBe("complete");
        for (const method of [
          "server/discover",
          "tools/list",
          "prompts/list",
          "resources/list",
        ])
          expect(wire.control(method, access)).toMatchObject({
            resultType: "complete",
            cacheScope: "private",
            ttlMs: expect.any(Number),
          });
      } else {
        expect(
          negotiate(
            new Headers(),
            { method: "initialize", params: { protocolVersion: version } },
            1,
          ),
        ).toBe(version);
        expect(wire.control("initialize", access)).toMatchObject({
          protocolVersion: version,
        });
        expect(wire.control("server/discover", access)).toBeUndefined();
        for (const key of ["ttlMs", "cacheScope", "resultType", "_meta"]) {
          expect(list).not.toHaveProperty(key);
          expect(call).not.toHaveProperty(key);
        }
      }
    }
    expect(input.structuredContent.ok).toBe(true);
  },
);
it("validates defined capability types without closing extension points", async () => {
  const h = new Headers({
    "Mcp-Method": "tools/list",
    "MCP-Protocol-Version": current,
  });
  const check = (caps: unknown) =>
    negotiate(
      h,
      {
        method: "tools/list",
        params: { _meta: { ...meta, [prefix + "clientCapabilities"]: caps } },
      },
      null,
    );
  expect(
    check({
      roots: {},
      sampling: { tools: {}, context: {}, future: false },
      elicitation: { form: {}, url: {} },
      experimental: { demo: { nested: [1] } },
      extensions: { "org.example/foo": {} },
      future: [1],
    }),
  ).toBe(current);
  for (const bad of [
    null,
    [],
    false,
    { roots: 0 },
    { sampling: [] },
    { sampling: { context: null } },
    { sampling: { tools: false } },
    { elicitation: 1 },
    { elicitation: { form: [] } },
    { elicitation: { url: "x" } },
    { experimental: null },
    { experimental: { demo: [] } },
    { extensions: [] },
    { extensions: { "org.example/foo": false } },
  ]) {
    const r = check(bad) as Response;
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32602, message: expect.any(String) },
    });
  }
});
it("distinguishes legacy defaults from metadata and validates encoded names", async () => {
  const h = new Headers({
    "Mcp-Method": "tools/call",
    "Mcp-Name": "=?base64?" + btoa("run_code") + "?=",
    "MCP-Protocol-Version": current,
  });
  const req = {
    method: "tools/call",
    params: { _meta: meta, name: "run_code" },
  };
  expect(negotiate(h, req, 1)).toBe(current);
  for (const name of [
    "=?base64?%?=",
    "=?base64?/w==?=",
    "other",
    "run_code, run_code",
  ]) {
    h.set("Mcp-Name", name);
    expect(await (negotiate(h, req, 1) as Response).json()).toMatchObject({
      error: { code: -32020 },
    });
  }
  expect(negotiate(new Headers(), { method: "tools/list" }, 1)).toBe(
    "2025-03-26",
  );
  for (const protocolVersion of ["unknown", current])
    expect(
      negotiate(
        new Headers(),
        { method: "initialize", params: { protocolVersion } },
        1,
      ),
    ).toBe("2025-11-25");
});
