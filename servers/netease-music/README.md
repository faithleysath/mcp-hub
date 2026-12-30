# 网易云音乐

在 MCP 客户端添加 `https://mcp.isok.dev/mcp/netease-music` 并完成授权。使用聚合入口时可按服务名 `netease-music` 查找工具。

- 直接搜索歌曲、歌词、歌手和播客，浏览榜单、曲风、评论和公开歌单，解析音乐分享链接。
- 搜索时用 `hot_detail` 查看热搜分值和副标题，`suggest_entities` 联想歌曲、歌手、专辑和歌单。按用户编号查公开主页用 `get_catalog_entity(view="user")`，查公开歌单用 `list_library(view="playlists", uid="用户编号")`。
- 歌单内可按歌名、艺人或专辑筛选。歌曲详情显示游客通道音质与可播状态，百科关联用 `get_track(view="relations")`。歌词优先在单页内展示，截短时会标记。评论支持推荐、热评和最新三种排序，游客请求推荐时可能实际返回热评。续页请保持请求排序不变。列表可能按内容大小缩短一页，请按返回的游标或偏移量继续。
- 在[服务详情](https://mcp.isok.dev/servers/netease-music)扫码或用本人 Cookie 连接账号。不要把登录材料发给助手。断开连接仅解除本站绑定。
- 连接后可查红心和收藏、听歌记录、日推与私人漫游。播放链接每次最多请求五首，受账号权益、地区和试听限制。链接会过期，请勿分享。
- 账号状态列出绑定信息、自建和收藏歌单数。传 `include_profile=true` 可加查等级进度、累计听歌、粉丝、会员到期时间和收藏统计。听歌画像按累计排行样本的播放次数加权，合唱曲目给每名艺人计入整首播放次数。
- `list_library` 可查粉丝、云盘容量与曲库匹配，云盘操作仍使用条目编号。音乐视频详情列出可用清晰度，`mv_playback_url` 按本人权益请求临时链接。
- 查看评论回复、@我、通知、好友动态和私信摘要。查私信历史时，用会话中的 `peer_uid` 作为 `uid`，为空时不能用会话编号代替。消息不缓存，摘要可能含私人内容，请勿转发。
- 管理云盘前先查 `list_library(view="cloud")`。云盘编号不能用歌曲详情编号代替。纠正匹配时提供当前云盘歌曲编号和目标曲库编号，取消匹配时将 `adjust_song_id` 设为 `"0"`。删除须明确确认，每次最多二十首。
- 创建歌单默认公开，私密建单用 `manage_playlist(action="create", privacy="private")` 并传名称。仅支持将自己的私密歌单转为公开，操作不可逆，需明确确认。
- 单挂可直接用 `put_file`、`fetch_file` 或 `create_upload` 配合 `complete_upload` 暂存文件，用 `get_file` 核对。聚合入口使用 files 服务。只需传 `file_id`，无需分享链接。确需公开下载时才调用 `create_link`。单挂不含文件列表、删除与撤销，管理短链请接入储物柜。
- 用 `manage_playlist(action="update_cover")` 指定本人歌单编号换封面，或明确确认后用 `update_library(action="update_avatar", confirm_avatar=true)` 更换公开头像。图片支持 JPEG 或 PNG，最大 2 MiB。
- 仅上传本人有权使用的 MP3，最大 8 MiB。确认后用 `manage_cloud(action="upload", confirm_upload=true)` 上传，文件名用作歌名。
- 编辑前先核对歌单和曲目。修改标签请从官方歌单标签白名单选取。删除歌单、一次移除超过二十首（包括撤回时）需要明确确认。
- 从账号状态查看可撤回的曲目变更。撤回只恢复成员与顺序，无法还原加入时间。歌单已被改动时请重新读取。整单误删可尝试官方恢复功能。
- 可调整收藏、给评论或播客单集点赞或取消赞，也可提交推荐负反馈。操作结果不明时先核对，避免重复提交。
