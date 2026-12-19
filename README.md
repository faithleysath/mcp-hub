# MCP Hub

[服务目录](https://mcp.isok.dev/) · [健康检查](https://mcp.isok.dev/health) · [番茄阅读 MCP](https://mcp.isok.dev/mcp/tomato-novel)

公开只读 MCP 网关。打开目录，选择 Claude Code、Cursor、Codex 或 curl，复制对应配置。作品版权属于原作者与平台，请遵守上游服务条款。

```sh
npm ci --ignore-scripts
npm run typecheck && npm test && npm run build && npm run dry
npx wrangler dev -c apps/gateway/wrangler.jsonc -c servers/tomato-novel/wrangler.jsonc --local
```

使用 Node.js 24。入口为 `catalog/index.ts`：每个条目声明唯一 slug、工具、标签、全局限速档位和 service 绑定或 inline 实现。新服务须实现内部 GET /health、POST /mcp，在 Worker 配置中声明相应绑定，并同步冒烟测试。静态页由 src/ 构建，不包含后台。网关只接受单条 JSON-RPC POST（64 KiB）；每个 IP 每分钟 600 次、每 10 秒 120 次，按边缘位置近似计数。tomato-novel-mcp 单实例串行运行，最多排队 8 个，含排队总预算 27 秒，上游响应上限 4 MiB。

## 发布与运营

main 通过 CI 验证后依次发布 tomato-novel-mcp、mcp-hub，并校验线上握手和工具清单。自定义域名独立管理，不在应用部署中改写。两个 Worker 禁用 workers.dev 与预览 URL。网关通过 Service Binding 调用后端。后台 /admin 需要 Cloudflare Access 和 Worker JWT 双重校验。Worker Secret：ACCESS_ALLOWED_EMAIL、ACCESS_ISSUER、ACCESS_AUD、IP_SALT；未配置鉴权时拒绝访问。统计写入 Workers Analytics Engine，仅记录受控维度、时延、字节数和按日变化的短哈希，使用 Analytics SQL binding 查询。不要提交任何运行时凭据或个人身份信息。

## 来源与许可

组合发行遵循 [GPL-3.0](LICENSE)。servers/tomato-novel 的 TypeScript 改自 fq-mcp，保留其 [MIT 声明](servers/tomato-novel/LICENSE)。WASM 采用 [novel-sound PR #648](https://github.com/ch6vip/novel-sound/pull/648) 的 fanqie-category 1.0.34，保留 [GPL-3.0 原文](servers/tomato-novel/src/wasm/LICENSE-GPL-3.0.txt)。

[对应 Rust 源码与构建文件](https://github.com/ch6vip/novel-sound/tree/7731950e7b6ee40cf826bc64cacef9c33dbf789e/Plugin/fanqie-category)：在 novel_profile.rs 的 query 方法开头加入 `if self == Self::Fanqie { return raw.to_owned(); }`，使搜索分页及分类参数保持原样。在插件目录运行：

```sh
rustup target add wasm32-wasip1
cargo build --locked --release --target wasm32-wasip1 --no-default-features --features novel-wasm-fanqie-json --lib
```

将 target/wasm32-wasip1/release/fqapi_core.wasm 放入 servers/tomato-novel/src/wasm/。
