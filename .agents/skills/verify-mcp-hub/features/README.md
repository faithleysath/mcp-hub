# 用户旅程

|旅程|入口|前置|
|---|---|---|
|[发现与执行](discovery-execution.md)|/mcp|根和单挂各自的模拟授权|
|[授权与撤销](auth-revocation.md)|/authorize → /account|模拟 owner、客户端与 PKCE|
|[连接应用账号](app-account-connect.md)|/servers/tomato-novel · /servers/netease-music|本人会话、模拟扫码与 Cookie 上游|
|[业务读写与持久化](business-persistence.md)|/mcp/tomato-novel · /mcp/netease-music|模拟书目与歌单、隔离 D1 与私有桶|
|[文件与公开面](files-public-surface.md)|/mcp/files · /servers · /account|模拟对象存储和下载域|
