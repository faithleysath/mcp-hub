import { card, lyrics, profileFields } from "./cards";
import { fileId } from "../../shared/files";
import { z } from "zod";
import { readTool, writeTool, type Handlers } from "../../shared/mcp";
import { freshnessSchema, resourceIdPattern } from "../../shared/contracts";
import { playlistTagSchema } from "./constants";
import type { NeteaseContext } from "./ports";

const id = z.string().regex(resourceIdPattern),
  ids = z.array(id.describe("资源编号")).min(1),
  unique = (a: string[]) => new Set(a).size === a.length;
const query = z.string().trim().min(1).max(100);
const limit = z.int().min(1).max(30).optional().describe("每页条数");
const page = {
  offset: z.int().min(0).max(100000).optional().describe("跳过的条数"),
  limit,
};
const filter = {
  query: query.optional().describe("按歌名、别名、艺人或专辑筛选"),
  since: z.int().nonnegative().optional().describe("加入时间下限，毫秒时间戳"),
  before: z
    .int()
    .positive()
    .optional()
    .describe("仅选取该毫秒时间戳之前加入的歌曲"),
};
const validTime = (a: {
  since?: number | undefined;
  before?: number | undefined;
}) => a.since === undefined || a.before === undefined || a.since < a.before;
const target = id.describe("目标资源编号"),
  playlist = id.describe("歌单编号");
const kind = z
  .enum(["track", "playlist", "album", "mv", "episode"])
  .describe("评论所在资源类型");
const base = {
  freshness: freshnessSchema.describe("数据采集时间与缓存有效期"),
  lane: z.enum(["anon", "user", "local"]).describe("本次读取所用的身份通道"),
  stale: z.boolean().describe("数据是否已超过有效期"),
};
const list = {
  ...base,
  total_count: z
    .int()
    .nullable()
    .optional()
    .describe("过滤后总条数，上游未给出且无法计算时为空"),
  items: z.array(card).describe("本页资源卡片"),
  next_offset: z.int().nullable().describe("续页起点，末页为空"),
};
const text = z.string().nullable(),
  num = z.int().nullable();
const write = { ...base, id: id.describe("平台资源编号，保留数字字符串") };
const imageFile = fileId
  .optional()
  .describe("储物柜图片编号，仅支持不超过 2 MiB 的 JPEG 或 PNG");

const playback = z.strictObject({
  id: id.describe("平台资源编号，保留数字字符串"),
  url: text.describe("临时播放地址，不可用时为空"),
  status: z
    .enum(["available", "trial", "unavailable", "missing"])
    .describe("missing 表示无记录，unavailable 表示有记录但无可用地址。"),
  is_trial: z.boolean().describe("是否仅提供试听片段"),
  trial_start_ms: num.describe("试听起点，距曲首毫秒数"),
  trial_end_ms: num.describe("试听终点，距曲首毫秒数"),
  actual_quality: text.describe("实际提供的音质，可能与请求不同。"),
  br: num.describe("实际码率，位每秒"),
  type: text.describe("实际音频格式"),
  time: num.describe("实际音频时长，毫秒"),
  cannot_listen_reason: num.describe("上游试听限制原因码"),
  size_bytes: num.describe("当前音质的文件字节数"),
  md5: text.describe("音频文件校验摘要"),
  expires_in_sec: num.describe("播放地址剩余有效秒数"),
});
function fields(args: object, required: string[], optional: string[] = []) {
  const keys = Object.keys(args).filter(
    (k) => !["action", "mode", "view"].includes(k),
  );
  return (
    required.every((k) => keys.includes(k)) &&
    keys.every((k) => required.includes(k) || optional.includes(k))
  );
}
const paging = ["offset", "limit"],
  filters = Object.keys(filter);
export const tools = [
  readTool({
    name: "recognize_track",
    title: "原声听歌识曲",
    openWorld: true,
    description:
      "仅支持原声/翻唱录音片段。原版含纯音乐可按指纹定位，翻唱、清唱和现场版可凭唱词找多个版本。无需连接音乐账号，向网易云发送指纹或音频片段。不支持纯旋律哼唱、MIDI、乐谱或纯单音合成旋律。按歌名或歌词查找用 search_music。",
    input: z.strictObject({
      file_id: fileId.describe(
        "储物柜音频编号，支持不超过 8 MiB 的 PCM WAV、MP3、M4A 或 AAC",
      ),
      engine: z
        .enum(["auto", "fingerprint", "unifymatch"])
        .optional()
        .describe(
          "默认 WAV、MP3 用 fingerprint 匹配原版及纯伴奏，不跨版本。M4A、AAC 仅用 unifymatch，其他格式也可手选此引擎识别人声唱词，不识别纯音乐",
        ),
      offset_sec: z
        .number()
        .min(0)
        .max(3600)
        .optional()
        .describe("截取起点，单位秒，默认从头开始"),
      duration_sec: z
        .literal([2, 3, 4, 6, 9, 12, 15])
        .optional()
        .describe("截取秒数，默认 6，剩余音频不足时请缩短窗口"),
    }),
    output: z.strictObject({
      ...base,
      engine: z
        .enum(["fingerprint", "unifymatch"])
        .describe("实际使用的识曲引擎"),
      format: z
        .enum(["wav", "mp3", "m4a", "aac"])
        .describe("根据文件内容识别的音频格式"),
      offset_sec: z.number().describe("请求片段距文件开头的秒数"),
      duration_sec: z.int().describe("本次识别窗口长度，单位秒"),
      no_match_reason: z.int().optional().describe("无候选时上游提供的原因码"),
      matches: z
        .array(
          z
            .strictObject({
              id: id.describe("曲库歌曲编号，可用于 get_track"),
              name: z.string().describe("候选歌曲名称"),
              artists: z
                .array(z.string().describe("艺人署名"))
                .describe("演唱或演奏者名单"),
              album_id: id.optional().describe("专辑编号"),
              artist_ids: z
                .array(id)
                .optional()
                .describe("按署名顺序返回有编号的歌手"),
              duration_ms: z.int().optional().describe("原曲时长，毫秒"),
              album: text.describe("所属专辑名称，未提供时为空"),
              start_time_ms: num.describe(
                "片段起点相对原曲开头的毫秒偏移，可为负，未定位时为空",
              ),
            })
            .describe("上游返回的候选曲目"),
        )
        .describe("按上游顺序列出前十首匹配歌曲，无匹配时为空数组"),
    }),
  }),
  readTool({
    name: "search_music",
    title: "搜索音乐与热搜",
    description:
      "按词搜索音乐或用歌词找歌，读已知歌曲歌词用 get_track，浏览榜单和曲风用 discover_music。批量搜歌每项返回首个匹配或失败状态。热搜无需关键词，hot_detail 含热度，suggest_entities 联想多类资源。热搜和联想只限条数。",
    openWorld: true,
    input: z
      .strictObject({
        mode: z
          .enum([
            "tracks",
            "batch_tracks",
            "playlists",
            "artists",
            "albums",
            "lyrics",
            "podcasts",
            "mvs",
            "users",
            "suggest",
            "suggest_entities",
            "hot",
            "hot_detail",
          ])
          .describe("查询模式"),
        query: query.optional().describe("单次搜索词"),
        queries: z
          .array(query.describe("歌曲搜索词"))
          .min(1)
          .max(10)
          .optional()
          .describe("批量搜歌的有序查询词"),
        ...page,
      })
      .refine(
        (a) =>
          a.mode === "hot" || a.mode === "hot_detail"
            ? fields(a, [], ["limit"])
            : a.mode === "batch_tracks"
              ? fields(a, ["queries"])
              : fields(
                  a,
                  ["query"],
                  a.mode === "suggest" || a.mode === "suggest_entities"
                    ? ["limit"]
                    : paging,
                ),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      hot_details: z
        .array(
          z.strictObject({
            keyword: z.string().describe("榜单展示的搜索词"),
            score: num.describe("热搜热度"),
            description: z.string().describe("榜单副标题"),
            icon_type: num.describe("图标类型码"),
          }),
        )
        .optional()
        .describe("热搜排行与热度信息"),
      keywords: z.array(z.string()).optional().describe("可继续搜索的候选词"),
      matches: z
        .array(
          z.strictObject({
            query: z.string().describe("对应的原始检索词"),
            track: card.nullable().describe("首个匹配曲目，无匹配时为空"),
            failed: z
              .boolean()
              .describe("true 为单项请求失败，false 且 track 为空表示未匹配。"),
          }),
        )
        .optional()
        .describe("与批量检索词逐项对应"),
    }),
  }),
  readTool({
    name: "discover_music",
    title: "榜单、精选与曲风",
    description:
      "浏览公开榜单、新歌、新专辑、歌手和播客。按关键词查找用 search_music。普通歌单可按标签和排序查找，新歌和新碟可选地区。查细分曲风歌曲先从 styles 的 children 取编号。",
    openWorld: true,
    input: z
      .strictObject({
        mode: z
          .enum([
            "charts",
            "playlists",
            "highquality_playlists",
            "playlist_tags",
            "new_songs",
            "new_albums",
            "artists",
            "styles",
            "style_songs",
            "mvs",
            "podcasts",
          ])
          .describe("查询模式"),
        ...page,
        tag: playlistTagSchema
          .optional()
          .describe("官方歌单标签白名单中的标签"),
        style_id: id
          .optional()
          .describe("从 styles 父项或 children 取曲风编号"),
        area: z
          .enum(["ALL", "ZH", "EA", "JP", "KR", "OTHER"])
          .optional()
          .describe(
            "新歌、新碟或歌手地区，依次为全部、华语、欧美、日本、韩国、其他，其他仅限歌手",
          ),
        type: z
          .enum(["all", "male", "female", "group"])
          .optional()
          .describe("歌手类别，默认全部"),
        initial: z
          .string()
          .regex(/^[a-zA-Z#]$/)
          .optional()
          .describe("歌手首字母，# 表示其他"),
        order: z
          .enum(["hot", "new"])
          .optional()
          .describe("普通歌单按热门或最新排序，默认热门"),
        mv_area: z
          .enum(["全部", "内地", "港台", "欧美", "日本", "韩国"])
          .optional()
          .describe("MV 地区，默认全部"),
        mv_type: z
          .enum(["全部", "官方版", "原生", "现场版", "网易出品"])
          .optional()
          .describe("MV 类型，默认全部"),
        mv_order: z
          .enum(["上升最快", "最热", "最新"])
          .optional()
          .describe("MV 排序，默认上升最快"),
      })
      .refine(
        (a) =>
          a.mode === "playlist_tags"
            ? fields(a, [])
            : (a.area !== "OTHER" || a.mode === "artists") &&
              fields(a, a.mode === "style_songs" ? ["style_id"] : [], [
                ...paging,
                ...((
                  {
                    playlists: ["tag", "order"],
                    highquality_playlists: ["tag"],
                    new_songs: ["area"],
                    new_albums: ["area"],
                    artists: ["area", "type", "initial"],
                    mvs: ["mv_area", "mv_type", "mv_order"],
                  } as Record<string, string[]>
                )[a.mode] ?? []),
              ]),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      items: z
        .array(
          card.extend({
            children: z
              .array(card.pick({ id: true, name: true }))
              .optional()
              .describe("可直接按编号查歌的子曲风"),
          }),
        )
        .describe("本页资源卡片"),
      tags: z.array(z.string()).optional().describe("可用于筛选歌单的标签"),
    }),
  }),
  readTool({
    name: "get_track",
    title: "歌曲详情、歌词与百科",
    description:
      "详情与播放传歌曲编号列表，其他视图传单个编号。relations 查百科关联的歌手、版本和歌单，翻唱仅列搜索结果中标明同一原曲的版本。临时播放链接仅限本人权益，每次最多五首，返回实得音质和试听范围。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "detail",
            "lyrics",
            "wiki",
            "relations",
            "similar",
            "covers",
            "playback_url",
          ])
          .describe("查看内容"),
        track_ids: ids.max(30).optional().describe("详情或播放的歌曲编号列表"),
        track_id: id.optional().describe("单曲编号"),
        include_yrc: z
          .boolean()
          .optional()
          .describe("是否加查逐字时间轴和对应译文、罗马音"),
        quality: z
          .enum([
            "standard",
            "higher",
            "exhigh",
            "lossless",
            "hires",
            "jyeffect",
            "sky",
            "jymaster",
          ])
          .optional()
          .describe("播放请求音质"),
      })
      .refine(
        (a) =>
          a.view === "playback_url"
            ? fields(a, ["track_ids"], ["quality"]) &&
              (a.track_ids?.length ?? 0) <= 5
            : a.view === "detail"
              ? fields(a, ["track_ids"])
              : fields(
                  a,
                  ["track_id"],
                  a.view === "lyrics" ? ["include_yrc"] : [],
                ),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...base,
      items: z.array(card).optional().describe("本页资源卡片"),
      playback: z
        .array(playback)
        .optional()
        .describe("当前通道的播放地址及限制"),
      lyrics: lyrics.optional().describe("按版本区分的歌词内容"),
      original: z
        .strictObject({
          id: id.describe("平台资源编号，保留数字字符串"),
          name: z.string().describe("资源展示名"),
          artists: z
            .array(z.string())
            .optional()
            .describe("按署名顺序排列的艺人"),
          album_id: id.optional().describe("原曲所属专辑编号"),
        })
        .optional()
        .describe("原曲，资料缺失时仅含编号"),
      relations: z
        .array(
          z.strictObject({
            type: z
              .enum(["artist", "similar", "version", "playlist"])
              .describe("关联资源的分类"),
            id: id.describe("平台资源编号，保留数字字符串"),
            name: z.string().describe("资源展示名"),
          }),
        )
        .optional()
        .describe("百科关联艺人、相似歌曲、其他版本和歌单，各最多五项"),
      summary: z.string().optional().describe("曲目百科摘要"),
      truncated: z
        .boolean()
        .optional()
        .describe("任一歌词版本或百科摘要被截短，无后续页。"),
    }),
  }),
  readTool({
    name: "get_playlist",
    title: "歌单详情与曲目检索",
    description:
      "已知歌单编号查曲目，列我的歌单用 list_library。私密歌单用本人身份，可核对本地待定快照。筛选至少提供关键词或时间条件。心动模式使用本人身份，需起始歌曲。续页带回上页版本。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum(["detail", "tracks", "filter_tracks", "intelligence"])
          .describe("查看内容"),
        playlist_id: playlist,
        private: z.boolean().optional().describe("使用本人身份查看"),
        track_id: id.optional().describe("心动模式起始歌曲编号"),
        version: z.string().max(80).optional().describe("上一页的歌单版本"),
        ...page,
        ...filter,
      })
      .refine(
        (a) =>
          validTime(a) &&
          (a.view === "intelligence"
            ? fields(a, ["playlist_id", "track_id"], ["private"]) &&
              a.private !== false
            : a.view === "detail"
              ? fields(a, ["playlist_id"], ["private"])
              : fields(
                  a,
                  ["playlist_id"],
                  [
                    "private",
                    "version",
                    ...paging,
                    ...(a.view === "filter_tracks" ? filters : []),
                  ],
                ) &&
                (a.view !== "filter_tracks" ||
                  filters.some((k) => Object.hasOwn(a, k)))),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      version: z
        .string()
        .optional()
        .describe("整单曲序和加入时间的版本，变更后从头读取。"),
    }),
  }),
  readTool({
    name: "get_catalog_entity",
    title: "歌手、专辑、播客与链接",
    description:
      "解析分享链接中的类型和编号，或用编号查歌手、作品、专辑、播客、节目、音乐视频或用户公开主页。mv_playback_url 按本人权益获取临时链接。按名称找编号用 search_music。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "resolve_link",
            "artist",
            "artist_songs",
            "artist_albums",
            "album",
            "podcast",
            "podcast_programs",
            "podcast_episode",
            "user",
            "mv_playback_url",
            "mv",
          ])
          .describe("查看内容"),
        id: id.optional().describe("资源编号"),
        link: z
          .string()
          .min(1)
          .max(2048)
          .optional()
          .describe("网易云音乐官方链接或含链接的分享文案"),
        order: z
          .enum(["hot", "time"])
          .optional()
          .describe("歌手歌曲按热度或时间排序，默认热度"),
        asc: z.boolean().optional().describe("播客节目是否从最早一期开始"),
        r: z
          .literal([240, 480, 720, 1080])
          .optional()
          .describe("MV 播放清晰度，默认 1080 像素"),
        ...page,
      })
      .refine(
        (a) =>
          a.view === "resolve_link"
            ? fields(a, ["link"])
            : fields(
                a,
                ["id"],
                [
                  "artist_songs",
                  "artist_albums",
                  "podcast_programs",
                  "album",
                ].includes(a.view)
                  ? [
                      ...paging,
                      ...(a.view === "artist_songs"
                        ? ["order"]
                        : a.view === "podcast_programs"
                          ? ["asc"]
                          : []),
                    ]
                  : a.view === "mv_playback_url"
                    ? ["r"]
                    : [],
              ),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      resource_type: z
        .string()
        .optional()
        .describe(
          "分享链接中的类型。song 对应歌曲，program 对应单集，djradio 对应播客。",
        ),
      id: id.optional().describe("平台资源编号，保留数字字符串"),
      entity: card.optional().describe("目标资源的详情卡片"),
      playback: z
        .strictObject({
          id: id.describe("平台资源编号，保留数字字符串"),
          url: text.describe("本人临时播放链接，不可用时为空"),
          code: num.optional().describe("上游播放状态码"),
          resolution: num.describe("实际清晰度，像素高度"),
          expires_in_sec: num.describe("有效秒数"),
        })
        .optional()
        .describe("当前通道的播放地址及限制"),
    }),
  }),
  readTool({
    name: "list_comments",
    title: "音乐评论与楼层回复",
    description:
      "查公开评论或楼层回复。顶层默认最新，续页沿用资源、排序和父评论。收到的回复用 list_messages。",
    openWorld: true,
    input: z
      .strictObject({
        view: z.enum(["comments", "replies"]).describe("查看内容"),
        resource_type: kind.describe(
          "评论所属资源类型，歌曲选 track，节目单集选 episode。",
        ),
        id: target,
        sort: z
          .enum(["recommended", "hot", "latest"])
          .optional()
          .describe("仅顶层，依次为推荐、热评、最新"),
        parent_id: id
          .optional()
          .describe("查 replies 时提供所属评论编号，查顶层评论时省略"),
        limit,
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe("上一页的后续游标"),
      })
      .refine(
        (a) =>
          (a.view === "replies") === (a.parent_id !== undefined) &&
          (a.view === "comments" || !a.sort),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...base,
      items: z
        .array(
          z.strictObject({
            id: id.describe("当前评论的平台编号"),
            content: z.string().describe("评论摘要，长文本按单页预算截短"),
            author_id: id.nullable().describe("评论作者编号"),
            reply_count: num.describe("楼层回复数"),
            be_replied: z
              .strictObject({
                id: id.nullable().describe("被回复的评论编号"),
                author: text.describe("发布者昵称"),
                content: z.string().describe("被回复的原文摘录"),
              })
              .optional()
              .describe("被回复评论的摘要"),
            author: text.describe("发布者昵称"),
            time_ms: num.describe("发布时刻，毫秒时间戳"),
            likes: num.describe("评论收到的点赞数"),
          }),
        )
        .describe("当前页评论或楼内回复"),
      actual_sort: z
        .enum(["recommended", "hot", "latest"])
        .optional()
        .describe("上游实际排序，游客推荐可能返回热评"),
      total_count: num.describe("当前评论区或楼层总条数"),
      next_cursor: text.describe("同一视图的续页标记，末页为空"),
    }),
  }),
  readTool({
    name: "get_account_status",
    title: "账号状态与撤回快照",
    description:
      "查看本人绑定状态、会员、歌单统计和可撤回的曲目变更。尚未连接或授权已过期时，请将 connect_url 发给用户以重新连接。查他人主页用 get_catalog_entity。",
    openWorld: false,
    input: z.strictObject({
      include_profile: z
        .boolean()
        .optional()
        .describe("额外查询本人主页、等级进度、会员与收藏统计"),
      verify_account: z.boolean().optional().describe("是否立即验证连接"),
    }),
    output: z.strictObject({
      ...base,
      connected: z.boolean().describe("当前绑定是否可用"),
      session_status: z.string().describe("本地记录的授权状态"),
      connect_url: z.string().describe("连接或重新授权的页面地址"),
      account_id: id.nullable().optional().describe("已绑定账号编号"),
      display_name: text.optional().describe("绑定昵称"),
      auth_method: text.optional().describe("连接方式"),
      connected_at: num.optional().describe("连接时间，毫秒时间戳"),
      last_verified_at: num.optional().describe("最近验证时间，毫秒时间戳"),
      last_refreshed_at: num.optional().describe("最近续期时间，毫秒时间戳"),
      last_error_code: text.optional().describe("最近连接错误码"),
      created_playlist_count: num.describe("自建歌单数，未取全时为空"),
      subscribed_playlist_count: num.describe("收藏歌单数，未取全时为空"),
      ...profileFields,
      vip_expires_at: num.optional().describe("黑胶会员到期时间，毫秒时间戳"),
      svip_expires_at: num.optional().describe("黑胶 SVIP 到期毫秒时间戳"),
      music_package_expires_at: num.optional().describe("音乐包到期毫秒时间戳"),
      public_play_record: z
        .boolean()
        .optional()
        .describe("他人能否查看听歌记录"),
      red_vip_level: num.optional().describe("黑胶会员等级"),
      level_progress: z
        .strictObject({
          progress: z.number().nullable().describe("升级进度，0 到 1"),
          plays: num.describe("当前等级累计听歌数"),
          required_plays: num.describe("升至下一级所需听歌数"),
          login_days: num.describe("已累计登录天数"),
          required_days: num.describe("升至下一级所需登录天数"),
        })
        .optional()
        .describe("当前听歌数、登录天数与下一级门槛"),
      subscriptions: z
        .strictObject({
          created_podcasts: num.describe("自建播客数"),
          artists: num.describe("收藏歌手数"),
          podcasts: num.describe("已订阅播客数"),
          mvs: num.describe("已收藏音乐视频数"),
          programs: num.describe("已收藏单集数"),
        })
        .optional()
        .describe("收藏歌手、播客、视频及节目数"),
      vip_type: num.describe("平台会员类型码"),
      liked_playlist_id: id.nullable().describe("本人红心歌单编号"),
      liked_count: num.describe("本人红心曲目数"),
      playlist_count: num.describe("未连接或列表未取全时为空。"),
      snapshots: z
        .array(
          z.strictObject({
            snapshot_id: z.string().describe("撤回时定位本次操作的标识"),
            playlist_id: id.describe("操作涉及的歌单编号"),
            action: z.string().describe("快照记录的曲目变更类型"),
            track_count: z.int().describe("快照保存的曲目数"),
            created_at: z.int().describe("快照创建的毫秒时间戳"),
          }),
        )
        .describe("处于可撤回状态的近期记录，执行前仍核对歌单。"),
    }),
  }),
  readTool({
    name: "list_library",
    title: "个人歌单、红心、收藏与云盘",
    description:
      "查个人歌单、红心、收藏、关注、粉丝与云盘，指定 uid 可查公开歌单。红心曲目可按关键词或加入时间筛选，批量检查红心选 check_liked 并传 track_ids。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "playlists",
            "liked_tracks",
            "check_liked",
            "artists",
            "albums",
            "podcasts",
            "follows",
            "followers",
            "cloud",
          ])
          .describe("查看内容"),
        ...page,
        ...filter,
        uid: id
          .optional()
          .describe("仅 playlists 可传，匿名查指定用户公开歌单"),
        track_ids: ids.max(30).optional().describe("待检查红心的歌曲编号列表"),
      })
      .refine(
        (a) =>
          validTime(a) &&
          (a.view === "check_liked"
            ? fields(a, ["track_ids"])
            : fields(
                a,
                [],
                a.view === "liked_tracks"
                  ? [...paging, ...filters]
                  : a.view === "playlists"
                    ? [...paging, "uid"]
                    : paging,
              )),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      used_bytes: num.optional().describe("云盘已用字节数"),
      max_bytes: num.optional().describe("云盘容量，字节"),
    }),
  }),
  readTool({
    name: "get_recommendations",
    title: "每日推荐与私人漫游",
    description:
      "查询本人的每日歌曲和推荐歌单，附上游提供的理由。私人漫游每次可能换批，浏览公开榜单用 discover_music。",
    openWorld: true,
    input: z
      .strictObject({
        mode: z
          .enum(["daily_tracks", "daily_playlists", "personal_fm"])
          .describe("查询模式"),
        sub_mode: z
          .enum(["DEFAULT", "FAMILIAR", "EXPLORE", "SCENE_RCMD"])
          .optional()
          .describe("漫游偏好，依次为常规、熟悉、探索、场景"),
      })
      .refine(
        (a) => a.mode === "personal_fm" || !a.sub_mode,
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...base,
      items: z.array(card).describe("本页资源卡片"),
    }),
  }),
  readTool({
    name: "get_listening_history",
    title: "听歌排行、记录与画像",
    description:
      "查询近期播放、周榜、累计排行。画像按累计排行样本的播放次数统计艺人，合唱各计全额，不代表完整历史。",
    openWorld: false,
    input: z
      .strictObject({
        view: z
          .enum([
            "recent_tracks",
            "recent_playlists",
            "recent_albums",
            "recent_podcasts",
            "top_week",
            "top_all",
            "profile",
          ])
          .describe("查看内容"),
        ...page,
      })
      .refine(
        (a) => a.view !== "profile" || fields(a, []),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...list,
      scope: z.literal("top_all").optional().describe("累计排行样本"),
      total_plays: z.int().optional().describe("样本播放总次数，合唱只计一次"),
      top_tracks: z
        .array(
          z.strictObject({
            id: id.describe("平台资源编号，保留数字字符串"),
            name: z.string().describe("资源展示名"),
            play_count: z.int().describe("本人在统计样本中的播放次数"),
          }),
        )
        .optional()
        .describe("样本中播放次数最高的五首"),
      sample_size: z.int().optional().describe("本次累计排行样本的曲目数。"),
      artists: z
        .array(
          z.strictObject({
            name: z.string().describe("艺人署名"),
            artist_id: id.nullable().describe("艺人编号，缺失时按名称归组"),
            plays: z.int().describe("参与曲目的播放次数之和"),
            tracks: z
              .int()
              .describe("该艺人出现的曲目条目数，不按播放次数加权。"),
          }),
        )
        .optional()
        .describe("按艺人聚合的播放统计"),
    }),
  }),
  readTool({
    name: "list_messages",
    title: "消息中心与动态",
    description:
      "只读查看收到的评论回复、@我、通知、私信会话与历史或好友动态。摘要最多四百字，不缓存。查私信历史时用会话中的 peer_uid，翻页沿用原视图和用户。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "comments",
            "forwards",
            "notices",
            "private_users",
            "private_history",
            "events",
          ])
          .describe("依次为评论回复、@我、通知、私信会话、私信历史、好友动态"),
        uid: id.optional().describe("仅私信历史必填，对方用户编号"),
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe("上一页返回的 next_cursor"),
        limit: limit.describe("每页条数，默认二十条"),
      })
      .refine(
        (a) =>
          fields(a, a.view === "private_history" ? ["uid"] : [], [
            "cursor",
            "limit",
          ]),
        "仅查询私信历史时须提供对方用户编号",
      ),
    output: z.strictObject({
      ...base,
      items: z
        .array(
          z.strictObject({
            id: id.describe("消息条目标识，区别于会话对方"),
            type: z.string().describe("消息或动态类别"),
            text: z.string().max(400).describe("消息摘要，可能截短或为空。"),
            author: text.describe("发布者昵称"),
            author_id: id.nullable().describe("发布者账号编号"),
            time_ms: num.describe("发布时刻，毫秒时间戳"),
            resource: z
              .strictObject({
                id: id.nullable().describe("平台资源编号，保留数字字符串"),
                name: z.string().describe("资源展示名"),
                type: text.describe("关联资源的分类"),
              })
              .optional()
              .describe("关联或分享资源，仅保留编号、名称和类型或上游类型码"),
            liked_count: num.optional().describe("动态点赞数"),
            comment_count: num.optional().describe("动态评论数"),
            share_count: num.optional().describe("动态分享数"),
            peer_uid: id
              .nullable()
              .optional()
              .describe("会话对方的账号编号，可能为空，区别于条目 id。"),
            unread: num.optional().describe("会话未读消息数"),
          }),
        )
        .describe("当前页消息或动态摘要"),
      new_count: num.optional().describe("当前视图的新消息数"),
      next_cursor: text.describe("仅在同视图、同一用户下续页。"),
    }),
  }),
  writeTool({
    name: "manage_cloud",
    title: "管理云盘歌曲",
    description:
      "确认后上传授权 MP3 或删除至多二十首歌曲，也可纠正或取消匹配。当前编号用 list_library 查云盘。上传可指定曲名、艺人和专辑，未填艺人或专辑时标为未知。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller_and_precondition",
    input: z
      .strictObject({
        action: z
          .enum(["upload", "match", "delete"])
          .describe("上传、纠正匹配或删除"),
        file_id: fileId
          .optional()
          .describe("上传时提供储物柜文件编号，仅支持不超过 8 MiB 的 MP3"),
        song: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .optional()
          .describe("上传曲名，默认取文件名去掉扩展名"),
        artist: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .optional()
          .describe("上传歌曲的艺术家署名"),
        album: z
          .string()
          .trim()
          .min(1)
          .max(128)
          .optional()
          .describe("上传歌曲所属专辑"),
        confirm_upload: z
          .boolean()
          .optional()
          .describe("用户明确同意将文件上传至网易云盘后设为真"),
        song_id: id.optional().describe("仅匹配时必填，云盘歌曲当前编号"),
        adjust_song_id: z
          .string()
          .regex(/^(?:0|[1-9]\d{0,23})$/)
          .optional()
          .describe("仅匹配时必填，目标曲库歌曲编号，传字符串 0 取消匹配"),
        song_ids: ids
          .max(20)
          .refine(unique)
          .optional()
          .describe("仅删除时必填，各项为云盘歌曲编号，且不得重复。"),
        confirm_delete: z
          .boolean()
          .optional()
          .describe("仅删除时必填，用户明确确认删除后设为真"),
      })
      .refine(
        (a) =>
          a.action === "upload"
            ? fields(
                a,
                ["file_id", "confirm_upload"],
                ["song", "artist", "album"],
              ) && a.confirm_upload === true
            : a.action === "match"
              ? fields(a, ["song_id", "adjust_song_id"])
              : fields(a, ["song_ids", "confirm_delete"]) &&
                a.confirm_delete === true,
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("批量删除时为请求的首个编号。"),
      matched_song_id: id
        .nullable()
        .describe("取消匹配后未知为字符串 0，非匹配操作为空。"),
      deleted_count: num.describe("成功请求中的歌曲数，未逐首回查。"),
    }),
  }),
  writeTool({
    name: "manage_playlist",
    title: "管理歌单与恢复误删",
    description:
      "创建歌单默认公开，也可换封面、改资料、恢复或按全部歌单编号排序。标签限官方歌单标签白名单。删除和私密转公开须明确确认，公开不可逆。增删和调整歌曲顺序用 update_playlist_tracks。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller_and_precondition",
    input: z
      .strictObject({
        action: z
          .enum([
            "create",
            "update_meta",
            "update_cover",
            "make_public",
            "delete",
            "recover",
            "reorder_playlists",
          ])
          .describe("歌单管理方式"),
        playlist_id: playlist
          .optional()
          .describe("修改、公开、删除或恢复的歌单编号"),
        playlist_ids: ids
          .max(2000)
          .refine(unique)
          .optional()
          .describe("排序后的完整歌单编号列表"),
        name: query.optional().describe("歌单名称"),
        privacy: z
          .enum(["public", "private"])
          .optional()
          .describe("仅创建时可选，默认公开，private 为私密"),
        file_id: imageFile,
        description: z.string().max(1000).optional().describe("歌单简介"),
        tags: z
          .array(playlistTagSchema.describe("官方歌单标签"))
          .max(3)
          .refine(unique)
          .optional()
          .describe("新标签列表"),
        confirm_public: z
          .boolean()
          .optional()
          .describe("仅私密歌单转为公开时必填，用户确认不可逆后设为真"),
        confirm_delete: z.boolean().optional().describe("已确认删除整个歌单"),
      })
      .refine(
        (a) =>
          a.action === "create"
            ? fields(a, ["name"], ["privacy"])
            : a.action === "update_cover"
              ? fields(a, ["playlist_id", "file_id"])
              : a.action === "reorder_playlists"
                ? fields(a, ["playlist_ids"])
                : a.action === "update_meta"
                  ? fields(
                      a,
                      ["playlist_id"],
                      ["name", "description", "tags"],
                    ) && Object.keys(a).length > 2
                  : a.action === "delete"
                    ? fields(a, ["playlist_id", "confirm_delete"]) &&
                      a.confirm_delete === true
                    : a.action === "make_public"
                      ? fields(a, ["playlist_id", "confirm_public"]) &&
                        a.confirm_public === true
                      : fields(a, ["playlist_id"]),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("整单排序时为首项编号。"),
    }),
  }),
  writeTool({
    name: "update_playlist_tracks",
    title: "编辑歌单曲目与撤回",
    description:
      "增删歌曲、按完整列表调序或凭快照撤回。移除或撤回操作若会一次删除超过二十首歌曲，须先征得用户明确确认。撤回仅恢复成员和顺序。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller_and_precondition",
    input: z
      .strictObject({
        action: z
          .enum(["add", "remove", "reorder", "undo"])
          .describe("曲目编辑方式"),
        playlist_id: playlist,
        track_ids: ids
          .max(2000)
          .refine(unique)
          .optional()
          .describe("待增删或重新排列的有序歌曲编号"),
        snapshot_id: z
          .string()
          .min(1)
          .max(128)
          .optional()
          .describe("撤回所用快照标识"),
        confirm_bulk: z
          .boolean()
          .optional()
          .describe("移除或撤回会删掉超过二十首歌曲时，用户明确确认后设为真"),
      })
      .refine(
        (a) =>
          fields(
            a,
            ["playlist_id", a.action === "undo" ? "snapshot_id" : "track_ids"],
            ["remove", "undo"].includes(a.action) ? ["confirm_bulk"] : [],
          ),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...write,
      snapshot_id: z
        .string()
        .describe("本次曲目变更的撤回凭据，仅对应当前歌单。"),
      added_count: z.int().describe("已确认新增的曲目数"),
      removed_count: z.int().describe("已确认移除的曲目数"),
      skipped_ids: z.array(id).describe("添加时已在歌单或移除时不存在的编号"),
      track_count: z.int().describe("变更后的歌单曲目数"),
    }),
  }),
  writeTool({
    name: "update_library",
    title: "红心、收藏与头像管理",
    description:
      "设置歌曲红心或歌单、歌手、专辑、播客的收藏状态。更换本人公开头像须明确确认，仅传图片编号和确认标记，返回本人用户编号。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller_and_precondition",
    input: z
      .strictObject({
        action: z
          .enum([
            "update_avatar",
            "like_track",
            "unlike_track",
            "subscribe_playlist",
            "unsubscribe_playlist",
            "subscribe_artist",
            "unsubscribe_artist",
            "subscribe_album",
            "unsubscribe_album",
            "subscribe_podcast",
            "unsubscribe_podcast",
          ])
          .describe("设置收藏状态或更换头像"),
        id: target.optional().describe("红心或收藏操作的目标资源编号"),
        file_id: imageFile,
        confirm_avatar: z
          .boolean()
          .optional()
          .describe("用户明确确认覆盖公开头像后设为真"),
      })
      .refine(
        (a) =>
          a.action === "update_avatar"
            ? fields(a, ["file_id", "confirm_avatar"]) &&
              a.confirm_avatar === true
            : fields(a, ["id"]),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("换头像时为本人编号。"),
    }),
  }),
  writeTool({
    name: "post_feedback",
    title: "推荐负反馈与评论点赞",
    description:
      "提交日推或私人漫游负反馈，或调整单集、评论点赞。确认后提交，负反馈结果不明时不重发。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller",
    input: z
      .strictObject({
        action: z
          .enum([
            "dislike_daily_track",
            "trash_fm_track",
            "like_episode",
            "unlike_episode",
            "like_comment",
            "unlike_comment",
          ])
          .describe("推荐、单集或评论反馈方式"),
        id: id.describe(
          "负反馈填歌曲编号，播客点赞或取消赞填单集编号，评论操作填评论所属资源的编号",
        ),
        resource_type: kind
          .optional()
          .describe("仅评论点赞或取消赞时提供，指定评论所属资源类型"),
        comment_id: id
          .optional()
          .describe("仅评论点赞或取消赞时提供，指定目标评论编号"),
      })
      .refine(
        (a) =>
          fields(
            a,
            a.action.endsWith("_comment")
              ? ["id", "resource_type", "comment_id"]
              : ["id"],
          ),
        "请核对所选分支的参数与确认条件",
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("评论反馈时为所属资源编号。"),
    }),
  }),
] as const;
export type MusicHandlers = Handlers<typeof tools, NeteaseContext>;
