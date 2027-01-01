# 网易云协议的运行时约束

- `createProtocol.send` 按通道封装 weapi 或 eapi。常规 eapi 请求带 `e_r`，`decode` 仍须识别明文拒码、压缩和加密响应。like 选 Android 配置和源站。
- 识曲的 fingerprint 直接发 Android 表单，unifymatch 单独封装 eapi 并压缩请求。两者跳过访客注册与 Cookie。`sendObject` 走 NOS 二进制上传，使用受限 HTTPS 目标，上传确认后才能绑定。
- 匿名 MUSIC_A 注册按设备合并在途请求，失败清除共享 Promise。本人 MUSIC_U 由 `refreshDue` 以 12 小时为续期阈值。缓存和快照按 `binding_epoch` 隔离，换绑使旧代失效。
- `classify` 将 301 映射为认证失效，405 为限流，-460 / 250 为风险拒绝，-462 / 8821 要求验证。`accountWorkflow` 仅轮询时解释 800 至 803，依次是过期、待扫、已扫、已确认。确认后仍须验活。
- `decodeEnvelope` 先判拒码，只有 intelligence 接受十进制字符串业务码。`decode` 从 JSON 原始 token 保留超大 ID，不用浮点数反推。
- 匿名与本人歌单详情同路径，`resolveRead` 同时匹配 lane 与通道。详情缺项不改变歌单顺序，权限按 ID 合并。本人可读不代表拥有。`checkOwner` 只消费元数据操作所需的归属信息，快照和曲目编辑走 `owned`，必须取得完整成员。
- `update_playlist_tracks` 在 `withPlaylistLock` 租约内读取完整成员，先准备快照再写。结果不明时由 `reconcile` 重读核对，禁止自动重放写请求。
