import { catalog } from "../../catalog";
import { it, expect } from "vitest";
import { search, hubTools } from "../../gateway/codemode";
import { scope } from "../../gateway/mcp/scope";
import tools from "../../catalog/tools.json";
import { toolTitles } from "../../web/content/tool-titles.zh-CN";
import { pages } from "../../scripts/build";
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
  const disabled = scope({ "netease-music": { enabled: false } });
  expect(
    JSON.stringify(search({ query: "网易云 私信" }, disabled)),
  ).not.toMatch(/netease-music|网易云/);
});

it("uses tool descriptions as single source for all services", async () => {
  for (const t of tools) expect(toolTitles[t.id]).toBeTruthy();
  const site = await pages();
  for (const { slug } of services) {
    const html = site[`servers/${slug}.html`];
    expect(html).toContain(`lang="zh-CN"`);
    const sample = tools.find((t) => t.service === slug)!;
    expect(html).toContain(sample.description);
  }
});

it("keeps hub tools localized and bound to scoped examples and service enums", () => {
  for (const { slug } of services) {
    const access = scope(
      Object.fromEntries(
        services.map((s) => [s.slug, { enabled: s.slug === slug }]),
      ),
    );
    const tools = hubTools(access).tools;
    if (!tools[0] || !tools[1]) throw Error("Missing root tools");
    expect(tools.map((t) => t.name)).toEqual(["search_tools", "run_code"]);
    expect(tools[0].description).toContain("当前可用服务");
    expect(tools[1].description).toMatch(/示例：return await hub\./);
    if (slug === "netease-music")
      expect(tools[1].description).toContain("get_account_status({})");
    if (slug === "tomato-novel")
      expect(tools[1].description).toContain('search_books({mode:"hot"})');
    if (
      catalog
        .find((e) => e.slug === slug)
        ?.tools.map((t) => t.name)
        .join() === "echo"
    ) {
      expect(tools[1].description).toContain(
        `hub.${slug.replace("-", "_")}.echo({ message: "ping" })`,
      );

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
      expect(result.service_instructions[slug]).toMatch(/占位.*echo/);
    }
    const schema = tools[0].inputSchema as any;
    expect(schema.properties.service.enum).toEqual([slug]);
  }
});
