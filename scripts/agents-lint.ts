import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { services } from "../shared/services";
import { scripts } from "../package.json";
import { API } from "typescript/sync";
import * as ast from "typescript/ast";

export type AgentsLintContext = {
  exists: (path: string) => boolean;
  isIgnored?: (path: string) => boolean;
  npmScripts: ReadonlySet<string>;
  envNames: ReadonlySet<string>;
  roots?: ReadonlySet<string>;
};

const ignored =
  /(?:^|\/)(?:\.git|node_modules|dist|build|\.wrangler|\.env[^/]*|\.dev\.vars[^/]*)(?:\/|$)|\.(?:log|local)$/;

export function agentsContext(isolated = false) {
  const tracked = isolated
    ? undefined
    : new Set(
        execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
          .split("\0")
          .filter(Boolean),
      );
  const config = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
  const envNames = new Set<string>([
    ...Object.keys(config.vars ?? {}),
    config.assets.binding,
    ...[...config.r2_buckets, ...config.d1_databases].map((b) => b.binding),
    ...[...config.durable_objects.bindings, ...config.ratelimits].map(
      (b) => b.name,
    ),
  ]);
  const api = new API();
  try {
    const path = "gateway/env.ts";
    using lease = api.createSourceFile(path, readFileSync(path, "utf8"));
    for (const node of lease.sourceFile.statements) {
      if (!ast.isInterfaceDeclaration(node) || node.name.text !== "Env")
        continue;
      for (const member of node.members)
        if (
          ast.isPropertySignatureDeclaration(member) &&
          ast.isIdentifier(member.name)
        )
          envNames.add(member.name.text);
    }
  } finally {
    api.close();
  }
  return {
    exists: (path: string) =>
      existsSync(path) &&
      (!tracked ||
        tracked.has(path) ||
        [...tracked].some((f) => f.startsWith(path.replace(/\/$/, "") + "/"))),
    isIgnored: (path: string) => ignored.test(path),
    roots: new Set(
      readdirSync(".", { withFileTypes: true })
        .filter(
          (e) =>
            e.isDirectory() &&
            !ignored.test(e.name) &&
            (!tracked || [...tracked].some((f) => f.startsWith(e.name + "/"))),
        )
        .map((e) => e.name)
        .sort(),
    ),
    npmScripts: new Set(Object.keys(scripts)),
    envNames,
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
      path.endsWith("/")) &&
    !ctx.exists(path)
  )
    return path;
}

const slugsPattern = services
  .map((s) => s.slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");
const counts = new RegExp(
  `\\d+\\s*个?\\s*(?:只读|写)?工具|\\b(?:${slugsPattern})\\s+\\d+\\b|最终\\s*\\d+\\s*张?表|\\d+\\s*条上游接口`,
);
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
  for (const [i, line] of lines.entries()) {
    const fail = (rule: string, detail: string) =>
      errors.push(`agents-${rule}:${i + 1}: ${detail}`);
    for (const [, name = ""] of line.matchAll(/\bnpm\s+run\s+([\w:-]+)/g))
      if (!ctx.npmScripts.has(name)) fail("npm-script", name);
    if (/(?:^|[\s`'"(（])(?:\/(?:Users|home)\/|[A-Za-z]:\\)/.test(line))
      fail("no-local-path", "禁止本机路径");
    if (counts.test(line)) fail("no-volatile-counts", "从目录或迁移读取计数");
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
            !/^(JSON|HTML|HTTP|HEAD|POST|DELETE|CSRF|CORS|ASCII|FTS5|PATCH|HTTPS|OPTIONS|UTF8|HMAC|UUID|OAUTH|PKCE|YAML|TOML|MIME|CORS|GRPC|REST|WASM|TDQS|SCHEMA|REGEX)$/.test(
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

if (import.meta.main) {
  const { run } = await import("./review-inputs");
  await run(
    process.argv.includes("--staged")
      ? { kind: "index" }
      : { kind: "worktree" },
    "agents",
    true,
  );
}
