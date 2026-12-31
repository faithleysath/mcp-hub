import { catalog } from "../../catalog";
import { it, expect } from "vitest";
import { search, hubTools } from "../../gateway/codemode";
import { scope } from "../../gateway/mcp/scope";
import { services } from "../../shared/services";

it("recalls tomato-novel with 20 high-frequency Chinese and English queries at top rank", () => {
  const cases: Array<[string, string]> = [
    ["fanqie search chapter", "search_book_text"],
    ["fanqie bookmark highlight", "list_marks"],
    ["番茄 排行榜", "discover_catalog"],
    ["番茄 离线搜索", "search_library"],
    ["番茄 解析链接", "get_book"],
    ["番茄 章节摘要", "get_directory"],
    ["番茄 发评论", "post_community"],
    ["novel archive", "manage_library"],
    ["番茄 搜小说", "search_books"],
    ["novel search", "search_books"],
    ["番茄 书评", "list_community"],
    ["番茄 段评", "list_community"],
    ["番茄 书架", "list_shelf"],
    ["fanqie bookshelf", "list_shelf"],
    ["番茄 阅读进度", "get_progress"],
    ["fanqie reading progress", "get_progress"],
    ["番茄 笔记", "list_marks"],
    ["番茄 催更", "get_book"],
    ["番茄 目录", "get_directory"],
    ["番茄 账号连接", "get_library_status"],
  ];
  for (const [query, expected] of cases) {
    const r = search({ query, limit: 5 });
    expect(r.items[0]?.id, query).toBe(`tomato-novel.${expected}`);
  }
});

it("recalls files tools for common Chinese and English queries", () => {
  const cases: Array<[string, string]> = [
    ["暂存文件", "put_file"],
    ["创建上传", "create_upload"],
    ["确认上传", "complete_upload"],
    ["文件列表", "list_files"],
    ["预览文件", "get_file"],
    ["文件续期", "update_file"],
    ["删除文件", "delete_files"],
    ["创建短链", "create_link"],
    ["撤销短链", "revoke_link"],
    ["储物柜容量", "get_status"],
    ["storage quota", "get_status"],
    ["save text", "put_file"],
    ["reserve upload", "create_upload"],
    ["finish upload", "complete_upload"],
    ["list files", "list_files"],
    ["preview image", "get_file"],
    ["append text", "update_file"],
    ["remove file", "delete_files"],
    ["revoke link", "revoke_link"],
    ["download link", "create_link"],
  ];
  for (const [query, expected] of cases) {
    const r = search({ query, limit: 5 });
    expect(r.items[0]?.id, query).toBe(`files.${expected}`);
  }
  expect(
    search({ query: "file storage upload", limit: 3 }).items[0]?.id.startsWith(
      "files.",
    ),
  ).toBe(true);
});

it("ranks music and near-neighbor intents by full id", () => {
  const cases = {
    recognize_track: "网易云 听歌识曲|wyy fingerprint|录音 识曲",
    search_music: "网易云 搜歌|wyy search|wyy song",
    discover_music: "网易云 排行榜|wyy discover",
    get_track: "网易云 歌词|歌曲 试听|wyy lyrics",
    get_playlist: "网易云 歌单|cloudmusic playlist|wyy playlist tracks",
    get_catalog_entity: "网易云 短链|网易云 分享链接|网易云 解析链接|wyy album",
    list_comments: "网易云 评论|wyy comments",
    get_account_status: "网易云 会员|wyy account",
    list_library:
      "网易云 红心|网易云 云盘|网易云 云盘列表|查看云盘|wyy check liked",
    get_recommendations: "私人漫游|wyy recommendations",
    get_listening_history: "听歌历史|wyy listening history|网易云 听歌记录",
    list_messages:
      "网易云 私信|网易云 评论回复|wyy messages|wyy private messages",
    manage_cloud: "上传 MP3|wyy upload|wyy cloud upload",
    manage_playlist: "歌单 封面|wyy create playlist|wyy playlist cover",
    update_playlist_tracks:
      "wyy update playlist tracks|wyy add tracks|wyy add playlist tracks",
    update_library: "网易云 头像",
    post_feedback: "网易云 评论 点赞|wyy feedback",
  };
  for (const [tool, variants] of Object.entries(cases))
    for (const query of variants.split("|")) {
      const ids = search({ query, limit: 5 }).items.map((t) => t.id);
      expect.soft(ids[0], query).toBe("netease-music." + tool);
    }
  for (const [query, id] of Object.entries({
    "番茄 评论": "tomato-novel.list_community",
    "番茄 发评论": "tomato-novel.post_community",
    "番茄 消息": "tomato-novel.list_messages",
    "番茄 解析链接": "tomato-novel.get_book",
    "下载 短链": "files.create_link",
  }))
    expect.soft(search({ query, limit: 5 }).items[0]?.id, query).toBe(id);
});
it("prioritizes actions and distinguishes platform tools", () => {
  for (const [query, id] of Object.entries({
    "分享 文件": "files.create_link",
    "歌单 添加": "netease-music.update_playlist_tracks",
    "歌曲 加入 歌单": "netease-music.update_playlist_tracks",
    修改头像: "netease-music.update_library",
    查进度: "tomato-novel.get_progress",
    "search lyrics": "netease-music.search_music",
  }))
    expect(search({ query }).items[0]?.id, query).toBe(id);
  expect(search({ query: "files" }).items).toEqual(
    search({ service: "files" }).items,
  );
  expect(search({ query: "哼唱" }).items[0]?.description).toContain(
    "不支持纯旋律哼唱",
  );
  expect(
    search({ tool: "list_messages" })
      .items.map((t) => t.id)
      .sort(),
  ).toEqual(["netease-music.list_messages", "tomato-novel.list_messages"]);
  for (const name of ["inspect_calls", "report_andon"])
    for (const args of [{ tool: name }, { query: name }])
      expect(search(args)).toMatchObject({
        items: [],
        notice: expect.stringContaining("顶层工具"),
      });
});
it("does not cross services for unsupported requests", () => {
  for (const query of [
    "网易云 书架",
    "番茄 歌词",
    "番茄 私信",
    "files 私信",
    "files 云盘",
    "网易云 删除文件",
    "ai 生成图片",
    "B站 视频",
    "腾讯音乐",
  ])
    expect
      .soft(search({ query, limit: 5 }), query)
      .toMatchObject({
        total: 0,
        items: [],
        next_cursor: null,
        notice: expect.stringContaining("浏览"),
      });
  const disabled = scope(catalog.filter(e=>e.slug!=="netease-music"));
  expect(
    JSON.stringify(search({ query: "网易云 私信" }, disabled)),
  ).not.toMatch(/netease-music|网易云/);
});

it("keeps hub tools bound to scoped examples and service enums", () => {
  for (const { slug } of services) {
    const access = scope(catalog.filter(e=>e.slug===slug));
    const rootTools = hubTools(access).tools;
    if (!rootTools[0] || !rootTools[1]) throw Error("Missing root tools");
    expect(rootTools.map((t) => t.name)).toEqual([
      "search_tools",
      "run_code",
      "inspect_calls",
      "report_andon",
    ]);
    const scopedName = slug.replace("-", "_");
    const entry = catalog.find((e) => e.slug === slug)!;
    const example = rootTools[1].description.match(
      /return await hub\.(\w+)\.(\w+)\(/,
    );
    expect(example?.[1]).toBe(scopedName);
    expect(entry.tools.map((t) => t.name)).toContain(example?.[2]);
    if (entry.tools.map((t) => t.name).join() === "echo") {
      const result = search({ service: slug, detail: true }, access);
      expect(result.items).toMatchObject([
        {
          id: slug + ".echo",
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
      ]);
    }
    const schema = rootTools[0].inputSchema as any;
    expect(schema.properties.service.enum).toEqual([slug]);
  }
});
