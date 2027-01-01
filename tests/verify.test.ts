import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedPaths, mapping, select, suites } from "../scripts/verify-plan";

const sample = [
  { id: "auth-revocation", paths: ["web/client/connect.ts"], checks: ["auth"] },
  { id: "app-account-connect", paths: ["gateway/apps/"], checks: ["accounts"] },
];
it("selects named journeys and combines the requested suites", () => {
  expect(() => select(["unknown"], undefined, sample)).toThrow();
  expect(
    select(["auth-revocation", "app-account-connect"], undefined, sample)
      .checks,
  ).toEqual(["auth", "accounts"]);
  const plan = select([], ["web/client/connect.ts"], sample);
  expect(plan.full).toBe(false);
  expect(plan.tasks.flat()).toContain("web/client/ui.test.ts");
  expect(
    select(["auth-revocation"], ["gateway/apps/a.ts"], sample).checks,
  ).toEqual(["auth", "accounts"]);
});
it("runs the full gate when the mapping is missing or incomplete", () => {
  for (const map of [
    [],
    [{ ...sample[0]!, checks: [] }],
    [{ ...sample[0]!, checks: ["missing"] }],
  ])
    expect(select(["auth-revocation"], undefined, map).tasks).toEqual(
      select([]).tasks,
    );
});
function checkFallback(plan: ReturnType<typeof select>) {
  if (!plan.full) return false;
  expect(plan.reasons).toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /^(unmapped path|missing mapping|incomplete mapping)$/,
      ),
    ]),
  );
  expect(plan.tasks).toEqual(select([]).tasks);
  return true;
}
it.each([
  ["web/client/app-account.ts", "accounts"],
  ["web/client/app-account-qr-state.ts", "accounts"],
  ["web/client/app-account.test.ts", "accounts"],
  ["web/views/pages/detail.tsx", "accounts"],
  ["web/client/connect.ts", "auth"],
  ["gateway/apps/provider.ts", "accounts"],
  ["gateway/adapters/netease-music/account.ts", "accounts"],
  ["servers/netease-music/tools.ts", "discovery"],
  ["servers/netease-music/tools/mutations.ts", "netease"],
  ["gateway/migrations-netease/0001_init.sql", "netease"],
  ["gateway/policy/app-accounts.ts", "accounts"],
  ["tests/unit/netease-music.test.ts", "netease"],
  ["tests/integration/netease-accounts.test.ts", "accounts"],
  ["tests/unit/status.test.ts", "files"],
  ["gateway/codemode/prompts.ts", "discovery"],
  ["gateway/migrations-tomato/0002_extra.sql", "tomato"],
  ["gateway/adapters/tomato/runtime-do.ts", "tomato"],
  ["web/styles/garden.css", "portal"],
  ["tests/unit/discovery-contracts.test.ts", "discovery"],
  ["tests/fixtures/tomato/search_070_tab5.json", "tomato"],
  ["servers/netease-music/cards.ts", "netease"],
  ["gateway/observability/store.ts", "observability"],
] as const)("targets %s", (file, check) => {
  const plan = select([], [file]);
  if (checkFallback(plan)) return;
  expect(plan.checks).toContain(check);
  expect(plan.tasks.flat()).toContain("--");
});
it.each([
  ["gateway/adapters/tomato.ts", "business-persistence"],
  ["gateway/adapters/files.ts", "files-public-surface"],
])("includes disconnect and replay checks for %s", (file, id) => {
  const plan = select([], [file]);
  if (checkFallback(plan)) return;
  expect(plan.journeys.filter((j) => j.selected).map((j) => j.id)).toEqual([
    id,
  ]);
  expect(plan.tasks.flat()).toEqual(
    expect.arrayContaining([
      "tests/unit/codemode.test.ts",
      "tests/unit/codemode-model.test.ts",
    ]),
  );
});
it("runs private export checks for both contract suites and maps offline scripts", () => {
  for (const file of [
    "servers/netease-music/protocol/contracts.ts",
    "servers/tomato-novel/protocol/contracts.ts",
    "tests/unit/openapi-export.test.ts",
    "shared/drift.ts",
  ])
    expect(select([], [file]).tasks.flat()).toContain(
      "tests/unit/openapi-export",
    );
  for (const file of ["scripts/export-openapi.ts", "scripts/andon.ts"]) {
    const plan = select([], [file]);
    expect(plan.full).toBe(true);
    expect(plan.journeys.some((j) => j.paths.includes(file))).toBe(true);
  }
});
it("maps every offline contract and fixture and keeps the journey index in sync", () => {
  const root = ".agents/skills/verify-mcp-hub/features";
  const ids = mapping.map((f) => f.id).sort();
  const files = readdirSync(root).filter(
    (f) => f.endsWith(".md") && f !== "README.md",
  );
  expect(files.sort()).toEqual(ids.map((id) => id + ".md"));
  const index = readFileSync(join(root, "README.md"), "utf8");
  expect(
    [...index.matchAll(/\]\(([^)]+\.md)\)/g)].map((m) => m[1]).sort(),
  ).toEqual(files);
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "scripts/contracts",
      "tests/fixtures",
      "tests/support/model-check.ts",
      "tests/support/tomato-device.ts",
      "scripts/alt-probe.ts",
      "scripts/lib/alt-session.ts",
    ],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  for (const file of paths) {
    const plan = select([], [file]);
    expect(
      plan.journeys.find((j) => j.id === "business-persistence")?.paths.length,
      file,
    ).toBeGreaterThan(0);
    if (file.startsWith("tests/fixtures/")) {
      expect(plan.checks, file).toEqual([file.split("/")[2]]);
      expect(plan.tasks.flat(), file).toContain("tests/unit/openapi-export");
    } else expect(plan.full, file).toBe(true);
  }
});
it("keeps single-service selection narrow and the named journey complete", () => {
  for (const [file, suite] of [
    ["tests/fixtures/tomato/new.json", "tomato"],
    ["tests/fixtures/tomato/contracts/API-092.json", "tomato"],
    ["tests/fixtures/netease/privatePlaylist.json", "netease"],
    ["servers/netease-music/protocol/contracts.ts", "netease"],
    ["servers/tomato-novel/protocol/contracts.ts", "tomato"],
    ["servers/netease-music/cards.ts", "netease"],
    ["gateway/observability/store.ts", "observability"],
  ] as const) {
    const plan = select([], [file]);
    expect(plan.full).toBe(false);
    expect(plan.checks).toEqual([suite]);
    if (suite !== "observability")
      expect(plan.tasks.flat()).toContain("tests/unit/fixture-hygiene");
  }
  expect(select([], ["tests/unit/fixture-hygiene.test.ts"]).checks).toEqual(
    select(["business-persistence"]).checks,
  );
  const migration = select([], ["gateway/migrations-netease/0001_init.sql"]);
  expect(migration.full).toBe(false);
  expect(migration.tasks.flat()).toContain("tests/unit/migrations");
  expect(select(["business-persistence"]).checks).toEqual([
    "tomato",
    "netease",
    "observability",
    "worker",
  ]);
});

function mappingIssues(files: string[], features = mapping) {
  const issues: string[] = [];
  for (const f of features) {
    for (const path of [...f.paths, ...Object.values(f.bySuite ?? {}).flat()]) {
      if (!existsSync(path))
        issues.push("remove or update feature-map.json path " + path);
    }
    for (const suite of f.checks)
      if (!Object.hasOwn(suites, suite))
        issues.push("fix feature-map.json check " + suite);
  }
  for (const [suite, filters] of Object.entries(suites))
    for (const filter of filters)
      if (!files.some((p) => p.startsWith(filter)))
        issues.push(
          "update scripts/verify-plan.ts " + suite + " filter " + filter,
        );
  for (const file of files) {
    if (
      /^tests\/(gates\/|security-lint\.test\.ts$|verify\.test\.ts$)/.test(file)
    )
      continue;
    const plan = select([], [file], features);
    if (!plan.journeys.some((j) => j.paths.length))
      issues.push("add " + file + " to feature-map.json");
    else if (
      !plan.full &&
      !plan.tasks
        .find(([task]) => task === "test")
        ?.slice(2)
        .some((filter) => file.startsWith(filter))
    )
      issues.push(
        "add " +
          file +
          " to scripts/verify-plan.ts suite " +
          plan.checks.join(","),
      );
  }
  return issues;
}
it("maps every product test to a runnable filter and rejects stale paths", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter((p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) && existsSync(p))
    .sort();
  expect(mappingIssues(files)).toEqual([]);
  const stale = {
    id: "removed",
    paths: ["tests/unit/removed.test.ts"],
    checks: ["tomato"],
  };
  expect(
    mappingIssues([...files, "tests/unit/orphan.test.ts"], [...mapping, stale]),
  ).toEqual([
    "remove or update feature-map.json path tests/unit/removed.test.ts",
    "add tests/unit/orphan.test.ts to feature-map.json",
  ]);
});

it("falls back to the full ordered gate", () => {
  for (const paths of [
    undefined,
    null,
    [],
    ["gateway/migrations-new/0001_init.sql"],
    ["tests/unit/new.test.ts"],
    ["tests/support/d1.ts"],
    ["tests/unit/db.ts"],
    ["shared/d1.ts"],
    ["gateway/apps/http.ts", "unknown"],
    ["gateway/oauth/http.ts", "gateway/apps/provider.ts"],
    ["scripts/verify.ts"],
    ["web/tsconfig.json"],
    [".agents/skills/verify-mcp-hub/feature-map.json"],
    ["gateway/env.ts"],
    ["servers/new/tools.ts"],
  ]) {
    expect(select([], paths).tasks.map((a) => a.join(" "))).toEqual([
      "run build",
      "run lint",
      "run typecheck",
      "run catalog:check",
      "test",
      "run dry",
    ]);
  }
});
it("collects both sides of staged renames, deletion, unstaged and untracked paths without shell parsing", () => {
  const cwd = mkdtempSync(join(tmpdir(), "verify-git-"));
  try {
    expect(changedPaths(cwd)).toBeNull();
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    git("init", "-q");
    writeFileSync(join(cwd, "README.md"), "# readme\n");
    writeFileSync(join(cwd, "AGENTS.md"), "# agents\n");
    writeFileSync(join(cwd, "package.json"), '{"init":true}');
    git("add", "--", "README.md", "AGENTS.md", "package.json");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "-q",
      "-m",
      "init",
    );
    expect(changedPaths(cwd)).toEqual([]);
    const file = "added with\nspace";
    writeFileSync(join(cwd, file), "new");
    expect(changedPaths(cwd)).toEqual([file]);
    renameSync(join(cwd, "README.md"), join(cwd, "moved.md"));
    git("add", "--", "README.md", "moved.md");
    rmSync(join(cwd, "AGENTS.md"));
    writeFileSync(join(cwd, "package.json"), "{}");
    expect(changedPaths(cwd)).toEqual(
      expect.arrayContaining([
        file,
        "README.md",
        "moved.md",
        "AGENTS.md",
        "package.json",
      ]),
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
