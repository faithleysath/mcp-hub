# 发现与执行

## Sub-features

列工具，逐页 search_tools，用 run_code 调 ai.echo，与 /mcp/ai 短名对照。

## How to get to it (user POV)

/mcp。需要根和单挂各自的模拟授权。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature discovery-execution`。workerd 比较两条路径及错配资源响应。phase2 在独立夹具停用 files，检查直连、搜索与执行。

验收时确认根依次列出 search_tools、run_code、inspect_calls、report_andon，单挂末尾有两个平台工具，翻至末页无重漏，回显业务字段相同，停用项不可见。核对单挂初始化与发现均含平台反馈段，上游原文保留，根搜索只附业务说明。查工具故障时检查顶层提示，查反馈时保留音乐业务结果，限定音乐服务时不追加平台消歧。

在网易云单挂逐一调用伴随的六个文件工具，验证同一配额、跨资源拒绝、番茄隔离和根目录无重复。在 workerd 中按网易云音乐筛选紧凑页，遍历详情页并逐项查详情。核对听歌识曲、文字搜歌、消息与云盘工具的发现结果、关键词、读写注解、单挂解析链接、结构化页和完整响应字节数。通过根入口与单挂读取模拟私信，确认摘要脱敏且绕过缓存。

核对六档协议的调用编号、响应头、现代元数据与图片顺序。用沙箱读取调用历史，关联异常及绕路编号上报，跨入口读取应被拒绝，普通日志轮转后仍可分段查看冻结原文。

用官方 SDK 经根入口发现再执行，和单挂的 `search_books`、`get_track` 对照编号与顺序。核对读写注解、资源错配、协议错与工具错误，畸形私信页须失败，拒参零出站，写后超时只发一次且无重试头。

`npm test -- tests/unit/codemode-model` 验证 UTF-8 最长前缀、转存回滚与写入回执。可信 `noWrite` 仅撤销当次写入，尝试过写入的脚本仍不可重放。失败按 `MODEL_SEED` 复现。

## Gotchas

用 2025-11-25 原始响应量 wireBytes。ai 转正前替换只读样例。
