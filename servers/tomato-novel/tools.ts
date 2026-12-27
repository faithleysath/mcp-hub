import { z } from "zod";
import { defineGatewayTool } from "../../shared/mcp";
import { baseOutputShape } from "./freshness/matrix";

const idStr = z.string().regex(/^\d{1,24}$/);
const pageInput = {
  offset: z
    .int()
    .min(0)
    .max(10000)
    .default(0)
    .describe("Zero-based start index"),
  limit: z.int().min(1).max(50).default(15).describe("Items per page"),
};
const forceInput = z
  .boolean()
  .default(false)
  .describe("Bypass the freshness window");

const ro = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const roLocal = { ...ro, openWorldHint: false };
const writeAnno = (
  idempotent: boolean,
  destructive: boolean,
  openWorld: boolean,
) => ({
  readOnlyHint: false,
  destructiveHint: destructive,
  idempotentHint: idempotent,
  openWorldHint: openWorld,
});

const bookCard = z.strictObject({
  book_id: z.string(),
  title: z.string(),
  author: z.string(),
  author_id: z.string().optional(),
  cover_url: z.string(),
  abstract: z.string(),
  category: z.string(),
  score: z.number().optional(),
  word_count: z.int().optional(),
  chapter_count: z.int().optional(),
  creation_status: z.string().optional(),
});

const selectionSchema = z.strictObject({
  category_id: z.string().describe("Category identifier"),
  category_type: z.string().optional().describe("Category type code"),
  genre_type: z.string().optional().describe("Genre type code"),
  query_gender: z.string().optional().describe("Gender filter code"),
  selected_items: z.string().optional().describe("Serialized filter token"),
});

const commentItem = z.strictObject({
  comment_id: z.string(),
  text: z.string(),
  author_name: z.string(),
  like_count: z.int(),
  reply_count: z.int(),
  para_index: z.int().optional(),
});

const shelfItem = z.strictObject({
  book_id: z.string(),
  title: z.string(),
  author: z.string(),
  group_name: z.string().optional(),
  serial_count: z.int().optional(),
  creation_status: z.string().optional(),
  current_item_id: z.string().optional(),
  current_chapter_title: z.string().optional(),
  last_read_at: z.string().optional(),
  archived_chapters: z.int(),
});

const progressItem = z.strictObject({
  book_id: z.string(),
  title: z.string().optional(),
  item_id: z.string(),
  chapter_order: z.int().optional(),
  chapter_title: z.string().optional(),
  paragraph_id: z.string(),
  paragraph_offset: z.int(),
  progress_rate: z.number(),
  read_timestamp_ms: z.int(),
});

const markItem = z.strictObject({
  id: z.string(),
  origin: z.enum(["remote", "local"]),
  kind: z.enum(["highlight", "bookmark", "note"]),
  book_id: z.string(),
  item_id: z.string(),
  para_index: z.int().optional(),
  quote_text: z.string(),
  note_text: z.string(),
  tags: z.array(z.string()),
  updated_at: z.string(),
});

const jobSummary = z.strictObject({
  book_id: z.string(),
  status: z.string(),
  start_order: z.int(),
  end_order: z.int().nullable(),
  cursor_order: z.int(),
  contiguous_item_id: z.string(),
  total_chapters: z.int(),
  completed_chapters: z.int(),
  failed_chapters: z.int(),
  build_fulltext_index: z.boolean(),
  next_run_at: z.int(),
  last_error_code: z.string().nullable(),
});

export const tools = [
  defineGatewayTool({
    name: "search_books",
    title: "Search and discover novels",
    description:
      "Search novels, suggest keywords, list hot search terms, cue prompts, or character cards from public catalogs.",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["search", "suggest", "hot", "cue", "character"])
        .default("search")
        .describe("Search surface"),
      query: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("Keywords for query modes"),
      tab: z
        .enum(["all", "book", "fulltext"])
        .default("book")
        .describe("Search scope"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Zero-based start index"),
      limit: z.int().min(1).max(50).default(15).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      mode: z.string(),
      books: z.array(bookCard).optional(),
      suggestions: z.array(z.string()).optional(),
      hot_terms: z
        .array(
          z.strictObject({
            title: z.string(),
            heat: z.number(),
            rank: z.int(),
          }),
        )
        .optional(),
      cue: z
        .strictObject({ text: z.string(), book_id: z.string().optional() })
        .optional(),
      characters: z.array(bookCard).optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "discover_catalog",
    title: "Browse categories and bookstore",
    description:
      "Browse novel categories, filtered lists, public or personalized bookstore feeds, rank cards, and short story feeds.",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["categories", "category_books", "mall", "rank", "short_stories"])
        .describe("Discovery surface"),
      gender: z
        .enum(["male", "female"])
        .default("male")
        .describe("Channel for categories"),
      selection: selectionSchema
        .optional()
        .describe("Filter token from categories mode"),
      personalized: z
        .boolean()
        .default(false)
        .describe("Use account recommendations for mall"),
      tab_type: z
        .int()
        .min(0)
        .max(50)
        .default(2)
        .describe("Bookstore tab code"),
      cell_id: z.string().optional().describe("Rank card identifier from mall"),
      ...pageInput,
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      mode: z.string(),
      categories: z
        .array(
          z.strictObject({
            category_id: z.string(),
            name: z.string(),
            category_type: z.string().optional(),
            selection: selectionSchema.optional(),
          }),
        )
        .optional(),
      books: z.array(bookCard).optional(),
      rank_cards: z
        .array(z.strictObject({ cell_id: z.string(), title: z.string() }))
        .optional(),
      short_stories: z
        .array(z.strictObject({ post_id: z.string(), title: z.string() }))
        .optional(),
      channels: z
        .array(z.strictObject({ tab_type: z.int(), title: z.string() }))
        .optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "get_book",
    title: "Get book details and links",
    description:
      "Fetch book metadata, related titles, author profile and works, share or short URLs, urge counts, story details, or resolve links.",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum([
          "detail",
          "related",
          "author",
          "share",
          "short_url",
          "urge",
          "short_story",
          "resolve_link",
        ])
        .default("detail")
        .describe("Entity view to retrieve"),
      book_id: idStr.optional().describe("Book identifier"),
      item_id: idStr.optional().describe("Chapter identifier for urge stats"),
      author_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("Composite author identifier"),
      post_id: idStr.optional().describe("Short story post identifier"),
      url: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe("Book page or short link URL"),
      offset: z
        .int()
        .min(0)
        .max(5000)
        .default(0)
        .describe("Zero-based start index"),
      limit: z.int().min(1).max(50).default(15).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      book: bookCard
        .extend({ author_id: z.string(), tags: z.array(z.string()) })
        .optional(),
      related_books: z.array(bookCard).optional(),
      author: z
        .strictObject({
          author_id: z.string(),
          name: z.string(),
          bio: z.string(),
          book_num: z.int(),
          books: z.array(bookCard),
        })
        .optional(),
      share: z
        .strictObject({
          share_url: z.string(),
          schema: z.string(),
          copy_text: z.string(),
        })
        .optional(),
      short_url: z.string().optional(),
      urge: z
        .strictObject({ total_count: z.int(), item_id: z.string() })
        .optional(),
      short_story: z
        .strictObject({ post_id: z.string(), text: z.string() })
        .optional(),
      resolved: z
        .strictObject({
          book_id: z.string(),
          item_id: z.string().optional(),
          canonical_url: z.string(),
        })
        .optional(),
      returned: z.int().optional(),
      has_more: z.boolean().optional(),
      next_offset: z.int().nullable().optional(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "get_directory",
    title: "Get chapter directory",
    description:
      "Read or sync a novel's full chapter directory, batch chapter metadata, or platform chapter summaries from local storage.",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["toc", "item_info", "summaries"])
        .default("toc")
        .describe("Directory operation"),
      book_id: idStr.optional().describe("Book identifier"),
      item_ids: z
        .array(idStr)
        .min(1)
        .max(50)
        .optional()
        .describe("Chapter identifiers"),
      offset: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("Zero-based chapter index"),
      limit: z.int().min(1).max(200).default(50).describe("Chapters per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      mode: z.string(),
      book_id: z.string().optional(),
      total_chapters: z.int().optional(),
      archived_chapters: z.int().optional(),
      chapters: z
        .array(
          z.strictObject({
            item_id: z.string(),
            order: z.int(),
            title: z.string(),
            volume_name: z.string(),
            version: z.string(),
            word_count: z.int().optional(),
            archived: z.boolean(),
            summary: z.string().optional(),
          }),
        )
        .optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "get_chapter",
    title: "Read chapter text",
    description:
      "Read clean chapter paragraphs with exact paragraph indices from the permanent R2 archive or verified upstream read chain.",
    annotations: ro,
    input: z.strictObject({
      item_id: idStr.describe("Chapter identifier"),
      book_id: idStr
        .optional()
        .describe("Book identifier; auto-resolved if omitted"),
      offset: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("Zero-based paragraph offset"),
      limit: z
        .int()
        .min(1)
        .max(300)
        .default(120)
        .describe("Paragraphs per page"),
      max_chars: z
        .int()
        .min(500)
        .max(15000)
        .default(12000)
        .describe("Character cap per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      book_id: z.string(),
      item_id: z.string(),
      title: z.string(),
      total_paragraphs: z.int(),
      offset: z.int(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      paragraphs: z.array(z.strictObject({ idx: z.int(), text: z.string() })),
      images: z.array(
        z.strictObject({ url: z.string(), alt: z.string().optional() }),
      ),
      version: z.string(),
      content_hash: z.string(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "search_book_text",
    title: "Search inside a novel",
    description:
      "Run native upstream full-text search inside one novel even before local archiving, with archive availability hints.",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr.describe("Target book identifier"),
      query: z.string().min(1).max(80).describe("Keyword inside the book"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Zero-based match index"),
      limit: z.int().min(1).max(30).default(10).describe("Matches per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      book_id: z.string(),
      query: z.string(),
      total: z.int(),
      local_fulltext_available: z.boolean(),
      items: z.array(
        z.strictObject({
          item_id: z.string(),
          chapter_title: z.string(),
          snippet: z.string(),
        }),
      ),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "list_community",
    title: "List novel community content",
    description:
      "Read book reviews, chapter or paragraph comments, counts, bullets, replies, highlights, excerpts, and reader circle feeds.",
    annotations: ro,
    input: z.strictObject({
      kind: z
        .enum([
          "book_reviews",
          "chapter_comments",
          "para_counts",
          "para_comments",
          "bullet_comments",
          "replies",
          "highlights",
          "excerpts",
          "circle_topics",
          "circle_comments",
          "circle_forum",
        ])
        .describe("Community feed kind"),
      book_id: idStr.optional().describe("Book identifier"),
      item_id: idStr.optional().describe("Chapter identifier"),
      item_version: z
        .string()
        .max(64)
        .optional()
        .describe("Chapter version override"),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("Paragraph idx"),
      comment_id: idStr.optional().describe("Parent comment identifier"),
      reply_space: z
        .enum(["book", "paragraph", "sub_reply"])
        .default("book")
        .describe("Reply space"),
      ref_reply_id: idStr
        .optional()
        .describe("Reply identifier for nested replies"),
      author_user_id: z
        .string()
        .max(32)
        .optional()
        .describe("Numeric author user identifier"),
      sort: z.enum(["hot", "latest"]).default("hot").describe("Sort order"),
      cursor: z
        .string()
        .max(512)
        .optional()
        .describe("Opaque continuation cursor"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Zero-based start index"),
      limit: z.int().min(1).max(50).default(20).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      kind: z.string(),
      total: z.int().optional(),
      score_summary: z
        .strictObject({ score_count: z.int(), score_text: z.string() })
        .optional(),
      forum_id: z.string().optional(),
      para_counts: z
        .array(z.strictObject({ para_index: z.int(), count: z.int() }))
        .optional(),
      comments: z.array(commentItem).optional(),
      highlights: z
        .array(
          z.strictObject({ text: z.string(), para_index: z.int().optional() }),
        )
        .optional(),
      topics: z
        .array(z.strictObject({ topic_id: z.string(), title: z.string() }))
        .optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      next_cursor: z.string().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "post_community",
    title: "Publish or react in community",
    description:
      "Post a book review, paragraph comment, or reply, or like or dislike a comment using the connected account without auto-retry.",
    annotations: writeAnno(false, false, true),
    input: z.strictObject({
      action: z
        .enum(["add_book_review", "add_para_comment", "add_reply", "react"])
        .describe("Community write action"),
      book_id: idStr.optional().describe("Book identifier"),
      item_id: idStr.optional().describe("Chapter identifier"),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("Paragraph idx"),
      para_content: z
        .string()
        .max(500)
        .optional()
        .describe("Paragraph text quote"),
      text: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("Comment or reply text"),
      score: z.int().min(0).max(10).optional().describe("Even rating score"),
      reply_to_comment_id: idStr
        .optional()
        .describe("Target comment identifier"),
      reply_to_user_id: idStr.optional().describe("Target user identifier"),
      object_id: idStr.optional().describe("Comment identifier for reaction"),
      reaction: z
        .enum(["like", "unlike", "dislike", "undislike"])
        .optional()
        .describe("Reaction kind"),
    }),
    output: z.strictObject({
      action: z.string(),
      ok: z.literal(true),
      comment_id: z.string().optional(),
      object_id: z.string().optional(),
      reaction: z.string().optional(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "list_shelf",
    title: "List bookshelf or history",
    description:
      "Read the connected account's bookshelf groups or reading history, enriched with titles and archived chapter counts.",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["shelf", "history"])
        .default("shelf")
        .describe("Personal list to read"),
      group_name: z
        .string()
        .max(64)
        .optional()
        .describe("Filter by group name"),
      enrich: z
        .boolean()
        .default(true)
        .describe("Enrich missing titles via batch detail"),
      ...pageInput,
      limit: z.int().min(1).max(100).default(30).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      total: z.int(),
      groups: z.array(z.string()).optional(),
      items: z.array(shelfItem),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "update_shelf",
    title: "Update bookshelf",
    description:
      "Add books to the shelf, remove them without deleting archived bodies or notes, or move books to a named group.",
    annotations: writeAnno(true, true, true),
    input: z.strictObject({
      action: z
        .enum(["add", "remove", "move_group"])
        .describe("Bookshelf mutation"),
      book_ids: z
        .array(idStr)
        .min(1)
        .max(20)
        .describe("Target book identifiers"),
      group_name: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("Target group name"),
      group_id: z
        .string()
        .max(32)
        .optional()
        .describe("Optional group identifier"),
    }),
    output: z.strictObject({
      action: z.string(),
      book_ids: z.array(z.string()),
      group_name: z.string().optional(),
      updated_count: z.int(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "get_progress",
    title: "Get reading progress",
    description:
      "Read paragraph-level reading progress or per-book read chapter identifiers, mirrored locally for offline fallback.",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["all", "book", "read_chapters"])
        .default("all")
        .describe("Progress scope"),
      book_id: idStr.optional().describe("Book identifier"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Zero-based start index"),
      limit: z.int().min(1).max(100).default(30).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      items: z.array(progressItem).optional(),
      read_item_ids: z.array(z.string()).optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "put_progress",
    title: "Sync paragraph reading progress",
    description:
      "Upload exact paragraph-level reading progress to the connected account and persist the local progress mirror.",
    annotations: writeAnno(true, false, true),
    input: z.strictObject({
      book_id: idStr.describe("Book identifier"),
      item_id: idStr.describe("Chapter identifier"),
      paragraph_id: z.int().min(0).max(50000).describe("Exact paragraph idx"),
      total_paragraphs: z
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe("Chapter paragraph count"),
      paragraph_offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Character offset in paragraph"),
      read_timestamp_ms: z
        .int()
        .min(1_600_000_000_000)
        .optional()
        .describe("Epoch milliseconds"),
    }),
    output: z.strictObject({
      book_id: z.string(),
      item_id: z.string(),
      paragraph_id: z.string(),
      paragraph_offset: z.int(),
      progress_rate: z.number(),
      read_timestamp_ms: z.int(),
      synced_to_app: z.boolean(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "list_marks",
    title: "List highlights and notes",
    description:
      "Read remote underlines and bookmarks or merge them with local personal notes and bookmarks stored in the library.",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["books", "items"])
        .default("items")
        .describe("List marked books or details"),
      book_id: idStr.optional().describe("Book identifier for details"),
      origin: z
        .enum(["all", "remote", "local"])
        .default("all")
        .describe("Source filter"),
      kind: z
        .enum(["all", "highlight", "bookmark", "note"])
        .default("all")
        .describe("Mark type"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("Zero-based start index"),
      limit: z.int().min(1).max(100).default(30).describe("Items per page"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      books: z
        .array(
          z.strictObject({
            book_id: z.string(),
            title: z.string(),
            remote_highlights: z.int(),
            local_notes: z.int(),
            local_bookmarks: z.int(),
          }),
        )
        .optional(),
      items: z.array(markItem).optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "put_mark",
    title: "Save or delete local notes",
    description:
      "Create, update, or soft-delete local highlights, bookmarks, and notes. Only local records can be mutated offline.",
    annotations: writeAnno(true, true, false),
    input: z.strictObject({
      action: z.enum(["upsert", "delete"]).describe("Local mark mutation"),
      mark_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("Existing local mark identifier"),
      kind: z
        .enum(["highlight", "bookmark", "note"])
        .default("note")
        .describe("Local mark kind"),
      book_id: idStr.optional().describe("Book identifier"),
      item_id: idStr.optional().describe("Chapter identifier"),
      para_index: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe("Paragraph idx"),
      quote_text: z.string().max(2000).optional().describe("Quoted passage"),
      note_text: z.string().max(4000).optional().describe("Personal note text"),
      tags: z
        .array(z.string().min(1).max(32))
        .max(10)
        .optional()
        .describe("Custom tags"),
    }),
    output: z.strictObject({
      action: z.string(),
      mark_id: z.string(),
      deleted: z.boolean().optional(),
      mark: markItem.optional(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "search_library",
    title: "Search local library",
    description:
      "Search local book metadata, chapter titles, personal notes, and indexed chapter bodies with exact snippet verification.",
    annotations: roLocal,
    input: z.strictObject({
      query: z.string().min(1).max(100).describe("Chinese or ASCII keywords"),
      scope: z
        .enum(["all", "books", "chapters", "bodies", "marks"])
        .default("all")
        .describe("Index scope"),
      book_id: idStr.optional().describe("Restrict to one book"),
      offset: z
        .int()
        .min(0)
        .max(2000)
        .default(0)
        .describe("Zero-based result index"),
      limit: z.int().min(1).max(20).default(10).describe("Matches per page"),
    }),
    output: z.strictObject({
      query: z.string(),
      scope: z.string(),
      book_id: z.string().optional(),
      items: z.array(
        z.strictObject({
          hit_type: z.enum(["book", "chapter_title", "body", "mark"]),
          book_id: z.string(),
          book_title: z.string(),
          item_id: z.string().optional(),
          chapter_order: z.int().optional(),
          chapter_title: z.string().optional(),
          para_index: z.int().optional(),
          snippet: z.string(),
          score: z.number(),
        }),
      ),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "get_library_status",
    title: "Get account and library status",
    description:
      "Inspect account connection status, permanent library counts, full-text index coverage, and archive job progress.",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr.optional().describe("Inspect one book archive status"),
      verify_account: z
        .boolean()
        .default(false)
        .describe("Run live account verification"),
    }),
    output: z.strictObject({
      account: z.strictObject({
        connected: z.boolean(),
        status: z.string(),
        display_name: z.string().optional(),
        account_id: z.string().optional(),
        verified_at: z.string().optional(),
        connect_url: z.string(),
      }),
      library: z.strictObject({
        total_books: z.int(),
        shelf_books: z.int(),
        archived_chapters: z.int(),
        fulltext_indexed_books: z.int(),
        local_marks: z.int(),
      }),
      jobs: z.array(jobSummary),
      book_status: z
        .strictObject({
          book_id: z.string(),
          total_chapters: z.int(),
          archived_chapters: z.int(),
          fulltext_indexed: z.boolean(),
          job: jobSummary.optional(),
        })
        .optional(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "manage_library",
    title: "Manage permanent library jobs",
    description:
      "Start, pause, resume, step, or cancel whole-book archiving, toggle per-book full-text indexing, or purge archived bodies.",
    annotations: writeAnno(true, true, true),
    input: z.strictObject({
      action: z
        .enum([
          "start_archive",
          "pause_archive",
          "resume_archive",
          "cancel_archive",
          "step_archive",
          "enable_fulltext_index",
          "disable_fulltext_index",
          "purge_book_bodies",
        ])
        .describe("Library management action"),
      book_id: idStr.describe("Target book identifier"),
      start_order: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("Start chapter order"),
      end_order: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe("Exclusive end chapter order"),
      build_fulltext_index: z
        .boolean()
        .default(true)
        .describe("Index bodies during archiving"),
      confirm_purge: z
        .boolean()
        .default(false)
        .describe("Confirm body deletion"),
    }),
    output: z.strictObject({
      action: z.string(),
      book_id: z.string(),
      job: jobSummary.optional(),
      indexed_chapters: z.int().optional(),
      purged_objects: z.int().optional(),
      ...baseOutputShape,
    }),
  }),
];

export type ToolName = (typeof tools)[number]["name"];
