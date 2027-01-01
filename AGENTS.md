# MCP Hub · 站长单人公网自用网关

## 安全与授权边界

- 仅认 GitHub 不可变数字 ID `OWNER_GITHUB_ID`。禁止匿名调用 MCP 或访问私有数据。MCP 只接受目标资源的 OAuth 令牌，单挂 `inspect_calls` 和 `report_andon` 按资源锁定端点。
- `/api/me` 仅限本人会话，写操作校验同源 Origin 和 CSRF 令牌。永久私库不得公开，业务文件只传 `file_id`，不自动签发公网链接。
- 凭证只用平台 Secret。不读 `.env`，不泄露、记录或提交机密、私有签名与个人数据，不建生产测试 Issue。临时脚本和脱敏证据放 `/tmp`。
- 仅授权主 D1 私有日志可保留排障所需业务原文，剔除上传预签 URL 和下载短链 token。凭证、Cookie、Vault 和未鉴权请求不落库，业务原文不进报告、公开页面或仓库。
- 站长预授权第一方 `report_andon` 自动记录本人私有工具问题，每个问题只报一次并告知编号。遵守本轮只读、禁报和宿主审批要求，预授权不含业务写入。
- 提交、推送、合并、发布、线上迁移、线上资源或 Secret 变更须站长明确批准。跨模块重构、新增 Secret 或更改服务 `kind` 先说明影响并获批。未经明确要求不改 `/account` 接线花园结构与视觉。
- 禁改已执行的 D1 迁移，禁删改 DO 迁移历史，包括已删除类。推送 `main` 可自动发布，不改域名，不开 `workers_dev` 或 `preview_urls`。
- 禁止绕过检查和审稿。门禁误杀时停下，报告合法正例和必须拦截的反例。经站长批准后独立修订裁判，双侧验证、群星独审并生效后再续业务。

## 真相源

服务及文件能力见 `shared/services.ts`，平台工具见 `shared/platform-tools.ts`，装配见 `gateway/adapters/index.ts`，日志与安灯见 `gateway/observability/`，资源与迁移见 `gateway/wrangler.jsonc`。涉及第三方协议的服务，上游溯源与变更雷达放 `servers/<service>/protocol/SOURCES.md`，运行时消费暗坑放 `servers/<service>/protocol/QUIRKS.md`；临时排查报告放 `/tmp`，`.local/` 仅留本机测试会话（不提交）。

## 交付约定

- 保留认证防滥用与源站保护，不引入多用户计费、额度池、用户限流或网关成本熔断。
- 保持 MCP、HTTP、OAuth 兼容。内部改名一次迁完，外部兼容须说明消费者、损失与退出条件。上游异常只在适配层处理。持久化变更须证明旧缓存安全失效、永久数据可恢复。
- 单挂文件能力复用 files 实现、配额与安全检查，验证未声明服务与跨资源隔离，根入口不重复挂载。README 只写用户功能与接入，不披露内部运维细节。

## 验证

按 `.agents/skills/verify-mcp-hub/SKILL.md` 选测、实驱和核对发布条件。按基线 `scripts/gate-policy.mjs` 分开提交、推送 CORE 和 NORMAL。
终验执行 `npm run verify-mcp-hub`、`git diff --check`、`gitleaks dir --redact .`、`gitleaks git --redact --log-opts=--all`。本地通过不授予发布权限。
