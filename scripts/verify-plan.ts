import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { URL } from "node:url";

const codeMode = [
  "tests/unit/codemode.test.ts",
  "tests/unit/codemode-eval.test.ts",
  "tests/unit/codemode-model.test.ts",
];
export const suites = {
  discovery: [
    "tests/unit/discovery-contracts",
    ...codeMode,
    "tests/unit/prompt-localization",
    "tests/unit/phase2",
    "tests/unit/protocol",
    "tests/unit/catalog",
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
    "tests/integration/netease-workerd",
    "tests/integration/netease-accounts",
    "tests/unit/netease-foundation",
    "tests/unit/app-provider",
    "tests/unit/app-account-page",
    "tests/integration/tomato-accounts",
    "tests/unit/tomato-vault-qr",
  ],
  netease: [
    "tests/unit/alt-tooling",
    "tests/unit/openapi-export",
    "tests/unit/fixture-hygiene",
    "tests/unit/migrations",
    "tests/integration/netease-workerd",
    "tests/unit/netease-foundation",
    "tests/unit/netease-music",
    "tests/unit/netease-cache-epoch-model",
    "tests/integration/netease-accounts",
    ...codeMode,
  ],
  tomato: [
    "tests/unit/alt-tooling",
    "tests/unit/openapi-export",
    "tests/unit/fixture-hygiene",
    ...codeMode,
    "tests/integration/tomato-accounts",
    "tests/integration/tomato-capabilities",
    "tests/integration/tomato-handlers",
    "tests/integration/tomato-scale",
    "tests/integration/tomato-library",
    "tests/integration/tomato-upstream-contract",
    "tests/unit/tomato-delivery-regressions",
    "tests/unit/tomato-do",
    "tests/unit/tomato-do-model",
    "tests/unit/tomato-cache-epoch-model",
    "tests/unit/tomato-expansion",
    "tests/unit/tomato-golden-parsers",
    "tests/unit/tomato-model",
    "tests/unit/tomato-protocol",
    "tests/unit/tomato-vault-qr",
  ],
  observability: [
    "tests/unit/andon",
    "tests/unit/tool-effects",
    "tests/unit/d1",
    "tests/unit/migrations",
  ],
  files: [
    "tests/unit/tool-effects",
    "tests/unit/netease-music",
    ...codeMode,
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
    "tests/unit/app-account-page",
  ],
};
const toolingPattern =
  /^(service-manifests\.ts$|scripts\/|\.agents\/|\.github\/|\.githooks\/|package|(?:web\/)?tsconfig|AGENTS\.md|gateway\/(env\.ts|wrangler\.jsonc)|tests\/(?:gates\/|verify|security-lint))/;
type Feature = {
  id: string;
  paths: string[];
  checks: string[];
  bySuite?: Record<string, string[]>;
};
function readFeatures(): Feature[] {
  try {
    const file = new URL(
      "../.agents/skills/verify-mcp-hub/feature-map.json",
      import.meta.url,
    );
    const rows: Feature[] = JSON.parse(readFileSync(file, "utf8"));
    if (
      rows.every(
        (f) =>
          typeof f.id === "string" &&
          Array.isArray(f.paths) &&
          f.paths.every((p) => typeof p === "string") &&
          Array.isArray(f.checks) &&
          Object.entries(f.bySuite ?? {}).every(
            ([suite, paths]) =>
              f.checks.includes(suite) &&
              Array.isArray(paths) &&
              paths.every((p) => typeof p === "string"),
          ),
      )
    )
      return rows;
  } catch {
    // A missing or unreadable map cannot safely narrow the test run.
  }
  return [];
}
export const mapping = readFeatures();
const isSuite = (name: string): name is keyof typeof suites =>
  Object.hasOwn(suites, name);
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
export function select(
  ids: string[],
  paths?: string[] | null,
  features = mapping,
) {
  if (features.length && ids.some((id) => !features.some((f) => f.id === id)))
    throw Error("Unknown feature");
  const reasons = new Set<string>();
  if (!features.length) reasons.add("missing mapping");
  if (paths === null) reasons.add("baseline unavailable");
  if (paths?.length === 0) reasons.add("empty diff");
  if (paths === undefined && !ids.length) reasons.add("default");
  const hits = new Map(features.map((f) => [f.id, new Set<string>()]));
  for (const file of paths ?? []) {
    let matched = false;
    for (const f of features)
      for (const path of [
        ...f.paths,
        ...Object.values(f.bySuite ?? {}).flat(),
      ]) {
        if (path.endsWith("/") ? file.startsWith(path) : file === path) {
          hits.get(f.id)?.add(path);
          matched = true;
        }
      }
    if (
      toolingPattern.test(file) ||
      /^(tests\/(support\/|unit\/db\.ts|migrations\.ts|integration\/harness\.ts)|shared\/d1\.ts)/.test(
        file,
      )
    )
      reasons.add("tooling or shared configuration");
    else if (!matched) reasons.add("unmapped path");
  }
  if ([...hits.values()].filter((s) => s.size).length > 1)
    reasons.add("multiple risk domains");
  if (
    features.some(
      (f) => !f.paths.length || !f.checks.length || !f.checks.every(isSuite),
    )
  )
    reasons.add("incomplete mapping");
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
  const checks = [
    ...new Set(
      selected.flatMap((f) => {
        const matched = hits.get(f.id)!;
        if (
          full ||
          ids.includes(f.id) ||
          !f.bySuite ||
          f.paths.some((p) => matched.has(p))
        )
          return f.checks;
        const groups = Object.entries(f.bySuite)
          .filter(([, paths]) => paths.some((p) => matched.has(p)))
          .map(([suite]) => suite);
        return groups.length === 1 ? groups : f.checks;
      }),
    ),
  ];
  const filters = [
    ...new Set(checks.filter(isSuite).flatMap((k) => suites[k])),
  ];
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
