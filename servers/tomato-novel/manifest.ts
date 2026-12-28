import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "书号 book_id 和章节号 item_id 保留十进制原串，分别从搜书结果和目录获取。段落定位用 get_chapter 的 idx，段评与标注填 para_index，进度填 paragraph_id。翻页把 next_offset 或 next_cursor 传给对应的 offset 或 cursor，遇 null 停止。归档和快照长期保留。按 freshness 判断时效，降级时提示可能滞后，强刷失败也可能返回旧数据。书架、进度、远端标注和发帖需连接番茄账号，失效或未连接时将 get_library_status 的 connect_url 提供给用户。";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
