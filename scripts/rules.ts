export const rules: Record<string, string> = {
  "sql/positional":
    "手写多个 SQL ? 容易绑定错位，改用 shared/d1.ts 的 sql tagged template 就地插值。",
  "d1/bind-budget":
    "动态 IN 改用 shared/d1.ts 的 selectByIds，单条绑定不超过 100。",
  "d1/registration":
    "对齐 gateway/env.ts 和 Wrangler 绑定、目标及 gateway 内独立迁移目录。",
  "migration/append-only":
    "检查 Git 基线，恢复原 SQL 与完整 DO 历史，仅在末尾追加。",
  "catalog/coverage":
    "对齐服务目录、manifest、适配器、工具和关键词，删除残留 echo，运行 npm run catalog。",
  "imports/service-owner":
    "只导入本服务实现，跨服务能力由端口注入，装配点只导入公开入口。",
  "account/coverage": "账号展示声明和同 slug provider 必须成对登记。",
  "catalog/reserved-name":
    "避开 oauth、call、raw、api 及连字符转下划线后的同名键。",
  "tool/effect":
    "通过 readTool 或 writeTool 声明四项 hints 与确认策略，写入禁止自动重放。",
  "failure/by-code": "按 code 或 reason 分类，将安全提示留在渲染层。",
  "ts/no-explicit-any": "用 Zod 推导类型、unknown 窄化或具体 DTO 替代 any。",
  "ts/no-suppression": "修复类型根因，禁止在业务代码中抑制编译器诊断。",
  "ts/no-double-cast":
    "在 RPC 或 adapter 边界提供强类型包装或类型守卫，移除双重强转。",
  "test/no-brittle-scale-assertions":
    "从 manifest.tools.length/e.fileIO/catalog 派生断言，引用 searchPageBudget 常量替代贴身字节上限，移除 CSS 声明/选择器字面断言并将结构校验收口到 scripts/build.ts；独立夹具显式命名为 fixture。",
  verifyIndex:
    "同步 .agents/skills/verify-mcp-hub/features/ 与 features/README.md 索引。",
  files: "通过 gateway/policy/files.ts 访问 FILES。",
  library: "通过 gateway/policy/library.ts 访问 LIBRARY。",
  "credential-vault":
    "仅 gateway/policy/app-accounts.ts 可读取 CREDENTIAL_ENC_KEY，请改用 createAppAccountPort 管理凭证或 vaultConfigured 检查配置。",
  import: "检查分层依赖，移除越界导入。",
  signal: "向 fetch 传递 signal。",
  redirect: "使用手动重定向。",
  headers: "按白名单建立新 Headers。",
  cache: "仅在适配器访问缓存。",
  ai: "移除 AI 绑定调用。",
  dom: "使用安全 DOM API。",
  jsx: "检查允许的 JSX 标签与属性。",
  raw: "使用安全 JSX 输出。",
  "web-layer": "将视图与客户端代码放入对应目录。",
  "web-zod": "浏览器仅导入 DTO 类型。",
  "no-mcp-sdk": "移除运行时 MCP SDK 依赖。",
  "server-contract": "恢复服务入口契约。",
  "style-grain": "纹理仅由 base.css 管理。",
  "style-keyframes": "将关键帧移至顶层。",
  "style-width": "采用已登记的断点。",
  "style-layer": "页面样式移入页面文件。",
  "style-motion": "在基础样式统一处理减弱动效。",
  "style-font": "使用字体变量。",
  "style-color": "使用调色板变量。",
  wrangler: "核对网关资源、定时任务与禁用预览配置。",
  cycles: "拆除运行时依赖环。",
  prettier: "运行 prettier --write 修复对应文件。",
  lintAllPrompts: "运行 tsx scripts/prompt-lint.ts 检查工具提示。",
  lintReadmes: "按服务清单核对 README 地址、能力和链接。",
  lintAgentsDoc: "运行 tsx scripts/agents-lint.ts 检查文档。",
  unsafe: "移除不安全 CSP 指令。",
  inline: "将内联脚本和样式提取为外部文件。",
};
export function diagnostic(
  rule: string,
  path: string,
  position = "#",
  observed = rule,
) {
  return {
    rule,
    path,
    position,
    observed,
    fix: rules[rule] ?? "检查对应契约。",
    verify: rule.startsWith("catalog/")
      ? "npm run catalog:check && npm run lint"
      : "npm run lint",
  };
}
export type Diagnostic = ReturnType<typeof diagnostic>;
