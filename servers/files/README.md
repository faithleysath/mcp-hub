# 临时储物柜

本人通过 OAuth 或普通 MCP Key 连接 `https://mcp.isok.dev/mcp/files`。文件默认保留 72 小时，可设置 60 秒至 30 天。单文件最多 100 MiB，总计最多 10 GiB、2000 个文件。

- `put_file` 保存 48 KiB 内 UTF-8 文本、32 KiB 内二进制（base64），或在 Code Mode 中传入当前运行的图片句柄。
- 大文件用 `create_upload` 预留容量，5 分钟内向返回地址 PUT 原始字节，按申请值发送 Content-Type、Content-Length 和 If-None-Match: *，再用 `complete_upload` 确认。
- `list_files` 分页查找，`get_file` 查看元数据、文本或图片。`extend_file` 从现在重新计时，超过创建后 30 天会报错，`delete_file` 删除文件并让链接失效。
- `create_link` 只在创建时显示下载地址，默认 15 分钟、最长 24 小时且不超过文件寿命。持有链接即可下载。`revoke_link` 用 link_id 撤销单条，或用 file_id 撤销全部。
