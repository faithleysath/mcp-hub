import { z } from "zod";
import { defineGatewayTool } from "../../shared/mcp";
import { baseOutputShape } from "./freshness/matrix";

const idStr = z.string().regex(/^\d{1,24}$/);
const pageInput = {
  offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
  limit: z.int().min(1).max(50).default(15).describe("每页条数。"),
};
const forceInput = z.boolean().default(false).describe("跳过缓存向番茄重查。");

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
  category_id: z.string().describe("分类编号。"),
  category_type: z.string().optional().describe("分类类型代码。"),
  genre_type: z.string().optional().describe("题材代码。"),
  query_gender: z.string().optional().describe("性别筛选代码。"),
  selected_items: z.string().optional().describe("已选条件的编码串。"),
});

const commentItem = z.strictObject({
  comment_id: z.string(),
  text: z.string(),
  author_name: z.string(),
  like_count: z.int(),
  reply_count: z.int(),
  para_index: z.int().optional(),
  author_user_id: z.string().optional(),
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
  paragraph_id: z.int().nullable(),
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
    title: "搜索小说与热搜",
    description: "按书名、关键词或角色找小说，也可查看平台搜索趋势。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["search", "suggest", "hot", "cue", "character"])
        .default("search")
        .describe("搜索入口，cue 指提示词。"),
      query: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("除热搜和提示词外均需提供关键词或角色名。"),
      tab: z
        .enum(["all", "book", "fulltext"])
        .default("book")
        .describe("仅搜书时选择检索范围，fulltext 按正文线索匹配。"),
      ...pageInput,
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
    title: "分类、书城与排行榜",
    description: "从分类树或书城排行榜选书，也可浏览短篇故事。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["categories", "category_books", "mall", "rank", "short_stories"])
        .describe("浏览入口，mall 指书城。"),
      gender: z
        .enum(["male", "female"])
        .default("male")
        .describe("分类树所属频道。"),
      selection: selectionSchema
        .optional()
        .describe("按分类选书时需原样传入 categories 结果中的 selection。"),
      personalized: z
        .boolean()
        .default(false)
        .describe("书城是否混入个人推荐，开启需连接账号。"),
      tab_type: z
        .int()
        .min(0)
        .max(50)
        .default(2)
        .describe("书城频道号，见 channels。"),
      cell_id: z
        .string()
        .optional()
        .describe("查榜需提供书城 rank_cards 中的榜单号。"),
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
            selection: selectionSchema
              .extend({
                category_id:
                  selectionSchema.shape.category_id.describe("所选分类编号。"),
                category_type:
                  selectionSchema.shape.category_type.describe(
                    "分类所属类型。",
                  ),
                genre_type:
                  selectionSchema.shape.genre_type.describe("分类题材代码。"),
                query_gender:
                  selectionSchema.shape.query_gender.describe("频道性别代码。"),
                selected_items:
                  selectionSchema.shape.selected_items.describe(
                    "当前筛选组合编码。",
                  ),
              })
              .optional(),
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
    title: "书籍详情与链接解析",
    description:
      "解析链接得到书号，或围绕已知作品查详情、作者与催更人数，生成分享内容。也可直接读短篇。",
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
        .describe("查看内容，urge 指催更统计。"),
      book_id: idStr
        .optional()
        .describe("详情、相似书、分享和催更需提供书号。"),
      item_id: idStr
        .optional()
        .describe("催更章节号，无本地章节时需指定，否则可用末章。"),
      author_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("查作者作品需作者号，缺失时用 book_id 反查。"),
      post_id: idStr.optional().describe("读短篇需提供短篇列表里的作品号。"),
      url: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe(
          "解析时需书页或分享短链，生成短链时传 https://changdunovel.com/wap/ 链接或改传 book_id。",
        ),
      offset: pageInput.offset.describe("跳过的相似书数。"),
      limit: pageInput.limit.describe("每页相似书数。"),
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
    title: "章节目录与摘要",
    description:
      "同步章节目录，查看版本和归档状态，或批量查章节信息与平台摘要。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["toc", "item_info", "summaries"])
        .default("toc")
        .describe("查询内容，toc 指目录。"),
      book_id: idStr.optional().describe("目录和摘要需指定书号。"),
      item_ids: z
        .array(idStr)
        .min(1)
        .max(50)
        .optional()
        .describe("批查章节信息或摘要需提供章节号列表。"),
      offset: z.int().min(0).max(50000).default(0).describe("目录跳过章数。"),
      limit: z.int().min(1).max(200).default(50).describe("目录每页章数。"),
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
    title: "章节正文阅读",
    description: "按段阅读单章正文与插图，优先使用已归档版本。",
    annotations: ro,
    input: z.strictObject({
      item_id: idStr.describe("待读章节号。"),
      book_id: idStr.optional().describe("所属书号，陌生章节建议提供。"),
      offset: z.int().min(0).max(50000).default(0).describe("起始段落下标。"),
      limit: z
        .int()
        .min(1)
        .max(300)
        .default(120)
        .describe("目标段数，触及字数预算会提前截断。"),
      max_chars: z
        .int()
        .min(500)
        .max(15000)
        .default(12000)
        .describe("本页正文字数预算。"),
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
    title: "书内全文搜索",
    description:
      "在单本小说中实时查找原句，按章节汇总匹配片段，适合追查刚更新的内容。",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr.describe("检索书号。"),
      query: z.string().min(1).max(80).describe("关键词或原句。"),
      offset: z.int().min(0).max(10000).default(0).describe("跳过的命中数。"),
      limit: z.int().min(1).max(30).default(10).describe("每页命中数。"),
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
    title: "社区书评与段评",
    description:
      "浏览书评、段评和书圈讨论，定位可回复的评论或查看段落互动热度。",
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
        .describe("社区内容类别，para_counts 指各段评论数。"),
      book_id: idStr
        .optional()
        .describe(
          "书评、划线、书摘、书圈、章评和段评需书号，可由本地章节补全。",
        ),
      item_id: idStr
        .optional()
        .describe("章评、段评及计数、弹幕和 circle_forum 需章节号。"),
      item_version: z
        .string()
        .max(256)
        .optional()
        .describe("目录中的 version，缺失时段评和计数会补查。"),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("查段评需指定段落号。"),
      comment_id: idStr.optional().describe("查回复需父评论号。"),
      reply_space: z
        .enum(["book", "chapter", "paragraph", "sub_reply"])
        .default("book")
        .describe("父评论所在位置，sub_reply 指楼中楼。"),
      ref_reply_id: idStr.optional().describe("楼中楼的目标回复号。"),
      author_user_id: z
        .string()
        .max(32)
        .optional()
        .describe("在 circle_forum 中筛选作者。"),
      sort: z.enum(["hot", "latest"]).default("hot").describe("评论排序依据。"),
      cursor: z.string().max(512).optional().describe("续页游标。"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("起始位置，游标优先。"),
      limit: z.int().min(1).max(50).default(20).describe("每页条数。"),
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
    title: "发布评论与互动",
    description:
      "公开发评论或对评论表态，绝不自动重试。超时或中断后先用 list_community 核实结果。",
    annotations: writeAnno(false, false, true),
    input: z.strictObject({
      action: z
        .enum(["add_book_review", "add_para_comment", "add_reply", "react"])
        .describe("互动动作，react 指赞踩或取消。"),
      book_id: idStr
        .optional()
        .describe("书评和段评需书号，回复时若无法从本地章节推得也需提供。"),
      item_id: idStr.optional().describe("段评和回复需章节号。"),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("发段评需指定段落号。"),
      para_content: z
        .string()
        .max(500)
        .optional()
        .describe("段评或回复引用的原文，可按段落号从归档补取。"),
      text: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("除表态外均需提供正文。"),
      score: z
        .int()
        .min(0)
        .max(10)
        .refine((v) => v % 2 === 0)
        .optional()
        .describe("书评星级分值，只接受偶数。"),
      reply_to_comment_id: idStr
        .optional()
        .describe("回复需目标评论的 comment_id。"),
      reply_to_user_id: idStr
        .optional()
        .describe("回复需原作者的 author_user_id。"),
      object_id: idStr.optional().describe("表态需目标评论的 comment_id。"),
      reaction: z
        .enum(["like", "unlike", "dislike", "undislike"])
        .optional()
        .describe("表态时需指定操作方向。"),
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
    title: "书架与阅读历史",
    description: "查看个人书架分组或阅读历史，附本地归档章数。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["shelf", "history"])
        .default("shelf")
        .describe("要浏览的个人记录。"),
      group_name: z
        .string()
        .max(64)
        .optional()
        .describe("书架分组名，见 groups。"),
      enrich: z.boolean().default(true).describe("是否补查书架上缺失的书名。"),
      ...pageInput,
      limit: z.int().min(1).max(100).default(30).describe("每页书数。"),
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
    title: "管理个人书架",
    description: "调整线上书架和分组，移出书架会保留本地归档与笔记。",
    annotations: writeAnno(true, true, true),
    input: z.strictObject({
      action: z
        .enum(["add", "remove", "move_group"])
        .describe("书架变更方式。"),
      book_ids: z.array(idStr).min(1).max(20).describe("要处理的书号列表。"),
      group_name: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("移动时需指定目标分组名。"),
      group_id: z
        .string()
        .max(32)
        .optional()
        .describe("移动时辅助定位分组的编号。"),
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
    title: "查询阅读进度",
    description: "查已读位置，精确到段落，也可列出某本书已读的章节。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["all", "book", "read_chapters"])
        .default("all")
        .describe("进度的汇总粒度。"),
      book_id: idStr.optional().describe("单书进度和已读章节需书号。"),
      offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
      limit: z.int().min(1).max(100).default(30).describe("每页条数。"),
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
    title: "同步阅读进度",
    description: "上传阅读位置到番茄，成功后更新本地进度副本。",
    annotations: writeAnno(true, false, true),
    input: z.strictObject({
      book_id: idStr.describe("章节所属书号。"),
      item_id: idStr.describe("读到的章节号。"),
      paragraph_id: z.int().min(0).max(50000).describe("读到的段落号。"),
      total_paragraphs: z
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe("章节总段数，取自 get_chapter 的 total_paragraphs，可由本地归档补全。"),
      paragraph_offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("从段首算起的字符偏移。"),
      read_timestamp_ms: z
        .int()
        .min(1_600_000_000_000)
        .optional()
        .describe("阅读时间戳（毫秒），旧记录不会覆盖本地较新进度。"),
    }),
    output: z.strictObject({
      book_id: z.string(),
      item_id: z.string(),
      paragraph_id: z.int().nullable(),
      paragraph_offset: z.int(),
      progress_rate: z.number(),
      read_timestamp_ms: z.int(),
      synced_to_app: z.boolean(),
      ...baseOutputShape,
    }),
  }),
  defineGatewayTool({
    name: "list_marks",
    title: "划线书签与笔记",
    description: "合并查看线上划线、书签和本地笔记，可按书统计。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["books", "items"])
        .default("items")
        .describe("查看汇总或明细。"),
      book_id: idStr
        .optional()
        .describe("明细限单书时填写，并按来源设置同步该书标注。"),
      origin: z
        .enum(["all", "remote", "local"])
        .default("all")
        .describe("标注来源，仅本地时不联网。"),
      kind: z
        .enum(["all", "highlight", "bookmark", "note"])
        .default("all")
        .describe("标注类别。"),
      offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
      limit: z.int().min(1).max(100).default(30).describe("每页条数。"),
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
            remote_bookmarks: z.int(),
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
    title: "本地笔记与书签",
    description: "仅编辑本地标注，不能改动远端记录。删除会隐藏条目并移出索引。",
    annotations: writeAnno(false, true, false),
    input: z.strictObject({
      action: z.enum(["upsert", "delete"]).describe("标注处理方式。"),
      mark_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe("删除或更新需本地编号，不指定编号的 upsert 会新建。"),
      kind: z
        .enum(["highlight", "bookmark", "note"])
        .default("note")
        .describe("标注类别，更新时省略沿用原类型。"),
      book_id: idStr.optional().describe("新建需书号，更新可沿用。"),
      item_id: idStr.optional().describe("关联章节号，更新可沿用。"),
      para_index: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe("定位到段时填写段落号。"),
      quote_text: z.string().max(2000).optional().describe("摘录原文。"),
      note_text: z.string().max(4000).optional().describe("个人批注。"),
      tags: z
        .array(z.string().min(1).max(32))
        .max(10)
        .optional()
        .describe("检索标签。"),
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
    title: "本地书库离线检索",
    description: "离线搜索本地书目、章节标题和笔记，正文仅检索已建索引的部分。",
    annotations: roLocal,
    input: z.strictObject({
      query: z
        .string()
        .min(1)
        .max(100)
        .describe("检索词，正文命中附原文片段。"),
      scope: z
        .enum(["all", "books", "chapters", "bodies", "marks"])
        .default("all")
        .describe("检索范围，bodies 指章节正文。"),
      book_id: idStr.optional().describe("限定单书的书号。"),
      offset: z.int().min(0).max(2000).default(0).describe("跳过条数。"),
      limit: z.int().min(1).max(20).default(10).describe("每页命中数。"),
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
    title: "账号与书库状态",
    description: "查看账号连接状态、书库规模、索引覆盖和归档任务进度。",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr.optional().describe("指定书号可查看该书详情。"),
      verify_account: z
        .boolean()
        .default(false)
        .describe("是否在线验证登录态并刷新状态。"),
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
    title: "整书归档与索引",
    description:
      "后台分批归档整本书，也可管理全文索引或清空单书正文。清空后无法恢复。",
    annotations: writeAnno(false, true, true),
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
        .describe("管理动作，step_archive 立即推进一批归档。"),
      book_id: idStr.describe("操作书号。"),
      start_order: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("开始归档的目录序号 order，从零计。"),
      end_order: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe("归档截止序号（不含），不指定则到书末。"),
      build_fulltext_index: z
        .boolean()
        .default(true)
        .describe("开始归档时是否同步建全文索引。"),
      confirm_purge: z
        .boolean()
        .default(false)
        .describe("清空正文及索引需设为 true。"),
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
