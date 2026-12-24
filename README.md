# MCP Hub

[Code Mode](https://mcp.isok.dev/) · [服务市场](https://mcp.isok.dev/servers) · [我的空间](https://mcp.isok.dev/account) · [健康检查](https://mcp.isok.dev/health) · [番茄阅读 MCP](https://mcp.isok.dev/mcp/tomato-novel) · [哔哩哔哩 MCP](https://mcp.isok.dev/mcp/bilibili) · [网易云音乐 MCP](https://mcp.isok.dev/mcp/netease-music)

## 网页登录

`/account` 支持 GitHub 登录和退出，回调后返回账号页。首页复制统一地址，登录后在账号页勾选工具并管理自定义端点。公开 MCP 端点无需登录。会话使用 D1 `mcp-hub`。GitHub 回调 `https://mcp.isok.dev/auth/github/callback`，仅需 Worker Secrets `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`，来源见 `git@git.isok.dev:faithleysath/personal-ops.git`（本机 `/Users/laysath/Documents/ChatGPT/个人运维`）的 `BITWARDEN.md`。随机会话仅存摘要，不保存 GitHub 令牌。

GitHub 自由注册，初始余额为 0。个人接口使用会话，写操作同时校验站点 Origin 与 `/api/me` 返回的 CSRF 值（`X-CSRF-Token`）。

- 用 `/api/me/keys` 管理最多 5 把有效 Key（创建用 `{label}`，明文仅返回一次）；客户端选择 `Authorization: Bearer <key>` 或 `X-API-Key: <key>`。不带头时匿名，错误凭据不会回退匿名。
- `POST /api/me/endpoints` 提交 `{name,config}`，最多 10 个。配置可选 `services`（服务 slug）、`tools` 和 `exclude`（均为 `service.tool` 数组，如 `["bilibili.search","netease-music.search"]`）。失效旧端点请编辑重选或删除重建。`/mcp/c/<id>` 接受本人 Key 或该地址的 OAuth 授权，不接受查询参数。扩大工具集会撤销旧授权。

### OAuth 接入

- `/mcp` 与 `/mcp/<slug>` 保留匿名调用。需要客户端主动弹出登录时，改填 `https://mcp.isok.dev/mcp/oauth` 或 `/mcp/oauth/<slug>`。首页「如何接入」和服务详情页「接入服务」中选择 OAuth 即可复制对应地址。自定义端点直接填原地址。
- 手填模式（如 Gemini）：在「我的空间 → 已授权应用 → 管理客户端」填写应用给出的完整 HTTPS 回调地址，选择机密并保存一次性显示的 Client Secret，将它与 Client ID 填回应用。仅本人可授权。已授权应用可单独撤销，删除客户端会一并撤销。
- 支持动态注册 `/register`；发现地址 `/.well-known/oauth-authorization-server` 和 `/.well-known/oauth-protected-resource` 后接完整 MCP 路径。使用授权码、S256 和 `mcp:use`；需要续期时另申请 `offline_access`。授权、换码、续期均传同一完整端点 URL 作为唯一 `resource`。访问令牌仅用 Bearer，15 分钟有效；刷新令牌每次轮换，闲置 30 天或授权满 90 天失效，重复使用将撤销整条授权。
- 发布流水线用独立的 `CLOUDFLARE_D1_TOKEN` 在部署前应用 `gateway/migrations/`。运行配置按 `gateway/policy/runtime.ts` 的顶层字段名逐行存入 `runtime_config`，值为 JSON，实例缓存 20 秒。

## MCP 协议版本

`/mcp`、`/mcp/c/<id>` 和三个服务直连入口由 `gateway/mcp/` 统一处理。工具列表来自构建时校验的目录，改工具定义后运行 `npm run catalog`。所有入口只接受单条 JSON-RPC POST。

对外提示词规范（主站与 `scripts/prompt-lint.ts` 白名单服务，当前为 `tomato-novel`、`netease-music`、`bilibili`）：① 跨工具规则只在 `instructions` 写一次；② 工具 `description` 1–2 句说清选型、独特产出与跨参数约束；③ 参数 `description` 不复读 Schema 已有 `type`/`required`/`default`/`min`/`max`；④ 禁写内部术语（如 `免签`/`WASM`/`本机实测`/`归一化`/`DO SQLite`）与失效引用。`npm run lint` 自动执行硬校验；提交修改 `catalog/*.json` 时，受管钩子 `.githooks/pre-commit` 会跑暂存态 Lint 并要求 `CATALOG_REVIEWED=<8位哈希>` 完成语义自检（禁 `--no-verify`）。

- [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning)：无需握手。每次请求在 `params._meta` 提供 `io.modelcontextprotocol/protocolVersion` 和 `io.modelcontextprotocol/clientCapabilities`（可为空对象），同时发送与正文一致的 `MCP-Protocol-Version`、`Mcp-Method`；调用工具还需 `Mcp-Name`。用 `server/discover` 查询版本和能力。定制或鉴权视图的发现和列表均为 `private`、`ttlMs: 0`。
- 旧客户端用 `initialize` 协商，支持 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` 和 SDK 历史兼容版 `2024-10-07`（按 11 月版字段）。未知握手版本回退到 `2025-11-25`。后续请求请带协商后的 `MCP-Protocol-Version`；缺省按 `2025-03-26` 返回，工具输出读 `content`。2025 年 3 月起提供工具注解，6 月起提供标题、输出 Schema 和可用的结构化结果。

## 业务工具契约

单服务调用使用短名，如在 `/mcp/bilibili` 调用 `search({"query":"天文"})`。跨服务目录、端点配置、定价与门户使用 `service.tool`（如 `bilibili.search`）。只接受 Schema 列出的字段，业务参数与结果使用 snake_case，不兼容旧名。
列表看 `items`、`returned`、`limit`，有总数时看 `total`。保持筛选不变，将非空 `next_offset` 或 `next_cursor` 分别传回 `offset` 或 `cursor`。MCP 协议自身分页仍用 `nextCursor`。
业务工具成功时按协商版本读取 `structuredContent` 或 `content[0].text`；失败时 `isError: true`，从文本解析 `ToolFailure`：`{code, message, retryable, retry_after_seconds?}`。HTTP 限流仍看 `Retry-After`。

## 统一接入 · Code Mode

统一入口始终提供所有非维护服务的业务工具，匿名和带 Key 均可调用。按工具定制请使用账号页的专属端点。

只需一个端点 [https://mcp.isok.dev/mcp](https://mcp.isok.dev/mcp)，也可继续使用上面的单服务端点。

```sh
claude mcp add --transport http hub "https://mcp.isok.dev/mcp"
```

- `search_tools({ query?, service?, tool?, detail?, limit?, cursor? })` 返回 `items`（含 `id`、`title`、`signature`）与命中总数 `total`，不返回额度。默认每页 20 条，最多 50 条；简版按 12 KiB 分页，`detail: true` 附参数和返回定义，按 24 KiB 分页。保持筛选条件不变，把 `next_cursor` 传给 `cursor` 继续查询。
- `run_code({ code })` 接收异步函数体，如 `return await hub.tomato_novel.get_hot_search({})`，也可用 `hub.call("tomato-novel", "get_hot_search", {})`。默认自动解包，`hub.raw` 保留 MCP result。单工具结果超过 128 KiB 抛出可捕获的 `RESULT_TOO_LARGE`。策略中止不可捕获；脚本失败时从 `content[0].text` 解析 `{ error, receipt }`，查看成功、失败和仍未确认的调用，避免重复执行。
  - `hub.api()` 同步列出服务，传服务名查看工具列表，传 `"服务名.工具名"` 查看详细签名，也可传与 `search_tools` 相同的筛选对象。每次脚本最多查询 20 次，不占业务调用次数。
  - 默认附带前 8 张图片（索引从 0 开始，超出为 null）。取图后用 `hub.images.keep([2, 0])` 按指定顺序保留，重复索引只取第一次，`[]` 丢弃全部。
- `submit_feedback` 需额外指定 service，仅限用户明确同意后独立调用，禁止脚本提交。

Workers Paid 上使用独立 QuickJS 上下文，不提供网络、动态求值、定时器或持久化。代码 32 KiB、堆 16 MiB、栈 256 KiB、60 秒、中断检查上限 10,000 次、最多 16 次调用且并发不超过 4；每个工具传入 128 KiB，日志与输出合计 32 KiB。run_code 每次 10 Credits，子调用实时收费；余额不足硬中止，已扣余额合并为一笔流水。控制面、search_tools、hub.api()、submit_feedback 免费。

`GET /api/usage` 只展示近 7 天成功至少 5 次的业务工具，服务总数按可见工具求和。边缘缓存 10 分钟、全站快照 15 分钟。市场按目录排序，可搜索服务名、描述、标签或工具。

公开 MCP 网关。业务工具只读，意见箱经确认后可公开写入 GitHub。在首页或服务详情选择 Claude Code、Cursor 或 Codex，复制对应配置。匿名或带 Key 时也可选 curl。作品版权属于原作者与平台，请遵守上游服务条款。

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

门户四类静态页和后台外链资产由 `web/` 构建，后台 HTML 由 Worker 鉴权后返回。网关只接受单条 JSON-RPC POST（128 KiB）；边缘防洪每 IP 每分钟 1,500 次。D1 为同 IP（IPv6 /64）匿名及登录请求共享 500 Credits / 5 分钟，超出自动扣个人余额。1 Credit = $0.00001。GET /api/pricing 缓存 60 秒，GET /api/me/ledger 返回本人最近 100 笔余额流水。普通工具默认命中 1，网易云与番茄免签直连回源默认 5，番茄 WASM 串行回源默认 10，B 站回源默认 15；番茄与网易云的 `list_read_apis` 与 `resolve_link` 默认 1。上游 5xx、429、超时退款。tomato-novel-mcp 的免签公开工具纯 TS 直连（6 秒单请求、10 秒总时限、4 MiB）；正文/目录等 WASM 分支单实例串行，最多排队 8 个，含排队总预算 27 秒，上游响应上限 4 MiB；所有番茄输出按 48 KiB UTF-8 字节裁剪并统一附带 `freshness` 新鲜度元数据。

## 意见箱与详情页

[番茄小说](https://mcp.isok.dev/servers/tomato-novel)、[哔哩哔哩](https://mcp.isok.dev/servers/bilibili) 和 [网易云音乐](https://mcp.isok.dev/servers/netease-music) 的工具表由 `scripts/build.ts` 读取 `catalog/tools.json` 与 `catalog/index.ts` 生成。直连附带的 `submit_feedback` 参数单列在反馈窗口中。新增独立后端时同步接入其构建期定义。首页和详情均为静态资源，展开意见箱才加载 Turnstile。

网页意见箱使用 Turnstile，MCP 仅在用户明确同意公开反馈时调用。规则过滤凭据、链接、推广和敏感信息，不调用 AI。每 IP 每分钟 2 次，网页与 MCP 共享每 IP 每日 10 次，60 秒内去重。服务端对规范化的 `[service, kind, summary, detail]` JSON 做 SHA-256，写入隐藏注释 `<!-- mcp-hub-feedback:v1:<hash> -->`。只按该指纹匹配最近更新的 30 个开放条目中的非 PR Issue，不比较标题和说明。MCP 返回英文，`/api/feedback` 返回中文。HubLedger 按 UTC 日限制全站合计新建 50 单，建单冷却 15 秒，同 IP 同 Issue 附议间隔 24 小时。

## 番茄阅读：35 个工具（34 个只读 + 意见箱）

直连和 Code Mode（全站 91 个业务工具）共用网关缓存（番茄 v4、网易云 v4、B 站 v4，直接换键，不双读或回填），并统一在成功结果中返回 `freshness: { cached, age_sec, ttl_sec, fetched_at }`。搜索、榜单内容、首页、热搜、分类选书、角色搜索缓存 150 秒；书详、目录、书内全文搜、书评/章评/划线/书圈/多媒体与短剧评论等缓存 900 秒；正文、批量预览、章节反查和链接解析缓存 6 小时；Worker 隔离内另缓存整目录（600 秒）与整章正文（3600 秒）。不缓存通用 API、时效音频地址（`get_audio_source`）和本地接口目录。

- 章节梗概：`get_chapter_digest({ item_id, book_id? })` 用 GLM 4.7 Flash（v5 缓存键）高密度提炼剧情推进、人物关系、伏笔线索与真实章末悬念。约 16,000 字内直出全章（`coverage: "full"`）；超长章按正文顺序分 2–3 段提炼再合并（仍只收 1 章 AI Credits）；极端超长时分别传入开头和结尾采样，无法生成时返回原文摘录（`coverage: "sampled" | "excerpt"`）。AI 成功结果缓存 30 天，基础 5 Credits，每新生成章另计 100，缓存与降级只收基础费。

- 批量章节梗概：`get_chapter_digests({ item_ids, book_id?, max_generate? })` 接受 1–20 个 6–24 位数字 ID，长 ID 请用字符串。按首次出现顺序去重，一次查完缓存，再按顺序处理最多 `max_generate` 个未命中章节（默认 3，范围 0–5，0 仅查缓存，并发 2）。单章正文读取失败隔离进 `failed_items` 且不扣生成费；`items` 按输入顺序返回，剩余 `pending_item_ids` 可继续续查。

- 书内定位、速读与真实口碑：`search_in_book` 免签直连书内全文检索；`get_book_directory` 支持 `view: "outline"` 分卷骨架、`order: "desc"` 倒序和互斥定位器（`index`/`item_id`/`title_query` + `around`）；`get_chapter_content` 支持 `anchor` 锚点精读与 `book_id` + `include_nav` 上下章导航；`get_book_quotes`（热门划线/书摘）、`get_chapter_comments`（章评正文/弹幕段评）、`get_book_circle`（书圈话题/社区讨论）、`search_characters`（角色卡）、`get_media_comments`（有声/漫画评论与音频弹幕）、`get_series_comments`（短剧剧评/热评/回复/弹幕）。

- 链接解析：`resolve_link({ url })` 本地解析 `fanqienovel.com` 书页或最多请求 3 次 `changdunovel.com/t/` 短链，不进入 WASM 队列。将返回的字符串 `book_id` 传给 `get_book_detail`。

- 分类选书：`list_categories` 传 `mode: "selection"`，将 `items[].selection` 原样交给 `get_category_results`。返回的 `filters` 列出筛选组和选项；请求时传 `{组 id: 选项 id}`，最多 8 组。翻页将 `next_cursor` 原样传给 `cursor`，条件变化时从首页开始。`available: false` 表示上游未提供有效令牌，请更换频道或稍后重试，不要自行拼接。
- 章节预览：从 `get_book_directory` 选 1–20 个 `item_id`，用 `get_chapter_summaries` 查询上游预览，不是 AI 摘要。只有章节 ID 时用 `get_item_info` 反查 `book_id`。
- 章评与段评：`get_chapter_reviews` 仅返回有评论的段落索引、计数及上游提供的评论 ID，不含评论正文。
- 改编：`get_book_adaptation` 返回改编剧的 `series_id` 和分页章节映射。用 `get_series_detail` 分页获取剧集、时长和封面；需要目录条目 ID 时可将系列 ID 作为 `book_id` 传给 `get_book_directory`。
- 长 ID 请使用字符串。批量预览须同时提供 `book_id` 和 `item_ids`。

### 查询补充接口

优先使用具名工具。`list_read_apis({})` 在本地列出 6 个固定模板及参数：`recommend_channels`、`ugc_stories`、`book_share`、`ugc_story_detail`、`series_share`、`video_playback`。按目录传扁平参数，例如 `call_read_api({"api_id":"book_share","book_id":"7143038691944959011"})`。不接受自定义路径、查询对象或别名。

## 哔哩哔哩：33 个工具（32 个只读 + 意见箱）

`resolve_link` 由网关解析，支持 b23.tv，默认 1 Credit。28 个普通工具覆盖六类搜索、榜单、视频与互动、创作者、公开收藏、剧集和直播。另有 3 个媒体工具，香港媒体读取每日上限 100 GiB，UTC 零点重置。

B 站导览命中 5、新算 50；截帧 80、预览图降级 20。字幕 15，ASR 缓存 5，新转写 10 + 每分钟 100（按秒折算向上取整）。AI 预占只退不补，先退余额再退同窗免费额；推理失败不收 AI 增量，已发出推理仍计 Neurons。

[工具、参数和部署](servers/bilibili/README.md)。无需登录，不转发用户 Cookie，仅在官方业务域使用匿名设备标识。使用 `npm run build-bilibili` 构建并离线冒烟，产物在静态站目录之外。

## 网易云音乐

直连 `https://mcp.isok.dev/mcp/netease-music`，提供 25 个只读工具，另有公共意见箱。用 `search` 搜索，或用 `resolve_link` 解析分享文案；再按字符串 ID 查询歌曲、歌单、歌词、评论、曲风、播客和 MV。16 个固定补充模板、完整动作和示例见 [工具说明](servers/netease-music/README.md)。

Worker 直连公开接口，只有相似歌手用匿名访客身份。列表不带封面，图片按需查 `get_covers`。不提供音视频直链或账号操作。成功结果附带新鲜度，按 48 KiB 裁剪；默认命中 1 Credit、未命中 5 Credits，参数错误、风控和上游失败不计费。

## 治理台

`/admin` 与 `/api/admin/*` 使用 Cloudflare Access JWT，不接受个人 Key。写操作还要同源 Origin、`X-Admin-CSRF: 1` 和 JSON；D1 批处理同时写入变更与管理员审计。最近 100 条见审计日志。

- 概览按 24 小时、7 天或 30 天汇总。匿名和登录分组从写入 blob8 起统计；今日 AI 为 UTC 当天 HubLedger 记账量，并非账单。
- 定价与额度支持维护开关、普通工具按 `service.tool` 单独定价（失效旧键不显示，保存时移除）和 AI 安全阀。只要使用了 IP 免费额度，就计入免费 AI 池（默认 9,000 N/日）；仅全额个人余额支付计入付费 AI 池（默认 50,000 N/日）。两池按 UTC 日重置，后台可从 0 调至各自默认值。免费池不足以覆盖本次或整批预估时，余额足够的登录用户自动改为全额自付，否则不发起新推理，缓存与官方字幕仍可用。配置本实例立即刷新，其他实例缓存 20 秒。
- 成员与密钥支持停用、吊销和人工充扣。POST /api/admin/users/:id/credits 必填整数 delta、reason、idempotencyKey。迁移 0002 先于网关发布，切换期间旧登录回调短暂不可用。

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
