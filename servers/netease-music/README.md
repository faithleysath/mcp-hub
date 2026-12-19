# 网易云音乐

网关内置的公开只读服务，接入路径为 `/mcp/netease-music`。直接 GET
`https://music.163.com/api/` 下的固定接口，不登录、不传 Cookie、不跟随重定向，
不提供播放、下载或写入能力。无需独立 Worker、回源、密钥或 KV。

## 使用

所有 ID 传 1–20 位十进制字符串。分页从 `offset: 0` 开始，继续时使用返回的
`next_offset`，为 `null` 时结束。下表的条数为默认值 / 上限。

| 工具 | 参数与结果 | 缓存 |
| --- | --- | --- |
| `netease_search` | `query`，`type` 为 song（默认）、artist 或 playlist，10 / 20 | 5 分钟 |
| `netease_charts` | 排行榜目录，10 / 20 | 1 小时 |
| `netease_playlist` | `playlist_id`，歌单或榜单曲目，20 / 50 | 10 分钟 |
| `netease_songs` | `song_ids` 数组，1–20 首，按输入顺序返回 | 6 小时 |
| `netease_artist` | `artist_id`，简介与热门歌曲，10 / 20 | 1 小时 |
| `netease_album` | `album_id`，专辑与曲目，20 / 50 | 6 小时 |
| `netease_similar` | `song_id`，`kind` 为 songs（默认）或 playlists，5 / 10 | 1 小时 |
| `netease_lyrics` | `song_id`，`include_translation` 默认开启，40 / 100 行 | 1 小时 |
| `netease_comments` | `song_id`，`sort` 为 hot（默认）或 latest，5 / 10 | 5 分钟 |

歌单按 `trackIds` 切页，仅对缺项批量补查一次。检查 `partial` 和 `missing_ids`
判断是否完整。热评仅对上游公开首批分页；评论只返回评论 ID、最多 300 字正文、
点赞数和时间。歌词原文与翻译分别保留 LRC 时间戳，按各自文件行号切页，
`total_lines` 为本次请求所含文件中较长者的行数。空歌词不推断原因。

单次请求最多 6 秒、4 MiB，单工具最多 10 秒、32 KiB。遇 HTTP 或业务错误
（包括风控码）直接返回工具错误，不重试。仅将校验后的业务结果存入边缘 Cache API，
不缓存 RPC 信封。没有 Cache API 时直接查询。

## 本地验证

在仓库根目录运行 `npm test -- tests/netease.test.ts`。测试使用模拟上游和官方
MCP 客户端，不连接网易云。运行 `npm run build` 生成详情页及 Code Mode 索引。
