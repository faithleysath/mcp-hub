# MCP Hub · 单人专属绿地项目

## 第一铁律（优先于历史约定）

- 只服务维护者本人。唯一身份由不可变的 GitHub 数字 ID `OWNER_GITHUB_ID` 严格匹配；用户名只用于展示。彻底禁止匿名调用 MCP 和访问私有数据。静态介绍、目录、协议发现、认证入口和只返回 ok 的存活检查不是业务授权。
- 零历史兼容。不保留旧名、字段、别名、双注册、双读缓存、迁移器和废弃资产。MCP / HTTP / OAuth 标准兼容保留；上游脏参数限制在适配层。配置变更直接使用当前契约。
- 无免费池、付费池、Credits、钱包、预扣、定价表、用户限流、网关成本熔断线、自定义端点、意见箱、Turnstile、独立 /admin、HubLedger DO 或 Analytics Engine。绝不按月估算费用拒绝请求。只记录实际用量和参考估算；供应商自行限额。认证入口防滥用和源站防封、媒体保护独立保留。
- R2 临时桶 mcp-hub-files（`FILES`）仅 gateway/policy/files.ts 可访问，永久私有桶 mcp-hub-library（`LIBRARY`）仅 gateway/policy/library.ts 可访问且只允许 `tomato/` 前缀、绝不开公网；两桶策略对称。静态资源全量 Worker 优先，隔离下载域只提供 GET/HEAD 下载与健康检查；下载令牌仅保存 SHA-256，私有签名不进日志。

## 架构与契约

- shared/services.ts 唯一服务清单。`tomato-novel` 为 `kind: "inline"`（17 工具：12 只读 + 5 写，闭环 64 条上游接口 = 49 工具独占 + 4 模态框 + 11 protocol 托管），由 TomatoRuntimeDO（`gateway/adapters/tomato/runtime-do.ts`，worker.ts 具名导出）承载双车道 FIFO 与节流、HKDF+AES-256-GCM 加密凭证/设备池/扫码态（Secret `CREDENTIAL_ENC_KEY`）与 Alarm 自衔接整书切片（`batch_full` 固定 30 章、起-起 1.25–1.5s、每片 4–8 批、`101003` 或连续 2 批降级停发 ≥30s、连续验收游标）。番茄专用 D1 `TOMATO_DB`（`mcp-hub-tomato`，独立迁移目录 `gateway/migrations-tomato/`，Contentless C2-Bigram FTS5 `fulltext_indexed` 开关、4GB 软预算、`tomato_snapshots` F0–F5 永存快照、每周 R2 冷备保留 8 周）。跨 App 账号走 `/api/me/apps/:slug/(status|start|poll|submit|verify)` 与 DELETE（番茄首期开放 `["qr","cookie"]`）。详情页仅对有 `appAccounts` 的服务在「接入服务」旁渲染 `#open-account` 与原生 `<dialog id="manage">`（五态 `loading/guest/disconnected/pending/connected` + `role=alert` 恢复条），`web/client/app-account.ts` 只在弹窗打开时请求 `/api/me` 取 csrf（禁止公开浏览预发），关闭/取消即 `AbortController.abort()`、停轮询、清空矩阵与输入框；二维码由 `web/client/app-qr.ts` 纯 DOM 渲染单 `<path>` SVG（无 innerHTML/style），样式仅放 `web/styles/catalog.css` 的 `#manage`/`.detail .entry` 作用域，严禁改动 `/account` 花园三件套。/mcp 仅 search_tools 和 run_code，/mcp/:slug 单服务短名。跨服务一律 service.tool。业务工具总数从 catalog/index.ts 的 toolCount 读取，目录由各 manifest 生成。gateway/adapters/index.ts 是唯一 Record<ServiceSlug, Adapter>；/health 仅存活检查，不聚合探活。
- - netease-music 25，invoke.ts 内联执行，补充查询 16 个模板。bilibili 34，resolve_link 本地执行，香港双进程负责普通与媒体请求。普通并发 3、间隔至少 350 ms、每分钟 100、排队 16、风控冷却；媒体串行、排队 2、UTC 每日 100 GiB 底层保护不动。普通 /health、媒体 /internal/health 经各自进程验证。
- files 11（3 只读、8 写），所有服务通过宿主 FilesPort 读写临时文件，以 file_id 跨工具传递。仅导出返回值引用的本次生成或显式预览的图片，缓存 16 项/4 MiB，直连与 run_code 均按 file_id 去重导出 8 项/2 MiB。
- 凡声明文件输入或输出的业务服务（如重建后的 `bilibili`、`ai` 或提供导出能力的 `tomato-novel`），客户端单挂 `/mcp/<slug>` 时，网关自动伴随暴露最小文件工具集 `put_file`、`fetch_file`、`create_upload`、`complete_upload`、`get_file`、`create_link`，支持上传、拉取外部链接、读取预览和按需签发下载链接。伴随工具复用 `files` 的实现、配额与安全护栏。业务工具输入输出统一以 `file_id` 为文件句柄，不重复定义 `file_id | url | base64` 联合参数，不自动签发公网下载短链。根聚合入口 `/mcp` 已含完整 `files` 服务，禁止重复注册伴随工具。重建首个实际涉及文件输入或输出的业务服务时一并实现，不提前搭脚手架。
- 网关 gateway/mcp/http.ts 认证，gateway/mcp/protocol.ts 负责外部协议协商，兼容 2026-07-28 与 2025-11-25 至 2024-10-07。QuickJS 最多 16 次调用、并发 4、60 秒。gateway/features/ai.ts 显式分发，digest.ts 生成摘要，media.ts 编排导览、截帧及转写，scribe.ts 调用语音服务，delivery.ts 校验并交付，gateway/adapters/hk-media.ts 处理媒体请求和私有文件签名。只允许 gateway/policy/ai.ts 调用 AI.run。
- 全英文机器契约、snake_case、z.strictObject、对象输出、limit、offset/next_offset 或 cursor/next_cursor。成功含 Freshness；ToolFailure 按 code 分类，不解析错误文本。门户中文文案独立。变更输出直接升对应缓存版本。
- shared 只引本地或 zod，servers 禁跨服务和 SDK；gateway 不引 web，只有 adapters 可引 servers 或访问 caches.default。Worker fetch 必传 signal。web 禁内联脚本、样式、事件属性和危险 DOM；web/styles 下 base、catalog、components、consent、garden 五模块；web/ 根层不放源码。web/content 按 ServiceSlug 管理海报、资源和文案；web/views/render.tsx 是构建视图唯一出口，使用 web/jsx 同步转义运行时，禁止 JSX spread、key、动态 raw 和 React 别名。web/client 只引同层纯 TS（测试可引 vitest）；scripts/build.ts 通过 metafile 锁定浏览器输入、指纹化并核对输出 HTML、CSS 和授权页本地引用。styleLint 七条规则要求 @keyframes 仅放在样式表顶层。#auth-error 由构建期生成两种固定文案，仅 gateway/oauth/error.ts 可引入，限登录和授权 GET 异常页。#oauth-consent 独立生成，Worker 只消费字符串和七个双引号 data-* 占位符，严格 form-action 'none'。

## 会话、API 与 D1

- GitHub 回调 https://mcp.isok.dev/auth/github/callback；Web Session 仅存摘要。/api/me 及 clients、grants、pairing、apps 子路由限本人会话，写操作校验同源 Origin 和 X-CSRF-Token。MCP 只用对应资源的 OAuth 令牌，无 API Key、调试接口、运行时配置表或旧后台。
- /account 接线花园按客户端归并有效授权；超过 10 天未活跃显示休眠，确认剪断后撤销该客户端全部授权。DCR 窗口 10 分钟、手动关闭或一次注册成功即止。/authorize 使用独立授权页，核对回调主机、资源和期限。
- 主库 D1（`DB`）顺序执行 gateway/migrations/0001_init.sql、0002_phase3.sql、0003_garden_cleanup.sql，已执行迁移不可改，最终 12 表；番茄独立库 `TOMATO_DB` 执行 `gateway/migrations-tomato/0001_library.sql`。主库 12 表：web_sessions、oauth_clients、oauth_requests、oauth_grants、oauth_tokens、oauth_pairing、leases、call_logs、usage_events、usage_daily、files、file_links。
- 每个 MCP 响应 X-Trace-Id。run_code 父子共享 trace，各有独立 ID；仅白名单参数预览，waitUntil 批写。Workers AI 只采信返回 usage；香港按请求体和响应体计字节；ElevenLabs 发送前 started，中断 unknown 不重试。每日 UTC 同事务汇总，不是账单；Cron 17 * * * * 每批清理 2000 条，明细 30 天、日表 365 天。
- 服务与上游开关、文件 TTL 见 shared/policy.ts；shared/models.ts 注册 id、task、provider 和视觉参数，shared/policy.ts 选择执行条目；tests/unit/migrations.test.ts 对照最终 usage_events.provider CHECK 与四路供应商。文件和外链每小时清理，不受开关影响。R2 签名密钥仅网关 Secret 持有，香港媒体仅接收短期签名 URL。GitHub、ElevenLabs、香港源站凭证一律以 Secret 管理，禁止读取 .env、回显或提交机密与个人信息。不得创建生产测试 Issue。

## 验收、发布与文档

- Node 24，npm ci --ignore-scripts。按 .agents/skills/verify-mcp-hub/SKILL.md 增量验证，终验 npm run verify-mcp-hub、git diff --check、gitleaks dir --redact . 和 gitleaks git --redact --log-opts=--all。临时文件只放 /tmp。
- 工具、instructions 或服务变更后 npm run catalog，一并审查 catalog/tools.json 与 catalog/meta.json。暂存目录变更由 .githooks/pre-commit 先执行 prompt-lint，再通过本机 magpie 独立审稿，内容相同可复用 .git 内通过票据；严禁 --no-verify。
- 本地验证不等同上线授权。未经明确批准不提交、推送、合并、迁移线上 D1、修改线上资源或密钥。上线前完成代码与视觉双审、核对 D1 迁移状态及绑定、回滚点、香港媒体路由和认证配置；按 CI 发布香港源站、番茄 Worker、D1、网关，再验收认证与工具清单。禁止 workers_dev 与 preview_urls。不得在应用发布时改写域名。
- 根与服务 README 只写开源用户可用的功能和接入说明；不写本机路径、个人运维仓、VPS、绑定或内部缓存版本。新增服务同步适配器、策略、目录、中文文案、关键词和测试。各服务必备 manifest.ts、tools.ts；inline 不设独立入口，service 需 index.ts 和私有 wrangler.jsonc，remote 需 index.ts、main.ts。
