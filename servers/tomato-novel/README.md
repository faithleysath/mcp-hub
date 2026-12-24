<p><a href="../../README.md">← 返回 MCP Hub</a></p>

# 番茄阅读 MCP

面向 AI 的番茄公开只读阅读工具集，覆盖小说、漫画、短剧、漫剧与有声书，共 **34 个只读业务工具**（直连入口另附 `submit_feedback`）。

| 项目 | 信息 |
| :--- | :--- |
| **直连地址** | `https://mcp.isok.dev/mcp/tomato-novel` |
| **OAuth 地址** | `https://mcp.isok.dev/mcp/oauth/tomato-novel` |
| **服务标识** | `tomato-novel`（跨服务格式如 `tomato-novel.search_works`） |
| **在线目录** | [mcp.isok.dev/servers/tomato-novel](https://mcp.isok.dev/servers/tomato-novel) |

---

## 你可以这样问 AI

- “帮我搜一下最近评分高的科幻完本小说，先看看简介和前两章目录。”
- “把这本书第 15 章做个剧情梗概，重点列出人物关系和章末伏笔。”
- “解析这个分享链接对应的作品，再搜一下书里提到某个设定的地方。”
- “看看这部小说有没有改编短剧，顺便翻翻读者的热门划线和书评。”

---

## 能力分组一览

| 分组 | 数量 | 工具列表 | 主要用途 |
| :--- | :---: | :--- | :--- |
| **发现与榜单** | 7 | `search_works`、`get_homepage`、`list_categories`、`get_category_results`、`get_hot_search`、`get_rank_catalog`、`get_rank_board` | 跨体裁搜索作品，浏览频道推荐、分类筛选、热搜与排行榜 |
| **作品、目录与阅读** | 6 | `resolve_link`、`get_book_detail`、`get_book_directory`、`get_chapter_content`、`get_item_info`、`search_in_book` | 解析分享链接，读取作品详情、目录定位、章节正文插图与书内检索 |
| **速读与 AI 梗概** | 3 | `get_chapter_summaries`、`get_chapter_digest`、`get_chapter_digests` | 批量读取平台预览，或生成含剧透的单章与多章 AI 剧情梗概 |
| **人物、作者与关联** | 3 | `search_characters`、`get_author_profile`、`get_related_works` | 按角色跨书检索，查看作者主页与原著/改编/同榜关联作品 |
| **书评、划线与社区** | 6 | `get_book_comments`、`get_book_quotes`、`get_chapter_comments`、`get_chapter_reviews`、`get_book_circle`、`get_media_comments` | 阅读书评、热门划线、章评段评、书圈话题与有声/漫画评论弹幕 |
| **听书、漫画与短剧** | 7 | `get_audiobook_voices`、`get_audio_source`、`get_chapter_timeline`、`get_manga_images`、`get_series_detail`、`get_series_comments`、`get_book_adaptation` | 查询听书音色、临时音源与同步字幕，阅读漫画图片、短剧剧集与改编映射 |
| **补充查询** | 2 | `list_read_apis`、`call_read_api` | 按 6 个固定只读模板补充查询（频道、读者故事、分享信息与剧集播放资料） |

> 补充查询模板：`recommend_channels`、`ugc_stories`、`book_share`、`ugc_story_detail`、`series_share`、`video_playback`。

---

## 使用说明

- **公开只读**：仅查询公开内容，无需登录，不涉及账号或写入操作；作品版权归原作者与源平台所有。
- **编号与分页**：长数字 ID 请始终以字符串传入；列表通过 `next_offset` 或 `next_cursor` 翻页，单次返回超过大小上限时可缩小范围或分批查询。
- **预览与 AI 梗概**：`get_chapter_summaries` 返回平台自带预览，不含 AI 生成；`get_chapter_digest` 与 `get_chapter_digests` 生成含剧透的剧情梗概（批量模式默认仅处理少量未命中章节，剩余章节见 `pending_item_ids`，可继续续查）。
- **边界与时效**：`get_audio_source` 返回临时音源地址，过期需重新获取；`get_chapter_reviews` 仅返回段落评论数与编号，正文请用 `get_chapter_comments`；`call_read_api` 只接受 `list_read_apis` 列出的固定模板，不支持任意路径或网址。
- **错误与反馈**：调用失败返回结构化错误（`code`、`message`、`retryable`、`retry_after_seconds`）；反馈问题请使用网页意见箱或在用户明确同意后调用 `submit_feedback`。

---

## 许可与致谢

本项目主仓库采用 [AGPL-3.0-or-later](../../LICENSE) 开源许可。

<details>
<summary>第三方组件与对应源码</summary>

- 本目录部分 TypeScript 代码改编自 `fq-mcp`（[MIT](LICENSE)）。
- 分类组件采用 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648) 的 `fanqie-category 1.0.34`（[GPL-3.0](wasm/LICENSE-GPL-3.0.txt)）。
- [对应上游源码](https://github.com/ch6vip/novel-sound/tree/7731950e7b6ee40cf826bc64cacef9c33dbf789e/Plugin/fanqie-category)：在 `novel_profile.rs` 的 `query` 方法开头加入 `if self == Self::Fanqie { return raw.to_owned(); }` 后，在插件目录执行以下命令并将生成的 `fqapi_core.wasm` 放入 `servers/tomato-novel/wasm/`：

```sh
rustup target add wasm32-wasip1
cargo build --locked --release --target wasm32-wasip1 --no-default-features --features novel-wasm-fanqie-json --lib
```

</details>
