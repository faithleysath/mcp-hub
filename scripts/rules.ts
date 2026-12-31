export type RuleKind = "invariant" | "guardrail";
export type RuleDefinition = {
  kind: RuleKind;
  fix: string;
};
export const rules = {
  "sql/positional": {
    kind: "invariant",
    fix: "手写多个 SQL ? 容易绑定错位，改用 shared/d1.ts 的 sql tagged template 就地插值。",
  },
  "d1/bind-budget": {
    kind: "invariant",
    fix: "动态 IN 改用 shared/d1.ts 的 selectByIds，单条绑定不超过 100。",
  },
  "d1/registration": {
    kind: "invariant",
    fix: "对齐 gateway/env.ts 和 Wrangler 绑定、目标及 gateway 内独立迁移目录。",
  },
  "migration/append-only": {
    kind: "invariant",
    fix: "检查 Git 基线，恢复原 SQL 与完整 DO 历史，仅在末尾追加。",
  },
  "catalog/coverage": {
    kind: "invariant",
    fix: "对齐服务目录、manifest、适配器、工具和关键词，删除残留 echo，运行 npm run catalog。",
  },
  "imports/service-owner": {
    kind: "invariant",
    fix: "只导入本服务实现，跨服务能力由端口注入，装配点只导入公开入口。",
  },
  "account/coverage": {
    kind: "invariant",
    fix: "账号展示声明和同 slug provider 必须成对登记。",
  },
  "catalog/reserved-name": {
    kind: "invariant",
    fix: "避开 oauth、call、raw、api、hub、inspect_calls、report_andon 及连字符转下划线后的同名键。",
  },
  "tool/effect": {
    kind: "invariant",
    fix: "通过 readTool 或 writeTool 声明四项 hints 与确认策略，写入禁止自动重放。",
  },
  "failure/by-code": {
    kind: "guardrail",
    fix: "按 code 或 reason 分类，将安全提示留在渲染层。",
  },
  "ts/no-explicit-any": {
    kind: "guardrail",
    fix: "用 Zod 推导类型、unknown 窄化或具体 DTO 替代 any。",
  },
  "ts/no-suppression": {
    kind: "guardrail",
    fix: "修复类型根因，禁止在业务代码中抑制编译器诊断。",
  },
  "ts/no-double-cast": {
    kind: "guardrail",
    fix: "在 RPC 或 adapter 边界提供强类型包装或类型守卫，移除双重强转。",
  },
  "test/no-brittle-scale-assertions": {
    kind: "guardrail",
    fix: "从 manifest.tools.length/e.fileIO/catalog 派生断言，引用 searchPageBudget 常量替代贴身字节上限，移除 CSS 声明/选择器字面断言并将结构校验收口到 scripts/build.ts；独立夹具显式命名为 fixture。",
  },
  verifyIndex: {
    kind: "guardrail",
    fix: "同步 .agents/skills/verify-mcp-hub/features/ 与 features/README.md 索引。",
  },
  "rules/unused": {
    kind: "guardrail",
    fix: "删除 scripts/rules.ts 中全仓门禁脚本已不再引用的僵尸规则，或恢复其真实检查入口。",
  },
  "lint/stale-exemption": {
    kind: "guardrail",
    fix: "删除已无对应目标文件、目录或已不再包含抑制指令的僵尸豁免条目（见 scripts/static-rules.ts 的 pathExemptions 或 scripts/lint.ts 的 policyOwners）。",
  },
  "feature-map/prefix-overlap": {
    kind: "guardrail",
    fix: "消除 .agents/skills/verify-mcp-hub/feature-map.json 中的重复路径或宽前缀吞没（拆分宽目录为具体子目录或文件；仅允许 discovery-execution 引用 servers/<slug>/manifest.ts 与所属服务目录 servers/<slug>/ 并存）。",
  },
  "feature-map/dead-path": {
    kind: "guardrail",
    fix: "删除或更新 .agents/skills/verify-mcp-hub/feature-map.json 中已不存在、为空目录或类型不匹配的路径（目录需以 / 结尾，文件不加 /）。",
  },
  "feature-map/unmapped-test": {
    kind: "guardrail",
    fix: "将新增测试文件补充到 .agents/skills/verify-mcp-hub/feature-map.json 对应风险域的 paths；若属工具链或门禁专测，则在 scripts/verify-plan.ts 的 toolingPattern 中显式登记。",
  },
  files: {
    kind: "invariant",
    fix: "通过 gateway/policy/files.ts 访问 FILES。",
  },
  library: {
    kind: "invariant",
    fix: "通过 gateway/policy/library.ts 访问 LIBRARY。",
  },
  "credential-vault": {
    kind: "invariant",
    fix: "仅 gateway/policy/app-accounts.ts 可读取 CREDENTIAL_ENC_KEY，请改用 createAppAccountPort 管理凭证或 vaultConfigured 检查配置。",
  },
  import: {
    kind: "invariant",
    fix: "检查分层依赖，移除越界导入。",
  },
  signal: {
    kind: "invariant",
    fix: "向 fetch 传递 signal。",
  },
  redirect: {
    kind: "invariant",
    fix: "使用手动重定向。",
  },
  headers: {
    kind: "invariant",
    fix: "按白名单建立新 Headers。",
  },
  cache: {
    kind: "invariant",
    fix: "仅在适配器访问缓存。",
  },
  ai: {
    kind: "invariant",
    fix: "仅 gateway/upstreams/review.ts 可调用 Workers AI 的 AI.run。",
  },
  dom: {
    kind: "invariant",
    fix: "使用安全 DOM API。",
  },
  jsx: {
    kind: "invariant",
    fix: "检查允许的 JSX 标签与属性。",
  },
  raw: {
    kind: "invariant",
    fix: "使用安全 JSX 输出。",
  },
  "web-layer": {
    kind: "guardrail",
    fix: "将视图与客户端代码放入对应目录。",
  },
  "web-zod": {
    kind: "guardrail",
    fix: "浏览器仅导入 DTO 类型。",
  },
  "no-mcp-sdk": {
    kind: "invariant",
    fix: "移除运行时 MCP SDK 依赖。",
  },
  "server-contract": {
    kind: "invariant",
    fix: "恢复服务入口契约。",
  },
  "style-grain": {
    kind: "guardrail",
    fix: "纹理仅由 base.css 管理。",
  },
  "style-keyframes": {
    kind: "guardrail",
    fix: "将关键帧移至顶层。",
  },
  "style-width": {
    kind: "guardrail",
    fix: "采用已登记的断点。",
  },
  "style-layer": {
    kind: "guardrail",
    fix: "页面样式移入页面文件。",
  },
  "style-motion": {
    kind: "guardrail",
    fix: "在基础样式统一处理减弱动效。",
  },
  "style-font": {
    kind: "guardrail",
    fix: "使用字体变量。",
  },
  "style-color": {
    kind: "guardrail",
    fix: "使用调色板变量。",
  },
  wrangler: {
    kind: "invariant",
    fix: '核对网关资源、定时任务与禁用预览配置。可省略 ai，配置时仅允许 ai 为 { "binding": "AI" }。',
  },
  cycles: {
    kind: "guardrail",
    fix: "拆除运行时依赖环。",
  },
  prettier: {
    kind: "guardrail",
    fix: "运行 prettier --write 修复对应文件。",
  },
  lintAllPrompts: {
    kind: "invariant",
    fix: "运行 tsx scripts/prompt-lint.ts 检查工具提示。",
  },
  lintReadmes: {
    kind: "guardrail",
    fix: "按服务清单核对 README 地址、能力和链接。",
  },
  lintAgentsDoc: {
    kind: "guardrail",
    fix: "运行 tsx scripts/agents-lint.ts 检查文档。",
  },
  unsafe: {
    kind: "invariant",
    fix: "移除不安全 CSP 指令。",
  },
  inline: {
    kind: "invariant",
    fix: "将内联脚本和样式提取为外部文件。",
  },
} satisfies Record<string, RuleDefinition>;
export type RuleId = keyof typeof rules;
export function diagnostic(
  rule: RuleId,
  path: string,
  position = "#",
  observed = rule as string,
) {
  const def = rules[rule];
  return {
    rule,
    kind: def.kind,
    path,
    position,
    observed,
    fix: def.fix,
    verify: rule.startsWith("catalog/")
      ? "npm run catalog:check && npm run lint"
      : "npm run lint",
  };
}
export type Diagnostic = ReturnType<typeof diagnostic>;
