# 文件与公开面

## Sub-features

上传、预览、显式创建链接，在下载域请求 Range 后撤销，打开门户与详情。

## How to get to it (user POV)

/mcp/files · /servers · /account。需要模拟对象存储和下载域。

## Driving it with Vitest

`npm run verify-mcp-hub -- --feature files-public-surface`。workerd 驱动储物柜，files 检查链接与范围，assets、jsx 和客户端测试检查门户，按 Drive 补视觉证据。

验收时确认内容匹配，范围请求返回 206，撤销后不可取，门户入口可达。

检查网易云服务详情、门户状态和账号页。关闭播放后其他视图仍可用，开启后通过两入口核对模拟标记只在播放结果出现，缓存、快照和日志无标记，不签发文件链接。

## Gotchas

只用模拟文件。禁止保存链接全文。smoke.test 使用替身，不代表线上已验收。
