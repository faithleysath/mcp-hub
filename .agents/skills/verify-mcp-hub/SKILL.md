---
name: verify-mcp-hub
description: MCP Hub 单人版增量验证、全量验收与门户自检。
---
Node 24，初次安装 npm ci --ignore-scripts。用 git diff --name-only HEAD 与 git ls-files --others --exclude-standard 对照 feature-map.json 取命令并集；多模块或未知路径最终执行 npm run verify-mcp-hub。变更契约先 npm run catalog 并审查两份快照。执行 git diff --check、gitleaks dir --redact .，发布前另跑 gitleaks git --redact --log-opts=--all。不得部署或操作生产数据。

本地测试只用模拟 D1、会话、供应商与服务绑定。确保匿名与调试 Key 均不能调用 MCP，调试 Key 只读，写操作要求同源与 CSRF；核对父子调用、脱敏、30 天明细和 365 天日汇总。模拟语音请求中断应只发送一次，记录 unknown。
门户：npm run build 后用本地静态站预览 dist（扩展名省略需映射 .html），用 ego-lite 在 1440×900 与 390×844检查首页、5 项服务目录、详情 24/25/34/9/8、搜索与接入指引。模拟登录后检查日志筛选分页、链路、7/30 日、两种 Key、配对倒计时、授权撤销与服务设置。检查无横溢、无 CSP 报错、无假服务；授权页单独由 #oauth-consent 提供。双视口检查破图、横向溢出、JS 错误和 CSP 违规。临时证据只写 /tmp。

按序迁移 0001、0002，验证历史用量无损；核对下载域静态资源隔离、Range、撤销、过期、并发预留与停服清理，R2 读写记账，跨服务开关和图片句柄作用域。核对四路供应商、模型选择、文件与分享管理。
