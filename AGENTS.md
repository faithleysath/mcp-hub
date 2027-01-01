# MCP Hub · 单人 MCP 网关

## 1. 安全与授权边界

- 仅认 GitHub 不可变数字 ID `OWNER_GITHUB_ID`。禁止匿名调用 MCP 或访问私有数据，MCP 只接受目标资源的 OAuth 令牌。`/api/me` 仅限本人会话，写操作校验同源 Origin 和 CSRF 令牌。永久私库不得公开。
- 凭证只用平台 Secret。不读 `.env`，不泄露、记录或提交机密、私有签名与个人数据，不建生产测试 Issue。临时脚本与脱敏证据放 `/tmp`。
- 受权主 D1 私有调用日志仅保留业务排障所需原文并剔除上传预签 URL 与下载短链 token；凭证、Cookie、Vault 及未鉴权请求不落库，原始业务内容不进验证报告、公开页面或仓库。单挂平台伴随工具 `inspect_calls` 与 `report_andon` 须按 OAuth 资源锁定端点。
- 禁止绕过检查和审稿。禁止改写已执行的 D1 迁移或删改 DO 迁移历史，已删除类的历史也要保留。
- 门禁误杀时停下，报告合法正例和必须继续拦截的反例。经本人批准后独立修订裁判，双侧验证并由群星独审，生效后再续业务。
- 提交、推送、合并、发布、线上迁移、线上资源或 Secret 变更均须明确批准。推送 `main` 自动发布。发布不改域名，不开 `workers_dev` 或 `preview_urls`。
- 跨模块重构、新增 Secret 或更改服务 `kind` 须先说明影响并获批。未经明确要求不改 `/account` 接线花园的结构与视觉。

## 2. 真相源

`mcp-hub` 的上游协议调研与排查报告统一存放在根目录的 .local 目录下，不提交入库。

服务清单见 `shared/services.ts`，平台伴随工具见 `shared/platform-tools.ts`，装配见 `gateway/adapters/index.ts`，可观测日志与安灯见 `gateway/observability/`，资源与迁移见 `gateway/wrangler.jsonc`。

## 3. 产品与契约

- 本站是仅站长一人使用的公网自用站。所有交互与私有工具均面向站长本人设计，禁止套用第三方多用户 SaaS 的流程增设限制。保留认证防滥用与源站保护，不引入多用户计费、额度池、钱包、预扣、定价表、用户限流或网关成本熔断。
- 站长已预授权第一方工具 `report_andon` 在遇到工具问题时自动记录本人私有安灯，无需逐次询问。每个问题只报一次并告知编号，遵守本轮只读、禁报要求和宿主审批。预授权不涵盖业务写入。
- 保持 MCP、HTTP、OAuth 标准兼容。内部改名一次迁完，不留别名、双注册、双读缓存或废弃资产。其他兼容须举证外部消费者、不可接受的损失与退出条件。上游异常参数只在适配层处理。
- 改变持久化表示须证明旧缓存安全失效、永久数据可恢复。
- 根与服务 README 只写用户功能与接入，不写本机路径、个人运维仓、VPS、内部绑定名或缓存版本。
- 业务服务在 `shared/services.ts` 声明 `fileIO` 后，单挂须自动且仅伴随 `put_file`、`fetch_file`、`create_upload`、`complete_upload`、`get_file`、`create_link`，根入口禁止重复挂载。
- 业务工具的文件输入输出只传 `file_id`，禁止自动签发公网链接。须复用 files 实现、配额与安全检查，并验证未声明服务和跨资源令牌隔离。

## 4. 验证

按 `.agents/skills/verify-mcp-hub/SKILL.md` 选测、实驱与核对发布条件。终验执行 `npm run verify-mcp-hub`、`git diff --check`、`gitleaks dir --redact .` 和 `gitleaks git --redact --log-opts=--all`。本地通过不授予发布权限。
