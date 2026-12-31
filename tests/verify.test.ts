import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedPaths,
  features,
  select,
  suites,
  toolingPattern,
} from "../scripts/verify-plan";
import { contractDiff } from "../scripts/review/contracts";
import { cards, discovery, report } from "../scripts/verify-report";

it("selects each journey cleanly and maps every test file and suite entry", () => {
  for (const f of features) {
    expect(select([f.id]).full).toBe(false);
  }
  expect(() => select(["unknown"])).toThrow();
  expect(select(["auth-revocation", "app-account-connect"]).checks).toEqual(
    expect.arrayContaining(["auth", "accounts"]),
  );
  expect(select([], ["web/client/connect.ts"]).tasks.flat()).toContain(
    "web/client/ui.test.ts",
  );
  for (const [name, entries] of Object.entries(suites)) {
    for (const entry of entries) {
      expect(entry.endsWith("-"), `${name}: ${entry}`).toBe(false);
      expect(
        ["", ".ts", ".tsx", ".test.ts", ".test.tsx"].some((ext) =>
          existsSync(entry + ext),
        ),
        `missing suite target ${name}: ${entry}`,
      ).toBe(true);
    }
  }
  const allTests = [
    ...readdirSync("tests", { recursive: true, encoding: "utf8" })
      .filter((p) => /\.test\.tsx?$/.test(p))
      .map((p) => "tests/" + p),
    ...readdirSync("web/client", { encoding: "utf8" })
      .filter((p) => /\.test\.tsx?$/.test(p))
      .map((p) => "web/client/" + p),
  ];
  for (const file of allTests) {
    if (toolingPattern.test(file)) continue;
    const matched = features.filter((f) =>
      f.paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
    );
    expect(matched.length, `unmapped or ambiguous test: ${file}`).toBe(1);
  }
});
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
