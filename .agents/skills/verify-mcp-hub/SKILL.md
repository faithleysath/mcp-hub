---
name: verify-mcp-hub
description: 验证 MCP Hub 的 Worker、OAuth、单挂服务、存储与门户。改动选测、全量终验、发布前核对和用户旅程维护时使用。
---

## Launch

在仓库根使用 Node 24。首次安装执行 `npm ci --ignore-scripts`，本地开发再运行 `npm run prepare` 启用仓库钩子。不要读取 .env 或连接生产。

运行 `npm run verify-mcp-hub -- --feature discovery-execution`。这条命令包含下述 Doctor、Drive 和自动清理。每次 npm test 的 pretest 都生成授权页。`tests/integration/workerd.test.ts` 用 esbuild 打包当前 Worker 和 QuickJS，启动自有 Miniflare，经 `tests/migrations.ts` 给各空库按序迁移，注入模拟客户端和每资源授权。D1、R2、DO 只在该实例内使用。出站请求由模拟上游响应，未知地址报错。请求走 dispatchFetch，URL 中的域名仅用于 Worker 路由。无需共享端口。构建产物共用，勿在同一工作树并发构建。

## Doctor

异常后先在新 fixture 运行 `npm test -- tests/integration/workerd.test.ts -t discovery-execution`。确认 `test -s build/auth-error.ts && test -s build/oauth-consent.ts`，Worker 有 bundle，Wasm 可载入。迁移后检查 oauth_clients、oauth_grants、oauth_tokens 可用。只读探针查模拟授权对应的完整 resource，分别 POST 根和单挂 tools/list，根按序仅有 search_tools、run_code、inspect_calls、report_andon，/mcp/ai 按序仅有 echo、inspect_calls、report_andon，根凭证错用返回 401。通过后同一实例才进入分页。/health 不能证明就绪。

业务另查 `npm test -- tests/integration/tomato-library tests/unit/migrations` 的建表与隔库哨兵，应用账号确认模拟 owner、会话和扫码上游均就绪。缺前置时记录入口和原因，先修夹具或重启自建实例。

## Drive

按 [旅程索引](features/README.md) 选择入口。发现旅程以 2025-11-25 调用 search_tools，limit 为 5，按 next_cursor 翻到底，逐页检查预算与游标，对照目录全集。用 run_code 调 ai.echo 并与直连短名核对，独立检查两次返回的新鲜度时间。停用场景由 phase2 夹具验证。

调用可观测与安灯只在隔离夹具中验证：核对根与单挂响应头含 `X-Trace-Id` 与 `X-Call-Id`，业务返回附 `call_meta` 轻量回执（`call_id`、`trace_id`、`duration_ms`；`run_code` 另含 `sub_calls` 与 `folded` 折叠计数，外部单挂附 `[call]` 文本行及现代协议 `_meta["dev.isok/call"]`）。单挂调用 `inspect_calls` 须按 OAuth 资源锁定端点，跨端点查调用或分段须返回未找到，传 `andon_id` 或 `section: "discovery"` 须拒绝；用 `section`、`offset`、`limit` 沿 `next_offset` 分段续读原文，并确认未鉴权请求不落库、上传预签 URL 与下载短链 token 已脱敏。在隔离夹具中关联异常与绕路 `call_id` 调用 `report_andon`，核对整条调用链冻结、同锚点五分钟内合并计数且关联转存文件续期十四天。

普通调用轮转删除后，用站长本人会话访问 `GET /api/me/andon/:id` 查安灯详情，附 `call_id`、`section` 和 `offset` 续读冻结原文。对已写入隔离样例的本地 D1，用 `node_modules/.bin/tsx scripts/andon.ts show <andon_id> --local` 核对冻结证据。严禁在生产库创建测试安灯单，证据仅留脱敏白名单，不含原始业务内容。

门户改动另执行 `npm run build`，用 `python3 -m http.server 0 --bind 127.0.0.1 --directory dist` 在独立终端启动，只使用该进程打印的回环端口。静态预览检查 `/`、`/servers/`、`/servers/tomato-novel.html`、`/account.html`，生产路由见索引。核对 dist 实际文件名。桌面与窄屏检查布局、键盘焦点、控制台和资源加载。详情点 `#open-account`，等待 `#manage[open]` 和可见状态，关闭后等 open 消失。静态服务缺少 API 和无扩展名路由，需用隔离浏览器模拟本人接口或单独运行账号集成组，不能据静态页宣称登录成功。不用固定睡眠，不复用本人会话。

仅本机可选，永不进 CI。另获联网授权后，用 `.local/alt-sessions/` 中的专用测试账号执行 `node_modules/.bin/tsx scripts/alt-probe.ts --service tomato --mode readonly`，网易云改用 `--service netease`。绝不使用生产主号。存在未解决的清理锁时停止，不碰锁、不运行探针。离线全验无需会话。

## Evidence

将命令、退出码、命中规则和未覆盖项记在 `/tmp`。发现旅程在 workerd 内分别断言 JSON-RPC 响应与结构化页字节数。按旅程另存动作前后状态码、模拟写入和隔库比对结果、视口与脱敏截图。只留白名单，禁止请求体、Cookie、令牌、签名链接、个人资料和原始库内容。

## Cleanup

workerd 在 finally 中释放实例和模拟数据，验证 CLI 自动清理临时构建目录。静态预览只在原终端 Ctrl-C，关闭自建浏览器上下文。确认服务已退出，只保留脱敏证据。

## Helpers 与增量选择

- `npm run verify-mcp-hub -- --plan --changed` 只列计划。`--changed` 合并暂存、工作树和未跟踪路径，改名按删加计。未知、空集、跨域、工具链或缺基线全验。`--feature auth-revocation,app-account-connect` 可重复，与差异取并集。
- `feature-map.json` 的 paths 为精确路径或以斜线结尾的目录，checks 只引用 `scripts/verify-plan.ts` 的固定套件。业务旅程按 `bySuite` 中的路径选择 `tomato`、`netease` 或 `observability`。显式选择 `business-persistence` 或命中多个业务组时加跑全部业务组与 `worker`。共享测试支撑、未知路径和缺失映射全验。新增测试同步维护映射和可运行筛选，执行 `npm test -- tests/verify.test.ts` 核对。`scripts/verify.ts` 以 argv 调用 npm。
- 工具、instructions 或服务契约变化执行 `npm run catalog`，审阅 catalog/tools.json 和 catalog/meta.json。新增服务核对清单、适配器、策略、关键词、门户、状态、账号能力、迁移和专测。提交前用 `node_modules/.bin/tsx scripts/audit-diff.ts --staged` 检查敏感路径与测试净变化。
- CORE 和 NORMAL 须分开提交、分批推送。钩子用 HEAD 的策略校验暂存区，运行类型检查、目录校验、lint 和差异审计。推送前用远端基线的 `scripts/gate-policy.mjs` 校验整个区间。

## 终验与发布前核对

依次执行 `npm run verify-mcp-hub`、`git diff --check`、`gitleaks dir --redact .` 和 `gitleaks git --redact --log-opts=--all`。全验依次跑 build、lint、typecheck、catalog:check、test、dry，遇失败即停。审阅代码、视觉证据、契约语义与未覆盖项。

推送 main 会触发 CI。发布任务只允许远端 main 最新提交执行迁移和部署。相对最近成功部署只有已知非运行时改动时跳过，历史不足或上次失败时保守部署。先核对明确授权、目标 SHA、可信基线、`node_modules/.bin/tsx scripts/migrations.ts` 的计划、绑定、认证配置、域名和关闭的预览开关。记录上一可回退 Worker 版本，确认兼容新表结构，回退代码不会撤销已应用迁移。CI 逐库处理待执行项，失败核对已生效范围。部署后由 release 执行 `node scripts/smoke.ts`，仅证明公开页面、下载隔离与匿名挑战。失败单列已部署未验收，不推断已回滚。普通本地验证禁止运行线上 smoke。

## 维护

服务转正、入口、迁移或能力变化时按 maintain-verification-skill 对照索引、同级文件、JSON 与套件，清除孤项、重复和失效链接。逐旅程核源码、前置、入口、动作与终态，补新服务专测和只读样例。变更时实驱受影响旅程，专门维护时逐条实驱，每次先 Doctor，失败后重做。文档漂移修索引，驱动缺口修夹具并重跑，产品回归留证上报。禁止降低断言换绿灯。记录 clean、changed 或 blocked，列出未达入口与原因，清理后复核证据。
