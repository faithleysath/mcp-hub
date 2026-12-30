import { parseArgs } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { changedPaths, select } from "./verify-plan.ts";
import { cards, report } from "./verify-report.ts";

function verify() {
  const { values } = parseArgs({
    options: {
      changed: { type: "boolean" },
      feature: { type: "string", multiple: true },
      plan: { type: "boolean" },
      report: { type: "string" },
    },
  });
  const plan = select(
    values.feature?.flatMap((v) => v.split(",")) ?? [],
    values.changed ? changedPaths() : undefined,
  );
  if (values.plan) console.log(JSON.stringify(plan, null, 2));
  const prefix = values.report ?? process.env.VERIFY_REPORT;
  const scratch = mkdtempSync(join(tmpdir(), "mcp-verify-"));
  const capture = join(scratch, "discovery.json");
  const exits: number[] = [];
  let code = 0;
  let built = false;
  try {
    if (!values.plan)
      for (const args of plan.tasks) {
        const isBuild = args[0] === "run" && args[1] === "build";
        const result = spawnSync("npm", args, {
          stdio: "inherit",
          env: {
            ...process.env,
            VERIFY_CAPTURE: prefix && args[0] === "test" ? capture : "",
            VERIFY_BUILD_DIR: isBuild || built ? scratch : "",
          },
        });
        code = result.status ?? 1;
        exits.push(code);
        if (code) break;
        if (isBuild) built = true;
      }
    if (prefix)
      try {
        const data = cards(plan, exits, capture);
        if (data.验证.status === "failed") code ||= 1;
        if (data.发现.status === "failed")
          console.error("Missing or invalid discovery capture");
        report(prefix, data, process.env.GITHUB_STEP_SUMMARY);
      } catch {
        console.error("Verification report incomplete");
        code ||= 1;
      }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return code;
}
try {
  process.exitCode = verify();
} catch {
  console.error(
    "Cannot plan verification. Check --changed, --feature <id>, --plan and --report <prefix>.",
  );
  process.exitCode = 1;
}
