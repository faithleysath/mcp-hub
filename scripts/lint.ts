import * as ast from "typescript/ast";
import { check as formatted } from "prettier";
import { API } from "typescript/sync";
import { SyntaxKind as K, type Node } from "typescript/ast";
import { dirname, join } from "node:path";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { services, type Service } from "../shared/services";
import tools from "../catalog/tools.json";
import { headers } from "../shared/security";
import { renderConsentPage, renderErrorPages } from "../web/views/render";
import { validTag, validAttribute } from "../web/jsx/types";
import { localScript } from "#jsx/jsx-runtime";
import { assets, pages } from "./build";
import { lintAllPrompts } from "./prompt-lint";
import meta from "../catalog/meta.json";
export function artifact(path: string, src: string) {
  const errors: string[] = [];
  if (/unsafe-(inline|eval)/i.test(src)) errors.push("unsafe");
  if (
    /\.html$|(?:oauth-consent|auth-error)\.ts$/.test(path) &&
    /<style\b|<script\b(?![^>]*\ssrc\s*=)|\s(?:on\w+|style)\s*=/i.test(src)
  )
    errors.push("inline");
  return errors;
}
export function configErrors(w: any) {
  const errors: string[] = [];
  const r2 = w.r2_buckets ?? [];
  const dbs = w.d1_databases ?? [];
  const doBindings = w.durable_objects?.bindings ?? [];
  const v7 = (w.migrations ?? []).find((m: { tag: string }) => m.tag === "v7");
  if (
    w.route !== undefined ||
    w.routes !== undefined ||
    w.services !== undefined ||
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
    dbs.length !== 2 ||
    dbs.find((v: { binding: string }) => v.binding === "DB")?.migrations_dir !==
      "migrations" ||
    dbs.find((v: { binding: string }) => v.binding === "DB")?.database_name !==
      "mcp-hub-solo" ||
    dbs.find((v: { binding: string }) => v.binding === "TOMATO_DB")
      ?.migrations_dir !== "migrations-tomato" ||
    dbs.find((v: { binding: string }) => v.binding === "TOMATO_DB")
      ?.database_name !== "mcp-hub-tomato" ||
    !doBindings.some(
      (b: { name: string; class_name: string }) =>
        b.name === "TOMATO_RUNTIME" && b.class_name === "TomatoRuntimeDO",
    ) ||
    !v7?.new_sqlite_classes?.includes("TomatoRuntimeDO") ||
    JSON.stringify(w.triggers?.crons) !== JSON.stringify(["17 * * * *"])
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
    path !== "gateway/policy/library.ts" &&
    /\{[^{}]*\bLIBRARY\b[^{}]*\}\s*=/.test(src)
  )
    errors.add("library");
  if (
    ![
      "gateway/adapters/tomato/runtime-do.ts",
      "gateway/adapters/tomato/vault-crypto.ts",
    ].includes(path) &&
    /\.CREDENTIAL_ENC_KEY\b/.test(src)
  )
    errors.add("credential-vault");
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
    const jsx = /^#jsx\/jsx-(dev-)?runtime$/.test(id);
    if (jsx && runtime) edges.push("web/jsx/jsx-runtime.ts");
    if (local && runtime) edges.push(target.replace(/\.jsx?$/, ""));
    if (
      (id.startsWith("#jsx/") && (!jsx || !views)) ||
      (id === "#auth-error" && path !== "gateway/oauth/error.ts") ||
      (id === "#oauth-consent" && path !== "gateway/oauth/authorize.ts")
    )
      errors.add("import");
    if (layer === "web") {
      const own = local && target.startsWith("web/" + sub + "/");
      const data = local && /^(shared|catalog)(\/|$)/.test(target);
      const allowed =
        own ||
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
    if (ast.isCallExpression(n) || ast.isNewExpression(n)) {
      const fn = prop(n.expression),
        args = n.arguments ?? [];
      if (
        views &&
        (rawNames.has(fn) || fn.endsWith(".raw")) &&
        (args.length !== 1 || !ast.isStringLiteralLikeNode(args[0]))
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
      if (/\.FILES$/.test(access) && path !== "gateway/policy/files.ts")
        errors.add("files");
      if (/\.LIBRARY$/.test(access) && path !== "gateway/policy/library.ts")
        errors.add("library");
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
export function styleLint(path: string, src: string) {
  const file = path.split("/").pop(),
    base = file === "base.css";
  const errors = new Set<string>(),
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
  for (const [, raw, end] of css.matchAll(/([^{};]*)([{};])/g)) {
    const part = raw.trim();
    if (end === "{") {
      if (stack.length && /^@(?:-webkit-)?keyframes\b/i.test(part))
        errors.add("style-keyframes");
      if (/^@media\b/i.test(part)) {
        if (/\bwidth\b/i.test(part.replace(width, "")))
          errors.add("style-width");
      } else {
        if (
          (base || file === "components.css") &&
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
      (file === "catalog.css" && /^\.poster[0-4]$/.test(selector));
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

if (import.meta.main) {
  const api = new API();
  const graph = new Map<string, string[]>();
  const failures: string[] = [];
  const check = (p: string, e: string[]) =>
    e.forEach((rule) => failures.push(p + ": " + rule));
  try {
    for (const name of readdirSync("web/styles")) {
      if (!name.endsWith(".css")) continue;
      const p = join("web/styles", name);
      check(p, styleLint(p, readFileSync(p, "utf8")));
    }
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
    const buildPath = "scripts/build.ts";
    const source = readFileSync(buildPath, "utf8");
    check(buildPath, lint(api, buildPath, source, graph));
    if (!(await formatted(source, { filepath: buildPath })))
      failures.push(buildPath + ": prettier");
    for (const dir of ["gateway", "web", "servers", "shared", "catalog"])
      for (const file of readdirSync(dir, {
        recursive: true,
        encoding: "utf8",
      })) {
        if (
          !/\.tsx?$/.test(file) ||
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
  for (const html of Object.values(renderErrorPages(build.url)))
    check("auth-error", artifact("auth-error.html", html));
  check("consent", artifact("consent.html", renderConsentPage(build.url)));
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
  if (failures.length) throw Error(failures.join("\n"));
}
