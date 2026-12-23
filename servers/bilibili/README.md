# 哔哩哔哩只读 MCP

入口 https://mcp.isok.dev/mcp/bilibili 。无需登录，不设置或转发 Cookie，不跟短链，不提供流媒体、下载或写入。
跨服务配置使用 `bilibili.search` 等完整标识。直连先用 `resolve_link` 解析链接，再按业务 ID 调用。编号优先传字符串，安全范围内的正整数也可。

| 工具 | 参数 |
| --- | --- |
| resolve_link | input：BV、AV、UID、CID、EP、SS、MD、直播间、收藏夹或完整链接，最多 512 字符；支持分 P |
| search | query、type（video/user/live），仅首页 |
| get_hot_search | 热搜词 |
| get_popular | 热门视频首页 |
| get_video | video（BV 或 AV）、include_tags（默认关闭），分 P 默认 20、最多 50 |
| get_related | video |
| get_comments | aid，一级评论首页 |
| get_danmaku | cid、start（秒）、duration（默认 60、最多 300），默认 50 条、最多 100 |
| get_user | uid，include_stats 和 include_profile 按需开启 |
| get_season | ss 或 ep，offset 从 0 开始 |
| list_live_areas | offset 从 0 开始 |
| get_live_room | room，include_master 按需开启 |
| get_overview | video、part、start、duration、frames（默认 8，最多 12）、include_images（默认 true） |
| get_transcript | video、part、start、duration（5–60 秒）、source（auto/subtitle/asr）、language（默认 zh） |
| get_frames | video、part、timestamps（1–4 个整数秒，跨度 ≤60 秒）、quality（360p/480p） |

视频工具接受 BV、av 或完整链接，part 默认 1。导览按上游索引采样，橙线表示画面变化、蓝线表示边缘密度，布局标签不代表语义。单 P 最长 120 分钟，覆盖不全把 `coverage.next_start_seconds` 传给 `start` 继续；索引缓存 30 分钟，导览缓存 6 小时。每 IP 3 次/分、30 次/日，全站 300 次/日。
截帧和转写单 P 最长 60 分钟。截帧每 IP 5 次/日、全站 50 次/日；局部解码不可用时以 videoshot_fallback 标识预览图，时间以 actual 为准。
转写优先公开字幕；无字幕时将短音频送至 Cloudflare Whisper Turbo。按视频、分 P、语言和整分钟缓存 24 小时，跨整分可能涉及两个块，命中收 5 Credits；charged_minutes 为本请求新增分块数。新转写按实际秒数折算，安全阀按每块 50 Neurons 预占，并发 1。只返回文字。
香港媒体请求串行、排队最多 2 个，间隔至少 1 秒，媒体流量每日 100 GiB。以下普通工具限额另计。

列表 limit 默认 10、最多 20；本地分页默认 20、最多 50。列表读取 `items`、`returned`，可分页时把非空 `next_offset` 传给 `offset`。成功结果带 `freshness`；失败看 `isError`，文本错误为 `{code,message,retryable,retry_after_seconds?}`。
上游并发 3、间隔至少 350 ms、每分钟 100 次、最多等待 16 个请求。单请求 5 秒，单工具 18 秒。
出现 412 或 -352 时不重试，连续三次冷却五分钟。429 时请稍后再试。后端 LRU 为 512 条、16 MiB、30 秒；WBI 参数缓存 30 分钟。
网关边缘结果缓存 v3（ASR 分块键不变），仅缓存成功的热门、热搜、分区结果 60 秒，视频、相关、番剧、直播间结果 30 秒；不缓存 JSON-RPC 请求 ID。

Node 24 下运行 `npm ci --ignore-scripts && npm run build-bilibili`，自动启动单文件产物做离线冒烟。
main 通过 CI 后由 `.github/workflows/ci.yml` 受限 SSH 发布到香港 `/opt/bilibili-mcp/releases/<commit>/bilibili.cjs`，
切换 `/opt/bilibili-mcp/current` 后依次重启并验证 bilibili-media、bilibili-mcp，失败回滚。运维仓库 `git@git.isok.dev:faithleysath/personal-ops.git`
（本机 `/Users/laysath/Documents/ChatGPT/个人运维`），见 `remote-hosts/hk-vps/sites/bili-origin.isok.dev/README.md`。

接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），感谢原作者。此处独立实现 MCP 接口与运行时。
