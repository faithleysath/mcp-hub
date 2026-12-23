import { z } from 'zod';

const categories = ['search', 'recommend', 'book', 'chapter', 'audio', 'series', 'comment'] as const;
export const listInput = {
  category: z.enum(categories).optional().describe('Filter by API category'),
  keyword: z.string().trim().min(1).max(100).optional().describe("Match path, summary or parameter name"),
  path: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .optional()
    .describe("Exact template, otherwise a path prefix"),
  include_aliases: z.boolean().default(false).describe("Include aliases and routes with dedicated tools"),
  offset: z.int().nonnegative().default(0).describe('Zero-based template offset'),
  limit: z.int().min(1).max(50).default(20).describe('Templates per page'),
};

function param(
  name: string,
  type: 'string' | 'integer' | 'boolean',
  description: string,
  fallback: string | number | boolean | null = null,
  required = false,
) {
  return { name, type, description, required, default: fallback };
}
const pathId = (label: string, name = 'id') => ({ name, type: 'string', description: label + " (1 to 20 digits)" });
const book = pathId("Book ID");
const chapter = pathId("Chapter item_id");
const series = pathId("Series ID");
const video = { name: 'vid', type: 'string', description: "Episode vid: 1 to 128 letters, digits, underscores or hyphens" };
const cursor = param('cursor', 'string', "Reuse the last cursor unchanged");
const offset = param('offset', 'integer', "Nonnegative result offset", 0);
const session = param('session_id', 'string', "Reuse the session ID on later pages");
const keywords = [
  param('query', 'string', "Supply query or q; query takes precedence"),
  param('q', 'string', "Search keywords if query is empty"),
  offset,
];
const tone = param('tone_id', 'string', "Voice ID", '0');
const bookId = param('book_id', 'string', "Parent book ID", null, true);
const inserts = param('insert_comment_ids', 'string', "Comma-separated comment IDs to insert");
const large = "Large directories can fail or return only a preview.";

type Api = {
  path: string;
  category: (typeof categories)[number];
  summary: string;
  path_params: (typeof book)[];
  query_params: ReturnType<typeof param>[];
  alias_of?: string;
  promoted?: boolean;
  preferred_tool?: string;
  caution?: string;
};

// PR #648 (7731950e): novel_profile.rs gates paths/methods; router.rs and
// endpoints/*.rs consume the raw query forwarded by this build.
const routes: Api[] = [
  {
    path: '/api/v1/search/catalog',
    category: 'search',
    summary: "Web catalog search",
    path_params: [],
    query_params: keywords,
    preferred_tool: 'search_works',
  },
  {
    path: '/api/v1/search/cue',
    category: 'search',
    summary: "Rotating search prompts",
    promoted: true,
    preferred_tool: 'get_hot_search',
    path_params: [],
    query_params: [
      param('cue_type', 'integer', "Prompt type", 0),
      param('tab_type', 'integer', "Store channel", 2),
      param('tab_name', 'string', "Channel name"),
    ],
  },
  {
    path: '/api/v1/recommend/channels',
    category: 'recommend',
    summary: "Store channels",
    path_params: [],
    query_params: [param('tab_type', 'integer', "Current channel", 16), param('last_tab_type', 'integer', "Previous channel", -1)],
  },
  {
    path: '/api/v1/recommend/ugc-stories',
    category: 'recommend',
    summary: "Reader-submitted story feed",
    path_params: [],
    query_params: [offset, session],
  },
  {
    path: '/api/v1/books/{id}/video-match',
    category: 'book',
    summary: "Raw chapter-to-episode mapping",
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_adaptation',
    caution: "Large mapping; prefer paging with the dedicated tool.",
  },
  {
    path: '/api/v1/books/{id}/share',
    category: 'book',
    summary: "Book share details or excerpt",
    path_params: [book],
    query_params: [param('mode', 'string', "share and both return share details only; excerpt returns text", 'both')],
  },
  {
    path: '/api/v1/books/{id}/directory/novel',
    category: 'book',
    summary: "News app chapter directory",
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_directory',
    caution: large,
  },
  {
    path: '/api/v1/books/{id}/directory/catalog',
    category: 'book',
    summary: "Web chapter directory",
    path_params: [book],
    query_params: [],
    preferred_tool: 'get_book_directory',
    caution: large,
  },
  {
    path: '/api/v1/novels/{id}',
    category: 'book',
    summary: "Reader submission details",
    path_params: [pathId("Post ID, not book ID")],
    query_params: [],
  },
  {
    path: '/api/v1/chapters/{id}/timepoints',
    category: 'chapter',
    summary: "Audio milliseconds mapped to paragraph character positions",
    promoted: true,
    preferred_tool: 'get_chapter_timeline',
    path_params: [chapter],
    query_params: [
      bookId,
      tone,
      param('req_type', 'integer', "1 smart, 2 human, 3 paragraph to audio, 4 paragraph to text, 5 local", 3),
    ],
  },
  {
    path: '/api/v1/audio/books/{id}',
    category: 'audio',
    summary: "Audiobook details",
    promoted: true,
    preferred_tool: 'get_book_tones',
    path_params: [book],
    query_params: [],
  },
  {
    path: '/api/v1/audio/play',
    category: 'audio',
    summary: "Audio playback metadata",
    path_params: [],
    query_params: [
      bookId,
      param('item_ids', 'string', "Comma-separated chapter IDs", null, true),
      param('tone_id', 'integer', "Voice number", 0),
    ],
    preferred_tool: 'get_audio_source',
    caution: "Even with code=0, check video_info for playback errors (401/403/429).",
  },
  {
    path: '/api/v1/audio/wkcontent/{id}',
    category: 'audio',
    summary: "Audiobook speech text",
    path_params: [chapter],
    query_params: [param('genre', 'integer', "Work type", 4), param('tone_id', 'string', "Voice ID", '99')],
    preferred_tool: 'get_chapter_timeline',
  },
  {
    path: '/api/v1/series/{id}/related',
    category: 'series',
    summary: "Related short dramas",
    promoted: true,
    preferred_tool: 'get_series_detail',
    path_params: [series],
    query_params: [],
  },
  {
    path: '/api/v1/series/{id}/share',
    category: 'series',
    summary: "Drama share details",
    path_params: [series],
    query_params: [
      param('album_id', 'string', "Album ID", "Path ID"),
      param('current_chapter_id', 'string', "Current episode ID"),
      param('first_chapter_id', 'string', "First episode ID"),
      param('share_timestamp', 'string', "Share timestamp"),
      param('entrance', 'string', "Share entry point"),
      param('video_type', 'string', "Video type"),
    ],
  },
  {
    path: '/api/v1/videos/{vid}',
    category: 'series',
    summary: "Episode playback metadata",
    path_params: [video],
    query_params: [
      param('mode', 'string', "Only stream is supported", 'stream'),
      param('transcode', 'string', "Use 1 only if you can transcode bytevc2"),
      param('_playback_purpose', 'string', "foreground or prefetch; other values map to other", 'other'),
    ],
    caution: "May require multiple requests. Some videos time out or lack playable resources.",
  },
  {
    path: '/api/v1/videos/{vid}/danmaku',
    category: 'comment',
    summary: "Episode danmaku",
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [video],
    query_params: [
      param('series_id', 'string', "Parent series ID", null, true),
      param('start_offset_time', 'integer', "Start in milliseconds", 0),
      param('playlet_item_duration', 'integer', "Episode duration in seconds", 0),
      cursor,
    ],
  },
  {
    path: '/api/v1/series/{id}/comments',
    category: 'comment',
    summary: "Drama reviews",
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series],
    query_params: [
      cursor,
      param('count', 'integer', "Items per page", 10),
      param('sort', 'integer', "1 popularity, 3 newest", 1),
      param('need_count', 'boolean', "Request total count", "True without cursor, false otherwise"),
      param('tag', 'string', "Comment tag"),
      inserts,
    ],
  },
  {
    path: '/api/v1/series/{id}/comments/{comment_id}/replies',
    category: 'comment',
    summary: "Drama review replies",
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series, pathId("Comment ID", 'comment_id')],
    query_params: [
      cursor,
      param('count', 'integer', "Items per page (1 to 50)", 5),
      param('ref_reply_id', 'string', "Target reply ID"),
      param('insert_reply_ids', 'string', "Comma-separated reply IDs when locating a reply", "Target ref_reply_id when locating"),
    ],
  },
  {
    path: '/api/v1/series/{id}/hot-comments',
    category: 'comment',
    summary: "Popular drama reviews and total count",
    promoted: true,
    preferred_tool: 'get_series_comments',
    path_params: [series],
    query_params: [
      param('vid', 'string', "Episode vid or series ID if omitted", "Path ID"),
      param('server_channel', 'integer', "Comment channel", 17),
      inserts,
    ],
  },
  {
    path: '/api/v1/comments/short-url',
    category: 'comment',
    summary: "Short link for a share target",
    path_params: [],
    query_params: [param('target', 'string', "Target share URL", null, true)],
  },
  {
    path: '/api/v1/books/{id}/reviews',
    category: 'comment',
    summary: "Raw book comments",
    path_params: [book],
    preferred_tool: 'get_book_comments',
    caution: "Paragraph comments may return code 110001. Do not rely on this route for paragraph text.",
    query_params: [
      param('group_id', 'string', "Comment container ID", "Path ID"),
      param('group_type', 'integer', "Container type", 1),
      param('comment_source', 'integer', "Comment source", 1),
      param('comment_type', 'integer', "Comment type", 2),
      param('server_channel', 'integer', "Comment channel", 7),
      param('para_index', 'integer', "Paragraph index", 0),
      param('item_version', 'string', "Chapter version", ''),
      inserts,
      param('item_count', 'integer', "Item count", 0),
      param('count', 'integer', "Items per page", 20),
      param('sort', 'integer', "Sort order", 1),
      param('fold_type', 'integer', "Folding mode", 1),
      cursor,
    ],
  },
  {
    path: '/api/v1/search/media',
    category: 'search',
    summary: "Media search",
    alias_of: '/api/v1/search',
    preferred_tool: 'search_works',
    path_params: [],
    query_params: [
      ...keywords,
      param('search_type', 'string', "Use catalog for web catalog search; otherwise regular search"),
      param('count', 'integer', "Requested item count", 0),
      param('tab_type', 'integer', "Search tab", 1),
      param('passback', 'string', "Pagination token", 'offset'),
    ],
  },
  {
    path: '/api/v1/recommend/media-home',
    category: 'recommend',
    summary: "Media homepage recommendations",
    alias_of: '/api/v1/recommend/homepage',
    preferred_tool: 'get_homepage',
    path_params: [],
    query_params: [
      param('client_template', 'integer', "Client template", 0),
      param('client_req_type', 'integer', "Request type", 1),
      param('tab_type', 'integer', "Channel type", 2),
      param('tab_index', 'integer', "Channel index", 0),
      param('last_tab_index', 'integer', "Previous channel index", 'tab_index'),
      offset,
      session,
    ],
  },
  {
    path: '/api/v1/books/{id}',
    category: 'book',
    summary: "Book details",
    alias_of: '/api/v1/books/{id}/detail',
    preferred_tool: 'get_book_detail',
    path_params: [book],
    query_params: [],
  },
  {
    path: '/api/v1/videos/{id}/detail',
    category: 'series',
    summary: "Video series details",
    alias_of: '/api/v1/series/{id}',
    preferred_tool: 'get_series_detail',
    path_params: [series],
    query_params: [
      param('video_platform', 'integer', "Video platform"),
      param('video_id_type', 'integer', "Video ID type", 1),
      param('source', 'integer', "Request source", 5),
    ],
  },
  {
    path: '/api/v1/manga/videos/{id}',
    category: 'series',
    summary: "Episode directory",
    alias_of: '/api/v1/books/{id}/directory',
    preferred_tool: 'get_book_directory',
    path_params: [series],
    query_params: [],
    caution: large,
  },
];

export const promotedReadApiPaths: readonly string[] = routes
  .filter((api) => api.promoted)
  .map((api) => api.path);

export function listReadApis(args: z.infer<z.ZodObject<typeof listInput>>) {
  const keyword = args.keyword?.toLowerCase();
  let matches = routes.filter(
    (api) =>
      (args.include_aliases || (!api.alias_of && !api.promoted)) &&
      (!args.category || args.category === api.category) &&
      (!keyword ||
        [api.path, api.summary, ...api.path_params.map((p) => p.name), ...api.query_params.map((p) => p.name)].some(
          (value) => value.toLowerCase().includes(keyword),
        )),
  );
  const path = args.path;
  if (path) {
    const exact = matches.find((api) => api.path === path);
    matches = exact ? [exact] : matches.filter((api) => api.path.startsWith(path));
  }
  const apis = matches.slice(args.offset, args.offset + args.limit);
  const next = args.offset + apis.length;
  return {
    total: matches.length,
    returned: apis.length,
    next_offset: next < matches.length ? next : null,
    has_more: next < matches.length,
    categories,
    apis,
    usage_tip:
      "Prefer dedicated tools. Substitute path parameters for call_read_api GET. Send only needed query fields; null means no fixed default. Set include_aliases=true for aliases. Listed routes may be unavailable.",
  };
}
