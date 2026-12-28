---
name: verify-mcp-hub
description: MCP Hub 单人 OAuth 网关的增量验证、终验与接线花园门户自检。
---
Node 24，初装 npm ci --ignore-scripts。用 git diff --name-only HEAD 和 git ls-files --others --exclude-standard 对照 feature-map.json 取命令并集。迭代只测受影响路径；多模块或未知路径终验 npm run verify-mcp-hub（lint、类型、目录、测试、构建、Wrangler dry-run）。只使用本地模拟 D1、会话、服务绑定及供应商，不读取 .env，不部署或触碰生产数据。

- 契约变化先 npm run catalog，审查 catalog/tools.json 和 catalog/meta.json；提交时由 .githooks/pre-commit 对暂存目录执行 prompt-lint 和本机 magpie 独立审稿，阻断后修正文案并重新生成、暂存和提交。业务总数来自 catalog/index.ts；检查 inline 无独立入口、外部入口完整、适配器覆盖、无运行时循环依赖。
- 按序执行 0001_init、0002_phase3、0003_garden_cleanup；验证历史用量无损、最终表见 AGENTS.md。对照 shared/models.ts 注册项和最终 D1 供应商 CHECK，检查 list_models、实际执行和记账一致、未知工具被拒绝。语音中断只发送一次、记 unknown。检查父子 trace、参数脱敏、30 天明细和 365 天日汇总。
- 匿名 MCP 拒绝、OAuth 限对应入口，GitHub 数字 ID 唯一；/api/me 只用本人会话，写操作校验 Origin 和 CSRF。检查六版协议协商、番茄 DO 凭证加密、独立 TOMATO_DB/永久快照与内容寻址 R2、媒体串行与 UTC 日保护、交付开关、图片句柄作用域、下载域隔离、Range、撤销、过期、并发预留、停服清理及 R2 记账。
- 改动 web/jsx、content、views 或构建链：先 npm run typecheck，npm test -- tests/unit/jsx.test.tsx tests/lint.test.ts tests/unit/assets.test.ts，检查 TSX 转义、目录导入、授权页七个占位符、字体预加载顺序、HTML 字节与两个入口仅含 client 源码；单独 tsx scripts/build.ts --consent 不依赖 dist。
- 构建校验 dist HTML/CSS 与 build/oauth-consent.ts、build/auth-error.ts 的本地资源。预览用回环地址，映射 /、/servers、/servers/:slug、/account 至 dist 的 index 或对应 .html；/api/me 未登录模拟 401。/authorize 用 #oauth-consent 按 gateway/oauth/authorize.ts 注入模拟值并编码，另查无效、拒绝等待、超时和失败结束态。检查 GitHub 与授权 GET 异常页、未知路径 404 的 no-transform 与安全响应头；分别使用 shared/security.ts 的 publicCsp、consentCsp。
- ego-lite 在 1440×900 和 390×844 检查上述页面、目录数量、搜索和接入指引；核对 styleLint 七条规则、七个顶层花园动画的注册与播放、五个样式模块、字体、海报、零横溢、无 JS 错误和本站 CSP 违规。记录四页顶栏对齐与 CLS；账户另加 3 档视口检查零滚动、花签/抽屉与黑猫脸零重叠。花园交互变更另测空态、活跃和休眠、花签、配对倒计时/关闭/注册后关闭、二次撤销、错误恢复与减少动效。证据仅放 /tmp。
- 终验另跑 git diff --check、gitleaks dir --redact .、gitleaks git --redact --log-opts=--all。提交、推送和上线须另获授权。
