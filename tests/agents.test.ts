import { lintReadmes } from "../scripts/readme-lint";
import { expect, it, vi } from "vitest";
import { agentsContext, lintAgentsDoc } from "../scripts/agents-lint";
import {
  agentsTicketKey,
  buildAgentsFacts,
  validAgentsTicket,
} from "../scripts/agents-review";
import { reviewConfig, requestReview } from "../scripts/prompt-review";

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
    root.replace("servers/alpha/README.md) | 业务", "servers/beta/README.md) | 业务"),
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

const config = { model: "test", base: new URL("http://127.0.0.1:3425") };
it("derives non-empty review anchors from repository metadata", () => {
  const facts = buildAgentsFacts();
  expect(facts.services.length).toBeGreaterThan(0);
  expect(facts.tool_counts_summary.total).toBeGreaterThan(0);
  expect(facts.lint_rules.length).toBeGreaterThan(0);
  expect(facts.ci_release_steps.length).toBeGreaterThan(0);
  expect(facts.active_env_names.length).toBeGreaterThan(0);
  expect(facts.package_scripts.length).toBeGreaterThan(0);
  expect(facts.top_level_dirs.length).toBeGreaterThan(0);
  expect(facts.migrations.do_tags.length).toBeGreaterThan(0);
  expect(Object.keys(facts.migrations).length).toBeGreaterThan(1);
});
it("reuses only an unchanged PASS with no blocks", () => {
  const facts = buildAgentsFacts();
  const key = agentsTicketKey(base, facts, config);
  const review = { verdict: "PASS", blocks: [], nits: [] };
  const ticket = { ...key, model: config.model, review };
  expect(validAgentsTicket(ticket, key)).toBe(true);
  for (const changed of [
    agentsTicketKey(base + "x", facts, config),
    agentsTicketKey(base, { ...facts, lint_rules: [] }, config),
    agentsTicketKey(base, facts, { ...config, model: "other" }),
    agentsTicketKey(base, facts, {
      ...config,
      base: new URL("http://localhost"),
    }),
  ])
    expect(validAgentsTicket(ticket, changed)).toBe(false);
  for (const bad of [
    null,
    {},
    { ...review, verdict: "FAIL" },
    {
      ...review,
      blocks: [{ location: "x", reason: "x", rule: "x", suggestion: "x" }],
    },
  ])
    expect(validAgentsTicket({ ...ticket, review: bad }, key)).toBe(false);
});
it("restricts both reviewers to local HTTP(S) and rejects invalid responses", async () => {
  try {
    for (const url of [
      "https://example.org",
      "file://localhost/path",
      "http://x@localhost",
      "http://localhost/?x",
      "http://localhost/#x",
    ]) {
      vi.stubEnv("MAGPIE_BASE_URL", url);
      expect(reviewConfig).toThrow();
    }
    vi.stubEnv("MAGPIE_BASE_URL", "http://[::1]:3425");
    expect(reviewConfig().base.hostname).toBe("[::1]");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    fetch
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    for (const content of ["invalid", "{}"])
      fetch.mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] }),
      );
    for (const message of ["timeout", "HTTP 500", undefined, "JSON 契约"])
      await expect(requestReview(config, "system", {})).rejects.toThrow(
        message,
      );
    expect(fetch.mock.calls[0]?.[1].redirect).toBe("error");
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
