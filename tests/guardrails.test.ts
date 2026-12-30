import { expect, it, afterAll } from "vitest";
import { API } from "typescript/sync";
import { lint } from "../scripts/lint";
import { reviews } from "../scripts/review-inputs";
import { coverage, inventory, effectValid } from "../scripts/coverage";
import {
  current,
  registered,
  snapshot,
  plan,
  apply,
  migrationPlan,
} from "../scripts/migrations";
import type { Diagnostic } from "../scripts/rules";
const api = new API();
afterAll(() => api.close());
const prompt = "gateway/codemode/prompts.ts",
  agents = "AGENTS.md";
it.each<[string[], boolean, boolean]>([
  [[prompt], true, false],
  [["catalog/meta.json"], true, false],
  [["shared/tools.ts"], true, false],
  [[agents], false, true],
  [[agents, prompt], true, true],
  [["README.md"], false, false],
])("selects staged review inputs %j", (paths, p, a) =>
  expect(reviews(paths, [], [])).toEqual({ prompts: p, agents: a }),
);
it("blocks deletion and partial staging without calling a reviewer", () => {
  expect(() => reviews([agents], [agents], [])).toThrow("删除");
  expect(() => reviews([prompt], [], ["gateway/codemode/index.ts"])).toThrow(
    "对齐",
  );
});
const bad =
  "db.prepare(`SELECT id FROM x WHERE id IN (${marks})`).bind(...ids)";
it("checks D1 spread budgets by statement and reports distinct redacted positions", () => {
  const issues: Diagnostic[] = [];
  lint(
    api,
    "gateway/x.ts",
    bad + ";\n" + bad.replace("marks", "PRIVATE"),
    undefined,
    (d) => issues.push(d),
  );
  expect(issues.map((d) => d.position)).toEqual(["1:1", "2:1"]);
  expect(JSON.stringify(issues)).not.toContain("PRIVATE");
  expect(issues[0]?.fix).toContain("selectByIds");
  for (const src of [
    bad,
    "const q=db.prepare(`SELECT * FROM t WHERE a IN (${x})`);q.bind(...ids)",
    `db.prepare('sql').bind(${Array(101).fill(0)})`,
  ])
    expect(lint(api, "gateway/x.ts", src)).toContain("d1/bind-budget");
  for (const src of [
    "f.bind(...args)",
    bad.replace("IN", "="),
    "const ids=[1,2] as const;" + bad,
  ])
    expect(lint(api, "gateway/x.ts", src)).toEqual([]);
});
it.each([
  'import type {X} from "../../servers/tomato-novel/tools"',
  'export * from "../../servers/files/../tomato-novel/tools"',
  'import("../../servers/tomato-novel/tools")',
])("checks adapter ownership %s", (src) =>
  expect(lint(api, "gateway/adapters/files.ts", src)).toContain(
    "imports/service-owner",
  ),
);
it("restricts assembly and classifies by code", () => {
  expect(
    lint(
      api,
      "gateway/adapters/index.ts",
      'import "../../servers/files/private"',
    ),
  ).toContain("imports/service-owner");
  for (const src of [
    'switch(err.message){case "account expired":break}',
    `if(e.message==='Account expired')return 1`,
  ])
    expect(lint(api, "gateway/x.ts", src)).toContain("failure/by-code");
  expect(
    lint(api, "gateway/x.ts", "return safe.has(e.message)?e.message:fallback"),
  ).toEqual([]);
});
it.each([
  "expect(toolCount).toBe(31)",
  "expect(services).toHaveLength(5)",
  "expect(tl.result.tools).toHaveLength(18)",
  "expect(reply.result.tools.length).toBe(18)",
  "expect(Object.keys(status)).toHaveLength(5)",
  'expect(html.includes(\'id="manage"\')).toBe(entry.slug==="tomato-novel")',
  'expect((await apiReq("/api/me/apps/bilibili/status")).status).toBe(404)',
  "expect(anonymousPaths.length).toBe(6)",
  'services.filter(s=>s.slug!=="tomato-novel"&&s.slug!=="files").forEach(s=>expect(s.tools).toEqual(["echo"]))',
  'if(slug!=="tomato-novel"&&slug!=="files")expect(tool.name).toBe("echo")',
  'for(const slug of ["bilibili","netease-music","ai","files"])expect(page).not.toContain("open-account")',
  'expect(css).toContain("#manage .qr > svg")',
  'expect(css).toContain("--heart: #d64170")',
  'expect(css.indexOf(".hero")).toBeLessThan(css.indexOf("#wall"))',
  'const extra = e.slug === "netease-music" ? ["fetch_file", "put_file"] : []',
  "expect(measureSearchPage(files).pageBytes).toBeLessThanOrEqual(4979)",
  "expect(Buffer.byteLength(html)).toBeLessThanOrEqual(5604)",
])("rejects brittle assertion %s", (src) => {
  for (const file of ["tests/sample.test.ts", "web/client/sample.test.ts"]) {
    expect(lint(api, file, src)).toContain("test/no-brittle-scale-assertions");
    expect(
      lint(
        api,
        file,
        'expect(page.limit).toBe(50);expect(items).toHaveLength(toolCount);expect(tl.result.tools).toHaveLength(manifest.tools.length);expect(fixture.result.tools).toHaveLength(2);expect(root.result.tools.map(t=>t.name)).toEqual(["search_tools","run_code"]);expect(measureSearchPage(page).pageBytes).toBeLessThan(searchPageBudget);expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(131072);const extra = "fileIO" in e && e.fileIO ? ["put_file"] : []',
      ),
    ).toEqual([]);
  }
});
it("checks both registration directions, reserved names and placeholder leftovers", () => {
  const actual = inventory();
  expect(
    coverage({
      ...actual,
      registry: {
        ...actual.registry,
        files: {
          slug: "wrong",
          tools: [],
          serverInfo: { name: "x", version: "1" },
        },
      },
    }).map((d) => d.rule),
  ).toContain("catalog/coverage");
  const sample = actual.registry.files?.tools[0];
  if (!sample) throw Error("Missing fixture");
  const conflict = {
    ...actual.registry,
    files: {
      slug: "files",
      serverInfo: { name: "files", version: "1" },
      tools: [
        { ...sample, name: "get-doc" },
        { ...sample, name: "get_doc" },
      ],
    },
  };
  expect(
    coverage({ ...actual, registry: conflict }).map((d) => d.rule),
  ).toContain("catalog/reserved-name");
  for (const key of [
    "ids",
    "directories",
    "keywords",
    "adapters",
    "meta",
  ] as const) {
    const d = inventory();
    d[key].pop();
    d[key].push("orphan");
    expect(coverage(d).map((i) => i.observed)).toEqual(
      expect.arrayContaining(["孤儿键", "缺少键"]),
    );
  }
  const blankKw = inventory();
  blankKw.keywordEntries[0] = [blankKw.keywordEntries[0]![0], "   "];
  expect(coverage(blankKw).map((i) => i.observed)).toContain("关键词为空");
  for (const slug of ["oauth", "raw", "api", "call", "tomato_novel"])
    expect(
      coverage({ ...inventory(), slugs: ["tomato-novel", slug] }).map(
        (i) => i.rule,
      ),
    ).toContain("catalog/reserved-name");
  for (const providers of [
    [],
    [["files", "files"]],
    [["tomato-novel", "files"]],
  ] as [string, string][][])
    expect(
      coverage({ ...inventory(), providers }).map((i) => i.rule),
    ).toContain("account/coverage");
  const d = inventory(),
    m = d.registry.files,
    t = m?.tools.find((t) => !t.annotations.readOnlyHint);
  if (!t || !m) throw Error("missing write fixture");
  expect(effectValid(t, true)).toBe(false);
  for (const k of Object.keys(t.annotations) as (keyof typeof t.annotations)[])
    expect(
      effectValid({
        ...t,
        annotations: { ...t.annotations, [k]: !t.annotations[k] },
      }),
    ).toBe(false);
  const issues = coverage({
    ...d,
    registry: {
      ...d.registry,
      files: {
        ...m,
        tools: [
          ...m.tools,
          {
            ...t,
            name: "echo",
            annotations: { ...t.annotations, readOnlyHint: true },
          },
        ],
      },
    },
  });
  expect(issues.map((i) => i.observed)).toContain("残留占位工具");
  expect(issues.map((i) => i.rule)).toContain("tool/effect");
});
it("plans a third binding, retries all pending ledgers in order and stops on error", () => {
  const old = current();
  const third = {
    binding: "EXTRA_DB",
    database_name: "extra",
    database_id: "extra-id",
    migrations_dir: "extra",
    files: [{ name: "0001_init.sql", sql: Buffer.from("SELECT 1;") }],
  };
  old.targets.push(third);
  registered(old.targets);
  const next = {
    ...old,
    targets: [
      ...old.targets.slice(0, -1),
      {
        ...third,
        files: [
          ...third.files,
          { name: "0002_next.sql", sql: Buffer.from("SELECT 2;") },
        ],
      },
    ],
  };
  expect(
    plan(old, current()).find((row) => row.binding === "EXTRA_DB")?.added,
  ).toEqual(["0001_init.sql"]);
  const rows = plan(next, old);
  expect(rows.filter((r) => r.added.length)).toEqual([
    { binding: "EXTRA_DB", added: ["0002_next.sql"] },
  ]);
  const calls: string[][] = [];
  expect(() =>
    apply(rows, (args) => {
      calls.push(args);
      if (calls.length === 2) throw Error("stop");
    }),
  ).toThrow("stop");
  expect(calls.map((c) => c[3])).toEqual(["DB", "TOMATO_DB"]);
  calls.length = 0;
  apply(rows, (args) => {
    calls.push(args);
  });
  expect(calls.at(-1)).toEqual([
    "d1",
    "migrations",
    "apply",
    "EXTRA_DB",
    "--remote",
    "--config",
    "gateway/wrangler.jsonc",
  ]);
  expect(() =>
    plan({ ...next, targets: old.targets.slice(0, -1) }, old),
  ).toThrow();
});
it("blocks unsafe registration and rewritten history", () => {
  const old = current(),
    first = old.targets[0];
  if (!first) throw Error();
  for (const dir of ["", "../outside", "missing-directory"])
    expect(() =>
      snapshot({
        d1_databases: [{ ...first, migrations_dir: dir }],
        migrations: [],
      }),
    ).toThrow();
  for (const field of [
    "binding",
    "database_name",
    "database_id",
    "migrations_dir",
  ] as const) {
    const extra = {
      binding: "EXTRA_DB",
      database_name: "extra",
      database_id: "extra-id",
      migrations_dir: "extra",
      [field]: first[field],
    };
    expect(() => registered([...old.targets, extra])).toThrow();
  }
  expect(() => registered(old.targets, {})).toThrow();
  expect(() =>
    registered([first], { [first.binding]: ["other", first.migrations_dir] }),
  ).toThrow();
  for (const action of [
    "rename",
    "edit",
    "insert",
    "delete",
    "target",
    "history",
  ]) {
    const next = current(),
      db = next.targets[0],
      file = db?.files[0];
    if (!db || !file) throw Error();
    if (action === "rename") file.name = "other.sql";
    if (action === "edit") file.sql = Buffer.from("SELECT 1;");
    if (action === "insert")
      db.files.unshift({ ...file, name: "0000_early.sql" });
    if (action === "delete") db.files.shift();
    if (action === "target") db.database_id = "other";
    if (action === "history") next.doHistory[0] = { tag: "changed" };
    expect(() => plan(next, old), action).toThrow();
  }
  expect(() => migrationPlan("")).toThrow("基线");
  expect(() => migrationPlan("0".repeat(40))).toThrow("基线");
});
