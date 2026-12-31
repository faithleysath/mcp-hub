import { z } from "zod";
import { resourceIdPattern } from "../../shared/contracts";
const id = z.string().regex(resourceIdPattern);
export const profileFields = {
  level: z.int().optional().describe("用户等级"),
  listen_songs: z.int().optional().describe("累计听歌数"),
  create_days: z.int().optional().describe("注册天数"),
  follows: z.int().optional().describe("关注人数"),
  followers: z.int().optional().describe("粉丝人数"),
  signature: z.string().optional().describe("个人简介，最多一百六十字"),
};
export const lyrics = z.strictObject({
  lrc: z.string().describe("带时间标签的原文歌词"),
  translation: z.string().optional().describe("译文歌词，可能含时间标签"),
  romanization: z.string().optional().describe("按发音转写的歌词"),
  yrc: z.string().optional().describe("逐字时间轴歌词"),
  klyric: z.string().optional().describe("卡拉 OK 逐字歌词"),
  ytlrc: z.string().optional().describe("逐字版译文"),
  yromalrc: z.string().optional().describe("逐字版罗马音"),
  nolyric: z.boolean().optional().describe("上游明确标为纯音乐"),
  uncollected: z.boolean().optional().describe("上游未收录歌词"),
  lyric_user: z.string().optional().describe("歌词贡献者"),
  trans_user: z.string().optional().describe("翻译贡献者"),
});
export const card = z.strictObject({
  id: id.describe("平台资源编号，保留数字字符串"),
  name: z.string().describe("资源展示名"),
  artists: z.array(z.string()).optional().describe("按署名顺序排列的艺人"),
  added_at: z
    .int()
    .nullable()
    .optional()
    .describe("加入时刻，毫秒时间戳，未知为空。"),
  liked_at: z
    .int()
    .nullable()
    .optional()
    .describe("红心歌单中的加入时刻，毫秒时间戳。"),
  played_at: z.int().nullable().optional().describe("本人播放的毫秒时间戳"),
  play_count: z
    .int()
    .optional()
    .describe("资源播放次数，听歌排行中为本人播放次数"),
  liked: z.boolean().optional().describe("本人是否已标红心"),
  description: z
    .string()
    .optional()
    .describe("简介，列表最多八十字，详情最多一千字"),
  track_count: z.int().optional().describe("歌单、专辑或艺人的曲目总数"),
  duration_ms: z.int().optional().describe("歌曲或节目时长，毫秒"),
  album: z.string().optional().describe("所属专辑名"),
  album_id: id.optional().describe("所属专辑编号"),
  artist_ids: z.array(id).optional().describe("有编号的艺人，顺序与署名一致"),
  alias: z.array(z.string()).optional().describe("别名或译名"),
  cover_url: z.string().optional().describe("作品封面或歌手图片"),
  mv_id: id.optional().describe("关联音乐视频编号"),
  publish_time_ms: z.int().optional().describe("发行时间，毫秒时间戳"),
  fee: z.int().optional().describe("上游收费类型，实际权益以播放结果为准"),
  no: z.int().nonnegative().optional().describe("专辑内音轨号，保留上游零值"),
  cd: z.int().positive().optional().describe("碟号，去除前导零"),
  pop: z.int().min(0).max(100).optional().describe("歌曲热度，零至一百"),
  origin_song_id: id.optional().describe("翻唱对应的原曲编号"),
  origin_song_name: z.string().optional().describe("翻唱对应的原曲名"),
  origin_cover_type: z.int().optional().describe("上游原唱或翻唱类型码"),
  privileges: z
    .strictObject({
      payed: z.int().optional().describe("付费状态码"),
      cs: z.boolean().optional().describe("是否为云盘私有曲"),
      fl: z.int().nonnegative().optional().describe("免费最高码率，位每秒"),
      listen_type: z.int().optional().describe("试听类型码"),
      max_quality: z.string().optional().describe("资源最高音质"),
      play_quality: z.string().optional().describe("当前通道最高播放音质"),
      download_bitrate: z.int().optional().describe("可下载码率，位每秒"),
      download_quality: z.string().optional().describe("最高下载音质"),
      status: z.int().optional().describe("上游版权状态码"),
      playable: z
        .boolean()
        .optional()
        .describe("当前通道有可播码率，不代表本人完整权益"),
      cannot_listen_reason: z.int().optional().describe("上游限制原因码"),
    })
    .optional()
    .describe("当前通道的版权与音质限制"),
  recommend_reason: z.string().optional().describe("日推理由"),
  copywriter: z.string().optional().describe("歌单推荐语"),
  recommended: z.boolean().optional().describe("心动模式是否为新推荐"),
  score: z.int().optional().describe("听歌排行相对分值"),
  creator_id: id.optional().describe("歌单创建者或播客主播编号"),
  creator_name: z.string().optional().describe("歌单创建者或播客主播昵称"),
  subscribed_count: z.int().optional().describe("收藏或订阅人数"),
  comment_count: z.int().optional().describe("评论数"),
  share_count: z.int().optional().describe("分享数"),
  liked_count: z.int().optional().describe("点赞数"),
  tags: z.array(z.string()).optional().describe("歌单标签"),
  privacy: z.enum(["public", "private"]).optional().describe("歌单公开或私密"),
  subscribed: z
    .boolean()
    .optional()
    .describe("本人歌单列表中区分收藏与自建，其余按上游订阅状态"),
  special_type: z.int().optional().describe("歌单类型，5 为红心歌单"),
  update_time: z.int().optional().describe("更新时间，毫秒时间戳"),
  update_frequency: z.string().optional().describe("榜单更新频率"),
  preview: z.array(z.string()).optional().describe("榜单前三首及艺人"),
  company: z.string().optional().describe("发行公司"),
  album_type: z.string().optional().describe("专辑类型"),
  album_count: z.int().optional().describe("歌手专辑数"),
  mv_count: z.int().optional().describe("歌手音乐视频数"),
  category: z.string().optional().describe("播客分类"),
  program_count: z.int().optional().describe("节目总期数"),
  main_song_id: id.optional().describe("播客单集音频对应的歌曲编号"),
  serial_number: z.int().optional().describe("节目期号"),
  created_at: z.int().optional().describe("创建时间，毫秒时间戳"),
  resolutions: z
    .array(z.int())
    .optional()
    .describe("音乐视频可用清晰度，像素高度"),
  publish_date: z.string().optional().describe("音乐视频发行日期"),
  lyric_match: z.string().optional().describe("歌词搜索命中片段"),
  file_size: z.int().optional().describe("云盘文件字节数"),
  file_name: z.string().optional().describe("云盘文件名"),
  bitrate: z.int().optional().describe("云盘上报的码率"),
  upload_time: z.int().optional().describe("上传时间，毫秒时间戳"),
  match_type: z.string().optional().describe("云盘匹配类型"),
  matched_song_id: id
    .optional()
    .describe("云盘关联曲库编号，操作云盘仍用条目 id"),
  matched_song_name: z.string().optional().describe("关联曲库曲名"),
  resource_type: z
    .enum(["track", "artist", "album", "playlist"])
    .optional()
    .describe("联想结果类型"),
  ...profileFields,
});
