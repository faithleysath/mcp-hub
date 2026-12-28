# 网易云音乐

网易云音乐目前是占位服务，仅提供 echo 工具测试连通性。音乐查询等功能将在服务重写后接入。

按[接入说明](../../README.md#快速接入)授权后，直连 `https://mcp.isok.dev/mcp/netease-music`，调用 `echo` 并传入 `{"message":"ping"}`。返回的 `echo` 为原文 `ping`，`service` 为 `netease-music`，`freshness` 记录本次响应的新鲜度。

通过聚合入口的 `run_code` 测试时，可使用以下代码。

```js
return await hub.netease_music.echo({ message: "ping" });
```
