import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { services } from "../shared/services";
import tools from "../catalog/tools.json";
import { scripts } from "../package.json";

type StaleRule = { term: string; whenMissing?: string; reason: string };
export type AgentsLintContext = {
  exists: (path: string) => boolean;
  isIgnored?: (path: string) => boolean;
  npmScripts: ReadonlySet<string>;
  envNames: ReadonlySet<string>;
  roots?: ReadonlySet<string>;
  staleRules?: readonly StaleRule[];
};

export const localized = tools.filter((t) =>
  /\p{Script=Han}/u.test(t.title + t.description),
).length;
const ignored =
  /(?:^|\/)(?:\.git|node_modules|dist|build|\.wrangler|\.env[^/]*|\.dev\.vars[^/]*)(?:\/|$)|\.(?:log|local)$/;

export function agentsContext() {
  const config = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
  const envNames = new Set<string>([
    ...Object.keys(config.vars ?? {}),
    config.assets.binding,
    ...[...config.r2_buckets, ...config.d1_databases].map((b) => b.binding),
    ...[...config.durable_objects.bindings, ...config.ratelimits].map(
      (b) => b.name,
    ),
  ]);
  for (const file of readdirSync("gateway", {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!file.endsWith(".ts") || ignored.test(file)) continue;
    const source = readFileSync(`gateway/${file}`, "utf8");
    if (file === "env.ts")
      for (const match of source.matchAll(/^\s*([A-Z][A-Z0-9_]+)\??:/gm))
        if (match[1]) envNames.add(match[1]);
    for (const match of source.matchAll(/\benv\.([A-Z][A-Z0-9_]+)\b/g))
      if (match[1]) envNames.add(match[1]);
  }
  const staleRules: StaleRule[] = [];
  for (const [path, ...terms] of [
    ["shared/models.ts", "list_models"],
    ["gateway/features/ai.ts", "ElevenLabs"],
    ["gateway/adapters/hk-media.ts", "香港源站"],
    ["gateway/policy/ai.ts", "AI.run"],
  ] as const)
    for (const term of [path, ...terms])
      staleRules.push({ term, whenMissing: path, reason: `缺少 ${path}` });
  if (localized)
    staleRules.push({
      term: "全英文机器契约",
      reason: "目录包含中文标题或描述",
    });
  if (services.some((s) => s.slug === "tomato-novel" && s.kind === "inline"))
    staleRules.push({ term: "番茄 Worker", reason: "番茄为 inline" });
  return {
    exists: existsSync,
    isIgnored: (path: string) => ignored.test(path),
    roots: new Set(
      readdirSync(".", { withFileTypes: true })
        .filter((e) => e.isDirectory() && !ignored.test(e.name))
        .map((e) => e.name)
        .sort(),
    ),
    npmScripts: new Set(Object.keys(scripts)),
    envNames,
    staleRules,
    migrationTags: config.migrations.map(
      (m: { tag: string }) => m.tag,
    ) as string[],
  };
}

function checkPath(token: string, ctx: AgentsLintContext) {
  const path = token.replace(/#L\d+(?:-L\d+)?$/, "").replace(/^\.\//, "");
  if (/^(?:https?:\/\/|mailto:|\/|\.env$)|[<>{}*\s]|\.\.\.|:slug/.test(path))
    return;
  if (path.split("/").includes("..") || ctx.isIgnored?.(path)) return path;
  if (
    (ctx.roots?.has(path.split("/")[0] ?? "") ||
      /^.+\/.*\.(?:tsx?|m?js|jsonc?|sql|css|md|ya?ml|sh)$/.test(path) ||
      /^(?:AGENTS\.md|README\.md|package\.json|tsconfig\.json|LICENSE)$/.test(
        path,
      ) ||
      (path.endsWith("/") && path !== "tomato/")) &&
    !ctx.exists(path)
  )
    return path;
}

const counts =
  /\d+\s*个?\s*(?:只读|写)?工具|\b(?:netease-music|bilibili|files|tomato-novel|ai)\s+\d+\b|最终\s*\d+\s*张?表|\d+\s*条上游接口/;
export function lintAgentsDoc(src: string, ctx: AgentsLintContext): string[] {
  const errors: string[] = [];
  const lines = src.replace(/\r?\n$/, "").split(/\r?\n/);
  if (
    lines.length > 100 ||
    lines.filter((l) => l.trim()).length > 85 ||
    [...src].length > 3500 ||
    Buffer.byteLength(src) > 8192
  )
    errors.push("agents-budget: 超过 100 行、85 非空行、3500 码点或 8192 字节");
  const sections: string[] = [];
  let titles = 0,
    level = 0;
  let fence: { marker: string; shell: boolean } | undefined;
  const stale = (ctx.staleRules ?? []).filter(
    (r) => !r.whenMissing || !ctx.exists(r.whenMissing),
  );
  for (const [i, line] of lines.entries()) {
    const fail = (rule: string, detail: string) =>
      errors.push(`agents-${rule}:${i + 1}: ${detail}`);
    for (const [, name = ""] of line.matchAll(/\bnpm\s+run\s+([\w:-]+)/g))
      if (!ctx.npmScripts.has(name)) fail("npm-script", name);
    if (/(?:^|[\s`'"(（])(?:\/(?:Users|home)\/|[A-Za-z]:\\)/.test(line))
      fail("no-local-path", "禁止本机路径");
    if (counts.test(line)) fail("no-volatile-counts", "从目录或迁移读取计数");
    for (const r of stale)
      if (line.includes(r.term)) fail("stale-terms", `${r.term}：${r.reason}`);
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (
        marker?.[1] &&
        marker[1].startsWith(fence.marker) &&
        !(marker[2] ?? "").trim()
      ) {
        fence = undefined;
        continue;
      }
      if (!fence.shell) continue;
    } else {
      if (/\t| $|^\s*[-*+]\s+[-*+]\s+/.test(line))
        fail("markdown", "检查 Tab、尾空格或重复列表符");
      if (marker?.[1]) {
        fence = {
          marker: marker[1],
          shell: /^(?:bash|sh|shell)\b/.test((marker[2] ?? "").trim()),
        };
        continue;
      }
      const limit = /^\s*\|/.test(line) ? 260 : 220;
      if ([...line.replace(/\]\([^)]*\)/g, "]")].length > limit)
        fail("line-length", `超过 ${limit} 码点`);
      const heading = line.match(/^(#{1,6})\s+(.+)/);
      if (heading?.[1] && heading[2]) {
        if (heading[1].length > level + 1) fail("markdown", "标题跳级");
        level = heading[1].length;
        if (level === 1) titles++;
        if (level === 2) sections.push(heading[2]);
      }
    }
    for (const [, token = ""] of line.matchAll(/`([^`]+)`/g)) {
      const missing = checkPath(token, ctx);
      if (missing) fail("path-exists", missing);
      if (
        ((token.length >= 4 && /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(token)) ||
          (/secret|绑定|身份|环境变量/i.test(line) &&
            /^[A-Z][A-Z0-9]{3,}$/.test(token) &&
            !/^(JSON|HTML|HTTP|HEAD|POST|DELETE|CSRF|CORS|ASCII|FTS5|PATCH|HTTPS|OPTIONS|UTF8|HMAC|UUID)$/.test(
              token,
            ))) &&
        !ctx.envNames.has(token)
      )
        fail("env-exists", token);
    }
  }
  if (fence) errors.push("agents-markdown: 围栏未闭合");
  const topics = [/红线|边界/, /真相源|目录|结构/, /约定|契约/, /命令|验证/];
  if (
    titles !== 1 ||
    sections.length !== 4 ||
    topics.some((t) => sections.filter((s) => t.test(s)).length !== 1) ||
    sections.some((s) => !topics.some((t) => t.test(s)))
  )
    errors.push(
      "agents-sections: 需一个主标题和四个不重复的核心章节（红线、真相源、约定、验证）",
    );
  return errors;
}

export function stagedAgents() {
  const src = execFileSync("git", ["show", ":AGENTS.md"], { encoding: "utf8" });
  if (src !== readFileSync("AGENTS.md", "utf8"))
    throw Error("请先对齐 AGENTS.md 工作区与暂存区。");
  return src;
}
if (import.meta.main) {
  const errors = lintAgentsDoc(
    process.argv.includes("--staged")
      ? stagedAgents()
      : readFileSync("AGENTS.md", "utf8"),
    agentsContext(),
  );
  if (errors.length) throw Error(errors.join("\n"));
  console.log("[agents-lint] PASS");
}
