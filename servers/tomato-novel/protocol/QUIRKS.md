# 番茄协议的运行时约束

- `runOnLane` 在编码后签名。目录、摘要和书架主列表用 maicy，157 保留原始查询顺序。j3 用于部分搜索与正文，不能互换设备。web 选择浏览器请求头，130 走本人会话且无签。104、156 无签，公开正文不带本人 Cookie。
- `reading724` 配合 `goEncodePairs`，appRpc 配合 `encodeQueryWaylon`，j3 用 URLSearchParams。排序、空格与转义会影响签名。`parseBigIntJson` 在 JSON 解析前保留超出安全整数范围的十进制整数原文。
- `PublicRecipes.directory` 的 089 失败才走 157。显式空数组有效。092 在 `decodeSummaries` 按请求 ID 归属，仅全无 ID 且等长的数组按位置关联，缺项不能挪给邻章。
- `decodeShelf` 校验整批后才允许同步移除。`decodeDetails` 的 130 单独允许数字 0 和精确字符串 `"0"`，可只返回部分书籍。其他四条成功码仅数字 0。
- `readChapter` 顺序为 104 DH、154 j3 单章、155 j3 批量、156 CM。分别用 `decryptDhResponse`、`decodeChapterItem`（154/155）及 `decryptCmResponse`。限流时停止相应回退，不能把解密失败当空正文。
- `runOnLane` 遇公开 110001 或 HTTP 412/429 通知轮换。本人 103006 或 HTTP 401 按凭证代次标过期。`readChapter.checkRate` 把 101003 视为正文限流。
- DO 的 `usableDeviceSlots` 按设备类型管理双槽，`rotateDevice` 清掉当前槽并冷却五分钟，槽全冷却时由 `devicePoolCooldownError` 给出等待时间。
- `LaneScheduler` 公开并发 3、本人并发 2，分别排队。`UserRecipes.writeCall` 申请独占，等在途读完成再发出。
