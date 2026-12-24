<p><a href="../../README.md">← 返回 MCP Hub</a></p>

# 哔哩哔哩 MCP

面向 AI 的哔哩哔哩公开内容工具集，覆盖搜索榜单、视频互动、弹幕评论、UP 主主页、番剧影视、直播间以及视频导览、截帧与字幕转写，共 **34 个业务工具**（需要维护者的 OAuth 授权或 MCP Key）。

| 项目 | 信息 |
| :--- | :--- |
| **直连地址** | `https://mcp.isok.dev/mcp/bilibili` |
| **服务标识** | `bilibili`（跨服务格式如 `bilibili.search`） |
| **在线目录** | [mcp.isok.dev/servers/bilibili](https://mcp.isok.dev/servers/bilibili) |

---

## 你可以这样问 AI

- “解析这个 `b23.tv` 分享链接，看看视频简介、分 P 列表和前排热评。”
- “搜一下最近播放高的天文科普视频，挑一条做前 10 分钟的画面导览和字幕整理。”
- “查一下某个 UP 主最新的合集视频和公开收藏夹。”
- “看看这周的番剧更新日历，再找找国创 7 日排行榜前几名。”

---

## 能力分组一览

| 分组 | 数量 | 工具列表 | 主要用途 |
| :--- | :---: | :--- | :--- |
| **链接解析与搜索** | 4 | `resolve_link`、`search`、`get_search_suggestions`、`get_hot_search` | 识别编号、链接或分享文案，跨类型搜索，补全关键词与查看热搜 |
| **热门与精选榜单** | 5 | `get_popular`、`get_ranking`、`list_weekly_issues`、`get_weekly_videos`、`get_essentials` | 浏览热门视频、分区排行、每周必看与入站必刷 |
| **视频详情与互动** | 6 | `get_video`、`get_related`、`get_online`、`get_comments`、`get_comment_replies`、`get_danmaku` | 查询作品详情、分 P、实时在看、相关推荐、评论回复与时段弹幕 |
| **创作者与公开收藏** | 7 | `get_user`、`list_user_collections`、`list_collection_videos`、`list_user_articles`、`get_article`、`list_fav_folders`、`list_fav_items` | 查阅 UP 主资料、合集系列、专栏摘要与公开收藏夹 |
| **番剧、影视与纪录片** | 5 | `get_season`、`list_season_filters`、`discover_seasons`、`get_season_timeline`、`get_season_ranking` | 查询剧集分集、筛选索引、更新日历与热度榜单 |
| **直播** | 2 | `list_live_areas`、`get_live_room` | 浏览直播分区与查看直播间开播状态、人气和主播信息 |
| **视频内容分析** | 5 | `get_overview`、`get_frames`、`get_subtitles`、`get_audio_clip`、`get_video_clip` | 对单个分 P 生成画面变化导览、定点截帧或字幕/语音转写 |

---

## 使用说明

- **公开数据**：无需登录上游平台，不读取或转发用户账号与 Cookie；所有编号请使用字符串传入，时间单位均为秒。
- **分页与预览**：普通列表通过 `next_offset` 翻页；评论按 `cursor` 翻页，若返回 `degraded: true` 表示仅提供受限预览，请勿继续推断后续页。变更筛选条件时请从首页重新查询。
- **视频分析边界**：
  - `get_overview` 支持分析最长 2 小时的单个分 P，未覆盖区间可按 `coverage.next_start_seconds` 续查。
  - `get_frames` 支持在 60 秒窗口内截取最多 4 帧（解码失败时可能回退预览图）。
  - `get_subtitles` 仅获取公开字幕，没有可用字幕则报 `NOT_FOUND`。
  - `get_audio_clip` 和 `get_video_clip` 保存 MP3、MP4 并返回 15 分钟短链。`delivery.transcribe` 可将不超过 60 秒的音频交给 ElevenLabs；视频可指定 `include_overview` 和 `frame_timestamps`。图片默认内联，可在 `delivery` 中开启 `save_to_files` 或 `describe_image`。
  - 链接中指定分 P 与显式 `part` 参数须保持一致，均省略时默认第 1 P。
- **内容范围**：`get_article` 仅返回专栏摘要与统计信息，不含正文；公开收藏夹中的失效条目会保留位置并标出状态；视频分析工具受每日额度与并发限制。
- **错误与反馈**：调用失败返回结构化错误（`code`、`message`、`retryable`、`retry_after_seconds`）；排障时请保留响应中的 `trace_id`。

---

## 许可与致谢

本项目主仓库采用 [AGPL-3.0-or-later](../../LICENSE) 开源许可。接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT），MCP 接口与运行时由本项目独立实现。
