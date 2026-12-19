# 哔哩哔哩只读 MCP

入口 https://mcp.isok.dev/mcp/bilibili 。无需登录，不设置或转发 Cookie，不跟短链，不提供流媒体、下载或写入。
先用 `bili_resolve` 解析链接，再按业务 ID 调用。编号优先传字符串，安全范围内的正整数也可。

| 工具 | 参数 |
| --- | --- |
| bili_resolve | input：BV、AV、UID、CID、EP、SS、MD、直播间、收藏夹或完整链接，最多 512 字符；支持分 P |
| bili_search | keyword、type（video/user/live），仅首页 |
| bili_hot_search | 热搜词 |
| bili_popular | 热门视频首页 |
| bili_video | video（BV 或 AV）、tags（默认关闭），分 P 默认 20、最多 50 |
| bili_related | video |
| bili_comments | aid，一级评论首页 |
| bili_danmaku | cid、start（秒）、duration（默认 60、最多 300），默认 50 条、最多 100 |
| bili_user | uid，stats 和 profile 按需开启 |
| bili_season | ss 或 ep，page 从 1 开始 |
| bili_live_areas | page 从 1 开始 |
| bili_live_room | room，master 按需开启 |
| bili_overview | video、page、start、duration、frames（默认 8，最多 12）、images（默认 true） |
| bili_transcript | video、page、start、duration（5–60 秒）、source（auto/subtitle/asr）、language（默认 zh） |
| bili_frames | video、page、timestamps（1–4 个整数秒，跨度 ≤60 秒）、quality（360p/480p） |

视频工具接受 BV、av 或完整链接，page 默认 1。导览按上游索引采样，橙线表示画面变化、蓝线表示边缘密度，布局标签不代表语义。单 P 最长 120 分钟，覆盖不全按 nextStart 继续；索引缓存 30 分钟，导览缓存 6 小时。每 IP 3 次/分、30 次/日，全站 300 次/日。
截帧和转写单 P 最长 60 分钟。截帧每 IP 5 次/日、全站 50 次/日；局部解码不可用时以 videoshot_fallback 标识预览图，时间以 actual 为准。
转写优先公开字幕；无字幕时将短音频送至 Cloudflare Whisper Turbo。按视频、分 P、语言和整分钟缓存 24 小时，跨整分可能涉及两个块，命中不计费；chargedMinutes 为本请求新增分块数。UTC 每日每 IP 20 分钟、每视频 30 分钟、全站 120 分钟（50 Neurons/分钟，最多 6,000），预留 4,000 给意见箱和安全余量。只返回文字。
香港媒体请求串行、排队最多 2 个，间隔至少 1 秒，媒体流量每日 2 GiB。以下普通工具限额另计。

列表 limit 默认 10、最多 20；本地分页默认 20、最多 50。除相关视频、弹幕、直播分区外均提供结构化输出。
上游并发 3、间隔至少 350 ms、每分钟 100 次、最多等待 16 个请求。单请求 5 秒，单工具 18 秒。
出现 412 或 -352 时不重试，连续三次冷却五分钟。429 时请稍后再试。后端 LRU 为 512 条、16 MiB、30 秒；WBI 参数缓存 30 分钟。
网关仅缓存成功的热门、热搜、分区结果 60 秒，视频、相关、番剧、直播间结果 30 秒；不缓存 JSON-RPC 请求 ID。

Node 24 下运行 `npm ci --ignore-scripts && npm run build-bilibili`，自动启动单文件产物做离线冒烟。
main 通过 CI 后由 `.github/workflows/ci.yml` 受限 SSH 发布到香港 `/opt/bilibili-mcp/releases/<commit>/bilibili.cjs`，
切换 `/opt/bilibili-mcp/current` 后依次重启并验证 bilibili-media、bilibili-mcp，失败回滚。运维仓库 `git@git.isok.dev:faithleysath/personal-ops.git`
（本机 `/Users/laysath/Documents/ChatGPT/个人运维`），见 `remote-hosts/hk-vps/sites/bili-origin.isok.dev/README.md`。

接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），感谢原作者。此处独立实现 MCP 接口与运行时。
