# MCP Hub · Agent Guidelines

单人专属开源 MCP 聚合网关，使用 Node 24、TypeScript、Cloudflare Workers、D1 和 R2。

## 1. 不可妥协红线

### Never（绝对禁止）
- 禁止匿名调用 MCP 或访问私有数据。唯一身份严格匹配不可变的 GitHub 数字 ID `OWNER_GITHUB_ID`，MCP 只接受对应资源的 OAuth 令牌。
- 禁止读取 `.env`、回显或提交机密与个人信息、创建生产测试 Issue。私有签名不得进日志。
- 禁止 `git commit --no-verify` 或绕过 `scripts/lint.ts`、`.githooks/pre-commit` 的检查与审稿。
- 禁止修改已执行的 D1 迁移，保留 `gateway/wrangler.jsonc` 的完整 DO 迁移历史，包括已删除类的迁移。
- 禁止保留旧名、别名、双注册、双读缓存或废弃资产。保留 MCP、HTTP、OAuth 标准兼容，上游脏参数仅在适配层处理。
- 禁止引入多用户计费、免费或付费池、Credits、钱包、预扣、定价表、用户限流和网关成本熔断。只记录实际用量和参考估算，保留认证防滥用与源站保护。
- 不引入自定义端点、意见箱、Turnstile、独立 `/admin`、运行时配置表、HubLedger DO 或 Analytics Engine。
- 根与服务 `README.md` 只写用户功能与接入说明，禁止写本机路径、个人运维仓、VPS、内部绑定名或缓存版本。

### Ask First（须获明确批准）
- 本地验证不授予发布权限。提交、推送、合并、线上 D1 迁移、线上资源或 Secret 变更均须明确批准。
- 未明确要求时，不改动 `/account` 接线花园的结构与视觉，相关实现见 `web/styles/garden.css` 和 `web/client/account.ts`。
- 跨模块重构、新增 Secret 或更改服务 `kind` 前先说明影响范围并取得批准。

### Always（默认遵守）
- 凭证通过平台 Secret 管理。`/api/me` 仅限本人会话，写操作校验同源 Origin 和 CSRF 令牌。
- 临时验证脚本、截图与快照放 `/tmp`，不放仓库内。
- 工具、`instructions` 或服务契约变更后执行 `npm run catalog`，一并审查 `catalog/tools.json` 与 `catalog/meta.json`。

## 2. 仓库真相源（按需读取）

- 服务清单以 `shared/services.ts` 为准，适配器见 `gateway/adapters/index.ts`。核对目录中的实际工具，只有 `echo` 的服务是占位服务。
- 工具契约见 `servers/` 下各服务的 `manifest.ts` 与 `tools.ts`。业务工具总数读取 `catalog/index.ts` 的 `toolCount`。
- `/mcp` 仅暴露 `search_tools` 和 `run_code`，跨服务用 `service.tool`。`/mcp/<slug>` 使用短名。认证、协议协商与执行见 `gateway/mcp/`、`gateway/codemode/`、`gateway/router.ts`。
- 主库 `DB` 和番茄库 `TOMATO_DB` 的表结构分别看 `gateway/migrations/` 和 `gateway/migrations-tomato/`。绑定与定时任务见 `gateway/wrangler.jsonc`、`gateway/worker.ts`。
- 临时桶 `FILES` 仅由 `gateway/policy/files.ts` 访问。永久私有桶 `LIBRARY` 仅由 `gateway/policy/library.ts` 访问，限 `tomato/` 前缀，禁止公开。下载域隔离见 `gateway/download.ts`。
- 服务开关与文件期限见 `shared/policy.ts`。番茄模块说明见 `servers/tomato-novel/README.md`。
- 门户视图入口是 `web/views/render.tsx`，样式、文案与客户端分别在 `web/styles/`、`web/content/`、`web/client/`。
- 架构、Wrangler、JSX、样式与产物检查见 `scripts/lint.ts`。工具文案与本文的离线规则分别见 `scripts/prompt-lint.ts` 和 `scripts/agents-lint.ts`。

## 3. 人工约定

- 字段用英文 `snake_case`，采用 `z.strictObject` 和对象输出。分页用 `limit` 配合 `offset/next_offset` 或 `cursor/next_cursor`。成功返回新鲜度，失败按 `code` 分类。
- 输出结构变化时升级对应缓存版本。
- 新增服务同步更新清单、适配器、策略、目录、门户文案、`shared/tool-keywords.ts` 与测试。
- 路子 1（单挂伴随文件工具）**已拍板、待重建首个涉及文件输入或输出的业务服务时一并实现，不提前搭脚手架**。声明文件输入或输出的业务服务单挂 `/mcp/<slug>` 时，网关自动伴随暴露最小 `files` 工具集 `put_file`、`fetch_file`、`create_upload`、`complete_upload`、`get_file`、`create_link`，复用其实现、配额与安全护栏。
- 路子 1 实施时，业务工具的文件输入输出只认 `file_id`，不重复定义 `file_id | url | base64` 联合参数，不自动签发公网下载短链。根入口 `/mcp` 已含完整 `files`，禁止重复注册。

## 4. 命令与验证

- 初装用 `npm ci --ignore-scripts`。执行 `git config core.hooksPath .githooks` 启用本地钩子。
- 暂存目录快照或本文时，提交钩子依次执行对应的离线检查与本机 magpie 独立审稿。
- 静态检查用 `npm run lint`、`npm run typecheck`。目录校验用 `npm run catalog:check`。
- `npm test` 先构建授权页再运行 Vitest。`npm run build` 构建门户，`npm run dry` 执行 Wrangler dry-run。
- 增量验证与门户视觉自检见 `.agents/skills/verify-mcp-hub/SKILL.md`，模块现状与表结构以本文第 2 节指向的源码为准。
- 终验执行 `npm run verify-mcp-hub`、`git diff --check`、`gitleaks dir --redact .` 和 `gitleaks git --redact --log-opts=--all`。
- 发布前核对代码与视觉审查、迁移、绑定、认证配置及回滚点。发布流程见 `.github/workflows/ci.yml`，部署网关后用 `scripts/smoke.ts` 验收。禁止开启 `workers_dev`、`preview_urls` 或在发布时改写域名。
