import { digestTool, digestsTool } from "../../shared/tools";
import { API_GUIDE, tools } from "./tools";
export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "1.0.0" };
export const instructions = [
  "番茄小说/短剧/漫剧/漫画/听书只读工具集；内容源自第三方，仅供个人合法阅读。",
  "规则：所有 ID（book_id/item_id/series_id/author_id/vid/comment_id）均取自工具返回，长 ID 传字符串勿猜测；分页原样回传 next_offset 或 next_cursor（有 session_id/cell_id 时一并回传）；成功响应均附带 freshness 缓存元数据；" +
    API_GUIDE,
  "典型流程：search_works/search_characters → get_book_detail/get_series_detail → get_book_directory/search_in_book → get_chapter_content/get_chapter_digests/评论与划线。",
].join("\n");
export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools: [...tools, digestTool, digestsTool],
} as const;
