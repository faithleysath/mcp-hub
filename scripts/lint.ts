import * as ast from "typescript/ast";
import { check as formatted } from "prettier";
import { API } from "typescript/sync";
import { SyntaxKind as K, type Node } from "typescript/ast";
import { dirname, join } from "node:path";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { services, type Service } from "../shared/services";
import tools from "../catalog/tools.json";
import { headers } from "../shared/security";
import { consent } from "../web/pages/consent";
import { assets, pages } from "./build";
import { lintAllPrompts } from "./prompt-lint";
import meta from "../catalog/meta.json";
export function artifact(path: string, src: string) {
  const errors: string[] = [];
  if (/unsafe-(inline|eval)/i.test(src)) errors.push("unsafe");
  if (
    /\.html$|oauth-consent\.ts$/.test(path) &&
    /<style\b|<script\b(?![^>]*\ssrc\s*=)|\s(?:on\w+|style)\s*=/i.test(src)
  )
    errors.push("inline");
  return errors;
}
export function configErrors(w: any) {
  const errors: string[] = [];
  if (
    w.route !== undefined ||
    w.routes !== undefined ||
    w.assets?.binding !== "ASSETS" ||
    w.assets?.run_worker_first !== true ||
    w.r2_buckets?.length !== 1 ||
    w.r2_buckets[0].binding !== "FILES" ||
    w.r2_buckets[0].bucket_name !== "mcp-hub-files" ||
    w.workers_dev !== false ||
    w.preview_urls !== false ||
    w.d1_databases?.find((v: { binding: string }) => v.binding === "DB")
      ?.migrations_dir !== "migrations"
  )
    errors.push("wrangler");

  return errors;
}
export function serverContract(
  { slug, kind }: Service,
  exists = existsSync,
  read = (file: string) => readFileSync(file, "utf8"),
) {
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
      const target = [edge, edge + ".ts", edge + "/index.ts"].find((p) =>
        graph.has(p),
      );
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
) {
  const edges: string[] = [];
  graph?.set(path, edges);
  using lease = api.createSourceFile(path, src);
  const file = lease.sourceFile,
    errors = new Set<string>();
  if (
    path !== "gateway/policy/files.ts" &&
    /\{[^{}]*\bFILES\b[^{}]*\}\s*=/.test(src)
  )
    errors.add("files");
  if (
    /^(gateway|servers|shared)\//.test(path) &&
    /(?:\.test|\.exec)\(\s*(?:\w+\??\.)?(?:message|hint|error)\b|\.message\.(?:includes|match|startsWith)\(/.test(
      src,
    )
  )
    errors.add("classify failures by code, not message");
  const [layer, sub] = path.split("/"),
    client = path.startsWith("web/client/"),
    worker =
      layer === "gateway" ||
      (layer === "servers" &&
        services.find((s) => s.slug === sub)?.kind !== "remote");
  const vars = new Map<string, Node>();
  function dependency(id: string, runtime = true) {
    if (
      (["servers", "gateway", "shared", "catalog", "web"].includes(layer) ||
        path === "scripts/catalog.ts") &&
      /^@modelcontextprotocol\/sdk(?:\/|$)/.test(id)
    )
      errors.add("no-mcp-sdk");
    if (layer === "web" && /^zod(?:\/|$)/.test(id)) errors.add("web-zod");
    const local = id.startsWith("."),
      target = local ? join(dirname(path), id) : id;
    if (local && runtime) edges.push(target.replace(/\.js$/, ".ts"));
    const [top, server] = target.split("/");
    // Close the Worker-safe Bilibili subgraph over pure modules and shared/.
    const pure = /^servers\/bilibili\/(contracts|resolve|shared)(\.ts)?$/;
    if (
      (layer === "gateway" || pure.test(path)) &&
      top === "servers" &&
      server === "bilibili" &&
      !pure.test(target)
    )
      errors.add("import");
    if (pure.test(path) && !local && id !== "zod") errors.add("import");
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
  const raw = (n: Node) => n.getText(file);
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
    if (ast.isCallExpression(n) || ast.isNewExpression(n)) {
      const fn = prop(n.expression),
        args = n.arguments ?? [];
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
      if (/\.FILES$/.test(access) && path !== "gateway/policy/files.ts")
        errors.add("files");
      if (
        client &&
        /\.(innerHTML|outerHTML|cssText|style|insertAdjacentHTML)$/.test(access)
      )
        errors.add("dom");
      if (/(^|\.)AI\.run$/.test(access) && path !== "gateway/policy/ai.ts")
        errors.add("ai");
      if (
        /(^|\.)caches\.default$/.test(access) &&
        !path.startsWith("gateway/adapters/")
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
  return [...errors];
}
if (import.meta.main) {
  const api = new API();
  const graph = new Map<string, string[]>();
  const failures: string[] = [];
  const check = (p: string, e: string[]) =>
    e.forEach((rule) => failures.push(p + ": " + rule));
  try {
    for (const service of services)
      check("servers/" + service.slug, serverContract(service));
    check(
      "scripts/catalog.ts",
      lint(
        api,
        "scripts/catalog.ts",
        readFileSync("scripts/catalog.ts", "utf8"),
      ),
    );
    for (const dir of ["gateway", "web", "servers", "shared", "catalog"])
      for (const file of readdirSync(dir, {
        recursive: true,
        encoding: "utf8",
      })) {
        if (
          !file.endsWith(".ts") ||
          file.includes("node_modules/") ||
          file.includes(".wrangler/")
        )
          continue;
        const p = join(dir, file),
          src = readFileSync(p, "utf8");
        if (dir !== "servers" && !(await formatted(src, { filepath: p })))
          failures.push(p + ": prettier");
        check(p, lint(api, p, src, graph));
        if (p === "shared/security.ts") check(p, artifact(p, src));
      }
  } finally {
    api.close();
    failures.push(...cycles(graph));
  }
  check(
    "gateway/wrangler.jsonc",
    configErrors(JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"))),
  );
  failures.push(
    ...lintAllPrompts({
      meta,
      catalogTools: tools as any,
    }),
  );
  const build = await assets();
  for (const [p, src] of Object.entries(await pages(build)))
    check(p, artifact("dist/" + p, src));
  check("consent", artifact("consent.html", build.render(consent)));
  check("_headers", artifact("_headers", headers));
  for (const p of [
    "dist/_headers",
    "build/oauth-consent.ts",
    ...(existsSync("dist")
      ? readdirSync("dist", { recursive: true, encoding: "utf8" })
          .filter((f) => f.endsWith(".html"))
          .map((f) => "dist/" + f)
      : []),
  ])
    if (existsSync(p)) check(p, artifact(p, readFileSync(p, "utf8")));
  if (failures.length) throw Error(failures.join("\n"));
}
