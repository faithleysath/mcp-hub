import { tools } from "./tools";

export const slug = "tomato-novel";
export const serverInfo = { name: "tomato-novel", version: "2.0.0" };
export const instructions =
  "Fanqie novel search, discovery, community, personal shelf and local permanent library. Use decimal string IDs from search_books, get_book or get_directory. Stored snapshots and chapter bodies never expire; freshness fields report stale fallback honestly. Account actions need the connected tomato-novel account via the site app account dialog. Local notes never touch upstream; community posts never auto-retry. Pass next_offset as offset or next_cursor as cursor, and reduce limit if results are capped.";

export const manifest = {
  slug,
  serverInfo,
  instructions,
  tools,
} as const;
