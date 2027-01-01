# 番茄小说协议上游溯源与变更雷达

仅记录上游调研出处、避坑黑名单与追变更雷达；运行时消费不变量见 `QUIRKS.md`，开源许可致谢见根 `README.md`。

## 1. T1 主力参考仓

- [`Maicy0609/fanqie-api-collection`](https://github.com/Maicy0609/fanqie-api-collection)（`710efe8`，旧名 `fanqie-lite-api`）：主接口字典（Rust `crates/fqapi-core/`）、`maicy` 四神签名 + `reading724` 袋、书签 `add`/`del` 闭环、24 条写路由、`testdata/vectors.json` 与 7.4.7.32 APK 审计。注意 `bookname/v` 误标（实为写上报 `ReportBookInfoRequest`），外部 `/api/v1/*` 为自托管壳。
- [`addallno/FanqieCLI`](https://github.com/addallno/FanqieCLI)（`5a9e275`）：`UgcApiService` 逆向 `API.md` 与 `ugc.rs`（`novel_comment/*`、`reply/*`、`idea/list`、`person_comment/*`、`praise/*`、`ugc/message/*`）；写接口未实测，仅参考 `crates/fqapi-core` 直连实现。
- [`Linmord/fanqie-go`](https://github.com/Linmord/fanqie-go)（`3ba1494`，配 `Linmord/fanqie-desktop-enhanced`）：唯一成体系的 `/reading/msgapi/*` 只读消息中心实现、短剧评删 `comment/del/v1/`（仅 `data_type:4`）与 `73932` appsign。
- [`yingo-server/GoldHouseDocs`](https://github.com/yingo-server/GoldHouseDocs)（`af7efcd`）：68 个零依赖 Python 实测脚本、`v1/v2` 变体、`basic_info/get/v` 全字段与 `ALGORITHMS.md` §B 19 个失败黑名单；高频须换自注册匿名设备。
- [`moon-source/moonsource-fanqie`](https://git.garfieldho.me/moon-source/moonsource-fanqie)（自建 Gitea，HEAD `42d3a45`）：7.4.7.32 KMP `@RpcOperation` 逆向、`bookmark` int64/`line_pos` rune 偏移、`read_stat_detail`、`native/sign/sign.c` 与错误码表；HEAD 已删 `docs/api-reference.md`，须钉死 commit `01f69ef05eb0d907a90d7bf16d029e74ec6b9d0a`（Codeberg 镜像停在 11-18）。
- [`Daniel4871695/fanqnovel-downloader`](https://github.com/Daniel4871695/fanqnovel-downloader)（`8d4bedb`，Apache-2.0）：新版签名算法本体（`fanqie_all.py`：`x-gorgon` 8404、`x-helios`、`x-medusa` f13、`6.1.7.32` 袋、`device_register`），`MoYiC6` PR #16 移植源头。
- [`MoYiC6/fanqie-desktop`](https://github.com/MoYiC6/fanqie-desktop)（`ca80cca`）：2026-12-11 `reader/full/v` 空包事件转折（PR #16）、`appsign.rs`、`log5-applog-lq.fqnovel.com`、`passport/web/logout/` 与 HEIC 头像降 Android 9（#47）。
- [`ui70/novel-core`](https://github.com/ui70/novel-core)（`dd69eaa`，`ch6vip/novel-core` 301 至此）：`ch6vip/novel-sound`（原 `fqapp`）闭源核心后的全量 Rust 源码（`user_config/get|set`、`reader/strategy/v`、`book_extra/v` 等）。

## 2. 关键专项源头

- **老书进度实证**：[`InkiChang/fanqie-KOReader`](https://github.com/InkiChang/fanqie-KOReader)（`24688d0`，`app_progress.lua` 实证 `read_progress/get/v1/` 嵌套数字 JSON）；**避开默认启用的 `official_proxy`（第三方明文 IP），只读 `official_app` 主源**。
- **同系红果风控雷达**：[`beilunyang/openhongguo`](https://github.com/beilunyang/openhongguo)（`aid=8662`，`libmetasec_ml.so` / `x-medusa` f21 `377`→`369` 实证、`person.go`）与 [`aston314/hongguo-tv`](https://github.com/aston314/hongguo-tv)（佐证清空历史仅本地标记）；勿将 `aid=8662` 路径或 Tab 编号直接照搬番茄 `aid=1967`。
- **签名原型与专项补位**：[`J3n5en/openfanqie`](https://github.com/J3n5en/openfanqie)（`e89989a`，`j3` JS 原型）、[`waylon1662/fanqie-reader`](https://github.com/waylon1662/fanqie-reader)（`ff2a608`，`waylonCommon` 原型，避开其非 gzip `7.3.7.33` 注册空包）、[`naiyQAQ/fanqie-assistant`](https://github.com/naiyQAQ/fanqie-assistant)（`187bbfa`，TS 四神与 `provision.ts`）、[`fysh1010/mcp-server-fanqie`](https://github.com/fysh1010/mcp-server-fanqie)（`28a32ce`，MIT `sign.mjs`）、[`GodBook/fanqie-pure-reader`](https://github.com/GodBook/fanqie-pure-reader)（`d9ed7d0`，`API-159`）、[`Jees996/fanqie-novel-downloader`](https://github.com/Jees996/fanqie-novel-downloader)（`bbafb11`，免登落地页需先扩白名单）。
- **字节六神签名逆向核心仓**：[`tr4cex/TikTok-Encryption`](https://github.com/tr4cex/TikTok-Encryption)、[`xtekky/TikTok-X-Ladon`](https://github.com/xtekky/TikTok-X-Ladon)、[`ssovit/x-gorogn-khronos-argus-ladon`](https://github.com/ssovit/x-gorogn-khronos-argus-ladon)、[`is-L7N/SignerPy`](https://github.com/is-L7N/SignerPy)、[`tsarpaul/tiktok-x-argus`](https://github.com/tsarpaul/tiktok-x-argus)（早期 `zhkl0228/unidbg` 仿真已被纯算替代）。
- **看雪关键逆向帖**：[`thread-291105`](https://bbs.kanxue.com/thread-291105.htm)（X-Medusa 全过程与逆序异或）、[`thread-285955`](https://bbs.kanxue.com/thread-285955.htm)（TikTok X-Medusa 包结构与 `tail2`）、[`thread-285706`](https://bbs.kanxue.com/thread-285706.htm)（`md5(sign_key)` 线索）。

## 3. 避坑黑名单

- **闭源 / 404**：`POf-L/Fanqie-novel-Downloader`（源码仓 `-tauri` 404，仅 Issue 讨论空包有用）、`zhongbai2333/Tomato-Novel-Downloader`（`Tomato-Novel-Official-API` 私有 404）。
- **中转套壳（勿作上游契约源）**：`ying-ck/fanqienovel-downloader`、`crispens/fanqiecli`、`denniemok/fanqie-novel-reader`、`chaogei/fqnovel-booksource`、`YLuzew/FanqieReader` 正文回退 RainAPI。
- **删库 / 空壳 / 归档**：`fengyuecanzhu/FQWeb`、`ibxff/fanqienovel-downloader`、`fanqie-re/fanqie-re`（均 404）、`MeoProject/PyFQWeb`（删空 `.py` 未标归档）、`shing-yu/fanqie-novel-download`、`wzmwayne/fq-sign-api`（已归档）；Gitee 仅停更镜像。
- **旧签名过时**：`Dlmily/Tomato-Novel-Downloader-Lite`（缺 `helios`/`medusa`）、`linzj/fanqie-dl`（WIP，sign key 未提取，SHA-256 说法与实测 SM3 冲突）。

## 4. 找新接口 / 追协议变更速查雷达

- **追签名与风控变化**：盯 `MoYiC6/fanqie-desktop` PR/Issue、`Daniel4871695/fanqnovel-downloader` 与 `beilunyang/openhongguo` `signer/README.md`（共享 `libmetasec_ml.so`）。
- **追新 RPC 与参数袋**：查 `Maicy0609/fanqie-api-collection`（`crates/fqapi-core` + `vectors.json`）、`ui70/novel-core`、`addallno/FanqieCLI` 与 `moonsource-fanqie@01f69ef`。
- **验新端点**：用自注册匿名设备跑 `GoldHouseDocs` 独立脚本验活；HEIC 头像异常可试 `os_api=28/os_version=9`（仅 `comment_source=503`）。
- **待反编译盲区**：云端删阅读历史（已知 `101110–101112`、`query_soft_deleted`）、成就勋章与档案展开页，须查 APK `BookApiService`/`UgcApiService`/`UserApiService`。
