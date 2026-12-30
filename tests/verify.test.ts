import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedPaths, features, select } from "../scripts/verify-plan";
import {
  cards,
  contractDiff,
  discovery,
  report,
} from "../scripts/verify-report";

it("keeps the index and runnable journeys in sync", () => {
  const dir = ".agents/skills/verify-mcp-hub/features";
  const index = readFileSync(dir + "/README.md", "utf8");
  expect(readdirSync(dir).sort()).toEqual(
    ["README.md", ...features.map((f) => f.id + ".md")].sort(),
  );
  for (const f of features) {
    expect(index.split("(" + f.id + ".md)")).toHaveLength(2);
    for (const field of [f.drive, f.expect, f.entry])
      expect(field).toBeTruthy();
    expect(select([f.id]).full).toBe(false);
  }
  expect(() => select(["unknown"])).toThrow();
  expect(select(["auth-revocation", "app-account-connect"]).checks).toEqual(
    expect.arrayContaining(["auth", "accounts"]),
  );
});
it.each([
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
  expect(plan.full).toBe(false);
  expect(plan.checks).toContain(check);
  expect(plan.tasks.flat()).toContain("--");
});
it.each([
  ["gateway/adapters/tomato.ts", "business-persistence"],
  ["gateway/adapters/files.ts", "files-public-surface"],
])("includes disconnect and replay checks for %s", (file, id) => {
  const plan = select([], [file]);
  expect(plan.full).toBe(false);
  expect(plan.journeys.filter((j) => j.selected).map((j) => j.id)).toEqual([
    id,
  ]);
  expect(plan.tasks.flat()).toContain("tests/unit/codemode");
});
it.each(["missing", "invalid"])(
  "fails a successful suite with %s required evidence",
  (kind) => {
    const dir = mkdtempSync(join(tmpdir(), "verify-proof-"));
    try {
      const path = join(dir, "capture");
      if (kind === "invalid") writeFileSync(path, "{}");
      const plan = select(["discovery-execution"]);
      const data = cards(
        plan,
        plan.tasks.map(() => 0),
        path,
      );
      expect(data.验证.status).toBe("failed");
      expect(data.验证.features.find((f) => f.requested)?.status).toBe(
        "failed",
      );
      expect(data.发现.status).toBe("failed");
      expect(data.验证.uncovered).toContain(
        "missing or invalid discovery capture",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
it("falls back to the full ordered gate", () => {
  for (const paths of [
    undefined,
    null,
    [],
    ["gateway/migrations-new/0001_init.sql"],
    ["gateway/apps/http.ts", "unknown"],
    ["gateway/oauth/http.ts", "gateway/apps/provider.ts"],
    ["scripts/verify.ts"],
    ["web/tsconfig.json"],
    [".agents/skills/verify-mcp-hub/feature-map.json"],
    ["gateway/env.ts"],
    ["servers/new/tools.ts"],
  ]) {
    expect(select([], paths).tasks.map((a) => a.join(" "))).toEqual([
      "run lint",
      "run typecheck",
      "run catalog:check",
      "test",
      "run build",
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
it("projects only allowlisted data and records missing captures and skipped tasks", () => {
  const secret =
    "Cookie: abc Bearer private https://example.test/?signature=secret";
  const size = {
    pageBytes: 10,
    wireBytes: 60,
    remainingBytes: 20,
    body: secret,
  };
  const proof = {
    limit: 5,
    resourceMismatch: 401,
    direct: 200,
    runCode: 200,
    echoMatch: true,
    disposed: true,
    cursor: "passed",
    pages: [size],
    body: secret,
  };
  const metrics = discovery(proof);
  expect(metrics).toMatchObject({ pageBytes: 10, wireBytes: 60 });
  expect(() =>
    discovery({ ...proof, pages: [{ ...size, wireBytes: secret }] }),
  ).toThrow();
  const changes = contractDiff(
    [],
    [{ id: "ai.echo", description: secret }, { id: secret }],
  );
  const cwd = mkdtempSync(join(tmpdir(), "verify-card-"));
  try {
    const prefix = join(cwd, "report");
    const data = cards(
      select([], ["gateway/apps/" + secret, secret]),
      [17],
      prefix,
    );
    expect(data.验证.tasks[0]?.exit).toBe(17);
    expect(data.验证.tasks[1]?.exit).toBe("not-run");
    expect(data.发现.current).toBe("unavailable");
    report(prefix, data);
    for (const ext of [".md", ".json"])
      expect(
        readFileSync(prefix + ext, "utf8") +
          JSON.stringify({ changes, metrics }),
      ).not.toMatch(/Cookie|Bearer|signature=secret/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
