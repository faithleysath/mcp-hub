import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { check } from "prettier";
import { API } from "typescript/sync";
import * as a from "typescript/ast";
import { SyntaxKind as K, type Node } from "typescript/ast";
import { migrationPlan, MigrationError } from "./migrations";
import { loadBuiltSite } from "./build";
import { renderConsentPage, renderErrorPages } from "../web/views/render";
import { headers } from "../shared/security";

export function publicConfig(w: Record<string, unknown>) {
  return (
    w.workers_dev === false &&
    w.preview_urls === false &&
    !("route" in w) &&
    !("routes" in w) &&
    Array.isArray(w.compatibility_flags) &&
    w.compatibility_flags.includes("global_fetch_strictly_public") &&
    !!w.assets &&
    typeof w.assets === "object" &&
    "run_worker_first" in w.assets &&
    w.assets.run_worker_first === true
  );
}
export function content(src: string, html = true) {
  const issues = [];
  if (/unsafe-(inline|eval)/i.test(src)) issues.push("unsafe");
  if (html && /<style\b|<script\b(?![^>]*\ssrc\s*=)|\s(?:on\w+|style)\s*=/i.test(src)) issues.push("inline");
  return issues;
}
export function cycles(graph: Map<string, string[]>) {
  const done = new Set<string>(),
    stack = new Set<string>(),
    errors: string[] = [];
  function walk(path: string) {
    if (stack.has(path)) {
      errors.push([...stack, path].join(" -> "));
      return;
    }
    if (done.has(path)) return;
    stack.add(path);
    for (const edge of graph.get(path) ?? []) {
      const target = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((s) => edge + s).find((x) => graph.has(x));
      if (target) walk(target);
    }
    stack.delete(path);
    done.add(path);
  }
  for (const path of graph.keys()) walk(path);
  return errors;
}
const j3 = /^servers\/tomato-novel\/protocol\/j3\/(aes|const|f13|gorgon|helios|medusa|prim|proto|sm3)\.ts$/;
export async function inspect(api: API, path: string, src: string, graph = new Map<string, string[]>()) {
  const issues = new Set<string>(),
    edges: string[] = [],
    vars = new Map<string, Node>();
  graph.set(path, edges);
  const [layer = "", sub] = path.split("/"),
    worker = layer === "gateway" || layer === "servers";
  const test = layer === "tests",
    suite = test || /\.(test|spec)\.tsx?$/.test(path),
    clientTest = suite && path.startsWith("web/client/"),
    app = layer !== "scripts" && !test;
  if ((/^(gateway|web|shared|catalog)\//.test(path) || path === "scripts/build.ts") && !(await check(src, { filepath: path })))
    issues.add("prettier");
  const rawNames = new Set(["raw"]);
  const directives = new Set(
    [...src.matchAll(/^[\t ]*(?:\/\/\/?|\/\*+|\*)[\t ]*@ts-(ignore|nocheck|expect-error)\b/gm)].filter(
      ([, d]) => !(test && d === "expect-error") && !(d === "nocheck" && j3.test(path)),
    ),
  );
  using lease = api.createSourceFile(path, src);
  const file = lease.sourceFile,
    raw = (n: Node) => n.getText(file);
  function resolve(n: Node, depth = 0): Node {
    if (depth > 8) return n;
    if (a.isParenthesizedExpression(n) || a.isAsExpression(n) || a.isNonNullExpression(n) || a.isSatisfiesExpression(n))
      return resolve(n.expression, depth + 1);
    const value = a.isIdentifier(n) && vars.get(raw(n));
    return value ? resolve(value, depth + 1) : n;
  }
  function key(n: Node): string {
    let k = a.isBindingElement(n)
      ? (n.propertyName ?? n.name)
      : a.isElementAccessExpression(n)
        ? resolve(n.argumentExpression)
        : a.isPropertyAccessExpression(n) || a.isPropertyAssignment(n) || a.isShorthandPropertyAssignment(n)
          ? n.name
          : undefined;
    if (!k) return "";
    if (a.isComputedPropertyName(k)) k = resolve(k.expression);
    return a.isStringLiteralLikeNode(k) ? k.text : raw(k);
  }
  function dependency(id: string, runtime = true) {
    if (test || (layer === "scripts" && !["scripts/build.ts", "scripts/catalog.ts"].includes(path))) return;
    if (/^@modelcontextprotocol\/sdk(?:\/|$)/.test(id)) issues.add("no-mcp-sdk");
    const local = id.startsWith("."),
      target = local ? join(dirname(path), id).replace(/\.jsx?$/, "") : id;
    const [top, owner] = target.split("/");
    if (local && runtime) edges.push(target);
    if (top === "servers" && path.startsWith("gateway/adapters/")) {
      const entry = path.split("/")[2]?.replace(/\.ts$/, "");
      const service = entry === "tomato" || entry === "tomato-account" ? "tomato-novel" : entry;
      if (entry === "index" ? !/^servers\/[^/]+\/(tools|manifest)(\.ts)?$/.test(target) : service !== owner)
        issues.add("imports/service-owner");
    }
    const jsx = /^#jsx\/jsx-(dev-)?runtime$/.test(id);
    if (jsx && runtime) edges.push("web/jsx/jsx-runtime.ts");
    if (
      (id.startsWith("#jsx/") && (!jsx || !path.startsWith("web/views/"))) ||
      (id === "#auth-error" && path !== "gateway/oauth/error.ts") ||
      (id === "#oauth-consent" && path !== "gateway/oauth/authorize.ts") ||
      /^(build|dist|scripts|tests|\.\.)$/.test(top!) ||
      /\.(test|spec)(\.|$)/.test(target) ||
      (layer === "shared" && !(local && top === "shared") && id !== "zod") ||
      (layer === "servers" && local && top !== "shared" && !(top === "servers" && owner === sub)) ||
      (layer === "gateway" &&
        (top === "web" || (top === "servers" && sub !== "adapters") || /^gateway\/worker(\.ts)?$/.test(target))) ||
      (layer === "catalog" && local && top !== "catalog" && top !== "shared") ||
      (path === "scripts/build.ts" && top === "web" && !/^web\/(views\/render(\.tsx)?$|content\/)/.test(target))
    )
      issues.add("import");
    if (layer === "web") {
      const data = local && (top === "shared" || top === "catalog");
      if (
        !(clientTest && id === "vitest") &&
        !(local && top === "web" && owner === sub) &&
        !(sub === "client" && !runtime && target === "shared/app-account-types") &&
        !(sub === "content" && data) &&
        !(sub === "views" && (data || jsx || /^web\/(jsx|content)\//.test(target)))
      )
        issues.add("import");
    }
  }
  function sql(n: Node, depth = 0): string {
    if (depth > 6) return "";
    n = resolve(n);
    const part = (x: Node) => sql(x, depth + 1);
    if (a.isStringLiteralLikeNode(n)) return n.text;
    if (a.isBinaryExpression(n) && n.operatorToken.kind === K.PlusToken) return part(n.left) + part(n.right);
    if (a.isConditionalExpression(n))
      return [part(n.whenTrue), part(n.whenFalse)].sort((x, y) => y.split("?").length - x.split("?").length)[0]!;
    if (a.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => part(s.expression) + s.literal.text).join("");
    return "";
  }
  function database(n: a.CallExpression) {
    const fn = key(n.expression),
      arg = n.arguments[0];
    if (arg && (fn === "prepare" || (fn === "exec" && n.arguments.length > 1))) {
      const query = sql(arg).replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, "");
      if (/\?[\s\S]*\?/.test(query)) issues.add("sql/positional");
    }
    if (fn !== "bind" || !(a.isPropertyAccessExpression(n.expression) || a.isElementAccessExpression(n.expression))) return;
    const stmt = resolve(n.expression.expression);
    if (!a.isCallExpression(stmt) || key(stmt.expression) !== "prepare" || !stmt.arguments[0]) return;
    let count = 0,
      dynamic = false;
    for (const item of n.arguments) {
      if (!a.isSpreadElement(item)) {
        count++;
        continue;
      }
      const list = resolve(item.expression),
        slice = raw(list).match(/\.slice\((\w+),\s*\1\s*\+\s*(\d+)\)$/);
      if (a.isArrayLiteralExpression(list) && !list.elements.some(a.isSpreadElement)) count += list.elements.length;
      else if (slice) count += Number(slice[2]);
      else dynamic = true;
    }
    if (count > 100 || (dynamic && /\bIN\s*\(\s*(?:\$\{|["'`]\s*\+)/i.test(raw(resolve(stmt.arguments[0])))))
      issues.add("d1/bind-budget");
  }
  function signal(node: Node | undefined, depth = 0): boolean {
    if (!node || depth > 6) return false;
    const n = resolve(node);
    return (
      a.isObjectLiteralExpression(n) &&
      n.properties.some((p) =>
        a.isSpreadAssignment(p)
          ? signal(p.expression, depth + 1)
          : key(p) === "signal" && !(a.isPropertyAssignment(p) && /^(undefined|null)$/.test(raw(p.initializer))),
      )
    );
  }
  function forwarded(init: Node, depth = 0): boolean | undefined {
    const obj = resolve(init);
    if (depth > 6 || !a.isObjectLiteralExpression(obj)) return;
    for (const p of obj.properties.toReversed()) {
      if (a.isSpreadAssignment(p)) {
        const result = forwarded(p.expression, depth + 1);
        if (result !== undefined) return result;
      } else if (key(p) === "headers" && (a.isPropertyAssignment(p) || a.isShorthandPropertyAssignment(p)))
        return key(resolve(a.isPropertyAssignment(p) ? p.initializer : p.name)) === "headers";
    }
  }
  function visit(n: Node, assignment = false) {
    if (a.isBindingElement(n) && n.name && key(n) === "headers") vars.set(raw(n.name), n);
    if (a.isImportSpecifier(n) && n.propertyName && raw(n.propertyName) === "raw") rawNames.add(raw(n.name));
    if (a.isVariableDeclaration(n) && n.initializer) vars.set(raw(n.name), n.initializer);
    if (directives.size && (a.isStringLiteralLikeNode(n) || a.isTemplateLiteralToken(n))) {
      for (const d of directives) if (d.index >= n.getStart(file) && d.index < n.getEnd()) directives.delete(d);
    }
    const field = key(n);
    const fixture = test && !assignment && a.isPropertyAssignment(n) && a.isIdentifier(n.name);
    if (!fixture) {
      if (field === "CREDENTIAL_ENC_KEY" && path !== "gateway/policy/app-accounts.ts") issues.add("credential-vault");
      if (!test && field === "FILES" && path !== "gateway/policy/files.ts") issues.add("files");
      if (!test && field === "LIBRARY" && path !== "gateway/policy/library.ts") issues.add("library");
    }
    if (app && n.kind === K.AnyKeyword && !["web/jsx/jsx-runtime.ts", "web/client/consent.test.ts"].includes(path))
      issues.add("ts/no-explicit-any");
    if (
      app &&
      a.isAsExpression(n) &&
      !/^web\/client\/(inspector|loading|states|ui)\.test\.ts$/.test(path) &&
      !["gateway/adapters/tomato/rpc-types.ts", "servers/netease-music/audio/mp3.ts"].includes(path)
    ) {
      let inner = n.expression;
      while (a.isParenthesizedExpression(inner)) inner = inner.expression;
      if (a.isAsExpression(inner) && inner.type.kind === K.UnknownKeyword) issues.add("ts/no-double-cast");
    }
    if (
      app &&
      (/^(innerHTML|outerHTML|insertAdjacentHTML|cssText|dangerouslySetInnerHTML|srcdoc)$/.test(field) ||
        (layer === "web" && sub === "client" && field === "style") ||
        (layer === "web" && sub !== "client" && a.isIdentifier(n) && /^(document|window)$/.test(raw(n))))
    )
      issues.add("dom");
    if (app && a.isJsxAttribute(n) && /^(on\w+|style|dangerouslySetInnerHTML|srcdoc)$/i.test(raw(n.name))) issues.add("inline");
    if (a.isImportTypeNode(n) && a.isLiteralTypeNode(n.argument) && a.isStringLiteralLikeNode(n.argument.literal))
      dependency(n.argument.literal.text, false);
    if (
      a.isImportEqualsDeclaration(n) &&
      a.isExternalModuleReference(n.moduleReference) &&
      a.isStringLiteralLikeNode(n.moduleReference.expression)
    )
      dependency(n.moduleReference.expression.text, !n.isTypeOnly);
    if ((a.isImportDeclaration(n) || a.isExportDeclaration(n)) && n.moduleSpecifier && a.isStringLiteralLikeNode(n.moduleSpecifier)) {
      const clause = a.isImportDeclaration(n) ? n.importClause : undefined,
        bindings = a.isExportDeclaration(n) ? n.exportClause : clause?.namedBindings;
      const typeOnly =
        (a.isExportDeclaration(n) ? n.isTypeOnly : clause?.phaseModifier === K.TypeKeyword) ||
        (!clause?.name &&
          bindings &&
          (a.isNamedImports(bindings) || a.isNamedExports(bindings)) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((e) => e.isTypeOnly));
      dependency(n.moduleSpecifier.text, !typeOnly);
    }
    if (a.isCallExpression(n) || a.isNewExpression(n)) {
      const fn = raw(n.expression)
          .replace(/\s/g, "")
          .replaceAll("?.", ".")
          .replace(/\[['"](\w+)['"]\]/g, ".$1"),
        args = n.arguments ?? [];
      if (
        layer === "web" &&
        path !== "web/jsx/jsx-runtime.ts" &&
        (rawNames.has(fn) || (key(n.expression) === "raw" && fn !== "String.raw")) &&
        (args.length !== 1 || !args[0] || !a.isStringLiteralLikeNode(args[0]))
      )
        issues.add("raw");
      if (suite && (/^(skip|only)$/.test(key(n.expression)) || /^(xit|xdescribe)$|\.(skip|only)\.each$/.test(fn)))
        issues.add("test/no-skip-only");
      if (!test && /^(import|require)$/.test(fn) && (app || path === "scripts/catalog.ts" || path === "scripts/build.ts")) {
        if (args[0] && a.isStringLiteralLikeNode(args[0])) dependency(args[0].text);
        else issues.add("import");
      }
      if (app && layer === "web" && /(^|\.)(eval|Function|document\.write|insertAdjacentHTML)$/.test(fn)) issues.add("dom");
      if (worker && !test) {
        if (/^(globalThis\.)?fetch$/.test(fn) && !signal(args[1])) issues.add("signal");
        if (/^(globalThis\.)?Headers$/.test(fn) && args[0] && key(resolve(args[0])) === "headers") issues.add("headers");
        if (/^(globalThis\.)?(fetch|Request)$/.test(fn) && args[1] && forwarded(args[1])) issues.add("headers");
      }
      if (app && path !== "shared/d1.ts" && a.isCallExpression(n)) database(n);
    }
    n.forEachChild((child) => visit(child, assignment || (a.isBinaryExpression(n) && child === n.left)));
  }
  visit(file);
  if (directives.size) issues.add("ts/no-suppression");
  return [...issues];
}

if (import.meta.main) {
  const api = new API(),
    graph = new Map<string, string[]>();
  function report(path: string, rules: string[]) {
    for (const rule of rules) {
      console.error(rule, path);
      process.exitCode = 1;
    }
  }
  try {
    try {
      migrationPlan();
    } catch (e) {
      if (!(e instanceof MigrationError)) throw e;
      report(e.pointer, [e.rule]);
    }
    const config = "gateway/wrangler.jsonc";
    if (!publicConfig(JSON.parse(readFileSync(config, "utf8")))) report(config, ["wrangler"]);
    const paths = ["service-manifests.ts"];
    for (const dir of ["gateway", "web", "shared", "catalog", "servers", "scripts", "tests"])
      for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }))
        if (/\.tsx?$/.test(file) && !/(node_modules|\.wrangler)\//.test(file)) paths.push(join(dir, file));
    for (const path of paths) report(path, await inspect(api, path, readFileSync(path, "utf8"), graph));
    for (const cycle of cycles(graph)) report(cycle, ["cycles"]);
  } finally {
    api.close();
  }
  const { build, site } = await loadBuiltSite();
  for (const [path, html] of Object.entries(site)) report(path, content(html));
  for (const html of Object.values(renderErrorPages(build.url))) report("auth-error", content(html));
  report("consent", content(renderConsentPage(build.url)));
  report("_headers", content(headers, false));
  for (const p of ["shared/security.ts", "dist/_headers", "build/oauth-consent.ts", "build/auth-error.ts"])
    if (existsSync(p)) report(p, content(readFileSync(p, "utf8"), p.startsWith("build/")));
}
