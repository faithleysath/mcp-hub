export const HUB_INSTRUCTIONS =
  "这里可以查找不同服务的工具，并把它们组合起来完成任务。先用 search_tools 核对用法，再用 run_code 执行。搜索人名或作品名时，请沿用用户的原文，以免翻译后找不到。翻页时保持筛选条件不变，写入前先向用户确认操作及其影响。";

export const SEARCH_TOOLS_DESCRIPTION =
  "用中英文关键词查找工具，或按服务浏览目录。结果会附上本页涉及的服务说明。";

export const RUN_CODE_DESCRIPTION =
  "用 hub.api(服务名) 查用法，执行 await hub.<service>.<tool>(args)。限 16 次工具调用、60 秒。写入前请用户确认。有已确认失败的调用时，结果附 failed_calls，seq 为从 1 开始的原调用序号。按 err.code 处理 ToolError。MetaError 不可捕获，终止执行并附调用记录。";

export const SEARCH_PARAM_DESCRIPTIONS: Record<string, string> = {
  query:
    "用空格分隔关键词，结果须匹配所有词。搜索忽略大小写，连字符与下划线等价。",
  service: "只在该服务内搜索，不填关键词即可浏览全部工具。",
  tool: "已知工具名时，填写完整的“服务.工具”或工具短名。",
  limit: "每页显示的工具数。",
  cursor: "翻页时填写上一页返回的 next_cursor。",
  detail: "开启后，除签名外还会返回工具说明、输入输出结构和读写等行为提示。",
};

export const RUN_CODE_CODE_DESCRIPTION =
  "写异步 JS 函数体，用 return 返回结果（限 32 KiB）。返回本次生成或预览的图片文件对象，按文件编号去重附图（8 张、共 2 MiB）。";

export const RUN_CODE_VALUE_DESCRIPTION =
  "脚本返回的结果。没有返回值或结果为 undefined 时为 null。";
