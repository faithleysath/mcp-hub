import { execFileSync, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { execute } from "./review/core";
import { plan, type Snapshot } from "./review/plan";
import { contradictions, type Conflict } from "./review/effects";

type Tree =
  { kind: "index" } | { kind: "commit"; sha: string } | { kind: "worktree" };
type Gate = "agents" | "copy";
const maxBuffer = 64 * 1024 * 1024;
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer }).trimEnd();
const source =
  /^(?:(?:servers|gateway|catalog|shared)\/.*\.(?:ts|jsonc?)$|service-manifests\.ts$)/;
const reviewer =
  /^scripts\/(?:review\/|review-inputs\.ts|(?:prompt|agents)-(?:lint|review)\.ts)/;
export function reviews(staged: string[], deleted: string[], dirty: string[]) {
  if (deleted.includes("AGENTS.md"))
    throw Error("review/input-mismatch 禁止删除 AGENTS.md");
  const prompts = staged.some(
    (p) => source.test(p) || (reviewer.test(p) && !p.includes("agents")),
  );
  const agents =
    deleted.length > 0 ||
    staged.some(
      (p) =>
        [
          "AGENTS.md",
          "package.json",
          "scripts/rules.ts",
          "scripts/agents-lint.ts",
          "scripts/agents-review.ts",
          ".github/workflows/ci.yml",
        ].includes(p) ||
        p.startsWith("scripts/review/") ||
        [
          "gateway/env.ts",
          "gateway/wrangler.jsonc",
          "shared/services.ts",
          "catalog/tools.json",
        ].includes(p),
    );
  if (
    dirty.some(
      (p) =>
        reviewer.test(p) ||
        (agents && p === "AGENTS.md") ||
        (prompts && source.test(p)),
    )
  )
    throw Error("review/input-mismatch 请先对齐工作区与暂存区的审稿输入");
  return { prompts, agents };
}
const excluded =
  /(?:^|\/)(?:\.env[^/]*|\.dev\.vars[^/]*|\.npmrc|node_modules|\.git)(?:\/|$)/;
export function materialize(tree: Tree, dir: string) {
  const ref = tree.kind === "commit" ? tree.sha : git("write-tree");
  if (!/^[0-9a-f]{40}$/.test(ref))
    throw Error("review/input-mismatch 需完整 SHA");
  const rows = git("ls-tree", "-rz", ref)
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const i = row.indexOf("\t");
      const [mode, type, oid] = row.slice(0, i).split(" ");
      const file = row.slice(i + 1);
      if (
        type !== "blob" ||
        !/^100(644|755)$/.test(mode!) ||
        file.split("/").includes("..")
      )
        throw Error("review/input-mismatch 非普通文件 " + file);
      return { file, oid };
    })
    .filter(({ file }) => !excluded.test(file));
  const work = tree.kind === "worktree";
  const blobs = work
    ? Buffer.alloc(0)
    : execFileSync("git", ["cat-file", "--batch"], {
        input: rows.map((r) => r.oid + "\n").join(""),
        maxBuffer,
      });
  const hash = createHash("sha256");
  let offset = 0;
  for (const { file, oid } of rows) {
    let content;
    if (work) {
      if (!existsSync(file)) continue;
      if (!lstatSync(file).isFile())
        throw Error("review/input-mismatch " + file);
      content = readFileSync(file);
    } else {
      const end = blobs.indexOf(10, offset);
      const [id, type, size] = blobs.toString("ascii", offset, end).split(" ");
      if (id !== oid || type !== "blob")
        throw Error("review/input-mismatch " + file);
      content = blobs.subarray(end + 1, end + 1 + Number(size));
      offset = end + 2 + Number(size);
    }
    hash.update(JSON.stringify([file, content.length])).update(content);
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  return hash.digest("hex");
}
function child(dir: string, args: string[], evidence = "") {
  return spawnSync(process.execPath, args, {
    cwd: dir,
    encoding: "utf8",
    maxBuffer,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      REVIEW_EVIDENCE: evidence,
    },
  });
}
function snapshot(dir: string, flags: Gate[], base = false): Snapshot {
  const path = "scripts/review/project.ts";
  const result = child(dir, [
    "--import",
    "tsx",
    path,
    ...flags,
    ...(base ? ["base"] : []),
  ]);
  if (result.status !== 0)
    throw Error(
      "review/input-mismatch " +
        (result.stderr
          .split("\n")
          .find((s) => s.startsWith("review/input-mismatch")) ??
          "检查目录、依赖和候选树"),
    );
  return JSON.parse(result.stdout);
}
type ObservationRow = {
  id: string;
  covered: Conflict["hint"][];
  conflicts: Conflict[];
};
export function requireEvidence(
  before: Snapshot | undefined,
  now: Snapshot,
  rows: ObservationRow[],
) {
  const conflicts = rows.flatMap((r) => r.conflicts);
  if (conflicts.length)
    throw Error(JSON.stringify(conflicts) + " 请修复效果声明或行为");
  if (!before) return;
  const old = new Map(
    before.prompts?.contracts.map((t) => [t.id, t.annotations]),
  );
  for (const { id, annotations } of now.prompts?.contracts ?? []) {
    const prior = old.get(id);
    const covered = new Set(
      rows.filter((r) => r.id === id).flatMap((r) => r.covered),
    );
    if (!prior && !covered.size)
      throw Error("review/evidence-missing " + id + " 新工具需补充离线观测");
    if (prior)
      for (const [hint, narrow] of Object.values(contradictions)) {
        if (
          prior[hint] !== narrow &&
          annotations[hint] === narrow &&
          !covered.has(hint)
        )
          throw Error(
            "review/evidence-missing " +
              id +
              "." +
              hint +
              " 请补充对应离线观测与独立复核",
          );
      }
  }
}
function behavior(
  dir: string,
  changed: string[],
  previous: Snapshot | undefined,
  now: Snapshot,
) {
  const runAll = changed.some(
    (p) => source.test(p) && p !== "service-manifests.ts",
  );
  const evidence = join(dir, "observed.ndjson");
  if (
    runAll &&
    child(dir, ["--import", "tsx", "scripts/build.ts", "--consent"]).status !==
      0
  )
    throw Error("review/input-mismatch 授权页构建失败");
  const suite = [
    "tests/gates/effects.test.ts",
    ...(runAll ? ["tests/unit", "tests/integration"] : []),
  ];
  const output = join(dir, "behavior.json");
  const result = child(
    dir,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      ...suite,
      "--reporter=json",
      "--outputFile=" + output,
    ],
    evidence,
  );
  const rows = existsSync(evidence)
    ? readFileSync(evidence, "utf8")
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s) as ObservationRow)
    : [];
  requireEvidence(previous, now, rows);
  const report =
    result.status === 0 &&
    existsSync(output) &&
    JSON.parse(readFileSync(output, "utf8"));
  if (
    !rows.length ||
    !report ||
    !report.testResults.some(
      (t: { name: string; assertionResults: { status: string }[] }) =>
        t.name.endsWith("/tests/gates/effects.test.ts") &&
        t.assertionResults.length &&
        t.assertionResults.every((a) => a.status === "passed"),
    )
  )
    throw Error(
      "review/evidence-missing 请复跑 npm test -- " + suite.join(" "),
    );
}
export async function run(tree: Tree, only?: Gate, lintOnly = false) {
  const all = tree.kind === "worktree";
  const index = tree.kind === "index";
  const rev = git("rev-parse", "HEAD");
  const paths = (...args: string[]) =>
    git(
      "diff",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      "-z",
      ...args,
      "--",
    )
      .split("\0")
      .filter(Boolean);
  const changed = index ? paths("--cached") : [];
  const selected = index
    ? reviews(changed, paths("--cached", "--diff-filter=D"), paths())
    : { prompts: true, agents: true };
  const flags: Gate[] = only
    ? [only]
    : [
        ...(selected.prompts ? ["copy" as const] : []),
        ...(selected.agents ? ["agents" as const] : []),
      ];
  if (!flags.length) return;
  const root = mkdtempSync(join(tmpdir(), "hub-review-"));
  try {
    const dir = join(root, "current");
    const fingerprint = materialize(tree, dir);
    const current = snapshot(dir, flags);
    for (const warning of new Set(current.prompts?.warnings))
      console.warn(warning);
    if (lintOnly) return;
    let previous: Snapshot | undefined;
    if (index) {
      const base = join(root, "base");
      materialize({ kind: "commit", sha: rev }, base);
      // Use the same projection on both trees, including the first upgrade.
      const worker = "scripts/review/project.ts";
      mkdirSync(dirname(join(base, worker)), { recursive: true });
      writeFileSync(join(base, worker), readFileSync(join(dir, worker)));
      previous = snapshot(base, flags, true);
    }
    if (current.prompts) behavior(dir, changed, previous, current);
    const jobs = plan(current, previous, changed);
    for (const job of jobs) {
      const evaluator = job.kind === "copy" ? "copy" : "agents";
      job.version +=
        ":" +
        createHash("sha256")
          .update(readFileSync(join(dir, "scripts/review", evaluator + ".ts")))
          .digest("hex");
    }
    await execute(
      jobs,
      all || !index
        ? undefined
        : git("rev-parse", "--git-path", "review-passes"),
    );
    if (
      fingerprint !== materialize(tree, join(root, "check")) ||
      (index && rev !== git("rev-parse", "HEAD"))
    )
      throw Error("review/input-mismatch 审稿期间候选已变化");
    console.log("[review] PASS", jobs.length, "批");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
export function cli(only?: Gate) {
  const args = process.argv.slice(2);
  const tree: Tree =
    args[0] === "--all"
      ? { kind: "worktree" }
      : args[0] === "--commit"
        ? { kind: "commit", sha: args[1] ?? "" }
        : { kind: "index" };
  run(tree, only).catch((e) => {
    console.error(e instanceof Error ? e.message : "review/input-mismatch");
    process.exitCode = 1;
  });
}
if (import.meta.main) cli();
