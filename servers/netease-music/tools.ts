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

const podcastStatus = {
  category_id: id.optional().describe("播客分类编号"),
  last_program_name: text.optional().describe("最近一期标题"),
  last_program_at: num.optional().describe("最近一期发布时间戳，毫秒"),
  new_program_count: num.optional().describe("新节目数"),
  finished: z.boolean().optional().describe("是否完结"),
};
const playback = z.strictObject({
  id: id.describe("平台资源编号，保留数字字符串"),
  url: text.describe("临时原址，可能为 HTTP。仅允许 TLS 时拒用明文地址"),
  status: z
    .enum(["available", "trial", "unavailable", "missing"])
    .describe("missing 表示无记录，unavailable 表示有记录但无可用地址。"),
  is_trial: z.boolean().describe("是否仅提供试听片段"),
  trial_start_ms: num.describe("试听起点，距曲首毫秒数"),
  trial_end_ms: num.describe("试听终点，距曲首毫秒数"),
  sr: num.describe("采样率，赫兹"),
  gain: z.number().nullable().describe("响度增益，分贝"),
  peak: z.number().nullable().describe("响度峰值"),
  code: num.describe("单曲状态码"),
  payed: num.describe("付费状态码"),
  encode_type: text.describe(
    "上游编码标签，可能固定为 mp3，实际格式以 type 为准",
  ),
  url_source: num.or(z.string()).describe("播放来源码"),
  listen_type: num.describe("试听类型码"),
  play_reason: text.or(z.int()).describe("播放原因或原因码"),
  actual_quality: text.describe("实际提供的音质，可能与请求不同。"),
  br: num.describe("实际码率，位每秒"),
  type: text.describe("实际音频格式"),
  time: num.describe("实际音频时长，毫秒"),
  cannot_listen_reason: num.describe("上游试听限制原因码"),
  size_bytes: num.describe("当前音质的文件字节数"),
  md5: text.describe("音频文件校验摘要"),
  expires_in_sec: num.describe("播放地址剩余有效秒数"),
});
function branch<T extends object>(
  valid: (
    a: T,
    fields: (required: string[], optional?: string[]) => boolean,
  ) => boolean,
  fallback = "请核对分支参数",
) {
  return (a: T, ctx: z.RefinementCtx) => {
    let hint = "";
    const ok = valid(a, (required, optional = []) => {
      const keys = Object.keys(a).filter(
        (k) => !["action", "mode", "view"].includes(k),
      );
      const confirmation = required.find(
        (k) => k.startsWith("confirm_") && Reflect.get(a, k) !== true,
      );
      const missing = required.filter(
        (k) => !keys.includes(k) && k !== confirmation,
      );
      const extra = keys.filter(
        (k) => !required.includes(k) && !optional.includes(k),
      );
      hint = [
        confirmation &&
          "请先向用户确认操作目标及影响，未获确认不得提交 " + confirmation,
        missing.length && "缺少 " + missing.join("、"),
        extra.length && "该分支不能传 " + extra.join("、"),
      ]
        .filter(Boolean)
        .join("。");
      return !hint;
    });
    if (!ok)
      ctx.addIssue({
        code: "custom",
        message: hint || fallback,
        params: { branch: true },
      });
  };
}
const paging = ["offset", "limit"],
  filters = Object.keys(filter);
const historyComment = z.strictObject({
  id: id.describe("评论编号"),
  text: z.string().describe("评论摘要，按页截短"),
  time_ms: num.describe("发表时间戳，毫秒"),
  liked_count: num.describe("获赞数"),
  status: num.describe("平台状态码，非零不代表公开"),
  thread_id: text.describe("评论线程号"),
  parent_comment_id: id.nullable().describe("父评论编号"),
  resource: z
    .strictObject({
      id: id.nullable().describe("所属资源编号"),
      type: text.describe("资源分类"),
      name: text.describe("资源名称"),
      artist: text.describe("首位艺人"),
    })
    .describe("所属资源摘要"),
});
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
      "按词搜索音乐或用 lyrics 按歌词找歌，读已知歌曲歌词用 get_track，浏览榜单和曲风用 discover_music。歌曲可含热度和原曲编号。批量搜歌每项返回首个匹配或失败状态。热搜无需关键词，hot_detail 含热度，suggest_entities 联想多类资源。热搜和联想只限条数。",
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
      .superRefine(
        branch((a, fields) =>
          a.mode === "hot" || a.mode === "hot_detail"
            ? fields([], ["limit"])
            : a.mode === "batch_tracks"
              ? fields(["queries"])
              : fields(
                  ["query"],
                  a.mode === "suggest" || a.mode === "suggest_entities"
                    ? ["limit"]
                    : paging,
                ),
        ),
      ),
    output: z.strictObject({
      ...list,
      corrected_query: z.string().optional().describe("平台实际采用的纠错词"),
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
      "浏览公开榜单、新歌、新专辑、歌手和播客。按关键词查找用 search_music。普通歌单可按标签和排序查找，新歌和新碟可选地区。曲风用 styles 的子编号。picked 系列和 exclusive 为公开推荐。精品歌单用 next_before 续页。",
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
            "style_head",
            "style_albums",
            "style_artists",
            "style_playlists",
            "top_artists",
            "artist_mvs",
            "top_mvs",
            "first_mvs",
            "similar_mvs",
            "similar_artists",
            "similar_playlists",
            "podcast_categories",
            "top_podcasts",
            "recommended_podcasts",
            "top_programs",
            "picked_playlists",
            "picked_songs",
            "picked_mvs",
            "picked_programs",
            "exclusive",
            "mvs",
            "podcasts",
          ])
          .describe("查询模式"),
        ...page,
        before: z
          .int()
          .positive()
          .optional()
          .describe("精品歌单上一页的 next_before"),
        id: id
          .optional()
          .describe(
            "artist_mvs 和 similar_artists 传歌手编号，similar_mvs 传 MV 编号，similar_playlists 传歌曲编号",
          ),
        tag: playlistTagSchema
          .optional()
          .describe("官方歌单标签白名单中的标签"),
        sort: z
          .literal([0, 1, 2])
          .optional()
          .describe("仅曲风歌曲，0 综合，1 最新，2 精选前三十首"),
        category_id: id.optional().describe("仅热门播客，取播客详情的分类编号"),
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
          .describe("普通歌单按热门或最新，播客榜按热门或新晋，默认热门"),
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
      .superRefine(
        branch(
          (a, fields) =>
            a.mode === "playlist_tags"
              ? fields([])
              : a.mode === "highquality_playlists"
                ? fields([], ["limit", "tag", "before"])
                : a.mode === "style_head"
                  ? fields(["style_id"])
                  : (a.area !== "OTHER" || a.mode === "artists") &&
                    fields(
                      a.mode.startsWith("style_")
                        ? ["style_id"]
                        : a.mode.startsWith("similar_") ||
                            a.mode === "artist_mvs"
                          ? ["id"]
                          : [],
                      [
                        ...paging,
                        ...((
                          {
                            style_songs: ["sort"],
                            podcasts: ["category_id"],
                            playlists: ["tag", "order"],
                            top_podcasts: ["order"],
                            new_songs: ["area"],
                            new_albums: ["area"],
                            artists: ["area", "type", "initial"],
                            mvs: ["mv_area", "mv_type", "mv_order"],
                          } as Record<string, string[]>
                        )[a.mode] ?? []),
                      ],
                    ),
          "area 为 OTHER 仅限 artists",
        ),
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
      next_before: num.optional().describe("精品歌单续页时间戳，末页为空"),
      tags: z.array(z.string()).optional().describe("可用于筛选歌单的标签"),
    }),
  }),
  readTool({
    name: "get_track",
    title: "歌曲详情、歌词与百科",
    description:
      "detail 与播放传歌曲编号列表。详情可含碟号、音轨号、热度、原曲和试听类型。quality_specs 查单曲音质规格，其他单曲视图也传 track_id。relations 查百科关联的歌手、版本和歌单，翻唱仅列搜索结果中标明同一原曲的版本。临时播放链接仅限本人权益，每次最多五首，返回实得音质和试听范围。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "detail",
            "lyrics",
            "quality_specs",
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
        immerse_type: z
          .enum([
            "aac",
            "aac2",
            "ste",
            "ste2",
            "ste3",
            "c513",
            "c51",
            "c512",
            "vi",
            "vi2",
            "bi2",
          ])
          .optional()
          .describe("仅 sky 或 vivid 播放，取 quality_specs 中对应的 it 变体"),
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
            "dolby",
            "vivid",
          ])
          .optional()
          .describe(
            "请求档位，sky 为空间音频，dolby 为杜比，vivid 为臻音全景声",
          ),
      })
      .superRefine(
        branch(
          (a, fields) =>
            a.view === "playback_url"
              ? fields(["track_ids"], ["quality", "immerse_type"]) &&
                (!a.immerse_type ||
                  (/^(vi|vi2|bi2)$/.test(a.immerse_type)
                    ? a.quality === "vivid"
                    : a.quality === "sky")) &&
                (a.track_ids?.length ?? 0) <= 5
              : a.view === "detail"
                ? fields(["track_ids"])
                : fields(
                    ["track_id"],
                    a.view === "lyrics" ? ["include_yrc"] : [],
                  ),
          "playback_url 最多五首，immerse_type 须匹配 quality 的 vivid 或 sky",
        ),
      ),
    output: z.strictObject({
      ...base,
      items: z.array(card).optional().describe("本页资源卡片"),
      specs: z
        .array(
          z.strictObject({
            level: z.string().describe("上游档位，sks 和 vis 的每个变体各一行"),
            br: num.describe("码率，位每秒"),
            fid: z
              .union([z.int(), id])
              .nullable()
              .describe("文件标识，可能为零"),
            size: num.describe("文件字节数"),
            vd: z.number().nullable().describe("音量差"),
            sr: num.describe("采样率，赫兹"),
            it: text.describe("空间音频变体"),
          }),
        )
        .optional()
        .describe("quality_specs 返回单曲非空音质规格，不代表本人有播放权限"),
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
          album: z.string().optional().describe("原曲专辑名"),
        })
        .optional()
        .describe("原曲，资料缺失时仅含编号"),
      relations: z
        .array(
          z.strictObject({
            type: z
              .enum(["artist", "similar", "version", "playlist"])
              .describe("关联资源的分类"),
            artists: z.array(z.string()).optional().describe("版本艺人"),
            track_count: z.int().optional().describe("歌单曲目数"),
            play_count: z.int().optional().describe("歌单播放量"),
            id: id.describe("平台资源编号，保留数字字符串"),
            name: z.string().describe("资源展示名"),
          }),
        )
        .optional()
        .describe(
          "wiki 给出相关歌曲和歌单，relations 分列艺人、相似曲、版本和歌单，各最多十项",
        ),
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
      "dynamic 查公开播放、收藏和互动计数。已知歌单编号查曲目，列我的歌单用 list_library。私密歌单用本人身份，可核对本地待定快照。筛选至少提供关键词或时间条件。心动模式使用本人身份，需起始歌曲。续页带回上页版本。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "detail",
            "dynamic",
            "tracks",
            "filter_tracks",
            "intelligence",
          ])
          .describe("查看内容"),
        playlist_id: playlist,
        private: z.boolean().optional().describe("使用本人身份查看"),
        track_id: id.optional().describe("心动模式起始歌曲编号"),
        version: z.string().max(80).optional().describe("上一页的歌单版本"),
        ...page,
        ...filter,
      })
      .superRefine(
        branch(
          (a, fields) =>
            validTime(a) &&
            (a.view === "dynamic"
              ? fields(["playlist_id"])
              : a.view === "intelligence"
                ? fields(["playlist_id", "track_id"], ["private"]) &&
                  a.private !== false
                : a.view === "detail"
                  ? fields(["playlist_id"], ["private"])
                  : fields(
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
          "since 须早于 before，intelligence 不能传 private=false，filter_tracks 至少传一个筛选条件",
        ),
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
      "解析分享链接中的类型和编号，或用编号查歌手、作品、专辑、播客、节目、音乐视频或用户公开主页。mv_playback_url 按本人权益获取临时链接。artist_intro 传歌手编号，voice_lyric 传单集编号。按名称找编号用 search_music。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "resolve_link",
            "artist",
            "artist_songs",
            "artist_intro",
            "voice_lyric",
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
      .superRefine(
        branch((a, fields) =>
          a.view === "resolve_link"
            ? fields(["link"])
            : fields(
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
        ),
      ),
    output: z.strictObject({
      ...list,
      introduction: z.string().optional().describe("歌手介绍，最多四千字"),
      lyric_url: text
        .optional()
        .describe("单集官方字幕地址，可能为 HTTP，缺失时为空"),
      resource_type: z
        .string()
        .optional()
        .describe(
          "分享链接中的类型。song 对应歌曲，program 对应单集，djradio 对应播客。",
        ),
      id: id.optional().describe("平台资源编号，保留数字字符串"),
      entity: card
        .extend({
          ...podcastStatus,
          podcast_id: id.optional().describe("单集所属播客编号"),
          podcast_name: text.optional().describe("所属播客名"),
          sub_type: text.optional().describe("专辑版本类型"),
          paid: z.boolean().optional().describe("平台标记的专辑付费状态"),
          certification: text.optional().describe("歌手认证头衔"),
          artist_uid: id.optional().describe("歌手入驻账号编号"),
        })
        .optional()
        .describe("目标资源的详情卡片"),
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
        resource_type: kind
          .or(z.literal("event"))
          .describe("歌曲用 track，单集用 episode，动态用 event"),
        id: target
          .or(z.string().regex(/^A_EV_2_\d{1,24}_\d{1,24}$/))
          .describe(
            "动态须传 list_messages 返回的完整 thread_id，其他类型传资源编号",
          ),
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
      .superRefine(
        branch(
          (a) =>
            (a.resource_type === "event") === a.id.startsWith("A_EV_2_") &&
            (a.view === "replies") === (a.parent_id !== undefined) &&
            (a.view === "comments" || !a.sort),
          "event 的 id 须用 A_EV_2_ 前缀，仅 replies 必传 parent_id，仅 comments 可传 sort",
        ),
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
      "查个人歌单、红心、收藏、关注、粉丝与云盘。MV 续页可能无总数，按 next_offset 继续。粉丝查询限前一千条，指定 uid 可查公开歌单。红心曲目可按关键词或加入时间筛选，批量检查红心选 check_liked 并传 track_ids。",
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
            "mvs",
            "cloud",
          ])
          .describe("查看内容"),
        ...page,
        ...filter,
        query: query
          .optional()
          .describe(
            "红心按关键词筛选，云盘只筛当前页，空页仍按 next_offset 续查",
          ),
        uid: id
          .optional()
          .describe("仅 playlists 可传，匿名查指定用户公开歌单"),
        track_ids: ids.max(30).optional().describe("待检查红心的歌曲编号列表"),
      })
      .superRefine(
        branch(
          (a, fields) =>
            validTime(a) &&
            (a.view === "check_liked"
              ? fields(["track_ids"])
              : fields(
                  [],
                  a.view === "liked_tracks"
                    ? [...paging, ...filters]
                    : a.view === "playlists"
                      ? [...paging, "uid"]
                      : a.view === "cloud"
                        ? [...paging, "query"]
                        : paging,
                )),
          "since 须早于 before",
        ),
      ),
    output: z.strictObject({
      ...list,
      podcast_updates: z
        .array(
          z.strictObject({ id: id.describe("播客编号"), ...podcastStatus }),
        )
        .optional()
        .describe("订阅播客本页更新情况"),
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
      .superRefine(
        branch(
          (a) => a.mode === "personal_fm" || !a.sub_mode,
          "sub_mode 仅用于 personal_fm",
        ),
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
      "近期播放仅限本人，排行与画像可查平台允许公开的指定用户。画像按排行样本统计，合唱艺人各计全额，缺发行时间的歌曲不计年代。",
    openWorld: true,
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
        uid: id.optional().describe("仅排行或画像，省略查本人"),
        scope: z
          .enum(["top_week", "top_all"])
          .optional()
          .describe("仅画像，选本周或累计排行，默认累计"),
        ...page,
      })
      .superRefine(
        branch((a, fields) =>
          a.view === "profile"
            ? fields([], ["uid", "scope"])
            : fields(
                [],
                a.view.startsWith("top_") ? [...paging, "uid"] : paging,
              ),
        ),
      ),
    output: z.strictObject({
      ...list,
      scope: z
        .enum(["top_week", "top_all"])
        .optional()
        .describe("实际排行样本"),
      top_albums: z
        .array(
          z.strictObject({
            id: id.describe("专辑编号"),
            name: z.string().describe("专辑名"),
            plays: z.int().describe("播放次数"),
          }),
        )
        .optional()
        .describe("播放最多的五张专辑"),
      decades: z
        .array(
          z.strictObject({
            decade: z.int().describe("年代起始年份"),
            plays: z.int().describe("播放次数"),
          }),
        )
        .optional()
        .describe("按发行年代汇总"),
      total_plays: z.int().optional().describe("样本播放总次数，合唱只计一次"),
      top_tracks: z
        .array(
          z.strictObject({
            id: id.describe("平台资源编号，保留数字字符串"),
            name: z.string().describe("资源展示名"),
            play_count: z.int().describe("样本用户播放次数"),
          }),
        )
        .optional()
        .describe("样本中播放次数最高的五首"),
      sample_size: z.int().optional().describe("本次排行样本的曲目数。"),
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
      "查未读、本人发表的历史评论与首页高赞、互动消息、私信和动态，摘要不缓存。查私信历史时用会话中的 peer_uid，翻页沿用原视图和用户。",
    openWorld: true,
    input: z
      .strictObject({
        view: z
          .enum([
            "comments",
            "unread",
            "comment_history",
            "forwards",
            "notices",
            "private_users",
            "private_history",
            "events",
          ])
          .describe(
            "comments 查收到的回复，comment_history 查本人发表的评论，forwards 查 @我，unread 查未读汇总且不分页",
          ),
        uid: id
          .optional()
          .describe("私信历史必填对方编号，events 可指定公开动态作者编号"),
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe("上一页返回的 next_cursor"),
        limit: limit.describe("历史评论每页至多十五条，其余列表默认二十条"),
      })
      .superRefine(
        branch((a, fields) =>
          a.view === "unread"
            ? fields([])
            : fields(a.view === "private_history" ? ["uid"] : [], [
                "cursor",
                "limit",
                ...(a.view === "events" ? ["uid"] : []),
              ]),
        ),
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
            thread_id: text.optional().describe("动态评论线程号"),
            pic_count: num.optional().describe("动态图片数"),
            liked: z.boolean().optional().describe("本人是否点赞动态"),
            be_replied_content: text.optional().describe("被回复内容摘要"),
            parent_comment_id: id.nullable().optional().describe("父评论编号"),
            resource_type: text.optional().describe("被评论的资源类型"),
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
        .describe(
          "当前页消息或动态摘要，历史评论看 history，未读汇总看 unread",
        ),
      history: z
        .array(historyComment)
        .optional()
        .describe("本人历史评论，按时间续页"),
      hot_comments: z
        .array(historyComment)
        .optional()
        .describe("首页平台精选高赞，最多十五条，不保证覆盖全部历史"),
      comment_count: num.optional().describe("上游报告的历史评论条数"),
      unread: z
        .strictObject({
          comments: num.describe("评论未读数"),
          mentions: num.describe("提及未读数"),
          notices: num.describe("通知未读数"),
          private_messages: num.describe("私信未读数"),
        })
        .optional()
        .describe("未读汇总，缺失时为空"),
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
      .superRefine(
        branch((a, fields) =>
          a.action === "upload"
            ? fields(["file_id", "confirm_upload"], ["song", "artist", "album"])
            : a.action === "match"
              ? fields(["song_id", "adjust_song_id"])
              : fields(["song_ids", "confirm_delete"]),
        ),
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
      "创建歌单默认私密，也可换封面、改资料、恢复或按全部歌单编号排序。标签限官方歌单标签白名单。删除、公开创建和私密转公开须明确确认，公开不可逆。增删和调整歌曲顺序用 update_playlist_tracks。",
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
          .describe("创建默认私密，公开须指定 public 并确认"),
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
          .describe("公开创建或转为公开时，须先向用户确认公开影响"),
        confirm_delete: z.boolean().optional().describe("已确认删除整个歌单"),
      })
      .superRefine(
        branch(
          (a, fields) =>
            a.action === "create"
              ? fields(
                  a.privacy === "public"
                    ? ["name", "confirm_public"]
                    : ["name"],
                  ["privacy"],
                )
              : a.action === "update_cover"
                ? fields(["playlist_id", "file_id"])
                : a.action === "reorder_playlists"
                  ? fields(["playlist_ids"])
                  : a.action === "update_meta"
                    ? fields(
                        ["playlist_id"],
                        ["name", "description", "tags"],
                      ) && Object.keys(a).length > 2
                    : a.action === "delete"
                      ? fields(["playlist_id", "confirm_delete"])
                      : a.action === "make_public"
                        ? fields(["playlist_id", "confirm_public"])
                        : fields(["playlist_id"]),
          "update_meta 至少提供 name、description 或 tags",
        ),
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("整单排序时为首项编号。"),
      privacy: z
        .enum(["private", "public"])
        .optional()
        .describe("创建后的可见性，缺失时用 get_playlist 核验"),
    }),
  }),
  writeTool({
    name: "update_playlist_tracks",
    title: "编辑歌单曲目与撤回",
    description:
      "增删歌曲、按完整列表调序或凭快照撤回。请求移除超过二十首，或撤回会删除超过二十首时，须先征得用户明确确认。撤回仅恢复成员和顺序。",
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
          .describe("请求移除或撤回将删除超过二十首时，须先向用户确认影响"),
      })
      .superRefine(
        branch((a, fields) =>
          fields(
            [
              "playlist_id",
              a.action === "undo" ? "snapshot_id" : "track_ids",
              ...(a.action === "remove" && (a.track_ids?.length ?? 0) > 20
                ? ["confirm_bulk"]
                : []),
            ],
            ["remove", "undo"].includes(a.action) ? ["confirm_bulk"] : [],
          ),
        ),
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
    title: "红心、收藏、关注与头像管理",
    description:
      "设置歌曲红心或歌单、歌手、专辑、播客、MV 的收藏状态，先确认目标与操作。关注或取关用户须确认社交影响。更换本人公开头像须明确确认，仅传图片编号和确认标记，返回本人用户编号。",
    openWorld: true,
    destructive: true,
    idempotent: false,
    confirmation: "caller_and_precondition",
    input: z
      .strictObject({
        action: z
          .enum([
            "update_avatar",
            "follow_user",
            "unfollow_user",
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
            "subscribe_mv",
            "unsubscribe_mv",
          ])
          .describe("设置收藏、关注状态或更换头像"),
        id: target.optional().describe("目标资源或用户编号"),
        file_id: imageFile,
        confirm_follow: z
          .boolean()
          .optional()
          .describe("用户明确确认关注或取关后设为真"),
        confirm_avatar: z
          .boolean()
          .optional()
          .describe("用户明确确认覆盖公开头像后设为真"),
      })
      .superRefine(
        branch((a, fields) =>
          a.action === "update_avatar"
            ? fields(["file_id", "confirm_avatar"])
            : a.action === "follow_user" || a.action === "unfollow_user"
              ? fields(["id", "confirm_follow"])
              : fields(["id"]),
        ),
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
      .superRefine(
        branch((a, fields) =>
          fields(
            a.action.endsWith("_comment")
              ? ["id", "resource_type", "comment_id"]
              : ["id"],
          ),
        ),
      ),
    output: z.strictObject({
      ...write,
      id: write.id.describe("评论反馈时为所属资源编号。"),
    }),
  }),
] as const;
export type MusicHandlers = Handlers<typeof tools, NeteaseContext>;
