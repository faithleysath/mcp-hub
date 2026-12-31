# 临时储物柜

通过 OAuth 接入 `https://mcp.isok.dev/mcp/files`。文件默认保留 72 小时，可设置 60 秒至 30 天。单文件最多 100 MiB，总计 10 GiB、2000 个槽位。使用 `file_id` 在工具和对话之间传递文件。文件编号以 `f_` 开头，短链编号以 `l_` 开头，后面均为 12 位小写字母或数字。

用 `list_files(state="pending")` 找回有效直传预留的 `file_id` 和上传期限，`get_file` 可查看元数据。放弃上传时用 `delete_files` 清理，签名窗口结束前仍保留占用。`put_file` 和 `complete_upload` 仅在明确要求时一并签链，持链即可下载。

## 保存与上传

- `fetch_file` 仅从用户授权的公开 HTTPS 地址拉取文件，最多 50 MiB、两路并发，最多跟随三次跳转。仅需 `url`，可指定 `name`、`mime_type` 和 `ttl_sec`。显式 `name` 优先，否则读取响应头 `Content-Disposition` 的 UTF-8 `filename*` 或 `filename`。缺失、损坏或不安全时使用中性名称。远端文件名不影响媒体类型，也不会从网址取名。返回文件对象和新鲜度信息，预览用 `get_file`，分享用 `create_link`。写入结果未确认时先查 `list_files`，避免重复入库。
- `put_file` 直接保存 UTF-8 文本（最多 64 KiB）或 base64 内容（解码后最多 48 KiB）。可一并签发下载短链。
- 大文件先用 `create_upload` 提交文件名、媒体类型和精确字节数。按 `upload.method` 和全部 `upload.headers` 直传原始文件，地址最长有效 15 分钟。成功后用同一个 `file_id` 调用 `complete_upload`。重复确认不会再签发短链。

例如，在 Bash 中将工具返回的结构化结果通过标准输入交给以下函数。请勿记录上传地址或开启命令跟踪。

```bash
upload_file() {
  local file="$1" request header
  local -a headers=()
  request=$(jq -ce '.upload') || return 1
  while IFS= read -r header; do
    headers+=(-H "$header")
  done < <(jq -r '.headers[] | .name + ": " + .value' <<<"$request")
  curl -fsS -X "$(jq -r .method <<<"$request")" "${headers[@]}" \
    --upload-file "$file" "$(jq -r .url <<<"$request")"
}
```

## 查阅和更新

- `get_status` 显示容量、槽位、按来源统计的占用及直传可用性。`list_files` 按文件名、来源或类别筛选，使用 `next_cursor` 翻页。已入库文件的 `etag` 可用于比较内容版本。
- `get_file` 默认查看详情与短链摘要。用 `mode="text"` 分页读取文本、代码、配置或 SVG 源码，按 `next_offset` 续读。用 `mode="image"` 预览 JPEG、PNG、WebP 或 GIF，单图最多 2 MiB。
- 在 `run_code` 中返回本次生成或显式预览的图片文件对象。直连与聚合入口均按文件编号去重，单次最多附带 8 张、共 2 MiB。`content_index` 指向响应中对应的图片块，首图为 1。
- `update_file` 支持改名、改媒体类型、续期及追加文本。续期最晚到创建后 30 天，已有短链不会延期。单次追加最多 64 KiB，追加后最多 1 MiB。并发冲突时先重新读取文件，再决定是否追加。
- 确认范围后用 `delete_files` 一次删除 1 至 20 个文件，关联短链立即失效。

## 下载与撤销

`list_links` 分页查看所有文件的有效分享摘要，不含下载地址。`create_link` 只在签发时显示完整地址，默认有效 15 分钟、最长 24 小时且不超过文件寿命。持有链接即可下载，请勿写入日志。用 `revoke_link` 按 `link_id` 撤销单条，或按 `file_id` 撤销全部。

下载支持 Range 和 ETag。续传时可用 `If-Range` 携带原 ETag，文件变化后会返回完整内容。遇到 HTTP 429 请按 `Retry-After` 等待 60 秒。
