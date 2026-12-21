import { it, expect, afterAll } from "vitest";
import { API } from "typescript/sync";
import { lint, artifact, configErrors } from "../scripts/lint";
import { readFileSync } from "node:fs";
const api = new API();
afterAll(() => {
  api.close();
});
it.each([
  ["shared/x.ts", "import 'node:fs'", "import 'zod'", "import"],
  ["servers/a/a.ts", "import '../b/x'", "import './x'", "import"],
  [
    "servers/a/a.ts",
    "export * from '../../catalog'",
    "export * from '../../shared/x'",
    "import",
  ],
  [
    "gateway/mcp/x.ts",
    "import('../../servers/a')",
    "import('../adapters/a')",
    "import",
  ],
  ["gateway/mcp/x.ts", "import '../worker'", "import '../env'", "import"],
  [
    "web/client/x.ts",
    "import '../../gateway/x'",
    "import '../../shared/x'",
    "import",
  ],
  ...["build", "dist", "scripts"].map((n) => [
    "gateway/x.ts",
    "import '../" + n + "/x'",
    "import './x'",
    "import",
  ]),
  ...[
    "x.innerHTML",
    "x['outerHTML']",
    "x.insertAdjacentHTML()",
    "document.write()",
    "eval(code)",
    "new Function(code)",
    "x.cssText",
    "x.style.color",
  ].map((n) => ["web/client/x.ts", n, "x.textContent=value", "dom"]),
  [
    "gateway/x.ts",
    'fetch(url,{redirect:"error",signal})',
    'fetch(url,{redirect:"manual",signal})',
    "redirect",
  ],
  [
    "gateway/x.ts",
    "fetch(url)",
    "const init={signal}; fetch(url,init)",
    "signal",
  ],
  ["gateway/x.ts", "new Headers(r.headers)", "new Headers()", "headers"],
  ["gateway/x.ts", "env.AI.run()", "runAI()", "ai"],
  ["gateway/x.ts", "caches.default", "edgeCache()", "cache"],
])("%s rejects %s", (p, bad, good, rule) => {
  expect(lint(api, p, bad)).toContain(rule);
  expect(lint(api, p, good)).toEqual([]);
});
it("allows only the intended exits", () => {
  expect(
    lint(
      api,
      "gateway/adapters/x.ts",
      "import '../../servers/a'; caches.default",
    ),
  ).toEqual([]);
  expect(lint(api, "gateway/policy/ai.ts", "env.AI.run()")).toEqual([]);
});
it.each([
  "<style>",
  "<script>",
  "<a style=''>",
  "<b onclick=''>",
  "unsafe-inline",
  "unsafe-eval",
])("rejects %s", (s) => {
  for (const p of ["dist/index.html", "build/admin-html.ts"]) {
    expect(artifact(p, s)).not.toEqual([]);
    expect(artifact(p, '<script src="/x.js"></script>')).toEqual([]);
  }
});
it("keeps admin private", () => {
  expect(artifact("dist/admin.html", "")).toContain("admin-public");
  expect(artifact("build/admin-html.ts", "")).toEqual([]);
});
const w = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
it.each([
  "workers_dev",
  "preview_urls",
  "migrations",
  "d1_databases",
  "durable_objects",
])("guards %s", (k) => {
  expect(configErrors(w)).toEqual([]);
  expect(configErrors({ ...w, [k]: undefined })).not.toEqual([]);
});
it("checks tools and budget", () => {
  expect(configErrors(w, [], 9001)).toEqual(["expensive", "budget"]);
  expect(configErrors(w, undefined, 9000)).toEqual([]);
});
