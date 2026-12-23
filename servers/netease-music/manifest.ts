import { tools } from "./tools";
export const manifest = {
  slug: "netease-music",
  serverInfo: { name: "netease-music", version: "2.0.0" },
  instructions:
    "网易云音乐公开只读查询。先用 netease_search 搜索或 netease_resolve_link 解析分享，再用字符串 ID 查询详情。榜单按歌单读取；按返回的下一偏移量或游标翻页，截断时缩小每页条数。列表省略封面，需要图片时调用 netease_covers。权限和音质仅代表查询节点看到的元数据，不提供播放、下载、账号或写入操作。",
  tools,
} as const;
