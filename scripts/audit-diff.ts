import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { API } from "typescript/sync";
import { isCallExpression, type Node } from "typescript/ast";
import { classify } from "./gate-policy.mjs";

const [mode, range, extra] = process.argv.slice(2);
const staged = mode === "--staged" && range === undefined;
if (
  !staged &&
  (mode !== "--range" ||
    extra !== undefined ||
    !range ||
    !/^[\w][\w./~^-]*\.\.[\w][\w./~^-]*$/.test(range) ||
    range.includes("...") ||
    range.split("..").length !== 2)
)
  throw Error("audit-diff --staged | --range <base>..<head>");
const git = (...args: string[]) =>
  execFileSync("git", ["--no-replace-objects", ...args], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
  });
const rows = git(
  "diff",
  "--raw",
  "--no-abbrev",
  "--no-renames",
  "--no-ext-diff",
  "-z",
  ...(staged ? ["--cached", "HEAD"] : [range!]),
  "--",
).split("\0");
const sensitive: string[] = [];
let files = 0,
  cases = 0;
const api = new API();
function count(path: string, blob: string) {
  if (/^0+$/.test(blob)) return 0;
  using lease = api.createSourceFile(path, git("cat-file", "blob", blob));
  let total = 0;
  function visit(node: Node) {
    if (
      isCallExpression(node) &&
      /^(it|test)(?:\.\w+)*$/.test(node.expression.getText(lease.sourceFile))
    )
      total++;
    node.forEachChild(visit);
  }
  visit(lease.sourceFile);
  return total;
}
try {
  for (let i = 0; i < rows.length - 1; i += 2) {
    const path = rows[i + 1]!;
    if (
      classify(path) === "CORE" ||
      /^gateway\/(?:oauth\/|(?:account\/identity\.ts|download\.ts|wrangler\.jsonc)$)/.test(
        path,
      )
    )
      sensitive.push(JSON.stringify(path).replaceAll("`", "\\u0060"));
    if (!/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
    const [, , before, after, status] = rows[i]!.split(" ");
    files += status === "A" ? 1 : status === "D" ? -1 : 0;
    cases += count(path, after!) - count(path, before!);
  }
} finally {
  api.close();
}
const delta = (n: number) => (n < 0 ? `⚠️ ${n}` : `+${n}`);
const report = `## 敏感安全面 ${sensitive.length ? "⚠️" : "无"}\n${sensitive.map((p) => "- `" + p + "`\n").join("")}\n测试文件 ${delta(files)} · 用例声明 ${delta(cases)}（参数化按声明计）\n`;
process.stdout.write(report);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
