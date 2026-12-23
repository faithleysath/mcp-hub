---
name: verify-mcp-hub
description: MCP Hub 改动后的增量验证、全量验收与 Ego Lite 门户自检。
---
在仓库根目录查看 git diff --name-only HEAD、git diff --name-only main...HEAD 和 git ls-files --others --exclude-standard，按同目录 feature-map.json 的路径正则取命令并集。首次运行 npm ci --ignore-scripts。命中多个模块或未匹配时，提交前统一执行 npm run verify-mcp-hub；不部署。再执行 gitleaks dir --redact 和 gitleaks git --redact --log-opts=--all。
涉及 web 或健康状态时，npm run build 后使用本地 Miniflare 与模拟 D1、Access JWT/JWKS、服务绑定，不读生产数据。启动 ego-browser skill，按其说明通过 CDP 设置 1440×900、375×812。检查 /、/servers、/servers/bilibili、/account、/admin，等待页面数据与字体，检查横向溢出、异常、CSP 和个人端点纯 URL，双视口截图与运行记录保留在 /tmp/mcp-hub-portal-evidence/。核对市场双语检索、74 个 service.tool、旧端点失效提示及按服务分组的价格覆盖保存；反馈只用 mock，不创建真实 Issue。登录与管理验证不可放宽线上鉴权。
