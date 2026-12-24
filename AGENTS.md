# AGENTS.md

> **阶段定位（先读这条）**：MCP Hub（`https://mcp.isok.dev`，AGPL-3.0-or-later）是个人自用的 MCP 聚合平台，**当前处于「早期自用 / 零外部强依赖」阶段**。维护者完全配合清理存量端点、授权、缓存与旧 Issue——不要为假想的外部老用户保留历史包袱。

## 1. 兼容举证倒置铁律与 4 档边界

**铁律**：兼容不是默认义务。谁主张新增或保留任何兼容逻辑（别名、双注册、双读缓存、旧格式正则兜底、自动迁移器等），必须先举证**具体外部消费者、不可接受损失与退出条件**；否则直接删除或破坏性定版。

1. **必须兼容**：
   - MCP / OAuth / HTTP 标准协议（`gateway/mcp/protocol.ts` 支持 `2026-07-28` 及 `2025-11-25`..`2024-10-07`）。
   - 第三方上游脏参数与中文返回——锁死在各服务/适配层内，不得漏进公开契约。
   - D1 持久化账务与审计表（`credit_ledger`、`credit_holds`、`admin_audit_logs` 等）。
2. **防崩不兼容**：
   - 存量 D1 自定义端点（`code_endpoints`）与价格覆盖（`runtime_config.overrides`）等旧配置：运行期不认旧值（如 `gateway/policy/runtime.ts` 的 `filterOverrides` 丢弃失效键），仅在读取与界面层保证不崩溃，并提供一键清理、编辑重选或保存覆盖出口。
3. **绝不兼容**：
   - 零外部用户阶段的旧工具名、参数、输出字段、模板名、边缘缓存键直接破坏性换新（不双读、不回填）。
   - 任何阶段的内部魔法串与测试直接改干净。
4. **未来对外稳定期**：
   - 严禁在同一契约上堆双别名，只走版本化 + Sunset。

## 2. 现行架构与模块现状

- **四类入口**（服务清单唯一真相源：`shared/services.ts`）：
  - **聚合网关**：`/mcp`（Code Mode）、`/mcp/c/<id>`（用户专属端点）、`/mcp/oauth[/<slug>]`（主动触发 OAuth）。
  - **`tomato-novel`（`kind: "service"`）**：独立 Worker `tomato-novel-mcp`（`servers/tomato-novel/wrangler.jsonc`），经 Service Binding `TOMATO_NOVEL` 调用，含纯 TS 直连与 WASM 串行分支；AI 章节梗概由 `gateway/features/digest.ts` 承担。
  - **`netease-music`（`kind: "inline"`）**：网关内联运行，经 `gateway/adapters/netease.ts` 调用 `servers/netease-music/`。
  - **`bilibili`（`kind: "remote"`）**：`resolve_link` 网关本地执行，28 个普通工具及 3 个媒体工具由香港 VPS 双进程回源（`bilibili-media`、`bilibili-mcp`，固定源站 `https://bili-origin.isok.dev` + `BILIBILI_ORIGIN_KEY`，路径 `/opt/bilibili-mcp/current` -> `releases/<commit>/bilibili.cjs`）；`get_overview`、`get_transcript`、`get_frames` 由 `gateway/features/media.ts` 编排。
- **工具规模**：`catalog/tools.json` 共 **91 个业务工具**（`tomato-novel` 34、`netease-music` 25、`bilibili` 32）。单服务直连各附网关 `submit_feedback`；Hub 另提供 `search_tools`、`run_code`、`submit_feedback`。
- **统一机器契约**：
  - 全英文 MCP 协议与工具定义；门户独立的 91 个中文短标题/描述在 `web/copy/tool-titles.zh-CN.ts`。
  - 跨服务目录、端点配置、定价与门户统一使用 `service.tool`（如 `bilibili.search`）；单服务直连使用动词短名（如 `search`）。
  - 业务参数与输出统一 `snake_case`、`z.strictObject` 与对象输出，禁别名、禁 `count`（统一用 `limit`）。
  - 成功结果共享 `Freshness`（`shared/contracts.ts`：`{ cached, age_sec, ttl_sec, fetched_at }`）；失败统一 `isError: true` + `ToolFailure`（`shared/failure.ts`：`{ code, message, retryable, retry_after_seconds? }`）；分页统一 `offset`/`next_offset` 或 `cursor`/`next_cursor`。
  - 补充查询走固定模板白名单（`tomato-novel` 6 个：`servers/tomato-novel/read-apis.ts`；`netease-music` 16 个：`servers/netease-music/read-apis.ts`），不接受自定义路径或别名。
- **中英文解耦**：面向人类的中文页面（网页 `/api/feedback` 弹窗与中文返回、OAuth 授权页、门户 UI、治理台 `/admin`）及中文小说摘要内部 Prompt（`gateway/features/digest.ts`）保持中文，与英文 MCP 契约严格解耦。
- **目录与 AST 边界**（由 `scripts/lint.ts` 强校验）：
  - `shared/`：仅可本地互引或引 `zod`。
  - `servers/<slug>/`：禁止跨服务引用、禁止引入 `@modelcontextprotocol/sdk` 或手写 `jsonrpc`/`tools/list`。
  - `gateway/`：禁止引 `web/`；仅 `gateway/adapters/` 可引 `servers/` 与访问 `caches.default`；仅 `gateway/policy/ai.ts` 可调用 `AI.run`。
  - `gateway/`、`servers/`、`shared/`：禁止按 `message`/`hint`/`error` 文本匹配分类失败，统一按 `code` 处理；Worker 侧 `fetch` 必须传 `signal`，禁 `redirect: "error"`。
  - `web/`：静态页与外链资产（禁 `unsafe-inline`/`unsafe-eval`、内联 `<style>`/`<script>`/`on*`、客户端 `innerHTML` 等危险 DOM API）；`admin.html` 由构建写入 `build/admin-html.ts` 并鉴权返回，禁止进入 `dist/`。

## 3. 开发、门禁与发布红线

- **环境与校验**：Node.js 24，`npm ci --ignore-scripts`。
  - 标准全量验证：`npm run verify-mcp-hub`（`lint` → `typecheck` → `catalog:check` → `test` → `build` → `dry`）。
  - `npm run lint` 含 `prettier` 检查（除 `servers/`）、AST 架构/安全约束与 `scripts/prompt-lint.ts`（字节预算、禁词、Schema 去重、无效引用与模板枚举对齐）。
  - 机密扫描：`gitleaks dir --redact` 与 `gitleaks git --redact --log-opts=--all`。
  - 增量命令映射与门户双视口自检流程见 [.agents/skills/verify-mcp-hub/SKILL.md](.agents/skills/verify-mcp-hub/SKILL.md)。
- **目录快照与 `.githooks/pre-commit`**：
  - 改工具定义、`instructions` 或服务清单后重跑 `npm run catalog`，连同 `catalog/tools.json` 与 `catalog/meta.json` 一并提交。
  - `npm` `prepare` 自动配置 `core.hooksPath .githooks`。暂存 `catalog/tools.json` 或 `catalog/meta.json` 时，钩子执行 `scripts/prompt-lint.ts --staged` 并要求语义自检签字 `CATALOG_REVIEWED=<hash8> git commit ...`。**严禁 `--no-verify` 绕过钩子**。
- **CI 自动发布**（`.github/workflows/ci.yml`）：`verify` 通过且 `push` 至 `main` 时依次执行：① `npm run build` → ② 受限 SSH 发布 `build/bilibili.cjs` 到香港 VPS 并等待就绪 → ③ `CLOUDFLARE_D1_TOKEN` 执行 `wrangler d1 migrations apply DB --remote` → ④ 先部署 `servers/tomato-novel` 再部署 `gateway` → ⑤ `node scripts/smoke.ts` 公网握手与工具清单校验。
- **边缘缓存版本提醒**：变更输出契约时同步升缓存键前缀，直接换键、不双读不回填。当前版本：
  - 番茄：`gateway/adapters/tomato.ts`（`/_tomato/v4/`）
  - 网易云：`servers/netease-music/index.ts`（`/_cache/netease/v4/`）
  - B 站：`gateway/adapters/bilibili.ts`（`/__bili/v5/`）
  - B 站转写：`transcript_cache` 使用 `elevenlabs:scribe_v3:bili:v3:<cid>:<language>:<minute_index>`，24 小时，不含提示词。
  - AI 章节梗概：`gateway/features/digest.ts`（`models.digest + ":v5:"`）
- **前端现状**：`web/` 当前为干净中间态，非必要不做大重构；未来成熟后按原计划走原型重构。

## 4. 安全与运维红线

- **严禁创建生产 GitHub 测试反馈 Issue**（自检只用 mock）；MCP `submit_feedback` 仅限用户明确同意后独立调用，禁在 `run_code` 内提交。
- **严禁回显或提交任何机密、Token、Worker Secret 或个人身份信息**；不得放宽鉴权（`mcp-hub` 与 `tomato-novel-mcp` 均禁用 `workers_dev` 和 `preview_urls`，`/admin` 与 `/api/admin/*` 必须经过 Cloudflare Access + Worker JWT 双重校验）。
- **严禁在仓库内放临时文件**（临时脚本、快照、截图证据统一放 `/tmp`，提交前清理）。
- **公开文档门面边界**：根 `README.md` 与 `servers/*/README.md` 面向开源用户，严禁写入本机路径、个人运维仓引用、VPS 信息、内部绑定/缓存键版本或内部实现黑话；此类信息统一收拢在本文件。

## 5. 运维、发布与内部参数索引

- **关联个人运维仓与入口**：`git@git.isok.dev:faithleysath/personal-ops.git`（本机 `/Users/laysath/Documents/ChatGPT/个人运维`）。
  - Secrets 来源：`BITWARDEN.md`。
  - 香港 B 站源站运维：`remote-hosts/hk-vps/sites/bili-origin.isok.dev/README.md`。
- **B 站香港源站发布与保护**：
  - Node 24 下运行 `npm run build-bilibili` 构建 `build/bilibili.cjs` 并自动完成离线冒烟（产物位于静态站目录之外）。
  - `main` 通过 CI 后由 `.github/workflows/ci.yml` 通过受限 SSH 发布到 `/opt/bilibili-mcp/releases/<commit>/bilibili.cjs`，切换 `/opt/bilibili-mcp/current` 后依次重启并验证 `bilibili-media`、`bilibili-mcp`，失败自动回滚。
  - 香港上游限制：并发 3、间隔 ≥ 350 ms、每分钟 100 次、排队 16、单请求 5 秒、工具 18 秒；60 秒内 3 次风控冷却 300 秒（仍读缓存）；LRU 512 条 / 16 MiB；边缘 `/__bili/v5/` 仅缓存剩余寿命，失败/截断/降级/空列表不写缓存。
  - B 站转写：网关 Secret `ELEVENLABS_API_KEY`，原生调用 ElevenLabs `scribe_v3`。香港优先选择接近 128 kbps 的 DASH 音轨，输出 16 kHz 单声道 64 kbps MP3（每块 ≤ 1 MiB）。HubLedger `asr_usage` 按 UTC 免费池 2,160 秒/日且 64,800 秒/月、全额自付池 7,200 秒/日独立限额；携带 keyterms 时每块秒数 × 1.25 向上取整，只退未发送块。Neurons 仅用于番茄。
  - 媒体工具（`get_overview`、`get_frames`、`get_transcript`）：串行、排队 2 个、每日读取上限 100 GiB（UTC 零点重置）；导览命中 5 / 新算 50，截帧 80 / 预览图降级 20，字幕 15，ASR 缓存 5 / 新转写 10 + 每分钟 100（按秒折算向上取整）。
- **账号、OAuth、治理台与 Worker Secrets**：
  - 网页 `/account` 使用 GitHub 登录，回调 `https://mcp.isok.dev/auth/github/callback`，会话仅存摘要于 D1 `mcp-hub`；写操作校验同源 `Origin` 与 `X-CSRF-Token`。所需 Secrets：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`。
  - 个人 Key 上限 5 把（`/api/me/keys`），自定义端点上限 10 个（`/api/me/endpoints`，`/mcp/c/<id>` 不接受查询参数，扩大工具集撤销旧授权）。
  - OAuth 支持动态注册 `/register`、`/.well-known/oauth-authorization-server`、`/.well-known/oauth-protected-resource`、授权码 + S256 + `mcp:use` / `offline_access`；访问令牌 15 分钟，刷新令牌轮换（闲置 30 天 / 授权满 90 天失效，重用撤销整条授权）。
  - 治理台 `/admin` 与 `/api/admin/*` 双重校验 Cloudflare Access JWT，写操作需同源 `Origin` + `X-Admin-CSRF: 1`；人工充扣 `POST /api/admin/users/:id/credits` 必填 `delta`、`reason`、`idempotencyKey`。所需 Secrets：`ACCESS_ALLOWED_EMAIL`、`ACCESS_ISSUER`、`ACCESS_AUD`、`IP_SALT`（未配置则拒绝访问）。迁移 `0002` 须先于网关发布。
  - 运行配置按 `gateway/policy/runtime.ts` 顶层字段存 D1 `runtime_config`（JSON 值，实例缓存 20 秒）。自定义域名独立管理，不在应用部署中改写。
- **观测、防洪、计费与子服务运行常数**：
  - 统计写入 Workers Analytics Engine `EVENTS`（dataset `mcp_hub`），经 Analytics SQL binding `SQL` 查询；仅记录受控维度、时延、字节数和按日变化的短哈希。
  - 边缘防洪 `EDGE_IP_GUARD`：1,500 次/分/IP；D1 为同 IP（IPv6 `/64`）匿名与登录请求共享 500 Credits / 5 分钟（1 Credit = `$0.00001`）。普通工具命中默认 1、网易云与番茄免签直连回源默认 5、番茄 WASM 串行回源默认 10、B 站回源默认 15、`list_read_apis`/`resolve_link` 默认 1。AI 免费池默认 9,000 N/日，付费池默认 50,000 N/日（UTC 日重置）；番茄 AI 梗概基础 5 Credits，新生成每章另计 100。
  - `tomato-novel-mcp`：免签公开工具纯 TS 直连（6s 单请求 / 10s 总时限 / 4 MiB）；WASM 分支单实例串行（排队 ≤ 8、总预算 27s、上游 4 MiB）；输出统一按 48 KiB UTF-8 裁剪。WASM 产物 `servers/tomato-novel/wasm/fqapi_core.wasm` 对应源码与重编译说明见 `servers/tomato-novel/README.md` 折叠段落。
  - `netease-music`（内联）：单请求 6s / 工具 10s / 上游 4 MiB；输出按 48 KiB 预算裁剪；仅相似歌手使用匿名访客身份（驻留实例内存）。
  - Code Mode QuickJS 沙盒：代码 32 KiB、堆 16 MiB、栈 256 KiB、60s、中断 10,000 次、最多 16 次调用（并发 ≤ 4）、单工具传入/结果 128 KiB、日志与输出合计 32 KiB；`run_code` 每次 10 Credits（子调用实时计费）。
  - 意见箱 `/api/feedback`：Turnstile + 规则过滤；每 IP 2 次/分、网页与 MCP 共享每 IP 每日 10 次、60 秒去重；指纹注释 `<!-- mcp-hub-feedback:v1:<hash> -->`（仅匹配最近更新的 30 个非 PR 开放 Issue）；HubLedger 全站 UTC 日限新建 50 单、冷却 15 秒、同 IP 同 Issue 附议间隔 24 小时。
- **接入第 4 个 MCP 清单**：
  1. 在 `shared/services.ts` 注册唯一 slug 和宿主类型；在 `servers/<slug>/tools.ts` 用 `defineTool`、`z.strictObject` 和对象输出定义工具（网关扩展用 `defineGatewayTool`）；从 `manifest.ts` 导出 manifest 并登记到 `scripts/catalog.ts`。
  2. 在 `index.ts` 接入：`inline` 调用 `createExecutor`；`service` 与 `remote` 用 `createRpcHandler` 提供 `GET /health`、`POST /mcp`。`service` 配私有 `wrangler.jsonc` 和网关绑定；`remote` 另建 `main.ts` 与固定回源配置。
  3. 补齐 `gateway/adapters/index.ts`、`gateway/health.ts`、`shared/policy.ts`、`web/components.ts`（海报可省略）和 `web/copy/tool-titles.zh-CN.ts` / `shared/tool-keywords.ts` 映射，补充测试；执行 `npm run catalog` 与 `npm run verify-mcp-hub`，连同目录快照一并提交。
