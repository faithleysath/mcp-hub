# 发现与执行

## Sub-features

列工具，逐页 search_tools，用 run_code 调 ai.echo，与 /mcp/ai 短名对照。

## How to get to it (user POV)

/mcp。需要根和单挂各自的模拟授权。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature discovery-execution`。workerd 比较两条路径及错配资源响应。phase2 在独立夹具停用 files，检查直连、搜索与执行。

验收时确认根只列 search_tools 和 run_code，翻至末页无重漏，回显相同，停用项不可见。

## Gotchas

用 2025-11-25 原始响应量 wireBytes。ai 转正前替换只读样例。
