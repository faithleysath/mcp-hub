# 授权与撤销

## Sub-features

模拟 GitHub 登录并同意目标资源，分别调用同资源与异资源，再在账号页撤销。

## How to get to it (user POV)

/authorize → /account。需要模拟 owner、客户端与 PKCE。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature auth-revocation`。identity 和 oauth 走登录与授权重定向，检查授权矩阵、账号撤销和 /revoke。

验收时确认同资源成功，异资源及撤销后均拒绝。

## Gotchas

workerd 预置授权不能证明真实换码。保留 oauth 集成测试。
