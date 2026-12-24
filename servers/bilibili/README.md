# 哔哩哔哩只读 MCP

入口 https://mcp.isok.dev/mcp/bilibili 。32 个只读工具，另附意见箱。无需登录；不转发用户 Cookie，只有官方业务请求使用匿名设备标识。跨服务标识如 `bilibili.search`。ID 使用字符串，时间单位为秒。

| 工具 | 业务参数 | 用途 |
| --- | --- | --- |
| resolve_link | input | 从编号、完整链接或含哔哩哔哩短链的分享文案识别资源和分P。 |
| search | query、type、order、duration、region_id | 搜索视频、用户、番剧、影视、直播间或专栏；仅视频支持排序、时长和分区筛选。 |
| get_search_suggestions | query、limit | 按输入的关键词补全搜索词。 |
| get_hot_search | source、limit | 选择趋势榜或热词榜，查看当前热门搜索词。 |
| get_popular | — | 分页查看当前热门视频及播放量。 |
| get_ranking | region_id | 浏览全站或指定分区的视频排名。 |
| list_weekly_issues | — | 查看每周必看的期号和主题。 |
| get_weekly_videos | issue | 按期号查看推荐视频和推荐理由，省略期号查看最新一期。 |
| get_essentials | — | 浏览入站必刷精选视频。 |
| get_video | video、part | 查看作品、作者、统计、标签、合集摘要和指定分P，并分页浏览分P。 |
| get_related | video | 按视频编号查看相关推荐。 |
| get_online | video、cid | 查看指定视频分P的实时在看指标。 |
| get_comments | aid、order、cursor | 按热度或时间整页读取一级评论，受限预览会标明。 |
| get_comment_replies | aid、root_rpid | 分页查看指定一级评论下的回复。 |
| get_danmaku | cid、start、duration、query | 在最长300秒的窗口内按字面关键词筛选弹幕。 |
| get_user | uid | 查看昵称、简介、等级、粉丝与关注数。 |
| list_user_collections | uid、kind | 分别查看合集或系列，系列仅提供目录信息。 |
| list_collection_videos | uid、collection_id、sort | 按原顺序或倒序浏览用户合集内的视频。 |
| list_user_articles | uid、sort | 按发布时间或阅读量浏览用户发表的专栏。 |
| get_article | cv | 查看标题、摘要、作者与统计，不含正文。 |
| list_fav_folders | uid | 查看用户公开的收藏夹和资源数量。 |
| list_fav_items | fid、query | 分页浏览或在收藏夹内搜索，标出失效条目。 |
| get_season | md、ss、ep（三选一） | 按媒体、季度或单集编号查看剧集资料和分集列表。 |
| list_season_filters | type | 查看指定类别可用的筛选条件及取值。 |
| discover_seasons | type、order、area、style_id、year、is_finish | 筛选番剧、电影、纪录片、国创或电视剧。 |
| get_season_timeline | type、before、after | 按天查看番剧或国创的更新安排。 |
| get_season_ranking | type、day | 查看各类别近三天或七天的榜单。 |
| list_live_areas | parent_id | 浏览直播子分区，可限定上级分区。 |
| get_live_room | room | 查看直播间开播状态、人气、分区和主播编号。 |
| get_overview | video、part、start、duration、frames、include_images | 分析最长两小时的单个分P，返回画面变化、代表帧与覆盖范围。 |
| get_frames | video、part、timestamps、quality | 在60秒内截取最多四帧，解码失败时可能返回预览图。 |
| get_transcript | video、part、start、duration、language、source | 优先读取人工字幕，也可按最长60秒的窗口转写语音。 |

列表通过 offset、limit 翻页，按 next_offset 继续；候选词只有 limit。评论按 aid 和 order 绑定 cursor，若 degraded 为真则仅有受限预览，不推断后续页。普通结果含 freshness，双份 JSON 合计最多 48 KiB。错误通过 isError 与文本内的 code、message、retryable、retry_after_seconds 返回。

resolve_link 在网关执行，支持 BV、av、uid、cid、ep、ss、md、room、fid、cv、官方 URL 和分享文案；仅展开 HTTPS b23.tv 短链，最多三跳，编号映射缓存一天。普通工具回源默认 15 Credits，命中 1。香港上游并发 3、间隔至少 350 ms、每分钟 100 次、排队 16、单请求 5 秒、工具 18 秒。60 秒内三次风控冷却 300 秒，仍可读取缓存。香港 LRU 512 条、16 MiB，边缘 /__bili/v4/ 只缓存剩余寿命；失败、截断、降级或空列表不写缓存。

媒体工具支持链接分 P，显式 part 与 URL 不一致会拒绝，均省略时选第一 P。单 P 导览最长 7200 秒，完整导览缓存 6 小时，未覆盖部分按 coverage.next_start_seconds 继续；截帧和转写单 P 最长 3600 秒，起点不超过 3599。截帧以 actual 为准。人工字幕优先于 AI 字幕，正文缓存 30 分钟。auto 仅在无有效字幕时尝试 ASR；有效字幕窗口无对白返回 NOT_FOUND，不计费。可显式选 asr；按模型、cid、语言和整分钟缓存 24 小时，charged_minutes 表示新转写的分钟块数。媒体串行、排队 2 个、每日 100 GiB。

Node 24 下运行 `npm ci --ignore-scripts && npm run build-bilibili`，自动启动单文件产物做离线冒烟。
main 通过 CI 后由 `.github/workflows/ci.yml` 受限 SSH 发布到香港 `/opt/bilibili-mcp/releases/<commit>/bilibili.cjs`，
切换 `/opt/bilibili-mcp/current` 后依次重启并验证 bilibili-media、bilibili-mcp，失败回滚。运维仓库 `git@git.isok.dev:faithleysath/personal-ops.git`
（本机 `/Users/laysath/Documents/ChatGPT/个人运维`），见 `remote-hosts/hk-vps/sites/bili-origin.isok.dev/README.md`。

接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），感谢原作者。此处独立实现 MCP 接口与运行时。
