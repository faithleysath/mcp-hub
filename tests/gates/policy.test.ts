import { it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  renameSync,
} from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { category, classify } from "../../scripts/gate-policy.mjs";

const policy = resolve("scripts/gate-policy.mjs");
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
);
const run = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [policy, "--mode", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
it("classifies the historical Wave 2 mix, leaving only B without the prompt cheat sheet", () => {
  const sha = "be9cef5c673abfbc22b153c65ebdcbee86f5f023";
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const base = git("rev-parse", sha + "^");
  expect(
    run(process.cwd(), "range", "--base", base, "--head", sha).stderr,
  ).toContain("gate/mixed");
  expect(
    category(
      git("diff", "--name-only", base, sha)
        .split("\n")
        .filter((p) => p !== "scripts/prompt-review.ts"),
    ),
  ).toBe("B");
});
it("separates documents, tooling and ordinary business journeys", () => {
  for (const path of [
    "scripts/new.ts",
    ".github/workflows/ci.yml",
    ".github/actions/a/action.yml",
    "tests/gates/a.ts",
    ".githooks/pre-commit",
    "vitest.config.ts",
    ".npmrc",
    "shared/mcp.ts",
    "tests/lint.test.ts",
  ])
    expect(classify(path)).toBe("G");
  for (const path of ["AGENTS.md", ".agents/skills/verify-mcp-hub/SKILL.md"])
    expect(classify(path)).toBe("D");
  for (const path of [
    "tests/unit/service.test.ts",
    ".agents/skills/verify-mcp-hub/features/a.md",
    ".agents/skills/verify-mcp-hub/feature-map.json",
    "catalog/tools.json",
  ])
    expect(classify(path)).toBe("B");
});
it("keeps registration with business changes and protects catalog assertions", () => {
  const registration = "service-manifests.ts";
  expect(
    category([
      registration,
      "servers/new/manifest.ts",
      "shared/services.ts",
      "catalog/tools.json",
    ]),
  ).toBe("B");
  expect(() => category([registration, "scripts/catalog.ts"])).toThrow(
    "gate/mixed",
  );
  expect(classify("scripts/coverage.ts")).toBe("G");
});
it("checks staged modes, mixed commits, hidden reversions and ancestry", () => {
  const cwd = mkdtempSync(tmpdir() + "/gate-");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const file = (p: string, value = "original") =>
    writeFileSync(cwd + "/" + p, value);
  const staged = () => run(cwd, "staged");
  const commit = () => {
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const range = (a: string, b: string) =>
    run(cwd, "range", "--base", a, "--head", b);
  try {
    git("init", "-q");
    git("config", "user.name", "fixture");
    git("config", "user.email", "fixture@example.invalid");
    mkdirSync(cwd + "/scripts");
    mkdirSync(cwd + "/.githooks");
    const g = "scripts/check.ts",
      d = "AGENTS.md",
      b = "new\nfile";
    file(g);
    file(d);
    file(".githooks/pre-commit");
    git("add", ".");
    git("update-index", "--chmod=+x", ".githooks/pre-commit");
    const base = commit();
    for (const paths of [[g, b], [d, b], [g, d], [d], [g], [b]]) {
      for (const path of paths) file(path, "changed");
      git("add", "--", ...paths);
      if (paths.length > 1) expect(staged().stderr).toContain("gate/mixed");
      else expect(staged().status).toBe(0);
      git("reset", "--hard", "-q", base);
    }
    file(b);
    git("add", b);
    file(g, "unstaged");
    expect(staged().stdout).toContain("staged B");
    const business = commit();
    git("add", g);
    const gate = commit();
    file(g);
    git("add", g);
    const reverted = commit();
    expect(range(business, reverted).status).toBe(0);
    expect(range(base, reverted).stderr).toContain("gate/mixed-range");
    for (const bad of [base, "0".repeat(40), "f".repeat(40)])
      expect(range(gate, bad).stderr).toContain("gate/base-untrusted");
    git("update-index", "--chmod=-x", ".githooks/pre-commit");
    expect(staged().stderr).toContain("gate/integrity");
    git("reset", "--hard", "-q");
    renameSync(cwd + "/" + g, cwd + "/outside");
    git("add", "-A");
    expect(staged().stderr).toContain("gate/mixed");
    git("reset", "--hard", "-q");
    git("rm", "-q", g);
    expect(staged().stderr).toContain("gate/integrity");
    mkdirSync(cwd + "/scripts", { recursive: true });
    symlinkSync("../AGENTS.md", cwd + "/" + g);
    git("add", g);
    expect(staged().stderr).toContain("gate/integrity");
    git("update-index", "--add", "--cacheinfo", "160000," + base + "," + g);
    expect(staged().stderr).toContain("gate/integrity");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
