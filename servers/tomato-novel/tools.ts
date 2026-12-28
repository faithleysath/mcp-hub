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
    .describe("列表分页的起始跳过条数，续页传上一页返回的 next_offset。"),
  limit: z.int().min(1).max(50).default(15).describe("每页返回的条目数。"),
};
const forceInput = z
  .boolean()
  .default(false)
  .describe(
    "跳过新鲜度窗口与已存快照，强制从番茄重新拉取；上游失败时仍可能回退旧数据。",
  );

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
  category_id: z
    .string()
    .describe("分类编号，取自 categories 返回项的 selection。"),
  category_type: z
    .string()
    .optional()
    .describe("分类类型代码，随返回的 selection 原样透传。"),
  genre_type: z
    .string()
    .optional()
    .describe("题材类型代码，按返回的 selection 原样透传，勿编造。"),
  query_gender: z
    .string()
    .optional()
    .describe("筛选性别代码，原样保留自返回的 selection。"),
  selected_items: z
    .string()
    .optional()
    .describe("已选筛选条件的序列化令牌，原样回传自 selection。"),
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
    description:
      "按关键词搜公开小说、查联想词、看热搜、取提示词或搜角色卡片。想找某本书先查这里拿 book_id；要在已知书内找具体句子改用 search_book_text。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["search", "suggest", "hot", "cue", "character"])
        .default("search")
        .describe(
          "search 搜书、suggest 联想补全、hot 热搜榜、cue 提示词、character 角色卡片。",
        ),
      query: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe(
          "search、suggest、character 模式的检索词或角色名；hot 与 cue 忽略此参数。",
        ),
      tab: z
        .enum(["all", "book", "fulltext"])
        .default("book")
        .describe(
          "仅 search 模式生效：all 综合、book 按书籍、fulltext 按正文线索。",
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
    description:
      "浏览小说分类树、按分类筛选书籍、逛书城频道与榜单卡片、看短篇故事列表。先拿分类 selection 或书城 rank_cards 的 cell_id，再进对应模式拉书。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["categories", "category_books", "mall", "rank", "short_stories"])
        .describe(
          "categories 分类树、category_books 分类筛书、mall 书城频道、rank 指定榜单、short_stories 短篇。",
        ),
      gender: z
        .enum(["male", "female"])
        .default("male")
        .describe(
          "categories 模式选择频道：male 男频、female 女频；其余模式忽略。",
        ),
      selection: selectionSchema
        .optional()
        .describe(
          "category_books 模式使用，取 categories 返回项里的 selection 对象原样传入。",
        ),
      personalized: z
        .boolean()
        .default(false)
        .describe(
          "mall 模式是否混入已连接账号的个性化推荐；开启需账号已连接。",
        ),
      tab_type: z
        .int()
        .min(0)
        .max(50)
        .default(2)
        .describe(
          "mall 模式的书城频道编号，可换传 mall 返回的 channels 项中的 tab_type。",
        ),
      cell_id: z
        .string()
        .optional()
        .describe("rank 模式的榜单编号，取自 mall 模式返回的 rank_cards 项。"),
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
    title: "书籍详情与链接解析",
    description:
      "查书籍简介与标签、相似书、作者作品、分享文案、生成短链、催更人数、短篇正文，或解析书籍与短链地址拿到标准 book_id。",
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
        .describe(
          "detail 详情、related 相似、author 作者、share 分享、short_url 短链、urge 催更、short_story 短篇正文、resolve_link 解析链接。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "detail、related、share、urge 的书籍编号；author 未给 author_id 时据此反查，short_url 未给 url 时也可用。",
        ),
      item_id: idStr
        .optional()
        .describe(
          "urge 指定催更章节编号（取自 get_directory）；省略且本地有归档时取最后一章。",
        ),
      author_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          "author 模式的作者编号，取书籍卡片的 author_id；未传时改用 book_id 反查。",
        ),
      post_id: idStr
        .optional()
        .describe(
          "short_story 模式的短篇编号，取自 discover_catalog 的 short_stories。",
        ),
      url: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe(
          "resolve_link 传书籍页或分享短链；short_url 可传 https://changdunovel.com/wap/ 链接，省略则按 book_id 生成。",
        ),
      offset: pageInput.offset.describe(
        "related 视图的相似书分页起点，续页传上一页 next_offset。",
      ),
      limit: pageInput.limit.describe("related 视图每页返回的相似书条数。"),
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
      "同步并分页读取章节目录（含版本号与归档状态），或按章节编号批量查标题元信息、拉取平台章节摘要。返回的 item_id 用于读正文与段评。",
    annotations: ro,
    input: z.strictObject({
      mode: z
        .enum(["toc", "item_info", "summaries"])
        .default("toc")
        .describe(
          "toc 同步目录并分页读取、item_info 批量查章节元信息、summaries 拉取章节摘要。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "toc 与 summaries 的目标书籍编号；item_info 可省略以辅助定位。",
        ),
      item_ids: z
        .array(idStr)
        .min(1)
        .max(50)
        .optional()
        .describe(
          "item_info 与 summaries 的章节编号列表，取自目录或书内搜索结果的 item_id。",
        ),
      offset: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("toc 模式的章节跳过条数，续页传上一页 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(200)
        .default(50)
        .describe("toc 模式每页返回的章节条数。"),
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
    description:
      "分页读取单章清洁正文段落与插图，优先返回已永久归档的正文。每段带稳定 idx，可直接作为段评、本地笔记与阅读进度的段落锚点。",
    annotations: ro,
    input: z.strictObject({
      item_id: idStr.describe(
        "章节编号，取自 get_directory、search_book_text 或链接解析结果。",
      ),
      book_id: idStr
        .optional()
        .describe(
          "所属书籍编号；本地已知该章时自动补全，直读陌生章节时建议一并传入。",
        ),
      offset: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe("段落起始下标，续页传上一页返回的 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(300)
        .default(120)
        .describe("本页目标段落数；若先触达字数预算会提前结束。"),
      max_chars: z
        .int()
        .min(500)
        .max(15000)
        .default(12000)
        .describe("本页正文的字符预算；未读完时用 next_offset 继续翻页。"),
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
      "在指定一本书内做番茄实时正文搜索，按章节汇总命中片段。适合搜未归档新书或刚更新章节；查已归档书库或离线笔记改用 search_library。",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr.describe("目标书籍编号，取自 search_books 或 get_book。"),
      query: z.string().min(1).max(80).describe("在书内查找的关键词或短语。"),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("命中条目的起始跳过数，续页传上一页 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(30)
        .default(10)
        .describe("每页返回的命中条目数。"),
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
      "读书评、章评、段评及分段计数、弹幕、楼中楼回复、热门划线、书摘和书圈动态。返回的 comment_id 与 author_user_id 供回复和互动使用。",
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
        .describe(
          "信息流类型：书评、章评、段评、段评计数、弹幕、回复、热门划线、书摘，或书圈话题/评论/编号。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "书评、划线、书摘、书圈类及章评、段评使用；circle_forum 还需配 item_id，replies 可省略。",
        ),
      item_id: idStr
        .optional()
        .describe(
          "章评、段评、段评计数、弹幕与 circle_forum 的章节编号，取自 get_directory。",
        ),
      item_version: z
        .string()
        .max(256)
        .optional()
        .describe(
          "章节版本串，取目录项 version；段评或段评数省略时自动补查，版本对得上结果更准。",
        ),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe(
          "para_comments 的目标段落号，取 get_chapter 返回段落的 idx。",
        ),
      comment_id: idStr
        .optional()
        .describe("replies 的父评论编号，取自评论结果的 comment_id。"),
      reply_space: z
        .enum(["book", "chapter", "paragraph", "sub_reply"])
        .default("book")
        .describe(
          "replies 的父级空间：书评 book、章评 chapter、段评 paragraph、楼中楼 sub_reply。",
        ),
      ref_reply_id: idStr
        .optional()
        .describe("reply_space 为 sub_reply 时指定目标嵌套回复编号。"),
      author_user_id: z
        .string()
        .max(32)
        .optional()
        .describe(
          "circle_forum 按作者筛选圈子内容时传，取评论项的 author_user_id。",
        ),
      sort: z
        .enum(["hot", "latest"])
        .default("hot")
        .describe("评论排序：hot 按热度、latest 按最新。"),
      cursor: z
        .string()
        .max(512)
        .optional()
        .describe(
          "上一页返回的 next_cursor 原样回传；传入后以其中游标与位置续页，保持筛选不变。",
        ),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe(
          "未传 cursor 时的起始下标；同时传 cursor 时位置以 cursor 内记录为准。",
        ),
      limit: z
        .int()
        .min(1)
        .max(50)
        .default(20)
        .describe("每页返回的评论或话题条数。"),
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
      "用已连接番茄账号发书评、发段评、回复评论或赞踩。公开写操作绝不自动重试；超时或中断先用 list_community 核实是否已发布，避免重复刷屏。",
    annotations: writeAnno(false, false, true),
    input: z.strictObject({
      action: z
        .enum(["add_book_review", "add_para_comment", "add_reply", "react"])
        .describe(
          "add_book_review 发书评、add_para_comment 发段评、add_reply 回复、react 赞踩。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "add_book_review 与 add_para_comment 的书籍编号；add_reply 未传时尝试按本地章节反查。",
        ),
      item_id: idStr
        .optional()
        .describe(
          "add_para_comment 与 add_reply 的目标章节编号，取自 get_directory。",
        ),
      para_index: z
        .int()
        .min(0)
        .max(10000)
        .optional()
        .describe("add_para_comment 的被评段落号，取 get_chapter 返回的 idx。"),
      para_content: z
        .string()
        .max(500)
        .optional()
        .describe(
          "add_para_comment 或 add_reply 的引用原文；省略且该段已归档时按 para_index 自动摘取。",
        ),
      text: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe("add_book_review、add_para_comment、add_reply 的正文内容。"),
      score: z
        .int()
        .min(0)
        .max(10)
        .refine((v) => v % 2 === 0)
        .optional()
        .describe("add_book_review 的书评打分，只收偶数分值表示星级。"),
      reply_to_comment_id: idStr
        .optional()
        .describe(
          "add_reply 的目标评论编号，取自 list_community 的 comment_id。",
        ),
      reply_to_user_id: idStr
        .optional()
        .describe("add_reply 的目标评论作者编号，取评论项的 author_user_id。"),
      object_id: idStr
        .optional()
        .describe("react 的目标评论编号，取自 list_community 的 comment_id。"),
      reaction: z
        .enum(["like", "unlike", "dislike", "undislike"])
        .optional()
        .describe(
          "react 的互动类型：like 赞、unlike 取消赞、dislike 踩、undislike 取消踩。",
        ),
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
    description:
      "读取已连接个人账号的书架分组或阅读历史，并补充本地已归档章节数；上游拉取失败时可回退已存书架或快照。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["shelf", "history"])
        .default("shelf")
        .describe("shelf 读书架与分组、history 读最近阅读历史。"),
      group_name: z
        .string()
        .max(64)
        .optional()
        .describe(
          "shelf 视图按分组名过滤，候选分组名见本工具返回的 groups；history 忽略。",
        ),
      enrich: z
        .boolean()
        .default(true)
        .describe("shelf 视图对本地缺书名的条目是否向上游补查标题。"),
      ...pageInput,
      limit: z
        .int()
        .min(1)
        .max(100)
        .default(30)
        .describe("每页返回的书籍条数。"),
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
    description:
      "在已连接账号的书架中加书、移出书籍或移动分组。remove 只移出线上书架，不删除本地已归档正文与笔记。",
    annotations: writeAnno(true, true, true),
    input: z.strictObject({
      action: z
        .enum(["add", "remove", "move_group"])
        .describe(
          "add 加入书架、remove 移出书架（保留本地归档与笔记）、move_group 移动分组。",
        ),
      book_ids: z
        .array(idStr)
        .min(1)
        .max(20)
        .describe(
          "目标书籍编号列表，取自 search_books 或 list_shelf 的 book_id。",
        ),
      group_name: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          "move_group 的目标分组名，可取 list_shelf 返回的 groups 项。",
        ),
      group_id: z
        .string()
        .max(32)
        .optional()
        .describe("move_group 可选附带的分组编号，用于精确指定分组。"),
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
    description:
      "读取已连接账号的段落级阅读进度或单书已读章节列表。进度镜像保存在本地，拉取失败且有本地记录时降级返回并标记。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["all", "book", "read_chapters"])
        .default("all")
        .describe(
          "all 全部书籍进度、book 单书进度、read_chapters 单书已读章节编号列表。",
        ),
      book_id: idStr
        .optional()
        .describe(
          "book 与 read_chapters 视图的目标书籍编号，取自 list_shelf 或 search_books。",
        ),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("列表起始跳过条数，续页传上一页 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(100)
        .default(30)
        .describe("每页返回的进度或章节编号条数。"),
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
    description:
      "把段落级阅读进度上传到已连接的番茄账号并同步更新本地进度镜像。远端写入失败会直接报错，不会伪造同步成功。",
    annotations: writeAnno(true, false, true),
    input: z.strictObject({
      book_id: idStr.describe("书籍编号，与 item_id 对应的所属书一致。"),
      item_id: idStr.describe(
        "读到章节的编号，取自 get_directory 或 get_chapter。",
      ),
      paragraph_id: z
        .int()
        .min(0)
        .max(50000)
        .describe("读到的段落号，直接取 get_chapter 返回段落的 idx。"),
      total_paragraphs: z
        .int()
        .min(1)
        .max(50000)
        .optional()
        .describe(
          "本章总段落数，取 get_chapter 的 total_paragraphs；省略时优先用本地归档段落数。",
        ),
      paragraph_offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("段内已读到的字符偏移位置，从段首起算。"),
      read_timestamp_ms: z
        .int()
        .min(1_600_000_000_000)
        .optional()
        .describe(
          "阅读发生的毫秒级时间戳；早于本地已存时间戳时不会覆盖本地较新进度。",
        ),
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
    description:
      "合并查看番茄账号的远端划线、书签与本地笔记。指定 book_id 时同步该书远端标注；远端不可达时回退本地记录并标明降级。",
    annotations: ro,
    input: z.strictObject({
      view: z
        .enum(["books", "items"])
        .default("items")
        .describe("books 按书汇总划线/书签/笔记数量，items 返回具体标注条目。"),
      book_id: idStr
        .optional()
        .describe(
          "items 视图限定单书并在 origin 非 local 时同步该书远端标注；view=books 时不生效。",
        ),
      origin: z
        .enum(["all", "remote", "local"])
        .default("all")
        .describe(
          "来源筛选：all 远端与本地合并、remote 只看远端、local 只看本地且不请求上游。",
        ),
      kind: z
        .enum(["all", "highlight", "bookmark", "note"])
        .default("all")
        .describe(
          "标注类型筛选：highlight 划线、bookmark 书签、note 笔记、all 全部。",
        ),
      offset: z
        .int()
        .min(0)
        .max(10000)
        .default(0)
        .describe("结果起始跳过条数，续页传上一页 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(100)
        .default(30)
        .describe("每页返回的书籍或标注条数。"),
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
    description:
      "纯本地新建、修改或软删除个人划线、书签与笔记，绝不写入番茄远端，也不能覆盖或删除远端标注。删除只是本地隐藏并移出检索索引。",
    annotations: writeAnno(false, true, false),
    input: z.strictObject({
      action: z
        .enum(["upsert", "delete"])
        .describe("upsert 新建或更新本地标注、delete 软删除本地标注。"),
      mark_id: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          "delete 的目标本地编号；upsert 传已有本地编号则更新，留空生成新编号，远端编号会被拒绝。",
        ),
      kind: z
        .enum(["highlight", "bookmark", "note"])
        .default("note")
        .describe(
          "upsert 的标注类型：highlight 划线、bookmark 书签、note 笔记；更新时省略沿用原类型。",
        ),
      book_id: idStr
        .optional()
        .describe("upsert 新建时的书籍编号；更新已有标注时省略可沿用原书。"),
      item_id: idStr
        .optional()
        .describe(
          "upsert 的章节编号，取自 get_directory；更新时省略沿用原章节。",
        ),
      para_index: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe(
          "upsert 关联的段落号，取 get_chapter 的 idx；整章书签可省略。",
        ),
      quote_text: z
        .string()
        .max(2000)
        .optional()
        .describe("upsert 摘录的原文片段，便于离线回看并纳入本地检索。"),
      note_text: z
        .string()
        .max(4000)
        .optional()
        .describe("upsert 的个人批注内容；纯划线或书签可不填。"),
      tags: z
        .array(z.string().min(1).max(32))
        .max(10)
        .optional()
        .describe("upsert 的自定义标签列表，会进入本地笔记索引。"),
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
    description:
      "离线检索本地永久书库的书籍信息、章节标题、个人笔记和已建索引的正文，不访问番茄上游。查未归档或刚更新的单书正文改用 search_book_text。",
    annotations: roLocal,
    input: z.strictObject({
      query: z
        .string()
        .min(1)
        .max(100)
        .describe("中文或英文关键词；正文命中会核对原文并返回 snippet 片段。"),
      scope: z
        .enum(["all", "books", "chapters", "bodies", "marks"])
        .default("all")
        .describe(
          "检索对象：all 全部、books 书籍信息、chapters 章节标题、bodies 已索引正文、marks 标注笔记。",
        ),
      book_id: idStr
        .optional()
        .describe("把检索收窄到单本书时传目标书籍编号。"),
      offset: z
        .int()
        .min(0)
        .max(2000)
        .default(0)
        .describe("结果起始跳过条数，续页传上一页 next_offset。"),
      limit: z
        .int()
        .min(1)
        .max(20)
        .default(10)
        .describe("每页返回的命中条数。"),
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
    description:
      "查看番茄账号连接状态与连接入口 connect_url、书库规模、全文索引覆盖和最近归档任务。个人工具报未连接或凭证失效时先调本工具。",
    annotations: ro,
    input: z.strictObject({
      book_id: idStr
        .optional()
        .describe(
          "额外返回该书的归档章数、索引开关与任务详情；省略则只看书库整体状态。",
        ),
      verify_account: z
        .boolean()
        .default(false)
        .describe(
          "传 true 时向上游实时校验登录态并刷新状态；省略则只读本地已知状态。",
        ),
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
      "管理单书整书归档任务、开关全文索引或清空本地已归档正文。归档在后台分批推进，进度看 get_library_status；清空正文需显式确认且不可恢复。",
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
        .describe(
          "归档启停、恢复、取消、step_archive 立即同步推进一片，或全文索引开关、purge_book_bodies 清空本地正文。",
        ),
      book_id: idStr.describe("目标书籍编号；每个动作只作用于这一本书。"),
      start_order: z
        .int()
        .min(0)
        .max(50000)
        .default(0)
        .describe(
          "start_archive 的起始章节位置，取目录项 order（从 0 编号）；省略从第一章开始。",
        ),
      end_order: z
        .int()
        .min(0)
        .max(50000)
        .optional()
        .describe(
          "start_archive 的结束章节边界（不含 order 等于此值的章节）；省略则归档到全书末尾。",
        ),
      build_fulltext_index: z
        .boolean()
        .default(true)
        .describe(
          "start_archive 时是否同步把归档正文纳入全文索引，供 search_library 离线检索。",
        ),
      confirm_purge: z
        .boolean()
        .default(false)
        .describe(
          "purge_book_bodies 的防误删确认；显式传 true 才会删除本地正文与索引。",
        ),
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
