import { parseArgs } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { changedPaths, select } from "./verify-plan.ts";

function verify() {
  const { values } = parseArgs({
    options: {
      changed: { type: "boolean" },
      feature: { type: "string", multiple: true },
      plan: { type: "boolean" },
    },
  });
  const plan = select(
    values.feature?.flatMap((v) => v.split(",")) ?? [],
    values.changed ? changedPaths() : undefined,
  );
  if (values.plan) {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }
  const scratch = mkdtempSync(join(tmpdir(), "mcp-verify-"));
  try {
    let built = false;
    for (const args of plan.tasks) {
      if (args[0] === "run" && args[1] === "build") built = true;
      const result = spawnSync("npm", args, {
        stdio: "inherit",
        env: { ...process.env, VERIFY_BUILD_DIR: built ? scratch : "" },
      });
      if (result.status !== 0) return result.status ?? 1;
    }
    return 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
try {
  process.exitCode = verify();
} catch {
  console.error(
    "Cannot plan verification. Check --changed, --feature <id> and --plan.",
  );
  process.exitCode = 1;
}
