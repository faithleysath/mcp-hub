import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "可搜索和阅读番茄小说、参与讨论、管理书架与书库。写操作前须向用户确认具体目标与影响。请原样传递 book_id 和 item_id 的数字字符串，避免精度丢失。要定位某一段，请读取 get_chapter 返回的 idx。写段评或标注时，把它填入 para_index，同步阅读进度时则填入 paragraph_id。翻页保持筛选条件。优先将 next_cursor 填入 cursor，无游标时将 next_offset 填入 offset，两者都为空时结束。归档正文和快照会长期保留。顶层 stale 表示数据过期，degraded 表示结果降级，可能为空或沿用旧副本。书架、进度、消息、远端标注或发帖等账号功能需连接番茄账号。账号未连接或凭证失效时，请把 get_library_status 返回的 account.connect_url 发给用户，等候重连。";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
