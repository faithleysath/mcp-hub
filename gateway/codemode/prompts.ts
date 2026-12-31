export const HUB_INSTRUCTIONS =
  "先用 search_tools 核对用法，再用 run_code 执行。搜索人名或作品名时，请沿用用户的原文，以免翻译后找不到。翻页时保持筛选条件不变，写入前先向用户确认操作及其影响。用 call_meta 中的编号查阅 inspect_calls，遇到阻碍可用 report_andon 记录。脚本中可用 hub.calls()、hub.trace_id 和 hub.inspect_calls()、hub.report_andon()。";

export const SEARCH_TOOLS_DESCRIPTION =
  "用中英文关键词查找工具，或按服务浏览目录。结果会附上本页涉及的服务说明。";

export const RUN_CODE_DESCRIPTION =
  "用 hub.api(服务名) 查用法，以 await hub.<service>.<tool>(args) 调用，服务名中的连字符可写成下划线。每次运行限 32 次工具调用、120 秒，写前确认。按 err.code 处理 ToolError，failed_calls.seq 从 1 计。MetaError 终止执行并附调用回执。";

export const SEARCH_PARAM_DESCRIPTIONS: Record<string, string> = {
  query:
    "用空格分隔关键词，结果须匹配所有词。搜索忽略大小写，连字符与下划线等价。",
  service: "只在该服务内搜索，不填关键词即可浏览全部工具。",
  tool: "已知工具名时，填写完整的“服务.工具”或工具短名。",
  limit: "每页显示的工具数。",
  cursor: "翻页时填写上一页返回的 next_cursor。",
  detail:
    "默认浏览调用签名。开启后查看调用路径、工具说明、参数约束、返回类型和读写提示。",
};

export const RUN_CODE_CODE_DESCRIPTION =
  "异步 JS 函数体。输出限 32 KiB，超限时可自动转存并返回 overflow。返回本次图片文件对象可附图，最多 8 张、共 2 MiB。";

export const RUN_CODE_VALUE_DESCRIPTION =
  "脚本返回的结果。没有返回值或结果为 undefined 时为 null。";
