import { it, expect, vi } from "vitest";
import { asRecord, dig } from "../../servers/tomato-novel/protocol/json";
import { int64ArrayJson } from "../../servers/tomato-novel/protocol/engine-user";
import { TomatoProtocolEngine } from "../../servers/tomato-novel/protocol/engine";
import type { RuntimeDevice } from "../../servers/tomato-novel/protocol/device";
import type {
  HttpTransport,
  TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";
import { TomatoError } from "../../servers/tomato-novel/errors";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";
import {
  parseComments,
  parseMessageItems,
  parseUnreadSummary,
} from "../../servers/tomato-novel/tools/parsers";
import { handleListMessages } from "../../servers/tomato-novel/tools/user/marks-messages";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";

const outputSchemaOf = (name: string) => {
  const def = tomatoTools.find((t) => t.name === name)!;
  return {
    parse(out: any) {
      const { _trace, ...data } = out;
      return def.output.parse(data);
    },
  };
};

const TEST_DEV: RuntimeDevice = {
  device_id: "7123456789012345678",
  install_id: "7123456789012345699",
  cdid: "11111111-2222-3333-4444-555555555555",
  openudid: "0123456789abcdef",
  device_type: "25053RT47C",
  device_brand: "Redmi",
  os_api: "36",
  os_version: "16",
  resolution: "1280*2620",
  dpi: "520",
  version_code: "72432",
  version_name: "7.2.4.32",
  channel: "xiaomi_1967_64",
  keyBytes: new Uint8Array(16).fill(7),
  keyver: 3,
};

function makeTrRes(status: number, body: unknown): TransportResponse {
  const bodyText = typeof body === "string" ? body : JSON.stringify(body);
  const h = new Headers({ "content-type": "application/json" });
  return {
    status,
    headers: h,
    setCookies: [],
    body: new TextEncoder().encode(bodyText),
    json: () => JSON.parse(bodyText),
    text: () => bodyText,
  };
}

function mockEngine(
  handler?: (req: {
    url: URL;
    method: string;
    headers: Record<string, string>;
    bodyText: string;
  }) => TransportResponse | Promise<TransportResponse>,
) {
  const calls: {
    url: URL;
    method: string;
    headers: Record<string, string>;
    bodyText: string;
    bodyJson: any;
  }[] = [];
  const transport: HttpTransport = {
    async send(req) {
      const url = new URL(req.url);
      const bodyText = req.body ? new TextDecoder().decode(req.body) : "";
      let bodyJson: any = undefined;
      if (bodyText) {
        try {
          bodyJson = JSON.parse(bodyText);
        } catch {
          bodyJson = undefined;
        }
      }
      calls.push({
        url,
        method: req.method,
        headers: req.headers,
        bodyText,
        bodyJson,
      });
      if (handler)
        return handler({
          url,
          method: req.method,
          headers: req.headers,
          bodyText,
        });
      return makeTrRes(200, { code: 0, data: {} });
    },
  };
  const engine = new TomatoProtocolEngine(
    {
      transport,
      getDevice: async (kind) =>
        kind === "j3"
          ? {
              ...TEST_DEV,
              device_type: "23127PN0CC",
              version_code: "61732",
              version_name: "6.1.7.32",
            }
          : TEST_DEV,
      getUserSession: async () => ({
        status: "active",
        jar: { sessionid: "test-session" },
        epoch: 1,
      }),
      saveUserJar: async () => {},
    },
    AbortSignal.timeout(5000),
  );
  return { engine, calls };
}

it("int64ArrayJson preserves 19-digit literals and rejects unsafe or non-integer IDs", () => {
  const a = "7590666381444514329";
  const b = "9223372036854775807";
  const raw = int64ArrayJson([a, b]);
  expect(raw).toBe(`[${a},${b}]`);
  expect(raw.includes(`"${a}"`)).toBe(false);
  for (const bad of [
    "0",
    "007123",
    "-5",
    "abc",
    "9223372036854775808",
    "12345678901234567890",
  ])
    expect(() => int64ArrayJson([bad])).toThrow(TomatoError);
  expect(() => int64ArrayJson([])).toThrow(TomatoError);
});

it("parseBigIntJson converts unsafe integer literals to exact strings", () => {
  const parsed = asRecord(
    parseBigIntJson(
      '{"bookmark_id":1885918940736516123,"small":12,"str":"9223372036854775807"}',
    ),
  );
  expect(parsed.bookmark_id).toBe("1885918940736516123");
  expect(typeof parsed.bookmark_id).toBe("string");
  expect(parsed.small).toBe(12);
});

it("progressList('books') sends int64 bodyText via HTTP transport and parses array data", async () => {
  const bid1 = "7590666381444514329";
  const bid2 = "7590666381444514330";
  const { engine, calls } = mockEngine(() =>
    makeTrRes(200, {
      code: 0,
      data: [{ book_id: bid1, item_id: "123", paragraph_id: "45" }],
    }),
  );
  const r = await engine.usr.progressList("books", {
    book_ids: [bid1, bid2],
    offset: 0,
    limit: 10,
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url.pathname).toBe("/reading/bookapi/read_progress/get/v1/");
  expect(calls[0]!.method).toBe("POST");
  expect(calls[0]!.bodyText).toBe(`{"book_ids":{"0":[${bid1},${bid2}]}}`);
  expect(r.list).toHaveLength(1);
});

it("marksRemote('items') passes query params and ('delete') sends int64 bodyText", async () => {
  const { engine, calls } = mockEngine(({ url }) =>
    url.pathname.includes("/bookmark/del/")
      ? makeTrRes(200, { code: 0, data: { del_count: 1 } })
      : makeTrRes(200, {
          code: 0,
          data: { bookmark_data: [], has_more: false },
        }),
  );
  await engine.usr.marksRemote("items", {
    book_id: "123",
    offset: 0,
    limit: 100,
  });
  expect(calls[0]!.url.searchParams.get("book_id")).toBe("123");
  expect(calls[0]!.url.searchParams.get("limit")).toBe("100");
  expect(calls[0]!.url.searchParams.get("offset")).toBe("0");

  calls.length = 0;
  await engine.usr.marksRemote("delete", {
    bookmark_ids: ["1885918940736516123"],
  });
  expect(calls[0]!.bodyText).toBe('{"bookmark_ids":[1885918940736516123]}');
});

it("parseComments fixes total:0 short-circuit and parses service_id/can_user_del and single object", () => {
  const bookV2 = {
    code: 0,
    data: {
      common_list_info: { total: 0 },
      total: 0,
      comment_cnt: 65467,
      has_more: true,
      next_offset: 5,
      comment: [
        {
          comment_id: "1234567890123456789",
          text: "书评内容",
          service_id: 2,
          can_user_del: true,
          user_info: { user_name: "作者甲" },
          digg_count: 3,
          reply_count: 1,
        },
      ],
    },
  };
  const p = parseComments(bookV2, { lane: "public" });
  expect(p.total).toBe(65467);
  expect(p.hasMore).toBe(true);
  expect(p.comments[0]).toMatchObject({
    comment_id: "1234567890123456789",
    service_id: 2,
    like_count: 3,
    reply_count: 1,
  });
  expect("can_user_del" in p.comments[0]!).toBe(false);
  expect(
    parseComments(bookV2, { lane: "user" }).comments[0]!.can_user_del,
  ).toBe(true);

  // All-zero counts still resolve to numeric 0 rather than undefined.
  expect(
    parseComments({
      code: 0,
      data: { common_list_info: { total: 0 }, comment_cnt: 0, data_list: [] },
    }).total,
  ).toBe(0);

  // book_detail/v returns a single object under data.comment
  const detail = parseComments(
    {
      code: 0,
      data: {
        comment: {
          comment_id: "998877",
          text: "单条详情",
          service_id: 1,
          can_user_del: false,
        },
      },
    },
    { lane: "user" },
  );
  expect(detail.comments).toHaveLength(1);
  expect(detail.comments[0]).toMatchObject({
    comment_id: "998877",
    service_id: 1,
    can_user_del: false,
  });
});

it("communityRead uses book/v2 as 110001 fallback and supports comment_detail", async () => {
  const { engine, calls } = mockEngine(({ url }) => {
    if (url.pathname.includes("/comment/list/"))
      return makeTrRes(200, { code: 110001 });
    return makeTrRes(200, {
      code: 0,
      data: { comment: [], comment_cnt: 0, has_more: false },
    });
  });
  const r = await engine.pub.communityRead("book_reviews", {
    book_id: "7143038691944959011",
    offset: 20,
    limit: 10,
  });
  expect(r.fallbackUsed).toBe(true);
  const fb = calls[1]!;
  expect(fb.url.pathname).toBe("/reading/ugc/novel_comment/book/v2/");
  expect(fb.url.searchParams.get("offset")).toBe("20");
  expect(fb.url.searchParams.get("sort")).toBe("1");
  expect(fb.headers["x-argus"]).toBeTruthy();

  await engine.pub.communityRead("comment_detail", {
    book_id: "7143038691944959011",
    comment_id: "9988",
    service_id: 1,
    offset: 0,
    limit: 20,
  });
  const det = calls[2]!;
  expect(det.url.searchParams.get("service_id")).toBe("1");
  await engine.pub.communityRead("comment_detail", {
    book_id: "7143038691944959011",
    comment_id: "9988",
  });
  expect(calls[3]!.url.searchParams.get("service_id")).toBe("2");
  expect(det.url.searchParams.get("comment_id")).toBe("9988");
});

it("messages recipe aligns j3 device version 73932 across URL, UA and signature headers", async () => {
  const { engine, calls } = mockEngine();
  await engine.usr.messages("comments", { cursor: "", limit: 20 });
  const req = calls[0]!;
  expect(req.url.searchParams.get("version_code")).toBe("73932");
  expect(req.url.searchParams.get("version_name")).toBe("7.3.9.32");
  expect(req.url.searchParams.get("msg_group_type")).toBe("11");
  expect(req.headers["User-Agent"]).toContain("com.dragon.read/73932");
  expect(req.headers["x-gorgon"]?.startsWith("8404")).toBe(true);

  await engine.usr.messages("summary", { force_refresh: true });
  expect(calls[1]!.url.searchParams.get("skip_cache")).toBe("true");
});

it("message parsers handle mixed case, nested wrappers and anti-loop cursors in handler", async () => {
  expect(
    parseUnreadSummary({
      code: 0,
      data: {
        total: "3",
        comment_and_at_me_count: "1",
        im_digg_count: "1",
        topic_comment_count: "0",
        notification_count: "1",
      },
    }),
  ).toEqual({
    total: 3,
    comments: 1,
    likes: 1,
    topics: 0,
    notifications: 1,
  });

  const notif = parseMessageItems("notifications", {
    data: {
      has_more: true,
      data: [
        {
          MsgId: "m1",
          CreateTime: "1797769640",
          IsNew: true,
          Content: { title: "系统标题", content: "系统正文" },
        },
        {
          msg_id: "m2",
          create_time: 1797769700,
          is_new: 0,
          content: '{"title":"次标题","content":"次正文"}',
        },
      ],
    },
  });
  expect(notif.items).toHaveLength(2);
  expect(notif.items[0]).toMatchObject({
    id: "m1",
    kind: "notification",
    title: "系统标题",
    text: "系统正文",
    unread: true,
  });
  expect(notif.items[0]!.time).toBe("2026-12-20T12:27:20.000Z");
  expect(notif.items[1]).toMatchObject({
    id: "m2",
    text: "次正文",
    unread: false,
  });

  const ugc = parseMessageItems("comments", {
    data: {
      has_more: true,
      next_max_msg_id: "cursor-next",
      messages: [
        {
          outer_only: 1,
          msg: {
            msg_id: "u1",
            create_time: "1797769640",
            is_unread_message: true,
            msg_sender: { base_info: { user_name: "发送者" } },
            ugc_msg_content: { content: { body: "回复内容" } },
            msg_expand: { msg_jump_tag: { text: "某书名" } },
            extra: {
              comment_id: "12345678901234567890",
              book_id: "0",
              service_id: "1",
              group_id: "43",
              post_id: "44",
              relative_id: "45",
            },
          },
        },
      ],
    },
  });
  expect(ugc.nextRawCursor).toBe("cursor-next");
  expect(ugc.items[0]).toMatchObject({
    id: "u1",
    kind: "comment",
    title: "某书名",
    text: "回复内容",
    sender_name: "发送者",
    comment_id: "12345678901234567890",
    service_id: 1,
    group_id: "43",
    post_id: "44",
    relative_id: "45",
    unread: true,
  });
  expect(ugc.items[0]!.book_id).toBeUndefined();

  // Handler pagination anti-loop checks + zod output validation.
  const messages = vi
    .fn()
    .mockResolvedValueOnce({
      json: {
        code: 0,
        data: {
          has_more: true,
          next_max_msg_id: "same-cursor",
          messages: [{ msg_id: "a", create_time: 1797769640, text: "hi" }],
        },
      },
      trace: ["API-167:0"],
    })
    .mockResolvedValueOnce({
      json: {
        code: 0,
        data: {
          has_more: true,
          next_max_msg_id: "fresh-next",
          messages: [{ msg_id: "b", create_time: 1797769641, text: "hi2" }],
        },
      },
      trace: ["API-167:0"],
    })
    .mockResolvedValueOnce({
      json: {
        code: 0,
        data: {
          has_more: true,
          data: [],
        },
      },
      trace: ["API-166:0"],
    })
    .mockResolvedValueOnce({
      json: { code: 0, data: { total: "0" } },
      trace: ["API-165:0"],
    });
  const ctx = {
    api: { usr: { messages } },
    now: () => 1798552800000,
  } as any;

  const r1 = await handleListMessages(
    { view: "comments", cursor: "same-cursor", limit: 20 },
    ctx,
  );
  expect(outputSchemaOf("list_messages").parse(r1)).toBeTruthy();
  expect(r1.has_more).toBe(false);
  expect(r1.next_cursor).toBeNull();

  const r2 = await handleListMessages({ view: "comments", limit: 20 }, ctx);
  expect(r2.has_more).toBe(true);
  expect(r2.next_cursor).toBe("fresh-next");
  expect(messages.mock.calls[1]).toEqual([
    "comments",
    { cursor: "", limit: 20 },
  ]);

  const r3 = await handleListMessages(
    { view: "notifications", cursor: "10", limit: 5 },
    ctx,
  );
  expect(r3.has_more).toBe(false);
  expect(r3.next_cursor).toBeNull();

  const r4 = await handleListMessages({ view: "summary" }, ctx);
  expect(outputSchemaOf("list_messages").parse(r4)).toBeTruthy();
  expect((r4 as any).unread?.total).toBe(0);

  // Notification offset cursor advances by returned item count.
  messages.mockResolvedValueOnce({
    json: {
      code: 0,
      data: {
        has_more: true,
        data: [
          { MsgId: "x1", Content: { content: "t1" } },
          { MsgId: "x2", Content: { content: "t2" } },
        ],
      },
    },
    trace: [],
  });
  const r5 = await handleListMessages(
    { view: "notifications", cursor: "6", limit: 5 },
    ctx,
  );
  expect(r5.next_cursor).toBe("8");
});

it("communityWrite delete recipes use verified string IDs and never retry on failure", async () => {
  const { engine, calls } = mockEngine(({ url }) =>
    url.pathname.includes("/del/")
      ? makeTrRes(200, { code: 110001 })
      : makeTrRes(200, { code: 0, data: {} }),
  );

  await expect(
    engine.usr.communityWrite("delete_comment", {
      book_id: "7590666381444514329",
      comment_id: "7724701614108902206",
    }),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  await expect(
    engine.usr.communityWrite("delete_reply", {
      book_id: "7590666381444514329",
      parent_comment_id: "7724701614108902206",
      reply_id: "7724706075073020697",
    }),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });

  expect(calls).toHaveLength(2);
  const dc = calls[0]!;
  expect(dc.url.pathname).toBe("/reading/ugc/novel_comment/del/v");
  expect(dc.method).toBe("POST");
  expect(dc.headers["x-argus"]).toBeTruthy();
  expect(dc.headers["x-gorgon"]).toBeUndefined();
  expect(dc.bodyJson).toEqual({
    book_id: "7590666381444514329",
    comment_id: "7724701614108902206",
  });
  expect(typeof dc.bodyJson.book_id).toBe("string");

  const dr = calls[1]!;
  expect(dr.url.pathname).toBe("/reading/ugc/reply/del/v");
  expect(dr.method).toBe("POST");
  expect(dr.headers["x-gorgon"]?.startsWith("8404")).toBe(true);
  expect(dr.url.searchParams.get("compliance_status")).toBe("0");
  expect(dr.bodyJson).toEqual({
    book_id: "7590666381444514329",
    comment_id: "7724701614108902206",
    reply_id: "7724706075073020697",
  });
});

it("communityWrite normalizes add_reply and add_comment outputs without mixing IDs", async () => {
  const { engine } = mockEngine(({ url }) => {
    if (url.pathname.includes("/reply/add/"))
      return makeTrRes(200, {
        code: 0,
        data: {
          reply: {
            reply_id: "7724706075073020697",
            reply_to_comment_id: "7724701614108902206",
            Common: { service_id: 1 },
          },
        },
      });
    return makeTrRes(200, {
      code: 0,
      data: {
        comment_info: {
          comment_id: "7724701614108902206",
          common: { service_id: 1 },
        },
      },
    });
  });
  const reply = await engine.usr.communityWrite("add_reply", {
    book_id: "1",
    item_id: "2",
    para_index: 0,
    reply_to_comment_id: "7724701614108902206",
    reply_to_user_id: "99",
    text: "回复",
  });
  expect(reply.data).toEqual({
    ok: true,
    reply_id: "7724706075073020697",
    parent_comment_id: "7724701614108902206",
    service_id: 1,
  });
  expect("comment_id" in reply.data).toBe(false);

  const comment = await engine.usr.communityWrite("add_para_comment", {
    book_id: "1",
    item_id: "2",
    para_index: 0,
    text: "段评",
  });
  expect(comment.data).toEqual({
    ok: true,
    comment_id: "7724701614108902206",
    service_id: 1,
  });
});

it("chase read/write recipes send signed HTTP requests and do not retry on error", async () => {
  const { engine, calls } = mockEngine(({ url }) => {
    if (url.pathname.includes("/chase_book/update/"))
      return makeTrRes(200, { code: 100103 });
    return makeTrRes(200, { code: 0, data: { data_list: null } });
  });
  const list = await engine.usr.shelfList("chase", {});
  expect(calls[0]!.url.pathname).toBe("/reading/bookapi/chase_book/list/v1/");
  expect(calls[0]!.method).toBe("GET");
  expect(calls[0]!.headers["x-argus"]).toBeTruthy();
  expect(dig(list.json, "data", "data_list")).toBeNull();

  await expect(
    engine.usr.shelfWrite("add_chase", ["123456"], { now: 1 }),
  ).rejects.toMatchObject({
    code: "REQUEST_FAILED",
    retryable: false,
  });
  expect(calls).toHaveLength(2); // No fall-through to books/update write.
  expect(calls[1]!.url.pathname).toBe("/reading/bookapi/chase_book/update/v1/");
  expect(calls[1]!.method).toBe("POST");
  expect(calls[1]!.bodyJson).toEqual({
    update_datas: [{ book_id: "123456", is_add: true, book_type: 0 }],
  });
});

it("tool contract annotations and new schemas match closed decisions", () => {
  const putMark = tomatoTools.find((t) => t.name === "put_mark")!;
  expect(putMark.annotations).toMatchObject({
    readOnlyHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });
  const listMsg = tomatoTools.find((t) => t.name === "list_messages")!;
  expect(listMsg.annotations).toMatchObject({
    readOnlyHint: true,
    openWorldHint: true,
  });
  // Remote views never accept hidden aliases and default scope is local.
  const scopeParse = (putMark as any).inputSchemaObj.safeParse({
    action: "upsert",
    kind: "note",
    book_id:"123",
    note_text: "本地",
  });
  expect(scopeParse.success && scopeParse.data.scope).toBe("local");
  // Unproven update_comment is intentionally NOT exposed.
  const post = tomatoTools.find((t) => t.name === "post_community")!;
  const actProp = (post.inputSchemaObj as any).shape.action;
  expect(actProp.options).toEqual([
    "add_book_review",
    "add_para_comment",
    "add_reply",
    "react",
    "delete_comment",
    "delete_reply",
  ]);
});

it("P1-2 writeCall rejects HTTP 200 missing/null/empty business code and non-retryably reports unconfirmed", async () => {
  for (const code of [null, undefined, "", "0.0", false]) {
    const { engine, calls } = mockEngine(() =>
      makeTrRes(200, code === undefined ? {} : { code }),
    );
    await expect(
      engine.usr.communityWrite("delete_comment", {
        book_id: "123",
        comment_id: "456",
      }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
    expect(calls).toHaveLength(1);
  }
  // code = 0 and code = "0" both pass when status is 200.
  for (const code of [0, "0"]) {
    const { engine, calls } = mockEngine(() => makeTrRes(200, { code }));
    await expect(
      engine.usr.communityWrite("delete_comment", {
        book_id: "123",
        comment_id: "456",
      }),
    ).resolves.toMatchObject({ data: { ok: true, comment_id: "456" } });
    expect(calls).toHaveLength(1);
  }
});

it("P1-2 delete_comment accepts proven code=0 data='' response; chase requires fail_bookids null or []", async () => {
  const del = mockEngine(() =>
    makeTrRes(200, { code: 0, message: "SUCCESS", data: "" }),
  );
  const okRes = await del.engine.usr.communityWrite("delete_comment", {
    book_id: "123",
    comment_id: "456",
  });
  expect(okRes.data).toEqual({ ok: true, comment_id: "456" });
  expect(del.calls).toHaveLength(1);

  for (const badFail of ["non-array", undefined, { fail_bookids: ["123"] }]) {
    const data: Record<string, any> =
      badFail && typeof badFail === "object"
        ? badFail
        : { fail_bookids: badFail };
    const { engine } = mockEngine(() => makeTrRes(200, { code: 0, data }));
    await expect(
      engine.usr.shelfWrite("add_chase", ["123"], { now: 1 }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  }
  const okChase = mockEngine(() =>
    makeTrRes(200, {
      code: 0,
      data: { fail_bookids: [], fail_listen_bookids: null },
    }),
  );
  await expect(
    okChase.engine.usr.shelfWrite("remove_chase", ["123"], { now: 1 }),
  ).resolves.toBeTruthy();
});

it("P1-3/P1-4 protocol marksRemote delete checks del_count and items checks status/code/array", async () => {
  for (const data of [{ del_count: 0 }, { del_count: 2 }, {}, null]) {
    const { engine } = mockEngine(() => makeTrRes(200, { code: 0, data }));
    await expect(
      engine.usr.marksRemote("delete", { bookmark_ids: ["123456"] }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  }

  for (const res of [
    makeTrRes(502, ""),
    makeTrRes(200, { data: { bookmark_data: [] } }),
    makeTrRes(200, { code: 0, data: {} }),
  ]) {
    const { engine } = mockEngine(() => res);
    await expect(
      engine.usr.marksRemote("items", { book_id: "1", offset: 0, limit: 10 }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED" });
  }
});

it("simplification & convention checks: positive service_id on list_community, destructive post_community, slim recipe opts", async () => {
  const listCommunity = tomatoTools.find(
    (t) => t.name === "list_community",
  ) as any;
  const detail = { kind: "comment_detail", book_id: "12", comment_id: "34" };
  expect(
    listCommunity.inputSchemaObj.parse({ ...detail, service_id: 1 }).service_id,
  ).toBe(1);
  for (const service_id of [0, -1, 1.5])
    expect(
      listCommunity.inputSchemaObj.safeParse({ ...detail, service_id }).success,
    ).toBe(false);
  const post = tomatoTools.find((t) => t.name === "post_community") as any;
  expect(post.annotations.destructiveHint).toBe(true);

  // marksRemote add/delete take no fake pagination options; progressList('books') takes only book_ids.
  const { engine, calls } = mockEngine(() =>
    makeTrRes(200, { code: 0, data: { del_count: 1 } }),
  );
  await engine.usr.marksRemote("delete", { bookmark_ids: ["123456"] });
  expect(calls[0]!.bodyText).toBe('{"bookmark_ids":[123456]}');
});
