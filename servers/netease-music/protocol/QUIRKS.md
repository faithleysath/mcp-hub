# 网易云协议的消费边界

上游溯源、避坑黑名单与变更雷达见 `SOURCES.md`。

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
- **NQ-11** `POST /api/comment/user/comment/history` 匿名静默空壳：未登录或隐私拦截仍返 HTTP 200 / `code: 200` + `comments: null, hotComments: null`（不返 `301`）；传 `limit=5` 可实返 7 条（`status=-50` 疑似不占配额）；单条 `resourceInfo` 可达 8.8 KiB（须立即剥离）；内部 `resourceType` 与 `comment/like` 封装 `type` 不同，须以 `threadId` 前缀为真相源。
- **NQ-12** 音频直链与匿名注册坑：按 `hana` ADR-0007，音频直链（`song_url_v1`/`download_url_v1`）禁走 `weapi`（边缘丢 `ACAO`、限速 ~99 KB/s），必须锁 `eapi`；`register/anonimous` 用户名 Base64 必须保留尾部 `=` padding（去 `=` 报 400）；`vivid` 音质须配 `encodeType: "mp3"` + Android 画像。
- **NQ-13** 实测端点差异与边界：`djradio/hot/v1` 忽略 `cateId`（按分类须用非 `v1` 的 `djradio/hot`）；`style-tag/home/song` 仅 `sort=0/1/2` 有效且 `sort=2` 固定回 30 条并报假 `more: true`；`cloudsearch/pc` 播客（`type=1009`）总数键为 `djRadiosCount`（复数），纠错键为 `queryRewriteInfo.rewriteQuery`（非 `queryCorrected`）；`artist/desc`、`artist/mv`、`djradio/recommend` 返 400（改用 `artist/introduction`、`artist/mvs`、`djradio/recommend/v1`）；`mv/first`、`djradio/toplist`、`program/toplist`、`personalized/*`、`simiMV`/`simiPlaylist` 忽略偏移，`simiArtist` 游客零 Cookie 返 `301`。边界：永久不做发评/回评/删评/发私信、`xeapi`/`neapi`/易盾 `r=5` 及刷歌/签到/云贝任务（`250` 风控拒后易连带 `301` 会话失效）。
