import type { ServiceSlug } from "./services";

const labels = {
  "tomato-novel.search_books":
    "搜索小说 搜小说 搜书 找小说 书名 作者 热搜 联想词 角色 novel search books hot suggest character",
  "tomato-novel.discover_catalog":
    "分类 书城 榜单 排行榜 热门榜 新书榜 分类筛选 巅峰榜 推荐 短篇 category bookstore rank ranking peak rankings",
  "tomato-novel.get_book":
    "作品详情 书详情 简介 标签 解析链接 解析短链 作者 关联推荐 分享链接 短链 催更 book detail author share url resolve link",
  "tomato-novel.get_directory":
    "章节目录 目录 章节列表 元信息 章节预览 章节摘要 本章说 章节数 toc directory chapter list summary",
  "tomato-novel.get_chapter":
    "章节正文 段落 插图 阅读正文 读正文 看小说 章节内容 正文阅读 chapter content read text paragraphs",
  "tomato-novel.search_book_text":
    "书内搜索 全文检索 关键词 单书搜索 搜正文 找片段 search book text chapter fulltext keyword",
  "tomato-novel.list_user_profile":
    "读者主页 作者主页 用户主页 获赞最多 推书 作者有话说 个人讨论 user profile",
  "tomato-novel.list_community":
    "评论 书评 章评 段评 本章说 章节评论 书友圈 duanping 弹幕 回复 划线 摘录 书圈 评论详情 book club comment review chapter paragraph replies highlights bullet forum detail",
  "tomato-novel.list_messages":
    "消息 消息中心 通知 系统通知 未读消息 互动消息 提及 点赞消息 话题消息 回复提醒 message notification messages inbox unread alert notices mentions",
  "tomato-novel.post_community":
    "发评论 评论 发书评 写书评 发段评 段评 回复评论 回复 点赞 点踩 互动 删除评论 删回复 delete comment review paragraph reply like react",
  "tomato-novel.list_shelf":
    "书架 我的书架 在读 历史记录 分组 文件夹 云端书单 阅读历史 追更列表 shelf bookshelf history chase",
  "tomato-novel.update_shelf":
    "加书架 移出书架 收藏 删书 移动分组 整理书架 书架分组 加入追更 取消追更 shelf add remove update bookshelf chase",
  "tomato-novel.get_progress":
    "查进度 阅读进度 阅读统计 批量进度 已读章节 续读 读到哪 进度同步 已读列表 progress reading position",
  "tomato-novel.put_progress":
    "同步进度 更新段落进度 上传进度 保存进度 同步手机 sync progress update upload",
  "tomato-novel.list_marks":
    "划线 书签 笔记 标注列表 我的划线 个人笔记 摘录 批注 bookmark bookmarks highlight highlights marks notes",
  "tomato-novel.put_mark":
    "本地笔记 书签 批注 写笔记 记笔记 加书签 删除笔记 云端划线 远端标注 远端书签 note bookmark highlight mark remote",
  "tomato-novel.search_library":
    "本地书库检索 全文检索 离线中文搜索 离线搜索 搜书库 查笔记 书库搜索 本地搜索 library offline search local notes",
  "tomato-novel.get_library_status":
    "书库状态 账号连接状态 归档进度 连接状态 登录状态 账号状态 归档任务 账号连接 status account connect login",
  "tomato-novel.manage_library":
    "整书归档 全文索引 永久书库 清理正文 归档 下载整书 缓存整书 建立索引 archive novel index fulltext",
  "files.fetch_file":
    "下载 抓取 拉取 远程链接 导入 入库 公开地址 download fetch url https",
  "files.put_file":
    "暂存文件 上传 上传文件 保存文本 暂存文本 图片保存 直存 file upload put save text base64",
  "files.create_upload":
    "创建上传 分步上传 预上传 大文件上传 直传地址 create upload reserve",
  "files.complete_upload": "确认上传 完成上传 上传入库 complete finish upload",
  "files.list_links": "有效短链 分享列表 外链总览 list links",
  "files.list_files": "文件列表 储物柜列表 查找文件 list files storage",
  "files.get_file":
    "查看文件 预览 预览文件 读取文本 文件信息 get read file preview text image",
  "files.get_status":
    "储物柜容量 剩余空间 文件配额 直传状态 storage quota capacity status",
  "files.update_file":
    "文件续期 延长保留 改名 追加文本 修改类型 rename append text update extend retention expire",
  "files.delete_files": "批量删除 删除文件 清空文件 delete remove file",
  "files.create_link":
    "分享 文件 短链 创建短链 分享链接 下载链接 签发短链 share download link url",
  "files.revoke_link": "撤销分享 撤销短链 吊销链接 撤销链接 revoke link",
  "bilibili.echo": "哔哩哔哩 B站 占位 回显 连通性 测试 ping",
  "netease-music.recognize_track":
    "听歌识曲 录音 原声 指纹 音频 identify fingerprint",
  "netease-music.search_music": "搜歌 热搜 歌词 批量 联想 song",
  "netease-music.discover_music": "排行榜 新歌 精选 曲风 标签",
  "netease-music.get_track": "播放 试听 歌词 百科 翻唱 音质 lyrics",
  "netease-music.get_playlist": "歌单 过滤 心动 加入时间 playlist tracks",
  "netease-music.get_catalog_entity":
    "链接 短链 歌手 专辑 播客 节目 album 分享链接 解析链接",
  "netease-music.list_comments": "评论 回复 楼层",
  "netease-music.get_account_status": "账号 登录 撤回 快照 会员",
  "netease-music.list_library":
    "红心 喜欢 收藏 云盘 关注 check liked 云盘列表 查看云盘",
  "netease-music.get_recommendations": "私人漫游 每日推荐 日推",
  "netease-music.get_listening_history": "听歌历史 最近播放 周榜 画像 听歌记录",
  "netease-music.list_messages":
    "消息 私信 会话 通知 评论回复 @我 好友动态 未读 历史评论 高赞评论 private messages",
  "netease-music.manage_cloud":
    "云盘 歌曲 上传 MP3 匹配 纠正 取消匹配 删除 upload",
  "netease-music.manage_playlist":
    "创建 删除 恢复 歌单 封面 排序 标签 公开 私密 create playlist cover",
  "netease-music.update_playlist_tracks":
    "歌单 添加 歌曲 加入 加歌 移除 调序 撤回 add remove reorder",
  "netease-music.update_library": "喜欢 取消 收藏 红心 订阅 修改头像 更换 头像",
  "netease-music.post_feedback": "反馈 不喜欢 垃圾桶 点赞 取消赞 播客 单集",
  "ai.echo": "模型与算法 占位 回显 连通性 测试 ping",
} satisfies Record<`${ServiceSlug}.${string}`, string>;
export type ToolId = keyof typeof labels;
export const keywords: Readonly<Record<string, string>> = labels;
