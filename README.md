<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg" />
    <img alt="MCP Hub" src="assets/logo-light.svg" width="322" />
  </picture>
</p>

<h3 align="center">一个入口，接通日常。</h3>

<p align="center">
  让 AI 读小说、看视频、找音乐的开源 MCP 聚合网关。<br />
  兼容主流 AI 客户端，仅供部署者本人授权使用，支持私有文件和 AI 处理。
</p>

<p align="center">
  <a href="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-294de4?style=flat" /></a>
  <a href="https://mcp.isok.dev/servers"><img alt="MCP Tools: 100" src="https://img.shields.io/badge/MCP-100%20%E4%B8%AA%E5%B7%A5%E5%85%B7-399158?style=flat" /></a>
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

**MCP Hub** 把日常高频的中文公开内容能力整合成符合 [Model Context Protocol](https://modelcontextprotocol.io/) 标准的在线工具集。只需接入一个地址，就能让 Claude、Cursor、Codex 等 AI 客户端直接：

- 检索和阅读番茄小说，通过 AI 服务整理章节梗概
- 解析 B 站链接、查阅评论弹幕与番剧直播，并对视频做画面导览、定点截帧、提取字幕或保存片段
- 暂存私人文件、生成可撤销的下载短链，按需转写音频、理解图片或分析视频
- 搜索网易云音乐的歌曲、歌单、专辑、播客与 MV，查看歌词、百科和公开评论

### 核心特点

- **单点聚合**：一个地址接入全部 5 个服务、100 个工具，按需检索和组合调用，不撑爆客户端工具列表。
- **单人使用**：仅部署时指定的 GitHub 数字 ID 可登录。公开页面用于查阅目录，不提供匿名调用。
- **权限**：聚合入口包含文件写入、删除、分享及 AI 调用权限。只连接可信应用；只需某项服务时使用单服务地址。
- **标准兼容**：支持 Streamable HTTP（新版 `2026-07-28` 及 `2025-11-25` 至 `2024-10-07`）与 OAuth 2.0 授权接入。

---

## 在线服务一览

| 服务 | 能力定位 | 工具数 | 接入地址 | 文档 |
| :--- | :--- | :---: | :--- | :---: |
| **聚合入口（Code Mode）** | 按需搜索并串联调用全部服务（提供 `search_tools`、`run_code`） | 100 | `https://mcp.isok.dev/mcp` | [快速接入](#快速接入) |
| **番茄阅读** | 小说检索，目录正文、书内搜索、读者口碑与章节预览 | 24 | `https://mcp.isok.dev/mcp/tomato-novel` | [详情文档](servers/tomato-novel/README.md) |
| **哔哩哔哩** | 链接解析、搜索榜单、视频弹幕评论、番剧直播，以及导览、截帧、字幕和片段 | 34 | `https://mcp.isok.dev/mcp/bilibili` | [详情文档](servers/bilibili/README.md) |
| **网易云音乐** | 歌曲、歌单、专辑、歌手、播客与 MV 检索，歌词、榜单、曲风百科与公开评论 | 25 | `https://mcp.isok.dev/mcp/netease-music` | [详情文档](servers/netease-music/README.md) |
| **临时储物柜** | 暂存、续期、下载与撤销分享 | 9 | `https://mcp.isok.dev/mcp/files` | [详情文档](servers/files/README.md) |
| **模型与算法** | 摘要、视觉、语音、视频、向量与重排 | 8 | `https://mcp.isok.dev/mcp/ai` | [详情文档](servers/ai/README.md) |

---

## 快速接入

默认推荐接入统一入口 `https://mcp.isok.dev/mcp`。以下地址仅限该站维护者使用；自行部署请替换为自己的域名。首次使用 OAuth 动态注册前，在「我的空间 → 凭据与接入」开启配对窗口。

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
<summary>单服务直连、OAuth 登录与 API Key 接入</summary>

- **单服务直连**：把地址替换为上表中的任一单服务地址即可。直连调用使用工具短名（如 `search`），跨服务目录与配置使用 `service.tool`（如 `bilibili.search`）。
- **OAuth 授权**：直接使用上表地址。配对窗口开放 10 分钟，首次注册成功即关闭。也可手动创建客户端。
- **API Key**：在[我的空间](https://mcp.isok.dev/account)创建普通 MCP Key，通过 `Authorization: Bearer <key>` 或 `X-API-Key: <key>` 传入。调试 Key 只能读取诊断信息，不能调用工具。
- **排障**：每个响应提供 `X-Trace-Id`。在调用日志里复制诊断命令，或用调试 Key 以 Bearer 方式读取 `GET /api/debug/traces/:id`（链路或调用 ID）、`GET /api/debug/calls` 和 `GET /api/debug/health`。

</details>

---

## 聚合入口使用方式

聚合入口只暴露 2 个精简工具，帮助 AI 用更少的上下文完成跨服务查询：

- **`search_tools`**：按关键词或服务查找可用工具与参数签名，支持分页和完整定义查询。
- **`run_code`**：在受限的异步脚本环境中串联多次调用（例如 `return await hub.bilibili.get_hot_search({})`），并可通过 `hub.api()` 查阅工具目录、在返回值中保留需要导出的图片句柄。每次运行最多收集 16 张、4 MiB，导出 8 张、2 MiB。`media_handle` 仅限本次运行。

---

## 本地开发与开源说明

环境要求：**Node.js 24**。

```sh
npm ci --ignore-scripts
npm run verify-mcp-hub
npm run build
```

- 公开服务中的作品与媒体版权归原作者及源平台所有，请遵守相应服务条款。
- 控制台按 UTC 展示上游用量。转写秒数、实际返回的模型 Token 和媒体请求体及响应体字节、储物柜读写次数和写入字节分开统计。转写按每小时 0.40 美元、带关键词加 25% 估算；无报价项目显示「—」。以供应商账单为准。
- 调用明细保留 30 天，按日汇总保留 365 天。

---

## 开源许可与致谢

本项目主仓库采用 [AGPL-3.0-or-later](LICENSE) 开源许可，第三方组件保留各自原始许可：

- `servers/tomato-novel`：部分代码改编自 `fq-mcp`（[MIT](servers/tomato-novel/LICENSE)）；分类组件来自 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648)（[GPL-3.0](servers/tomato-novel/wasm/LICENSE-GPL-3.0.txt)），对应源码说明见 [番茄阅读文档](servers/tomato-novel/README.md)。
- `servers/bilibili`：接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT）。
- 站点字体：`Bricolage Grotesque`（[SIL OFL 1.1](web/assets/files/LICENSE)）。
