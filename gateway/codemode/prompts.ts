export const HUB_INSTRUCTIONS =
  "先用 search_tools 按中英文关键词或 service 查工具（detail=true 看参数与返回结构），再用 run_code 以 hub.<service>.<tool>(args) 组合调用并显式 return。分页保持筛选并续传返回游标。run_code 内只按 code 捕获可恢复的 ToolError 处理参数或限流；MetaError 不可捕获，会终止执行并附调用回执。专名检索保留原语言，写操作先确认后果。";

export const SEARCH_TOOLS_DESCRIPTION =
  "按空格分隔的中英文关键词检索工具（词与词之间取交集，不区分大小写，连字符与下划线等价），或只传 service 浏览该服务全部工具。传 detail=true 获取参数与返回字段说明，用 next_cursor 翻页。";

export const RUN_CODE_DESCRIPTION =
  "执行异步 JavaScript 组合调用：用 hub.<service>.<tool>(args) 调工具、hub.api(...) 查签名，显式 return。限 16 次调用、60 秒，返回值不超 32 KiB。ToolError 可按 err.code 捕获处理；MetaError 不可捕获、直接终止运行。图片句柄随返回值导出，仅本次有效。";

export const SEARCH_PARAM_DESCRIPTIONS: Record<string, string> = {
  query:
    "空格分隔的检索词，全部命中才返回；检索用户专名时保留原语言，不要强行翻译。",
  service:
    "限定在某个服务内查找，取枚举中的服务标识；省略 query 即可列出该服务全部工具。",
  tool: "按精确的服务.工具 ID 或工具短名定位单个工具，已知工具名时优先用它直达。",
  limit: "本次返回的候选条数，结果较多时配合 cursor 分批浏览。",
  cursor:
    "上一页返回的 next_cursor 原样回传；翻页时保持 query、service 等筛选条件不变。",
  detail:
    "传 true 时附带工具完整 description、inputSchema 与 outputSchema；省略时只给调用签名。",
};

export const RUN_CODE_CODE_DESCRIPTION =
  "异步 JavaScript 函数体（直接写语句，勿再包外层函数），可用 hub、print/console.log 与标准内置对象，末尾显式 return。";

export const RUN_CODE_VALUE_DESCRIPTION =
  "代码通过 return 返回的 JSON 值；未写 return 或返回 undefined 时为 null。";
