<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg" />
    <img alt="MCP Hub" src="assets/logo-light.svg" width="322" />
  </picture>
</p>

<h3 align="center">一个入口，接通日常。</h3>

<p align="center">
  让 AI 读番茄小说、整理网易云音乐歌单、暂存和分享文件。<br />
  兼容主流 AI 客户端，仅供部署者本人授权使用，支持个人账号和私有文件管理。
</p>

<p align="center">
  <a href="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-294de4?style=flat" /></a>
  <a href="package.json"><img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-191a18?style=flat" /></a>
</p>

<p align="center">
  <a href="https://mcp.isok.dev/">在线首页</a> ·
  <a href="https://mcp.isok.dev/servers">服务目录</a> ·
  <a href="#在线服务一览">服务一览</a> ·
  <a href="#快速接入">快速接入</a> ·
  <a href="https://mcp.isok.dev/account">我的空间</a> ·
  <a href="https://mcp.isok.dev/health">健康检查</a>
</p>

---

## 这是什么

**MCP Hub** 把日常高频的阅读、音乐和文件服务整合成符合 [Model Context Protocol](https://modelcontextprotocol.io/) 标准的在线工具集。只需接入一个地址，就能让 Claude、Cursor、Codex 等 AI 客户端直接：

- [番茄小说](servers/tomato-novel/README.md) 检索和阅读小说，管理书架和阅读进度
- [网易云音乐](servers/netease-music/README.md) 听歌识曲、搜歌、查歌词、浏览榜单与推荐，管理歌单、关注、收藏和云盘
- [临时储物柜](servers/files/README.md) 暂存私人文件、生成可撤销的下载短链，预览文本和图片

### 核心特点

- **单点聚合**：一个地址接入全部服务与工具，按需检索和组合调用，不撑爆客户端工具列表。
- **单人使用**：仅部署时指定的 GitHub 数字 ID 可登录。公开页面用于查阅目录，不提供匿名调用。
- **听歌识曲**：暂存不超过 8 MiB 的录音后，将 `file_id` 交给 `recognize_track`。无需连接音乐账号。WAV、MP3 默认向网易云发送原曲指纹，可定位原版、纯音乐或纯伴奏，不能跨版本。翻唱、清唱和现场版可手选 `unifymatch` 发送片段，按人声唱词找多个版本。M4A、AAC 仅走唱词识别，不适用于纯音乐。两种引擎均不支持纯旋律哼唱、MIDI、乐谱或纯单音合成旋律。
- **权限**：聚合入口包含文件写入、删除和分享权限。只连接可信应用；只需某项服务时使用单服务地址。网易云音乐直连也可暂存、预览文件和按需签发短链，读音乐无需签链。列出或删除文件、撤销短链请接入储物柜。
- **标准兼容**：支持 Streamable HTTP（新版 `2026-07-28` 及 `2025-11-25` 至 `2024-10-07`）与 OAuth 2.0 授权接入。

---

## 在线服务一览

| 服务 | 能力定位 | 接入地址 | 文档 |
| :--- | :--- | :--- | :---: |
| **聚合入口（Code Mode）** | 按需搜索并串联调用全部服务（提供 `search_tools`、`run_code`、`inspect_calls`、`report_andon`） | `https://mcp.isok.dev/mcp` | [快速接入](#快速接入) |
| **番茄阅读** | 搜书找榜、正文阅读、书架进度同步、个人互动与本地永久书库 | `https://mcp.isok.dev/mcp/tomato-novel` | [详情文档](servers/tomato-novel/README.md) |
| **哔哩哔哩** | 占位服务，仅提供 `echo` 连通性测试，重写后接入实际功能 | `https://mcp.isok.dev/mcp/bilibili` | [详情文档](servers/bilibili/README.md) |
| **网易云音乐** | 听歌识曲、搜歌、查歌词、听歌画像、查看消息与动态、管理歌单、关注、收藏与云盘 | `https://mcp.isok.dev/mcp/netease-music` | [详情文档](servers/netease-music/README.md) |
| **临时储物柜** | 抓取公开 HTTPS 文件、暂存、预览、追加文本、续期与分享 | `https://mcp.isok.dev/mcp/files` | [详情文档](servers/files/README.md) |
| **模型与算法** | 占位服务，仅提供 `echo` 连通性测试，重写后接入实际功能 | `https://mcp.isok.dev/mcp/ai` | [详情文档](servers/ai/README.md) |

---

## 快速接入

默认推荐接入统一入口 `https://mcp.isok.dev/mcp`。以下地址仅限该站维护者使用；自行部署请替换为自己的域名。

1. 部署者用 GitHub 登录[我的空间](https://mcp.isok.dev/account)，在接线花园开启配对。
2. 在客户端添加下方地址并发起 OAuth 登录。配对窗口开放 10 分钟，首次动态注册成功即关闭。
3. 在授权页核对应用名、回调主机、工具范围和有效期，再允许连接。每个入口单独授权。

**Claude Code**

```sh
claude mcp add --transport http hub "https://mcp.isok.dev/mcp"
```

**Cursor**（写入 `~/.cursor/mcp.json` 或项目 `.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "hub": {
      "url": "https://mcp.isok.dev/mcp"
    }
  }
}
```

**Codex**

```sh
codex mcp add hub --url "https://mcp.isok.dev/mcp"
```

<details>
<summary>单服务直连、OAuth 登录与配对</summary>

- **单服务直连**：把地址替换为上表中的任一单服务地址即可。直连调用使用工具短名（如 `echo`），跨服务目录与配置使用 `service.tool`（如 `bilibili.echo`）。
- **OAuth 授权**：直接使用上表地址。在[我的空间](https://mcp.isok.dev/account)点花查看最近活跃时间，确认剪断接线即可撤销该客户端的全部授权。

</details>

---

## 聚合入口使用方式

聚合入口支持按需查找工具并组合调用。

- **`search_tools`**：按关键词或服务查找可用工具与参数签名，支持分页和完整定义查询。
- **`run_code`**：在受限的异步脚本环境中串联多次调用（例如 `return await hub.bilibili.echo({ message: "ping" })`），并可通过 `hub.api()` 查阅工具目录、在返回值中保留需要预览的图片文件对象。单次最多调用 32 次、并发 4 次、运行 120 秒。用 `file_id` 跨工具引用文件。本次生成或显式预览的图片按编号去重，最多附带 8 张、共 2 MiB。
- **`inspect_calls`** 浏览近期调用或按 `trace_id` 筛选同链步骤，用 `call_id` 核对执行、交付与写入状态。按详情的 `sections` 选择 `section` 读取原文，用返回的 `next_offset` 作为下一次的字符偏移 `offset`。安灯与冻结证据仅供本人通过站长接口查阅。
- **`report_andon`** 记录故障、误导、异常慢、结果偏离或能力缺口。本站仅本人自用，已预授权客户端自动记录私有安灯，无需逐次询问，仍遵守本轮只读、禁报要求与宿主审批。绕路完成也可报，仅手误不报。每个问题报一次并告知编号，不贴原文或凭证。用 `title`、`summary` 和 `outcome`（`blocked`、`degraded`、`worked_around` 或 `suggestion`）记录问题或建议。可用 `call_ids` 和 `workaround_call_ids` 对照异常与成功绕路。关联时冻结整链已有记录，五分钟内同锚点只合并计数，关联的转存文件续期十四天。

两个平台工具也可在各单挂入口使用，范围限当前入口。内置结果的 `call_meta`、外部工具末尾的 `[call]` 文本和响应头 `X-Call-Id`、`X-Trace-Id` 提供查询编号。脚本可用 `hub.calls()`、`hub.trace_id` 和 `ToolError.call_id` 查编号，通过 `hub.inspect_calls()`、`hub.report_andon()` 查询或上报。

---

## 使用与数据保留

- 公开服务中的作品与媒体版权归原作者及源平台所有，请遵守相应服务条款。
- 网关在后台按 UTC 汇总实际用量和参考估算，不提供查账接口。
- 调用明细按容量轮转，按日汇总保留 365 天。参数、脚本、日志和结果保留业务原文，仅剔除本次签发的预签上传网址和下载短链令牌。过大字段保留摘录和可用的转存指针。安灯关联的调用链独立冻结。

---

## 开源许可与致谢

本项目主仓库采用 [AGPL-3.0-or-later](LICENSE) 开源许可，第三方组件保留各自原始许可：

- `servers/tomato-novel`：部分代码改编自 `fq-mcp`（[MIT](https://opensource.org/license/mit)）；分类组件来自 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648)（[GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)），使用说明见 [番茄阅读文档](servers/tomato-novel/README.md)。
- 站点字体：[Bricolage Grotesque](web/assets/files/LICENSE)、[IBM Plex Mono](web/assets/files/IBM-Plex-Mono-LICENSE)（SIL OFL 1.1）。
