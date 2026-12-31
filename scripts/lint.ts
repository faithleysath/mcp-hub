import { diagnostic, rules, type Diagnostic, type RuleId } from "./rules";
import { coverage } from "./coverage";
import {
  ownerViolation,
  sqlHelperPath,
  staticRules,
  suppressionExemptions,
  type SuppressionExemptionKey,
} from "./static-rules";
import { registered, migrationPlan, MigrationError } from "./migrations";
import { databases } from "../gateway/env";
import * as ast from "typescript/ast";
import { check as formatted } from "prettier";
import { API } from "typescript/sync";
import { SyntaxKind as K, type Node } from "typescript/ast";
import { dirname, join } from "node:path";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { services, type Service } from "../shared/services";
import tools from "../catalog/tools.json";
import { headers } from "../shared/security";
import { renderConsentPage, renderErrorPages } from "../web/views/render";
import { validTag, validAttribute } from "../web/jsx/types";
import { localScript } from "#jsx/jsx-runtime";
import { assets, pages } from "./build";
import { lintReadmes, readDocs } from "./readme-lint";
import { agentsContext, lintAgentsDoc } from "./agents-lint";
import { lintAllPrompts } from "./prompt-lint";
import { features, toolingPattern } from "./verify-plan";
import meta from "../catalog/meta.json";

export const policyOwners = {
  credentialVault: "gateway/policy/app-accounts.ts",
  files: "gateway/policy/files.ts",
  library: "gateway/policy/library.ts",
  cachePrefix: "gateway/adapters/",
  authError: "gateway/oauth/error.ts",
  oauthConsent: "gateway/oauth/authorize.ts",
  styleBase: "web/styles/base.css",
  styleComponents: "web/styles/components.css",
  styleCatalog: "web/styles/catalog.css",
} as const;
const mapPath = ".agents/skills/verify-mcp-hub/feature-map.json";
const defaultFs = {
  exists: existsSync,
  isDir: (path: string) => statSync(path).isDirectory(),
  hasFiles: (path: string) =>
    readdirSync(path, { recursive: true, withFileTypes: true }).some((e) =>
      e.isFile(),
    ),
  read: (path: string) => readFileSync(path, "utf8"),
};
export type ExemptionEntry = {
  label: string;
  path: string;
  requireConsumption?: boolean;
};
export function exemptionKey(label: string, path: string) {
  return `${label}:${path}`;
}
export function exemptionEntries(): ExemptionEntry[] {
  return [
    ...Object.entries(suppressionExemptions).flatMap(([key, value]) =>
      value instanceof Set
        ? [...value].map((path) => ({
            label: `static-rules.${key}`,
            path,
            requireConsumption: true,
          }))
        : [
            {
              label: `static-rules.${key}`,
              path: value,
              requireConsumption: true,
            },
          ],
    ),
    { label: "static-rules.sqlHelper", path: sqlHelperPath },
    ...Object.entries(policyOwners).map(([key, path]) => ({
      label: `lint.${key}`,
      path,
    })),
  ];
}
export function staleExemptionErrors(
  entries: readonly ExemptionEntry[] = exemptionEntries(),
  fs: {
    exists: (path: string) => boolean;
    isDir: (path: string) => boolean;
    hasFiles: (path: string) => boolean;
  } = defaultFs,
  consumed?: ReadonlySet<string>,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  for (const { label, path, requireConsumption } of entries) {
    if (path.endsWith("/")) {
      if (!fs.exists(path) || !fs.isDir(path) || !fs.hasFiles(path))
        issues.push(
          diagnostic(
            "lint/stale-exemption",
            path,
            "#/" + label,
            `豁免目录不存在或为空: ${label}`,
          ),
        );
      continue;
    }
    if (!fs.exists(path) || fs.isDir(path)) {
      issues.push(
        diagnostic(
          "lint/stale-exemption",
          path,
          "#/" + label,
          `豁免文件不存在或为目录: ${label}`,
        ),
      );
      continue;
    }
    if (
      requireConsumption &&
      consumed &&
      !consumed.has(exemptionKey(label, path))
    )
      issues.push(
        diagnostic(
          "lint/stale-exemption",
          path,
          "#/" + label,
          `豁免目标未触发对应规则抑制: ${label}`,
        ),
      );
  }
  return issues;
}
export function unusedRuleErrors(
  api: API,
  ruleIds: readonly string[],
  sources: Record<string, string>,
): Diagnostic[] {
  const referenced = new Set<string>();
  type Scope = {
    vars: Map<string, Node>;
    ruleParams: Map<string, Set<number>>;
    ruleCollections: Set<string>;
    returnIsRuleArray: boolean;
  };
  for (const [path, src] of Object.entries(sources)) {
    if (path === "scripts/rules.ts") continue;
    using lease = api.createSourceFile(path, src);
    const file = lease.sourceFile;
    const raw = (n: Node) => n.getText(file);
    const mentionsRuleId = (node: Node | undefined): boolean => {
      if (!node) return false;
      if (ast.isTypeReferenceNode(node) && raw(node.typeName) === "RuleId")
        return true;
      let found = false;
      node.forEachChild((child) => {
        if (!found && mentionsRuleId(child)) found = true;
      });
      return found;
    };
    const scopes: Scope[] = [
      {
        vars: new Map(),
        ruleParams: new Map([["diagnostic", new Set([0])]]),
        ruleCollections: new Set(),
        returnIsRuleArray: false,
      },
    ];
    const lookupVar = (name: string) => {
      for (let i = scopes.length - 1; i >= 0; i--) {
        const hit = scopes[i]!.vars.get(name);
        if (hit) return hit;
      }
      return undefined;
    };
    const lookupRuleParams = (name: string) => {
      for (let i = scopes.length - 1; i >= 0; i--) {
        const hit = scopes[i]!.ruleParams.get(name);
        if (hit) return hit;
      }
      return undefined;
    };
    const isRuleCollection = (name: string) => {
      for (let i = scopes.length - 1; i >= 0; i--) {
        if (scopes[i]!.ruleCollections.has(name)) return true;
      }
      return false;
    };
    const recordExpr = (node: Node | undefined, depth = 0) => {
      if (!node || depth > 5) return;
      if (ast.isStringLiteralLikeNode(node)) {
        referenced.add(node.text);
        return;
      }
      if (
        ast.isParenthesizedExpression(node) ||
        ast.isAsExpression(node) ||
        ast.isNonNullExpression(node)
      ) {
        recordExpr(node.expression, depth + 1);
        return;
      }
      if (ast.isIdentifier(node)) {
        recordExpr(lookupVar(raw(node)), depth + 1);
        return;
      }
      if (ast.isArrayLiteralExpression(node)) {
        for (const el of node.elements) recordExpr(el, depth + 1);
      }
    };
    const ruleParamIndices = (
      params: readonly ast.ParameterDeclaration[],
    ): Set<number> => {
      const indices = new Set<number>();
      params.forEach((p, idx) => {
        if (mentionsRuleId(p.type)) {
          indices.add(idx);
          if (p.initializer) recordExpr(p.initializer);
        }
      });
      return indices;
    };
    const recordCallable = (
      name: string,
      params: readonly ast.ParameterDeclaration[],
      scope: Scope,
    ) => {
      const indices = ruleParamIndices(params);
      if (indices.size) scope.ruleParams.set(name, indices);
    };
    const isFunctionLike = (n: Node) =>
      ast.isFunctionDeclaration(n) ||
      ast.isFunctionExpression(n) ||
      ast.isArrowFunction(n) ||
      ast.isMethodDeclaration(n) ||
      ast.isConstructorDeclaration(n);
    const visit = (n: Node) => {
      const scope = scopes.at(-1)!;
      if (ast.isFunctionDeclaration(n) && n.name)
        recordCallable(raw(n.name), n.parameters, scope);
      if (ast.isClassDeclaration(n) && n.name) {
        const ctor = n.members.find(ast.isConstructorDeclaration);
        if (ctor) recordCallable(raw(n.name), ctor.parameters, scope);
      }
      if (ast.isParameterDeclaration(n) && n.type) {
        if (ast.isFunctionTypeNode(n.type))
          recordCallable(raw(n.name), n.type.parameters, scope);
        else if (mentionsRuleId(n.type) && n.initializer)
          recordExpr(n.initializer);
      }
      if (ast.isVariableDeclaration(n) && ast.isIdentifier(n.name)) {
        const name = raw(n.name);
        if (n.initializer) scope.vars.set(name, n.initializer);
        if (n.type && mentionsRuleId(n.type)) {
          if (n.initializer) recordExpr(n.initializer);
          if (ast.isArrayTypeNode(n.type)) scope.ruleCollections.add(name);
        }
        if (
          n.initializer &&
          ast.isNewExpression(n.initializer) &&
          raw(n.initializer.expression) === "Set" &&
          n.initializer.typeArguments?.some(mentionsRuleId)
        )
          scope.ruleCollections.add(name);
        if (
          n.initializer &&
          (ast.isArrowFunction(n.initializer) ||
            ast.isFunctionExpression(n.initializer))
        )
          recordCallable(name, n.initializer.parameters, scope);
        if (n.initializer && ast.isObjectLiteralExpression(n.initializer)) {
          for (const prop of n.initializer.properties) {
            if (ast.isMethodDeclaration(prop))
              recordCallable(
                `${name}.${raw(prop.name)}`,
                prop.parameters,
                scope,
              );
            else if (
              ast.isPropertyAssignment(prop) &&
              (ast.isArrowFunction(prop.initializer) ||
                ast.isFunctionExpression(prop.initializer))
            )
              recordCallable(
                `${name}.${raw(prop.name)}`,
                prop.initializer.parameters,
                scope,
              );
          }
        }
      }
      if (ast.isCallExpression(n) || ast.isNewExpression(n)) {
        const args = n.arguments ?? [];
        const callee = raw(n.expression);
        const indices = lookupRuleParams(callee);
        if (indices) {
          for (const idx of indices) recordExpr(args[idx]);
        } else if (
          ast.isCallExpression(n) &&
          ast.isPropertyAccessExpression(n.expression) &&
          (raw(n.expression.name) === "add" ||
            raw(n.expression.name) === "push") &&
          isRuleCollection(raw(n.expression.expression))
        ) {
          recordExpr(args[0]);
        }
      }
      if (ast.isReturnStatement(n) && scope.returnIsRuleArray && n.expression)
        recordExpr(n.expression);
      if (isFunctionLike(n)) {
        const fn = n as ast.FunctionLikeDeclaration;
        scopes.push({
          vars: new Map(),
          ruleParams: new Map(),
          ruleCollections: new Set(),
          returnIsRuleArray:
            !ast.isConstructorDeclaration(n) && mentionsRuleId(fn.type),
        });
        n.forEachChild(visit);
        scopes.pop();
        return;
      }
      n.forEachChild(visit);
    };
    visit(file);
  }
  return ruleIds
    .filter((id) => !referenced.has(id))
    .map((id) =>
      diagnostic(
        "rules/unused",
        "scripts/rules.ts",
        "#/" + id,
        `未引用规则: ${id}`,
      ),
    );
}
export function collectTestFiles(
  roots = [
    "tests",
    "web",
    "gateway",
    "servers",
    "shared",
    "catalog",
    "scripts",
  ],
) {
  const files: string[] = [];
  for (const dir of roots) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (
        /\.test\.tsx?$/.test(file) &&
        !file.includes("node_modules/") &&
        !file.includes(".wrangler/")
      )
        files.push(join(dir, file).split("\\").join("/"));
    }
  }
  return files.sort();
}
export function featureMapErrors(
  entries: readonly { id: string; paths: readonly string[] }[],
  testFiles: readonly string[],
  fs: {
    exists: (path: string) => boolean;
    isDir: (path: string) => boolean;
    hasFiles: (path: string) => boolean;
  } = defaultFs,
  tooling: RegExp = toolingPattern,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const flat = entries.flatMap((f) =>
    f.paths.map((path) => ({ id: f.id, path })),
  );
  for (const { id, path } of flat) {
    const pointer = `#/${id}/${path}`;
    if (
      !path ||
      path.startsWith("/") ||
      path.startsWith("./") ||
      path.split("/").includes("..") ||
      /[*?]/.test(path)
    ) {
      issues.push(
        diagnostic(
          "feature-map/dead-path",
          mapPath,
          pointer,
          `不支持的路径模式: ${path}`,
        ),
      );
      continue;
    }
    if (path.endsWith("/")) {
      if (!fs.exists(path) || !fs.isDir(path) || !fs.hasFiles(path))
        issues.push(
          diagnostic(
            "feature-map/dead-path",
            mapPath,
            pointer,
            `目录不存在或为空: ${path}`,
          ),
        );
    } else if (!fs.exists(path) || fs.isDir(path)) {
      issues.push(
        diagnostic(
          "feature-map/dead-path",
          mapPath,
          pointer,
          `文件不存在或应以 / 结尾: ${path}`,
        ),
      );
    }
  }
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      const a = flat[i]!;
      const b = flat[j]!;
      if (a.path === b.path) {
        issues.push(
          diagnostic(
            "feature-map/prefix-overlap",
            mapPath,
            `#/${a.id}:${b.id}/${a.path}`,
            `重复映射路径: ${a.path}`,
          ),
        );
        continue;
      }
      const [outer, inner] =
        a.path.endsWith("/") && b.path.startsWith(a.path)
          ? [a, b]
          : b.path.endsWith("/") && a.path.startsWith(b.path)
            ? [b, a]
            : [undefined, undefined];
      if (!outer || !inner) continue;
      // Service manifests declare discovery metadata while living inside their owning service directory.
      const sharedServiceManifest =
        outer.id !== inner.id &&
        inner.id === "discovery-execution" &&
        /^servers\/[^/]+\/$/.test(outer.path) &&
        inner.path === outer.path + "manifest.ts";
      if (!sharedServiceManifest)
        issues.push(
          diagnostic(
            "feature-map/prefix-overlap",
            mapPath,
            `#/${outer.id}:${inner.id}/${inner.path}`,
            `前缀吞并: ${outer.id}(${outer.path}) 覆盖 ${inner.id}(${inner.path})`,
          ),
        );
    }
  }
  for (const file of testFiles) {
    if (tooling.test(file)) continue;
    const matched = entries.filter((f) =>
      f.paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
    );
    if (matched.length === 0)
      issues.push(
        diagnostic(
          "feature-map/unmapped-test",
          mapPath,
          file,
          `未映射测试文件: ${file}`,
        ),
      );
  }
  return issues;
}
export function verifyIndexErrors(
  dir = ".agents/skills/verify-mcp-hub/features",
) {
  const errors: string[] = [];
  const index = readFileSync(dir + "/README.md", "utf8");
  const expected = ["README.md", ...features.map((f) => f.id + ".md")].sort();
  const actual = readdirSync(dir).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    errors.push(
      `features directory mismatch: expected ${expected.join(",")}, got ${actual.join(",")}`,
    );
  for (const f of features) {
    if (index.split("(" + f.id + ".md)").length !== 2)
      errors.push(`features/README.md must link ${f.id}.md exactly once`);
    for (const field of [f.drive, f.expect, f.entry])
      if (!field) errors.push(`${f.id}: missing required journey field`);
  }
  return errors;
}
export function artifact(path: string, src: string) {
  const errors: RuleId[] = [];
  if (/unsafe-(inline|eval)/i.test(src)) errors.push("unsafe");
  if (
    /\.html$|(?:oauth-consent|auth-error)\.ts$/.test(path) &&
    /<style\b|<script\b(?![^>]*\ssrc\s*=)|\s(?:on\w+|style)\s*=/i.test(src)
  )
    errors.push("inline");
  return errors;
}
export function configErrors(w: {
  route?: unknown;
  routes?: unknown;
  services?: unknown;
  ai?: unknown;
  assets?: { binding: string; run_worker_first: boolean };
  r2_buckets?: { binding: string; bucket_name: string }[];
  d1_databases?: Parameters<typeof registered>[0];
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  migrations?: { tag: string; new_sqlite_classes?: string[] }[];
  workers_dev?: boolean;
  preview_urls?: boolean;
  triggers?: { crons: string[] };
  ratelimits?: { name: string }[];
}) {
  const errors: RuleId[] = [];
  const r2 = w.r2_buckets ?? [];
  const dbs = w.d1_databases ?? [];
  try {
    registered(dbs, databases);
  } catch {
    errors.push("d1/registration");
  }
  const doBindings = w.durable_objects?.bindings ?? [];
  const v7 = (w.migrations ?? []).find((m: { tag: string }) => m.tag === "v7");
  if (
    w.route !== undefined ||
    w.routes !== undefined ||
    w.services !== undefined ||
    (w.ai !== undefined &&
      (w.ai === null ||
        typeof w.ai !== "object" ||
        Object.getPrototypeOf(w.ai) !== Object.prototype ||
        Reflect.ownKeys(w.ai).length !== 1 ||
        Object.getOwnPropertyDescriptor(w.ai, "binding")?.value !== "AI")) ||
    w.assets?.binding !== "ASSETS" ||
    w.assets?.run_worker_first !== true ||
    r2.length !== 2 ||
    !r2.some(
      (b: { binding: string; bucket_name: string }) =>
        b.binding === "FILES" && b.bucket_name === "mcp-hub-files",
    ) ||
    !r2.some(
      (b: { binding: string; bucket_name: string }) =>
        b.binding === "LIBRARY" && b.bucket_name === "mcp-hub-library",
    ) ||
    w.workers_dev !== false ||
    w.preview_urls !== false ||
    !doBindings.some(
      (b: { name: string; class_name: string }) =>
        b.name === "TOMATO_RUNTIME" && b.class_name === "TomatoRuntimeDO",
    ) ||
    !v7?.new_sqlite_classes?.includes("TomatoRuntimeDO") ||
    JSON.stringify(w.triggers?.crons) !== JSON.stringify(["17 * * * *"]) ||
    JSON.stringify((w.ratelimits ?? []).map((x) => x.name)) !==
      JSON.stringify(["AUTH_PERIMETER"])
  )
    errors.push("wrangler");

  return errors;
}
export function serverContract(
  { slug, kind }: Service,
  exists = existsSync,
  read = (file: string) => readFileSync(file, "utf8"),
): RuleId[] {
  const base = "servers/" + slug + "/";
  const required = ["manifest.ts", "tools.ts"];
  if (kind === "inline") {
    if (
      ["index.ts", "main.ts", "wrangler.jsonc"].some((name) =>
        exists(base + name),
      )
    )
      return ["server-contract"];
  } else required.push("index.ts");
  if (kind === "remote") required.push("main.ts");
  if (kind === "service") required.push("wrangler.jsonc");
  if (required.some((name) => !exists(base + name))) return ["server-contract"];
  if (kind === "service") {
    const w = JSON.parse(read(base + "wrangler.jsonc"));
    if (
      w.main !== "index.ts" ||
      w.workers_dev !== false ||
      w.preview_urls !== false
    )
      return ["server-contract"];
  }
  return [];
}
export function cycles(graph: Map<string, string[]>) {
  const done = new Set<string>(),
    stack: string[] = [],
    errors: string[] = [];
  function walk(path: string) {
    const i = stack.indexOf(path);
    if (i >= 0) {
      errors.push(
        "runtime import cycle: " + [...stack.slice(i), path].join(" -> "),
      );
      return;
    }
    if (done.has(path)) return;
    stack.push(path);
    for (const edge of graph.get(path) ?? []) {
      const target = [
        edge,
        edge + ".ts",
        edge + ".tsx",
        edge + "/index.ts",
        edge + "/index.tsx",
      ].find((p) => graph.has(p));
      if (target) walk(target);
    }
    stack.pop();
    done.add(path);
  }
  for (const path of graph.keys()) walk(path);
  return errors;
}
export function lint(
  api: API,
  path: string,
  src: string,
  graph?: Map<string, string[]>,
  report?: (issue: Diagnostic) => void,
  usedExemption?: (key: SuppressionExemptionKey, path: string) => void,
) {
  const edges: string[] = [];
  graph?.set(path, edges);
  using lease = api.createSourceFile(path, src);
  const file = lease.sourceFile,
    ids = new Set<string>();
  let offset = 0;
  const errors = {
    add(rule: RuleId, at = offset) {
      ids.add(rule);
      if (report) {
        const lines = src.slice(0, at).split("\n");
        report(
          diagnostic(
            rule,
            path,
            lines.length + ":" + ((lines.at(-1)?.length ?? 0) + 1),
          ),
        );
      }
    },
  };
  const vars = new Map<string, Node>();
  const inspect = staticRules(
    path,
    src,
    (n) => n.getText(file),
    vars,
    errors.add,
    usedExemption,
  );
  const raw = (n: Node) => n.getText(file);
  function readsKey(n: Node, target: string) {
    let key: Node | undefined = ast.isBindingElement(n)
      ? (n.propertyName ?? n.name)
      : ast.isPropertyAccessExpression(n) ||
          ast.isPropertyAssignment(n) ||
          ast.isShorthandPropertyAssignment(n)
        ? n.name
        : ast.isElementAccessExpression(n)
          ? n.argumentExpression
          : undefined;
    if (!key) return false;
    const index =
      ast.isElementAccessExpression(n) || ast.isComputedPropertyName(key);
    if (ast.isComputedPropertyName(key)) key = key.expression;
    if (index && ast.isIdentifier(key)) key = vars.get(raw(key));
    if (!key) return false;
    while (ast.isParenthesizedExpression(key) || ast.isAsExpression(key))
      key = key.expression;
    return (ast.isStringLiteralLikeNode(key) ? key.text : raw(key)) === target;
  }
  const reviewer = path === join("gateway", "upstreams", "review.ts");
  function checkAi(n: Node) {
    if (
      reviewer ||
      !(
        ast.isPropertyAccessExpression(n) || ast.isElementAccessExpression(n)
      ) ||
      !readsKey(n, "run")
    )
      return;
    let receiver = n.expression;
    while (
      ast.isParenthesizedExpression(receiver) ||
      ast.isNonNullExpression(receiver) ||
      ast.isAsExpression(receiver)
    )
      receiver = receiver.expression;
    if (
      ast.isIdentifier(receiver)
        ? receiver.text === "AI"
        : readsKey(receiver, "AI")
    )
      errors.add("ai");
  }
  if (path.startsWith("tests/")) {
    function scan(n: Node, assignment = false) {
      if (ast.isVariableDeclaration(n) && n.initializer)
        vars.set(n.name.getText(file), n.initializer);
      offset = n.getStart(file);
      inspect(n);
      checkAi(n);
      // A fixture may inject a synthetic binding. Reads still go through the policy.
      if (
        readsKey(n, "CREDENTIAL_ENC_KEY") &&
        !(
          !assignment &&
          ast.isPropertyAssignment(n) &&
          ast.isIdentifier(n.name)
        )
      )
        errors.add("credential-vault");
      n.forEachChild((child) =>
        scan(
          child,
          assignment || (ast.isBinaryExpression(n) && child === n.left),
        ),
      );
    }
    scan(file);
    return [...ids];
  }
  const vault = path === policyOwners.credentialVault;
  const [layer = "", sub] = path.split("/"),
    client = path.startsWith("web/client/"),
    worker =
      layer === "gateway" ||
      (layer === "servers" &&
        (services as readonly Service[]).find((s) => s.slug === sub)?.kind !==
          "remote");
  const views = path.startsWith("web/views/");
  if (
    layer === "web" &&
    (!/^web\/(jsx|content|views|client)\//.test(path) ||
      (!views && path.endsWith(".tsx")))
  )
    errors.add("web-layer");
  if (
    path.endsWith(".tsx") &&
    !views &&
    ["gateway", "servers", "catalog", "shared"].includes(layer)
  )
    errors.add("import");
  const rawNames = new Set(["raw"]);

  function dependency(id: string, runtime = true) {
    if (
      (["servers", "gateway", "shared", "catalog", "web"].includes(layer) ||
        path === "scripts/catalog.ts" ||
        path === "service-manifests.ts") &&
      /^@modelcontextprotocol\/sdk(?:\/|$)/.test(id)
    )
      errors.add("no-mcp-sdk");
    if (layer === "web" && /^zod(?:\/|$)/.test(id)) errors.add("web-zod");
    const local = id.startsWith("."),
      target = local ? join(dirname(path), id) : id;
    if (ownerViolation(path, target)) errors.add("imports/service-owner");
    const jsx = /^#jsx\/jsx-(dev-)?runtime$/.test(id);
    if (jsx && runtime) edges.push("web/jsx/jsx-runtime.ts");
    if (local && runtime) edges.push(target.replace(/\.jsx?$/, ""));
    if (
      (id.startsWith("#jsx/") && (!jsx || !views)) ||
      (id === "#auth-error" && path !== policyOwners.authError) ||
      (id === "#oauth-consent" && path !== policyOwners.oauthConsent)
    )
      errors.add("import");
    if (layer === "web") {
      const own = local && target.startsWith("web/" + sub + "/");
      const data = local && /^(shared|catalog)(\/|$)/.test(target);
      const allowed =
        own ||
        (client &&
          !runtime &&
          local &&
          target === "shared/app-account-types") ||
        (sub === "content" && data) ||
        (views &&
          (data || jsx || (local && /^web\/(jsx|content)\//.test(target)))) ||
        (client && path.endsWith(".test.ts") && id === "vitest");
      if (!allowed) errors.add("import");
    }
    if (
      path === "scripts/build.ts" &&
      target.startsWith("web/") &&
      !/^web\/(views\/render(\.tsx)?$|content\/)/.test(target)
    )
      errors.add("import");
    const [top = "", server] = target.split("/");
    if (
      (layer === "shared" && !((local && top === "shared") || id === "zod")) ||
      ["build", "dist", "scripts"].includes(top) ||
      top === ".." ||
      (layer === "servers" &&
        ((local && !["shared", "servers"].includes(top)) ||
          (top === "servers" && server !== sub))) ||
      (layer === "gateway" &&
        (top === "web" ||
          (top === "servers" && sub !== "adapters") ||
          /^gateway\/worker(\.ts)?$/.test(target))) ||
      (layer === "web" && ["gateway", "servers"].includes(top)) ||
      (layer === "catalog" && local && !["shared", "catalog"].includes(top))
    )
      errors.add("import");
  }
  const prop = (n: Node) =>
    raw(n)
      .replace(/\[["'](\w+)["']\]/g, ".$1")
      .replaceAll("?.", ".")
      .replace(/\s/g, "");
  function signal(n: Node | undefined, depth = 0): boolean {
    if (!n || depth > 6) return false;
    if (n.kind === K.Identifier) return signal(vars.get(raw(n)), depth + 1);
    if (!ast.isObjectLiteralExpression(n)) return false;
    return n.properties.some((p) =>
      ast.isSpreadAssignment(p)
        ? signal(p.expression, depth + 1)
        : p.name && prop(p.name).replace(/['"]/g, "") === "signal",
    );
  }
  function visit(n: Node) {
    offset = n.getStart(file);
    inspect(n);
    if (
      layer === "web" &&
      !client &&
      ast.isIdentifier(n) &&
      ["document", "window"].includes(raw(n))
    )
      errors.add("dom");
    if (
      views &&
      ast.isImportSpecifier(n) &&
      n.propertyName &&
      raw(n.propertyName) === "raw"
    )
      rawNames.add(raw(n.name));
    if (
      ast.isJsxElement(n) &&
      raw(n.openingElement.tagName) === "script" &&
      n.children.length
    )
      errors.add("jsx");
    if (ast.isJsxOpeningElement(n) || ast.isJsxSelfClosingElement(n)) {
      const tag = raw(n.tagName),
        intrinsic = /^[a-z]/.test(tag);
      if (intrinsic && !validTag(tag)) errors.add("jsx");
      let module = false,
        src = false;
      for (const attr of n.attributes.properties) {
        if (ast.isJsxSpreadAttribute(attr)) {
          errors.add("jsx");
          continue;
        }
        const name = raw(attr.name);
        if (
          /^(on|(?:style|dangerouslySetInnerHTML|srcdoc|className|htmlFor|key|children)$)/i.test(
            name,
          ) ||
          ((intrinsic || name.includes("-")) && !validAttribute(tag, name))
        )
          errors.add("jsx");
        if (tag === "script" && attr.initializer) {
          const init = attr.initializer;
          const value = ast.isJsxExpression(init) ? init.expression : init;
          if (name === "type")
            module =
              !!value &&
              ast.isStringLiteralLikeNode(value) &&
              value.text === "module";
          if (name === "src" && value)
            src = ast.isStringLiteralLikeNode(value)
              ? localScript(value.text)
              : ast.isCallExpression(value) && raw(value.expression) === "url";
        }
      }
      if (tag === "script" && (!module || !src)) errors.add("jsx");
    }
    if (
      layer === "servers" &&
      ((ast.isStringLiteralLikeNode(n) && n.text === "jsonrpc") ||
        (ast.isIdentifier(n) && raw(n) === "jsonrpc") ||
        (ast.isCaseClause(n) &&
          ast.isStringLiteralLikeNode(n.expression) &&
          n.expression.text === "tools/list"))
    )
      errors.add("server-contract");
    if (
      ast.isImportTypeNode(n) &&
      ast.isLiteralTypeNode(n.argument) &&
      ast.isStringLiteralLikeNode(n.argument.literal)
    )
      dependency(n.argument.literal.text, false);
    if (
      ast.isImportEqualsDeclaration(n) &&
      ast.isExternalModuleReference(n.moduleReference) &&
      ast.isStringLiteralLikeNode(n.moduleReference.expression)
    )
      dependency(n.moduleReference.expression.text, !n.isTypeOnly);
    if (ast.isVariableDeclaration(n) && n.initializer)
      vars.set(raw(n.name), n.initializer);
    if (
      (ast.isImportDeclaration(n) || ast.isExportDeclaration(n)) &&
      n.moduleSpecifier
    ) {
      const clause = ast.isImportDeclaration(n) ? n.importClause : undefined;
      const bindings = ast.isExportDeclaration(n)
        ? n.exportClause
        : clause?.namedBindings;
      const typesOnly =
        (ast.isExportDeclaration(n)
          ? n.isTypeOnly
          : clause?.phaseModifier === K.TypeKeyword) ||
        (!clause?.name &&
          bindings &&
          (ast.isNamedImports(bindings) || ast.isNamedExports(bindings)) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((e) => e.isTypeOnly));
      dependency(
        ast.isStringLiteralLikeNode(n.moduleSpecifier)
          ? n.moduleSpecifier.text
          : raw(n.moduleSpecifier),
        !typesOnly,
      );
    }
    if (!vault && readsKey(n, "CREDENTIAL_ENC_KEY"))
      errors.add("credential-vault");
    if (path !== policyOwners.files && readsKey(n, "FILES"))
      errors.add("files");
    if (path !== policyOwners.library && readsKey(n, "LIBRARY"))
      errors.add("library");
    if (ast.isCallExpression(n) || ast.isNewExpression(n)) {
      const fn = prop(n.expression),
        args = n.arguments ?? [];
      if (
        views &&
        (rawNames.has(fn) || fn.endsWith(".raw")) &&
        (args.length !== 1 || !args[0] || !ast.isStringLiteralLikeNode(args[0]))
      )
        errors.add("raw");
      if (fn === "import" || fn === "require") {
        if (args[0] && ast.isStringLiteralLikeNode(args[0]))
          dependency(args[0].text);
        else errors.add("import");
      }
      if (
        client &&
        /(^|\.)(eval|Function|document\.write|insertAdjacentHTML)$/.test(fn)
      )
        errors.add("dom");
      if (worker && /^(globalThis\.)?fetch$/.test(fn) && !signal(args[1]))
        errors.add("signal");
      if (
        worker &&
        fn === "Headers" &&
        args[0] &&
        /\.headers$/.test(prop(args[0]))
      )
        errors.add("headers");
    }
    if (
      n.kind === K.PropertyAccessExpression ||
      n.kind === K.ElementAccessExpression
    ) {
      const access = prop(n);
      if (
        client &&
        /\.(innerHTML|outerHTML|cssText|style|insertAdjacentHTML)$/.test(access)
      )
        errors.add("dom");
      checkAi(n);
      if (
        /(^|\.)caches\.default$/.test(access) &&
        !path.startsWith(policyOwners.cachePrefix)
      )
        errors.add("cache");
    }
    if (
      worker &&
      ast.isPropertyAssignment(n) &&
      prop(n.name).replace(/['"]/g, "") === "redirect" &&
      /^["'`]error["'`]/.test(prop(n.initializer))
    )
      errors.add("redirect");
    n.forEachChild(visit);
  }
  visit(file);
  return [...ids];
}
export function styleLint(path: string, src: string) {
  const file = path.split("/").pop(),
    base = file === policyOwners.styleBase.split("/").pop();
  const errors = new Set<RuleId>(),
    stack: string[] = [];
  const width =
    /\(\s*width\s*(?:<=?|>)\s*(?:370|520|650|760|850|900|980|1120)px\s*\)/g;
  const page =
    /(?:#(?:wall|garden|stage|pair|pages|notice|card|scope|invalid|decision|seed|revoke|signIn|auth|avatar|cut|confirm|space)|\.(?:detail|library|tile|column|caption|poster\d*|params|crumb|search|topics|fold|tool|tag|space|account|corolla|cat|clock|permission|request|consent-page|consent-art|client-name|plug|pulse)|\baside)(?![\w-])/;
  const css = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, (url) => {
      if (!base && /(?:^|[/"'(])ink\.png\b/i.test(url))
        errors.add("style-grain");
      return "url()";
    })
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  // Keep the enclosing selector and media context through nested CSS rules.
  for (const [, raw = "", end] of css.matchAll(/([^{};]*)([{};])/g)) {
    const part = raw.trim();
    if (end === "{") {
      if (stack.length && /^@(?:-webkit-)?keyframes\b/i.test(part))
        errors.add("style-keyframes");
      if (/^@media\b/i.test(part)) {
        if (/\bwidth\b/i.test(part.replace(width, "")))
          errors.add("style-width");
      } else {
        if (
          (base || file === policyOwners.styleComponents.split("/").pop()) &&
          (page.test(part) ||
            (base && /\.(?:hero|headline|garden|live)\b/.test(part)))
        )
          errors.add("style-layer");
        if (
          !base &&
          /(?:^|,)\s*\*(?=\s*(?:[:,]|$))/.test(part) &&
          stack.some((s) => /prefers-reduced-motion\s*:\s*reduce\b/i.test(s))
        )
          errors.add("style-motion");
      }
      stack.push(part);
      continue;
    }
    const selector = stack.at(-1) ?? "";
    if (
      !base &&
      /^font(?:-family)?\s*:/i.test(part) &&
      !/(?<!,\s*)(?:[\s:])(?:var\(--font-[\w-]+\)|inherit|initial|unset|revert)\s*(?:!important)?$/i.test(
        part,
      )
    )
      errors.add("style-font");
    const palette =
      (base && selector === ":root") ||
      (file === policyOwners.styleCatalog.split("/").pop() &&
        /^\.poster[0-4]$/.test(selector));
    if (
      !palette &&
      /:[\s\S]*(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|(?<![\w-])white(?![\w-]))/i.test(
        part,
      )
    )
      errors.add("style-color");
    if (end === "}") stack.pop();
  }
  return [...errors];
}

import { execFileSync, spawnSync } from "node:child_process";
if (import.meta.main) {
  const args = process.argv.slice(2);
  const gate = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-",
      ...(args.length ? args : ["--mode", "staged"]),
      ...(process.env.GITHUB_ACTIONS === "true" ? [] : ["--local"]),
    ],
    {
      input: execFileSync("git", ["show", "HEAD:scripts/gate-policy.mjs"]),
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  if (gate.status !== 0) process.exit(1);
  const api = new API();
  const graph = new Map<string, string[]>();
  const failures = new Map<string, Diagnostic>();
  function report(d: Diagnostic) {
    failures.set(JSON.stringify([d.rule, d.path, d.position]), d);
  }
  const check = (p: string, e: RuleId[]) =>
    e.forEach((rule) => report(diagnostic(rule, p)));
  const scriptSources: Record<string, string> = {};
  const consumedExemptions = new Set<string>();
  const markExemption = (key: SuppressionExemptionKey, path: string) =>
    consumedExemptions.add(exemptionKey(`static-rules.${key}`, path));
  coverage().forEach(report);
  try {
    migrationPlan();
  } catch (e) {
    if (!(e instanceof MigrationError)) throw e;
    const issue = diagnostic(
      e.rule,
      "gateway/wrangler.jsonc",
      e.pointer,
      e.message,
    );
    if (e.rule === "d1/registration") {
      console.error(JSON.stringify(issue));
      api.close();
      process.exit(1);
    }
    report(issue);
  }
  try {
    for (const name of readdirSync("web/styles")) {
      if (!name.endsWith(".css")) continue;
      const p = join("web/styles", name);
      check(p, styleLint(p, readFileSync(p, "utf8")));
    }
    for (const service of services)
      check("servers/" + service.slug, serverContract(service));
    for (const path of ["scripts/catalog.ts", "service-manifests.ts"]) {
      const src = readFileSync(path, "utf8");
      if (path.startsWith("scripts/")) scriptSources[path] = src;
      lint(api, path, src, undefined, report, markExemption);
    }
    const buildPath = "scripts/build.ts";
    const source = readFileSync(buildPath, "utf8");
    scriptSources[buildPath] = source;
    lint(api, buildPath, source, graph, report, markExemption);
    if (!(await formatted(source, { filepath: buildPath })))
      report(diagnostic("prettier", buildPath));
    for (const dir of [
      "gateway",
      "web",
      "servers",
      "shared",
      "catalog",
      "tests",
      "scripts",
    ])
      for (const file of readdirSync(dir, {
        recursive: true,
        encoding: "utf8",
      })) {
        if (
          (dir === "scripts" &&
            (file === "catalog.ts" || file === "build.ts")) ||
          !/\.tsx?$/.test(file) ||
          file.includes("node_modules/") ||
          file.includes(".wrangler/")
        )
          continue;
        const p = join(dir, file),
          src = readFileSync(p, "utf8");
        if (
          dir !== "servers" &&
          dir !== "tests" &&
          dir !== "scripts" &&
          !(await formatted(src, { filepath: p }))
        )
          report(diagnostic("prettier", p));
        // Other CLI scripts are outside the application import graph.
        if (dir === "scripts") {
          scriptSources[p] = src;
          lint(
            api,
            p,
            src,
            undefined,
            (issue) => {
              if (issue.rule === "credential-vault" || issue.rule === "ai")
                report(issue);
            },
            markExemption,
          );
        } else lint(api, p, src, graph, report, markExemption);
        if (p === "shared/security.ts") check(p, artifact(p, src));
      }
    unusedRuleErrors(api, Object.keys(rules), scriptSources).forEach(report);
  } finally {
    api.close();
    for (const cycle of cycles(graph))
      report(diagnostic("cycles", cycle.split(": ")[1] ?? "gateway"));
  }
  check(
    "gateway/wrangler.jsonc",
    configErrors(JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"))),
  );
  const warnings: string[] = [];
  const promptErrors = lintAllPrompts({ meta, catalogTools: tools, warnings });
  for (const warning of new Set(warnings)) console.warn(warning);
  for (const error of promptErrors) {
    const [, key = "prompt", reason = "提示词不符合规则"] =
      error.match(/^([\w.\[\]:-]+): (.+)/) ?? [];
    report(
      diagnostic(
        "lintAllPrompts",
        key.startsWith("hub")
          ? "gateway/codemode/prompts.ts"
          : key.includes("instructions")
            ? "catalog/meta.json"
            : "catalog/tools.json",
        "#/" + key,
        reason,
      ),
    );
  }
  const context = agentsContext();
  for (const error of lintReadmes(
    readDocs(),
    services,
    tools,
    context.envNames,
  )) {
    const [, path, line, reason] = error.match(/^(.+?):(\d+) (.+)$/)!;
    report(diagnostic("lintReadmes", path!, line, reason));
  }
  for (const error of lintAgentsDoc(readFileSync("AGENTS.md", "utf8"), context))
    report(
      diagnostic(
        "lintAgentsDoc",
        "AGENTS.md",
        error.match(/\d+/)?.[0] ?? "#",
        error,
      ),
    );
  staleExemptionErrors(
    exemptionEntries(),
    defaultFs,
    consumedExemptions,
  ).forEach(report);
  featureMapErrors(features, collectTestFiles()).forEach(report);
  for (const error of verifyIndexErrors())
    report(
      diagnostic(
        "verifyIndex",
        ".agents/skills/verify-mcp-hub/features/README.md",
        "#",
        error,
      ),
    );
  const builtDir = process.env.VERIFY_BUILD_DIR;
  if (!(builtDir && existsSync(join(builtDir, "urls.json")))) {
    const build = await assets();
    for (const [p, src] of Object.entries(await pages(build)))
      check(p, artifact("dist/" + p, src));
    for (const html of Object.values(renderErrorPages(build.url)))
      check("auth-error", artifact("auth-error.html", html));
    check("consent", artifact("consent.html", renderConsentPage(build.url)));
  }
  check("_headers", artifact("_headers", headers));
  for (const p of [
    "dist/_headers",
    "build/oauth-consent.ts",
    "build/auth-error.ts",
    ...(existsSync("dist")
      ? readdirSync("dist", { recursive: true, encoding: "utf8" })
          .filter((f) => f.endsWith(".html"))
          .map((f) => "dist/" + f)
      : []),
  ])
    if (existsSync(p)) check(p, artifact(p, readFileSync(p, "utf8")));
  if (failures.size) {
    for (const issue of failures.values()) console.error(JSON.stringify(issue));
    process.exitCode = 1;
  }
}
