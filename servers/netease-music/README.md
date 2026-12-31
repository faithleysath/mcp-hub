# 网易云音乐

在 MCP 客户端添加 `https://mcp.isok.dev/mcp/netease-music` 并完成授权。使用聚合入口时可按服务名 `netease-music` 查找工具。

## 原声听歌识曲

把有权使用的录音暂存到储物柜，再调用 `recognize_track(file_id="文件编号", offset_sec=10, duration_sec=9)`。无需连接网易云账号或生成公开链接。仅传文件编号，单文件不超过 8 MiB。候选可含专辑和歌手编号、原曲时长，无匹配时可查看平台提供的原因码。

- 默认 `engine="auto"`。PCM WAV、MP3 用 `fingerprint`，只发送声学指纹，可定位原版录音、纯音乐和纯伴奏，不跨版本匹配翻唱或清唱。`start_time_ms` 是片段相对原曲起点的毫秒偏移，可为负，未定位时为空。
- M4A（AAC 编码）或 ADTS AAC 仅用 `unifymatch`，WAV 和 MP3 也可手动选用。它向网易云发送截取的音频，按人声唱词查找原唱及不同演唱版本，适合翻唱、清唱和现场版，不适用于纯音乐或纯伴奏。
- 支持单声道或双声道。`offset_sec` 默认 0，最多 3600 秒。`duration_sec` 默认 6 秒，可选 2、3、4、6、9、12、15 秒。AAC 按音频帧边界截取，片段最多 1 MiB。剩余时长不足时请提前起点或缩短窗口。未命中时 `matches` 为空，可改选更清晰的片段。
- 两种引擎均不支持纯旋律哼唱、MIDI、乐谱或纯单音合成旋律。已知歌词或歌名时用 `search_music`。

## 发现与推荐

- 用 `discover_music(mode="styles")` 选取曲风编号，再传 `style_id` 查看 `style_head`、`style_songs`、`style_albums`、`style_artists` 或 `style_playlists`。精品歌单 `highquality_playlists` 续页时保持标签不变，把 `next_before` 作为下一次的 `before`，为空时停止。
- `top_artists`、`top_mvs` 和 `first_mvs` 分别查热门歌手、MV 榜和首播。用 `id` 传歌手编号查 `artist_mvs` 或 `similar_artists`，传 MV 编号查 `similar_mvs`，传歌曲编号查 `similar_playlists`。
- `podcast_categories` 查播客分类，`top_podcasts` 按 `order="hot"` 或 `"new"` 查热门或新晋榜，`top_programs` 查节目榜，`recommended_podcasts` 查推荐播客。用 `get_catalog_entity` 的 `voice_lyric` 传单集编号查官方字幕地址，`artist_intro` 传歌手编号查介绍。
- `picked_playlists`、`picked_songs`、`picked_mvs`、`picked_programs` 和 `exclusive` 为公开推荐。推荐结果会刷新，榜单和推荐的本地分页总数只代表本批可见条目。用 `get_playlist(view="dynamic")` 查公开歌单播放、收藏与互动计数。
- `list_messages(view="events", uid="用户编号")` 查指定用户公开动态。省略用户编号时查询本人的好友动态。

## 搜索与账号功能

- `discover_music` 的曲风歌曲按 `sort` 选综合（0）、最新（1）或精选前三十（2）。热门播客可传 `category_id`。用 `get_catalog_entity` 查单集所属播客、更新状态、专辑版本或歌手认证与入驻账号。
- `get_track(view="quality_specs")` 传单个 `track_id` 查音质规格和空间音频变体。播放时可请求 `dolby` 或 `vivid`，仅 `sky` 和 `vivid` 支持按对应档位的 `it` 填写 `immerse_type`，以实际返回音质和试听限制为准。实际格式看 `type`，上游标签 `encode_type` 可能仍为 `mp3`。播放与字幕原址可能使用 HTTP，要求 TLS 的客户端应拒用明文地址。
- `list_messages` 的 `unread` 查未读汇总，`comment_history` 查本人发过的评论，首页的 `hot_comments` 最多十五条，平台未保证覆盖所有历史。用动态的完整 `thread_id` 作为 `list_comments(resource_type="event")` 的 `id`。
- 用 `list_library(view="followers")` 按 `next_offset` 继续查粉丝，最多浏览前一千条。关注或取关会改变社交关系，明确确认目标和操作后再调用 `update_library`，传 `action="follow_user"` 或 `"unfollow_user"`、目标用户 `id` 和 `confirm_follow=true`。
- 用 `list_library(view="mvs")` 查已收藏 MV。续页可能缺少总数，按 `next_offset` 继续。确认目标后可用 `update_library` 的 `subscribe_mv` 或 `unsubscribe_mv` 调整收藏。云盘的 `query` 只筛当前页，即使返回空页也请检查 `next_offset`。

- 直接搜索歌曲、歌词、歌手和播客，浏览榜单、曲风、评论和公开歌单，可直接粘贴含官方链接的分享文案。`discover_music` 支持按地区查新歌和新碟、按类型和首字母查歌手、按热度或时间查歌单和 MV。`styles` 返回的子曲风编号可用于 `style_songs`。
- 搜索时用 `hot_detail` 查看热搜分值和副标题，`suggest_entities` 交错列出歌曲、歌手、专辑和歌单。平台纠错时可查看 `corrected_query`。按用户编号查公开主页用 `get_catalog_entity(view="user")`，查公开歌单用 `list_library(view="playlists", uid="用户编号")`。
- 歌单内可按歌名、别名、艺人或专辑筛选。分页结果的 `total_count` 表示可确认的总数。歌曲详情显示游客通道音质与可播状态，百科关联用 `get_track(view="relations")`。歌词可含卡拉 OK 版本，`include_yrc=true` 还会查询逐字时间轴、译文和罗马音，截短时会标记。评论支持推荐、热评和最新三种排序，游客请求推荐时可能实际返回热评。续页请保持请求排序不变。列表可能按内容大小缩短一页，请按返回的游标或偏移量继续。
- 在[服务详情](https://mcp.isok.dev/servers/netease-music)扫码或用本人 Cookie 连接账号。不要把登录材料发给助手。断开连接仅解除本站绑定。
- 连接后可查红心和收藏、听歌记录、日推与私人漫游。播放链接每次最多请求五首，受账号权益、地区和试听限制。链接会过期，请勿分享。
- 账号状态列出绑定信息、自建和收藏歌单数。传 `include_profile=true` 可加查等级进度、累计听歌、粉丝、黑胶会员、SVIP 和音乐包到期时间及收藏统计。近期播放仅限本人。排行与画像可传公开用户的 `uid`，画像可选本周或累计样本，统计艺人、热门专辑和发行年代。合唱曲目给每名艺人计入整首播放次数。
- `list_library` 可查粉丝、云盘容量与曲库匹配，云盘操作仍使用条目编号。音乐视频详情列出可用清晰度，`mv_playback_url` 按本人权益请求临时链接。
- 查看评论回复、@我、通知、好友动态和私信摘要。查私信历史时，用会话中的 `peer_uid` 作为 `uid`，为空时不能用会话编号代替。消息不缓存，摘要可能含私人内容，请勿转发。
- 管理云盘前先查 `list_library(view="cloud")`。云盘编号不能用歌曲详情编号代替。纠正匹配时提供当前云盘歌曲编号和目标曲库编号，取消匹配时将 `adjust_song_id` 设为 `"0"`。删除须明确确认，每次最多二十首。
- `manage_playlist(action="create")` 传名称默认创建私密歌单。公开创建须先确认影响，再指定 `privacy="public"` 和 `confirm_public`。仅支持将自己的私密歌单转为公开，操作不可逆，需明确确认。
- 单挂可直接用 `put_file`、`fetch_file` 或 `create_upload` 配合 `complete_upload` 暂存文件，用 `get_file` 核对。聚合入口使用 files 服务。只需传 `file_id`，无需分享链接。确需公开下载时才调用 `create_link`。单挂不含文件列表、删除与撤销，管理短链请接入储物柜。
- 用 `manage_playlist(action="update_cover")` 指定本人歌单编号换封面，或明确确认后用 `update_library(action="update_avatar", confirm_avatar=true)` 更换公开头像。图片支持 JPEG 或 PNG，最大 2 MiB。
- 仅上传本人有权使用的 MP3，最大 8 MiB。确认后用 `manage_cloud(action="upload", confirm_upload=true)` 上传，可用 `song`、`artist` 和 `album` 指定曲名、艺人和专辑，曲名默认取文件名。
- 编辑前先核对歌单和曲目。确认变更后可查看新增数、移除数和跳过的编号。修改标签请从官方歌单标签白名单选取。删除歌单、一次移除超过二十首（包括撤回时）需要明确确认。
- 从账号状态查看可撤回的曲目变更。撤回只恢复成员与顺序，无法还原加入时间。歌单已被改动时请重新读取。整单误删可尝试官方恢复功能。
- 可调整收藏、给评论或播客单集点赞或取消赞，也可提交推荐负反馈。操作结果不明时先核对，避免重复提交。
