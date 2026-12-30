# 连接应用账号

## Sub-features

从 #open-account 打开 #manage，模拟扫码、验活后解绑。

## How to get to it (user POV)

/servers/tomato-novel。需要本人会话、模拟扫码上游。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature app-account-connect`。app-account-page 核对入口，web/client 检查关闭和轮询，tomato-accounts 驱动 HTTP，app-provider 核对两服务隔离。

验收时确认解绑后迟到响应不复活，另一服务仍可用。

在 /servers/netease-music 用桌面和窄屏打开弹窗并检查键盘焦点。用模拟本人会话检查错会话、同源、扫码等待、确认、过期、失败、关闭和替代。验证 Cookie 失败保留连接，换绑与解绑隔离迟到响应。

## Gotchas

分段验证不证明浏览器已扫码。无会话或 provider 时记录缺前置。
