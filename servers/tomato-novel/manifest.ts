import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "这里可以搜索和阅读番茄小说，参与社区讨论，并管理个人书架和本地书库。搜书结果中的 book_id 和目录中的 item_id 都是长编号，请按原样传递数字字符串，以免转成数字后丢失精度。要定位某一段，请读取 get_chapter 返回的 idx。写段评或标注时，把它填入 para_index，同步阅读进度时则填入 paragraph_id。翻页时保持原有筛选条件不变，把 next_offset 填入 offset，或把 next_cursor 填入 cursor，直到对应的值为 null。归档正文和快照会长期保留。即使要求刷新，上游请求失败时也可能返回旧数据，请根据 freshness 提醒用户数据是否滞后。使用书架、阅读进度、远端标注或发帖功能前需要连接番茄账号。账号未连接或凭证失效时，请把 get_library_status 返回的 connect_url 发给用户。";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
