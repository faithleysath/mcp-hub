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
  兼容主流 AI 客户端，公开只读，开箱即用。
</p>

<p align="center">
  <a href="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/faithleysath/mcp-hub/actions/workflows/ci.yml/badge.svg?branch=main" /></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/License-AGPL--3.0-294de4?style=flat" /></a>
  <a href="https://mcp.isok.dev/servers"><img alt="MCP Tools: 91" src="https://img.shields.io/badge/MCP-91%20%E4%B8%AA%E5%B7%A5%E5%85%B7-399158?style=flat" /></a>
  <a href="package.json"><img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-191a18?style=flat" /></a>
</p>

<p align="center">
  <a href="https://mcp.isok.dev/">在线首页</a> ·
  <a href="https://mcp.isok.dev/servers">服务市场</a> ·
  <a href="#在线服务一览">服务一览</a> ·
  <a href="#快速接入">快速接入</a> ·
  <a href="https://mcp.isok.dev/account">我的空间</a> ·
  <a href="https://mcp.isok.dev/health">健康检查</a>
</p>

---

## 这是什么

**MCP Hub** 把日常高频的中文公开内容能力整合成符合 [Model Context Protocol](https://modelcontextprotocol.io/) 标准的在线工具集。只需接入一个地址，就能让 Claude、Cursor、Codex 等 AI 客户端直接：

- 检索和阅读番茄小说、漫画、短剧与有声书，生成带人物关系与伏笔的章节梗概
- 解析 B 站链接、查阅评论弹幕与番剧直播，并对视频做画面导览、定点截帧和字幕转写
- 搜索网易云音乐的歌曲、歌单、专辑、播客与 MV，查看歌词、百科和公开评论

### 核心特点

- **单点聚合**：一个地址接入全部 3 个服务、91 个只读工具，按需检索和组合调用，不撑爆客户端工具列表。
- **即接即用**：公开地址免登录即可体验基础额度；登录「我的空间」后可管理个人 API Key 与按工具裁剪的专属地址。
- **公开只读**：所有业务工具仅读取公开内容，不接管账号、不转发用户 Cookie；意见反馈需用户确认后独立提交。
- **标准兼容**：支持 Streamable HTTP（新版 `2026-07-28` 及 `2025-11-25` 至 `2024-10-07`）与 OAuth 2.0 授权接入。

---

## 在线服务一览

| 服务 | 能力定位 | 工具数 | 接入地址 | 文档 |
| :--- | :--- | :---: | :--- | :---: |
| **聚合入口（Code Mode）** | 按需搜索并串联调用全部服务（提供 `search_tools`、`run_code`、`submit_feedback`） | 91 | `https://mcp.isok.dev/mcp` | [快速接入](#快速接入) |
| **番茄阅读** | 小说、漫画、短剧与听书检索，目录正文、书内搜索、读者口碑与 AI 章节梗概 | 34 | `https://mcp.isok.dev/mcp/tomato-novel` | [详情文档](servers/tomato-novel/README.md) |
| **哔哩哔哩** | 链接解析、搜索榜单、视频弹幕评论、番剧直播，以及导览、截帧与字幕转写 | 32 | `https://mcp.isok.dev/mcp/bilibili` | [详情文档](servers/bilibili/README.md) |
| **网易云音乐** | 歌曲、歌单、专辑、歌手、播客与 MV 检索，歌词、榜单、曲风百科与公开评论 | 25 | `https://mcp.isok.dev/mcp/netease-music` | [详情文档](servers/netease-music/README.md) |

> 每个单服务直连地址另附 `submit_feedback` 反馈工具（仅在用户明确同意后提交）。完整参数定义与实时状态请见 [服务市场](https://mcp.isok.dev/servers) 和 [健康检查](https://mcp.isok.dev/health)。

---

## 快速接入

默认推荐接入统一入口 `https://mcp.isok.dev/mcp`，无需登录即可使用。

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
- **OAuth 授权**：需要客户端主动弹出登录窗口时，改填 `https://mcp.isok.dev/mcp/oauth` 或 `https://mcp.isok.dev/mcp/oauth/<服务名>`。支持动态客户端注册，也可在「我的空间 → 已授权应用」手动创建客户端。
- **API Key 与专属地址**：登录 [我的空间](https://mcp.isok.dev/account) 创建 API Key 后，按客户端支持填入 `Authorization: Bearer <key>` 或 `X-API-Key: <key>`；也可勾选所需服务和工具，生成专属地址 `https://mcp.isok.dev/mcp/c/<id>`。

</details>

---

## 聚合入口使用方式

聚合入口只暴露 3 个精简工具，帮助 AI 用更少的上下文完成跨服务查询：

- **`search_tools`**：按关键词或服务查找可用工具与参数签名，支持分页和完整定义查询。
- **`run_code`**：在受限的异步脚本环境中串联多次只读调用（例如 `return await hub.bilibili.get_hot_search({})`），并可通过 `hub.api()` 查阅工具目录、通过 `hub.images.keep([...])` 筛选返回图片。
- **`submit_feedback`**：向维护者提交公开反馈，仅限用户明确同意后独立调用，不可在脚本内提交。

---

## 本地开发与开源说明

环境要求：**Node.js 24**。

```sh
npm ci --ignore-scripts
npm run verify-mcp-hub
npm run build
```

- 公开服务中的作品与媒体版权归原作者及源平台所有，请遵守相应服务条款。
- 问题反馈与建议可通过 [服务市场](https://mcp.isok.dev/servers) 的网页意见箱、MCP `submit_feedback` 工具或 GitHub Issues 提交。
- 涉及 AI 梗概、视频导览与语音转写等高开销能力会受到每日额度与频率保护。

---

## 开源许可与致谢

本项目主仓库采用 [AGPL-3.0-or-later](LICENSE) 开源许可，第三方组件保留各自原始许可：

- `servers/tomato-novel`：部分代码改编自 `fq-mcp`（[MIT](servers/tomato-novel/LICENSE)）；分类组件来自 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648)（[GPL-3.0](servers/tomato-novel/wasm/LICENSE-GPL-3.0.txt)），对应源码说明见 [番茄阅读文档](servers/tomato-novel/README.md)。
- `servers/bilibili`：接口选型参考 [qwerprog/bili-tools](https://github.com/qwerprog/bili-tools)（MIT）。
- 站点字体：`Bricolage Grotesque`（[SIL OFL 1.1](web/assets/files/LICENSE)）。
