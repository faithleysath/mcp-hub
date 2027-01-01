import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync } from "node:fs";
import { parseArgs } from "node:util";

const hook = ".githooks/pre-commit";
const retiring = "tests/gates/review.test.ts";
const core = new Set([
  "scripts/gate-policy.mjs",
  ".github/workflows/ci.yml",
  hook,
  "scripts/lint.ts",
  "scripts/migrations.ts",
  ".gitleaks.toml",
  "scripts/audit-diff.ts",
  "AGENTS.md",
  "tests/gates/policy.test.ts",
  "tests/security-lint.test.ts",
  retiring,
]);
export function classify(path) {
  return core.has(path) ? "CORE" : "NORMAL";
}
function git(...args) {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  });
}
function fail(code, reason) {
  throw Error("gate/" + code + " " + reason);
}
export function category(paths) {
  const kinds = new Map();
  for (const path of paths) kinds.set(classify(path), path);
  if (kinds.size > 1)
    fail(
      "mixed",
      JSON.stringify(Object.fromEntries(kinds)) + " 请分开提交 CORE 与 NORMAL",
    );
  return kinds.keys().next().value;
}
function integrity(path, mode) {
  if (path === retiring && mode === "000000") return;
  if (core.has(path) && mode !== (path === hook ? "100755" : "100644"))
    fail("integrity", JSON.stringify(path) + " 恢复受保护普通文件与执行位");
}
function requireCore(head) {
  const rows = head
    ? git("ls-tree", "-rz", head, "--", ...core)
    : git("ls-files", "--stage", "-z", "--", ...core);
  const modes = new Map(
    rows
      .split("\0")
      .filter(Boolean)
      .map((row) => [row.slice(row.indexOf("\t") + 1), row.slice(0, 6)]),
  );
  for (const path of core) {
    if (path === "tests/security-lint.test.ts" && !modes.has(path)) continue;
    integrity(path, modes.get(path) ?? "000000");
  }
}
function diff(...refs) {
  const raw = git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--raw",
    "-z",
    ...refs,
    "--",
  ).split("\0");
  const changes = [];
  for (let i = 0; i < raw.length - 1; i += 2) {
    const [, mode, , , status] = raw[i].split(" ");
    if (!["A", "D", "M", "T"].includes(status))
      fail("integrity", "索引未合并或状态异常");
    changes.push({ path: raw[i + 1], mode });
  }
  const kind = category(changes.map((c) => c.path));
  for (const { path, mode } of changes) integrity(path, mode);
  return kind;
}
function doctor() {
  if (
    git("config", "--get", "core.hooksPath").trim() !== ".githooks" ||
    !lstatSync(hook).isFile()
  )
    throw Error();
  accessSync(hook, constants.X_OK);
}
export function check({ mode, base, head, local }) {
  if (local) {
    try {
      doctor();
    } catch {
      fail("hook", "请设置 core.hooksPath=.githooks 并恢复 pre-commit 执行位");
    }
  }
  if (mode === "staged" && base === undefined && head === undefined) {
    const kind = diff("--cached", "HEAD");
    requireCore();
    return kind;
  }
  if (
    mode !== "range" ||
    ![base, head].every(
      (x) =>
        typeof x === "string" &&
        /^[a-f0-9]{40}$/.test(x) &&
        git("cat-file", "-t", x).trim() === "commit",
    ) ||
    base === head
  )
    fail("base-untrusted", "请核对不可变基线和目标提交");
  git("merge-base", "--is-ancestor", base, head);
  const kinds = new Set();
  let parent = base;
  for (const sha of git("rev-list", "--reverse", base + ".." + head)
    .trim()
    .split("\n")) {
    if (git("show", "-s", "--format=%P", sha).trim() !== parent)
      fail("base-untrusted", "须线性快进");
    const kind = diff(parent, sha);
    if (kind) kinds.add(kind);
    parent = sha;
  }
  if (parent !== head) fail("base-untrusted", "历史不完整");
  if (kinds.size > 1) fail("mixed-range", "请分批推送 CORE 与 NORMAL");
  requireCore(head);
  return [...kinds].join(",");
}
if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        mode: { type: "string" },
        base: { type: "string" },
        head: { type: "string" },
        local: { type: "boolean" },
      },
    });
    console.log("[gate]", values.mode, check(values) ?? "empty");
  } catch (error) {
    console.error(
      error.message.startsWith("gate/")
        ? error.message
        : "gate/base-untrusted 核对基线、参数和完整历史",
    );
    process.exitCode = 1;
  }
}
