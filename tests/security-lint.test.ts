import { afterAll, expect, it } from "vitest";
import { API } from "typescript/sync";
import { format } from "prettier";
import { content, cycles, inspect, publicConfig } from "../scripts/lint";
import { current, registered, plan, apply } from "../scripts/migrations";

const api = new API();
afterAll(() => api.close());
const gateway = "gateway/example.ts",
  client = "web/client/example.ts",
  test = "tests/example.test.ts";
const scan = async (path: string, code: string) =>
  inspect(api, path, await format(code, { filepath: path }));
it("allows tests to import production and inject R2 failures", async () => {
  expect(
    await scan(
      test,
      'import "../gateway/router"; vi.spyOn(env.FILES,"put"); env.LIBRARY = mock',
    ),
  ).toEqual([]);
});
it.each([
  ["import", gateway, 'import "../tests/helper"', 'import "./router"'],
  ["import", gateway, 'import "./router.spec.ts"', 'import "./router.ts"'],
  ["import", client, 'import("./ui.test")', 'import("./ui")'],
  [
    "import",
    "gateway/a.spec.ts",
    'import "../web/client/ui"',
    'import "./router"',
  ],
  ["files", "gateway/a.spec.ts", "env.FILES.get(k)", "files.get(k)"],
  ["library", "servers/a/x.spec.ts", "env.LIBRARY.get(k)", "library.get(k)"],
  ["dom", "web/client/a.test.ts", "el.innerHTML=x", "el.textContent=x"],
  ["signal", "gateway/a.test.ts", "fetch(url)", "fetch(url,{signal})"],
  [
    "sql/positional",
    "shared/q.spec.ts",
    'db.prepare("SELECT ?,?")',
    'db.prepare("SELECT ?")',
  ],
  ["raw", "web/views/a.tsx", "raw(x)", 'raw("<br>")'],
  [
    "raw",
    "web/views/a.tsx",
    'import {raw as r} from "#jsx/jsx-runtime"; r(x)',
    "const view=<div>{x}</div>",
  ],
  ["raw", "web/views/a.tsx", "jsx.raw(`<div>${x}</div>`)", "jsx.raw(`<br>`)"],
  [
    "headers",
    gateway,
    "const {headers}=req;fetch(url,{headers,signal})",
    'const {headers}=req;fetch(url,{headers:{Accept:headers.get("Accept")},signal})',
  ],
  [
    "headers",
    gateway,
    "const {headers:h}=req;new Headers(h)",
    'const {headers:h}=req;new Headers({Accept:h.get("Accept")})',
  ],
  [
    "headers",
    gateway,
    "const opts={headers:req.headers};fetch(url,{signal,...opts})",
    "const opts={headers:req.headers};fetch(url,{signal,...opts,headers:new Headers()})",
  ],
  [
    "headers",
    gateway,
    "const opts={headers:req.headers};new Request(url,{headers:{},...opts})",
    "const opts={headers:req.headers};new Request(url,{...opts,...{headers:{}}})",
  ],
  [
    "headers",
    gateway,
    "const headers=req.headers;fetch(url,{headers,signal})",
    "const headers=new Headers();fetch(url,{headers,signal})",
  ],
  [
    "no-mcp-sdk",
    "scripts/catalog.ts",
    'import("@modelcontextprotocol/sdk")',
    'import("../shared/mcp")',
  ],
  [
    "ts/no-suppression",
    gateway,
    "// @ts-expect-error\nf()",
    "const sample=\u0060example\n// @ts-ignore\n\u0060",
  ],
  ["signal", gateway, "fetch(url)", "const init={signal};fetch(url,{...init})"],
  [
    "signal",
    "servers/a/x.ts",
    "globalThis.fetch(url,{signal:undefined})",
    "fetch(url,{signal: req.signal})",
  ],
  [
    "headers",
    gateway,
    "new Headers(req.headers)",
    'new Headers({Accept:req.headers.get("Accept")})',
  ],
  [
    "headers",
    gateway,
    "fetch(url,{headers:req.headers,signal})",
    "fetch(url,{signal,headers:new Headers()})",
  ],
  ["dom", client, "el.innerHTML=value", "el.textContent=value"],
  ["dom", client, 'el["outerHTML"]=value', "el.replaceChildren(node)"],
  [
    "dom",
    client,
    "el.insertAdjacentHTML(p,value)",
    "el.insertAdjacentText(p,value)",
  ],
  ["dom", client, "document.write(value)", "document.createTextNode(value)"],
  ["dom", client, "eval(input)", "JSON.parse(input)"],
  ["dom", "web/views/a.tsx", "window.location", "const page=<div/>"],
  [
    "inline",
    "web/views/a.tsx",
    "const x=<div onClick={fn}/>",
    'const x=<div id="a"/>',
  ],
  ["ts/no-explicit-any", gateway, "let x:any", "let x:unknown"],
  [
    "ts/no-double-cast",
    "gateway/adapters/test.ts",
    "(x as unknown) as T",
    "x as T",
  ],
  [
    "ts/no-suppression",
    gateway,
    "// @ts-ignore\nf()",
    'const label="// @ts-ignore"',
  ],
  [
    "ts/no-suppression",
    test,
    "// @ts-nocheck\nf()",
    "// @ts-expect-error\nf()",
  ],
  ["import", "shared/a.ts", 'import "../gateway/a"', 'import "./x"'],
  ["import", "servers/a/x.ts", 'import "../b/x"', 'import "../../shared/x"'],
  ["import", gateway, 'import "../servers/a/tools"', 'import "./adapters/a"'],
  ["import", client, 'import "../../gateway/a"', 'import "./ui"'],
  [
    "import",
    client,
    'import "../../shared/app-account-types"',
    'import type {X} from "../../shared/app-account-types"',
  ],
  ["import", "gateway/mcp/x.ts", 'import "../worker"', 'import "../env"'],
  [
    "imports/service-owner",
    "gateway/adapters/files.ts",
    'import type {X} from "../../servers/ai/tools"',
    'import "../../servers/files/tools"',
  ],
  [
    "imports/service-owner",
    "gateway/adapters/index.ts",
    'import "../../servers/ai/internal"',
    'import "../../servers/ai/manifest"',
  ],
  [
    "imports/service-owner",
    "gateway/adapters/tomato.ts",
    'import("../../servers/files/tools")',
    'import("../../servers/tomato-novel/tools")',
  ],
  [
    "no-mcp-sdk",
    gateway,
    'export * from "@modelcontextprotocol/sdk/client"',
    'import "zod"',
  ],
  [
    "no-mcp-sdk",
    "scripts/catalog.ts",
    'type X=import("@modelcontextprotocol/sdk").X',
    'import "../shared/mcp"',
  ],
  [
    "no-mcp-sdk",
    "service-manifests.ts",
    'require("@modelcontextprotocol/sdk")',
    'import "./servers/a/manifest"',
  ],
  [
    "sql/positional",
    gateway,
    'db.prepare("SELECT ?,?")',
    `db.prepare("SELECT '?', ? /* ? */")`,
  ],
  [
    "sql/positional",
    gateway,
    'const q="a=?"; db.prepare(q+" and b=?")',
    'db.prepare("a=?").bind(id)',
  ],
  [
    "sql/positional",
    gateway,
    "storage.sql.exec(`SELECT ?1,?2`,x,y)",
    'storage.sql.exec("SELECT ?",x)',
  ],
  [
    "sql/positional",
    gateway,
    'db.prepare(ok?"SELECT ?,?":"SELECT ?")',
    "sql`SELECT ${a},${b}`.prepare(db)",
  ],
  [
    "d1/bind-budget",
    gateway,
    'db.prepare("SELECT 1").bind(' + Array(101).fill("x").join(",") + ")",
    'db.prepare("SELECT 1").bind(' + Array(100).fill("x").join(",") + ")",
  ],
  [
    "d1/bind-budget",
    gateway,
    "const stmt=db.prepare(`id IN (${marks})`);stmt.bind(...ids)",
    "const ids=[1,2] as const;db.prepare(`id IN (${marks})`).bind(...ids)",
  ],
] as const)("%s in %s rejects %s", async (rule, path, bad, good) => {
  expect(await scan(path, bad)).toContain(rule);
  expect(await scan(path, good)).toEqual([]);
});
it.each([
  ["credential-vault", "CREDENTIAL_ENC_KEY", "app-accounts"],
  ["files", "FILES", "files"],
  ["library", "LIBRARY", "library"],
] as const)("restricts %s to its owner", async (rule, name, owner) => {
  for (const src of [
    `env.${name}`,
    `const key='${name}' as const;env[key]`,
    `const {${name}: x}=env`,
    `({['${name}']:x}=env)`,
  ]) {
    for (const path of [
      gateway,
      "scripts/x.ts",
      ...(rule === "credential-vault" ? [test] : []),
    ])
      expect(await scan(path, src)).toContain(rule);
    expect(await scan(`gateway/policy/${owner}.ts`, src)).toEqual([]);
  }
  expect(await scan(test, `const fixture={${name}:mock}`)).toEqual([]);
});
it.each([
  "it.skip()",
  "describe.only()",
  'test["skip"]()',
  "xit()",
  "xdescribe()",
  "it.concurrent.only()",
  "it.skip.each([])()",
])("rejects selective testing %s", async (code) => {
  for (const path of [test, "web/client/ui.test.ts"]) {
    expect(await scan(path, code)).toContain("test/no-skip-only");
    expect(
      await scan(path, `// ${code}\nit(${JSON.stringify(code)},fn)`),
    ).toEqual([]);
  }
});
it("checks formatting in application sources", async () => {
  expect(await inspect(api, gateway, "const x=1")).toContain("prettier");
  expect(await inspect(api, gateway, "const x = 1;\n")).toEqual([]);
});
it("distinguishes runtime cycles from type-only imports", async () => {
  const graph = new Map<string, string[]>();
  await inspect(api, "servers/a/index.ts", 'export * from "./b"', graph);
  await inspect(
    api,
    "servers/a/b.ts",
    'import {type X} from "./index.js"',
    graph,
  );
  expect(cycles(graph)).toEqual([]);
  await inspect(
    api,
    "servers/a/b.ts",
    'import {type X, y} from "./index.js"',
    graph,
  );
  expect(cycles(graph)).not.toEqual([]);
});
it("limits public exposure independently of optional bindings and schedules", () => {
  const safe = {
    workers_dev: false,
    preview_urls: false,
    assets: { run_worker_first: true },
    compatibility_flags: ["global_fetch_strictly_public"],
  };
  expect(publicConfig(safe)).toBe(true);
  expect(
    publicConfig({
      ...safe,
      ai: { binding: "CUSTOM" },
      r2_buckets: [{ binding: "ONE" }],
      triggers: { crons: ["0 0 * * *"] },
      ratelimits: [],
    }),
  ).toBe(true);
  for (const invalid of [
    { workers_dev: true },
    { preview_urls: true },
    { route: "*" },
    { routes: [] },
    { assets: { run_worker_first: false } },
    { compatibility_flags: [] },
    { workers_dev: undefined },
    { preview_urls: undefined },
    { assets: undefined },
  ])
    expect(publicConfig({ ...safe, ...invalid })).toBe(false);
});
it("checks CSP and inline execution in rendered artifacts", () => {
  for (const value of ["unsafe-inline", "unsafe-eval"])
    expect(content(value, false)).toContain("unsafe");
  for (const html of [
    "<style>",
    "<script>alert(1)</script>",
    '<div style="">',
    '<img onerror="x">',
  ])
    expect(content(html)).toContain("inline");
  expect(content('<script type="module" src="/app.js"></script>')).toEqual([]);
  expect(content("script-src 'self'", false)).toEqual([]);
});
it("requires registered D1 targets and append-only SQL and DO history", () => {
  const old = current(),
    first = old.targets[0]!;
  expect(() => registered(old.targets)).not.toThrow();
  expect(() => registered([...old.targets, first])).toThrow(
    expect.objectContaining({ rule: "d1/registration" }),
  );
  expect(() => plan({ ...old, targets: old.targets.slice(1) }, old)).toThrow(
    expect.objectContaining({ rule: "d1/registration" }),
  );
  const next = {
    ...old,
    targets: [
      {
        ...first,
        files: [
          ...first.files,
          { name: "next.sql", sql: Buffer.from("SELECT 1") },
        ],
      },
      ...old.targets.slice(1),
    ],
    doHistory: [...old.doHistory, { tag: "next" }],
  };
  const rows = plan(next, old);
  expect(rows[0]?.added).toEqual(["next.sql"]);
  const targets: string[] = [];
  apply(rows, (args) => targets.push(args[3]!));
  expect(targets).toEqual(next.targets.map((t) => t.binding));
  for (const rewritten of [
    { ...next, doHistory: [] },
    { ...next, targets: [{ ...first, files: [] }, ...old.targets.slice(1)] },
  ])
    expect(() => plan(rewritten, old)).toThrow(
      expect.objectContaining({ rule: "migration/append-only" }),
    );
});
