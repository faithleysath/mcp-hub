import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "番茄小说检索、阅读、讨论与书架书库管理。业务写入前与用户确认目标和影响。book_id 和 item_id 原样传数字字符串。段落用 get_chapter 的 idx，段评或标注填 para_index，进度填 paragraph_id。翻页保持筛选，先用 next_cursor→cursor，否则 next_offset→offset，都空则结束。归档正文与快照长期保留。stale 表示过期，degraded 表示降级，可能为空或沿用旧副本。书架、进度、消息、远端标注、发帖需番茄账号。账号未连接或凭证失效时，把 get_library_status 返回的 account.connect_url 发给用户，等待重连。";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
