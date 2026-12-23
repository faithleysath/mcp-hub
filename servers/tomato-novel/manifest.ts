import { digestTool, digestsTool } from "../../shared/tools";
import { API_GUIDE, tools } from "./tools";
export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "1.0.0" };
export const instructions = [
  "Read-only Fanqie fiction, manga, short dramas, motion comics and audiobooks for lawful personal use. Use string IDs from search_works or resolve_link, then get_book_directory and get_chapter_content.",
  "Reuse next_offset or next_cursor with session_id and cell_id where present. At 48 KiB results may be trimmed: if has_more=true but next_cursor=null, retry with fewer items; do not invent a cursor. max_chars fits about 15k Chinese characters. Sandbox digest quota exhaustion raises BUDGET_EXHAUSTED without fallback.",
  API_GUIDE,
].join("\n");
export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools: [...tools, digestTool, digestsTool],
} as const;
