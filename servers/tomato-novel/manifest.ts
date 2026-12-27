import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "Fanqie novel search, discovery, community, personal shelf, and permanent local library. Pass decimal string IDs from search_books, get_book, or get_directory. Use search_book_text for live in-book search and search_library for archived books, titles, and local notes. Reuse get_chapter paragraph idx values as para_index or paragraph_id for list_community, put_mark, and put_progress. Stored snapshots and chapters never expire; check freshness and stale fields. Personal tools need a connected account; call get_library_status for account status and connection URL. put_mark stays local; post_community never auto-retries. Page with offset or cursor.";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
