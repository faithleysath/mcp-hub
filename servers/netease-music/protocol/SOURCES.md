# 网易云音乐协议上游溯源与变更雷达

仅记录上游调研出处、避坑黑名单与追变更雷达；运行时消费不变量见 `QUIRKS.md`，开源许可致谢见根 `README.md`。

## 1. T1 主力参考仓

- [`MFC-Creations/NeteaseCloudMusicApi`](https://github.com/MFC-Creations/NeteaseCloudMusicApi)（`9140952`，MIT）：`api-enhanced` 删库后的最全接续仓（461 模块，覆盖 `weapi`/`eapi`/`linuxapi`/`xeapi`/`neapi`、易盾 `r=1`/`r=5` `checkToken`、`NMTID`、`vivid`/`sky`、`user_comment_history`、`audio_match`）；**`public/docs/home.md` 仍残留旧句误称 `xeapi` 不加密，务必以源码为准**。
- [`campanula-music/hana-music-api`](https://github.com/campanula-music/hana-music-api)（`5382203`，MIT）：TS 架构标杆（352 模块/390 动作）、**ADR-0007**（实证音频直链与 `login_refresh` 须锁 `eapi`）、`e_r`/`x-aeapi` gzip，以及 `user_comment_history` 2026-10-25 真实录制样本（`default`/`empty`/`anonymous`）。
- [`go-musicfox/netease-music`](https://github.com/go-musicfox/netease-music)（`3c9aa3f`，MIT，配 `go-musicfox/go-musicfox`）：覆盖全部 5 种加密（含 `neapi` 修复服务端 zstd 缺尾帧 `0x01,0x00,0x00` 坑）、`checktoken.go`、`nos.go`，交叉验算加解密首选。
- [`changeewuwsz/netease-music-mcp`](https://github.com/changeewuwsz/netease-music-mcp)（`0c6da96`，MIT）：桌面 `eapi` 扫码免 `8821` 滑块、海外可播口径、`trackIds[].at`、标签白名单、改前快照撤回与 `/api/playlist/recover`。
- [`XDflight/NeteaseMusicDownloader`](https://github.com/XDflight/NeteaseMusicDownloader)：`docs/PROTOCOL.md` 基于官方桌面 `cloudmusic.dll` 3.1.23 静态核验 `eapi`、权益判定与防风控节奏。
- [`chaunsin/netease-cloud-music`](https://github.com/chaunsin/netease-cloud-music)（`ncmctl`，MIT）：Go SDK + `crypto`/`curl`/`proxy` 抓包调试 CLI、NOS 云盘、2025-06 刷歌封号风险与 2026-12-24 `250`/`301` 易盾实测。
- [`SPSn-lgtm/social-trace-cleaner`](https://github.com/SPSn-lgtm/social-trace-cleaner)（`a526a50`）：`comment/user/comment/history` 游标翻页（`350–650ms` 抖动）、内部 `resourceType` 与 `threadId` 前缀映射。

## 2. 关键专项源头

- **听歌识曲算法**：[`XiaoMengXinX/NeteaseCloudMusic-Audio-Recognize-Reverse`](https://github.com/XiaoMengXinX/NeteaseCloudMusic-Audio-Recognize-Reverse)（GPL-3.0，纯 Go 还原 `hyai_1.2.0_client_1.0.0`：8 kHz → 2048 点 Hamming FFT → 挑峰 → zlib → AES-128-ECB，免闭源 `afp.wasm`；注意 GPL-3.0 传染边界）。
- **哼唱 / ASR 抓包孤证**：[`yaxiaiyuting/Arris`](https://github.com/yaxiaiyuting/Arris)（GPL-3.0，`ed59055e`，公开抓包 `POST interface3.music.163.com/eapi/music/hum/audio/unifymatch`）；**区分 ASR 与 HFP**：APK 9.6.50 静态证实该接口实为 `UnifyLyricUrl`（`ASR` 歌词识别，签名路径须用 `/api/...`），纯旋律哼唱另走闭源 `.so` 算指纹的 `UnifyHFPUrl`（`HFP`）。
- **逆向文章 1–3 与论文**：奈月亭 [`reverse-1`](https://nazuki.moe/netease-eapi-music-recognize-reverse-1/) / [`reverse-2`](https://nazuki.moe/netease-eapi-music-recognize-reverse-2/) / [`reverse-3`](https://nazuki.moe/netease-eapi-music-recognize-reverse-3/)、[InfoQ 音视频技术线](https://xie.infoq.cn/article/f8279f8376210748b6dc190e2)（指纹 vs 哼唱/ASR）、[SegmentFault `afp.wasm` 溯源](https://segmentfault.com/a/1190000041791987)、MIREX 2013 NetEase QBSH。
- **抓包与佐证**：[`MoeFurina/api-clawer`](https://github.com/MoeFurina/api-clawer)（MITM 抓包研究工具，非运行时 SDK）；[`live-ling/Meting-API`](https://github.com/live-ling/Meting-API)（2026-10 实证 Web 扫码遇 `8821`、Cookie+12h 续签仍稳）；[`kikolove/yms-netease-music-api`](https://gitee.com/kikolove/yms-netease-music-api)（`checkToken` 缓存/`NMTID` 参考）。

## 3. 避坑黑名单

- **法务删库 / 404**：`NeteaseCloudMusicApiEnhanced/api-enhanced`（**2026-12-11** 侵权函删库归档，npm 停 `4.42.0`）、`Binaryify/NeteaseCloudMusicApi`（2024-01 侵权函删库归档）、`mos9527/pyncm`（GitHub 与 PyPI 均 404）。
- **停更快照 / 旧依赖**：`nooblong/NeteaseCloudMusicApiBackup`（停 2025-01，缺 `xeapi`/`neapi`/新 `checkToken`）、`lonely-land/ncm-mcp`（硬依赖已删库 `api-enhanced@4.41.1`，仅参考设计）、`Yvine34/ncm-mcp`（旧镜像）。
- **误导 / 安全 / 定位变更**：`Code-MonkeyZhang/cloud-music-mcp`（误称官方开放平台标准 API，实为 `pyncm` fork；官方开放平台仅面向企业法人）、`luuu-h/netease-music-mcp`（M8ven 安全审计 **F 级** + 绑死 Windows）、`qier222/YesPlayMusic`（v3+ 已插件化不再内置网易云协议）。
- **合规与封号红线**：`UnblockNeteaseMusic/server`（灰歌替换代理，禁用）、`folltoshe/netease-report-listen-song` / `chen310/NeteaseCloudMusicTasks`（刷歌打卡 2025-06 起高封号风险，禁用）。

## 4. 找新接口 / 追协议变更速查雷达

- **追加密与通道演进**：盯 `MFC-Creations/NeteaseCloudMusicApi`（源码优先于 `home.md`）、`hana-music-api`（ADR 与录制样本）与 `go-musicfox/netease-music`（`xeapi`/`neapi` 交叉验算，`neapi` zstd 尾帧 pitfall）。
- **抓包与桌面基准**：用 `MoeFurina/api-clawer` 与 `chaunsin/netease-cloud-music`（`ncmctl proxy/crypto/curl`）对照 `XDflight/NeteaseMusicDownloader` `docs/PROTOCOL.md`。
- **风控与洗牌信号**：关注 `NMTID` 留空探测 `Set-Cookie`、易盾 `r=1` 须剥离 `APP_DEVICE_COOKIE_KEYS` 防与 `xeapi` 混用报 `250`；Web 扫码普遍 `8821`，坚持桌面 `eapi`。
