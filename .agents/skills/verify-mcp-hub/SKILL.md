---
name: verify-mcp-hub
description: MCP Hub 单人 OAuth 网关的增量验证、终验与接线花园门户自检。
---
Node 24，初装 npm ci --ignore-scripts。用 git diff --name-only HEAD 和 git ls-files --others --exclude-standard 对照 feature-map.json 取命令并集。迭代只测受影响路径；多模块或未知路径终验 npm run verify-mcp-hub（lint、类型、目录、测试、构建、Wrangler dry-run）。只使用本地模拟 D1、会话、服务绑定及供应商，不读取 .env，不部署或触碰生产数据。

- 契约变化先 npm run catalog，审查 catalog/tools.json 和 catalog/meta.json；按 .githooks/pre-commit 核对 CATALOG_REVIEWED。业务总数来自 catalog/index.ts；检查 inline 无独立入口、外部入口完整、适配器覆盖、无运行时循环依赖。
- 按序执行 0001_init、0002_phase3、0003_garden_cleanup；验证历史用量无损、最终表见 AGENTS.md。对照 shared/models.ts 注册项和最终 D1 供应商 CHECK，检查 list_models、实际执行和记账一致、未知工具被拒绝。语音中断只发送一次、记 unknown。检查父子 trace、参数脱敏、30 天明细和 365 天日汇总。
- 匿名 MCP 拒绝、OAuth 限对应入口，GitHub 数字 ID 唯一；/api/me 只用本人会话，写操作校验 Origin 和 CSRF。检查六版协议协商、番茄结构化缓存、媒体串行与 UTC 日保护、交付开关、图片句柄作用域、下载域隔离、Range、撤销、过期、并发预留、停服清理及 R2 记账。
- 构建校验 dist HTML/CSS 与 build/oauth-consent.ts 的本地资源。预览用回环地址，映射 /、/servers、/servers/:slug、/account 至 dist 的 index 或对应 .html；/api/me 未登录模拟 401。/authorize 用 #oauth-consent 按 gateway/oauth/authorize.ts 注入模拟值并编码，另查无效态；分别使用 shared/security.ts 的 publicCsp、consentCsp。
- ego-lite 在 1440×900 和 390×844 检查上述页面、目录数量、搜索和接入指引；核对五个样式模块、字体、海报、零横溢、无 JS 错误和本站 CSP 违规。花园交互变更另测空态、活跃和休眠、花签、配对倒计时/关闭/注册后关闭、二次撤销、错误恢复与减少动效。证据仅放 /tmp。
- 终验另跑 git diff --check、gitleaks dir --redact .、gitleaks git --redact --log-opts=--all。提交、推送和上线须另获授权。
