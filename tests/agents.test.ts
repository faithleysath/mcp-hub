import { lintReadmes, readDocs } from "../scripts/readme-lint";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import tools from "../catalog/tools.json";
import { services } from "../shared/services";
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
it("lints live AGENTS.md", () => {
  expect(lintAgentsDoc(readFileSync("AGENTS.md", "utf8"), ctx)).toEqual([]);
});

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
        "`/api/me` `/mcp/<slug>` `/tmp` `.env` `tomato/` `offset/next_offset` `cursor/next_cursor`",
        "`servers/{slug}/tools.ts` `shared/*.ts` `servers/:slug/index.ts` `gateway/.../a.ts`",
        "身份 `OWNER_GITHUB_ID` 绑定 `FILES` `DB` `HTTP` `JSON` `CSRF` `FTS5` `R2_ACCOUNT_ID`",
        "Node 24 SHA-256 100 行 32 KiB v1–v6 npm ci && npm run catalog:check && npm test",
      ].join("\n"),
    ),
  ).toEqual([]);
});
it("retires stale terms when their source returns", () => {
  for (const rule of ctx.staleRules) {
    const source = base + rule.term;
    expect(
      lintAgentsDoc(source, { ...ctx, exists: () => false }).join(),
    ).toContain("agents-stale-terms");
    if (rule.whenMissing)
      expect(
        lintAgentsDoc(source, {
          ...ctx,
          exists: (p) => p === rule.whenMissing,
        }),
      ).toEqual([]);
  }
  expect(ctx.staleRules.some((r) => r.term === "全英文机器契约")).toBe(
    tools.some((t) => /\p{Script=Han}/u.test(t.title + t.description)),
  );
  expect(ctx.staleRules.some((r) => r.term === "番茄 Worker")).toBe(
    services.some((s) => s.slug === "tomato-novel" && s.kind === "inline"),
  );
});

it("checks service tables, capabilities, local references and volatile counts in README files", () => {
  const docs = readDocs(),
    root = docs["README.md"]!;
  const check = (r: string) =>
    lintReadmes(
      { ...docs, "README.md": r },
      services,
      tools,
      ctx.envNames,
    ).join();
  expect(
    check(
      root +
        "\n16 次调用、20 个文件、72 小时、~/.cursor/mcp.json、[许可](LICENSE)",
    ),
  ).toBe("");
  for (const r of [
    root.replace(/^\|.*mcp\/netease-music.*$/m, ""),
    root.replace(/^\|.*mcp\/files.*$/m, "$&\n$&"),
    root.replace("详情文档](servers/files", "详情文档](servers/ai"),
    root.replace("占位服务", "视频下载"),
    root.replace(/^- \[网易云音乐\].*$/m, ""),
    root.replace(
      "### 核心特点",
      "- [视频](servers/bilibili/README.md)\n### 核心特点",
    ),
  ])
    expect(check(r)).toMatch(/service-table|capability/);
  for (const extra of [
    "<!-- /Users/test/a -->",
    "C:\\Users\\test",
    "file:///tmp/test",
    "<pre>TOMATO_DB</pre>",
    "OWNER_GITHUB_ID",
    "共 **18 个工具**",
    "13 只读 + 5 写",
    "2 个精简工具",
    "[链接](missing.md)",
  ])
    expect(check(root + "\n" + extra)).toMatch(
      /local-path|binding|volatile-count|link/,
    );
  const path = "servers/files/README.md";
  expect(
    lintReadmes({ ...docs, [path]: "" }, services, tools, ctx.envNames).join(),
  ).toContain("missing-doc");
  expect(
    lintReadmes(
      { ...docs, [path]: "接入其他服务" },
      services,
      tools,
      ctx.envNames,
    ).join(),
  ).toContain("direct");
});
const config = { model: "test", base: new URL("http://127.0.0.1:3425") };
it("derives review anchors from the live repository", () => {
  const facts = buildAgentsFacts();
  expect(facts.tool_counts_summary.total).toBe(tools.length);
  expect(facts.services).toEqual(
    services.map(({ slug, kind }) => ({
      slug,
      kind,
      is_placeholder_echo:
        tools
          .filter((t) => t.service === slug)
          .map((t) => t.name)
          .join() === "echo",
    })),
  );
  expect(facts.lint_rules).toEqual(
    expect.arrayContaining([
      "credential-vault",
      "style-keyframes",
      "lintAllPrompts",
      "lintAgentsDoc",
    ]),
  );
  expect(facts.ci_release_steps).toContain("Deploy gateway");
  expect(facts.active_env_names).toContain("OWNER_GITHUB_ID");
  expect(facts.package_scripts).toContain("verify-mcp-hub");
  expect(facts.top_level_dirs).toContain("gateway");
  expect(facts.migrations.do_tags).toContain("v1");
  expect(facts.migrations.DB).toContain("0001_init.sql");
  expect(facts.migrations.TOMATO_DB).toContain("0001_library.sql");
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
