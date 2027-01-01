# 业务读写与持久化

## Sub-features

番茄书架、目录、摘要、归档与设备恢复，网易云歌单、识曲与账号换绑，以及两服务共用的调用观测、交付回执和安灯冻结。

## How to get to it (user POV)

从 `/mcp/tomato-novel` 和 `/mcp/netease-music` 调用业务工具，从根或对应单挂用 `inspect_calls` 续读调用、`report_andon` 关联异常。只用合成数据、模拟上游、隔离 D1、DO 与私有桶。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature business-persistence`。tomato-handlers、library、capabilities 和 upstream-contract 覆盖读写、持久化及上游边界，d1 用限参夹具跨批读取。

单独复现成本用 `npm test -- tests/integration/tomato-scale tests/integration/netease-workerd -t "scale " --reporter=verbose`。固定种子见 `tests/support/scale.ts`。番茄用 454 本、69 个时间桶翻两轮，按时间降序、同时间按字符串 ID 升序核对。对 500、1,000、2,000 章分别在空库冷同步，再错开发布、存储和进度编号，跨书移走一章，逐页核对目录与冷暖摘要。网易云对同一热歌单比较关键词和无关键词完整翻页。按页、全程和规模核对 Miniflare 的读写行数，造数、计划与证据查询不计入。冷同步、深翻累计读和暖筛选是现状上限，不保证线性。

用 `npm test -- tests/unit/tomato-do-model tests/unit/tomato-cache-epoch-model tests/unit/netease-cache-epoch-model` 先跑必达交错，再验证种子序列。检查设备恢复与冷却截止、续钥晚到、换绑隔离、空书架保护、摘要失效、章节移书分页、单飞取消、网易云迟到回填与撤销快照。失败时按输出设置 `MODEL_SEED` 复现并核对缩减动作。

用 `npm test -- tests/unit/openapi-export tests/unit/fixture-hygiene tests/unit/alt-tooling` 核对番茄与网易云共 224 个注册编号。Index 中的 `unresolved` 单列，仅对已映射端点核对 OpenAPI、分域合成样本、拒码和解析器回放。按变体区分实采和静态证据。Tier-1 运行时契约限 20 条，离线夹具与校验器不得进入 Worker。按注册表检查未映射的认证编号，确认 123 缺数组不能清架、086 末页没有续页。禁止使用真实会话。

`npm test -- tests/unit/andon` 在迁移后合成私库写入调用记录，再以 `query_only` 查询 friction。回退成功仍须保留主路漂移，正常翻页与业务拒码不报漂移。核对冷注册、溢出放弃、父子去重和累计成本。

`tomato-do` 以可推进时钟检查重启恢复、110001 续钥拒绝和备用槽，保留真实调度哨兵。核对热镜像刷新失败、负缓存、换绑后迟到写入及版本变更失效。目录、摘要、发现、音乐卡片和 Code Mode 内联或转存均按 UTF-8 字节验收。断连后核对写入，隔库哨兵不变。

在 /mcp/netease-music 用 put_file 暂存测试录音，调用 recognize_track。核对 workerd 静态加载 MP3 解码器、WAV 选段与真实频谱峰、M4A 的 AAC 帧截取、手选引擎及拒绝不兼容组合。解包模拟上游请求，核对无 Cookie、签名路径、压缩、每次独立查询编号及无外链。检查超限、过短与无匹配响应。

在 /mcp/netease-music 模拟两千首歌单过滤、缓存迟到回填、双实例锁、写前快照失败、外部编辑拒撤、批删确认和写后超时。用模拟数据检查六种消息视图的分页、脱敏与零缓存，核对云盘匹配和取消、删除确认及上限、本人私密歌单公开确认与缓存失效。模拟私密建单、红心归属和日推负反馈。仅用夹具从储物柜读取图片和音频，核对封面归属、头像与上传确认、上传失败中止、无自动外链和单集点赞风控拒绝后不重放。核对三个库的哨兵和定时清理独立执行。

用 `tests/unit/d1-observability.test.ts` 检查主库配额轮转、安灯证据冻结和端点隔离。用 workerd 夹具分别调用根入口与单挂，核对授权前拒绝不落库、父子链路与压缩字节计数，删除普通调用后用本人会话从 `/api/me/andon/:id` 续读冻结分段。通过 `/api/me/logs/:id` 核对客户端信息和 `discovery` 分段。MCP `inspect_calls` 仅查调用摘要、详情与 `sections` 列出的原文，拒绝安灯、指纹筛选和 `discovery`。核对写入成功与交付失败可并存、同指纹复发、五分钟同锚点去重、转存文件续期十四天。用合成业务网址与两类签发凭证对照读取原文。

## Gotchas

写入未确认先查状态，禁止重放真实写入。核对哨兵只记录是否一致。
