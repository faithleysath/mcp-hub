import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { databases } from "../gateway/env.ts";
import type { RuleId } from "./rules.ts";

const path = "gateway/wrangler.jsonc";
type Target = {
  binding: string;
  database_name: string;
  database_id: string;
  migrations_dir: string;
  migrations_table?: string;
};
type Config = { d1_databases: Target[]; migrations: unknown[] };
type Registry = Record<string, readonly [string, string]>;
export class MigrationError extends Error {
  constructor(
    readonly rule: RuleId & ("d1/registration" | "migration/append-only"),
    readonly pointer: string,
    reason: string,
  ) {
    super(reason);
  }
}
function invalid(reason: string): never {
  throw new MigrationError("d1/registration", "#/d1_databases", reason);
}
function history(reason: string, pointer = "#/d1_databases"): never {
  throw new MigrationError("migration/append-only", pointer, reason);
}
export function registered(rows: Target[], expected?: Registry) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    (expected && rows.length !== Object.keys(expected).length)
  )
    invalid("绑定集合与 gateway/env.ts 不一致");
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      !row ||
      typeof row.binding !== "string" ||
      !/^[A-Z][A-Z0-9_]*$/.test(row.binding) ||
      typeof row.migrations_dir !== "string" ||
      !/^[-\w]+(?:\/[-\w]+)*$/.test(row.migrations_dir)
    )
      invalid("绑定或目录非法");
    for (const field of [
      "binding",
      "database_name",
      "database_id",
      "migrations_dir",
    ] as const) {
      const value = row[field];
      const id = field + ":" + value;
      if (typeof value !== "string" || !value.trim() || seen.has(id))
        invalid(field + " 缺失或重复");
      seen.add(id);
    }
    if (
      expected &&
      !isDeepStrictEqual(expected[row.binding], [
        row.database_name,
        row.migrations_dir,
      ])
    )
      invalid(row.binding + " 与网关目标不一致");
  }
}
function git(...args: string[]) {
  return execFileSync("git", args, { stdio: ["ignore", "pipe", "pipe"] });
}
export function snapshot(config: Config, base?: string, expected?: Registry) {
  registered(config.d1_databases, expected);
  if (!Array.isArray(config.migrations)) history("缺 DO 历史", "#/migrations");
  const targets = config.d1_databases.map((row) => {
    const dir = "gateway/" + row.migrations_dir;
    try {
      if (!base && realpathSync(dir) !== realpathSync(".") + "/" + dir)
        invalid("迁移目录不能经符号链接跳转");
      const names = (
        base
          ? git("ls-tree", "-z", "--name-only", base + ":" + dir)
              .toString()
              .split("\0")
          : readdirSync(dir)
      )
        .filter((n) => n.endsWith(".sql"))
        .sort();
      if (!names.length) invalid("缺 SQL 文件");
      if (
        !isDeepStrictEqual(
          names,
          names.toSorted(
            (a, b) => Number(a.split("_")[0]) - Number(b.split("_")[0]),
          ),
        ) ||
        new Set(names.map((n) => Number(n.split("_")[0]))).size !== names.length
      )
        invalid("SQL 序号重复或排序不一致");
      const files = names.map((name) => {
        const p = dir + "/" + name;
        if (
          !/^\d+_[\w.-]+\.sql$/.test(name) ||
          (!base && !lstatSync(p).isFile())
        )
          invalid("SQL 文件名或类型非法");
        return {
          name,
          sql: base ? git("show", base + ":" + p) : readFileSync(p),
        };
      });
      return { ...row, files };
    } catch (e) {
      if (e instanceof MigrationError) throw e;
      invalid(row.binding + " 无法读取迁移目录或文件");
    }
  });
  return { targets, doHistory: config.migrations };
}
export function current() {
  let config: Config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    invalid("Wrangler 配置不可读或 JSON 非法");
  }
  return snapshot(config, undefined, databases);
}
type Snapshot = ReturnType<typeof snapshot>;
export function plan(now: Snapshot, old: Snapshot) {
  if (
    !isDeepStrictEqual(
      now.doHistory.slice(0, old.doHistory.length),
      old.doHistory,
    )
  )
    history("DO 历史前缀改变", "#/migrations");
  for (const { files, ...before } of old.targets) {
    const target = now.targets.find((t) => t.binding === before.binding);
    if (
      !target ||
      (
        [
          "database_name",
          "database_id",
          "migrations_dir",
          "migrations_table",
        ] as const
      ).some((k) => before[k] !== target[k])
    )
      invalid(before.binding + " 既有目标改变");
    if (!isDeepStrictEqual(target.files.slice(0, files.length), files))
      history(before.binding + " 既有 SQL 内容或顺序改变");
  }
  return now.targets.map(({ binding, files }) => ({
    binding,
    added: files
      .slice(old.targets.find((t) => t.binding === binding)?.files.length ?? 0)
      .map((f) => f.name),
  }));
}
export function migrationPlan(
  ref = process.env.MIGRATION_BASE ?? (process.env.CI ? "" : "HEAD"),
) {
  const now = current();
  try {
    if (
      (ref !== "HEAD" && !/^[a-f0-9]{40}$/.test(ref)) ||
      (process.env.CI && ref === "HEAD")
    )
      history("缺可信 Git 基线");
    const base = git("rev-parse", "--verify", ref + "^{commit}")
      .toString()
      .trim();
    return plan(
      now,
      snapshot(JSON.parse(git("show", base + ":" + path).toString()), base),
    );
  } catch (e) {
    if (e instanceof MigrationError) throw e;
    history("无法读取 Git 基线");
  }
}
export function apply(
  rows: ReturnType<typeof plan>,
  run: (args: string[]) => void = (args: string[]) =>
    execFileSync("./node_modules/.bin/wrangler", args, { stdio: "inherit" }),
) {
  // Recheck pending migrations even after an interrupted deployment.
  for (const { binding } of rows) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(binding)) invalid("非法绑定");
    console.log("D1 pending migrations", binding);
    run(["d1", "migrations", "apply", binding, "--remote", "--config", path]);
  }
}
if (import.meta.main) {
  const rows = migrationPlan();
  console.log(JSON.stringify(rows));
  if (process.argv.includes("--apply")) apply(rows);
}
