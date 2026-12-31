import { lintReadmes } from "../scripts/readme-lint";
import { expect, it } from "vitest";
import { agentsContext, lintAgentsDoc } from "../scripts/agents-lint";
import { assessAgents } from "../scripts/review/agents";
import { projectTree } from "../scripts/review/project";
import { plan } from "../scripts/review/plan";
const base = `# Hub
## 边界
## 结构
## 契约
## 命令
`;
const ctx = agentsContext();
const lint = (extra: string) => lintAgentsDoc(base + extra, ctx);

it("counts Unicode scalars, UTF-8 bytes, physical and nonempty lines separately", () => {
  expect(lint("\n".repeat(95))).toEqual([]);
  expect(lint("x\n".repeat(80))).toEqual([]);
  expect(lint("😀".repeat(220))).toEqual([]);
  expect(lint("|" + "字".repeat(259))).toEqual([]);
  expect(lint(`[地址](${"a".repeat(300)})`)).toEqual([]);
  for (const extra of [
    "\n".repeat(96),
    "x\n".repeat(81),
    ("a".repeat(200) + "\n").repeat(18),
    ("字".repeat(200) + "\n").repeat(14),
  ])
    expect(lint(extra)).toEqual([expect.stringContaining("agents-budget")]);
});

it.each([
  ["line-length", ["😀".repeat(221), "|" + "a".repeat(260)]],
  [
    "markdown",
    ["- - duplicate", "* + item", "tail ", "a\tb", "```ts\ncode", "#### skip"],
  ],
  ["sections", ["# again", "## 红线", "## 临时"]],
  [
    "path-exists",
    [
      "`docs/`",
      "`shared/missing`",
      "`other/no.ts#L10-L20`",
      "`dist/`",
      "`build/generated.ts`",
      "`node_modules/x`",
      "```bash\n`gateway/no.ts`\n```",
    ],
  ],
  [
    "npm-script",
    ["npm run lint && npm run missing", "```sh\nnpm run typo\n```"],
  ],
  ["env-exists", ["`ELEVENLABS_API_KEY`", "绑定 `GHOST`", "`OWNER_GIT_ID`"]],
  [
    "no-volatile-counts",
    ["有17 个只读工具", "3 写工具", "files 11", "最终 12 表", "64 条上游接口"],
  ],
  [
    "no-local-path",
    ["/Users/example", "`/home/example`", String.raw`C:\example`],
  ],
] as const)("rejects agents-%s violations", (rule, examples) => {
  for (const extra of examples)
    expect(lint(extra), extra).toContainEqual(
      expect.stringContaining(`agents-${rule}:`),
    );
});
it("requires the four topics and ignores fenced Markdown examples", () => {
  expect(lintAgentsDoc(base.replace("结构", "其他"), ctx).join()).toContain(
    "agents-sections",
  );
  expect(
    lint(
      "```ts\n- - example\t\n# example\n`ghost/no.ts`\n" +
        "x".repeat(230) +
        "\n```\n### ok",
    ),
  ).toEqual([]);
});
it("distinguishes repository references from routes, placeholders, field pairs and protocols", () => {
  expect(
    lint(
      [
        "`shared/services.ts#L1-L3` `gateway/` `README.md` `https://host/home/a.ts` `mailto:x@y`",
        "`/api/me` `/mcp/<slug>` `/tmp` `.env` `offset/next_offset` `cursor/next_cursor`",
        "`servers/{slug}/tools.ts` `shared/*.ts` `servers/:slug/index.ts` `gateway/.../a.ts`",
        "身份 `OWNER_GITHUB_ID` 绑定 `FILES` `DB` `HTTP` `JSON` `CSRF` `FTS5` `OAUTH` `PKCE`",
        "Node 24 SHA-256 100 行 32 KiB v1–v6 npm ci && npm run catalog:check && npm test",
      ].join("\n"),
    ),
  ).toEqual([]);
});

const readmeBindings = (text: string) =>
  lintReadmes(
    { "README.md": "| https://mcp.isok.dev/mcp | [入口](#start) |\n" + text },
    [],
    [],
    new Set(["AI", "DB", "FILES", "CREDENTIAL_ENC_KEY"]),
  );

it.each([
  "让 AI 读番茄小说",
  "兼容主流 AI 客户端。",
  "Workers AI 自动审核",
  "Claude、Cursor、Codex 等 AI 客户端直接接入。",
  "用 `Claude` 接入 AI 客户端。",
  "使用 AI 整理歌单，绑定个人账号。",
])("accepts product prose: %s", (text) => {
  expect(readmeBindings(text)).toEqual([]);
});

it.each([
  "env.AI",
  "env?.AI",
  'env["AI"]',
  "AI.run",
  'AI?.["run"]()',
  '"binding": "AI"',
  "binding = 'AI'",
  "绑定名为 AI",
  "将 AI 作为环境变量名",
  "环境变量：AI",
  "配置 AI 绑定",
  "AI=enabled",
  "使用 `AI` 处理请求",
  "<code>AI</code>",
  "```ts\nconst model = AI\n```",
  "Workers AI 自动审核，调用 env.AI.run()",
  "请将绑定配置为 AI。",
  "将绑定设置为 AI。",
  "绑定：**AI**",
  "| 绑定 | AI |",
  "AI 客户端使用 DB 和 FILES",
  "AI 客户端使用 CREDENTIAL_ENC_KEY",
])("rejects internal binding references: %s", (text) => {
  expect(readmeBindings(text).join()).toContain(" binding →");
});

it("checks service tables, capabilities, local references and volatile counts with synthetic README fixtures", () => {
  const registry = [{ slug: "alpha" }, { slug: "beta" }];
  const syntheticTools = [{ service: "alpha", name: "list_items" }];
  const docs: Record<string, string> = {
    "README.md": [
      "# Hub",
      "## 服务说明",
      "- [Alpha](servers/alpha/README.md)",
      "## 任意标题与调换列序",
      "| 地址 | 文档 | 说明 |",
      "| --- | --- | --- |",
      "| `https://mcp.isok.dev/mcp` | [接入](#start) | 入口 |",
      "| `https://mcp.isok.dev/mcp/alpha` | [说明](servers/alpha/README.md) | 业务 |",
      "| `https://mcp.isok.dev/mcp/beta` | [说明](servers/beta/README.md) | 占位 |",
      "## start",
    ].join("\n"),
    "servers/alpha/README.md": "直连 https://mcp.isok.dev/mcp/alpha",
    "servers/beta/README.md": "直连 https://mcp.isok.dev/mcp/beta",
    LICENSE: "",
  };
  const bindings = new Set(["INTERNAL_BINDING"]);
  const check = (root: string, extraDocs?: Record<string, string>) =>
    lintReadmes(
      { ...docs, "README.md": root, ...extraDocs },
      registry,
      syntheticTools,
      bindings,
    ).join();
  const root = docs["README.md"]!;
  expect(
    check(
      root +
        "\n16 次调用、20 个文件、72 小时、~/.cursor/mcp.json、[许可](LICENSE)",
    ),
  ).toBe("");
  for (const r of [
    root.replace(/^\|.*mcp\/alpha.*$/m, ""),
    root.replace(/^\|.*mcp\/alpha.*$/m, "$&\n$&"),
    root.replace(
      "servers/alpha/README.md) | 业务",
      "servers/beta/README.md) | 业务",
    ),
    root.replace("| 业务 |", "| 占位 |"),
    root.replace(/^- \[Alpha\].*$/m, ""),
    root + "\n- [Beta](servers/beta/README.md)",
  ])
    expect(check(r)).toMatch(/service-table|capability/);
  for (const extra of [
    "<!-- /Users/test/a -->",
    "C:\\Users\\test",
    "file:///tmp/test",
    "<pre>INTERNAL_BINDING</pre>",
    "共 **18 个工具**",
    "13 只读 + 5 写",
    "2 个精简工具",
    "[链接](missing.md)",
  ])
    expect(check(root + "\n" + extra)).toMatch(
      /local-path|binding|volatile-count|link/,
    );
  expect(check(root, { "servers/alpha/README.md": "" })).toContain(
    "missing-doc",
  );
  expect(check(root, { "servers/alpha/README.md": "接入其他服务" })).toContain(
    "direct",
  );
});

it("limits facts to referenced configuration and keeps deployment unknown", async () => {
  const tree = await projectTree(["agents"], true);
  const task = tree.agents!;
  expect(task.facts.some((f) => f.id === "ci" && f.source === "unknown")).toBe(
    true,
  );
  expect(task.facts.every((f) => f.lines.length > 0)).toBe(true);
  expect(
    plan(tree, structuredClone(tree), [".github/workflows/ci.yml"]),
  ).toEqual([]);
  const changed = structuredClone(tree);
  changed.agents!.facts[0]!.value += " changed";
  expect(plan(tree, changed)).toHaveLength(1);
});
it("accepts short safety rules and labelled plans, rejects unsupported conflicts", () => {
  const task = {
    document: "禁止绕过检查。\n待实施审稿。\n服务为占位。",
    facts: [
      { id: "ci", source: "unknown" as const, value: "unknown", lines: [2] },
      {
        id: "service",
        source: "configuration" as const,
        value: "active",
        lines: [3],
      },
    ],
  };
  const finding = {
    kind: "conflict",
    severity: "block",
    quote: "占位",
    line: 3,
    factId: "service",
    reason: "冲突",
    fix: "核对状态",
  };
  const assess = (...findings: unknown[]) => assessAgents({ findings }, task);
  expect(assess().ok).toBe(true);
  expect(assess(finding).ok).toBe(false);
  expect(assess({ ...finding, kind: "plan", factId: null }).ok).toBe(false);
  for (const patch of [
    { kind: "other" },
    { line: 1 },
    { factId: null },
    { factId: "missing" },
    { line: 2, quote: "待实施", factId: "ci" },
    { quote: "编造" },
    { fix: "" },
  ])
    expect(() => assess({ ...finding, ...patch })).toThrow();
  expect(() => assessAgents({ findings: [], verdict: "PASS" }, task)).toThrow();
});
