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
  - B 站：`gateway/adapters/bilibili.ts`（`/__bili/v4/`）
  - AI 章节梗概：`gateway/features/digest.ts`（`models.digest + ":v5:"`）
- **前端现状**：`web/` 当前为干净中间态，非必要不做大重构；未来成熟后按原计划走原型重构。

## 4. 安全与运维红线

- **严禁创建生产 GitHub 测试反馈 Issue**（自检只用 mock）；MCP `submit_feedback` 仅限用户明确同意后独立调用，禁在 `run_code` 内提交。
- **严禁回显或提交任何机密、Token、Worker Secret 或个人身份信息**；不得放宽鉴权（`mcp-hub` 与 `tomato-novel-mcp` 均禁用 `workers_dev` 和 `preview_urls`，`/admin` 与 `/api/admin/*` 必须经过 Cloudflare Access + Worker JWT 双重校验）。
- **严禁在仓库内放临时文件**（临时脚本、快照、截图证据统一放 `/tmp`，提交前清理）。
- **关联个人运维仓**：`git@git.isok.dev:faithleysath/personal-ops.git`（本机 `/Users/laysath/Documents/ChatGPT/个人运维`），Secrets 来源见 `BITWARDEN.md`，香港 B 站源站运维见 `remote-hosts/hk-vps/sites/bili-origin.isok.dev/README.md`。
