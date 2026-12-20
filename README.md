# MCP Hub

[服务目录](https://mcp.isok.dev/) · [健康检查](https://mcp.isok.dev/health) · [番茄阅读 MCP](https://mcp.isok.dev/mcp/tomato-novel) · [哔哩哔哩 MCP](https://mcp.isok.dev/mcp/bilibili)

## 登录与独立只读包

首页用 GitHub 登录，复制 `https://mcp.isok.dev/mcp/me/<key>` 到支持 OAuth 的客户端。单服务 `tomato-novel`（27 个）、`bilibili`（15 个）、`netease-music`（9 个）使用原工具名。`pack` 默认提供 5 个精选工具（版本 1），可在首页勾选 1–30 个固定工具，名称为 `<service_key>__<tool>`（服务名中的连字符转下划线）。每次保存版本加一，已授权应用同步生效，客户端需刷新列表。不走公共边缘缓存和热度统计。每个账户共享固定窗口 1,200 次/分、240 次/10 秒，首页查看余量及撤销授权。退出网页登录不会撤销客户端。

- 客户端走 CIMD 或 `POST /oauth/register`（名称、1–5 个 HTTPS 或 HTTP 回环回调、认证方式 `none`）。授权码流程使用 S256，授权、换码和刷新均传完整端点为 `resource`，权限 `mcp:<key>:read`，各端点单独授权。访问令牌 15 分钟，刷新令牌轮换。门户撤销和 `/oauth/revoke` 均撤销整项授权。旧入口不变，`/mcp/code` 保留为 404。
- 首次发布前在 D1 `mcp-hub-identity` 依次执行 `apps/gateway/migrations/0001_identity.sql`、`apps/gateway/migrations/0002_user_packs.sql`，绑定 OAuth KV；SQLite `UserDO` 由 Wrangler v2 迁移创建。GitHub 回调 `https://mcp.isok.dev/auth/github/callback`，仅需 Worker Secrets `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`，来源见 `git@git.isok.dev:faithleysath/personal-ops.git`（本机 `/Users/laysath/Documents/ChatGPT/个人运维`）的 `BITWARDEN.md`。随机会话仅存摘要，不保存 GitHub 令牌。
- 冒烟：无 Bearer 请求端点应返回 401 和资源发现地址；登录后在客户端同意授权，核对四项工具及余量，撤销后旧令牌应返回 401，刷新返回 invalid_grant。

## 私有设备（V1-B）

在仓库根目录用 Node 24 或更新版本执行 `npm ci --ignore-scripts`，下文用 `node_modules/.bin/mcp-hub-node`（或 `node packages/cli/index.ts`）。在门户登录、生成配对码，5 分钟内在可信设备执行：

```sh
node_modules/.bin/mcp-hub-node pair
node_modules/.bin/mcp-hub-node mount add local search,read http://127.0.0.1:8000/mcp
node_modules/.bin/mcp-hub-node mount add files search node /absolute/path/server.js
node_modules/.bin/mcp-hub-node mount list
node_modules/.bin/mcp-hub-node mount remove files
node_modules/.bin/mcp-hub-node auth set bilibili
node_modules/.bin/mcp-hub-node auth status bilibili
node_modules/.bin/mcp-hub-node doctor
node_modules/.bin/mcp-hub-node run
```

- 配对码、Cookie 和口令只从标准输入读取，不要放进命令、历史、脚本、环境变量或日志。Cookie 仅存本机钥匙串。没有钥匙串时显式使用 `auth set bilibili --confirm-encrypted-file`，另输至少 12 位口令，使用 scrypt + AES-256-GCM。先停 Core，再用 `auth clear bilibili` 清除。挂载变更后执行 `mcp-hub-node reload`，按新配置重新连接。加密文件模式需先用 CLI `run` 输入口令。
- 配对后，Pi 1.10 可用 `pi -e ./packages/pi-extension/index.js` 试用，常驻时将包加入 Pi 自动发现路径，`/mcp-hub` 查看状态，`/reload` 随会话释放并重新挂接。dsh 在 Node Host 加载 `packages/dsh-plugin/index.js`，没有浏览器入口。
- CLI `run`、Pi 会话和 dsh 共用一个独立 Core；退出只释放自己的连接，最后一个退出时自动停机。`mcp-hub-node status` 不会启动 Core，`mcp-hub-node stop` 会停止所有宿主共用的 Core。仅同一用户的可信进程应访问 `~/.mcp-hub`。
- `/mcp/me/private`（`device:mcp:invoke`）仅发布手动选择的工具，名称带设备 ID 和挂载名。只挂可信服务，调用可能写入或删除数据；参数、结果和工具描述都会经网关传输。离线不切换。吊销立即断开；重新配对前移除本地已吊销的 `~/.mcp-hub/device.json`。
- `/mcp/me/bilibili-personal`（`bilibili:personal:read`）通过已启用 B 站的在线设备读取字幕、总结、收藏、稍后再看和历史。两端点分别授权，均需完整 resource。第三份 D1 迁移为 `apps/gateway/migrations/0003_devices.sql`。

## 统一接入 · Code Mode

只需一个端点 [https://mcp.isok.dev/mcp](https://mcp.isok.dev/mcp)，也可继续使用上面的单服务端点。

```sh
claude mcp add --transport http hub https://mcp.isok.dev/mcp
```

- `search_tools({ query?, service?, tool?, detail? })` 查询构建时生成的业务工具签名和额度。使用 `detail: true` 查看参数定义。
- `run_code({ code })` 接收异步函数体，如 `return await hub.tomato_novel.get_hot_search({})`。也可用 `hub.call("tomato-novel", "get_hot_search", {})`。返回 MCP result，图片以零起始 index 关联外层附件（最多 4 张，超出为 null）。大响应裁剪后标记 truncated。
- `submit_feedback` 需额外指定 service，仅限用户明确同意后独立调用，禁止脚本提交。

Workers Paid 上使用独立 QuickJS 上下文，不提供网络、动态求值、定时器或持久化。代码 8 KiB、堆 8 MiB、栈 256 KiB、25 秒、最多 6 次调用且并发不超过 2；每个工具传入 64 KiB，日志与输出合计 16 KiB。每 IP 每分钟 10 次、每天 100 次，全站每天 1,000 次。各业务原有限流与预算仍生效。全站 AI 日预算 9,000 Neurons（反馈独占 3,000，降级另扣；转写和梗概共享 6,000，免费额度内留 1,000 余量）。`apps/gateway/ai.ts` 集中定义模型、费率和生成参数，所有生成调用关闭思考模式。

`GET /api/usage` 只展示近 7 天成功至少 5 次的业务工具，服务总数按可见工具求和。边缘缓存 10 分钟、全站快照 15 分钟。默认按常用排序，可切回目录顺序。

公开 MCP 网关。业务工具只读，意见箱经确认后可公开写入 GitHub。打开目录，选择 Claude Code、Cursor、Codex 或 curl，复制对应配置。作品版权属于原作者与平台，请遵守上游服务条款。

```sh
npm ci --ignore-scripts
npm run typecheck && npm test && npm run build && npm run dry
npx wrangler dev -c apps/gateway/wrangler.jsonc -c servers/tomato-novel/wrangler.jsonc --local
```

使用 Node.js 24。入口为 `catalog/index.ts`：每个条目声明唯一 slug、工具、标签、全局限速档位和 service 绑定、固定 remote 源站或 inline 实现。新服务须实现内部 GET /health、POST /mcp，在 Worker 配置中声明相应绑定，并同步冒烟测试。静态页由 src/ 构建，不包含后台。网关只接受单条 JSON-RPC POST（64 KiB）；每个 IP 每分钟 600 次、每 10 秒 120 次，按边缘位置近似计数。tomato-novel-mcp 单实例串行运行，最多排队 8 个，含排队总预算 27 秒，上游响应上限 4 MiB。

## 意见箱与详情页

[番茄阅读](https://mcp.isok.dev/servers/tomato-novel) 与 [哔哩哔哩](https://mcp.isok.dev/servers/bilibili) 的参数表由 `scripts/tools.ts` 读取真实工具定义生成。新增独立后端时同步接入其构建期定义。首页和详情均为静态资源，展开意见箱才查询共享额度并加载 Turnstile。

网关统一追加 `submit_feedback`，不依赖后端。仅在用户明确同意公开反馈后调用；请勿提交凭据、隐私和链接。网页另需 Turnstile 验证。过滤后由 Workers AI 审校（Qwen 3.8，调用失败时改用 Gemma 4），只接受分类与候选编号。固定模板新建 Issue 或为已有 Issue 附议，失败时请手动提交。网关专用 Worker Secrets `FEEDBACK_GITHUB_TOKEN`、`TURNSTILE_SECRET` 不进入 CI 或后端。

限额见 `shared/policies.ts`。单例 SQLite Durable Object 按 UTC 日预扣审校与建单额度，降级另计一次，失败不返还；IP 使用加盐哈希，附议按 IP 和 Issue 滚动 24 小时去重。部署保留 `FeedbackLedger` 迁移记录。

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

## 发布与运营

main 通过 CI 验证后依次发布香港 bilibili-mcp、tomato-novel-mcp、mcp-hub，并校验线上握手和工具清单。自定义域名独立管理，不在应用部署中改写。两个 Worker 禁用 workers.dev 与预览 URL。网关通过 Service Binding 调用番茄，通过固定 HTTPS 源站和 BILIBILI_ORIGIN_KEY 调用哔哩哔哩。后台 /admin 需要 Cloudflare Access 和 Worker JWT 双重校验。Worker Secret：ACCESS_ALLOWED_EMAIL、ACCESS_ISSUER、ACCESS_AUD、IP_SALT；未配置鉴权时拒绝访问。统计写入 Workers Analytics Engine，仅记录受控维度、时延、字节数和按日变化的短哈希，使用 Analytics SQL binding 查询。不要提交任何运行时凭据或个人身份信息。

## 来源与许可

主仓采用 [AGPL-3.0-or-later](LICENSE)（GNU Affero GPL 第 3 版或后续版本），[公开源码](https://github.com/faithleysath/mcp-hub)。第三方组件保留原许可。

哔哩哔哩接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），详见[第三方声明](servers/bilibili/README.md)。

servers/tomato-novel 的 TypeScript 改自 fq-mcp，保留其 [MIT 声明](servers/tomato-novel/LICENSE)。WASM 采用 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648) 的 fanqie-category 1.0.34，保留 [GPL-3.0 原文](servers/tomato-novel/src/wasm/LICENSE-GPL-3.0.txt)。

[对应 Rust 源码与构建文件](https://github.com/ch6vip/novel-sound/tree/7731950e7b6ee40cf826bc64cacef9c33dbf789e/Plugin/fanqie-category)：在 novel_profile.rs 的 query 方法开头加入 `if self == Self::Fanqie { return raw.to_owned(); }`，使搜索分页及分类参数保持原样。在插件目录运行：

```sh
rustup target add wasm32-wasip1
cargo build --locked --release --target wasm32-wasip1 --no-default-features --features novel-wasm-fanqie-json --lib
```

将 target/wasm32-wasip1/release/fqapi_core.wasm 放入 servers/tomato-novel/src/wasm/。
