import { digestTool, digestsTool } from "../../shared/tools";
import { API_GUIDE, tools } from "./tools";
export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel-mcp", version: "1.0.0" };
export const instructions = [
  API_GUIDE,
  "tomato-novel-mcp 把开源项目 novel-sound（什锦铺）的只读 HTTP 接口包装成 MCP 工具：可搜索番茄小说 / 短剧 / 漫剧 / 漫画 / 听书，获取详情、目录、正文、榜单、字幕与评论。",
  "典型流程：search_works 搜索 → get_book_detail / get_series_detail 看详情 → get_book_directory 拿章节 item_id → get_chapter_content（小说）或 get_manga_images（漫画）或 get_audio_source + get_chapter_timeline（听书）。",
  "所有接口只读；作品 ID、章节 item_id、series_id 都从工具返回中取，不要凭猜测填写。分页时把返回的 next_offset 作为下一次的 offset；get_homepage 还需原样回传 session_id / cell_id。",
  "内容来自上游第三方，仅供参考与个人合法阅读使用。",
].join("\n");
export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools: [...tools, digestTool, digestsTool],
} as const;
