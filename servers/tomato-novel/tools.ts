import { z } from "zod";
import { readTool, writeTool } from "../../shared/mcp";
import { baseOutputShape } from "./freshness/matrix";

const idStr = z.string().regex(/^\d{1,24}$/);
const pageInput = {
  offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
  limit: z.int().min(1).max(50).default(15).describe("每页条数。"),
};
const forceInput = z
  .boolean()
  .default(false)
  .describe("是否跳过缓存重新查询。");

const ms = z.int();
const latestChapter = {
  latest_chapter_id: z.string().optional(),
  latest_chapter_title: z.string().optional(),
  latest_chapter_at: ms.optional(),
};
const bookCard = z.strictObject({
  book_id: z.string().describe("书号可能超出安全整数精度，保留数字字符串。"),
  title: z.string(),
  author: z.string(),
  author_id: z.string().optional(),
  cover_url: z.string(),
  abstract: z.string(),
  category: z.string(),
  score: z.number().optional(),
  word_count: z.int().optional(),
  chapter_count: z.int().optional(),
  tags: z.array(z.string()).optional(),
  ...latestChapter,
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
  service_id: z.int().optional(),
  can_user_del: z.boolean().optional(),
  create_timestamp: z.int().optional(),
  score: z.number().optional(),
  score_suffix_text: z.string().optional(),
  read_duration: z.int().optional(),
  listen_duration: z.int().optional(),
  show_pv: z.int().optional(),
  forwarded_count: z.int().optional(),
  read_item_count: z.int().optional(),
  addition_comment: z.string().optional(),
  is_author: z.boolean().optional(),
  is_author_stick: z.boolean().optional(),
  is_vip: z.boolean().optional(),
  is_official_cert: z.boolean().optional(),
  read_book_count: z.int().optional(),
  image_count: z.int().optional(),
  reply_to_comment_id: z.string().optional(),
  reply_to_reply_id: z.string().optional(),
  reply_to_user: z.string().optional(),
  sub_reply: z.array(z.string()).optional(),
});

const shelfItem = z.strictObject({
  book_id: z.string(),
  title: z.string(),
  author: z.string(),
  group_name: z.string().optional(),
  group_id: z.string().optional(),
  add_shelf_time: ms.optional(),
  last_operate_time: ms.optional(),
  modify_time: ms.optional(),
  synced_at: ms.optional(),
  progress_rate: z.number().optional(),
  chapter_order: z.int().optional(),
  cover_url: z.string().optional(),
  score: z.number().optional(),
  word_count: z.int().optional(),
  category: z.string().optional(),
  tags: z.array(z.string()).optional(),
  ...latestChapter,
  has_unread_update: z.boolean().optional(),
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
  precision: z
    .enum(["paragraph", "chapter"])
    .optional()
    .describe("chapter 仅定位到章，段落号可能为空。"),
  paragraph_offset: z.int(),
  progress_rate: z.number(),
  read_timestamp_ms: z.int(),
  source: z.enum(["upstream", "local_write"]).optional(),
  synced_at: ms.optional(),
  chapter_count: z.int().optional(),
  creation_status: z.string().optional(),
  latest_chapter_id: z.string().optional(),
});

const messageItem = z.strictObject({
  id: z.string(),
  kind: z.enum(["notification", "comment", "topic", "like"]),
  title: z.string(),
  text: z.string(),
  sender_name: z.string().optional(),
  sender_user_id: z.string().optional(),
  item_id: z.string().optional(),
  reply_id: z.string().optional(),
  origin_content: z.string().optional(),
  time: z.string(),
  unread: z.boolean(),
  comment_id: z.string().optional(),
  book_id: z.string().optional(),
});

const markItem = z.strictObject({
  id: z.string().describe("云端条目显示本地镜像编号。"),
  origin: z.enum(["remote", "local"]),
  kind: z.enum(["highlight", "bookmark", "note"]),
  book_id: z.string(),
  item_id: z.string(),
  para_index: z.int().optional(),
  quote_text: z.string(),
  note_text: z.string(),
  tags: z.array(z.string()),
  created_at: z.string(),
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
  readTool({
    name: "search_books",
    title: "搜索小说与热搜",
    description:
      "按书名、关键词或角色找小说，也可查看平台搜索趋势。按分类或榜单选书用 discover_catalog。",
    openWorld: true,
    input: z.strictObject({
      mode: z
        .enum(["search", "suggest", "hot", "cue", "character"])
        .default("search")
        .describe(
          "suggest 根据输入补全搜索词，cue 获取平台推荐的搜索提示词，character 查角色卡片。",
        ),
      query: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe(
          "当 mode 为 hot 或 cue 时无需填写，其他模式请提供关键词或角色名。",
        ),
      tab: z
        .enum(["all", "book", "fulltext"])
        .default("book")
        .describe(
          "仅搜书时生效。book 查书籍，fulltext 根据正文线索找书，返回的仍是书籍列表。",
        ),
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
            recommend_info: z.string().optional(),
            display_tags: z.array(z.string()).optional(),
            is_hot: z.boolean().optional(),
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
  readTool({
    name: "discover_catalog",
    title: "分类、书城与排行榜",
    description: "从分类树或书城排行榜选书，也可浏览短篇故事。",
    openWorld: true,
    input: z.strictObject({
      mode: z
        .enum(["categories", "category_books", "mall", "rank", "short_stories"])
        .describe(
          "mall 列出书城频道和榜单卡片，rank 查看指定榜单里的书，short_stories 只列出短篇供选读。",
        ),
      gender: z
        .enum(["male", "female"])
        .default("male")
        .describe("分类树所属频道。"),
      selection: selectionSchema
        .optional()
        .describe(
          "当 mode 为 category_books 时，请先用 categories 模式查分类，再把所选分类的整个 selection 对象原样传入，不要自行拼接。",
        ),
      personalized: z
        .boolean()
        .default(false)
        .describe("是否在书城展示个性化推荐，开启前需要连接账号。"),
      tab_type: z
        .int()
        .min(0)
        .max(50)
        .default(2)
        .describe("选择书城频道时，填写 channels 中对应的 tab_type。"),
      cell_id: z
        .string()
        .optional()
        .describe(
          "查看指定榜单时，请填写书城返回的 rank_cards 中对应的 cell_id。",
        ),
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
  readTool({
    name: "get_book",
    title: "书籍详情与链接解析",
    description:
      "从分享链接解析书号，或用书号查详情、作者、相似书和催更人数。可生成分享链接或读短篇正文，长篇章节列表用 get_directory。",
    openWorld: true,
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
        .describe(
          "related 查相似书，share 取分享文案和链接，short_url 生成短链，resolve_link 从链接解析书号。urge 查章节催更人数，short_story 读短篇正文。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "查询作品详情、相似书、催更人数或生成分享文案时，请提供书号。",
        ),
      item_id: idStr
        .optional()
        .describe(
          "查看催更人数时指定章节号。有本地目录时可省略，系统会选最后一章。",
        ),
      author_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          "查作者作品时请提供作者编号，也可以提供 book_id 让系统查找作者。",
        ),
      post_id: idStr.optional().describe("读短篇需提供短篇列表里的作品号。"),
      url: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe(
          "解析时传书页、分享链接或以 dragon1967:// 开头的番茄 App 链接，生成短链时传 https://changdunovel.com/wap/ 链接或改传 book_id。",
        ),
      offset: pageInput.offset.describe("跳过的相似书数。"),
      limit: pageInput.limit.describe("每页相似书数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      book: bookCard
        .extend({
          author_id: z.string(),
          tags: z.array(z.string()),
          read_count: z.int().optional(),
          read_count_text: z.string().optional(),
          listen_count: z.int().optional(),
          all_bookshelf_count: z.int().optional(),
          sub_abstract: z.string().optional(),
          role: z.string().optional(),
          exclusive: z.boolean().optional(),
          is_ebook: z.boolean().optional(),
          original_book_name: z.string().optional(),
          tts_status: z.string().optional(),
          gender: z.string().optional(),
          total_price: z.string().optional(),
          show_vip_tag: z.boolean().optional(),
          in_bookshelf: z.boolean().optional(),
          chase_book_state: z.string().optional(),
        })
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
        .strictObject({
          post_id: z.string(),
          title: z.string().optional(),
          relate_book_id: z.string().optional(),
          relate_item_id: z.string().optional(),
          text: z.string(),
        })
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
  readTool({
    name: "get_directory",
    title: "章节目录与摘要",
    description:
      "同步目录，查看版本和归档状态，批量查章节信息与平台摘要。逐段正文用 get_chapter。",
    openWorld: true,
    input: z.strictObject({
      mode: z
        .enum(["toc", "item_info", "summaries"])
        .default("toc")
        .describe(
          "toc 同步并列出章节目录，item_info 按章节编号批量查标题、版本等信息。",
        ),
      book_id: idStr.optional().describe("目录和摘要需指定书号。"),
      item_ids: z
        .array(idStr)
        .min(1)
        .max(50)
        .optional()
        .describe("批量查询章节信息或摘要时，请列出要查的章节编号。"),
      offset: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("从目录开头跳过多少章。"),
      limit: z.int().min(1).max(200).default(50).describe("每页显示的章节数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      mode: z.string(),
      book_id: z.string().optional(),
      total_chapters: z.int().optional(),
      archived_chapters: z.int().optional(),
      toc_md5: z.string().optional(),
      chapters: z
        .array(
          z.strictObject({
            item_id: z.string(),
            order: z.int().optional(),
            book_id: z.string().optional(),
            content_md5: z.string().optional(),
            summary_text: z.string().optional(),
            active_char_count: z.int().optional(),
            active_para_count: z.int().optional(),
            has_version_update: z.boolean().optional(),
            body_fetched_at: ms.optional(),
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
  readTool({
    name: "get_chapter",
    title: "章节正文阅读",
    description:
      "按段阅读单章正文与插图，优先使用归档版本，在线读取的正文会在本地归档。",
    openWorld: true,
    input: z.strictObject({
      item_id: idStr.describe("待读章节号。"),
      book_id: idStr
        .optional()
        .describe("如果本地还没有这章的记录，建议同时提供所属书籍的编号。"),
      offset: z.int().min(0).max(50000).default(0).describe("起始段落下标。"),
      limit: z
        .int()
        .min(1)
        .max(300)
        .default(120)
        .describe("希望读取的段落数。达到本页字数限制时会提前结束。"),
      max_chars: z
        .int()
        .min(500)
        .max(15000)
        .default(12000)
        .describe("本页希望读取多少字。"),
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
      paragraphs: z.array(
        z.strictObject({
          idx: z
            .int()
            .describe(
              "章内段落号，对应段评和标注的 para_index、进度的 paragraph_id。",
            ),
          text: z.string(),
        }),
      ),
      images: z.array(
        z.strictObject({ url: z.string(), alt: z.string().optional() }),
      ),
      version: z.string(),
      content_hash: z.string(),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "search_book_text",
    title: "书内全文搜索",
    description:
      "书内搜索只查上游接口，不查本地书库正文索引。按章汇总命中片段并缓存快照。离线查已建索引的正文或笔记用 search_library。",
    openWorld: true,
    input: z.strictObject({
      book_id: idStr.describe("检索书号。"),
      query: z.string().min(1).max(80).describe("关键词或原句。"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("跳过的命中章节数。"),
      limit: z
        .int()
        .min(1)
        .max(30)
        .default(10)
        .describe("每页按章合并后的命中项数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      book_id: z.string(),
      query: z.string(),
      total: z.int().describe("平台报告的命中量，按章合并后条数可能更少。"),
      local_fulltext_available: z
        .boolean()
        .describe(
          "表示该书是否已开启本地正文索引，不表示本次查询使用本地索引；离线检索正文请使用 search_library。",
        ),
      items: z.array(
        z.strictObject({
          item_id: z.string(),
          chapter_title: z.string(),
          snippet: z.string(),
        }),
      ),
      returned: z.int(),
      has_more: z.boolean().describe("仅表示本次聚合窗口内是否还有章节。"),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
      source: z
        .enum(["local_d1", "upstream"])
        .describe(
          "查询来源。upstream 表示实时上游查询，local_d1 表示本地结果快照缓存。",
        ),
    }),
  }),
  readTool({
    name: "list_community",
    title: "社区评论、书评与段评",
    description:
      "浏览公开书评、段评和书圈讨论，查看评论详情、可回复目标或段落互动热度。本人互动通知用 list_messages。",
    openWorld: true,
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
          "comment_detail",
        ])
        .describe(
          "para_counts 各段评论数，comment_detail 单条评论详情，其余按类型浏览；circle_forum 查书圈编号 forum_id。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "查看书评、划线、书摘、书圈、章评或段评时需要书号。如果本地已有章节记录，系统可自动补全。",
        ),
      item_id: idStr
        .optional()
        .describe(
          "查看章评、段评、各段评论数、弹幕或 circle_forum 时，请提供章节号。",
        ),
      item_version: z
        .string()
        .max(256)
        .optional()
        .describe(
          "请填写目录中的章节版本 version。查看段评或统计评论数时，系统会补查缺失的版本。",
        ),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("查段评需指定段落号。"),
      comment_id: idStr
        .optional()
        .describe("查看回复或查询单条评论详情时，填写对应评论编号。"),
      reply_space: z
        .enum(["book", "chapter", "paragraph", "sub_reply"])
        .default("book")
        .describe(
          "查回复时按父评论所在位置选择。要看某条回复下的嵌套回复（楼中楼），选 sub_reply，可用 ref_reply_id 指定那条回复。",
        ),
      ref_reply_id: idStr.optional().describe("楼中楼的目标回复号。"),
      author_user_id: z
        .string()
        .max(32)
        .optional()
        .describe("用 circle_forum 查询书圈编号时，可一并提供作者的用户编号。"),
      sort: z.enum(["hot", "latest"]).default("hot").describe("评论排序依据。"),
      cursor: z.string().max(512).optional().describe("续页游标。"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("从这个位置开始读取。如果同时提供了游标，以游标为准。"),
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
          z.strictObject({
            text: z.string(),
            para_index: z.int().optional(),
            item_id: z.string().optional(),
            comment_count: z.int().optional(),
            tag: z.string().optional(),
            tags: z.array(z.string()).optional(),
          }),
        )
        .optional(),
      topics: z
        .array(z.strictObject({ topic_id: z.string(), title: z.string() }))
        .optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      next_cursor: z
        .string()
        .nullable()
        .describe("优先按游标续页，为空时还需看 next_offset。"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "list_messages",
    title: "消息中心与通知",
    description:
      "查询本人账号的未读汇总、系统通知、评论与提及、话题互动和点赞收藏消息。查看书籍公开书评或段评请用 list_community。",
    openWorld: true,
    input: z.strictObject({
      view: z
        .enum(["summary", "notifications", "comments", "topics", "likes"])
        .default("summary")
        .describe(
          "选择查询视图：未读汇总、系统通知、评论提及、话题互动或点赞收藏记录。",
        ),
      cursor: z
        .string()
        .max(512)
        .optional()
        .describe(
          "续页游标；汇总视图无需填写，其余视图填入上次返回的下一页游标。",
        ),
      limit: z
        .int()
        .min(1)
        .max(50)
        .default(20)
        .describe("每页返回的消息条数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      unread: z
        .strictObject({
          total: z.int(),
          comments: z.int(),
          likes: z.int(),
          topics: z.int(),
          notifications: z.int(),
          fans: z.int().optional(),
          im: z.int().optional(),
        })
        .optional(),
      items: z.array(messageItem).optional(),
      returned: z.int(),
      has_more: z.boolean(),
      next_cursor: z.string().nullable(),
      ...baseOutputShape,
    }),
  }),
  writeTool({
    name: "post_community",
    title: "发布评论与互动",
    description:
      "发布书评或段评、回复、赞踩，或删除本人评论与回复，操作前确认目标和影响。结果不明时不重发，评论与回复可查 list_community，赞踩可能无法核实。",
    idempotent: false,
    destructive: true,
    openWorld: true,
    confirmation: "caller",
    input: z.strictObject({
      action: z
        .enum([
          "add_book_review",
          "add_para_comment",
          "add_reply",
          "react",
          "delete_comment",
          "delete_reply",
        ])
        .describe("发布段评或书评、回复与赞踩外，也可删除本人评论或本人回复。"),
      book_id: idStr
        .optional()
        .describe(
          "发书评或段评时请提供书号。回复评论时，如果本地没有该章对应的书号，也需要填写。",
        ),
      item_id: idStr
        .optional()
        .describe("发段评或回复评论时，请提供对应的章节编号。"),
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
        .describe("发布书评、段评或回复时填写正文；表态与删除操作无需填写。"),
      score: z
        .int()
        .min(0)
        .max(10)
        .refine((v) => v % 2 === 0)
        .optional()
        .describe(
          "10 分制偶数值（5 星=10、4 星=8、3 星=6），取 0/2/4/6/8/10。",
        ),
      reply_to_comment_id: idStr
        .optional()
        .describe("回复时填写原评论的 comment_id。"),
      reply_to_user_id: idStr
        .optional()
        .describe("回复时填写原评论作者的 author_user_id。"),
      object_id: idStr
        .optional()
        .describe("赞踩或取消时，请填写目标评论的 comment_id。"),
      reaction: z
        .enum(["like", "unlike", "dislike", "undislike"])
        .optional()
        .describe("unlike 取消点赞，dislike 点踩，undislike 取消点踩。"),
      comment_id: idStr.optional().describe("删除评论时填写待删评论的编号。"),
      reply_id: idStr.optional().describe("删除回复时填写待删回复的编号。"),
      parent_comment_id: idStr
        .optional()
        .describe("删除回复时填写待删回复所属父评论的编号。"),
    }),
    output: z.strictObject({
      action: z.string(),
      ok: z.literal(true),
      comment_id: z.string().optional(),
      reply_id: z.string().optional(),
      parent_comment_id: z.string().optional(),
      service_id: z.int().optional(),
      object_id: z.string().optional(),
      reaction: z.string().optional(),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "list_shelf",
    title: "书架与阅读历史",
    description:
      "查看个人书架分组、追更列表或阅读历史，对照最新章节与当前阅读位置。精确段落用 get_progress。",
    openWorld: true,
    input: z.strictObject({
      view: z
        .enum(["shelf", "history", "chase"])
        .default("shelf")
        .describe("选择个人书架、阅读历史或追更列表。"),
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
  writeTool({
    name: "update_shelf",
    title: "管理个人书架",
    description:
      "确认书目和操作后调整书架、分组或追更，移出不影响本地归档和笔记。追更每次限五本，结果不明先查 list_shelf。",
    idempotent: false,
    destructive: true,
    openWorld: true,
    confirmation: "caller",
    input: z.strictObject({
      action: z
        .enum(["add", "remove", "move_group", "add_chase", "remove_chase"])
        .describe("书架变更或追更开关方向；加入追更与取消追更需明确区分。"),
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
  readTool({
    name: "get_progress",
    title: "查询阅读进度",
    description:
      '查询阅读进度。all 同步近期精确位置，book 未命中时自动按单书补查，结果中的 precision 区分段落级与章节级。查不到不代表未读，可用 view="read_chapters" 查已读章节。',
    openWorld: false,
    input: z.strictObject({
      view: z
        .enum(["all", "book", "read_chapters"])
        .default("all")
        .describe(
          "book 查询一本书读到了哪一段，read_chapters 列出这本书已读的章节编号。",
        ),
      book_id: idStr
        .optional()
        .describe("查询单本书的进度或已读章节时，请指定书号。"),
      offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
      limit: z.int().min(1).max(100).default(30).describe("每页条数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string(),
      items: z.array(progressItem).optional(),
      total_chapters: z.int().optional(),
      read_count: z.int().optional().describe("本次上游快照去重后的已读章数。"),
      read_item_ids: z
        .array(z.string())
        .optional()
        .describe("已读章节编号，缺项不证明未读。"),
      returned: z.int(),
      has_more: z.boolean(),
      next_offset: z.int().nullable(),
      ...baseOutputShape,
    }),
  }),
  writeTool({
    name: "put_progress",
    title: "同步阅读进度",
    description:
      "确认后上传单书阅读位置，可能覆盖原进度。成功后按阅读时间更新本地副本，核对用 get_progress。",
    idempotent: false,
    destructive: true,
    openWorld: false,
    confirmation: "caller",
    input: z.strictObject({
      book_id: idStr.describe("章节所属书号。"),
      item_id: idStr.describe("读到的章节号。"),
      paragraph_id: z
        .int()
        .min(0)
        .max(50000)
        .describe("读到的段落位置，填 get_chapter 返回的 idx。"),
      total_paragraphs: z
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe(
          "本章共有多少段，可填写 get_chapter 返回的 total_paragraphs，也可由本地归档补全。",
        ),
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
      progress_rate: z
        .number()
        .describe(
          "按段落位置估算的章内比例，缺少总段数时采用已知段数或当前位置加一。",
        ),
      read_timestamp_ms: z.int(),
      synced_to_app: z
        .boolean()
        .describe("已成功上传，较旧记录可能未改本地进度。"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "list_marks",
    title: "划线书签与笔记",
    description:
      "合并查看个人云端标注和本地笔记，可按书统计。社区热门划线用 list_community。",
    openWorld: true,
    input: z.strictObject({
      view: z
        .enum(["books", "items"])
        .default("items")
        .describe("按书统计标注数量，或选 items 逐条查看标注明细。"),
      book_id: idStr
        .optional()
        .describe(
          "只看某本书的标注明细时，填写该书的编号。若来源包含远端，系统还会同步这本书的标注。",
        ),
      origin: z
        .enum(["all", "remote", "local"])
        .default("all")
        .describe("选择标注的来源。只看本地记录时不会联网。"),
      kind: z
        .enum(["all", "highlight", "bookmark", "note"])
        .default("all")
        .describe("highlight 只筛选个人划线，不含社区热门划线。"),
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
            author: z.string().optional(),
            cover_url: z.string().optional(),
            last_mark_at: z
              .string()
              .optional()
              .describe("镜像内最近标注时间，ISO 格式。"),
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
  writeTool({
    name: "put_mark",
    title: "本地与云端标注",
    description:
      "本地可编辑标注，云端仅可新增或删除划线、书签和笔记。写前确认目标，云端结果不明先查 list_marks。",
    idempotent: false,
    destructive: true,
    openWorld: true,
    confirmation: "caller",
    input: z.strictObject({
      scope: z
        .enum(["local", "remote"])
        .default("local")
        .describe("写入位置：仅本地或番茄云端；远端写入不改动本地私有笔记。"),
      action: z
        .enum(["upsert", "delete"])
        .describe("upsert 可新建或更新本地标注，云端仅可新建。"),
      mark_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          "删除或更新本地标注时填已有编号；远端删除填远端镜像编号，远端新建不要填写。",
        ),
      kind: z
        .enum(["highlight", "bookmark", "note"])
        .optional()
        .describe(
          "highlight 表示个人划线。本地更新省略时沿用原类型，新建省略时为笔记。",
        ),
      book_id: idStr
        .optional()
        .describe("新建标注时需要书号，更新时可以沿用原书号。"),
      item_id: idStr
        .optional()
        .describe("标注所属的章节编号，更新时可沿用原章节。"),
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
      mark_id: z.string().describe("云端标注显示本地镜像编号。"),
      deleted: z.boolean().optional(),
      mark: markItem.optional(),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "search_library",
    title: "本地书库离线检索",
    description: "离线搜索本地书目、章节标题和笔记，正文仅检索已建索引的部分。",
    openWorld: false,
    input: z.strictObject({
      query: z
        .string()
        .min(1)
        .max(100)
        .describe("输入要查找的词句。匹配到正文时会返回原文片段。"),
      scope: z
        .enum(["all", "books", "chapters", "bodies", "marks"])
        .default("all")
        .describe(
          "books 查书籍信息，chapters 只查章节标题，bodies 查已建索引的正文，marks 查标注中的摘录、笔记和标签。",
        ),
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
      source: z
        .enum(["local_d1"])
        .describe("查询来源。local_d1 表示纯本地书库检索。"),
    }),
  }),
  readTool({
    name: "get_library_status",
    title: "账号与书库状态",
    description:
      "查看账号连接、同步和备份时间、索引占用与归档进度。若账号需要重新连接，请将 account.connect_url 发给用户。",
    openWorld: false,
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
        connected_at: ms.optional(),
        auth_method: z.enum(["qr", "cookie"]).optional(),
        last_error_code: z.string().optional(),
        connect_url: z.string(),
      }),
      library: z.strictObject({
        total_books: z.int(),
        shelf_books: z.int(),
        archived_chapters: z.int(),
        fulltext_indexed_books: z.int(),
        local_marks: z.int(),
        shelf_fetched_at: ms.optional(),
        progress_fetched_at: ms.optional(),
        history_fetched_at: ms.optional(),
        marks_fetched_at: ms.optional(),
        chapter_body_fts_bytes: z.int(),
        batch_backoff_until: ms.optional(),
        snapshot_week: z.string().optional(),
        snapshot_at: ms.optional(),
      }),
      jobs: z
        .array(jobSummary)
        .describe("最近更新的归档任务，单书进度以 book_status 为准。"),
      book_status: z
        .strictObject({
          book_id: z.string(),
          title: z.string().optional(),
          creation_status: z.string().optional(),
          latest_chapter_title: z.string().optional(),
          latest_chapter_at: ms.optional(),
          detail_fetched_at: ms.optional(),
          toc_fetched_at: ms.optional(),
          total_chapters: z.int(),
          archived_chapters: z.int(),
          fulltext_indexed: z
            .boolean()
            .describe("索引开关开启不保证正文全部入索引。"),
          job: jobSummary.optional(),
        })
        .optional(),
      ...baseOutputShape,
    }),
  }),
  writeTool({
    name: "manage_library",
    title: "整书归档与索引",
    description:
      "按书管理后台归档任务和全文索引。清空会永久删除该书正文及索引，须确认书号和影响。",
    idempotent: false,
    destructive: true,
    openWorld: true,
    confirmation: "caller_and_precondition",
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
        .describe(
          "step_archive 同步推进一片归档，完成这片后返回。disable_fulltext_index 只移除正文索引，purge_book_bodies 清空本地正文及其索引。",
        ),
      book_id: idStr.describe("操作书号。"),
      start_order: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("从目录中哪一章开始归档，填写该章从零开始的序号 order。"),
      end_order: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe(
          "归档在这个章节序号之前结束，不包含该章。不填则一直归档到书末。",
        ),
      build_fulltext_index: z
        .boolean()
        .default(true)
        .describe("开始归档时是否同步建全文索引。"),
      confirm_purge: z
        .boolean()
        .default(false)
        .describe("只有确认要清空正文和索引时，才将此项设为 true。"),
    }),
    output: z.strictObject({
      action: z.string(),
      book_id: z.string(),
      job: jobSummary.optional(),
      indexed_chapters: z.int().optional(),
      purged_objects: z
        .int()
        .optional()
        .describe("清理的正文对象数，可能包含同章多个版本。"),
      ...baseOutputShape,
    }),
  }),
] as const;

export type ToolName = (typeof tools)[number]["name"];
type ToolByName<N extends ToolName> = Extract<
  (typeof tools)[number],
  { name: N }
>;
export type ToolArgs<N extends ToolName> = z.output<
  ToolByName<N>["inputSchemaObj"]
>;
export type ToolInput<N extends ToolName> = z.input<
  ToolByName<N>["inputSchemaObj"]
>;
export type ToolData<N extends ToolName> = z.input<ToolByName<N>["output"]>;
export type TomatoHandlerOutcome<N extends ToolName> = {
  data: ToolData<N>;
  trace: string[];
  refreshErrorCode?: string | null;
};
