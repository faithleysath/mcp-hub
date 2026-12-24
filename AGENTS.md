# MCP Hub · 单人专属绿地项目

## 第一铁律（优先于历史约定）

- 只服务维护者本人。唯一身份由不可变的 GitHub 数字 ID `OWNER_GITHUB_ID` 严格匹配；用户名只用于展示。彻底禁止匿名调用 MCP 和访问私有数据。静态介绍、目录、协议发现、认证入口和只返回 ok 的存活检查不是业务授权。
- 零历史兼容。不保留旧名、字段、别名、双注册、双读缓存、迁移器和废弃资产。MCP / HTTP / OAuth 标准兼容保留；上游脏参数限制在适配层。配置变更直接使用当前契约。
- 无免费池、付费池、Credits、钱包、预扣、定价表、用户限流、网关成本熔断线、自定义端点、意见箱、Turnstile、独立 /admin、HubLedger DO 或 Analytics Engine。绝不按月估算费用拒绝请求。只记录实际用量和参考估算；供应商自行限额。认证入口防滥用和源站防封、媒体保护独立保留。
- R2 专桶 mcp-hub-files。仅 gateway/policy/files.ts 可访问 env.FILES。静态资源全量 Worker 优先，隔离下载域只提供 GET/HEAD 下载与健康检查；下载令牌仅保存 SHA-256，私有签名不进日志。

## 架构与契约

- shared/services.ts 唯一服务清单。/mcp 仅 search_tools 和 run_code，/mcp/:slug 单服务短名。跨服务一律 service.tool。目录共 100 个业务工具。
- tomato-novel 24（只提供小说查询）；TOMATO_NOVEL Service Binding，公开接口 TS 直连，WASM 串行。补充查询限 4 个模板。边缘键 /_tomato/v5/。
- netease-music 25，内联执行，补充查询 16 个模板。bilibili 34，resolve_link 本地执行，香港双进程负责普通与媒体请求。普通并发 3、间隔至少 350 ms、每分钟 100、排队 16、风控冷却；媒体串行、排队 2、UTC 每日 100 GiB 底层保护不动。普通 /health、媒体 /internal/health 经各自进程验证。
- files 9、ai 8，内联执行。跨服务 delivery 副作用前检查开关。run_code 可写、可删除；只导出返回值引用的本次运行图片句柄，收集 16 项/4 MiB，导出 8 项/2 MiB。
- 网关 gateway/mcp/http.ts 认证和协议协商，兼容 2026-07-28 与 2025-11-25 至 2024-10-07。QuickJS 最多 16 次调用、并发 4、60 秒。gateway/features/digest.ts 与 media.ts 编排梗概、导览、截帧和字幕转写。只允许 gateway/policy/ai.ts 调用 AI.run。
- 全英文机器契约、snake_case、z.strictObject、对象输出、limit、offset/next_offset 或 cursor/next_cursor。成功含 Freshness；ToolFailure 按 code 分类，不解析错误文本。门户中文文案独立。变更输出直接升对应缓存版本。
- shared 只引本地或 zod，servers 禁跨服务和 SDK；gateway 不引 web，只有 adapters 可引 servers 或访问 caches.default。Worker fetch 必传 signal。web 禁内联脚本、样式、事件属性和危险 DOM；scripts/build.ts 指纹化资源，#oauth-consent 独立生成，严格 form-action 'none'。

## 会话、API 与 D1

- GitHub 回调 https://mcp.isok.dev/auth/github/callback；Web Session 仅存摘要。/api/me 及 logs、usage、keys、clients、grants、pairing、services、config、files、file-links 限本人会话，写操作必须校验同源 Origin 和 X-CSRF-Token。DCR 窗口 10 分钟或一次成功注册。普通 mcp_live_ 仅调用 MCP；mcp_dbg_ 不能调用 MCP 或管理 API。
- GET /api/debug/calls、/api/debug/traces/:id（trace_id 或 call_id）、/api/debug/health（live=1 刷新）仅限本人会话或 Bearer 调试 Key。禁止输出任何密钥、Cookie、令牌、签名链接、正文或代码。
- D1 按序加载 gateway/migrations/0001_init.sql 与 0002_phase3.sql（追加 files、file_links）：web_sessions、api_keys、runtime_config、oauth_clients、oauth_requests、oauth_grants、oauth_tokens、ai_cache、leases、call_logs、usage_events、usage_daily。
- 每个 MCP 响应 X-Trace-Id。run_code 父子共享 trace，各有独立 ID；仅白名单参数预览，waitUntil 批写。Workers AI 只采信返回 usage；香港按请求体和响应体计字节；ElevenLabs 发送前 started，中断 unknown 不重试。每日 UTC 同事务汇总，不是账单；Cron 17 * * * * 每批清理 2000 条，明细 30 天、日表 365 天。
- 服务与上游开关、文件 TTL 见 shared/policy.ts；模型注册表见 shared/models.ts。文件和外链每小时清理，不受开关影响。R2 签名密钥仅网关 Secret 持有，香港媒体仅接收短期签名 URL。GitHub、ElevenLabs、香港源站凭证一律以 Secret 管理，禁止读取 .env、回显或提交机密与个人信息。不得创建生产测试 Issue。

## 验收、发布与文档

- Node 24，npm ci --ignore-scripts。按 .agents/skills/verify-mcp-hub/SKILL.md 增量验证，终验 npm run verify-mcp-hub、git diff --check、gitleaks dir --redact . 和 gitleaks git --redact --log-opts=--all。临时文件只放 /tmp。
- 工具、instructions 或服务变更后 npm run catalog，一并审查 catalog/tools.json 与 catalog/meta.json。提交前按 .githooks/pre-commit 要求签字 CATALOG_REVIEWED=<hash8>；严禁 --no-verify。
- 本地验证不等同上线授权。未经明确批准不提交、推送、合并、迁移线上 D1、修改线上资源或密钥。上线前完成代码与视觉双审、确认全新 D1 及绑定、回滚点、香港媒体路由和认证配置；按 CI 发布香港源站、D1、番茄 Worker、网关，再验收认证与工具清单。禁止 workers_dev 与 preview_urls。不得在应用发布时改写域名。
- 根与服务 README 只写开源用户可用的功能和接入说明；不写本机路径、个人运维仓、VPS、绑定或内部缓存版本。新增服务同步适配器、探活、配置、目录、中文文案、关键词和测试。
