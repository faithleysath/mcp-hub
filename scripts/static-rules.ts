import * as ast from "typescript/ast";
import type { Node } from "typescript/ast";
import type { RuleId } from "./rules";

export function ownerViolation(path: string, target: string) {
  if (!path.startsWith("gateway/adapters/") || !target.startsWith("servers/"))
    return false;
  if (path === "gateway/adapters/index.ts")
    return !/^servers\/[^/]+\/(tools|manifest)(?:\.ts)?$/.test(target);
  const entry = path.split("/")[2]?.replace(/\.ts$/, "");
  const owner =
    entry === "tomato" || entry === "tomato-account" ? "tomato-novel" : entry;
  return owner !== target.split("/")[1];
}
export const suppressionExemptions = {
  noCheckJ3Ports: new Set(
    [
      "aes",
      "const",
      "f13",
      "gorgon",
      "helios",
      "medusa",
      "prim",
      "proto",
      "sm3",
    ].map((name) => `servers/tomato-novel/protocol/j3/${name}.ts`),
  ),
  explicitAny: "web/jsx/jsx-runtime.ts",
  doubleCast: "gateway/adapters/tomato/rpc-types.ts",
  failureByCode: "gateway/codemode/quickjs.ts",
} as const;
export type SuppressionExemptionKey = keyof typeof suppressionExemptions;
export const sqlHelperPath = "shared/d1.ts";

export function staticRules(
  path: string,
  src: string,
  raw: (n: Node) => string,
  vars: Map<string, Node>,
  fail: (rule: RuleId, offset?: number) => void,
  usedExemption?: (key: SuppressionExemptionKey, path: string) => void,
) {
  function resolve(n: Node, depth = 0): Node {
    const value = ast.isIdentifier(n) && vars.get(raw(n));
    return value && depth < 5 ? resolve(value, depth + 1) : n;
  }
  function queryText(node: Node, depth = 0): string {
    if (depth > 6) return "";
    const n = resolve(node);
    const part = (child: Node) => queryText(child, depth + 1);
    if (ast.isStringLiteralLikeNode(n)) return n.text;
    if (ast.isParenthesizedExpression(n) || ast.isAsExpression(n))
      return part(n.expression);
    if (ast.isBinaryExpression(n) && raw(n.operatorToken) === "+")
      return part(n.left) + part(n.right);
    if (ast.isConditionalExpression(n)) {
      const a = part(n.whenTrue),
        b = part(n.whenFalse);
      return a.split("?").length >= b.split("?").length ? a : b;
    }
    if (ast.isTemplateExpression(n))
      return (
        n.head.text +
        n.templateSpans
          .map((span) => part(span.expression) + span.literal.text)
          .join("")
      );
    return "";
  }
  function budget(n: ast.CallExpression) {
    const callee = n.expression;
    if (!ast.isPropertyAccessExpression(callee) || raw(callee.name) !== "bind")
      return;
    const stmt = resolve(callee.expression);
    if (
      !ast.isCallExpression(stmt) ||
      !raw(stmt.expression).endsWith(".prepare")
    )
      return;
    const sql = stmt.arguments[0];
    if (!sql) return;
    let count = 0,
      dynamic = false;
    for (const arg of n.arguments) {
      if (!ast.isSpreadElement(arg)) {
        count++;
        continue;
      }
      let list = resolve(arg.expression);
      if (ast.isAsExpression(list)) list = list.expression;
      if (
        ast.isArrayLiteralExpression(list) &&
        !list.elements.some(ast.isSpreadElement)
      )
        count += list.elements.length;
      else {
        const slice = raw(list).match(/\.slice\((\w+),\s*\1\s*\+\s*(\d+)\)$/);
        if (slice) count += Number(slice[2]);
        else dynamic = true;
      }
    }
    if (
      count > 100 ||
      (dynamic && /\bIN\s*\(\s*(?:\$\{|["'`]\s*\+)/i.test(raw(resolve(sql))))
    )
      fail("d1/bind-budget");
  }
  function brittle(n: Node) {
    const id = "test/no-brittle-scale-assertions";
    if (
      ast.isConditionalExpression(n) &&
      /\.slug\s*===?\s*['"][a-z0-9-]+['"]/.test(raw(n.condition)) &&
      /\b(?:put_file|fetch_file|create_upload|complete_upload|get_file|create_link)\b/.test(
        raw(n.whenTrue) + raw(n.whenFalse),
      )
    )
      fail(id);
    if (
      ast.isCallExpression(n) &&
      ast.isPropertyAccessExpression(n.expression) &&
      raw(n.expression.name) === "indexOf" &&
      /^(?:css|style|stylesheet)$/i.test(raw(n.expression.expression))
    )
      fail(id);
    if (
      ast.isCallExpression(n) &&
      ast.isPropertyAccessExpression(n.expression) &&
      /^to[A-Z]/.test(raw(n.expression.name))
    ) {
      const method = raw(n.expression.name),
        subject = n.expression.expression;
      if (
        !ast.isCallExpression(subject) ||
        raw(subject.expression) !== "expect" ||
        !subject.arguments[0]
      )
        return;
      const value = raw(subject.arguments[0]),
        expected = n.arguments[0];
      if (!expected) return;
      const literal = raw(resolve(expected));
      const size =
        /^(toBe|toEqual|toStrictEqual|toHaveLength|toHaveBeenCalledTimes)$/.test(
          method,
        ) && /^\d+$/.test(literal);
      const global =
        (/\.result\.tools(?:\.length)?$/.test(value) &&
          !/^fixture\./.test(value)) ||
        /\b(?:toolCount|serviceCount|allTools|anonymous\w*|mcpPaths|serviceSlugs|toolIds|catalogTools)\b/i.test(
          value,
        ) ||
        /^(?:Object\.(?:keys|values)\()?(?:services|catalog|meta|tools|challenges|paths|endpoints|routes|status|providers)\)?(?:\.(?:length|size))?$/.test(
          value,
        ) ||
        /^(?:catalog|services)\.(?:map|flatMap|reduce)\(/.test(value) ||
        /^(?:root|all|global)\w*\.total$/.test(value);
      if (
        size &&
        (global ||
          (path.endsWith("/smoke.test.ts") &&
            /^(n|count|calls|fetch)$/.test(value)))
      )
        fail(id);
      if (
        /^(toBe|toBeLessThan|toBeLessThanOrEqual)$/.test(method) &&
        /^\d+$/.test(literal)
      ) {
        const bytes = Number(literal);
        if (
          /measureSearchPage\(.*\)\.pageBytes$/.test(value) &&
          bytes > 0 &&
          bytes !== 24576 &&
          bytes % 1024 !== 0
        )
          fail(id);
        if (
          /^Buffer\.byteLength\(/.test(value) &&
          bytes > 0 &&
          bytes % 1024 !== 0 &&
          bytes % 1000 !== 0
        )
          fail(id);
      }
      if (
        /^(toContain|toMatch)$/.test(method) &&
        /^(?:css|style|stylesheet)$/i.test(value) &&
        /(?:#[a-z][\w-]*|\.[a-z][\w-]*\s*\\?\{|--[\w-]+\s*:\s*#[0-9a-f]{3,8}|\\\s*\\?\{|\\s\*\\\{)/i.test(
          literal,
        )
      )
        fail(id);
      if (
        /^(toEqual|toStrictEqual)$/.test(method) &&
        /tomato-novel/.test(literal) &&
        /files/.test(literal) &&
        /bilibili/.test(literal) &&
        /netease-music/.test(literal)
      )
        fail(id);
      if (
        /\.includes\(.*(?:manage|account)|\baccount\b|\.echo\b/.test(value) &&
        /slug\s*===?\s*['"]tomato-novel/.test(literal)
      )
        fail(id);
      if (/apps\/bilibili\/(?:status|poll)/.test(value) && literal === "404")
        fail(id);
    }
    if (
      ast.isIfStatement(n) ||
      ast.isForOfStatement(n) ||
      (ast.isCallExpression(n) &&
        ast.isPropertyAccessExpression(n.expression) &&
        ["forEach", "every", "filter", "map"].includes(raw(n.expression.name)))
    ) {
      const condition = ast.isCallExpression(n)
        ? raw(n)
        : raw(resolve(n.expression));
      if (!/tomato-novel|bilibili/.test(condition)) return;
      const block = raw(n);
      const excluded =
        /!==?|!.*includes/.test(condition) && /tomato-novel/.test(condition);
      const fixed =
        /bilibili/.test(condition) && /netease-music/.test(condition);
      if (
        (excluded || fixed) &&
        /expect\(|\.every\(/.test(block) &&
        /\becho\b|account|provider|["']manage["']/i.test(block)
      )
        fail(id);
    }
  }
  const isTest = path.startsWith("tests/") || /\.test\.tsx?$/.test(path);
  const checksTypes = /^(gateway|servers|shared|web)\//.test(path) && !isTest;
  const directives =
    /^[\t ]*(?:\/\/\/?|\/\*+|\*)[\t ]*(@ts-(ignore|nocheck|expect-error))\b/gm;
  for (const match of src.matchAll(directives)) {
    if (isTest && match[2] === "expect-error") continue;
    if (
      suppressionExemptions.noCheckJ3Ports.has(path) &&
      match[2] === "nocheck"
    ) {
      usedExemption?.("noCheckJ3Ports", path);
      continue;
    }
    fail("ts/no-suppression", match.index + match[0].indexOf("@"));
  }
  const checksDoubleCast =
    path.startsWith("gateway/adapters/") ||
    path === "gateway/router.ts" ||
    path.startsWith("servers/tomato-novel/tools/") ||
    path.startsWith("servers/tomato-novel/protocol/") ||
    /^servers\/netease-music\/(tools\.ts|(?:tools|protocol)\/)/.test(path);
  return (n: Node) => {
    if (checksTypes && n.kind === ast.SyntaxKind.AnyKeyword) {
      if (path === suppressionExemptions.explicitAny)
        usedExemption?.("explicitAny", path);
      else fail("ts/no-explicit-any");
    }
    if (checksDoubleCast && ast.isAsExpression(n)) {
      let inner = n.expression;
      while (ast.isParenthesizedExpression(inner)) inner = inner.expression;
      if (
        ast.isAsExpression(inner) &&
        inner.type.kind === ast.SyntaxKind.UnknownKeyword
      ) {
        if (path === suppressionExemptions.doubleCast)
          usedExemption?.("doubleCast", path);
        else fail("ts/no-double-cast");
      }
    }
    if (isTest) return brittle(n);
    if (ast.isCallExpression(n) && path !== sqlHelperPath) budget(n);
    if (!/^(gateway|servers|shared)\//.test(path)) return;
    if (
      path !== sqlHelperPath &&
      ast.isCallExpression(n) &&
      ast.isPropertyAccessExpression(n.expression) &&
      (raw(n.expression.name) === "prepare" ||
        (raw(n.expression.name) === "exec" && n.arguments.length > 1)) &&
      n.arguments[0]
    ) {
      const query = queryText(n.arguments[0]).replace(
        /'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g,
        "",
      );
      if (/\?[\s\S]*\?/.test(query)) fail("sql/positional");
    }
    const message = (x: Node) =>
      [raw(x), raw(resolve(x))].some((v) => /^(?:[\w?.]+\.)?message$/.test(v));
    if (
      (ast.isSwitchStatement(n) && message(n.expression)) ||
      (ast.isBinaryExpression(n) &&
        /^(===?|!==?)$/.test(raw(n.operatorToken)) &&
        [n.left, n.right].some(message) &&
        [n.left, n.right].some(
          (x) => ast.isStringLiteralLikeNode(x) && x.text.length > 0,
        )) ||
      (ast.isCallExpression(n) &&
        ast.isPropertyAccessExpression(n.expression) &&
        /^(test|exec)$/.test(raw(n.expression.name)) &&
        n.arguments.some(
          (arg) =>
            message(arg) || /^(?:[\w?.]+\.)?(?:hint|error)$/.test(raw(arg)),
        ))
    )
      fail("failure/by-code");
    if (
      ast.isCallExpression(n) &&
      ast.isPropertyAccessExpression(n.expression) &&
      /^(includes|match|startsWith|endsWith)$/.test(raw(n.expression.name)) &&
      message(n.expression.expression)
    ) {
      // QuickJS diagnostic renders a small allowlist after the code has already been chosen.
      if (
        path === suppressionExemptions.failureByCode &&
        raw(n.expression) === "message.match"
      )
        usedExemption?.("failureByCode", path);
      else fail("failure/by-code");
    }
  };
}
