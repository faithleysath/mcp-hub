# 业务读写与持久化

## Sub-features

读取目录、跨批取章并归档，再查询书库和写入回执。

## How to get to it (user POV)

/mcp/tomato-novel。需要模拟书目、隔离 D1 与私有桶。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature business-persistence`。tomato-handlers、library、capabilities 和 upstream-contract 覆盖读写、持久化及上游边界，d1 用限参夹具跨批读取。

验收时确认结果有序，断连后核对写入，隔库哨兵不变。

在 /mcp/netease-music 模拟两千首歌单过滤、缓存迟到回填、双实例锁、写前快照失败、外部编辑拒撤、批删确认和写后超时。核对三个库的哨兵和定时清理独立执行。

## Gotchas

写入未确认先查状态，禁止重放真实写入。核对哨兵只记录是否一致。
