import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedPaths, select } from "../scripts/verify-plan";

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
  ["servers/netease-music/tools/mutations.ts", "business"],
  ["gateway/migrations-netease/0001_init.sql", "business"],
  ["gateway/policy/app-accounts.ts", "accounts"],
  ["tests/unit/netease-music.test.ts", "business"],
  ["tests/integration/netease-accounts.test.ts", "accounts"],
  ["tests/unit/status.test.ts", "files"],
  ["gateway/codemode/prompts.ts", "discovery"],
  ["gateway/migrations-tomato/0002_extra.sql", "business"],
  ["gateway/adapters/tomato/runtime-do.ts", "business"],
  ["web/styles/garden.css", "portal"],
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
  expect(plan.tasks.flat()).toContain("tests/unit/codemode");
});
it("falls back to the full ordered gate", () => {
  for (const paths of [
    undefined,
    null,
    [],
    ["gateway/migrations-new/0001_init.sql"],
    ["tests/unit/new.test.ts"],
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
    execFileSync("git", [
      "clone",
      "--quiet",
      "--local",
      "--no-checkout",
      ".",
      cwd,
    ]);
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    git("read-tree", "HEAD");
    git("checkout-index", "--", "README.md", "AGENTS.md", "package.json");
    execFileSync("git", ["update-index", "--skip-worktree", "-z", "--stdin"], {
      cwd,
      input: git("ls-files", "--deleted", "-z"),
    });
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
