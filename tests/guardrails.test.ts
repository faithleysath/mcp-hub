import { expect, it, afterAll } from "vitest";
import { API } from "typescript/sync";
import {
  lint,
  exemptionKey,
  exemptionEntries,
  unusedRuleErrors,
  staleExemptionErrors,
  featureMapErrors,
} from "../scripts/lint";
import {
  sqlHelperPath,
  suppressionExemptions,
  type SuppressionExemptionKey,
} from "../scripts/static-rules";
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
import { rules, type Diagnostic } from "../scripts/rules";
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
it.each([
  ["hub", true],
  ["inspect_calls", true],
  ["inspect-calls", true],
  ["report_andon", true],
  ["report-andon", true],
  ["hubspot", false],
  ["inspect_calls_today", false],
  ["report-andon-summary", false],
] as const)(
  "checks platform names in both namespaces: %s",
  (name, reserved) => {
    const data = inventory();
    const files = data.registry.files!;
    const tool = { ...files.tools[0]!, name };
    for (const input of [
      { ...data, slugs: [...data.slugs, name] },
      {
        ...data,
        registry: {
          ...data.registry,
          files: { ...files, tools: [...files.tools, tool] },
        },
      },
    ])
      expect(
        coverage(input).some((d) => d.rule === "catalog/reserved-name"),
      ).toBe(reserved);
  },
);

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
it("classifies every rule and only counts real rule-emitting sites in unusedRuleErrors", () => {
  for (const [id, def] of Object.entries(rules)) {
    expect(["invariant", "guardrail"], id).toContain(def.kind);
    expect(def.fix.trim().length, id).toBeGreaterThan(0);
  }
  const tracked = [
    "files",
    "signal",
    "redirect",
    "raw",
    "import",
    "inline",
    "prettier",
  ];
  const decoy = `
    import { check } from "prettier";
    // "files" "signal" "redirect" "raw" "import" "inline" "prettier"
    const isFiles = slug === "files";
    const kind = "inline";
    const req = { signal: 1 };
    const rawNames = new Set(["raw"]);
    const seen = new Set<string>();
    seen.add("redirect");
    const msgs: string[] = [];
    msgs.push("import");
    const verify = (): string[] => ["import"];
    void [check, isFiles, kind, req, rawNames, verify];
  `;
  const bad = unusedRuleErrors(api, tracked, {
    "scripts/rules.ts": 'export const rules = { files: {}, prettier: {} };',
    "scripts/decoy.ts": decoy,
  });
  expect(bad.map((d) => [d.rule, d.position])).toEqual(
    tracked.map((id) => ["rules/unused", `#/${id}`]),
  );
  for (const d of bad) expect(d.fix).toContain("僵尸规则");

  const active = `
    ${decoy}
    function emit(fail: (rule: RuleId) => void) {
      const id = "raw";
      fail(id);
      const errors = { add(rule: RuleId) {} };
      errors.add("files");
      const list: RuleId[] = [];
      list.push("inline");
      const bucket = new Set<RuleId>();
      bucket.add("redirect");
      diagnostic("prettier", "a.ts");
    }
    function checkImport(): RuleId[] {
      return ["import"];
    }
    function compare(a: string, rule: RuleId = "signal") {
      return [a, rule];
    }
    void [emit, checkImport, compare];
  `;
  expect(
    unusedRuleErrors(api, tracked, { "scripts/active.ts": active }),
  ).toEqual([]);
});
it("tracks real suppression consumption and checks ownership allowlist existence", () => {
  const samplePort = [...suppressionExemptions.noCheckJ3Ports][0]!;
  const targets = [
    {
      key: "noCheckJ3Ports" as const,
      path: samplePort,
      dirty: "// @ts-nocheck\nexport const x = 1;",
    },
    {
      key: "explicitAny" as const,
      path: suppressionExemptions.explicitAny,
      dirty: "export const f = (props: any) => props;",
    },
    {
      key: "doubleCast" as const,
      path: suppressionExemptions.doubleCast,
      dirty: "export const rpc = (x as unknown) as Rpc;",
    },
    {
      key: "failureByCode" as const,
      path: suppressionExemptions.failureByCode,
      dirty: "export const m = (message: string) => message.match(/ok/);",
    },
  ];
  const subset = exemptionEntries().filter(
    (e) =>
      e.path === sqlHelperPath ||
      e.path === "gateway/adapters/" ||
      targets.some((t) => t.path === e.path),
  );
  const fs = {
    exists: (p: string) =>
      p !== "gone.ts" &&
      ["empty/", "no-slash", sqlHelperPath, "gateway/adapters/"].includes(p)
        ? true
        : targets.some((t) => t.path === p),
    isDir: (p: string) =>
      ["empty/", "no-slash", "gateway/adapters/"].includes(p),
    hasFiles: (p: string) => p === "gateway/adapters/",
  };

  const unconsumed = new Set<string>();
  const recordUnconsumed = (k: SuppressionExemptionKey, p: string) =>
    unconsumed.add(exemptionKey(`static-rules.${k}`, p));
  for (const t of targets) {
    expect(
      lint(api, t.path, "export const clean = 1;", undefined, undefined, recordUnconsumed),
    ).toEqual([]);
  }
  const bad = staleExemptionErrors(
    [
      ...subset,
      { label: "missing", path: "gone.ts" },
      { label: "emptyDir", path: "empty/" },
      { label: "dirNoSlash", path: "no-slash" },
    ],
    fs,
    unconsumed,
  );
  expect(bad.map((d) => d.position)).toEqual([
    ...targets.map((t) => `#/static-rules.${t.key}`),
    "#/missing",
    "#/emptyDir",
    "#/dirNoSlash",
  ]);
  for (const d of bad) {
    expect(d.rule).toBe("lint/stale-exemption");
    expect(d.fix).toContain("僵尸豁免");
  }

  const consumed = new Set<string>();
  const recordConsumed = (k: SuppressionExemptionKey, p: string) =>
    consumed.add(exemptionKey(`static-rules.${k}`, p));
  for (const t of targets) {
    expect(
      lint(api, t.path, t.dirty, undefined, undefined, recordConsumed),
    ).toEqual([]);
  }
  expect(staleExemptionErrors(subset, fs, consumed)).toEqual([]);
});
it("enforces feature-map prefix overlap, dead path, and unmapped test checks with both sides", () => {
  const files = new Set([
    "web/client/connect.ts",
    "servers/tomato-novel/manifest.ts",
    "servers/tomato-novel/tools.ts",
    "gateway/adapters/tomato.ts",
    "gateway/adapters/tomato/rpc.ts",
    "shared/app-accounts.ts",
    "shared/app-account-types.ts",
    "gateway/codemode/prompts.ts",
    "shared/tools.ts",
    "servers/ai/check.test.ts",
    "tests/unit/demo.test.ts",
    "tests/lint.test.ts",
  ]);
  const dirs = new Set([
    "web/",
    "servers/",
    "servers/tomato-novel/",
    "servers/empty/",
    "servers/ai/",
    "gateway/adapters/tomato/",
    "gateway/codemode/",
  ]);
  const fs = {
    exists: (p: string) => files.has(p) || dirs.has(p),
    isDir: (p: string) => dirs.has(p),
    hasFiles: (p: string) => dirs.has(p) && p !== "servers/empty/",
  };
  const overlap = featureMapErrors(
    [
      {
        id: "files-public-surface",
        paths: ["web/", "shared/tools.ts"],
      },
      {
        id: "auth-revocation",
        paths: [
          "web/client/connect.ts",
          "servers/tomato-novel/manifest.ts",
        ],
      },
      {
        id: "discovery-execution",
        paths: [
          "servers/",
          "gateway/codemode/",
          "gateway/codemode/prompts.ts",
          "servers/tomato-novel/tools.ts",
          "shared/tools.ts",
        ],
      },
      {
        id: "business-persistence",
        paths: ["servers/tomato-novel/"],
      },
    ],
    [],
    fs,
  );
  const overlapPositions = overlap
    .filter((d) => d.rule === "feature-map/prefix-overlap")
    .map((d) => d.position);
  expect(overlapPositions).toEqual(
    expect.arrayContaining([
      "#/files-public-surface:auth-revocation/web/client/connect.ts",
      "#/files-public-surface:discovery-execution/shared/tools.ts",
      "#/discovery-execution:business-persistence/servers/tomato-novel/",
      "#/discovery-execution:discovery-execution/gateway/codemode/prompts.ts",
      "#/business-persistence:auth-revocation/servers/tomato-novel/manifest.ts",
      "#/business-persistence:discovery-execution/servers/tomato-novel/tools.ts",
    ]),
  );
  for (const d of overlap) expect(d.fix).toContain("feature-map.json");

  const dead = featureMapErrors(
    [
      {
        id: "files-public-surface",
        paths: [
          "servers/missing/tools.ts",
          "servers/empty/",
          "servers/ai",
          "tests/*.test.ts",
          "./shared/tools.ts",
          "shared/../gateway/adapters/tomato.ts",
        ],
      },
    ],
    [],
    {
      exists: (p) => fs.exists(p) || p === "servers/ai",
      isDir: (p) => fs.isDir(p) || p === "servers/ai",
      hasFiles: fs.hasFiles,
    },
  );
  expect(dead.filter((d) => d.rule === "feature-map/dead-path")).toHaveLength(
    6,
  );
  for (const d of dead) expect(d.fix).toContain("feature-map.json");

  const unmapped = featureMapErrors(
    [{ id: "discovery-execution", paths: ["servers/ai/"] }],
    [
      "tests/unit/new-unmapped.test.ts",
      "web/client/new-widget.test.ts",
      "gateway/router.test.ts",
      "servers/ai/check.test.ts",
      "tests/lint.test.ts",
    ],
    fs,
  ).filter((d) => d.rule === "feature-map/unmapped-test");
  expect(unmapped.map((d) => d.position)).toEqual([
    "tests/unit/new-unmapped.test.ts",
    "web/client/new-widget.test.ts",
    "gateway/router.test.ts",
  ]);
  for (const d of unmapped) {
    expect(d.fix).toContain("feature-map.json");
    expect(d.fix).toContain("toolingPattern");
  }

  expect(
    featureMapErrors(
      [
        {
          id: "discovery-execution",
          paths: [
            "servers/tomato-novel/manifest.ts",
            "servers/ai/",
            "shared/app-accounts.ts",
          ],
        },
        {
          id: "business-persistence",
          paths: [
            "servers/tomato-novel/",
            "gateway/adapters/tomato/",
            "gateway/adapters/tomato.ts",
            "shared/app-account-types.ts",
            "tests/unit/demo.test.ts",
          ],
        },
      ],
      ["servers/ai/check.test.ts", "tests/unit/demo.test.ts", "tests/lint.test.ts"],
      fs,
    ),
  ).toEqual([]);
});
