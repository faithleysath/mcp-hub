<p align="center"><a href="../../README.md">← 返回 MCP Hub</a></p>

# 番茄小说 MCP

读写分离的番茄小说与个人书库工具集，需要维护者的 OAuth 授权。

| 项目 | 信息 |
| :--- | :--- |
| **直连地址** | `https://mcp.isok.dev/mcp/tomato-novel` |
| **聚合入口** | `https://mcp.isok.dev/mcp`（目录标识为 `tomato-novel.工具名`，脚本示例 `return await hub.tomato_novel.search_books({mode:"hot"})`） |
| **服务标识** | `tomato-novel` |

---

## 能力分组

| 分组 | 工具 | 说明 |
| :--- | :--- | :--- |
| 找书与书城 | `search_books`、`discover_catalog` | 搜书、联想词、热搜、轮播词、角色、分类、书城与榜单 |
| 书籍与阅读 | `get_book`、`get_directory`、`get_chapter`、`search_book_text` | 详情、作者与短链解析、完整目录、解密正文与书内搜索 |
| 社区 | `list_community`、`post_community` | 书评、章评、段评、单条评论详情、弹幕、划线、书圈读取，以及评论、回复、赞踩写入和本人评论/回复删除 |
| 消息中心 | `list_messages` | 本人账号未读汇总、系统通知、评论与提及、话题互动和点赞收藏消息（只读） |
| 书架与进度 | `list_shelf`、`update_shelf`、`get_progress`、`put_progress` | 书架分组、追更列表与追更开关、阅读历史、单书进度补查、段落级进度同步与已读章 |
| 标注与本地库 | `list_marks`、`put_mark`、`search_library`、`get_library_status`、`manage_library` | 远端划线/书签/笔记读取与云端增删、本地私有笔记、离线全文检索、整书慢速归档与全文索引管理 |

---

## 使用说明

1. 书号 `book_id` 和章节号 `item_id` 保留数字字符串。段落号 `idx` 是整数，标注用 `para_index`，进度用 `paragraph_id`。分页传 `offset`/`next_offset` 或 `cursor`/`next_cursor`。
2. 本地已落盘的书目、快照与章节正文长期保留，主动清空的正文无法恢复。`freshness` 记录新鲜度，顶层 `stale` 表示数据过期，`degraded` 表示结果降级，可能为空或使用旧副本。
3. 公开搜索与阅读无需连接应用账号；书架、进度、远端划线、发表社区内容与个性化书城需要先在详情页「接入服务」旁的「管理应用账号」弹窗中连接你的番茄账号（支持番茄 App 扫码或粘贴 Cookie 两种方式，弹窗内可实时验活与解绑）。解绑默认只清除本站保存的加密连接，不影响其他浏览器或设备上的登录；弹窗折叠危险区内的「同时注销上游登录」会同时注销上游会话。
4. `put_mark` 默认 `scope="local"` 只操作本地私有标注，绝不碰云端；`scope="remote"` 仅直接新增或删除番茄云端标注（不写入本地私有笔记，远端不支持 `tags` 且新建不支持覆盖）。远端标注、追更开关、评论删除等写操作须先向用户确认目标并严禁自动重试，超时或状态未确认时先用查询工具核实。
5. 整书归档在后台按温和定速分批执行，默认开启全文索引；正文全文检索开启后可在 `search_library` 中跨书搜索。
