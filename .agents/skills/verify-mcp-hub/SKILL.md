---
name: verify-mcp-hub
description: MCP Hub 单人 OAuth 网关的增量验证、终验与接线花园门户自检。
---

使用 Node 24，初装执行 `npm ci --ignore-scripts`。将 `git diff --name-only HEAD` 和 `git ls-files --others --exclude-standard` 的结果对照同目录 `feature-map.json`，合并受影响路径的命令。迭代只跑相关检查，多模块或未命中映射时执行完整终验。本地验证使用模拟 D1、会话、存储及上游，不读取 `.env`，不触碰生产数据。

## 契约与提交门禁

- 以 `shared/services.ts` 和 `gateway/adapters/index.ts` 核对服务与适配器。当前单 Worker 承载全部 `inline` 服务，无独立服务入口。仅含 `echo` 的服务按占位契约验证。业务工具总数读取 `catalog/index.ts` 的 `toolCount`。
- 工具、服务或 `instructions` 变化后执行 `npm run catalog`，审查 `catalog/tools.json` 和 `catalog/meta.json`。暂存目录快照时，`.githooks/pre-commit` 依次执行 `scripts/prompt-lint.ts --staged` 和 `scripts/prompt-review.ts`。文案被阻断时修正源文件，重新生成并暂存。
- 修改 `AGENTS.md` 时跑 `npm run lint` 和 `npm test -- tests/agents.test.ts`。离线规则随 lint 进入 CI。提交时保持工作区与暂存文档一致，钩子禁止删除文档，依次执行 `scripts/agents-lint.ts --staged` 和 `scripts/agents-review.ts`。两路语义审稿均由本机 magpie 完成，失败须修正后重提，禁止跳过钩子。

## 网关与存储

- 主库 `DB` 与番茄库 `TOMATO_DB` 分别按 `gateway/migrations/`、`gateway/migrations-tomato/` 的文件顺序在本地应用迁移，以迁移结果核对表结构。检查历史用量保留、父子调用共享 trace、参数脱敏、明细清理与日汇总。
- 验证匿名 MCP 被拒、OAuth 令牌仅限对应入口、协议协商与未知工具拒绝。身份只匹配 GitHub 数字 ID，`/api/me` 限本人会话，写操作校验同源 Origin 和 CSRF 令牌。
- 番茄验证 DO 凭证加密、账号绑定、整书归档、永久快照及 `LIBRARY` 私有桶的 `tomato/` 前缀隔离。
- `files` 当前 11 个工具，含 `fetch_file`。运行 `npm test -- tests/unit/files.test.ts tests/unit/fetch-file.test.ts`，核对外链与重定向校验、上传与并发预留、取消清理、预览作用域、下载域隔离、Range、撤销、过期和 R2 记账。

## 门户自检

- 改动 `web/jsx`、`web/content`、`web/views` 或构建链时先跑 `npm run typecheck`，再跑 `npm test -- tests/unit/jsx.test.tsx tests/lint.test.ts tests/unit/assets.test.ts`。检查 TSX 转义、目录导入、授权页占位符、字体预加载顺序、HTML 字节与浏览器入口依赖。`npx tsx scripts/build.ts --consent` 应能脱离 `dist` 单独运行。
- `npm run build` 后核对 `dist` 的 HTML、CSS 和 `build/oauth-consent.ts`、`build/auth-error.ts` 的本地资源。回环预览 `/`、`/servers`、`/servers/:slug`、`/account`，未登录的 `/api/me` 模拟 401。
- `/authorize` 按 `gateway/oauth/authorize.ts` 为 `#oauth-consent` 注入编码后的模拟值，覆盖无效、拒绝等待、超时和失败结束态。检查 GitHub 与授权 GET 异常页、未知路径 404、no-transform 和安全响应头，对照 `shared/security.ts` 的 `publicCsp` 与 `consentCsp`。
- 用 ego-lite 在 1440×900 和 390×844 检查上述页面、目录数量、搜索、接入指引、字体、海报、动画播放、顶栏对齐与 CLS，确认无横溢、JS 错误或本站 CSP 违规。账户另加 3 档视口，检查零滚动及花签、抽屉与黑猫脸无重叠。花园交互变更另测空态、活跃与休眠、配对倒计时与关闭、注册后关闭、二次撤销、错误恢复与减少动效。证据仅放 `/tmp`。

## 终验与发布

- 执行 `npm run verify-mcp-hub`、`git diff --check`、`gitleaks dir --redact .` 和 `gitleaks git --redact --log-opts=--all`。
- 提交、推送和上线须明确授权。推送 `main` 会触发 `.github/workflows/ci.yml` 的 `verify` 和后续 `release`。仅迁移目录有变化时应用 D1 迁移，部署网关后用 `npx tsx scripts/smoke.ts` 核对健康检查、公开页面、下载域隔离和匿名 MCP 的 OAuth 挑战。
