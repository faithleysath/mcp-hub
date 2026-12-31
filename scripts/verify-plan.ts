import { execFileSync } from "node:child_process";
import map from "../.agents/skills/verify-mcp-hub/feature-map.json" with { type: "json" };

export const suites = {
  discovery: [
    "tests/unit/codemode",
    "tests/unit/prompt-localization",
    "tests/unit/phase2",
    "tests/unit/protocol",
  ],
  worker: ["tests/integration/workerd"],
  auth: [
    "tests/integration/identity",
    "tests/integration/oauth",
    "tests/unit/oauth",
    "tests/unit/http",
    "tests/unit/protocol",
    "web/client/ui.test.ts",
  ],
  accounts: [
    "tests/integration/netease-accounts",
    "tests/unit/netease-foundation",
    "tests/unit/app-provider",
    "tests/unit/app-account-page",
    "tests/integration/tomato-accounts",
    "tests/unit/tomato-vault-qr",
  ],
  business: [
    "tests/unit/netease-foundation",
    "tests/unit/netease-music",
    "tests/integration/netease-accounts",
    "tests/unit/codemode",
    "tests/integration/tomato-accounts",
    "tests/integration/tomato-capabilities",
    "tests/integration/tomato-handlers",
    "tests/integration/tomato-library",
    "tests/integration/tomato-upstream-contract",
    "tests/unit/tomato-delivery-regressions",
    "tests/unit/tomato-do",
    "tests/unit/tomato-expansion",
    "tests/unit/tomato-golden-parsers",
    "tests/unit/tomato-model",
    "tests/unit/tomato-protocol",
    "tests/unit/tomato-vault-qr",
    "tests/unit/d1",
    "tests/unit/migrations",
  ],
  files: [
    "tests/unit/netease-music",
    "tests/unit/codemode",
    "tests/unit/files",
    "tests/unit/fetch-file",
    "tests/unit/http",
    "tests/unit/status",
    "tests/smoke",
  ],
  portal: [
    "web/client",
    "tests/unit/assets",
    "tests/unit/jsx",
    "tests/unit/style-lint",
    "tests/unit/app-account-page",
  ],
};
export const toolingPattern =
  /^(service-manifests\.ts$|scripts\/|\.agents\/|\.github\/|\.githooks\/|package|(?:web\/)?tsconfig|AGENTS\.md|gateway\/(env\.ts|wrangler\.jsonc)|tests\/(?:gates\/|verify|lint|agents|guardrails|prompt-review))/;
export const features = map.map((f) => {
  if (
    !/^[a-z]+(?:-[a-z]+)+$/.test(f.id) ||
    !f.paths.length ||
    !f.checks.length ||
    !f.checks.every((k) => Object.hasOwn(suites, k))
  )
    throw Error("Invalid feature map");
  return { ...f, checks: f.checks as (keyof typeof suites)[] };
});
export function changedPaths(cwd = ".") {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .split("\0")
      .filter(Boolean);
  try {
    // Separate diffs retain staged changes undone in the worktree. Renames become D + A.
    const diff = ["diff", "--no-renames", "--name-only", "-z"];
    return [
      ...new Set([
        ...git(...diff, "--cached", "HEAD", "--"),
        ...git(...diff, "--"),
        ...git("ls-files", "--others", "--exclude-standard", "-z"),
      ]),
    ];
  } catch {
    return null;
  }
}
export function select(ids: string[], paths?: string[] | null) {
  if (ids.some((id) => !features.some((f) => f.id === id)))
    throw Error("Unknown feature");
  const reasons = new Set<string>();
  if (paths === null) reasons.add("baseline unavailable");
  if (paths?.length === 0) reasons.add("empty diff");
  if (paths === undefined && !ids.length) reasons.add("default");
  const hits = new Map(features.map((f) => [f.id, new Set<string>()]));
  for (const file of paths ?? []) {
    let matched = false;
    for (const f of features)
      for (const path of f.paths) {
        if (path.endsWith("/") ? file.startsWith(path) : file === path) {
          hits.get(f.id)?.add(path);
          matched = true;
        }
      }
    if (toolingPattern.test(file))
      reasons.add("tooling or shared configuration");
    else if (!matched) reasons.add("unmapped path");
  }
  if ([...hits.values()].filter((s) => s.size).length > 1)
    reasons.add("multiple risk domains");
  const full = reasons.size > 0;
  const journeys = features.map((f) => ({
    id: f.id,
    paths: [...(hits.get(f.id) ?? [])],
    requested: ids.includes(f.id),
    selected: full || ids.includes(f.id) || !!hits.get(f.id)?.size,
  }));
  const selected = features.filter((f) =>
    journeys.some((j) => j.id === f.id && j.selected),
  );
  const checks = [...new Set(selected.flatMap((f) => f.checks))];
  if (!checks.length) throw Error("Empty plan");
  const filters = [...new Set(checks.flatMap((k) => suites[k]))];
  const tasks = [
    ...(full || checks.includes("portal") ? [["run", "build"]] : []),
    ["run", "lint"],
    ["run", "typecheck"],
    ["run", "catalog:check"],
    full ? ["test"] : ["test", "--", ...filters],
    ...(full ? [["run", "dry"]] : []),
  ];
  const uncovered = journeys.filter((j) => !j.selected).map((j) => j.id);
  if (!full)
    uncovered.push(
      "unfiltered tests",
      ...(checks.includes("portal") ? [] : ["build"]),
      "dry",
    );
  return { full, reasons: [...reasons], journeys, checks, tasks, uncovered };
}
export type Plan = ReturnType<typeof select>;
