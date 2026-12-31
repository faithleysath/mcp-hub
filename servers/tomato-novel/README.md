<p align="center"><a href="../../README.md">← 返回 MCP Hub</a></p>

# 番茄小说 MCP

读写分离的番茄小说与个人书库工具集，需要维护者的 OAuth 授权。

| 项目         | 信息                                                                                                                                |
| :----------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **直连地址** | `https://mcp.isok.dev/mcp/tomato-novel`                                                                                             |
| **聚合入口** | `https://mcp.isok.dev/mcp`（目录标识为 `tomato-novel.工具名`，脚本示例 `return await hub.tomato_novel.search_books({mode:"hot"})`） |
| **服务标识** | `tomato-novel`                                                                                                                      |

---

## 能力分组

| 分组         | 工具                                                                               | 说明                                                                                              |
| :----------- | :--------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| 找书与书城   | `search_books`、`discover_catalog`                                                 | 搜书、联想词、热搜、轮播词、角色、分类、书城与榜单                                                |
| 书籍与阅读   | `get_book`、`get_directory`、`get_chapter`、`search_book_text`                     | 详情、作者与短链解析、完整目录、解密正文与书内搜索                                                |
| 社区         | `list_user_profile`、`list_community`、`post_community`                            | 书评、章评、段评、单条评论详情、弹幕、划线、书圈读取，以及评论、回复、赞踩写入和本人评论/回复删除 |
| 消息中心     | `list_messages`                                                                    | 本人账号未读汇总、系统通知、评论与提及、话题互动和点赞收藏消息（只读）                            |
| 书架与进度   | `list_shelf`、`update_shelf`、`get_progress`、`put_progress`                       | 书架分组、追更列表与追更开关、阅读历史、单书进度补查、段落级进度同步与已读章                      |
| 标注与本地库 | `list_marks`、`put_mark`、`search_library`、`get_library_status`、`manage_library` | 远端划线/书签/笔记读取与云端增删、本地私有笔记、离线全文检索、整书慢速归档与全文索引管理          |

---

## 查询结果怎么读

- `list_user_profile` 省略用户编号时查本人，公开读者传数字字符串，作者保留 `2_`。先查 `tabs`，再用返回的 `tab_type` 和可选的 `sub_tab_type` 浏览 `items`。用 `most_liked` 查高赞，未指定栏目时查讨论，`complete=false` 表示排名只覆盖部分内容。作者有话说属于话题，可把类型 6 的编号交给 `list_community(kind="topic")` 查正文，或用 `topic_comments` 查评论。原始页条数 `scanned` 可能大于返回上限，请沿 `next_cursor` 续读。
- `list_user_profile(view="shelf", user_id="…")` 查公开书架，`categories` 返回可选分类。传 `tab_name` 筛选，用 `next_offset` 继续。公开书单展示名称和最多五本预览，书数与书单条数可能不同。
- `get_chapter` 实时取章时会返回来源附带的作者寄语和注释。本地正文不保存这些附加信息。
- `discover_catalog` 从 `mall` 的 `rank_cards` 取 `cell_id`、算法和题材编号，再查 `rank`。按分类选书时把 `categories` 返回的 `selection` 传给 `category_books`，另传频道、连载状态或排序。章评能看到作者点赞和踩数，平台可能忽略最新排序。
- `list_shelf(view="folders")` 列出云端文件夹，传 `folder_id` 给 `folder_detail` 查书目。它和书架分组分开。向 `get_progress` 传 `book_ids` 实时批查最多五十本，全书进度满值为一，章内进度满值为一百。用 `read_stat_detail` 和 `book_id` 查单书天数、字数和累计秒数。平台有时会在已有进度时返回零字。段落哨兵值 10000 按章级位置展示。
- `list_shelf` 的 `topping`、`tabs`、`subscriptions` 分别查置顶、书架页签和上新订阅。`panel_info` 接受最多五十个 `book_ids`。实时书架可返回星标和书架标签，使用 `force_refresh` 可重新查询。
- `list_community` 传书号和 `praise_status` 查书赞开关与总数，`praise_list` 查看近期公开记录。两者都无法确认本人对某条评论的点赞状态。

- `get_book` 显示在读、听书、收藏、主角和最新章节。公开详情中的追更标记不能确认个人追更状态，可用 `list_shelf(view="chase")` 核对。热搜包含推荐语和榜单标签。
- 书架、追更和历史中的 `current_chapter_title` 是本人阅读位置，`latest_chapter_title` 是全书最新章。未读更新根据本地进度与更新信息推断，缺失表示信息不足。`get_progress` 可查位置来源和同步时间，已读数按返回快照去重。
- 目录可查缓存摘要、归档字数和段落数。仅在两个版本均已知时，`has_version_update` 才表示目录与归档正文版本是否不同。批量摘要沿用本地目录序号，未知时省略。
- 搜索结果的 `use_recommend` 标出推荐填充书，`has_more` 为空时平台未提供分页依据。详情可查书圈、首章、完读率与巅峰榜标签，目录的 `item_info` 可查章节发布时间和解锁标记。
- `get_book(view="author")` 用纯数字编号查读者公开统计和听读档案，查作者需传 `2_<id>` 或提供书号。短篇可查看互动数、标签和关联书卡。
- 用消息中的 `service_id`、书号和评论编号调用 `list_community(kind="comment_detail")` 回查原评。用 `circle_forum` 查看书圈规模，用 `list_marks(view="books")` 查看各书云端笔记数。
- 社区评论可查发布时间、评分、追评、阅读时长、配图数量和回复对象。消息中心显示互动指向的原评和未读统计，私信仅提供计数。
- `list_marks` 支持按书查看最近标注时间。云端时间缺失时首次记录用镜像时间估算，内容未变的再次同步保留原时间。`get_library_status` 可查登录方式、最近同步、备份、索引占用及单书更新情况。

## 使用说明

1. 书号 `book_id` 和章节号 `item_id` 保留数字字符串。段落号 `idx` 是整数，标注用 `para_index`，进度用 `paragraph_id`。分页传 `offset`/`next_offset` 或 `cursor`/`next_cursor`。
2. 本地已落盘的书目、快照与章节正文长期保留，主动清空的正文无法恢复。`freshness` 记录新鲜度，顶层 `stale` 表示数据过期，`degraded` 表示结果降级，可能为空或使用旧副本。
3. 公开搜索与阅读无需连接应用账号；书架、进度、远端划线、发表社区内容与个性化书城需要先在详情页「接入服务」旁的「管理应用账号」弹窗中连接你的番茄账号（支持番茄 App 扫码或粘贴 Cookie 两种方式，弹窗内可实时验活与解绑）。解绑默认只清除本站保存的加密连接，不影响其他浏览器或设备上的登录；弹窗折叠危险区内的「同时注销上游登录」会同时注销上游会话。
4. `put_mark` 默认 `scope="local"` 只操作本地私有标注，绝不碰云端；`scope="remote"` 仅直接新增或删除番茄云端标注（不写入本地私有笔记，远端不支持 `tags` 且新建不支持覆盖）。远端标注、追更开关、评论删除等写操作须先向用户确认目标并严禁自动重试，超时或状态未确认时先用查询工具核实。
5. 整书归档在后台按温和定速分批执行，默认开启全文索引；正文全文检索开启后可在 `search_library` 中跨书搜索。
