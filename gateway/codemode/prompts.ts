export const HUB_INSTRUCTIONS =
  "先用 search_tools 核对签名，再用 run_code 执行。专名保留原语言，翻页保持筛选条件，写入前确认用户意图和影响。";

export const SEARCH_TOOLS_DESCRIPTION =
  "按中英文关键词查找工具，或浏览指定服务的工具目录。";

export const RUN_CODE_DESCRIPTION =
  "用 hub.<service>.<tool>(args) 组合调用，hub.api(...) 可查签名，限 16 次调用、60 秒。按 err.code 处理可恢复的 ToolError，MetaError 不可捕获，会终止执行并附调用回执。";

export const SEARCH_PARAM_DESCRIPTIONS: Record<string, string> = {
  query: "空格分词，全部匹配，忽略大小写，连字符与下划线等价。",
  service: "限定服务范围。",
  tool: "精确匹配服务.工具或工具短名。",
  limit: "每页候选数。",
  cursor: "上一页的 next_cursor。",
  detail: "是否在签名之外附上完整描述和输入输出结构。",
};

export const RUN_CODE_CODE_DESCRIPTION =
  "异步 JavaScript 函数体，可用 print 或 console.log。显式 return，返回值限 32 KiB，仅导出其中引用的本次图片。";

export const RUN_CODE_VALUE_DESCRIPTION =
  "脚本结果，未返回值或结果为 undefined 时为 null。";
