import { posix } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = "README.md";
const pathFor = (slug: string) => "servers/" + slug + "/README.md";
const base = "https://mcp.isok.dev/mcp";
const links = (line: string) =>
  [...line.matchAll(/(?:\]\(|(?:href|src|srcset)=["'])([^"')\s#]+)/g)]
    .map((m) => m[1]!)
    .filter((s) => !s.includes(":"));
const resolve = (path: string, link: string) =>
  posix.join(posix.dirname(path), link);
export function readDocs() {
  const docs: Record<string, string> = {};
  for (const path of [root, ...readdirSync("servers").map(pathFor)]) {
    if (!existsSync(path)) continue;
    const body = readFileSync(path, "utf8");
    docs[path] = body;
    for (const link of links(body)) {
      const target = resolve(path, link);
      if (
        !target.startsWith("../") &&
        !target.endsWith("README.md") &&
        existsSync(target)
      )
        docs[target] = "";
    }
  }
  return docs;
}
function aiBinding(line: string, index: number) {
  const left = line.slice(0, index);
  const right = line.slice(index + 2);
  if (
    /[.`'"$=\[{]\s*$/.test(left) ||
    /^\s*(?:\??\.\s*[\w$\[]|\[|[=`'"(]|:\s*["'{])/.test(right) ||
    /^\s*AI\s*$/.test(line) ||
    /(?:^|\s)(?:const|let|var|export|env)\s+$/.test(left) ||
    /`[^`]*$/.test(left.replace(/`[^`]*`/g, "")) ||
    /<(?:code|pre)\b[^>]*>[^<]*$/i.test(left)
  )
    return true;
  const before = left
    .split(/[，。；,;!?！？]/)
    .pop()!
    .replace(/\*/g, "");
  const after = right.split(/[，。；,;!?！？]/)[0]!;
  return (
    /绑定名|环境变量|变量名|\bbindings?\b|\benv(?:ironment)?\s+var/i.test(
      before + "AI" + after,
    ) ||
    /绑定\s*(?:配置|设置|设)?\s*(?:为|是|[:：=|])?\s*$/.test(before) ||
    /^\s*(?:作为|用作|是|为|的)?\s*绑定/.test(after)
  );
}

export function lintReadmes(
  docs: Record<string, string>,
  registry: readonly { slug: string }[],
  tools: readonly { service: string; name: string }[],
  bindings: ReadonlySet<string>,
) {
  const errors: string[] = [];
  const active = registry
    .filter((s) => tools.some((t) => t.service === s.slug && t.name !== "echo"))
    .map((s) => s.slug);
  const rows = new Set<string>(),
    features = new Set<string>();
  const slugs = registry.map((s) => s.slug);
  for (const path of new Set([
    root,
    ...slugs.map(pathFor),
    ...Object.keys(docs).filter((p) => /^servers\/[^/]+\/README\.md$/.test(p)),
  ])) {
    const body = docs[path];
    if (!body) {
      errors.push(path + ":1 missing-doc → 补齐服务文档");
      continue;
    }
    let direct = false;
    let fence: string | undefined;
    const owner = path.split("/")[1];
    for (const [i, line] of body.split("\n").entries()) {
      const fail = (rule: string, fix: string) =>
        errors.push(path + ":" + (i + 1) + " " + rule + " → " + fix);
      if (
        /file:\/\/\/|(?:^|[^a-zA-Z0-9])(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|var|opt|Volumes|usr|etc)\/|~\/(?!\.cursor\/mcp\.json))/.test(
          line,
        )
      )
        fail("local-path", "移除本机路径");
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker && !fence) fence = marker;
      else if (
        marker &&
        fence &&
        marker.startsWith(fence) &&
        line.trim() === marker
      )
        fence = undefined;
      for (const match of line.matchAll(/\b[A-Z][A-Z0-9_]+\b/g)) {
        const token = match[0];
        if (!bindings.has(token)) continue;
        if (token === "AI" && !fence && !aiBinding(line, match.index)) continue;
        fail("binding", "移除内部变量名");
      }
      if (
        /\d+\s*(?:个|项)?\s*(?:精简|可用|业务|只读|写入|MCP\s*)?工具|\d+\s*只读\s*[+、和]\s*\d+\s*写/.test(
          line.replace(/[*_\x60]/g, ""),
        )
      )
        fail("volatile-count", "移除工具库存数字");
      for (const link of links(line))
        if (!Object.hasOwn(docs, resolve(path, link)))
          fail("link", "修复相对链接 " + link);
      const addresses = [
        ...line.matchAll(
          /https:\/\/mcp\.isok\.dev\/mcp(?:\/[\w-]+)?(?![\w/-])/g,
        ),
      ].map((m) => m[0]);
      if (path !== root) {
        direct ||= addresses.includes(base + "/" + owner);
        continue;
      }
      if (/^\|/.test(line) && addresses.length && !/^\|\s*:?-/.test(line)) {
        const slug = addresses[0]?.slice(base.length + 1) || "";
        const target = slug ? pathFor(slug) : "#";
        if (
          addresses.length !== 1 ||
          rows.has(slug) ||
          !line.includes("](" + target) ||
          (slug &&
            (!slugs.includes(slug) ||
              (line.includes("占位") && active.includes(slug))))
        )
          fail(
            "service-table",
            "核对唯一地址、占位标记和文档 " + (slug || "聚合入口"),
          );
        rows.add(slug);
      }
      if (line.startsWith("- ")) {
        const slug = line.match(
          /^- \[[^\]]+\]\(servers\/([\w-]+)\/README\.md\)/,
        )?.[1];
        if (slug) {
          if (features.has(slug) || !active.includes(slug))
            fail("capability", "仅列实际业务服务 " + slug);
          features.add(slug);
        }
      }
    }
    if (path !== root && (!direct || !slugs.includes(owner!)))
      errors.push(path + ":1 direct → 核对直连地址 " + owner);
  }
  for (const slug of ["", ...slugs])
    if (!rows.has(slug))
      errors.push(root + ":1 service-table → 补齐 " + (slug || "聚合入口"));
  for (const slug of active)
    if (!features.has(slug)) errors.push(root + ":1 capability → 补齐 " + slug);
  return errors;
}
