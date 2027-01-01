import {
  measureSearchPage,
  searchPageBudget,
} from "../../shared/search-budget";
import { bytes, mixed, evidence } from "../support/scale";
import definitions from "../../catalog/tools.json";
import { adapters } from "../../gateway/adapters";
import { fixture, auth, oauth } from "./db";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach, onTestFinished } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";

import {
  formatServices,
  hubTools,
  run as execute,
  search,
  signature,
  strip,
} from "../../gateway/codemode";
import { valid } from "../../gateway/upstreams/schema";
import { scope } from "../../gateway/mcp/scope";
import type { SpillSink } from "../../gateway/codemode/overflow";
import { LocalRejection } from "../../shared/failure";
import { quickjs } from "../../gateway/codemode/quickjs";
import { catalog, meta, toolCount } from "../../catalog";

vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
it("keeps full summaries when possible, shrinking longest by code point", () => {
  expect(hubTools(scope()).tools[0]?.description).not.toMatch(/…|。[；。]/);
  expect(formatServices([])).toBe("无");
  const result = formatServices([
    { service: "a", count: 1, summary: "🌱".repeat(260) },
    { service: "b", count: 2, summary: "短句。" },
  ]);
  expect(result).toMatch(/^a\(1\) 🌱+…；b\(2\) 短句$/u);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
} as unknown as ExecutionContext;
const run = (code: string) =>
  quickjs.run(code, async () => "{}", AbortSignal.timeout(120000), {
    x: ["y"],
  });
it("gives run_code a 120 second deadline", async () => {
  const timer = vi.spyOn(AbortSignal, "timeout");
  onTestFinished(() => {
    timer.mockRestore();
  });
  await execute("return 1", async () => Response.json({}));
  expect(timer).toHaveBeenCalledWith(120000);
});
it("isolates code, interrupts loops, bounds fanout and output", async () => {
  await expect(run("while(true){}")).rejects.toThrow("中断");
  await expect(
    run(
      "return [typeof fetch,typeof setTimeout,typeof eval,typeof Function,typeof (async()=>{}).constructor]",
    ),
  ).resolves.toEqual({ value: Array(5).fill("undefined"), logs: [] });
  await expect(run("return 'x'.repeat(32746)")).resolves.toHaveProperty(
    "value.length",
    32746,
  );
  await expect(run("return 'x'.repeat(32747)")).rejects.toThrow("32 KiB");
  await expect(
    run("print('x'.repeat(17000));return 'y'.repeat(17000)"),
  ).rejects.toThrow("32 KiB");
  await expect(run("for(let i=0;i<33;i++)await hub.x.y()")).rejects.toThrow(
    "上限为 32 次",
  );

  await expect(
    run("globalThis.n=1;return await Promise.all([hub.x.y(),hub.x.y()])"),
  ).resolves.toEqual({ value: [{}, {}], logs: [] });
  await expect(run("return typeof n")).resolves.toEqual({
    value: "undefined",
    logs: [],
  });
});
it.each([
  ["\n".repeat(4) + "return )", "SyntaxError (line 5)"],
  [
    "\n".repeat(17) + "return ({}).items.map()",
    "TypeError (line 18): cannot read property 'map' of undefined",
  ],
  [
    "\nawait 1;\nreturn missing",
    "ReferenceError (line 3): 'missing' is not defined",
  ],
  ["return 1n", "BigInt"],
  ["let a={};a.a=a;return a", "循环引用"],
  ["return new Promise(()=>{})", "未完成的 Promise"],
  [
    "throw new TypeError(\"cannot read property 'SECRET' of null\")",
    "TypeError",
  ],
  ["JSON.parse('SECRET')", "SyntaxError"],
])("calibrates and bounds diagnostics %s", async (code, message) => {
  const e = await run(code).catch((e) => e);
  expect(e.code).toBe("INVALID_ARGUMENTS");
  expect(e.message).toContain(message);
  expect(e.message).not.toContain("SECRET");
});
it("separates runtime parsers from compilation and suppresses guest data", async () => {
  for (const code of [
    "JSON.parse('{\\\"SECRET\\\":')",
    "new RegExp('[SECRET')",
    "throw new SyntaxError('SECRET')",
  ]) {
    const error = await run(code).catch((e) => e);
    expect(error.message).toContain("SyntaxError");
    expect(error.message).toMatch(/JSON/);
    expect(error.message).not.toContain("SECRET");
  }
  const compile = await run("const SECRET = )").catch((e) => e);
  expect(compile.message).toContain("SyntaxError");
  expect(compile.message).not.toMatch(/SECRET|JSON/);
});
it("redacts short session assignments in guest errors while preserving argument hints", async () => {
  for (const key of [
    "sid_tt",
    "sessionKey",
    "authKey",
    "x-auth-key",
    "jwtId",
  ]) {
    const error = await run('throw new Error("' + key + '=a7b")').catch(
      (e) => e,
    );
    expect(error.message).toContain("脚本主动抛错");
    expect(error.message).not.toContain("a7b");
  }
  for (const hint of ['mode="mall"', 'view="items"', "book_id=123"])
    await expect(
      run("throw new Error(" + JSON.stringify(hint) + ")"),
    ).rejects.toThrow(hint);
});
it("reports only bounded script frames and safe guest messages", async () => {
  const error = await run('function parse(){throw new Error("没有匹配的章节")}\nparse()').catch(e=>e);
  expect(error.message).toContain("没有匹配的章节");
  expect(error.message).toContain("script.js:1");
  await expect(run('throw "缺少参数"')).rejects.toThrow("缺少参数");
  for (const value of ["Cookie: id=demo-marker", "Bearer demo-marker", "https://example.test/?sig=demo-marker", "api_key: demo-marker"]) {
    const failure = await run("throw Error(" + JSON.stringify(value) + ")").catch(e=>e);
    expect(failure.message).not.toContain("demo-marker");
  }
  const long = await run('throw Error("错".repeat(1000))').catch(e=>e);
  expect(long.message.length).toBeLessThan(512);
});
it("keeps printing after an unsupported value", async () => {
  expect(await run("print(1n);return 1")).toEqual({
    value: 1,
    logs: ["[Unserializable]"],
  });
});
it("counts failed calls in the final byte budget", async () => {
  await expect(
    execute(
      "try{await hub.files.get_file(null)}catch{}return 'x'.repeat(32746)",
      vi.fn(),
    ),
  ).rejects.toMatchObject({ code: "RESULT_TOO_LARGE", receipt: { failed: 1 } });
});
it("queues six concurrent requests behind four host slots", async () => {
  let active = 0,
    peak = 0;
  const result = await quickjs.run(
    "return Promise.all(Array.from({length:6},(_,i)=>hub.x.y({i})))",
    async (_s, _t, { i }) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return JSON.stringify(i);
    },
    AbortSignal.timeout(1000),
    { x: ["y"] },
  );
  expect(peak).toBe(4);
  expect(result.value).toEqual([0, 1, 2, 3, 4, 5]);
});
it.each<[string, string]>([
  ...catalog
    .filter((e) => e.tools.length === 1 && e.tools[0]?.name === "echo")
    .map((e): [string, string] => [e.slug + " echo", "echo"]),
  ["ai ping", "echo"],
  ["书圈", "list_community"],
  ["巅峰榜", "discover_catalog"],
  ["划线", "list_community"],
  ["duanping", "list_community"],
  ["段评", "list_community"],
  ["book club", "list_community"],
  ["peak rankings", "discover_catalog"],
  ["highlights", "list_community"],
  ["番茄 目录", "get_directory"],
  ["番茄小说 目录", "get_directory"],
  ["目录 get_directory", "get_directory"],
])("discovers %s", (query, name) => {
  expect(
    search({ query }).items.some((t) =>
      t.signature?.includes("." + name + "("),
    ),
  ).toBe(true);
});
it("measures exact UTF-8 boundaries, advances across 50 and refuses an oversized singleton", () => {
  const echo = definitions.find((t) => t.id === "ai.echo");
  if (!echo) throw Error("Missing pagination sample");
  const sample = Array.from({ length: 107 }, (_, i) => ({
    ...echo,
    id: "ai.t" + i,
    name: "t" + i,
  }));
  const access = {
    ...scope(),
    allowed: new Set(sample.map((t) => t.id)),
  };
  const browse = (cursor?: string) =>
    search({ limit: 50, cursor }, access, sample);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = browse(cursor);
    expect(page.returned).toBe(Math.min(50, sample.length - ids.length));
    ids.push(...page.items.map((t) => t.id));
    cursor = page.next_cursor ?? undefined;
    if (cursor) expect(Number(cursor)).toBe(ids.length);
  } while (cursor);
  expect(ids).toEqual(sample.map((t) => t.id));
  sample[0]!.title += "x".repeat(measureSearchPage(browse()).remainingBytes);
  expect(measureSearchPage(browse()).pageBytes).toBe(searchPageBudget);
  sample[0]!.title += "x";
  expect(browse().returned).toBeLessThan(50);
  const huge = { ...echo, title: "超".repeat(8192) };
  expect(() => search({ detail: true }, scope(), [huge])).toThrow(
    expect.objectContaining({
      code: "RESULT_TOO_LARGE",
      message: expect.stringContaining("detail=false"),
    }),
  );
});

it("ranks exact names and titles first, paging stable ties by count and UTF-8 bytes", () => {
  expect(
    search({ query: "SEARCH-BOOKS", detail: true, limit: 1 }).items[0]?.name,
  ).toBe("search_books");
  const page = search({
    service: "tomato-novel",
    query: "搜索",
    detail: true,
    limit: 3,
  });
  expect(page.items.map((t) => t.name)).toEqual([
    "search_books",
    "search_book_text",
    "search_library",
  ]);
  expect(search({ query: "bilibili" })).toEqual(
    search({ service: "bilibili" }),
  );
  for (const cursor of [
    "",
    "00",
    "-1",
    String(toolCount + 1),
    " 1",
    "2.5",
    "1e3",
    1,
  ])
    expect(() => search({ cursor })).toThrow(/cursor/);
  for (const limit of [0, 51, 1.1, "1"])
    expect(() => search({ limit })).toThrow(/limit/);
});
it("describes every enabled service and keeps scoped searches tool-specific", () => {
  for (const slug of [undefined, ...catalog.map((e) => e.slug)]) {
    const access = scope(catalog.filter(e => !slug || e.slug === slug));
    const description = hubTools(access).tools[0]?.description;
    if (!description) throw Error("Missing root description");
    expect([...description].length).toBeLessThanOrEqual(240);
    const missing = search({ query: "zzzz_missing" }, access);
    expect(missing.service_instructions).toEqual({});
    for (const e of catalog) {
      const label = `${e.slug}(${e.tools.length})`;
      const enabled = !slug || e.slug === slug;
      expect(description.includes(label)).toBe(enabled);
      expect(missing.notice?.includes(label)).toBe(enabled);
    }
  }
  expect(search({ service: "files", query: "按需" }).total).toBe(0);
  for (const query of ["临时储物柜", "file storage"])
    expect(search({ service: "files", query }).total).toBe(
      search({ service: "files" }).total,
    );
  expect(search({ service: "files", query: "撤销短链" }).items[0]?.id).toBe(
    "files.revoke_link",
  );
});

// Parse type expressions independently of the renderer. Resolve aliases and
// merge intersections before comparing field order, presence and annotations.
function expand(text: string, defs: Record<string, string> = {}): string {
  const tokens = text.match(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\w+|./g) ?? [];
  let pos = 0;
  function take(token: string) {
    if (tokens[pos] !== token)
      throw Error(
        "Expected " + token + " near " + tokens.slice(pos, pos + 4).join(""),
      );
    pos++;
  }
  function type(): string {
    const parts: string[] = [];
    do {
      if (parts.length) take("|");
      let atom = "";
      if (tokens[pos] === "{") {
        const fields: string[] = [];
        do {
          if (fields.length) take("&");
          take("{");
          while (tokens[pos] !== "}") {
            const k = tokens[pos++]!;
            const optional = tokens[pos] === "?";
            if (optional) pos++;
            take(":");
            fields.push(k + (optional ? "?" : "") + ":" + type());
            if (tokens[pos] === ",") pos++;
          }
          take("}");
        } while (tokens[pos] === "&");
        atom = "{" + fields.sort().join(",") + "}";
      } else if (tokens[pos] === "Array") {
        pos++;
        take("<");
        atom = "Array<" + type() + ">";
        take(">");
      } else atom = tokens[pos++]!;
      while (tokens[pos]?.startsWith("/*")) atom += tokens[pos++];
      parts.push(atom);
    } while (tokens[pos] === "|");
    return parts.join("|");
  }
  let expansions = 0;
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i]!;
    if (!/^T\d+$/.test(k)) continue;
    if (!defs[k] || ++expansions > 1000) throw Error("Invalid alias " + k);
    tokens.splice(
      i,
      1,
      ...(defs[k].match(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\w+|./g) ?? []),
    );
    i--;
  }
  const result = type();
  expect(pos).toBe(tokens.length);
  return result;
}
function expectedType(schema: any, detail: boolean): string {
  const {
    type,
    properties,
    required,
    items,
    anyOf,
    enum: values,
    const: literal,
    description,
    additionalProperties,
    $schema,
    ...constraints
  } = schema;
  let value: string;
  if (properties)
    value =
      "{" +
      Object.entries(properties)
        .map(
          ([k, v]) =>
            k +
            (required?.includes(k) ? "" : "?") +
            ":" +
            expectedType(v, detail),
        )
        .sort()
        .join(",") +
      "}";
  else if (items) value = "Array<" + expectedType(items, detail) + ">";
  else if (anyOf)
    value = anyOf.map((x: unknown) => expectedType(x, detail)).join("|");
  else if (values)
    value = values.map((x: unknown) => JSON.stringify(x)).join("|");
  else if (literal !== undefined) value = JSON.stringify(literal);
  else
    value = [type]
      .flat()
      .map((t) => (t === "integer" ? (detail ? "int" : "number") : t))
      .join("|");
  if (!detail) return value;
  if (constraints.minimum === Number.MIN_SAFE_INTEGER)
    delete constraints.minimum;
  if (constraints.maximum === Number.MAX_SAFE_INTEGER)
    delete constraints.maximum;
  if (Object.keys(constraints).length)
    value += "/*" + JSON.stringify(constraints) + "*/";
  return value + (description ? "/*" + description + "*/" : "");
}

it("expands consecutive shared types to every original field, constraint and description", () => {
  expect(definitions).toHaveLength(50);
  for (const detail of [false, true])
    for (const service of [...catalog.map((e) => e.slug), undefined])
      for (const limit of [1, 5, 50]) {
        let cursor: string | undefined;
        do {
          const page = search({ detail, service, limit, cursor });
          const defs = page.shared_types ?? {};
          const uses =
            JSON.stringify([page.items, Object.values(defs)]).match(
              /\bT\d+\b/g,
            ) ?? [];
          Object.keys(defs).forEach((k, i) => {
            expect(k).toBe("T" + (i + 1));
            expect(uses.filter((x) => x === k).length).toBeGreaterThan(1);
          });
          for (const item of page.items) {
            const t = definitions.find((t) => t.id === item.id)!;
            if (detail) {
              expect(item).not.toHaveProperty("signature");
              expect(item).not.toHaveProperty("outputSchema");
              expect(item).not.toHaveProperty("input");
              expect(item.inputSchema).toBeDefined();
              expect(item.call).toBe("hub." + t.id.replaceAll("-", "_"));
              expect(expand(item.output!, defs), item.id).toBe(
                expectedType(t.outputSchema, true),
              );
            } else {
              expect(item.description).toContain(
                t.annotations.readOnlyHint ? "只读" : "写入",
              );
              const args = item.signature!.slice(0, -1).split("(args:")[1]!;
              expect(expand(args, defs), item.id).toBe(
                expectedType(t.inputSchema, false),
              );
            }
          }
          cursor = page.next_cursor ?? undefined;
        } while (cursor);
      }
});

it("keeps business description fields and returns self-contained hub.api details", async () => {
  const id = "netease-music.get_catalog_entity";
  const page = search({ tool: id, detail: true });
  expect(page.items[0]?.output).toMatch(/T1&\{/);
  expect(page.shared_types?.T1).toContain("description?");
  const result = await execute(
    'return hub.api("netease-music.get_catalog_entity")',
    vi.fn(),
  );
  expect(result.structuredContent.value).toEqual({
    ...page.items[0],
    shared_types: page.shared_types,
  });
});

function externalPage(
  inputSchema: Record<string, unknown>,
  detail = true,
  extra: Record<string, unknown> = {},
  count=1,
) {
  const tool = {
    id: "demo.find",
    name: "find",
    title: "查找",
    description: "查找页面",
    service: "demo",
    inputSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: true,
      idempotentHint: true,
    },
    ...extra,
  };
  const access = scope([
    {
      kind: "upstream",
      slug: "demo",
      name: "Demo",
      summary: "",
      id: "test",
      status: null,
      hash: "demo",
      instructions: "说明",
      serverInfo: undefined,
      tools:
        count === 1
          ? [tool]
          : Array.from({ length: count }, (_, i) => {
              const name = "find_" + String(i).padStart(123, "a");
              return { ...tool, name, id: "demo." + name };
            }),
    },
  ]);
  const page = search({ service: "demo", detail }, access);
  expect(measureSearchPage(page).pageBytes).toBeLessThanOrEqual(
    searchPageBudget,
  );
  return page;
}

it("keeps the cursor when 200 long external names cannot fit alongside a reduced schema", () => {
  const schema = {
    type: "object",
    properties: { q: { type: "string", description: "d".repeat(30000) } },
  };
  const page = externalPage(schema, true, {}, 200);
  expect(page.total).toBe(200);
  expect(page.returned).toBeGreaterThan(0);
  expect(page.next_cursor).toBe(String(page.returned));
  expect((page.omitted_tools ?? []).length).toBeLessThan(
    page.total - page.returned,
  );
});
it("projects external metadata and annotations into the closed root contract", () => {
  const schema = {
    type: "object",
    properties: { description: { type: "string", default: "文字" } },
    additionalProperties: false,
  };
  const page = externalPage(schema, true, {
    _meta: { secret: "hidden" },
    icons: [],
    more: 1,
    annotations: {
      readOnlyHint: true,
      openWorldHint: "yes",
      idempotentHint: 1,
      destructiveHint: false,
      extra: true,
    },
    outputSchema: schema,
  });
  const validate = new Ajv().compile(hubTools(scope()).tools[0]!.outputSchema);
  expect(validate(page), JSON.stringify(validate.errors)).toBe(true);
  expect(page.items[0]).toEqual({
    id: "demo.find",
    service: "demo",
    name: "find",
    call: "hub.demo.find",
    title: "查找",
    description: "查找页面",
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: schema,
    output: expect.stringContaining("description?:string"),
  });
  expect(validate({ ...page, items: [{ ...page.items[0], icons: [] }] })).toBe(
    false,
  );
});

it.each([
  [800, 0, "输入约束已转"],
  [150, 230, "长说明"],
  [400, 230, "仅展示调用结构"],
  [3000, 0, "仅展示部分顶层"],
] as const)(
  "fits a large external schema with %i fields and %i characters per note",
  (n, len, notice) => {
    const properties = Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        "field" + i,
        { type: "string", description: "x".repeat(len) },
      ]),
    );
    const last = "field" + (n - 1);
    const schema = {
      type: "object",
      required: [last],
      additionalProperties: false,
      properties: {
        ...properties,
        option: {
          type: "string",
          pattern: "^[ab]$",
          default: "a",
          description: "完整说明",
          minLength: 1,
        },
        num: { type: "integer", minimum: 2, maximum: 10 },
        choice: { enum: Array.from({ length: 30 }, (_, i) => i) },
      },
    };
    expect(Buffer.byteLength(JSON.stringify(schema))).toBeGreaterThan(35000);
    const page = externalPage(schema);
    expect(page.notice).toContain(notice);
    const item = page.items[0]!;
    expect(item).not.toHaveProperty("inputSchema");
    expect(item.input).toContain(last + ":string");
    if (n === 800)
      for (const token of [
        "完整说明",
        "pattern",
        "^[ab]$",
        "default",
        "minLength",
        "minimum",
        "maximum",
        "additionalProperties",
        "field0?:string",
      ])
        expect(item.input).toContain(token);
    if (n === 150) expect(item.input).toContain("/*+14*/");
    if (n === 400) expect(item.input).not.toContain("完整说明");
    if (n === 3000) {
      expect(item.input).toContain("/*+2923*/");
      const compact = externalPage(schema, false);
      expect(compact.notice).toContain("顶层");
      expect(compact.items[0]?.signature).toContain(last + ":string");
    }
  },
);

it.each([
  [400, "仅展示调用结构"],
  [3000, "仅展示部分顶层"],
] as const)(
  "keeps unconditional allOf keys required across %i fields",
  (count, notice) => {
    const schema = {
      type: "object",
      properties: {
        ...Object.fromEntries(
          Array.from({ length: count - 1 }, (_, i) => [
            "field" + i,
            { type: "string", description: "x".repeat(100) },
          ]),
        ),
        key: { type: "string" },
      },
      allOf: [{ required: ["key"] }],
    };
    expect(valid(schema, {})).toBe(false);
    expect(valid(schema, { key: "ok" })).toBe(true);
    const page = externalPage(schema);
    expect(page.notice).toContain(notice);
    expect(page.items[0]?.input).toContain("key:string");
    expect(page.items[0]?.input).not.toMatch(/key\?:|unknown/);
  },
);

it.each(["oneOf", "anyOf"])(
  "keeps %s requirements local inside unconditional allOf",
  (choice) => {
    const schema = {
      type: "object",
      properties: {
        id: { type: "string" },
        key: { type: "string" },
        a: { type: "string" },
        b: { type: "string" },
      },
      required: ["id"],
      allOf: [
        { allOf: [{ required: ["key"] }] },
        { [choice]: [{ required: ["a"] }, { required: ["b"] }] },
      ],
    };
    expect(valid(schema, { id: "x", a: "x" })).toBe(false);
    for (const option of ["a", "b"])
      expect(valid(schema, { id: "x", key: "ok", [option]: "x" })).toBe(true);
    expect(externalPage(schema, false).items[0]?.signature).toContain(
      "{id:string,key:string,a?:string,b?:string}",
    );
  },
);

it("shares repeated external shapes without rewriting quoted literals or comment content", () => {
  const properties = {
    description: { type: "string", description: "原文 */ 保留" },
    another_long_field_name: { type: "integer" },
    last_field_name: { type: "boolean" },
  };
  const base = { type: "object", properties };
  const schema = {
    type: "object",
    properties: {
      a: base,
      b: base,
      c: {
        const:
          "{description?:string,another_long_field_name?:number,last_field_name?:boolean}",
      },
    },
  };
  const compact = externalPage(schema, false);
  expect(compact.shared_types?.T1).toContain("description?:string");
  expect(compact.items[0]?.signature).toContain('c?:"{description?:string');
  const detail = externalPage({}, true, { outputSchema: schema });
  expect(detail.shared_types?.T1).toContain("原文 *\\/ 保留");
});

it("bounds external compact enums, titles, field names and literal text", () => {
  const schema = {
    type: "object",
    properties: {
      "weird-key": {
        enum: Array.from({ length: 6000 }, (_, i) => "value" + i),
      },
    },
  };
  const compact = externalPage(schema, false);
  expect(compact.items[0]?.signature).toContain('"weird-key"?:"value0"');
  expect(compact.items[0]?.signature).toContain("/*+5984*/");
  for (const detail of [true, false])
    externalPage(
      {
        type: "object",
        properties: { ["长".repeat(30000)]: { const: "巨".repeat(50000) } },
      },
      detail,
      { title: "👋".repeat(50000) },
    );
});

it("resolves local pointers, nested and mutual cycles, tuples and alternatives", () => {
  const schema = {
    type: "object",
    properties: {
      a: { $ref: "#/$defs/A" },
      b: { $ref: "#/definitions/B" },
      c: { oneOf: [{ type: "boolean" }, { type: "null" }] },
      d: { allOf: [{ type: "number" }, { type: "integer" }] },
      e: {
        type: "array",
        prefixItems: [{ type: "string" }, { type: "boolean" }],
        items: false,
      },
    },
    $defs: {
      A: { $ref: "#/$defs/A" },
      inner: {
        definitions: {
          node: {
            type: "object",
            properties: { next: { $ref: "#/definitions/B" } },
          },
        },
      },
    },
    definitions: { B: { $ref: "#/$defs/inner/definitions/node" } },
  };
  const page = externalPage(schema, false);
  expect(page.shared_types).toEqual({ T1: "T1", T2: "T3", T3: "{next?:T2}" });
  expect(page.items[0]?.signature).toContain(
    "a?:T1,b?:T2,c?:boolean|null,d?:number&number,e?:[string,boolean]",
  );
  expect(signature(schema)).toContain("next?:unknown");
  expect(
    externalPage(schema, true, { outputSchema: schema }).items[0]?.output,
  ).toContain("oneOf<boolean,null>");
});

it("includes remaining service names inside the reduced detail budget", () => {
  const page = search({ service: "tomato-novel", detail: true });
  expect(page.next_cursor).not.toBeNull();
  const ids = new Set(page.items.map((t) => t.id));
  const remaining = new Set(
    search({ service: "tomato-novel", limit: 50 })
      .items.filter((t) => !ids.has(t.id))
      .map((t) => t.id),
  );
  expect(page.omitted_tools?.length).toBeGreaterThan(0);
  for (const name of page.omitted_tools ?? [])
    expect(remaining.delete("tomato-novel." + name)).toBe(true);
  expect(measureSearchPage(page).pageBytes).toBeLessThanOrEqual(
    searchPageBudget,
  );
});
it("keeps shared definitions within the real discovery byte budget and preserves nested fields", () => {
  const tomato = search({ service: "tomato-novel", limit: 50 });
  const files = search({ service: "files", limit: 50 });
  expect(measureSearchPage(tomato).pageBytes).toBeLessThan(searchPageBudget);
  expect(measureSearchPage(files).pageBytes).toBeLessThan(searchPageBudget);
  expect(tomato.returned).toBe(
    catalog.find((e) => e.slug === "tomato-novel")?.tools.length,
  );
  expect(tomato.next_cursor).toBeNull();
  expect(files.returned).toBe(
    catalog.find((e) => e.slug === "files")?.tools.length,
  );
  expect(files.next_cursor).toBeNull();
  const searchBookText = tomato.items.find(
    (x) => x.id === "tomato-novel.search_book_text",
  )!.signature;
  expect(searchBookText).toContain("book_id:");
  const shelf = tomato.items.find((x) => x.id === "tomato-novel.list_shelf")!;
  expect(shelf.signature).toContain("view");

  const small = search({ service: "tomato-novel", limit: 5 });
  expect(small.returned).toBe(5);
  expect(small.next_cursor).toBe("5");
  const second = search({ service: "tomato-novel", limit: 5, cursor: "5" });
  expect(second.returned).toBe(5);
  expect(second.next_cursor).toBe("10");

  const detail = search({ service: "tomato-novel", tool: "search_book_text" });
  expect(detail.items[0]?.signature).not.toMatch(/&T\d+/);
  expect(detail.service_instructions["tomato-novel"]).toBe(
    meta["tomato-novel"].instructions,
  );
});

it("attaches guides only for services on the returned page and includes short guides verbatim", () => {
  for (const detail of [false, true]) {
    const page = search({
      cursor: String((catalog[0]?.tools.length ?? 0) - 1),
      limit: 2,
      detail,
    });
    const expected = catalog.slice(0, 2).map((e) => e.slug);
    expect(page.items.map((t) => t.id.split(".")[0])).toEqual(expected);
    for (const slug of expected)
      expect(page.service_instructions[slug]).toContain(
        meta[slug].instructions,
      );
    const files = search({ service: "files", limit: 2, detail });
    expect(files.service_instructions).toEqual({
      files: meta.files.instructions,
    });
    expect("annotations" in files.items[0]!).toBe(detail);
  }
  expect(
    search({ service: "netease-music" }).service_instructions["netease-music"],
  ).toContain(meta["netease-music"].instructions);
  expect(
    search({ service: "netease-music", tool: "get_track", detail: true })
      .service_instructions["netease-music"],
  ).toBe(meta["netease-music"].instructions);
  expect(
    search({ service: "netease-music", query: "撤回" }).items.map((x) => x.id),
  ).toContain("netease-music.update_playlist_tracks");
});

it("suggests a scoped tool for misspellings without executing it or echoing guest data", async () => {
  const invoke = vi.fn(async () => Response.json({}));
  for (const code of [
    "await hub.files.creat_link({})",
    'await hub.call("files","creat_link",{})',
    "await hub.tomato_novel.get_chpter({})",
  ]) {
    await expect(execute(code, invoke)).rejects.toThrow(
      code.includes("files")
        ? /UNKNOWN_TOOL.*create_link/
        : /UNKNOWN_TOOL.*get_chapter/,
    );
  }
  await expect(
    execute(
      'await hub.call("files","creat_link",{})',
      invoke,
      scope(catalog.filter(e=>e.slug!=="files")),
    ),
  ).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
    message: expect.stringMatching(/UNKNOWN_TOOL.*search_tools$/),
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps direct matches narrow and suggests visible services on a miss", () => {
  expect(search({ query: "wyy" })).toEqual(
    search({ service: "netease-music" }),
  );
  expect(() => search({ tool: "get_book_detail", cursor: "1" })).toThrow(
    /cursor/,
  );
  const access = scope(catalog.filter(e=>e.slug!=="bilibili"));
  expect(search({ query: "zzzz_missing" }, access).notice).toContain("未找到工具");
  expect(search({ tool: "get_book" }).items[0]?.signature).toContain(
    "book_id?:string",
  );
  expect(search({ tool: "ai.echo" }).items[0]?.signature).toContain("message:");
});
it("points feedback searches to platform tools without changing business matches", () => {
  for (const query of ["安灯", "投诉", "工具故障", "工具问题", "摩擦", "缺少能力", "能力缺口", "BUG", "andon", "report   andon", "report-bug"]) {
    const page = search({ query });
    expect(page.notice).toContain("report_andon");
    expect(page.notice).toContain("inspect_calls");
    expect(page.items.some((t) => t.id.startsWith("hub."))).toBe(false);
  }
  const global = search({ query: "反馈" });
  const music = search({ query: "反馈", service: "netease-music" });
  expect(global.notice).toContain("report_andon");
  expect(music.notice).toBeUndefined();
  expect(music.items.map((t) => t.id)).toContain("netease-music.post_feedback");
  expect(global.items.filter((t) => t.id.startsWith("netease-music."))).toEqual(music.items);
  expect(search({ query: "echo" }).notice).toBeUndefined();
});
it("renders nullable JSON Schema type arrays as unions", () => {
  const rank = search({ tool: "get_directory", detail: true }).items[0]?.output;
  expect(rank).toMatch(/next_offset:(int|number)\|null/);
  expect(
    search({ tool: "list_community", detail: true }).items[0]?.output,
  ).toContain("next_cursor:string|null");
});
it("discovers compact definitions and limits attachments", () => {
  for (const t of definitions) {
    const page = search({ detail: true, tool: t.id });
    expect(page.items.map((item) => item.id)).toEqual([t.id]);
    expect(measureSearchPage(page).remainingBytes).toBeGreaterThan(0);
    expect(page.notice).toBeUndefined();
    expect(page.items[0]?.inputSchema).toBeDefined();
    expect(page.items[0]).not.toHaveProperty("input");
  }
  const found = [];
  let cursor: string | undefined;
  do {
    const page = search({ detail: true, limit: 50, cursor });
    expect(page.total).toBe(toolCount);
    bytes(
      page,
      24 * 1024,
      evidence(
        "discovers compact",
        toolCount,
        found.length,
        "discovery",
        24576,
      ),
    );
    expect(page.items.length).toBeGreaterThan(0);
    found.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor) expect(cursor).toBe(String(found.length));
  } while (cursor);
  expect(found).toHaveLength(toolCount);
  expect(new Set(found.map((t) => t.id)).size).toBe(toolCount);
  expect(search({ tool: "ai.echo" }).items.map((t) => t.id)).toEqual([
    "ai.echo",
  ]);
  for (const t of found) {
    expect(t.description?.trim()).toBeTruthy();
    expect(t.output).toBeTruthy();
    expect(t).not.toHaveProperty("signature");
  }
  expect(JSON.stringify(found)).not.toMatch(
    /\$schema|9007199254740991|string\|string/,
  );
  expect(search({ tool: "ai.echo" }).items[0]?.signature).toContain(
    "message:string",
  );
  expect(search({ query: "zzzz_missing" }).notice).toContain("service 枚举");
  expect(search({ query: "search_books", detail: true }).items).toContainEqual(
    expect.objectContaining({ name: "search_books" }),
  );
  expect(found.map((t) => t.id)).toEqual(
    catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name)),
  );
  const json = strip({ content: [{ type: "image", data: "SECRET" }] }, true);
  expect(json).not.toContain("SECRET");
  const payload = (n: number) =>
    strip({ content: [], structuredContent: "x".repeat(n) });
  expect(payload(131070)).toHaveLength(131072);
  expect(() => payload(131071)).toThrow(/RESULT_TOO_LARGE.*128 KiB/);
});
it("SDK handshake, echoes and notification", async () => {
  const env = {
    DB: fixture().DB,
    TOMATO_RUNTIME: {},
  } as unknown as Env;
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://mcp.isok.dev/mcp"), {
      fetch: async (input, init) => {
        const r = new Request(input as string, init as RequestInit);
        r.headers.set("Authorization", auth.Authorization);
        return gateway.fetch(r, env, ctx);
      },
    }),
  );
  const listed = (await client.listTools()).tools;
  for (const t of listed) {
    expect(t.title).toMatch(/\p{Script=Han}/u);
    expect(t.description).toMatch(/\p{Script=Han}/u);
  }
  for (const t of listed) {
    for (const param of Object.values(t.inputSchema.properties ?? {}))
      expect(param).toHaveProperty("description", expect.any(String));
    expect(t.title).toBeTruthy();
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.outputSchema?.type).toBe("object");
    expect(t.annotations).toEqual({
      readOnlyHint: ["search_tools", "inspect_calls"].includes(t.name),
      destructiveHint: t.name === "run_code",
      idempotentHint: ["search_tools", "inspect_calls"].includes(t.name),
      openWorldHint: t.name === "run_code",
    });
    const bad = await client.callTool({
      name: t.name,
      arguments: { extra: true },
    });
    expect(bad.isError).toBe(true);
    expect(bad).not.toHaveProperty("structuredContent");
  }
  if (!listed[0]?.outputSchema || !listed[1])
    throw Error("Missing root contracts");
  const validate = new Ajv().compile(listed[0].outputSchema);
  for (const detail of [false, true]) {
    const result = search({ detail });
    expect(result.total).toBe(toolCount);
    expect(result.next_cursor).toBe(
      result.total > result.items.length ? String(result.items.length) : null,
    );
    expect(validate({ ...result, total: undefined })).toBe(false);
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...result, limits: {} })).toBe(false);
    expect(validate({ ...result, service_instructions: { files: 123 } })).toBe(
      false,
    );
    expect(
      validate({
        ...result,
        items: [{ ...result.items[0], annotations: { readOnlyHint: "yes" } }],
      }),
    ).toBe(false);
  }
  const found = await client.callTool({
    name: "search_tools",
    arguments: {
      service: "ai",
      query: "AI echo",
      detail: true,
    },
  });
  expect(found.structuredContent).toMatchObject({
    service_instructions: { ai: meta.ai.instructions },
    items: [
      {
        annotations: { readOnlyHint: true },
        call: "hub.ai.echo",
        output: expect.stringContaining("echo:string"),
      },
    ],
  });
  expect(search({ query: "tomato-novel get_video" }).items).toEqual([]);
  expect(listed.map((t) => t.name)).toEqual([
    "search_tools",
    "run_code",
    "inspect_calls",
    "report_andon",
  ]);
  expect(listed[1].description).toContain("ToolError");
  expect(listed[1].description).toContain("err.code");
  const invoke = (code: string) =>
    client.callTool({ name: "run_code", arguments: { code } });
  for (const [code, reason] of [
    ["你".repeat(10923), "代码超过 32 KiB"],
    ["return )", "SyntaxError"],
    ["return null.x", "TypeError"],
    ["return absent", "ReferenceError"],
    ["return new Array(-1)", "RangeError"],
    ["throw Error('/Users/private\\nsecret')", "脚本主动抛错"],
  ] as const) {
    const bad = await invoke(code);
    expect(bad.isError).toBe(true);
    expect(bad).not.toHaveProperty("structuredContent");
    expect(JSON.stringify(bad.content)).toContain(reason);
    expect(JSON.stringify(bad.content)).not.toMatch(
      /secret|Users|stack|node_modules/,
    );
  }
  const result = await invoke(
    "await hub.ai.echo({message:'ping'});return await hub.call('ai','echo',{message:'pong'})",
  );
  expect(result.structuredContent).toMatchObject({
    value: { echo: "pong", service: "ai" },
  });
  await Promise.all(waits);
  await client.close();
});
it("resumes discovery with the same page size and page-local types", async () => {
  const invoke = vi.fn();
  const result = await execute(
    'const page=hub.api({service:"tomato-novel", limit:5});return [page,hub.api({service:"tomato-novel", limit:5, cursor:page.next_cursor}).items[0]]',
    invoke,
  );
  const page = search({ service: "tomato-novel", limit: 5 });
  expect(page.next_cursor).toBe("5");
  expect(result.structuredContent.value).toEqual([
    page,
    search({ service: "tomato-novel", limit: 5, cursor: page.next_cursor })
      .items[0],
  ]);
  expect(invoke).not.toHaveBeenCalled();
});
it.each([
  ["too_large", "REQUEST_FAILED"],
  [
    JSON.stringify({
      code: -101,
      error: "Login required; choose a public resource",
    }),
    "REQUEST_FAILED",
  ],
  [JSON.stringify({ code: 429, error: "invalid" }), "RATE_LIMITED"],
  [
    JSON.stringify({
      code: "upstream_error",
      retryable: true,
      message: "invalid",
    }),
    "REQUEST_FAILED",
  ],
  [
    JSON.stringify({
      code: "invalid_arguments",
      message: "Missing book_id",
      next_action: "check item_id",
    }),
    "INVALID_ARGUMENTS: 请用 search_tools(detail=true) 核对字段",
  ],
  ...[
    "NetEase response exceeds 4 MiB",
    "Transcription busy",
    "AI quota exhausted",
    "Media service under maintenance",
    "Speech not found",
    "Invalid arguments",
    "Chapter read rate limited",
    "网易云响应超过 4 MiB",
    "COOLDOWN",
    "missing book_id",
  ].map((message) => [message, "REQUEST_FAILED"]),
])(
  "categorizes %s without guessing an ambiguous field",
  async (message, expected) => {
    await expect(
      execute("await hub.tomato_novel.list_community({})", async () =>
        Response.json({
          result: {
            isError: true,
            content: [{ type: "text", text: message }],
          },
        }),
      ),
    ).rejects.toThrow(expected);
  },
);
it.each([
  ["rate_limited", "busy", "RATE_LIMITED"],
  ["MAINTENANCE", "invalid", "MAINTENANCE"],
  ["TIMEOUT", "工具调用超过 10 秒", "TIMEOUT"],
  ["invalid_response", "章节正文响应格式异常", "INVALID_RESPONSE"],
  ["INVALID_RESPONSE", "网易云响应格式无效", "INVALID_RESPONSE"],
])(
  "classifies %s without treating MCP wrapper keys as arguments",
  async (code, message, expected) => {
    const invoke = async () =>
      Response.json({
        result: {
          isError: true,
          structuredContent: { code },
          content: [{ type: "text", text: message }],
        },
      });
    await expect(
      execute('await hub.tomato_novel.search_books({query:"ping"})', invoke),
    ).rejects.toThrow(expected);
  },
);
it("discovers only scoped tools synchronously without spending business calls", async () => {
  const access = scope(catalog.filter(e=>e.slug==="tomato-novel"));
  const invoke = vi.fn(async () => Response.json({ result: { content: [] } }));
  const script = (code: string) => execute(code, invoke, access);
  const first = await script(
    `return [hub.api(),hub.api("tomato_novel"),await hub.api("tomato-novel.search-books"),hub.api({limit:1})]`,
  );
  const second = await script(
    `return [hub.api("bilibili"),hub.api("tomato_novel.get_book"),hub.api("netease-music")]`,
  );
  expect([
    ...(first.structuredContent.value as unknown[]),
    ...(second.structuredContent.value as unknown[]),
  ]).toEqual([
    [
      {
        service: "tomato-novel",
        name: expect.any(String),
        summary: catalog.find((e) => e.slug === "tomato-novel")!.summary,
        count: catalog.find((e) => e.slug === "tomato-novel")?.tools.length,
      },
    ],
    search({ service: "tomato_novel", limit: 50 }, access),
    search({ tool: "tomato-novel.search_books", detail: true }, access)
      .items[0],
    search({ limit: 1 }, access),
    search({ service: "bilibili", limit: 50 }, access),
    {
      ...search({ tool: "tomato-novel.get_book", detail: true }, access)
        .items[0],
      shared_types: expect.objectContaining({ T1: expect.any(String) }),
    },
    search({ service: "netease-music", limit: 50 }, access),
  ]);
  expect(invoke).not.toHaveBeenCalled();
  await script(
    "for(let i=0;i<20;i++)hub.api();for(let i=0;i<32;i++)await hub.tomato_novel.search_books()",
  );
  expect(invoke).toHaveBeenCalledTimes(32);
  await expect(
    script("try{for(let i=0;i<21;i++)hub.api()}catch{}"),
  ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
  await expect(script("hub.api({unknown:1})")).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
});
it("preserves structured errors across QuickJS without trusting guest messages", async () => {
  const script = (code: string) =>
    execute(
      code,
      async () =>
        Response.json({
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code: "INVALID_ARGUMENTS",
                  retryable: false,
                }),
              },
            ],
          },
        }),
      scope(catalog.filter(e=>e.slug!=="files")),
    );
  await expect(script("await hub.ai.echo({})")).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  await expect(
    script("try{await hub.call('files','list_files',{})}catch{}"),
  ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
  await expect(
    script("try{await hub.ai.echo({})}catch(e){return e.code}"),
  ).resolves.toMatchObject({
    structuredContent: { value: "INVALID_ARGUMENTS" },
  });
  await expect(
    script(
      "try{await hub.ai.echo({})}catch(e){throw {name:e.name,message:e.message,code:e.code}}",
    ),
  ).rejects.toThrow("脚本主动抛错");
});
function locker() {
  const spill = vi.fn<SpillSink>(async () => ({
    file_id: "f_123456789012",
    expires_at: 123456,
  }));
  return {
    spill,
    read: () => new TextDecoder().decode(spill.mock.calls[0]![0].bytes),
  };
}
const oversized = { body: "大".repeat(50000) };
function withSpill(
  code: string,
  spill?: SpillSink,
  data: unknown = oversized,
  access = scope(),
) {
  return execute(
    code,
    async () =>
      Response.json({
        result:
          typeof data === "string"
            ? { content: [{ type: "text", text: data }] }
            : { content: [], structuredContent: data },
      }),
    access,
    undefined,
    undefined,
    spill,
  );
}
it.each([300 * 1024, 2 * 1024 * 1024 - 22])(
  "executes the overflow hint within the call budget for %i bytes",
  async (length) => {
    const { spill, read } = locker();
    const result = await withSpill("return 'x'.repeat(" + length + ")", spill);
    const hint = (result.structuredContent as { overflow: { hint: string } })
      .overflow.hint;
    const json = read();
    let calls = 0,
      consumed = 0;
    const output = await execute(hint, async (entry, tool, args) => {
      calls++;
      expect([entry.slug, tool]).toEqual(["files", "get_file"]);
      const { offset, max_chars } = args as {
        offset: number;
        max_chars: number;
      };
      const text = json.slice(offset, offset + max_chars);
      expect(offset).toBe(consumed);
      const next = offset + text.length;
      consumed = next;
      return Response.json({
        result: {
          content: [],
          structuredContent: {
            text,
            has_more: next < json.length,
            next_offset: next < json.length ? next : null,
          },
        },
      });
    });
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(32);
    if (length < 1024 * 1024) {
      expect(consumed).toBe(json.length);
      expect(output.structuredContent).toEqual({
        value: Object.keys(JSON.parse(json)),
        logs: [],
      });
    } else {
      expect(consumed).toBeLessThan(json.length);
      expect(output.structuredContent).toMatchObject({
        value: { next_offset: consumed },
      });
    }
  },
);
it("spills the complete output envelope and preserves failed calls and Unicode boundaries", async () => {
  const { spill, read } = locker();
  const value = "x".repeat(4082) + "中😀".repeat(6000);
  const out = await execute(
    "try{await hub.ai.echo({})}catch{};return 'x'.repeat(4082)+'中😀'.repeat(6000)",
    async () => new Response("", { status: 400 }),
    undefined,
    undefined,
    undefined,
    spill,
  );
  const expected = {
    value,
    logs: [],
    failed_calls: [{ seq: 1, tool: "ai.echo", code: "INVALID_ARGUMENTS" }],
  };
  expect(JSON.parse(read())).toEqual(expected);
  expect(out).toMatchObject({
    isError: false,
    structuredContent: {
      value: null,
      logs: [],
      truncated: true,
      failed_calls: expected.failed_calls,
      overflow: {
        file_id: "f_123456789012",
        expires_at: 123456,
        mime_type: "application/json",
        total_bytes: Buffer.byteLength(read()),
        preview: '{"value":"' + "x".repeat(4082) + "中",
        preview_bytes: 4095,
        hint: expect.any(String),
      },
    },
  });
  expect(
    new Ajv().compile(hubTools(scope()).tools[1]!.outputSchema)(
      out.structuredContent,
    ),
  ).toBe(true);
});
it.each([0, 40000])(
  "preserves NUL at offset %i and the complete log tail",
  async (offset) => {
    const { spill, read } = locker();
    const log = "a".repeat(offset) + "\0" + "b".repeat(40000 - offset) + "tail";
    const out = await withSpill(
      "print('a'.repeat(" +
        offset +
        ")+'\\0'+'b'.repeat(" +
        (40000 - offset) +
        ")+'tail')",
      spill,
    );
    expect(out).toMatchObject({
      isError: false,
      structuredContent: { truncated: true },
    });
    expect(JSON.parse(read()).logs[0] === log).toBe(true);
  },
);
it("counts mixed UTF-8 exactly across discovery, child and final spill boundaries", async () => {
  const text = (n: number) =>
    mixed.repeat(Math.floor(n / 7)) + "x".repeat(n % 7);
  for (const extra of [0, 1]) {
    const page = { title: "" };
    page.title = text(24576 - Buffer.byteLength(JSON.stringify(page)) + extra);
    expect(measureSearchPage(page).remainingBytes).toBe(extra ? -1 : 0);
    const child = { body: "" };
    child.body = text(
      131072 - Buffer.byteLength(JSON.stringify(child)) + extra,
    );
    const childSink = locker();
    const result = await withSpill(
      "try{return (await hub.ai.echo({})).body.length}catch(e){return e.code}",
      childSink.spill,
      child,
    );
    expect(result.structuredContent.value).toBe(
      extra ? "RESULT_TOO_LARGE" : child.body.length,
    );
    if (extra) expect(childSink.read()).toBe(JSON.stringify(child));
    else expect(childSink.spill).not.toHaveBeenCalled();
    const n =
      32768 -
      Buffer.byteLength(JSON.stringify({ value: "", logs: [] })) +
      extra;
    const final = locker();
    const out = await withSpill(
      `return '${mixed}'.repeat(${Math.floor(n / 7)})+'x'.repeat(${n % 7})`,
      final.spill,
    );
    if (extra) expect(out.structuredContent).toMatchObject({ truncated: true });
    else expect(final.spill).not.toHaveBeenCalled();
    const json = extra ? final.read() : JSON.stringify(out.structuredContent);
    expect(Buffer.byteLength(json)).toBe(32768 + extra);
    expect(JSON.parse(json).value).toBe(text(n));
  }
});
it.each([32768, 2097152])(
  "counts encoded NUL logs and value exactly at %i bytes",
  async (limit) => {
    const { spill, read } = locker();
    const base = { value: "", logs: ["\0tail", "中"] };
    const n = limit - Buffer.byteLength(JSON.stringify(base));
    const code = (extra: number) =>
      "print('\\0tail');print('中');return 'x'.repeat(" + (n + extra) + ")";
    const out = await withSpill(code(0), spill);
    const saved = limit === 32768 ? out.structuredContent : JSON.parse(read());
    expect(saved.logs).toEqual(base.logs);
    expect(saved.value.length).toBe(n);
    if (limit === 32768) {
      expect(spill).not.toHaveBeenCalled();
      await expect(withSpill(code(1), spill)).resolves.toMatchObject({
        structuredContent: { truncated: true },
      });
    } else {
      await expect(withSpill(code(1), spill)).rejects.toMatchObject({
        code: "RESULT_TOO_LARGE",
      });
    }
    expect(spill).toHaveBeenCalledTimes(1);
  },
);
it("spills logs, leaving inline responses unchanged through 32 KiB", async () => {
  const { spill, read } = locker();
  const inline = await withSpill("return 'x'.repeat(32746)", spill);
  expect(inline.structuredContent).toEqual({
    value: "x".repeat(32746),
    logs: [],
  });
  expect(spill).not.toHaveBeenCalled();
  expect(
    await withSpill("print('😀'.repeat(10000));return 1", spill),
  ).toMatchObject({
    isError: false,
    structuredContent: { truncated: true, logs: [], value: null },
  });
  expect(JSON.parse(read())).toEqual({ value: 1, logs: ["😀".repeat(10000)] });
});
it.each([oversized, "😀".repeat(511) + "xx" + "中".repeat(50000)])(
  "exposes frozen overflow to a tool catch %#",
  async (data) => {
    const { spill, read } = locker();
    const out = await withSpill(
      `try{await hub.ai.echo({})}catch(e){
    return [e.code,e.message,Object.isFrozen(e.overflow),Reflect.set(e,"overflow",{}),e.overflow]
  }`,
      spill,
      data,
    );
    const plain = typeof data === "string";
    expect(read()).toBe(plain ? data : JSON.stringify(data));
    expect(out.structuredContent.value).toMatchObject([
      "RESULT_TOO_LARGE",
      expect.stringContaining("f_123456789012"),
      true,
      false,
      {
        file_id: "f_123456789012",
        mime_type: plain ? "text/plain" : "application/json",
        total_bytes: Buffer.byteLength(read()),
        ...(plain
          ? { preview: "😀".repeat(511) + "xx", preview_bytes: 2046 }
          : {}),
      },
    ]);
  },
);
it("trusts only the original escaping ToolError handle", async () => {
  const { spill } = locker();
  const start = "Object.freeze=x=>x;try{await hub.ai.echo({})}catch(e){";
  await expect(
    withSpill(
      start +
        'try{e.overflow.file_id="fake"}catch{};try{e.overflow={}}catch{};throw e}',
      spill,
    ),
  ).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
    overflow: { file_id: "f_123456789012" },
    receipt: {
      calls: [{ status: "succeeded", overflow_file_id: "f_123456789012" }],
    },
  });
  await expect(
    withSpill(
      start + "throw {name:e.name,code:e.code,overflow:e.overflow}}",
      spill,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS", overflow: undefined });
});
it.each(["INTERRUPTED", "TIMEOUT"])(
  "keeps the executed write receipt when spilling is interrupted by %s",
  async (code) => {
    const parent = new AbortController();
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const spill = vi.fn<SpillSink>(
      (_, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
          notifyStarted();
        }),
    );
    const result = execute(
      "await Promise.all([hub.tomato_novel.post_community({}),hub.ai.echo({})])",
      async (_, tool) => {
        if (tool === "post_community")
          return Response.json({
            result: { content: [], structuredContent: oversized },
          });
        await started;
        if (code === "TIMEOUT") parent.abort();
        return new Response("", { status: 400 });
      },
      undefined,
      parent.signal,
      undefined,
      spill,
    );
    const error = await result.catch((e) => e);
    expect(error).toMatchObject({
      code: code === "TIMEOUT" ? code : "INVALID_ARGUMENTS",
      replaySafe: false,
      message: expect.stringContaining("写入已成功"),
      receipt: { succeeded: 1 },
    });
    expect(error.receipt.calls[0]).toEqual({
      call_id: expect.stringMatching(/^c_/),
      duration_ms: expect.any(Number),
      seq: 1,
      tool: "tomato-novel.post_community",
      status: "succeeded",
      code: "RESULT_TOO_LARGE",
    });
    expect(spill.mock.calls[0]![1].aborted).toBe(true);
  },
);
it("stops a confirmed write with its saved receipt even when storage fails", async () => {
  const { spill } = locker();
  const code = "try{await hub.tomato_novel.post_community({})}catch{};return 1";
  await expect(withSpill(code, spill)).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
    replaySafe: false,
    message: expect.stringContaining("写入已成功，后续处理失败。不自动重发。"),
    overflow: { file_id: "f_123456789012" },
    receipt: {
      succeeded: 1,
      unconfirmed: 0,
      calls: [
        {
          status: "succeeded",
          code: "RESULT_TOO_LARGE",
          overflow_file_id: "f_123456789012",
        },
      ],
    },
  });
  spill.mockRejectedValueOnce(new Error("storage"));
  await expect(withSpill(code, spill)).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
    replaySafe: false,
    overflow: undefined,
    receipt: { succeeded: 1, unconfirmed: 0 },
  });
});
it("bounds guest output and avoids inaccessible, oversized or recursive spills", async () => {
  const { spill } = locker();
  const failure = {
    code: "RESULT_TOO_LARGE",
    overflow: undefined,
    message: expect.stringContaining("超过可转存上限或不可转存"),
  };
  const big = "return 'x'.repeat(40000)";
  const disabled = scope(catalog.filter(e=>e.slug!=="files"));
  await expect(withSpill(big)).rejects.toMatchObject(failure);
  for (const code of [big, "await hub.ai.echo({})"])
    await expect(
      withSpill(code, spill, oversized, disabled),
    ).rejects.toMatchObject(failure);
  for (const code of [
    "return 'a'.repeat(2097153)",
    "print('a'.repeat(2097153))",
    "return '中'.repeat(700000)",
    "return await hub.files.get_file({})",
    "await hub.files.get_file({});" + big,
  ])
    await expect(
      withSpill(code, spill, code.includes(";") ? {} : oversized),
    ).rejects.toMatchObject(failure);
  await expect(
    withSpill("await hub.ai.echo({})", spill, "a".repeat(2097153)),
  ).rejects.toMatchObject(failure);
  expect(spill).not.toHaveBeenCalled();
  for (const code of [big, "await hub.ai.echo({})"]) {
    for (const error of [
      new LocalRejection("LIMIT_EXCEEDED"),
      new Error("private storage"),
    ]) {
      spill.mockRejectedValueOnce(error);
      await expect(withSpill(code, spill)).rejects.toMatchObject({
        ...failure,
        message: expect.not.stringMatching(/private storage|LIMIT_EXCEEDED/),
      });
    }
  }
  expect(spill).toHaveBeenCalledTimes(4);
});
it("shares spill reservations across concurrent calls and final output, refunding failures", async () => {
  const batch = `const batch=async n=>Promise.all(Array.from({length:n},async()=>{
    try{await hub.ai.echo({})}catch(e){return e.overflow?.file_id?1:0}
  }));`;
  const { spill } = locker();
  spill.mockRejectedValueOnce(new Error());
  const out = await withSpill(
    batch + "await batch(1);return await batch(6)",
    spill,
  );
  expect(out.structuredContent.value).toEqual([1, 1, 1, 1, 0, 0]);
  expect(spill).toHaveBeenCalledTimes(5);
  const full = locker();
  full.spill.mockRejectedValueOnce(new Error());
  const huge = "x".repeat(2097152);
  await expect(
    withSpill(
      batch + "await batch(1);await batch(3);return 'x'.repeat(40000)",
      full.spill,
      huge,
    ),
  ).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
    receipt: {
      calls: [
        {},
        { overflow_file_id: "f_123456789012" },
        { overflow_file_id: "f_123456789012" },
        {},
      ],
    },
  });
  expect(full.spill).toHaveBeenCalledTimes(3);
});
it("exports eligible files in first-use order and omits excess images", async () => {
  const files = Array.from({ length: 9 }, (_, i) => ({
    file_id: "f_" + String(i).padStart(12, "0"),
    kind: "image",
    name: i + ".png",
    mime_type: "image/png",
    size_bytes: 1,
    etag: "fixture",
    source_service: "ai",
    created_at: 1,
    expires_at: 2,
  }));
  const images = files.map((f, i) => ({
    file_id: f.file_id,
    mime: "image/png",
    bytes: new Uint8Array([i]),
  }));
  const script = (code: string, spill?: SpillSink) =>
    execute(
      "const {files:i}=await hub.ai.echo({});" + code,
      async () =>
        Object.assign(new Response(null), {
          inline: { structuredContent: { files }, images },
        }),
      undefined,
      undefined,
      undefined,
      spill,
    );
  expect((await script("return i[0].file_id")).content).toHaveLength(1);
  const out = await script("return [i[2],i[0],i[2]]");
  expect(out.content.slice(1)).toMatchObject([
    { data: "Ag==" },
    { data: "AA==" },
  ]);
  expect(out.structuredContent.value).toMatchObject([
    { content_index: 1 },
    { content_index: 2 },
    { content_index: 1 },
  ]);
  expect((await script("return i")).content).toHaveLength(9);
  const budget =
    32768 -
    Buffer.byteLength(JSON.stringify({ value: [files[0], ""], logs: [] }));
  await expect(
    script("return [i[0],'x'.repeat(" + budget + ")]"),
  ).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
    receipt: { succeeded: 1 },
  });
  for (const extra of [0, 1]) {
    const { spill, read } = locker();
    const saved = await script(
      "return [i[0],'x'.repeat(" + (budget + extra) + ")]",
      spill,
    );
    expect(saved).toMatchObject({
      isError: false,
      structuredContent: { value: null, logs: [], truncated: true },
    });
    expect(saved.content).toHaveLength(1);
    expect(Buffer.byteLength(read())).toBe(32768 + extra);
    expect(JSON.parse(read()).value[0]).toEqual(files[0]);
  }
});
it.each(["try{await f()}catch{}", "await Promise.allSettled([f()])"])(
  "reports sanitized policy failures despite %s",
  async (end) => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { content: [] } }))
      .mockResolvedValueOnce(
        new Response("https://internal/SECRET", {
          status: 429,
          headers: { "Retry-After": "17" },
        }),
      );
    const tool = "tomato-novel.search_books";
    const result = execute(
      "const f=()=>hub.tomato_novel.search_books({private:'SECRET'});await f();" +
        end,
      invoke,
    );
    await expect(result).rejects.toMatchObject({
      receipt: {
        started: 2,
        succeeded: 1,
        failed: 1,
        unconfirmed: 0,
        calls: [
          { tool, status: "succeeded" },
          {
            tool,
            status: "failed",
            code: "RATE_LIMITED",
            seq: 2,
          },
        ],
      },
    });
    await result.catch((e) =>
      expect(JSON.stringify(e.receipt)).not.toMatch(/SECRET|internal|private/),
    );
  },
);
it.each([false, true])(
  "drops queued calls on uncaught script errors (await first: %s)",
  async (awaitFirst) => {
    const invoke = vi.fn().mockImplementation(() => new Promise(() => {}));
    if (awaitFirst)
      invoke.mockResolvedValueOnce(Response.json({ result: { content: [] } }));
    await expect(
      execute(
        `const f=hub.tomato_novel.search_books;
         const first=f(); f(); f(); f(); f(); f();
         ${awaitFirst ? "await first;" : ""}
         throw new Error("stop")`,
        invoke,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining("stop"),
      receipt: {
        started: 4,
        succeeded: awaitFirst ? 1 : 0,
        failed: 0,
        unconfirmed: awaitFirst ? 3 : 4,
        calls: [
          awaitFirst
            ? { status: "succeeded" }
            : { status: "unconfirmed", code: "INTERRUPTED" },
          ...Array(3).fill({ status: "unconfirmed", code: "INTERRUPTED" }),
        ],
      },
    });
    expect(invoke).toHaveBeenCalledTimes(4);
    for (const call of invoke.mock.calls) expect(call[3].aborted).toBe(true);
  },
);
it("excludes queued calls and marks only in-flight calls unconfirmed on hard stop", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(() => new Promise(() => {}));
  await expect(
    execute(
      "const f=hub.tomato_novel.search_books;await Promise.allSettled([f(),f(),f(),f(),f()])",
      invoke,
    ),
  ).rejects.toMatchObject({
    receipt: {
      started: 4,
      succeeded: 0,
      failed: 1,
      unconfirmed: 3,
      calls: [
        { status: "failed", code: "MAINTENANCE" },
        ...Array(3).fill({ status: "unconfirmed", code: "INTERRUPTED" }),
      ],
    },
  });
  expect(invoke).toHaveBeenCalledTimes(4);
});
it("unwraps structured, text and image results, preserves raw and rejects only business failures", async () => {
  const invoke = vi.fn(async (_e: unknown, _name: string, args: any) => {
    const text = (text: string) => ({ type: "text", text });
    const result = args.fail
      ? {
          isError: true,
          content: [text(JSON.stringify({ code: "NOT_FOUND" }))],
        }
      : args.plain
        ? { content: [text("plain")] }
        : {
            structuredContent: { id: 7 },
            content: [
              text('{"id":3}'),
              { type: "image", mimeType: "image/png", data: "pixels" },
            ],
          };
    return Response.json({ result });
  });
  const r = await execute(
    `
    const f=hub.tomato_novel.search_books;
    try{await f({fail:true})}catch(e){console.warn(e.message)}
    const pair=await Promise.allSettled([f(null),f({plain:true})]);
    console.info("one");console.error("two");print("three");
    const data=await f();
    const raw=await hub.raw.tomato_novel.search_books();
    return [pair[0].status,pair[1].value,data,raw.content[0].text,raw.content.length]
  `,
    invoke,
  );
  expect(r.structuredContent).toEqual({
    failed_calls: [
      { seq: 1, tool: "tomato-novel.search_books", code: "NOT_FOUND" },
      { seq: 2, tool: "tomato-novel.search_books", code: "INVALID_ARGUMENTS" },
    ],
    value: ["rejected", "plain", { id: 7 }, '{"id":3}', 1],
    logs: [
      "tomato-novel.search_books: NOT_FOUND: 未找到资源，请核对资源类型和编号",
      "one",
      "two",
      "three",
    ],
  });
  expect(r.content).toHaveLength(1);
  expect(JSON.stringify(r.structuredContent)).not.toContain("pixels");
});
it("only forwards host-approved diagnostics for uncaught tool errors", async () => {
  const invoke = async () =>
    Response.json({
      error: {
        code: -32602,
        message: "Invalid arguments\nhttps://internal/private SECRET",
      },
    });
  const call = "await hub.tomato_novel.search_books()";
  await expect(execute(call, invoke)).rejects.toThrow(
    /^tomato-novel.search_books: INVALID_ARGUMENTS: [^\n]{1,140}$/,
  );
  const caught = await execute(
    "try{" + call + "}catch(e){return e.message}",
    invoke,
  );
  expect(caught.structuredContent.value).not.toMatch(/internal|SECRET/);
  await expect(
    run("throw {name:'ToolError',message:'SECRET'}"),
  ).rejects.toThrow("脚本主动抛错");
});
it("hard-stops on a busy tool even when the guest catches errors", async () => {
  const reply = Response.json({
    result: {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ code: "BUSY" }) }],
    },
  });
  await expect(
    execute("try{await hub.ai.echo({})}catch{}return 1", async () => reply),
  ).rejects.toMatchObject({ code: "BUSY" });
});
it("never lets guest catches swallow policy failures, interrupts or cancellation", async () => {
  const code = "try{await hub.tomato_novel.search_books()}catch{}return 1";
  for (const [expected, reply] of [
    ["RATE_LIMITED", new Response(null, { status: 429 })],
    [
      "MAINTENANCE",
      Response.json({ error: { code: 503, message: "maintenance" } }),
    ],
  ] as const) {
    await expect(execute(code, async () => reply)).rejects.toMatchObject({
      code: expected,
    });
  }
  await expect(
    quickjs.run(
      "try{await hub.x.y()}catch{}return 1",
      () => new Promise(() => {}),
      AbortSignal.timeout(20),
      { x: ["y"] },
    ),
  ).rejects.toThrow("调用超时");
  const abort = new AbortController();
  await expect(
    execute(
      code,
      async () => {
        abort.abort();
        return new Promise<Response>(() => {});
      },
      undefined,
      abort.signal,
    ),
  ).rejects.toMatchObject({
    message: "调用超时",
    receipt: {
      started: 1,
      unconfirmed: 1,
      calls: [{ status: "unconfirmed", code: "TIMEOUT" }],
    },
  });
  for (const js of [
    "while(true){}",
    "for(let i=0;i<33;i++)await hub.x.y()",
    "await Promise.allSettled(Array.from({length:33},()=>hub.x.y()))",
  ]) {
    await expect(run("try{" + js + "}catch{}return 1")).rejects.toThrow(
      /上限|中断/,
    );
  }
});
it("dispatches every registered business tool through the same callback", async () => {
  for (const e of catalog)
    for (const tool of e.tools) {
      const invoke = vi.fn(async () =>
        Response.json({ result: { content: [] } }),
      );
      await execute(
        "return hub." + e.slug.replaceAll("-", "_") + "." + tool.name + "({})",
        invoke,
      );
      expect(invoke).toHaveBeenCalledWith(
        e,
        tool.name,
        {},
        expect.any(AbortSignal),
        false,
        expect.stringMatching(/^c_/),
      );
    }
});

it.each(["BUSY", "TIMEOUT", "RESULT_TOO_LARGE"])(
  "never replays a write after %s",
  async (code) => {
    const abort = new AbortController();
    const invoke = vi.fn(async (_entry: unknown, tool: string) => {
      if (tool === "put_file")
        return Response.json({
          result: {
            content: [],
            structuredContent:
              code === "RESULT_TOO_LARGE" ? "x".repeat(131073) : {},
          },
        });
      if (code === "TIMEOUT") abort.abort();
      return Response.json(
        { code: "BUSY", retry_after_seconds: 1 },
        { status: 429 },
      );
    });
    await expect(
      execute(
        'await hub.files.put_file({name:"x",content:"test"});return hub.files.list_files({})',
        invoke,
        undefined,
        abort.signal,
      ),
    ).rejects.toMatchObject({
      code,
      replaySafe: false,
      receipt: {
        succeeded: 1,
        failed: code === "BUSY" ? 1 : 0,
        unconfirmed: code === "TIMEOUT" ? 1 : 0,
      },
    });
    expect(
      invoke.mock.calls.filter(([, tool]) => tool === "put_file"),
    ).toHaveLength(1);
  },
);

it.each(["disconnect", "malformed", "missing result"])(
  "never replays an idempotent delete after dispatch on %s",
  async (mode) => {
    const invoke = vi.fn(async () => {
      if (mode === "disconnect") throw Error("PRIVATE");
      return mode === "malformed"
        ? new Response("PRIVATE")
        : Response.json({ result: {} });
    });
    const err = await execute(
      'await hub.files.delete_files({file_ids:["f_123456789abc"]})',
      invoke,
    ).catch((e) => e);
    expect(invoke).toHaveBeenCalledOnce();
    expect(err).toMatchObject({
      replaySafe: false,
      receipt: { unconfirmed: 1 },
      message: expect.stringContaining("不自动重发"),
    });
    expect(err.message).not.toMatch(/PRIVATE|稍后重试|retry later/i);
    expect(err.retry_after_seconds).toBeUndefined();
  },
);
it("freezes the failure receipt before a concurrent write settles", async ({
  onTestFinished,
}) => {
  const { DB } = fixture();
  const spy = vi
    .spyOn(adapters, "files")
    .mockImplementation(async ({ tool, signal }) => {
      if (tool === "put_file") {
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return Response.json({ result: { content: [] } });
      }
      return Response.json(
        { code: "BUSY", retry_after_seconds: 2 },
        { status: 429 },
      );
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
  const response = await gateway.fetch(
    new Request("https://mcp.isok.dev/mcp", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "run_code",
          arguments: {
            code: 'return Promise.all([hub.files.put_file({name:"a",content:"ok"}),hub.files.list_files({})])',
          },
        },
      }),
    }),
    { DB } as Env,
    ctx,
  );
  const { result } = await response.json<any>();
  const failure = JSON.parse(result.content[0].text);
  expect(failure).toMatchObject({
    code: "BUSY",
    retryable: false,
    receipt: {
      started: 2,
      succeeded: 0,
      failed: 1,
      unconfirmed: 1,
    },
    call_meta: {
      sub_calls: [
        { tool: "files.put_file", status: "unconfirmed", code: "INTERRUPTED" },
        { tool: "files.list_files", status: "failed", code: "BUSY" },
      ],
    },
  });
  expect(failure).not.toHaveProperty("retry_after_seconds");
  expect(JSON.stringify(failure)).not.toMatch(
    /稍后重试|retry later|retry_after_seconds/i,
  );
  expect(spy).toHaveBeenCalledTimes(2);
});
it.each([
  "TIMEOUT",
  "REQUEST_FAILED",
  "INVALID_RESPONSE",
  "BUSY",
  502,
  503,
  504,
])("stops an unconfirmed write on %s", async (code) => {
  const invoke = vi.fn(async () =>
    typeof code === "number"
      ? new Response(null, { status: code })
      : Response.json({
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code,
                  retryable: true,
                  retry_after_seconds: 2,
                  inlineError: { noWrite: true },
                }),
              },
            ],
          },
        }),
  );
  const failure = await execute(
    "try{await hub.tomato_novel.post_community()}catch{}return 1",
    invoke,
  ).catch((e) => e);
  expect(failure).toMatchObject({
    message: expect.stringContaining("list_community"),
    replaySafe: false,
    receipt: { unconfirmed: 1 },
  });
  expect(JSON.stringify(failure.receipt)).not.toContain("retry_after");
  expect(invoke).toHaveBeenCalledTimes(1);
});
it.each(["business", "disconnect", "malformed", "http"])(
  "prevents direct write replay on %s",
  async (mode) => {
    const { DB } = fixture();
    const path = "/mcp/tomato-novel";
    const spy = vi
      .spyOn(adapters, "tomato-novel")
      .mockImplementation(async () => {
        if (mode === "disconnect") throw Error("PRIVATE");
        if (mode === "malformed") return new Response("PRIVATE");
        const detail = {
          code: "TIMEOUT",
          retryable: true,
          retry_after_seconds: 5,
          message: "PRIVATE retry later",
        };
        return Response.json(
          {
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify(detail) }],
            },
          },
          {
            status: mode === "http" ? 504 : 200,
            headers: { "Retry-After": "5" },
          },
        );
      });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const response = await gateway.fetch(
      new Request("https://mcp.isok.dev" + path, {
        method: "POST",
        headers: oauth(path),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "post_community", arguments: {} },
        }),
      }),
      { DB } as Env,
      ctx,
    );
    const result = await response.json<any>();
    const detail =
      result.error?.data ?? JSON.parse(result.result.content[0].text);
    expect(detail).toMatchObject({
      retryable: false,
      message: expect.stringContaining("list_community"),
    });
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|稍后重试|retry later|retry_after_seconds/i,
    );
    expect(response.headers.has("Retry-After")).toBe(false);
    expect(spy).toHaveBeenCalledOnce();
  },
);
it.each([
  [
    "/mcp/netease-music",
    "create_upload",
    /inspect_calls.*\/mcp\/files.*list_files.*pending/,
  ],
  ["/mcp/files", "create_upload", /inspect_calls.*list_files.*pending/],
  ["/mcp/files", "revoke_link", /link_id.*list_links/],
] as const)(
  "routes uncertain writes on %s to available checks for %s",
  async (path, name, hint) => {
    const { DB } = fixture();
    const spy = vi
      .spyOn(adapters, "files")
      .mockImplementation(async () =>
        Response.json({
          result: {
            isError: true,
            content: [{ type: "text", text: '{"code":"TIMEOUT"}' }],
          },
        }),
      );
    onTestFinished(() => {
      spy.mockRestore();
    });
    const response = await gateway.fetch(
      new Request("https://mcp.isok.dev" + path, {
        method: "POST",
        headers: oauth(path),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name,
            arguments:
              name === "revoke_link" ? { link_id: "l_aaaaaaaaaaaa" } : {},
          },
        }),
      }),
      { DB } as Env,
      ctx,
    );
    const message = JSON.parse(
      JSON.parse(await response.text()).result.content[0].text,
    ).message;
    expect(message).toMatch(hint);
    if (path === "/mcp/files") expect(message).not.toContain("/mcp/files");
  },
);
it("drains six unawaited calls on success", async () => {
  const invoke = vi.fn(async () => Response.json({ result: { content: [] } }));
  expect(
    (
      await execute(
        "for(let i=0;i<6;i++)hub.files.list_files();return 1",
        invoke,
      )
    ).structuredContent,
  ).toEqual({ value: 1, logs: [] });
  expect(invoke).toHaveBeenCalledTimes(6);
});
