# 网易云音乐 MCP

AGPL-3.0-or-later。网关内联运行，直连地址 `https://mcp.isok.dev/mcp/netease-music`。25 个公开只读工具，另有网关意见箱。下表省略统一前缀 `netease_`。

| 工具 | 内容或动作 |
| --- | --- |
| search | song / album / artist / playlist / lyric / mv / podcast / voice / user |
| search_discovery | hot_detail / default / suggest / multimatch |
| resolve_link | 从分享文案、官方页面或 163cn.tv 短链提取资源 ID |
| charts | list / summary / artists |
| discover_playlists | categories / hot_tags / by_category / highquality |
| playlist | detail / tracks，按完整曲目 ID 列表翻页 |
| songs | 1–50 个 song_ids；include_quality 逐首补查音质规格 |
| lyrics | standard / word_by_word；保留 LRC 或 YRC 时间戳，译文、音译独立分轨 |
| artist | detail / intro / top50 / songs / albums / mvs / similar |
| album | detail / tracks / dynamic |
| similar | songs / playlists / artists |
| comments | song / album / playlist / mv / podcast / video；recommend / hot / latest |
| comment_replies | 资源与父评论 ID 查楼中楼 |
| song_insights | wiki / chorus / red_count / creators |
| new_releases | songs / featured / albums |
| style_catalog | list / detail / songs / albums / artists / playlists |
| podcast | detail / episodes / episode_detail / voice_lyric（官方歌词 JSON 地址） |
| discover_podcasts | categories / hot / toplist / program_toplist |
| mv | detail / stats / similar |
| discover_mvs | toplist / all / first |
| artist_catalog | 地区、类型和首字母 |
| recommended_public | playlists / songs / mvs / programs |
| covers | 歌曲、专辑、歌手、歌单、MV、播客官方封面 |
| list_read_apis | 列出 20 个补充只读模板 |
| call_read_api | 使用目录返回的 api_id 和指定参数调用固定路由 |

示例：`netease_playlist({"playlist_id":"3778678","action":"tracks","offset":50,"limit":10})`。ID 使用字符串；普通列表按 next_offset 翻页。评论同时传回 next_cursor 和 next_page，楼中楼和精品歌单只传回游标，翻页时保持排序与条数。歌词状态区分 ok、pure_music、no_lyric、uncollected；逐字歌词缺失时查看 format 确认回退。海外节点 st=-100 可能是地域版权限制。

Worker 使用 node:crypto 和公开协议，不依赖外部回源服务。只有相似歌手使用匿名访客，凭据仅存在边缘实例内存。无用户登录、音视频直链或写入；不提供受限的声音详情和已失效的相关歌单。单请求 6 秒、工具 10 秒、上游响应 4 MiB。成功结果带 freshness，按含文本和结构化内容的 48 KiB 预算裁剪；truncated 时缩小批次；歌曲批量详情按 omitted_ids 补查被裁掉的歌曲。错误返回 isError 与结构化错误文本，不计费。

仓库根目录运行 `npm run catalog` 和 `npm run verify-mcp-hub`。单测见 [netease.test.ts](../../tests/unit/netease.test.ts)、[netease-security.test.ts](../../tests/unit/netease-security.test.ts)，运行时及计费测试见 [workerd.test.ts](../../tests/integration/workerd.test.ts)。
