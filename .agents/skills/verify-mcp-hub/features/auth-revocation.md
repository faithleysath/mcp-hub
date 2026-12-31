# 授权与撤销

## Sub-features

模拟 GitHub 登录并同意目标资源，分别调用同资源与异资源，再在账号页撤销。

## How to get to it (user POV)

/authorize → /account。需要模拟 owner、客户端与 PKCE。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature auth-revocation`。identity 和 oauth 走登录与授权重定向，检查授权矩阵、账号撤销和 /revoke。

验收时确认同资源成功，异资源及撤销后均拒绝。

从旧主库升级后检查用量及授权记录，交叉使用根与网易云单挂令牌应拒绝，撤销后原授权不可用。

用本人会话读取日志与安灯，验证结单和重开要求同源与 CSRF。核对外部单挂重名拒绝、末尾回执和端点隔离。对应夹具为 `tests/integration/oauth-upstreams.test.ts`，覆盖 `/api/me/logs`、`/api/me/andon` 及各自的详情路径。

## Gotchas

workerd 预置授权不能证明真实换码。保留 oauth 集成测试。
