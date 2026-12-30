import { tools } from "./tools";
export const manifest = {
  slug: "netease-music",
  serverInfo: { name: "netease-music", version: "1.0.0" },
  instructions:
    "搜索和浏览网易云音乐内容，管理个人歌单、收藏与推荐反馈。查询详情时若缺少资源编号，先搜索或解析分享链接。公开资料可直接查，消息、私信、好友动态、云盘、私密歌单、收藏、推荐、历史和临时播放链接需要先连接账号。播放仅限本人官方权益，注意试听区间和有效期。修改前确认目标与操作，结果不明先读回核对，切勿自动重发。撤回歌单曲目变更时，只恢复歌曲成员和顺序。封面、头像及云盘上传只需 file_id，无需公开下载链接。",
  tools,
} as const;
