# 网易云音乐 MCP

AGPL-3.0-or-later。网关内联运行，直连地址 `https://mcp.isok.dev/mcp/netease-music`。25 个公开只读工具，另有网关意见箱。直连使用下表短名；跨服务配置使用 `netease-music.search` 等完整标识。

| 工具 | 内容或动作 |
| --- | --- |
| search | query + type：song / album / artist / playlist / lyric / mv / podcast / voice / user |
| get_search_discovery | hot_detail / default / suggest / multimatch |
| resolve_link | 从分享文案、官方页面或 163cn.tv 短链提取资源 ID |
| get_charts | list / summary / artists |
| discover_playlists | categories / hot_tags / by_category / highquality |
| get_playlist | detail / tracks，按完整曲目 ID 列表翻页 |
| get_songs | 1–50 个 song_ids；include_quality 逐首补查音质规格 |
| get_lyrics | standard / word_by_word；保留 LRC 或 YRC 时间戳，译文、音译独立分轨 |
| get_artist | detail / intro / top50 / songs / mvs / similar |
| get_album | detail / tracks / dynamic |
| find_similar | songs / playlists / artists |
| get_comments | song / album / playlist / mv / podcast / video；recommend / hot / latest |
| get_comment_replies | 资源与父评论 ID 查楼中楼 |
| get_song_insights | wiki / chorus / red_count / creators |
| get_new_releases | songs / featured / albums |
| get_style_catalog | list / detail / songs / albums / artists / playlists |
| get_podcast | detail / episode_detail / voice_lyric（官方歌词 JSON 地址） |
| discover_podcasts | categories / hot / toplist / program_toplist |
| get_mv | detail / stats / similar |
| discover_mvs | toplist / all / first |
| list_artists | 地区、类型和首字母 |
| get_recommended_public | playlists / songs / mvs / programs |
| get_covers | 歌曲、专辑、歌手、歌单、MV、播客官方封面 |
| list_read_apis | 列出 16 个补充只读模板 |
| call_read_api | 使用目录返回的 api_id 和指定参数调用固定路由 |

固定模板：`hot_words`、`keyword_matches`、`quality_tags`、`playlist_stats`、`top_artists`、`reward_songs`、`banners`、`radio_categories`、`radio_picks`、`episode_picks`、`radio_sales`、`radio_gifts`、`host_hourly`、`host_new`、`host_popular`、`exclusive_titles`。用 `list_read_apis({})` 查参数，再如 `call_read_api({"api_id":"hot_words"})`，不接受任意路径。

示例：`get_playlist({"playlist_id":"3778678","action":"tracks","offset":50,"limit":10})`。ID 使用字符串；列表看 `items` 和 `returned`，普通列表把非空 `next_offset` 传给 `offset`。评论、楼中楼和精品歌单把非空 `next_cursor` 传给 `cursor`，翻页时保持排序与条数。歌词状态区分 ok、pure_music、no_lyric、uncollected；逐字歌词缺失时查看 format 确认回退。海外节点 st=-100 可能是地域版权限制。

Worker 使用 node:crypto 和公开协议，不依赖外部回源服务。只有相似歌手使用匿名访客，凭据仅存在边缘实例内存。无用户登录、音视频直链或写入；不提供受限的声音详情。单请求 6 秒、工具 10 秒、上游响应 4 MiB。边缘结果缓存 v4，成功结果带 freshness，按含文本和结构化内容的 48 KiB 预算裁剪；truncated 时缩小批次；歌曲批量详情按 omitted_ids 补查被裁掉的歌曲。错误返回 isError 与错误文本 `{code,message,retryable,retry_after_seconds?}`，不计费。

仓库根目录运行 `npm run catalog` 和 `npm run verify-mcp-hub`。单测见 [netease.test.ts](../../tests/unit/netease.test.ts)、[netease-security.test.ts](../../tests/unit/netease-security.test.ts)，运行时及计费测试见 [workerd.test.ts](../../tests/integration/workerd.test.ts)。
