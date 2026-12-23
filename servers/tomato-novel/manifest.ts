import { digestTool, digestsTool } from "../../shared/tools";
import { API_GUIDE, tools } from "./tools";
export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "1.0.0" };
export const instructions = [
  API_GUIDE,
  "tomato-novel 提供番茄小说 / 短剧 / 漫剧 / 漫画 / 听书的只读工具集：覆盖作品与书内全文搜索、大纲目录与锚点精读、AI 章节梗概、真实口碑（书评/章评正文/划线名场面/书圈）、角色卡、同类推荐以及多媒体评论与时间轴。",
  "典型流程：search_works / search_characters 找书找人 → get_book_detail / get_series_detail 看详情 → get_book_directory（支持 outline 大纲、desc 倒序与精准定位）或 search_in_book 定位章节 → get_chapter_content（支持 anchor 锚点精读与 with_nav 导航）/ get_chapter_digests（AI 速读）/ get_book_quotes / get_chapter_comments / get_book_circle。",
  "所有接口只读；作品 ID、章节 item_id、series_id 都从工具返回中取，不要凭猜测填写。分页时按返回的 next_offset / next_cursor 续页；每个成功响应均附带轻量 freshness 缓存新鲜度元数据。",
  "内容来自上游第三方，仅供参考与个人合法阅读使用。",
].join("\n");
export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools: [...tools, digestTool, digestsTool],
} as const;
