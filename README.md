# MCP Hub

[Code Mode](https://mcp.isok.dev/) · [服务市场](https://mcp.isok.dev/servers) · [账号 / Key](https://mcp.isok.dev/account) · [健康检查](https://mcp.isok.dev/health) · [番茄阅读 MCP](https://mcp.isok.dev/mcp/tomato-novel) · [哔哩哔哩 MCP](https://mcp.isok.dev/mcp/bilibili)

## 网页登录

`/account` 支持 GitHub 登录和退出，回调后返回账号页。首页复制统一地址，激活后在账号页勾选工具并管理定制端点。公开 MCP 端点无需登录。会话使用 D1 `mcp-hub`。GitHub 回调 `https://mcp.isok.dev/auth/github/callback`，仅需 Worker Secrets `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`，来源见 `git@git.isok.dev:faithleysath/personal-ops.git`（本机 `/Users/laysath/Documents/ChatGPT/个人运维`）的 `BITWARDEN.md`。随机会话仅存摘要，不保存 GitHub 令牌。

已激活用户可直接使用。新用户按小写 GitHub 登录名匹配白名单，否则需邀请码。个人接口使用会话，写操作同时校验站点 Origin 与 `/api/me` 返回的 CSRF 值（`X-CSRF-Token`）。

- `POST /api/me/activate` 提交 `{code}`。激活后用 `/api/me/keys` 管理最多 5 把有效 Key（创建用 `{label}`，明文仅返回一次）；客户端选择 `Authorization: Bearer <key>` 或 `X-API-Key: <key>`。不带头时匿名，错误凭据不会回退匿名。
- `POST /api/me/endpoints` 提交 `{name,config}`，最多 10 个。配置可选 `services`、`tools`、`exclude` 字符串数组；`/mcp/c/<id>` 只接受本人 Key，不接受查询参数。
- 发布流水线用独立的 `CLOUDFLARE_D1_TOKEN` 在部署前应用 `gateway/migrations/`。运行配置按 `gateway/policy/runtime.ts` 的顶层字段名逐行存入 `runtime_config`，值为 JSON，实例缓存 20 秒。

## MCP 协议版本

`/mcp`、`/mcp/c/<id>` 和三个服务直连入口由 `gateway/mcp/` 统一处理。工具列表来自构建时校验的目录，改工具定义后运行 `npm run catalog`。所有入口只接受单条 JSON-RPC POST。

- [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)：无需握手。每次请求在 `params._meta` 提供 `io.modelcontextprotocol/protocolVersion` 和 `io.modelcontextprotocol/clientCapabilities`（可为空对象），同时发送与正文一致的 `MCP-Protocol-Version`、`Mcp-Method`；调用工具还需 `Mcp-Name`。用 `server/discover` 查询版本和能力。定制或鉴权视图的发现和列表均为 `private`、`ttlMs: 0`。
- 旧客户端用 `initialize` 协商，支持 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` 和 SDK 历史兼容版 `2024-10-07`（按 11 月版字段）。未知握手版本回退到 `2025-11-25`。后续请求请带协商后的 `MCP-Protocol-Version`；缺省按 `2025-03-26` 返回，工具输出读 `content`。2025 年 3 月起提供工具注解，6 月起提供标题、输出 Schema 和可用的结构化结果。

## 统一接入 · Code Mode

统一入口始终提供所有非维护服务的业务工具，匿名和带 Key 均可调用。按工具定制请使用账号页的专属端点。

只需一个端点 [https://mcp.isok.dev/mcp](https://mcp.isok.dev/mcp)，也可继续使用上面的单服务端点。

```sh
claude mcp add --transport http hub "https://mcp.isok.dev/mcp"
```

- `search_tools({ query?, service?, tool?, detail?, limit?, cursor? })` 返回当前端点的工具签名与命中总数 `total`，不返回额度。默认每页 20 条，最多 50 条；简版按 12 KiB 分页，`detail: true` 附参数和返回定义，按 24 KiB 分页。保持筛选条件不变，把 `nextCursor` 传给 `cursor` 继续查询。
- `run_code({ code })` 接收异步函数体，如 `return await hub.tomato_novel.get_hot_search({})`，也可用 `hub.call("tomato-novel", "get_hot_search", {})`。默认自动解包，`hub.raw` 保留 MCP result。单工具结果超过 64 KiB 抛出可捕获的 `RESULT_TOO_LARGE`。策略中止不可捕获；脚本失败时从 `content[0].text` 解析 `{ error, receipt }`，查看成功、失败和仍未确认的调用，避免重复执行。
  - `hub.api()` 同步列出服务，传服务名查看工具列表，传 `"服务名.工具名"` 查看详细签名，也可传与 `search_tools` 相同的筛选对象。每次脚本最多查询 12 次，不占业务调用次数。
  - 默认附带前 4 张图片（索引从 0 开始，超出为 null）。取图后用 `hub.images.keep([2, 0])` 按指定顺序保留，重复索引只取第一次，`[]` 丢弃全部。
- `submit_feedback` 需额外指定 service，仅限用户明确同意后独立调用，禁止脚本提交。

Workers Paid 上使用独立 QuickJS 上下文，不提供网络、动态求值、定时器或持久化。代码 8 KiB、堆 8 MiB、栈 256 KiB、25 秒、最多 6 次调用且并发不超过 2；每个工具传入 64 KiB，日志与输出合计 16 KiB。匿名每 IP 每分钟 10 次、每天 100 次，登录用户每分钟 10 次，全站每天 1,000 次。各业务原有限流与预算仍生效。全站 AI 默认日预算 9,000 Neurons（反馈独占 3,000，降级另扣；转写和梗概共享 6,000，免费额度内留 1,000 余量）。`gateway/policy/ai.ts` 集中定义模型、费率和生成参数，所有生成调用关闭思考模式。

`GET /api/usage` 只展示近 7 天成功至少 5 次的业务工具，服务总数按可见工具求和。边缘缓存 10 分钟、全站快照 15 分钟。市场按目录排序，可搜索服务名、描述、标签或工具。

公开 MCP 网关。业务工具只读，意见箱经确认后可公开写入 GitHub。在服务详情选择 Claude Code、Cursor、Codex 或 curl，复制对应配置。作品版权属于原作者与平台，请遵守上游服务条款。

```sh
npm ci --ignore-scripts
npm run verify-mcp-hub
npx wrangler dev -c gateway/wrangler.jsonc -c servers/tomato-novel/wrangler.jsonc --local
```

使用 Node.js 24。服务清单在 `shared/services.ts`，`npm run catalog` 离线生成工具目录 `catalog/tools.json` 和按 slug 分组的服务身份与说明 `catalog/meta.json`。内部调用固定使用 `2025-11-25`，外部版本由 `gateway/mcp/protocol.ts` 协商。官方 SDK 只用于测试。

**接入第 4 个 MCP**

1. 在 `shared/services.ts` 注册唯一 slug 和宿主类型。在 `servers/<slug>/tools.ts` 用 `defineTool`、`z.strictObject` 和对象输出定义工具；网关扩展用 `defineGatewayTool`。从 `manifest.ts` 导出含服务身份、说明和工具的 manifest，并登记到 `scripts/catalog.ts`。
2. 在 `index.ts` 接入：inline 调用 `createExecutor`；service 与 remote 用 `createRpcHandler` 提供 GET /health、POST /mcp。service 配置私有 `wrangler.jsonc` 和网关绑定；remote 另建 `main.ts` 与固定回源配置。
3. 补齐 `gateway/adapters/index.ts`、`gateway/health.ts`、`shared/policy.ts` 和 `web/components.ts` 的 slug 映射（海报可省略），添加测试。执行 `npm run catalog`、`npm run verify-mcp-hub`，连同两份目录快照提交。

门户四类静态页和后台外链资产由 `web/` 构建，后台 HTML 由 Worker 鉴权后返回。网关只接受单条 JSON-RPC POST（64 KiB）；边缘防洪每 IP 每分钟 1,500 次。内存双窗口默认匿名 IP 全局及单服务各 600 次/分、120 次/10 秒，登录用户 1,200 次/分、240 次/10 秒。子调用不重扣入口额度；实际回源另计单服务全局额度，高成本工具独立计数。登录用户免个人日调用额度，仍受全站和媒体安全预算约束。tomato-novel-mcp 单实例串行运行，最多排队 8 个，含排队总预算 27 秒，上游响应上限 4 MiB。

## 意见箱与详情页

[番茄小说](https://mcp.isok.dev/servers/tomato-novel)、[哔哩哔哩](https://mcp.isok.dev/servers/bilibili) 和 [网易云音乐](https://mcp.isok.dev/servers/netease-music) 的工具表由 `scripts/build.ts` 读取 `catalog/tools.json` 与 `catalog/index.ts` 生成。直连附带的 `submit_feedback` 参数单列在反馈窗口中。新增独立后端时同步接入其构建期定义。首页和详情均为静态资源，展开意见箱才查询共享额度并加载 Turnstile。

网关统一追加 `submit_feedback`，不依赖后端。仅在用户明确同意公开反馈后调用；请勿提交凭据、隐私和链接。网页另需 Turnstile 验证。过滤后由 Workers AI 审校（Qwen 3.8，调用失败时改用 Gemma 4），只接受分类与候选编号。固定模板新建 Issue 或为已有 Issue 附议，失败时请手动提交。网关专用 Worker Secrets `FEEDBACK_GITHUB_TOKEN`、`TURNSTILE_SECRET` 不进入 CI 或后端。

限额见 `shared/policy.ts`。单例 SQLite Durable Object 按 UTC 日预扣审校与建单额度，降级另计一次，失败不返还；IP 使用加盐哈希，附议按 IP 和 Issue 滚动 24 小时去重。部署保留 `HubLedger` 迁移记录。

## 番茄阅读：28 个工具（27 个只读 + 意见箱）

直连和 Code Mode（全站 51 个业务工具）共用网关缓存。搜索、榜单内容、首页、热搜、分类选书缓存 150 秒；书详、目录、评论等缓存 900 秒；正文、批量预览、章节反查和链接解析缓存 6 小时。不缓存通用 API、音频地址和本地接口目录。

- 章节梗概：`get_chapter_digest({ item_id, book_id? })` 用 GLM 4.7 Flash 提炼剧情、事件、人物和悬念，长章取前 4,500 字与末 1,500 字。较短的 AI 梗概可补入标明出处的章末原文。AI 成功结果缓存 30 天，命中不扣额度。UTC 日每 IP 最多生成 10 章，全站最多 1,500 Neurons；按输入字节上界和 320 输出 token 预扣，失败不退。限额、超时或校验失败时返回首尾原句（fallback），不缓存。

- 批量章节梗概：`get_chapter_digests({ item_ids, book_id?, max_generate? })` 接受 1–20 个 6–24 位数字 ID，长 ID 请用字符串。按首次出现顺序去重，一次查完缓存，再按顺序处理最多 `max_generate` 个未命中章节（默认 3，范围 0–5，0 仅查缓存，并发 2），与单章共用额度和降级策略。`items` 按输入顺序返回，剩余的 `pending_item_ids` 可用于下次请求。`counts` 分别统计去重请求、命中、新生成 AI 梗概、降级和待处理章数。

- 链接解析：`resolve_link({ url })` 本地解析 `fanqienovel.com` 书页或最多请求 3 次 `changdunovel.com/t/` 短链，不进入 WASM 队列。将返回的字符串 `book_id` 传给 `get_book_detail`。

- 分类选书：`get_categories` 原参数和默认输出不变。传 `mode: "selection"`，将 `categories[].selection` 原样交给 `get_category_results`。返回的 `filters` 列出筛选组和选项；请求时传 `{组 id: 选项 id}`，最多 8 组。翻页将 `next_cursor` 原样传给 `cursor`，条件变化时从首页开始。`available: false` 表示上游未提供有效令牌，请更换频道或稍后重试，不要自行拼接。
- 章节预览：从 `get_book_directory` 选 1–20 个 `item_id`，用 `get_chapter_summaries` 查询上游预览，不是 AI 摘要。只有章节 ID 时用 `get_item_info` 反查 `book_id`。
- 章评与段评：`get_chapter_reviews` 仅返回有评论的段落索引、计数及上游提供的评论 ID，不含评论正文。
- 改编：`get_book_adaptation` 返回改编剧的 `series_id` 和分页章节映射。用 `get_series_detail` 分页获取剧集、时长和封面；需要目录条目 ID 时可将系列 ID 作为 `book_id` 传给 `get_book_directory`。
- 长 ID 请使用字符串。通用工具仅允许 `/api/v1/*` 只读 GET，不提供账号、写入或批量全文接口。

### 查询补充接口

优先使用具名工具；确需调用 `call_read_api` 时，先调用 `list_read_apis` 查清真实路径模板与参数，不猜路径。目录完全在内存中查询，不进入 WASM 队列或访问上游。

- 默认隐藏纯别名，按 `category`、`keyword` 或 `path` 筛选，默认每页 20 条。传 `{"include_aliases":true,"limit":50}` 查看全部 27 条（22 条补充接口、5 条别名）。
- 例如传 `{"path":"/api/v1/series/{id}/comments"}` 查剧评参数。用真实系列 ID 替换 `{id}`，再将具体路径和 `query` 交给 `call_read_api`。只有前缀时列出匹配项。
- 目录依据 PR #648 处理器和本仓库 WASM 离线分发结果维护。能分发不保证上游可用，先读 `caution`。不收录具名主路由、写入、账号、批量全文或 `/v1/*` 接口。

## 哔哩哔哩：16 个工具（15 个只读 + 意见箱）

视频导览、公开字幕或 Whisper 转写、定点截帧由香港独立媒体进程处理。新转写每日全站 120 分钟（6,000 Neurons），每 IP 20 分钟、每视频 30 分钟，实际可用分钟数受共享业务池限制。

[工具、参数和部署](servers/bilibili/README.md)。无需登录，不携带 Cookie。使用 `npm run build-bilibili` 构建并离线冒烟，产物在静态站目录之外。

## 治理台

`/admin` 与 `/api/admin/*` 使用 Cloudflare Access JWT，不接受个人 Key。写操作还要同源 Origin、`X-Admin-CSRF: 1` 和 JSON；D1 批处理同时写入变更与管理员审计，邀请码明文仅创建时显示。最近 100 条见审计日志。

- 概览按 24 小时、7 天或 30 天汇总。匿名和登录分组从写入 blob8 起统计；今日 AI 为 UTC 当天 HubLedger 记账量，并非账单。
- 限流与安全阀调整双窗口和 5 个高成本工具，AI 日上限不超过 9,000。保存后本实例立即刷新缓存，其他实例最多缓存 20 秒。恢复默认同时解除维护。
- 服务与准入可管理维护公告、邀请码、白名单、用户状态和 Key；白名单在 GitHub 登录时生效。公开 `/api/services` 仅返回维护中的服务。

## 发布与运营

main 通过 CI 验证后依次发布香港 bilibili-mcp、tomato-novel-mcp、mcp-hub，并校验线上握手和工具清单。自定义域名独立管理，不在应用部署中改写。两个 Worker 禁用 workers.dev 与预览 URL。网关通过 Service Binding 调用番茄，通过固定 HTTPS 源站和 BILIBILI_ORIGIN_KEY 调用哔哩哔哩。后台 /admin 需要 Cloudflare Access 和 Worker JWT 双重校验。Worker Secret：ACCESS_ALLOWED_EMAIL、ACCESS_ISSUER、ACCESS_AUD、IP_SALT；未配置鉴权时拒绝访问。统计写入 Workers Analytics Engine，仅记录受控维度、时延、字节数和按日变化的短哈希，使用 Analytics SQL binding 查询。不要提交任何运行时凭据或个人身份信息。

## 来源与许可

主仓采用 [AGPL-3.0-or-later](LICENSE)（GNU Affero GPL 第 3 版或后续版本），[公开源码](https://github.com/faithleysath/mcp-hub)。第三方组件保留原许可。

哔哩哔哩接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），详见[第三方声明](servers/bilibili/README.md)。

servers/tomato-novel 的 TypeScript 改自 fq-mcp，保留其 [MIT 声明](servers/tomato-novel/LICENSE)。WASM 采用 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648) 的 fanqie-category 1.0.34，保留 [GPL-3.0 原文](servers/tomato-novel/wasm/LICENSE-GPL-3.0.txt)。

[对应 Rust 源码与构建文件](https://github.com/ch6vip/novel-sound/tree/7731950e7b6ee40cf826bc64cacef9c33dbf789e/Plugin/fanqie-category)：在 novel_profile.rs 的 query 方法开头加入 `if self == Self::Fanqie { return raw.to_owned(); }`，使搜索分页及分类参数保持原样。在插件目录运行：

```sh
rustup target add wasm32-wasip1
cargo build --locked --release --target wasm32-wasip1 --no-default-features --features novel-wasm-fanqie-json --lib
```

将 target/wasm32-wasip1/release/fqapi_core.wasm 放入 servers/tomato-novel/wasm/。
