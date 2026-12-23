export { freshnessSchema, makeFreshness, type Freshness } from "./contracts.ts";
export const TOMATO_LOCAL_TOOLS: readonly string[] = [
  "tomato-novel.list_read_apis",
  "tomato-novel.resolve_link",
];

export const TOMATO_PUBLIC_TOOLS: readonly string[] = [
  "tomato-novel.search_in_book",
  "tomato-novel.get_book_quotes",
  "tomato-novel.get_chapter_comments",
  "tomato-novel.get_book_circle",
  "tomato-novel.get_book_comments",
  "tomato-novel.search_characters",
  "tomato-novel.get_media_comments",
];

export const TOMATO_TTL: Record<string, number> = {
  // No cache (time-sensitive URLs, generic escape hatch, or instant local table)
  get_audio_source: 0,
  call_read_api: 0,
  list_read_apis: 0,
  // 150s: dynamic discovery / search / hot / characters
  search_works: 150,
  get_homepage: 150,
  get_hot_search: 150,
  get_rank_board: 150,
  get_category_results: 150,
  search_characters: 150,
  // 900s: directory / detail / comments / quotes / circle / in-book search / multimedia
  list_categories: 900,
  get_rank_catalog: 900,
  get_book_detail: 900,
  get_book_directory: 900,
  get_audiobook_voices: 900,
  get_chapter_timeline: 900,
  get_series_detail: 900,
  get_manga_images: 900,
  get_book_comments: 900,
  get_chapter_reviews: 900,
  get_related_works: 900,
  get_author_profile: 900,
  get_book_adaptation: 900,
  search_in_book: 900,
  get_book_quotes: 900,
  get_chapter_comments: 900,
  get_book_circle: 900,
  get_media_comments: 900,
  get_series_comments: 900,
  // 21600s (6h): stable chapter content / previews / item lookup / link resolution
  get_chapter_content: 21600,
  get_chapter_summaries: 21600,
  get_item_info: 21600,
  resolve_link: 21600,
  // 2592000s (30d): DO SQLite shared AI digest cache
  get_chapter_digest: 2592000,
  get_chapter_digests: 2592000,
};
