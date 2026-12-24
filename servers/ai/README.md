# 模型与算法

本人通过 OAuth 或普通 MCP Key 连接 `https://mcp.isok.dev/mcp/ai`。先用 `list_models` 查看已启用能力。只提交允许由对应供应商处理的资料。

- `summarize_text` 接收 48 KiB 以内文本或 12 万字以内的私人文本文件。可选 concise、structured、narrative（剧情梗概）。
- `describe_image` 识别 4 MiB 内 JPEG、PNG 或 WebP，可传 file_id 或当前 Code Mode 运行中的 media_handle。
- `transcribe_audio` 按 60 秒以内的窗口将音频送交 ElevenLabs，使用 next_offset_sec 续读。
- `extract_frames` 定点抽帧，`inspect_video` 返回变化峰值与联系表。默认内联图片，delivery 可开启保存或描述。
- `embed_texts` 每次处理 1–32 条文本；`rerank_texts` 对 1–50 篇文档排序。
