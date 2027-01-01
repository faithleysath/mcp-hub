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
  latest_chapter_id: z
    .string()
    .optional()
    .describe("最新章节号，保留数字字符串"),
  latest_chapter_title: z.string().optional().describe("最近发布的章节名"),
  latest_chapter_at: ms.optional().describe("最近更新的毫秒时间戳"),
};
const bookCard = z.strictObject({
  book_id: z.string().describe("书号可能超出安全整数精度，保留数字字符串。"),
  title: z.string().describe("平台展示书名"),
  author: z.string().describe("作品署名"),
  author_id: z.string().optional().describe("作者账号编号，按字符串保留"),
  cover_url: z.string().describe("封面图片地址"),
  abstract: z.string().describe("作品内容简介"),
  category: z.string().describe("平台归类名称"),
  score: z.number().optional().describe("平台展示评分"),
  word_count: z.int().optional().describe("作品累计字数"),
  chapter_count: z.int().optional().describe("作品已发布章节数"),
  tags: z.array(z.string()).optional().describe("平台题材标签"),
  ...latestChapter,
  creation_status: z.string().optional().describe("平台连载或完结状态"),
});

const selectionSchema = z.strictObject({
  category_id: z.string().describe("分类编号。"),
  category_type: z.string().optional().describe("分类类型代码。"),
  genre_type: z.string().optional().describe("题材代码。"),
  query_gender: z.string().optional().describe("性别筛选代码。"),
  selected_items: z.string().optional().describe("已选条件的编码串。"),
});

const profileTab = z.strictObject({
  tab_type: z.int().describe("本次主页返回的标签编号"),
  name: z.string().describe("标签名"),
  total: z.int().optional().describe("平台标注的条目数"),
});
const commentItem = z.strictObject({
  comment_id: z.string().describe("平台评论编号，区别于回复编号"),
  text: z.string().describe("评论正文"),
  author_name: z.string().describe("发言者昵称"),
  like_count: z.int().describe("收到的点赞次数"),
  reply_count: z.int().describe("当前评论下的回复条数"),
  para_index: z.int().optional().describe("从零起算的段落位置"),
  author_user_id: z.string().optional().describe("发言者账号编号"),
  service_id: z.int().optional().describe("评论所属业务类型码"),
  comment_type: z.int().optional().describe("平台评论类型码"),
  disagree_count: z.int().optional().describe("踩数"),
  has_author_digg: z.boolean().optional().describe("作者是否点赞"),
  can_user_del: z.boolean().optional().describe("平台是否允许当前用户删除"),
  create_timestamp: z.int().optional().describe("平台记录的原始发表时间戳"),
  score: z.number().optional().describe("评论附带的作品评分"),
  score_suffix_text: z.string().optional().describe("评分后的展示文案"),
  read_duration: z.int().optional().describe("平台记录的阅读时长原值"),
  listen_duration: z.int().optional().describe("平台记录的听读时长原值"),
  show_pv: z.int().optional().describe("内容累计展示次数"),
  forwarded_count: z.int().optional().describe("内容被转发次数"),
  read_item_count: z.int().optional().describe("已阅读的章节数"),
  addition_comment: z.string().optional().describe("原评论的补充内容"),
  is_author: z.boolean().optional().describe("发言者是否为作品作者"),
  is_author_stick: z.boolean().optional().describe("是否由作者置顶"),
  is_vip: z.boolean().optional().describe("发言者是否有会员标识"),
  is_official_cert: z.boolean().optional().describe("发言者是否官方认证"),
  read_book_count: z.int().optional().describe("发言者已读作品数"),
  image_count: z.int().optional().describe("评论附图张数"),
  reply_to_comment_id: z.string().optional().describe("被回复的原评论编号"),
  reply_to_reply_id: z.string().optional().describe("被回复的楼内条目编号"),
  reply_to_user: z.string().optional().describe("回复对象的昵称"),
  sub_reply: z.array(z.string()).optional().describe("楼内回复摘录"),
});

const shelfItem = z.strictObject({
  asterisked: z.boolean().optional().describe("实时书架返回的星标"),
  shelf_tags: z.array(z.string()).optional().describe("实时书架标签"),
  book_id: z.string().describe("平台书号，保留数字字符串"),
  title: z.string().describe("平台展示书名"),
  author: z.string().describe("作品署名"),
  group_name: z.string().optional().describe("作品所在的书架分组名"),
  group_id: z.string().optional().describe("平台书架分组编号"),
  add_shelf_time: ms.optional().describe("平台记录的入架时间戳原值"),
  last_operate_time: ms.optional().describe("平台记录的最近操作时间戳原值"),
  modify_time: ms.optional().describe("平台记录的书架变动时间戳"),
  synced_at: ms.optional().describe("写入本地镜像的毫秒时间戳"),
  progress_rate: z.number().optional().describe("已读比例，满值为一"),
  chapter_order: z.int().optional().describe("阅读位置对应的章节序号"),
  cover_url: z.string().optional().describe("封面图片地址"),
  score: z.number().optional().describe("平台展示评分"),
  word_count: z.int().optional().describe("作品累计字数"),
  category: z.string().optional().describe("平台归类名称"),
  tags: z.array(z.string()).optional().describe("平台题材标签"),
  ...latestChapter,
  has_unread_update: z.boolean().optional().describe("是否推断有未读新章"),
  serial_count: z.int().optional().describe("平台连载章节数"),
  creation_status: z.string().optional().describe("平台连载或完结状态"),
  current_item_id: z.string().optional().describe("最近阅读的章节号"),
  current_chapter_title: z.string().optional().describe("最近阅读的章节名"),
  last_read_at: z.string().optional().describe("最近阅读时间，ISO格式"),
  archived_chapters: z.int().describe("已保存正文的章节数"),
});

const progressItem = z.strictObject({
  book_id: z.string().describe("平台书号，保留数字字符串"),
  title: z.string().optional().describe("平台展示书名"),
  item_id: z.string().describe("平台章节号，保留数字字符串"),
  chapter_order: z.int().optional().describe("阅读位置对应的章节序号"),
  chapter_title: z.string().optional().describe("对应章节的展示名"),
  paragraph_id: z.int().nullable().describe("平台段落位置原值"),
  precision: z
    .enum(["paragraph", "chapter"])
    .optional()
    .describe("chapter 仅定位到章，空值和 10000 均无精确段落。"),
  paragraph_offset: z.int().describe("段内阅读偏移量"),
  progress_rate: z.number().describe("全书进度，0 到 1"),
  item_progress_rate: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe("实时批量查询的章内百分比，0 到 100"),
  read_timestamp_ms: z.int().describe("阅读发生时的毫秒时间戳"),
  source: z
    .enum(["upstream", "local_write"])
    .optional()
    .describe("区分平台同步和本地写入"),
  synced_at: ms.optional().describe("写入本地镜像的毫秒时间戳"),
  chapter_count: z.int().optional().describe("作品已发布章节数"),
  creation_status: z.string().optional().describe("平台连载或完结状态"),
  latest_chapter_id: z
    .string()
    .optional()
    .describe("最新章节号，保留数字字符串"),
});

const messageItem = z.strictObject({
  id: z.string().describe("平台消息条目标识"),
  kind: z
    .enum(["notification", "comment", "topic", "like"])
    .describe("消息所属互动类别"),
  title: z.string().describe("消息主题"),
  text: z.string().describe("消息内容摘要"),
  sender_name: z.string().optional().describe("互动发起者昵称"),
  sender_user_id: z.string().optional().describe("互动发起者账号编号"),
  item_id: z.string().optional().describe("平台章节号，保留数字字符串"),
  reply_id: z.string().optional().describe("楼内回复编号，区别于原评论"),
  service_id: z
    .int()
    .optional()
    .describe("原评论业务码，可传给 list_community 的 comment_detail"),
  group_id: z.string().optional().describe("关联内容组编号"),
  post_id: z.string().optional().describe("关联帖子编号"),
  relative_id: z.string().optional().describe("关联资源编号"),
  origin_content: z.string().optional().describe("互动所针对的原文摘录"),
  time: z.string().describe("消息时间，ISO格式"),
  unread: z.boolean().describe("该条消息是否未读"),
  comment_id: z.string().optional().describe("平台评论编号，区别于回复编号"),
  book_id: z.string().optional().describe("平台书号，保留数字字符串"),
});

const markItem = z.strictObject({
  id: z.string().describe("云端条目显示本地镜像编号。"),
  origin: z.enum(["remote", "local"]).describe("区分云端镜像和本地记录"),
  kind: z
    .enum(["highlight", "bookmark", "note"])
    .describe("区分划线、书签和笔记"),
  book_id: z.string().describe("平台书号，保留数字字符串"),
  item_id: z.string().describe("平台章节号，保留数字字符串"),
  para_index: z.int().optional().describe("从零起算的段落位置"),
  quote_text: z.string().describe("标注引用的原文"),
  note_text: z.string().describe("用户附加的笔记内容"),
  tags: z.array(z.string()).describe("用户设置的标注标签"),
  created_at: z.string().describe("标注创建时间，ISO格式"),
  updated_at: z.string().describe("标注修改时间，ISO格式"),
});

const jobSummary = z.strictObject({
  book_id: z.string().describe("平台书号，保留数字字符串"),
  status: z.string().describe("后台归档任务阶段"),
  start_order: z.int().describe("归档起始章节序号"),
  end_order: z.int().nullable().describe("归档截止序号，空表示不限定"),
  cursor_order: z.int().describe("当前归档处理位置"),
  contiguous_item_id: z.string().describe("连续归档区间的末章编号"),
  total_chapters: z.int().describe("目录中的章节总数"),
  completed_chapters: z.int().describe("任务已完成的章节数"),
  failed_chapters: z.int().describe("任务失败的章节数"),
  build_fulltext_index: z.boolean().describe("归档时是否同时建立正文索引"),
  next_run_at: z.int().describe("下次调度的毫秒时间戳"),
  last_error_code: z.string().nullable().describe("最近一次失败的分类码"),
});

function branch(ctx: z.RefinementCtx) {
  return (key: string, message: string) =>
    ctx.addIssue({
      code: "custom",
      path: [key],
      message,
      params: { branch: true },
    });
}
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
      mode: z.string().describe("实际执行的查询分支"),
      books: z
        .array(
          bookCard.extend({
            use_recommend: z
              .boolean()
              .optional()
              .describe("是否为平台推荐填充，缺失时来源未知"),
          }),
        )
        .optional()
        .describe("本页作品卡片"),
      suggestions: z
        .array(z.string())
        .optional()
        .describe("可继续检索的候选词"),
      hot_terms: z
        .array(
          z.strictObject({
            title: z.string().describe("热搜词条名称"),
            heat: z.number().describe("平台热度值，非排名"),
            recommend_info: z.string().optional().describe("榜单推荐语"),
            display_tags: z
              .array(z.string())
              .optional()
              .describe("热搜展示标签"),
            is_hot: z.boolean().optional().describe("是否带热门标识"),
            rank: z.int().describe("热搜榜内名次"),
          }),
        )
        .optional()
        .describe("按平台热度排列的词条"),
      cue: z
        .strictObject({
          text: z.string().describe("搜索框提示文案"),
          book_id: z.string().optional().describe("平台书号，保留数字字符串"),
        })
        .optional()
        .describe("搜索框推荐词及关联作品"),
      cues: z
        .array(
          z.strictObject({
            text: z.string().describe("提示文案"),
            book_id: z.string().optional().describe("关联书号"),
          }),
        )
        .optional()
        .describe("平台轮播提示"),
      characters: z
        .array(
          z.strictObject({
            name: z.string().describe("角色名"),
            description: z.string().optional().describe("简介"),
            book_id: z.string().optional().describe("作品编号"),
            title: z.string().optional().describe("作品名"),
          }),
        )
        .optional()
        .describe("角色与所属作品"),
      returned: z.int().describe("本页实际条数"),
      has_more: z
        .boolean()
        .nullable()
        .describe("搜索按上游分页标记判断，未提供时为空"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
      query_gender: z
        .literal([0, 1, 2])
        .optional()
        .describe("分类书目频道，0 女频，1 男频，2 全部"),
      book_status: z
        .literal([0, 1, 2, 3])
        .optional()
        .describe("分类书目状态，0 完结，1 连载，2 全部，3 今日更新"),
      sort_by: z
        .literal([0, 24, 76, 12])
        .optional()
        .describe("分类书目排序，0 综合，24 热门，76 最新，12 评分"),
      cell_gender: z.literal([0, 1, 2]).optional().describe("榜单卡片频道码"),
      list_gender: z.literal([0, 1, 2]).optional().describe("榜单列表频道码"),
      genre_tab: z.literal([1, 2]).optional().describe("榜单题材页签码"),
      algo_type: z
        .int()
        .positive()
        .optional()
        .describe("榜单算法，取所选卡片的 rank_algo_list"),
      rank_sub_info_id: z
        .int()
        .nonnegative()
        .optional()
        .describe("子榜题材编号，取 sub_info_list"),
      cell_id: idStr
        .optional()
        .describe(
          "查看指定榜单时，请填写书城返回的 rank_cards 中对应的 cell_id。",
        ),
      ...pageInput,
      force_refresh: forceInput,
    }).superRefine((a, ctx) => {
      const issue = branch(ctx);
      if (a.mode === "rank" && !a.cell_id)
        issue(
          "cell_id",
          '榜单需提供 cell_id，请从 discover_catalog(mode="mall") 的 rank_cards 中选择',
        );
      if (a.mode === "category_books" && !a.selection?.category_id)
        issue("selection", "请从 categories 选择 selection");
      if (
        a.mode !== "rank" &&
        [
          a.cell_gender,
          a.list_gender,
          a.genre_tab,
          a.algo_type,
          a.rank_sub_info_id,
        ].some((x) => x !== undefined)
      )
        issue("mode", "子榜参数仅用于 rank");
      if (
        a.mode !== "category_books" &&
        [a.query_gender, a.book_status, a.sort_by].some((x) => x !== undefined)
      )
        issue("mode", "分类筛选仅用于 category_books");
    }),
    output: z.strictObject({
      mode: z.string().describe("实际执行的查询分支"),
      categories: z
        .array(
          z.strictObject({
            category_id: z.string().describe("分类检索用的平台编号"),
            name: z.string().describe("分类展示名"),
            category_type: z.string().optional().describe("分类筛选类型码"),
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
              .optional()
              .describe("分类查询所需的组合条件"),
          }),
        )
        .optional()
        .describe("分类及其筛选条件"),
      books: z.array(bookCard).optional().describe("本页作品卡片"),
      rank_cards: z
        .array(
          z.strictObject({
            cell_id: z.string().describe("榜单卡片定位码"),
            title: z.string().describe("榜单展示名"),
            rank_algo_list: z
              .array(
                z.strictObject({
                  algo_type: z.int().describe("榜单算法编号"),
                  name: z.string().describe("榜名"),
                }),
              )
              .optional()
              .describe("可选子榜"),
            sub_info_list: z
              .array(
                z.strictObject({
                  info_id: z.int().describe("题材编号"),
                  name: z.string().describe("题材名"),
                }),
              )
              .optional()
              .describe("可选榜单题材"),
          }),
        )
        .optional()
        .describe("可进入的榜单入口"),
      short_stories: z
        .array(
          z.strictObject({
            post_id: z.string().describe("短篇帖子编号，区别于书号"),
            title: z.string().describe("短篇展示标题"),
            author: z.string().optional().describe("短篇作者"),
            excerpt: z.string().optional().describe("短篇摘录"),
          }),
        )
        .optional()
        .describe("短篇帖子摘要"),
      channels: z
        .array(
          z.strictObject({
            tab_type: z.int().describe("频道选项代码"),
            title: z.string().describe("书城频道名"),
          }),
        )
        .optional()
        .describe("书城可选分区"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "get_book",
    title: "书籍详情与链接解析",
    description:
      "从分享链接解析书号，或用书号查详情、作者、相似书和催更人数。author 视图用纯数字查读者，作者传 2_<id>。可生成分享链接或读短篇正文，长篇章节列表用 get_directory。",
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
        .regex(/^(?:2_)?\d+$/)
        .max(64)
        .optional()
        .describe("纯数字查读者，2_<id> 查作者，也可用 book_id 查作者。"),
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
    }).superRefine((a, ctx) => {
      const issue = branch(ctx);
      if (a.view === "resolve_link") {
        if (!a.url) issue("url", "解析链接需填写 url");
      } else if (a.view === "short_story") {
        if (!a.post_id) issue("post_id", "短篇需填写 post_id");
      } else if (
        !a.book_id &&
        !(a.view === "author" && a.author_id) &&
        !(a.view === "short_url" && a.url)
      )
        issue(
          "book_id",
          a.view === "author"
            ? "需提供 author_id 或 book_id"
            : a.view === "short_url"
              ? "需提供 url 或 book_id"
              : "请提供 book_id",
        );
    }),
    output: z.strictObject({
      view: z.string().describe("实际返回的资料分支"),
      book: bookCard
        .extend({
          author_id: z.string().describe("作者账号编号，按字符串保留"),
          tags: z.array(z.string()).describe("平台题材标签"),
          forum_id: z.string().optional().describe("作品书圈编号"),
          first_chapter_item_id: z.string().optional().describe("首章编号"),
          first_chapter_title: z.string().optional().describe("首章标题"),
          finish_rate_10: z.string().optional().describe("平台完读率原值"),
          dianfeng_rank_label: z
            .strictObject({
              main: z.string().describe("主标签"),
              sub: z.string().describe("副标签"),
            })
            .optional()
            .describe("巅峰榜标签"),
          read_count: z.int().optional().describe("平台累计阅读量"),
          read_count_text: z
            .string()
            .optional()
            .describe("平台缩写的阅读量文案"),
          listen_count: z.int().optional().describe("平台累计听读量"),
          all_bookshelf_count: z
            .int()
            .optional()
            .describe("加入书架的累计次数"),
          sub_abstract: z.string().optional().describe("主简介之外的补充文案"),
          role: z.string().optional().describe("平台列出的主要角色"),
          exclusive: z.boolean().optional().describe("是否带独家标识"),
          is_ebook: z.boolean().optional().describe("是否归为出版电子书"),
          original_book_name: z.string().optional().describe("改名前的作品名"),
          tts_status: z.string().optional().describe("平台语音朗读状态码"),
          gender: z.string().optional().describe("作品所属读者频道"),
          total_price: z.string().optional().describe("平台整书标价文案"),
          show_vip_tag: z.boolean().optional().describe("是否展示会员标识"),
          in_bookshelf: z.boolean().optional().describe("当前账号是否已收藏"),
          chase_book_state: z
            .string()
            .optional()
            .describe("当前账号的追更状态码"),
        })
        .optional()
        .describe("作品详情及阅读统计"),
      related_books: z.array(bookCard).optional().describe("相似作品推荐"),
      author: z
        .strictObject({
          author_id: z.string().describe("平台返回的用户编号"),
          name: z.string().describe("用户展示名"),
          bio: z.string().describe("作者简介或读者签名"),
          stats: z
            .strictObject({
              read_book_num: z.int().optional().describe("阅读本数"),
              read_book_time: z.int().optional().describe("累计阅读时长原值"),
              recv_digg_num: z.int().optional().describe("累计获赞数"),
              fans_num: z.int().optional().describe("粉丝数"),
              follow_user_num: z.int().optional().describe("关注人数"),
              ugc_read_book_count: z.int().optional().describe("社区阅读书数"),
              ugc_savior_comment_count: z
                .int()
                .optional()
                .describe("拯救书荒数"),
              has_medal: z.boolean().optional().describe("是否持有勋章"),
              is_vip: z.boolean().optional().describe("是否为会员"),
              is_pub_vip: z.boolean().optional().describe("是否为出版会员"),
              is_story_vip: z.boolean().optional().describe("是否为故事会员"),
              is_ad_free_vip: z
                .boolean()
                .optional()
                .describe("是否享有免广告会员权益"),
              is_official_cert: z.boolean().optional().describe("是否官方认证"),
              is_cp: z.boolean().optional().describe("是否为内容合作方"),
              is_author: z.boolean().optional().describe("是否为作者"),
              author_type: z.int().optional().describe("作者类型码"),
              user_avatar: z.string().optional().describe("用户头像地址"),
              expand_user_avatar: z
                .string()
                .optional()
                .describe("大图头像地址"),
            })
            .optional()
            .describe("个人主页公开统计与身份标志"),
          user_read_time_tag: z
            .strictObject({
              read_time_this_month: z
                .string()
                .optional()
                .describe("本月听读时长原文"),
              read_time_this_month_rank: z
                .string()
                .optional()
                .describe("本月听读排名原文"),
              schema: z.string().optional().describe("平台档案链接，仅供展示"),
              read_minute_total: z.int().optional().describe("累计听读分钟数"),
            })
            .optional()
            .describe("个人档案听读摘要"),
          book_num: z.int().describe("作者名下作品总数"),
          books: z.array(bookCard).describe("本页作品卡片"),
        })
        .optional()
        .describe("作者简介与名下作品"),
      share: z
        .strictObject({
          share_url: z.string().describe("平台对外分享地址"),
          schema: z.string().describe("客户端唤起链接"),
          copy_text: z.string().describe("可复制的分享文案"),
        })
        .optional()
        .describe("平台分享入口与文案"),
      short_url: z.string().optional().describe("平台生成的分享短址"),
      urge: z
        .strictObject({
          total_count: z.int().describe("平台累计催更次数"),
          item_id: z.string().describe("平台章节号，保留数字字符串"),
        })
        .optional()
        .describe("催更统计及对应章节"),
      short_story: z
        .strictObject({
          post_id: z.string().describe("短篇帖子编号，区别于书号"),
          title: z.string().optional().describe("短篇帖子标题"),
          digg_cnt: z.int().optional().describe("帖子获赞数"),
          reply_cnt: z.int().optional().describe("帖子评论数"),
          create_time: z.int().optional().describe("平台发布时间戳原值"),
          post_type: z.int().optional().describe("帖子类型码"),
          has_digg: z.boolean().optional().describe("当前通道是否点赞"),
          tags: z.array(z.string()).optional().describe("帖子标签"),
          book_card: bookCard.optional().describe("帖子关联书卡"),
          user_info: z
            .strictObject({
              user_id: z.string().describe("发帖人编号"),
              user_name: z.string().describe("发帖人昵称"),
            })
            .optional()
            .describe("发帖人资料"),
          relate_book_id: z.string().optional().describe("短篇关联的长篇书号"),
          relate_item_id: z.string().optional().describe("短篇关联的章节号"),
          text: z.string().describe("短篇帖子正文"),
        })
        .optional()
        .describe("短篇正文与关联作品"),
      resolved: z
        .strictObject({
          book_id: z.string().describe("平台书号，保留数字字符串"),
          item_id: z.string().optional().describe("平台章节号，保留数字字符串"),
          canonical_url: z.string().describe("展开后的规范地址"),
        })
        .optional()
        .describe("链接解析出的作品定位信息"),
      returned: z.int().optional().describe("本页实际条数"),
      has_more: z.boolean().optional().describe("是否还有后续页"),
      next_offset: z.int().nullable().optional().describe("续页起点，末页为空"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "get_directory",
    title: "章节目录与摘要",
    description:
      "同步目录，查看版本和归档状态，批量查章节信息与平台摘要。逐段正文用 get_chapter。",
    openWorld: true,
    input: z
      .strictObject({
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
          .describe("item_info 或精确摘要的章节编号，精确摘要默认完整返回。"),
        after_item_id: idStr
          .optional()
          .describe(
            "summaries 仅取此章节之后的摘要，与 item_ids 二选一；不代表未读。",
          ),
        max_summary_chars: z
          .int()
          .min(1)
          .max(10000)
          .optional()
          .describe("每章摘要字符上限；锚点模式默认至多 160 字，按响应体积缩短摘要或标题。"),
        offset: z
          .int()
          .min(0)
          .max(50000)
          .default(0)
          .describe("从目录开头跳过多少章。"),
        limit: z
          .int()
          .min(1)
          .max(200)
          .default(50)
          .describe("目录每页最多 200 章，锚点摘要最多 50 章。"),
        force_refresh: forceInput,
      })
      .superRefine((a, ctx) => {
        const fail = branch(ctx);
        if (a.mode === "summaries") {
          if (!a.book_id) fail("book_id", "summaries 需要 book_id");
          if (!!a.item_ids === !!a.after_item_id)
            fail("item_ids", "summaries 需要 item_ids 与 after_item_id 二选一");
          if (a.limit > 50 || a.offset)
            fail(
              "limit",
              "摘要每页至多 50 章，请用 after_item_id 续页而非 offset",
            );
        } else if (
          a.after_item_id !== undefined ||
          a.max_summary_chars !== undefined
        )
          fail("mode", "仅 summaries 接受 after_item_id 和 max_summary_chars");
      })
      .meta({
        if: {
          properties: { mode: { const: "summaries" } },
          required: ["mode"],
        },
        then: {
          required: ["book_id"],
          oneOf: [{ required: ["item_ids"] }, { required: ["after_item_id"] }],
          properties: {
            limit: { type: "integer", maximum: 50 },
            offset: { const: 0 },
          },
        },
        else: {
          not: {
            anyOf: [
              { required: ["after_item_id"] },
              { required: ["max_summary_chars"] },
            ],
          },
        },
      }),
    output: z.strictObject({
      mode: z.string().describe("实际执行的查询分支"),
      book_id: z.string().optional().describe("平台书号，保留数字字符串"),
      total_chapters: z.int().optional().describe("目录中的章节总数"),
      archived_chapters: z.int().optional().describe("已保存正文的章节数"),
      after_item_id: idStr.optional().describe("本页起点章节号，不含该章"),
      next_after_item_id: idStr
        .nullable()
        .optional()
        .describe("续页传给 after_item_id，末页为空"),
      toc_md5: z.string().optional().describe("目录版本摘要，供比对变更"),
      chapters: z
        .array(
          z.strictObject({
            item_id: z.string().describe("平台章节号，保留数字字符串"),
            order: z.int().optional().describe("从零起算的目录位置"),
            book_id: z.string().optional().describe("平台书号，保留数字字符串"),
            content_md5: z.string().optional().describe("平台正文版本摘要"),
            summary_truncated: z
              .boolean()
              .optional()
              .describe("本章摘要是否已截短"),
            active_char_count: z.int().optional().describe("有效正文字符数"),
            active_para_count: z.int().optional().describe("有效正文段落数"),
            has_version_update: z
              .boolean()
              .optional()
              .describe("是否有更新版本可取"),
            body_fetched_at: ms.optional().describe("正文采集的毫秒时间戳"),
            title: z.string().describe("目录展示的章节名"),
            volume_name: z.string().describe("所属分卷名"),
            version: z.string().optional().describe("平台章节版本标记"),
            word_count: z.int().optional().describe("本章字数"),
            archived: z.boolean().describe("本地是否已保存正文"),
            summary: z.string().optional().describe("平台提供的章节摘要"),
            first_pass_time: z
              .int()
              .optional()
              .describe("章节首次发布时间戳原值"),
            need_unlock: z.boolean().optional().describe("是否需解锁"),
            ad_for_free: z.boolean().optional().describe("是否可看广告免费读"),
            is_review: z.boolean().optional().describe("上游章节审核标记"),
          }),
        )
        .optional()
        .describe("本页目录或批量查询结果"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
      book_id: z.string().describe("平台书号，保留数字字符串"),
      item_id: z.string().describe("平台章节号，保留数字字符串"),
      title: z.string().describe("当前章节名"),
      author_speak: z.string().optional().describe("实时来源附带的作者寄语"),
      annotation_descriptions: z
        .array(z.string())
        .optional()
        .describe("实时来源附带的章节注释"),
      total_paragraphs: z.int().describe("整章段落总数"),
      offset: z.int().describe("本页起始段落位置"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
      paragraphs: z
        .array(
          z.strictObject({
            idx: z
              .int()
              .describe(
                "章内段落号，对应段评和标注的 para_index、进度的 paragraph_id。",
              ),
            text: z.string().describe("该段正文内容"),
          }),
        )
        .describe("按原文次序排列的段落"),
      images: z
        .array(
          z.strictObject({
            url: z.string().describe("插图资源地址"),
            alt: z.string().optional().describe("无法显示图片时的替代文字"),
          }),
        )
        .describe("正文插图及替代文字"),
      version: z.string().describe("平台章节版本标记"),
      content_hash: z.string().describe("已保存正文的内容指纹"),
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
      book_id: z.string().describe("平台书号，保留数字字符串"),
      query: z.string().describe("本次匹配使用的检索词"),
      total: z.int().describe("平台报告的命中量，按章合并后条数可能更少。"),
      local_fulltext_available: z
        .boolean()
        .describe(
          "表示该书是否已开启本地正文索引，不表示本次查询使用本地索引；离线检索正文请使用 search_library。",
        ),
      items: z
        .array(
          z.strictObject({
            item_id: z.string().describe("平台章节号，保留数字字符串"),
            chapter_title: z.string().describe("对应章节的展示名"),
            snippet: z.string().describe("含命中词的上下文摘录"),
          }),
        )
        .describe("命中章节与上下文摘录"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("仅表示本次聚合窗口内是否还有章节。"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
      ...baseOutputShape,
      source: z
        .enum(["local_d1", "upstream"])
        .describe(
          "查询来源。upstream 表示实时上游查询，local_d1 表示本地结果快照缓存。",
        ),
    }),
  }),
  readTool({
    name: "list_user_profile",
    title: "读者与作者主页",
    description: "查公开书架、发言或讨论获赞榜。局部排名见 complete。",
    openWorld: true,
    input: z.strictObject({
      user_id: z
        .string()
        .regex(/^(?:2_)?\d{1,24}$/)
        .optional()
        .describe("公开读者传数字账号，作者保留 2_ 前缀，省略查已连接的本人"),
      view: z
        .enum(["tabs", "items", "most_liked", "shelf"])
        .default("tabs")
        .describe(
          "items 浏览发言，most_liked 默认按讨论区获赞排序，shelf 需公开 user_id",
        ),
      tab_type: z
        .int()
        .nonnegative()
        .optional()
        .describe("浏览时传 tabs 的标签编号"),
      tab_name: z
        .string()
        .min(1)
        .max(100)
        .optional()
        .describe("公开书架分类，取 categories"),
      offset: z.int().nonnegative().optional().describe("公开书架续页起点"),
      sub_tab_type: z
        .int()
        .nonnegative()
        .optional()
        .describe("细分时取该栏 sub_tabs 的标签编号"),
      cursor: z
        .string()
        .max(4096)
        .optional()
        .describe("仅 items 使用，同用户同栏目续页"),
      limit: z
        .int()
        .min(1)
        .max(25)
        .default(10)
        .describe("浏览或高赞榜返回条数"),
      max_pages: z
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("仅用于限制高赞榜扫描的页数，增加页数会延长查询时间"),
    }),
    output: z.strictObject({
      ...baseOutputShape,
      tabs: z
        .array(
          profileTab.extend({
            sub_tabs: z.array(profileTab).describe("动态子栏目"),
          }),
        )
        .optional()
        .describe("当前用户的主页栏目"),
      items: z
        .array(
          z.strictObject({
            data_type: z
              .literal([3, 4, 6])
              .describe("3 帖子含章节更新，4 评论含话题帖，6 话题含作者有话说"),
            id: idStr.optional().describe("帖子、评论或话题编号"),
            text: z.string().describe("发言摘录"),
            digg_count: z.int().optional().describe("累计获赞"),
            reply_count: z.int().optional().describe("回复数"),
            show_pv: z.int().optional().describe("展示次数"),
          }),
        )
        .describe("当前页或已扫描范围内的高赞内容"),
      categories: z
        .array(
          z.strictObject({
            tab_name: z.string().describe("分类名"),
            count: z.int().optional().describe("分类书数"),
          }),
        )
        .optional()
        .describe("公开书架分类"),
      shelf: z
        .array(
          z.strictObject({
            group_id: z.string().optional().describe("书单编号"),
            group_name: z.string().optional().describe("书单名"),
            books: z
              .array(
                z.strictObject({
                  book_id: idStr.describe("书号"),
                  title: z.string().describe("书名"),
                  author: z.string().describe("作者"),
                }),
              )
              .describe("单书或书单预览，最多五本"),
          }),
        )
        .optional()
        .describe("公开书架条目"),
      total: z.int().optional().describe("平台书数，可能与书单数不同"),
      next_offset: z
        .int()
        .nullable()
        .optional()
        .describe("书架续页起点，末页为空"),
      scanned: z.int().describe("上游原始页条数，可能超过 limit，请沿游标续读"),
      complete: z
        .boolean()
        .describe(
          "是否已遍历所选范围且无未识别条目，高赞榜为假时只代表局部排名",
        ),
      next_cursor: z.string().nullable().describe("浏览续页游标，其他视图为空"),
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
          "topic",
          "topic_comments",
          "praise_status",
          "praise_list",
        ])
        .describe(
          "para_counts 查段评数，circle_forum 查书圈编号，话题可查详情和评论，praise_status 和 praise_list 按书号查书赞开关和近期记录。",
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
      topic_id: idStr
        .optional()
        .describe("话题详情或话题评论必填，取书圈话题或主页类型 6 的编号"),
      service_id: z
        .int()
        .positive()
        .optional()
        .describe(
          "仅 comment_detail 使用，传 list_messages 的业务码，默认 2 为书评，1 为段评",
        ),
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
      sort: z
        .enum(["hot", "latest"])
        .default("hot")
        .describe("请求的评论排序，章评不保证按最新排序。"),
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
      kind: z.string().describe("本次查询的内容分类"),
      total: z.int().optional().describe("符合条件的记录总数"),
      score_summary: z
        .strictObject({
          score_count: z.int().describe("参与评分的人数"),
          score_text: z.string().describe("平台格式化的分数"),
        })
        .optional()
        .describe("作品评分与参与人数"),
      forum_id: z.string().optional().describe("作品书圈定位编号"),
      forum: z
        .strictObject({
          title: z.string().optional().describe("书圈名称"),
          cover: z.string().optional().describe("书圈封面地址"),
          relative_id: z.string().optional().describe("关联资源编号"),
          join_count: z.int().optional().describe("参与人数"),
          post_count: z.int().optional().describe("帖子数"),
          topic_count: z.int().optional().describe("话题数"),
          relative_type: z.int().optional().describe("关联资源类型码"),
          item_related_count: z.int().optional().describe("章节关联内容数"),
          deleted: z.boolean().optional().describe("是否已删除"),
          not_allowed_add_book: z
            .boolean()
            .optional()
            .describe("是否禁止关联作品"),
          has_hot_comment: z.boolean().optional().describe("是否有热门评论"),
        })
        .optional()
        .describe("书圈规模、关联与状态"),
      topic: z
        .strictObject({
          topic_id: idStr.describe("话题编号"),
          title: z.string().describe("话题标题"),
          text: z.string().describe("话题正文，最多六千字"),
        })
        .optional()
        .describe("话题详情"),
      praise: z
        .strictObject({
          total: z.int().describe("书赞总数"),
          enabled: z.boolean().optional().describe("是否开放书赞"),
          entries: z
            .array(
              z.strictObject({
                name: z.string().describe("公开昵称"),
                create_time: z.int().optional().describe("时间戳原值"),
              }),
            )
            .optional()
            .describe("平台最近五十条内分页"),
        })
        .optional()
        .describe("作品书赞信息，不能判断本人是否点赞"),
      para_counts: z
        .array(
          z.strictObject({
            para_index: z.int().describe("从零起算的段落位置"),
            count: z.int().describe("该段落的评论条数"),
            hot: z.string().optional().describe("热度标记"),
            user_count: z.int().optional().describe("参与人数"),
            is_author_comment: z.boolean().optional().describe("作者是否参与"),
          }),
        )
        .optional()
        .describe("各段落的讨论量"),
      comments: z
        .array(commentItem)
        .optional()
        .describe("当前页评论及回复信息"),
      highlights: z
        .array(
          z.strictObject({
            text: z.string().describe("热门原文片段"),
            para_index: z.int().optional().describe("从零起算的段落位置"),
            item_id: z
              .string()
              .optional()
              .describe("平台章节号，保留数字字符串"),
            comment_count: z.int().optional().describe("关联讨论条数"),
            tag: z.string().optional().describe("话题分类标签"),
            tags: z.array(z.string()).optional().describe("平台题材标签"),
          }),
        )
        .optional()
        .describe("热门段落及互动统计"),
      topics: z
        .array(
          z.strictObject({
            topic_id: z.string().describe("书圈话题定位编号"),
            title: z.string().describe("话题标题"),
          }),
        )
        .optional()
        .describe("当前书圈的话题列表"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
      view: z.string().describe("实际返回的资料分支"),
      unread: z
        .strictObject({
          total: z.int().describe("全部类别未读数"),
          comments: z.int().describe("评论互动未读数"),
          likes: z.int().describe("点赞类未读数"),
          topics: z.int().describe("话题互动未读数"),
          notifications: z.int().describe("系统通知未读数"),
          fans: z.int().optional().describe("新增关注未读数"),
          im: z.int().optional().describe("私信类未读数"),
        })
        .optional()
        .describe("各消息类别的未读统计"),
      items: z.array(messageItem).optional().describe("当前页互动消息"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_cursor: z
        .string()
        .nullable()
        .describe("同一视图的续页标记，末页为空"),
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
          "书评、delete_comment 和 delete_reply 需提供 book_id（本地章节可补全）。段评和回复可从本地章节补全书号。",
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
    }).superRefine((a, ctx) => {
      const issue = branch(ctx);
      const required = {
        add_book_review: ["text"],
        add_para_comment: ["item_id", "para_index", "text"],
        add_reply: ["item_id", "reply_to_comment_id", "reply_to_user_id", "text"],
        react: ["object_id", "reaction"],
        delete_comment: ["comment_id"],
        delete_reply: ["parent_comment_id", "reply_id"],
      } as const;
      if (
        ["add_book_review", "delete_comment", "delete_reply"].includes(a.action) &&
        !a.book_id &&
        !a.item_id
      )
        issue("book_id", a.action==="add_book_review" && !a.text ? "请提供 book_id 和 text" : "请提供 book_id");
      for (const key of required[a.action])
        if (a[key] === undefined) issue(key, "请提供 " + key);
    }),
    output: z.strictObject({
      action: z.string().describe("实际执行的操作分支"),
      ok: z.literal(true).describe("平台是否确认操作成功"),
      comment_id: z
        .string()
        .optional()
        .describe("平台评论编号，区别于回复编号"),
      reply_id: z.string().optional().describe("楼内回复编号，区别于原评论"),
      parent_comment_id: z
        .string()
        .optional()
        .describe("回复所属的顶层评论编号"),
      service_id: z.int().optional().describe("评论所属业务类型码"),
      object_id: z.string().optional().describe("本次互动的目标编号"),
      reaction: z.string().optional().describe("平台记录的互动类型"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "list_shelf",
    title: "书架与阅读历史",
    description:
      "查看个人书架分组、追更列表或阅读历史，对照最新章节与当前阅读位置。精确段落用 get_progress。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "shelf",
            "history",
            "chase",
            "folders",
            "folder_detail",
            "topping",
            "tabs",
            "subscriptions",
            "panel_info",
          ])
          .default("shelf")
          .describe(
            "folders 查文件夹，folder_detail 查书目，topping 查置顶，tabs 查页签，subscriptions 查上新订阅，panel_info 查书架面板。",
          ),
        book_ids: z
          .array(idStr)
          .min(1)
          .max(50)
          .optional()
          .describe("仅 panel_info 必填，最多五十本"),
        tab_type: z
          .literal([7, 8])
          .optional()
          .describe("仅上新订阅使用，默认 7，每页最多十五条"),
        folder_id: idStr
          .optional()
          .describe("仅 folder_detail 必填，取 folders 的文件夹编号"),
        group_name: z
          .string()
          .max(64)
          .optional()
          .describe("书架分组名，见 groups。"),
        query: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe(
            "仅 shelf，按已知书名、作者、分组或标签筛选，书名优先；资料未补齐时可能漏匹配。",
          ),
        include_meta: z
          .boolean()
          .default(false)
          .describe("书架是否附带封面、分组编号和维护时间"),
        enrich: z
          .boolean()
          .default(true)
          .describe("是否补查书架上缺失的书名。"),
        ...pageInput,
        limit: z.int().min(1).max(100).default(30).describe("每页书数。"),
        force_refresh: forceInput,
      })
      .superRefine((a, ctx) => {
        if ((a.view === "panel_info") !== (a.book_ids !== undefined))
          branch(ctx)("book_ids", "仅 panel_info 需要 book_ids");
        if (a.view !== "shelf" && a.query !== undefined)
          branch(ctx)("query", "仅 shelf 可用 query");
      })
      .meta({
        if: { required: ["view"], properties: { view: { const: "panel_info" } } },
        then: { required: ["book_ids"] },
        else: { not: { required: ["book_ids"] } },
      }),
    output: z.strictObject({
      view: z.string().describe("实际返回的资料分支"),
      total: z.int().nullable().describe("记录总数，云端未提供时为空"),
      folders: z
        .array(
          z.strictObject({
            folder_id: idStr.describe("云端文件夹编号"),
            name: z.string().optional().describe("文件夹名"),
            book_count: z.int().optional().describe("文件夹内书目数"),
          }),
        )
        .optional()
        .describe("本人云端文件夹"),
      folder_books: z
        .array(
          z.strictObject({
            book_id: idStr.describe("书号"),
            title: z.string().optional().describe("书名"),
          }),
        )
        .optional()
        .describe("文件夹内书目"),
      entries: z
        .array(
          z.strictObject({
            book_id: z.string().optional().describe("书号"),
            title: z.string().optional().describe("书名或页签标题"),
            tab_type: z.int().optional().describe("页签类型"),
            item_id: z.string().optional().describe("章节号"),
            chapter_title: z.string().optional().describe("章节标题"),
            update_time: z.int().optional().describe("更新时间戳原值"),
          }),
        )
        .optional()
        .describe("置顶、页签、订阅或面板条目"),
      search_scope: z
        .string()
        .optional()
        .describe("关键词匹配范围与资料完整性提示"),
      groups: z.array(z.string()).optional().describe("可筛选的书架分组名"),
      items: z.array(shelfItem).describe("当前页书架作品与阅读位置"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
      action: z.string().describe("实际执行的操作分支"),
      book_ids: z.array(z.string()).describe("本次操作涉及的平台书号"),
      group_name: z.string().optional().describe("作品所在的书架分组名"),
      updated_count: z.int().describe("本次更新的作品数"),
      ...baseOutputShape,
    }),
  }),
  readTool({
    name: "get_progress",
    title: "查询阅读进度",
    description:
      '查询阅读进度。all 同步近期精确位置，book 未命中时自动按单书补查，结果中的 precision 区分段落级与章节级。查不到不代表未读，可用 view="read_chapters" 查已读章节。',
    openWorld: true,
    input: z.strictObject({
      view: z
        .enum(["all", "book", "read_chapters", "books", "read_stat_detail"])
        .default("all")
        .describe(
          "books 实时批查位置，read_chapters 列已读章节，read_stat_detail 查单书阅读统计。",
        ),
      book_ids: z
        .array(idStr)
        .min(1)
        .max(50)
        .optional()
        .describe("仅批查位置使用，传入后可省略 view，未命中不代表未读"),
      book_id: idStr.optional().describe("单书进度、统计和已读章节需指定书号"),
      offset: z.int().min(0).max(10000).default(0).describe("跳过条数。"),
      limit: z.int().min(1).max(100).default(30).describe("每页条数。"),
      force_refresh: forceInput,
    }),
    output: z.strictObject({
      view: z.string().describe("实际返回的资料分支"),
      read_stat_detail: z
        .strictObject({
          total_read_time: z.number().optional().describe("累计阅读时长（秒）"),
          word_num: z
            .int()
            .optional()
            .describe("平台阅读字数，已有进度时也可能返回零"),
          read_day: z.int().optional().describe("阅读天数"),
          first_read_day: z.string().optional().describe("首次阅读日原值"),
          last_read_day: z.string().optional().describe("最近阅读日原值"),
        })
        .optional()
        .describe("平台可用的单书统计"),
      items: z.array(progressItem).optional().describe("各作品最近阅读位置"),
      total_chapters: z.int().optional().describe("目录中的章节总数"),
      read_count: z.int().optional().describe("本次上游快照去重后的已读章数。"),
      read_item_ids: z
        .array(z.string())
        .optional()
        .describe("已读章节编号，缺项不证明未读。"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
    openWorld: true,
    confirmation: "caller",
    input: z.strictObject({
      book_id: idStr.optional().describe("章节所属书号，本地已有章节时可省略。"),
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
      book_id: z.string().describe("平台书号，保留数字字符串"),
      item_id: z.string().describe("平台章节号，保留数字字符串"),
      paragraph_id: z.int().nullable().describe("章内段落位置，精度不足时为空"),
      paragraph_offset: z.int().describe("段内阅读偏移量"),
      progress_rate: z
        .number()
        .describe(
          "按段落位置估算的章内比例，缺少总段数时采用已知段数或当前位置加一。",
        ),
      read_timestamp_ms: z.int().describe("阅读发生时的毫秒时间戳"),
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
      view: z.string().describe("实际返回的资料分支"),
      books: z
        .array(
          z.strictObject({
            book_id: z.string().describe("平台书号，保留数字字符串"),
            title: z.string().describe("平台展示书名"),
            author: z.string().optional().describe("作品署名"),
            cover_url: z.string().optional().describe("封面图片地址"),
            last_mark_at: z
              .string()
              .optional()
              .describe("镜像内最近标注时间，ISO 格式。"),
            remote_highlights: z.int().describe("云端划线条数"),
            remote_bookmarks: z.int().describe("云端书签条数"),
            remote_notes: z.int().describe("云端笔记条数"),
            local_notes: z.int().describe("仅在本地保存的笔记数"),
            local_bookmarks: z.int().describe("仅在本地保存的书签数"),
          }),
        )
        .optional()
        .describe("按作品汇总的标注数"),
      items: z.array(markItem).optional().describe("当前页标注及原文摘录"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
        .describe("可从本地章节补全书号，更新可沿用原书号，否则请提供书号。"),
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
      note_text: z
        .string()
        .refine((text) => [...text].length <= 4000)
        .meta({ maxLength: 4000 })
        .optional()
        .describe(
          "个人批注。本地最多 4000 个 Unicode 码点，番茄云端笔记最多 500 个码点。",
        ),
      tags: z
        .array(z.string().min(1).max(32))
        .max(10)
        .optional()
        .describe("检索标签。"),
    }).superRefine((a, ctx) => {
      const issue = branch(ctx);
      if (a.action === "delete") {
        if (!a.mark_id) issue("mark_id", "删除需提供 mark_id");
        return;
      }
      if (a.scope === "local") {
        if (!a.mark_id && !a.book_id && !a.item_id)
          issue("book_id", "新建标注需提供 book_id");
        return;
      }
      if (a.mark_id) issue("mark_id", "远端仅支持新建，不支持按编号覆盖，请省略 mark_id");
      if (a.tags?.length) issue("tags", "远端不支持 tags");
      if (!a.item_id) issue("item_id", "远端新建需提供 item_id");
      if (a.para_index === undefined && !a.quote_text?.trim())
        issue("para_index", "需提供 para_index 或 quote_text");
      const note = a.note_text?.trim() ?? "";
      if ((a.kind ?? "note") === "note") {
        if (!note || [...note].length > 500)
          issue("note_text", "远端笔记需填写 1 至 500 字");
      } else if (note) issue("note_text", "仅远端笔记接受 note_text");
    }),
    output: z.strictObject({
      action: z.string().describe("实际执行的操作分支"),
      mark_id: z.string().describe("云端标注显示本地镜像编号。"),
      deleted: z.boolean().optional().describe("是否已移除目标标注"),
      mark: markItem.optional().describe("写入后的标注记录"),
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
      query: z.string().describe("本次匹配使用的检索词"),
      scope: z.string().describe("实际搜索的索引范围"),
      book_id: z.string().optional().describe("平台书号，保留数字字符串"),
      items: z
        .array(
          z.strictObject({
            hit_type: z
              .enum(["book", "chapter_title", "body", "mark"])
              .describe("命中的作品、章节或标注类型"),
            book_id: z.string().describe("平台书号，保留数字字符串"),
            book_title: z.string().describe("命中章节所属的书名"),
            item_id: z
              .string()
              .optional()
              .describe("平台章节号，保留数字字符串"),
            chapter_order: z
              .int()
              .optional()
              .describe("命中章节在目录中的位置"),
            chapter_title: z.string().optional().describe("对应章节的展示名"),
            para_index: z.int().optional().describe("从零起算的段落位置"),
            snippet: z.string().describe("含命中词的上下文摘录"),
            score: z.number().describe("全文检索相关度分值"),
          }),
        )
        .describe("当前页命中记录"),
      returned: z.int().describe("本页实际条数"),
      has_more: z.boolean().describe("是否还有后续页"),
      next_offset: z.int().nullable().describe("续页起点，末页为空"),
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
      "查看账号连接、同步和备份时间、索引占用与归档进度。尚未连接或授权过期时，将 account.connect_url 发给用户以便重连。",
    openWorld: true,
    input: z.strictObject({
      book_id: idStr.optional().describe("指定书号可查看该书详情。"),
      verify_account: z
        .boolean()
        .default(false)
        .describe("是否在线验证登录态并刷新状态。"),
    }),
    output: z.strictObject({
      account: z
        .strictObject({
          connected: z.boolean().describe("当前绑定是否可用"),
          status: z.string().describe("当前账号会话状态"),
          display_name: z.string().optional().describe("绑定账号的展示昵称"),
          account_id: z.string().optional().describe("绑定的平台账号编号"),
          verified_at: z.string().optional().describe("最近验证时间，ISO格式"),
          connected_at: ms.optional().describe("完成绑定的毫秒时间戳"),
          auth_method: z
            .enum(["qr", "cookie"])
            .optional()
            .describe("最近绑定采用的认证方式"),
          last_error_code: z
            .string()
            .optional()
            .describe("最近一次失败的分类码"),
          connect_url: z.string().describe("连接或重新授权的页面地址"),
        })
        .describe("当前绑定与会话状态"),
      library: z
        .strictObject({
          total_books: z.int().describe("本地收录的作品数"),
          shelf_books: z.int().describe("本地书架镜像中的作品数"),
          archived_chapters: z.int().describe("已保存正文的章节数"),
          fulltext_indexed_books: z.int().describe("已开启正文索引的作品数"),
          local_marks: z.int().describe("本地保存的标注条数"),
          shelf_fetched_at: ms.optional().describe("书架同步的毫秒时间戳"),
          progress_fetched_at: ms.optional().describe("进度同步的毫秒时间戳"),
          history_fetched_at: ms.optional().describe("历史同步的毫秒时间戳"),
          marks_fetched_at: ms.optional().describe("标注同步的毫秒时间戳"),
          chapter_body_fts_bytes: z.int().describe("正文全文索引估算字节数"),
          batch_backoff_until: ms
            .optional()
            .describe("批量请求可恢复的毫秒时间戳"),
          snapshot_week: z
            .string()
            .optional()
            .describe("备份所属周，格式为年加周号"),
          snapshot_at: ms.optional().describe("最近备份的毫秒时间戳"),
        })
        .describe("本地资料规模和同步进度"),
      jobs: z
        .array(jobSummary)
        .describe("最近更新的归档任务，单书进度以 book_status 为准。"),
      book_status: z
        .strictObject({
          book_id: z.string().describe("平台书号，保留数字字符串"),
          title: z.string().optional().describe("平台展示书名"),
          creation_status: z.string().optional().describe("平台连载或完结状态"),
          latest_chapter_title: z
            .string()
            .optional()
            .describe("最近发布的章节名"),
          latest_chapter_at: ms.optional().describe("最近更新的毫秒时间戳"),
          detail_fetched_at: ms.optional().describe("作品详情采集的毫秒时间戳"),
          toc_fetched_at: ms.optional().describe("目录同步的毫秒时间戳"),
          total_chapters: z.int().describe("目录中的章节总数"),
          archived_chapters: z.int().describe("已保存正文的章节数"),
          fulltext_indexed: z
            .boolean()
            .describe("索引开关开启不保证正文全部入索引。"),
          job: jobSummary.optional().describe("该书最近的归档任务"),
        })
        .optional()
        .describe("指定作品的归档及索引进度"),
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
    }).superRefine((a, ctx) => {
      const issue = branch(ctx);
      if (a.action === "purge_book_bodies" && !a.confirm_purge)
        issue("confirm_purge", "清空前请确认并将 confirm_purge 设为 true");
    }),
    output: z.strictObject({
      action: z.string().describe("实际执行的操作分支"),
      book_id: z.string().describe("平台书号，保留数字字符串"),
      job: jobSummary.optional().describe("该书最近的归档任务"),
      indexed_chapters: z.int().optional().describe("已建立正文索引的章节数"),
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
  enrich?: "skipped" | "failed" | "partial" | "ok";
};
