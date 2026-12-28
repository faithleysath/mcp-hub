import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "book_id、item_id 用十进制字符串传递，勿转成数字；取自 search_books、get_book、get_directory，分享链接先用 get_book 解析。单书实时搜正文用 search_book_text；查已归档正文、章节标题或笔记用离线的 search_library。段落锚点统一取 get_chapter 返回的 idx：段评传 list_community、post_community 的 para_index，本地笔记传 put_mark 的 para_index，同步进度传 put_progress 的 paragraph_id（带 book_id、item_id）。归档正文与快照永久保存、不随时间过期，只有显式清理才删正文；结合 freshness、source 与 stale、degraded 说明数据新旧，上游失败降级时告知可能滞后，确需强刷再传 force_refresh。书架、进度、远端标注与发帖需连接番茄账号；未连接或凭证失效时调 get_library_status 取 connect_url 给用户。put_mark 纯本地、不动远端；post_community 绝不自动重试，超时或中断先查 list_community 防重发。翻页把 next_offset 传回 offset、next_cursor 传回 cursor，保持筛选不变直到为 null。整书归档用 manage_library，进度查 get_library_status。";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
