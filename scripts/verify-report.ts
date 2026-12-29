import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  appendFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { migrationPlan } from "./migrations.ts";
import { features, type Plan } from "./verify-plan.ts";

function optional<T>(read: () => T) {
  try {
    return read();
  } catch {
    return "unavailable" as const;
  }
}
function git(...args: string[]) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
const base = process.env.MIGRATION_BASE ?? "HEAD";
function prior(path: string) {
  if (base !== "HEAD" && !/^[a-f0-9]{40}$/.test(base)) throw Error();
  return git("show", base + ":" + path);
}
const fields = [
  "title",
  "description",
  "annotations",
  "inputSchema",
  "outputSchema",
] as const;
type Tool = { id: string } & Partial<Record<(typeof fields)[number], unknown>>;
export function contractDiff(before: Tool[], now: Tool[]) {
  const old = new Map(before.map((t) => [t.id, t]));
  const changes = [];
  for (const t of now) {
    const from = old.get(t.id);
    old.delete(t.id);
    const changed = fields.filter(
      (key) => !isDeepStrictEqual(from?.[key], t[key]),
    );
    if (!from || changed.length)
      changes.push({
        id: t.id,
        action: from ? "modified" : "added",
        fields: changed,
      });
  }
  for (const id of old.keys())
    changes.push({ id, action: "removed", fields: [] });
  return changes.map(({ id, action, fields }) => ({
    tool: /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/.test(id) ? id : "redacted",
    action,
    fields,
  }));
}
const bytes = z.number().int().nonnegative();
export function discovery(raw: unknown) {
  const { pages, ...proof } = z
    .object({
      limit: z.number().int().positive(),
      resourceMismatch: z.literal(401),
      direct: z.literal(200),
      runCode: z.literal(200),
      echoMatch: z.literal(true),
      disposed: z.literal(true),
      cursor: z.literal("passed"),
      pages: z
        .array(
          z.object({
            pageBytes: bytes,
            wireBytes: bytes,
            remainingBytes: bytes,
          }),
        )
        .min(1),
    })
    .parse(raw);
  return {
    protocol: "2025-11-25",
    scope: "root",
    ...proof,
    pages: pages.length,
    first: pages[0],
    pageBytes: Math.max(...pages.map((p) => p.pageBytes)),
    wireBytes: Math.max(...pages.map((p) => p.wireBytes)),
    remainingBytes: Math.min(...pages.map((p) => p.remainingBytes)),
  };
}
export function cards(plan: Plan, exits: number[], capture: string) {
  const testExit = exits[plan.tasks.findIndex((args) => args[0] === "test")];
  const required = testExit !== undefined && plan.checks.includes("worker");
  const current = required
    ? optional(() => discovery(JSON.parse(readFileSync(capture, "utf8"))))
    : "unavailable";
  const missing = required && current === "unavailable";
  const status =
    missing || exits.some((n) => n !== 0)
      ? "failed"
      : exits.length === plan.tasks.length
        ? "passed"
        : "not-run";
  const changed = (path: string) =>
    optional(() => prior(path) !== readFileSync(path, "utf8"));
  const tools = optional(
    () => JSON.parse(readFileSync("catalog/tools.json", "utf8")) as Tool[],
  );
  return {
    契约: {
      tools: typeof tools === "string" ? tools : tools.length,
      changes: optional(() => {
        if (typeof tools === "string") throw Error();
        return contractDiff(JSON.parse(prior("catalog/tools.json")), tools);
      }),
      metadataChanged: changed("catalog/meta.json"),
      rootPromptsChanged: changed("gateway/codemode/prompts.ts"),
      rootContractSourceChanged: changed("gateway/codemode/index.ts"),
    },
    发现: {
      baseline: "unavailable",
      status: !required ? "not-run" : missing ? "failed" : "passed",
      current,
    },
    验证: {
      version: 1,
      head: optional(() => git("rev-parse", "--verify", "HEAD").trim()),
      node: process.version,
      status,
      full: plan.full,
      reasons: plan.reasons,
      checks: plan.checks,
      features: plan.journeys.map(({ id, paths, requested, selected }) => ({
        id,
        paths,
        requested,
        status:
          !selected || testExit === undefined
            ? "not-run"
            : missing &&
                features.some((f) => f.id === id && f.checks.includes("worker"))
              ? "failed"
              : testExit === 0
                ? "passed"
                : "suite-failed",
      })),
      tasks: plan.tasks.map((args, i) => ({
        command: ["npm", ...args].join(" "),
        exit: exits[i] ?? "not-run",
      })),
      uncovered: [
        ...plan.uncovered,
        ...(missing ? ["missing or invalid discovery capture"] : []),
        "browser visual",
        "production",
      ],
    },
    发布: {
      migrations: optional(() =>
        migrationPlan().map(({ binding, added }) => ({ binding, added })),
      ),
      apply: "not-run",
      smoke: "not-run",
      rollback: "unavailable",
    },
  };
}
export function report(
  prefix: string,
  data: ReturnType<typeof cards>,
  summary?: string,
) {
  const md = Object.entries(data)
    .map(
      ([title, card]) =>
        `## ${title}\n\n\`\`\`json\n${JSON.stringify(card, null, 2)}\n\`\`\`\n`,
    )
    .join("\n");
  mkdirSync(dirname(prefix), { recursive: true });
  writeFileSync(prefix + ".json", JSON.stringify(data, null, 2) + "\n");
  writeFileSync(prefix + ".md", md);
  if (summary) appendFileSync(summary, md);
}
