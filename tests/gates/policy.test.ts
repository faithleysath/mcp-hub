import { it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const policy = resolve("scripts/gate-policy.mjs");
const hook = ".githooks/pre-commit";
const legacy = "tests/gates/retired.test.ts";
const required = [
  hook,
  "AGENTS.md",
  ".github/workflows/ci.yml",
  ".gitleaks.toml",
  "scripts/lint.ts",
  "scripts/migrations.ts",
  "scripts/gate-policy.mjs",
  "scripts/audit-diff.ts",
  "tests/gates/policy.test.ts",
  "tests/security-lint.test.ts",
];
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "policy-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const add = (path: string, body = "initial") => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), body);
    git("add", "--", path);
  };
  const commit = () => {
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [policy, "--mode", ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "fixture");
  git("config", "user.email", "fixture@example.invalid");
  for (const path of [...required, legacy]) add(path);
  git("update-index", "--chmod=+x", hook);
  const base = commit();
  return {
    cwd,
    git,
    add,
    commit,
    base,
    staged: () => run("staged"),
    range: (from: string, to: string) =>
      run("range", "--base", from, "--head", to),
    [Symbol.dispose]() {
      rmSync(cwd, { recursive: true, force: true });
    },
  };
}

it("allows ordinary delivery together but rejects mixed commits and reverted mixed ranges", () => {
  using f = fixture();
  for (const path of [
    "scripts/build.ts",
    "scripts/catalog.ts",
    "scripts/verify.ts",
    "scripts/andon.ts",
    ".agents/skills/verify-mcp-hub/SKILL.md",
    "package.json",
    "gateway/router.ts",
    "tests/gates/new.test.ts",
    "line\nbreak",
  ])
    f.add(path);
  expect(f.staged().stdout).toContain("staged NORMAL");
  const normal = f.commit();
  expect(f.range(f.base, normal).status).toBe(0);
  f.add("AGENTS.md", "updated");
  expect(f.staged().stdout).toContain("staged CORE");
  f.commit();
  f.add("AGENTS.md");
  const reverted = f.commit();
  expect(f.range(normal, reverted).status).toBe(0);
  expect(f.range(f.base, reverted).stderr).toContain("gate/mixed-range");
  f.add("README.md");
  f.add("scripts/lint.ts", "updated");
  expect(f.staged().stderr).toContain("gate/mixed");
  expect(f.range(reverted, f.commit()).stderr).toContain("gate/mixed");
});

it("permits retirement only inside CORE and rejects losing any required entry", () => {
  using f = fixture();
  f.git("rm", "-q", legacy);
  const checkRetirement = (options: {
    mode: string;
    base?: string;
    head?: string;
  }) =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { check } from ${JSON.stringify(policy)};
       console.log(check(${JSON.stringify(options)}, new Set([${JSON.stringify(legacy)}])))`,
      ],
      { cwd: f.cwd, env, encoding: "utf8" },
    ).trim();
  expect(f.staged().stdout).toContain("staged NORMAL");
  expect(checkRetirement({ mode: "staged" })).toBe("CORE");
  expect(
    checkRetirement({ mode: "range", base: f.base, head: f.commit() }),
  ).toBe("CORE");
  for (const path of required) {
    f.git("rm", "-q", "--cached", path);
    expect(f.staged().stderr).toContain("gate/integrity");
    f.git("restore", "--source=HEAD", "--staged", "--worktree", path);
  }
});

it("rejects symlinks, gitlinks and wrong modes even when later repaired", () => {
  using f = fixture();
  const path = "AGENTS.md";
  f.git("update-index", "--chmod=-x", hook);
  expect(f.staged().stderr).toContain("gate/integrity");
  f.git("update-index", "--chmod=+x", hook, path);
  expect(f.staged().stderr).toContain("gate/integrity");
  f.git("update-index", "--cacheinfo", "160000," + f.base + "," + path);
  expect(f.staged().stderr).toContain("gate/integrity");
  rmSync(join(f.cwd, path));
  symlinkSync("scripts/lint.ts", join(f.cwd, path));
  f.git("add", path);
  expect(f.staged().stderr).toContain("gate/integrity");
  f.commit();
  f.git("restore", "--source=" + f.base, "--staged", "--worktree", path);
  expect(f.range(f.base, f.commit()).stderr).toContain("gate/integrity");
});

it("requires immutable known commits and a linear fast forward", () => {
  using f = fixture();
  f.add("README.md");
  const first = f.commit();
  for (const bad of [
    "HEAD",
    "0".repeat(40),
    "f".repeat(40),
    first,
    f.git("rev-parse", "HEAD^{tree}"),
  ])
    expect(f.range(bad, first).stderr).toContain("gate/base-untrusted");
  expect(f.range(first, f.base).stderr).toContain("gate/base-untrusted");
  f.git("checkout", "-qb", "side", f.base);
  f.add("other");
  const side = f.commit();
  expect(f.range(first, side).stderr).toContain("gate/base-untrusted");
  f.git("merge", "-qm", "merge", first);
  expect(f.range(f.base, f.git("rev-parse", "HEAD")).stderr).toContain(
    "gate/base-untrusted",
  );
});

it("audits staged blobs and committed ranges, reporting losses without reading unstaged edits", () => {
  using f = fixture();
  const { cwd, add, git, base } = f;
  const summary = join(cwd, "summary");
  const audit = (...args: string[]) =>
    spawnSync(
      resolve("node_modules/.bin/tsx"),
      [resolve("scripts/audit-diff.ts"), ...args],
      { cwd, env: { ...env, GITHUB_STEP_SUMMARY: summary }, encoding: "utf8" },
    );
  const test = "tests/example.test.ts";
  add(
    test,
    `it('a', fn); test.each([1,2])('b', fn); // it('comment', fn)\nconst sample = "test('sample', fn)";`,
  );
  writeFileSync(join(cwd, test), "");
  const positive = audit("--staged");
  expect(positive.status, positive.stderr).toBe(0);
  expect(positive.stdout).toMatch(/\+1.*\+2/);
  expect(positive.stdout).not.toContain("⚠️");
  git("commit", "-qm", "test");
  const from = git("rev-parse", "HEAD");
  git("rm", "-qf", test);
  const sensitive = [
    "gateway/oauth/nested/a.ts",
    "gateway/account/identity.ts",
    "gateway/download.ts",
    "gateway/wrangler.jsonc",
    "AGENTS.md",
    "scripts/lint.ts",
  ];
  for (const path of [...sensitive, "scripts/build.ts"]) add(path, "changed");
  git("commit", "-qm", "loss");
  const loss = audit("--range", from + "..HEAD");
  expect(loss.status, loss.stderr).toBe(0);
  expect(loss.stdout).toMatch(/⚠️ -1.*⚠️ -2/);
  for (const path of sensitive) expect(loss.stdout).toContain(path);
  expect(loss.stdout).not.toContain("scripts/build.ts");
  expect(readFileSync(summary, "utf8")).toBe(positive.stdout + loss.stdout);
  for (const args of [
    ["--range", base],
    ["--staged", "extra"],
    ["--range", "missing..HEAD"],
  ])
    expect(audit(...args).status).not.toBe(0);
});
