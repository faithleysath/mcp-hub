import { z } from "zod";

export const freshnessSchema = z.strictObject({
  cached: z.boolean(),
  age_sec: z.int().min(0),
  ttl_sec: z.int().min(0),
  fetched_at: z.string(),
});

export type Freshness = z.infer<typeof freshnessSchema>;

export function makeFreshness(
  ttlSec: number,
  cached = false,
  fetchedAt = new Date().toISOString(),
  nowMs = Date.now(),
): Freshness {
  const parsed = Date.parse(fetchedAt);
  const age =
    cached && Number.isFinite(parsed)
      ? Math.max(0, Math.floor((nowMs - parsed) / 1000))
      : 0;
  return {
    cached,
    age_sec: age,
    ttl_sec: Math.max(0, Math.trunc(ttlSec)),
    fetched_at: Number.isFinite(parsed)
      ? new Date(parsed).toISOString()
      : new Date(nowMs).toISOString(),
  };
}

export const TOMATO_LOCAL_TOOLS: readonly string[] = [
  "list_read_apis",
  "resolve_link",
];

export const TOMATO_PUBLIC_TOOLS: readonly string[] = [
  "search_in_book",
  "get_book_quotes",
  "get_chapter_comments",
  "get_book_circle",
  "get_book_comments",
  "search_characters",
  "get_media_comments",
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
  get_categories: 900,
  get_rank_catalog: 900,
  get_book_detail: 900,
  get_book_directory: 900,
  get_book_tones: 900,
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
