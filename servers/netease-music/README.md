<p><a href="../../README.md">← 返回 MCP Hub</a></p>

# 网易云音乐 MCP

面向 AI 的网易云音乐公开只读资料工具集，覆盖搜索榜单、歌单专辑、歌词百科、歌手 MV、播客与公开评论，共 **25 个只读业务工具**（直连入口另附 `submit_feedback`）。

| 项目 | 信息 |
| :--- | :--- |
| **直连地址** | `https://mcp.isok.dev/mcp/netease-music` |
| **OAuth 地址** | `https://mcp.isok.dev/mcp/oauth/netease-music` |
| **服务标识** | `netease-music`（跨服务格式如 `netease-music.search`） |
| **在线目录** | [mcp.isok.dev/servers/netease-music](https://mcp.isok.dev/servers/netease-music) |

---

## 你可以这样问 AI

- “解析这句网易云分享文案，看看歌单里的前 20 首歌和热评。”
- “帮我查这首歌的逐字歌词和中文翻译，顺便看看副歌时间点和创作人员。”
- “按这首歌推荐一批相似曲目和歌单，再查一下它们的官方封面。”
- “浏览最近的新碟和曲风图谱，找几个值得听的播客排行榜。”

---

## 能力分组一览

| 分组 | 数量 | 工具列表 | 主要用途 |
| :--- | :---: | :--- | :--- |
| **搜索与链接解析** | 3 | `search`、`get_search_discovery`、`resolve_link` | 按歌曲/专辑/歌手/歌单/歌词/MV/播客/声音/用户搜索，查看热搜联想与解析分享链接 |
| **榜单、歌单与精选** | 4 | `get_charts`、`discover_playlists`、`get_playlist`、`get_recommended_public` | 浏览音乐榜单、分类与精品歌单、歌单曲目分页与公开精选 |
| **歌曲、歌词与百科** | 5 | `get_songs`、`get_lyrics`、`get_song_insights`、`find_similar`、`get_covers` | 批量查歌与音质规格、读取普通或逐字歌词、查百科副歌、相似推荐与官方封面 |
| **歌手、专辑与新发** | 4 | `get_artist`、`list_artists`、`get_album`、`get_new_releases` | 查询歌手资料与热门曲目、按地区类型筛选歌手、浏览专辑与新歌新碟 |
| **曲风、播客与 MV** | 5 | `get_style_catalog`、`get_podcast`、`discover_podcasts`、`get_mv`、`discover_mvs` | 探索曲风图谱、播客与声音歌词文件，以及 MV 资料与排行榜 |
| **公开评论** | 2 | `get_comments`、`get_comment_replies` | 读取推荐/热门/最新评论及楼中楼回复 |
| **补充查询** | 2 | `list_read_apis`、`call_read_api` | 按 16 个固定只读模板查询热搜词、歌单互动、播客榜单等内容 |

<details>
<summary>查看 16 个补充查询模板</summary>

`hot_words`、`keyword_matches`、`quality_tags`、`playlist_stats`、`top_artists`、`reward_songs`、`banners`、`radio_categories`、`radio_picks`、`episode_picks`、`radio_sales`、`radio_gifts`、`host_hourly`、`host_new`、`host_popular`、`exclusive_titles`。

先调用 `list_read_apis({})` 查看参数，再通过 `call_read_api({"api_id":"hot_words"})` 调用；不接受任意网址或路径。

</details>

---

## 使用说明

- **公开只读**：仅查询公开音乐资料，无需登录，不提供音视频播放直链、下载或任何账号操作。
- **编号与封面**：所有 ID 请使用字符串传入；列表结果默认不包含封面图片，需要时按需调用 `get_covers`。
- **分页与歌词**：普通列表使用 `next_offset` 翻页；评论、楼中楼与精品歌单使用 `next_cursor` 翻页，翻页期间保持排序与条数不变。歌词会区分正常、纯音乐、无歌词与未收录状态，并保留时间戳用于对齐译文和音译。
- **地域与错误**：部分曲目受地域版权影响可能返回受限状态（`st=-100`）；结果超出大小上限时可缩小批次或按未返回列表补查；失败返回结构化错误（`code`、`message`、`retryable`、`retry_after_seconds`），反馈问题请使用网页意见箱或在用户明确同意后调用 `submit_feedback`。

---

## 许可

本项目主仓库采用 [AGPL-3.0-or-later](../../LICENSE) 开源许可。
