# 网易云协议的消费边界

- **NQ-01** `createProtocol.send` 按通道封装 weapi 或 eapi。常规 eapi 请求带 `e_r: true`，`decode` 仍须识别明文拒码、gzip 与加密响应。`like` 与 `playback_url(level="vivid")` 切 Android 配置和源站。
- **NQ-02** 识曲 `fingerprint` 直发 `/api/` 表单，`unifymatch` 独立封装 eapi 并压缩请求，两者跳过访客注册与 Cookie。`sendObject` 直传 NOS 受限 HTTPS 源站，上传确认后才绑定；`nosAlloc` 返回的上传凭证字段不写入纯合成夹具。
- **NQ-03** 匿名 `MUSIC_A` 注册按设备合并在途请求，失败清除共享 Promise。本人 `MUSIC_U` 以 12 小时为续期阈值，`refresh` 须同时满足 `bizCode === "200"` 且新旧凭证不同。缓存与快照按 `binding_epoch` 隔离，换绑即废止旧代。
- **NQ-04** `accountWorkflow` 仅在 `qrPoll` 轮询时放行 800–803 状态码（过期/待扫/已扫/已确认），其余拒码与 `{ code: 200, reason }` 均按失败分类；803 确认后仍须经 `verify` 验活。
- **NQ-05** `classify` 将 301 映射认证失效、405 限流、-460 / 250 风险拒绝、-462 / 8821 与 `reason: "captcha"` 要求验证。仅 `intelligence` 接受十进制字符串业务码。
- **NQ-06** `playlist`/`privatePlaylist`、`publicUser`/`myProfile`、`publicPlaylists`/`library` 为同路异权变体，`resolveRead` 同时校验 `lane`、`channel` 与路径。`checkOwner` 仅取元数据归属；快照与曲目编辑须经 `owned` 取得完整成员。
- **NQ-07** `decode` 从 JSON 原始 token 保留超大十进制 ID 字符串，禁止浮点反推。`decodeEnvelope` 必须先判拒码再解业务载荷。
- **NQ-08** `msgComments` 将路径 `:id` 写入 URL 后从加密 body 剔除；`tags` 在传输层以 `;` 连接最多 3 项；`playback_url.ids` 与 `mvs.tags` 以 JSON 字符串传参；`subscribePodcast`/`unsubscribePodcast` 实测须传 `id`（传 `rid` 返回 400 参数错误）。
- **NQ-09** `followers` 忽略 offset 且满页可能报 `more=false`；`highQuality` 用 `lasttime` 游标；`podcasts` 搜索及部分推荐/榜单流忽略 offset，由消费层本地切片；`topArtists` 实测 `artists[].mvSize` 可为 `null`。
- **NQ-10** `update_playlist_tracks` 在 `withPlaylistLock` 租约内读完整成员、先备快照再写；`editTracks` 的 `add` 按逆序前置；成功回执为扁平 `{ code: 200, count, cloudCount, trackIds }`，对下架无版权曲目返回 `code: 401`（`下架歌曲无法收藏`）；结果不明由 `reconcile` 重读核对，禁重放写请求。不可逆写操作须显式确认。
