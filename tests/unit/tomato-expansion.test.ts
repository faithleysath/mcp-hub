import { it, expect, vi } from "vitest";
import { asRecord, dig } from "../../servers/tomato-novel/protocol/json";
import {
  UserRecipes,
  int64ArrayJson,
} from "../../servers/tomato-novel/protocol/engine-user";
import { PublicRecipes } from "../../servers/tomato-novel/protocol/engine-public";
import { TomatoError } from "../../servers/tomato-novel/errors";
import { parseBigIntJson } from "../../servers/tomato-novel/protocol/http-json";
import {
  parseComments,
  parseMessageItems,
  parseUnreadSummary,
} from "../../servers/tomato-novel/tools/parsers";
import { handleListMessages } from "../../servers/tomato-novel/tools/user/marks-messages";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import type { BaseEngine } from "../../servers/tomato-novel/protocol/engine-base";

const outputSchemaOf = (name: string) => {
  const def = tomatoTools.find((t) => t.name === name)!;
  return {
    parse(out: any) {
      const { _trace, ...data } = out;
      return def.output.parse(data);
    },
  };
};

function fakeBase(runImpl?: (spec: any) => any) {
  const run = vi.fn(async (spec: any) => {
    if (runImpl) return runImpl(spec);
    return {
      status: 200,
      code: 0,
      json: { code: 0, data: {} },
      traceLabel: `${spec.apiId}:0`,
    };
  });
  const base = {
    run,
    device: vi.fn(async () => ({
      device_id: "7123456789012345678",
      install_id: "7123456789012345699",
      version_code: "73932",
      version_name: "7.3.9.32",
      channel: "xiaomi_1967_64",
    })),
    isRateSignal: (r: any) =>
      r.status === 429 || r.status === 412 || Number(r.code) === 110001,
  };
  return { base: base as unknown as BaseEngine, run };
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

it("progressList('books') sends int64 bodyText via appRpc maicy and parses array data", async () => {
  const bid1 = "7590666381444514329";
  const bid2 = "7590666381444514330";
  const { base, run } = fakeBase(() => ({
    status: 200,
    code: 0,
    json: { code: 0, data: [{ book_id: bid1, item_id: "123", paragraph_id: "45" }] },
    traceLabel: "API-164:0",
  }));
  const usr = new UserRecipes(base);
  const r = await usr.progressList("books", {
    book_ids: [bid1, bid2],
    offset: 0,
    limit: 10,
  });
  expect(run).toHaveBeenCalledTimes(1);
  const spec = run.mock.calls[0]![0] as any;
  expect(spec.bodyText).toBe(`{"book_ids":{"0":[${bid1},${bid2}]}}`);
  expect(spec.bodyObj).toBeUndefined();
  expect(spec.bag).toBe("appRpc");
  expect(spec.sign).toBe("maicy");
  expect(spec.lane).toBe("user");
  expect(spec.path).toBe("/reading/bookapi/read_progress/get/v1/");
  expect(spec.apiId).toBe("API-164");
  expect(r.list).toHaveLength(1);
});

it("marksRemote('items') uses App signed list and ('delete') sends int64 bodyText", async () => {
  const { base, run } = fakeBase((spec) =>
    spec.path.includes("/bookmark/del/")
      ? {
          status: 200,
          code: 0,
          json: { code: 0, data: { del_count: 1 } },
          traceLabel: "API-169:0",
        }
      : {
          status: 200,
          code: 0,
          json: { code: 0, data: { bookmark_data: [], has_more: false } },
          traceLabel: "API-145:0",
        },
  );
  const usr = new UserRecipes(base);
  await usr.marksRemote("items", { book_id: "123", offset: 0, limit: 100 });
  const listSpec = run.mock.calls[0]![0] as any;
  expect(listSpec.host).toBe("https://api5-normal-sinfonlineb.fqnovel.com");
  expect(listSpec.sign).toBe("maicy");
  expect(listSpec.bag).toBe("waylonCommon");
  expect(listSpec.lane).toBe("user");
  expect(listSpec.query).toEqual({
    book_id: "123",
    limit: "100",
    offset: "0",
  });

  run.mockClear();
  await usr.marksRemote("delete", {
    bookmark_ids: ["1885918940736516123"],
    offset: 0,
    limit: 1,
  });
  const delSpec = run.mock.calls[0]![0] as any;
  expect(delSpec.path).toBe("/reading/reader/bookmark/del/");
  expect(delSpec.bodyText).toBe('{"bookmark_ids":[1885918940736516123]}');
  expect(delSpec.pacingMs).toBe(2000);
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
  const specs: any[] = [];
  const pub = new PublicRecipes(
    { getDevice: async () => ({ device_id: "dev" }) } as any,
    AbortSignal.timeout(5000),
  );
  (pub as any).run = vi.fn(async (spec: any) => {
    specs.push(spec);
    if (spec.apiId === "API-105")
      return {
        status: 200,
        code: 110001,
        json: { code: 110001 },
        trace: [`${spec.apiId}:110001`],
      };
    return {
      status: 200,
      code: 0,
      json: { code: 0, data: { comment: [], comment_cnt: 0, has_more: false } },
      trace: [`${spec.apiId}:0`],
    };
  });
  const r = await pub.communityRead("book_reviews", {
    book_id: "7143038691944959011",
    offset: 20,
    limit: 10,
  });
  expect(r.fallbackUsed).toBe(true);
  const fb = specs[1];
  expect(fb.path).toBe("/reading/ugc/novel_comment/book/v2/");
  expect(fb.bag).toBe("reading724");
  expect(fb.sign).toBe("maicy");
  expect(fb.query.offset).toBe("20");
  expect(fb.query.version_code).toBeUndefined();

  await pub.communityRead("comment_detail", {
    book_id: "7143038691944959011",
    comment_id: "9988",
    service_id: 1,
    offset: 0,
    limit: 20,
  });
  const det = specs[2];
  expect(det.apiId).toBe("API-163");
  expect(det.path).toBe("/reading/ugc/novel_comment/book_detail/v/");
  expect(det.query.service_id).toBe("2");
  expect(det.query.comment_id).toBe("9988");
});

it("messages recipe aligns j3 device version 73932 across bag, UA and sign spec", async () => {
  const { base, run } = fakeBase();
  const usr = new UserRecipes(base);
  await usr.messages("comments", { cursor: "", limit: 20 });
  const s = run.mock.calls[0]![0] as any;
  expect(s.path).toBe("/reading/msgapi/get_ugc_message/v:version/");
  expect(s.host).toBe("https://api5-normal-sinfonlinec.fqnovel.com");
  expect(s.sign).toBe("j3");
  expect(s.bag).toBe("j3");
  expect(s.device.version_code).toBe("73932");
  expect(s.device.version_name).toBe("7.3.9.32");
  expect(s.query.msg_group_type).toBe("11");

  await usr.messages("summary", { force_refresh: true });
  expect((run.mock.calls[1]![0] as any).query.skip_cache).toBe("true");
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
  expect(notif.items[1]).toMatchObject({ id: "m2", text: "次正文", unread: false });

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
            extra: { comment_id: "12345678901234567890", book_id: "0" },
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

  const r2 = await handleListMessages(
    { view: "comments", limit: 20 },
    ctx,
  );
  expect(r2.has_more).toBe(true);
  expect(r2.next_cursor).toBe("fresh-next");
  expect(messages.mock.calls[1]).toEqual(["comments", { cursor: "", limit: 20 }]);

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
  const specs: any[] = [];
  const { base } = fakeBase((spec) => {
    specs.push(spec);
    if (spec.path.includes("/del/"))
      return {
        status: 200,
        code: 110001,
        json: { code: 110001 },
        traceLabel: `${spec.apiId}:110001`,
      };
    return {
      status: 200,
      code: 0,
      json: { code: 0, data: {} },
      traceLabel: `${spec.apiId}:0`,
    };
  });
  const usr = new UserRecipes(base);

  await expect(
    usr.communityWrite("delete_comment", {
      book_id: "7590666381444514329",
      comment_id: "7724701614108902206",
    }),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  await expect(
    usr.communityWrite("delete_reply", {
      book_id: "7590666381444514329",
      parent_comment_id: "7724701614108902206",
      reply_id: "7724706075073020697",
    }),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });

  expect(specs).toHaveLength(2);
  const dc = specs[0];
  expect(dc.path).toBe("/reading/ugc/novel_comment/del/v");
  expect(dc.sign).toBe("maicy");
  expect(dc.bag).toBe("reading724");
  expect(dc.bodyObj).toEqual({
    book_id: "7590666381444514329",
    comment_id: "7724701614108902206",
  });
  expect(typeof dc.bodyObj.book_id).toBe("string");

  const dr = specs[1];
  expect(dr.path).toBe("/reading/ugc/reply/del/v");
  expect(dr.sign).toBe("j3");
  expect(dr.bag).toBe("j3");
  expect(dr.query).toEqual({ compliance_status: "0" });
  expect(dr.bodyObj).toEqual({
    book_id: "7590666381444514329",
    comment_id: "7724701614108902206",
    reply_id: "7724706075073020697",
  });
});

it("communityWrite normalizes add_reply and add_comment outputs without mixing IDs", async () => {
  const { base } = fakeBase((spec) => {
    if (spec.path.includes("/reply/add/"))
      return {
        status: 200,
        code: 0,
        json: {
          code: 0,
          data: {
            reply: {
              reply_id: "7724706075073020697",
              reply_to_comment_id: "7724701614108902206",
              Common: { service_id: 1 },
            },
          },
        },
        traceLabel: "API-120:0",
      };
    return {
      status: 200,
      code: 0,
      json: {
        code: 0,
        data: { comment_info: { comment_id: "7724701614108902206", common: { service_id: 1 } } },
      },
      traceLabel: "API-119:0",
    };
  });
  const usr = new UserRecipes(base);
  const reply = await usr.communityWrite("add_reply", {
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

  const comment = await usr.communityWrite("add_para_comment", {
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

it("chase read/write recipes and shelfList('chase') specs and non-retry on error", async () => {
  const specs: any[] = [];
  const { base } = fakeBase((spec) => {
    specs.push(spec);
    if (spec.apiId === "API-171")
      return {
        status: 200,
        code: 100103,
        json: { code: 100103 },
        traceLabel: "API-171:100103",
      };
    return {
      status: 200,
      code: 0,
      json: { code: 0, data: { data_list: null } },
      traceLabel: `${spec.apiId}:0`,
    };
  });
  const usr = new UserRecipes(base);
  const list = await usr.shelfList("chase", {});
  expect(specs[0]).toMatchObject({
    path: "/reading/bookapi/chase_book/list/v1/",
    sign: "maicy",
    bag: "appRpc",
  });
  expect(dig(list.json, "data", "data_list")).toBeNull();

  await expect(usr.shelfWrite("add_chase", ["123456"], { now: 1 })).rejects.toMatchObject({
    code: "REQUEST_FAILED",
    retryable: false,
  });
  expect(specs).toHaveLength(2); // No fall-through to books/update write.
  expect(specs[1]).toMatchObject({
    path: "/reading/bookapi/chase_book/update/v1/",
    bag: "appRpc",
    pacingMs: 2000,
  });
  expect(specs[1].bodyObj).toEqual({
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
    const { base, run } = fakeBase(() => ({
      status: 200,
      code,
      json: code === undefined ? {} : { code },
      traceLabel: "API-172:x",
    }));
    const usr = new UserRecipes(base);
    await expect(
      usr.communityWrite("delete_comment", { book_id: "123", comment_id: "456" }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
    expect(run).toHaveBeenCalledTimes(1);
  }
  // code = 0 and code = "0" both pass when status is 200.
  for (const code of [0, "0"]) {
    const { base, run } = fakeBase(() => ({
      status: 200,
      code,
      json: { code },
      traceLabel: "API-172:0",
    }));
    const usr = new UserRecipes(base);
    await expect(
      usr.communityWrite("delete_comment", { book_id: "123", comment_id: "456" }),
    ).resolves.toMatchObject({ data: { ok: true, comment_id: "456" } });
    expect(run).toHaveBeenCalledTimes(1);
  }
});

it("P1-2 delete_comment accepts proven code=0 data='' response; chase requires fail_bookids null or []", async () => {
  const delBase = fakeBase(() => ({
    status: 200,
    code: 0,
    json: { code: 0, message: "SUCCESS", data: "" },
    traceLabel: "API-172:0",
  }));
  const delUsr = new UserRecipes(delBase.base);
  const okRes = await delUsr.communityWrite("delete_comment", {
    book_id: "123",
    comment_id: "456",
  });
  expect(okRes.data).toEqual({ ok: true, comment_id: "456" });
  expect(delBase.run).toHaveBeenCalledTimes(1);

  for (const badFail of ["non-array", undefined, { fail_bookids: ["123"] }]) {
    const data: Record<string, any> =
      badFail && typeof badFail === "object" ? badFail : { fail_bookids: badFail };
    const { base } = fakeBase(() => ({
      status: 200,
      code: 0,
      json: { code: 0, data },
      traceLabel: "API-171:0",
    }));
    const usr = new UserRecipes(base);
    await expect(
      usr.shelfWrite("add_chase", ["123"], { now: 1 }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  }
  const okChase = fakeBase(() => ({
    status: 200,
    code: 0,
    json: { code: 0, data: { fail_bookids: [], fail_listen_bookids: null } },
    traceLabel: "API-171:0",
  }));
  await expect(
    new UserRecipes(okChase.base).shelfWrite("remove_chase", ["123"], { now: 1 }),
  ).resolves.toBeTruthy();
});

it("P1-3/P1-4 protocol marksRemote delete checks del_count and items checks status/code/array", async () => {
  for (const data of [{ del_count: 0 }, { del_count: 2 }, {}, null]) {
    const { base } = fakeBase(() => ({
      status: 200,
      code: 0,
      json: { code: 0, data },
      traceLabel: "API-169:0",
    }));
    await expect(
      new UserRecipes(base).marksRemote("delete", { bookmark_ids: ["123456"] }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  }

  for (const r of [
    { status: 502, code: null, json: null },
    { status: 200, code: null, json: { data: { bookmark_data: [] } } },
    { status: 200, code: 0, json: { code: 0, data: {} } },
  ]) {
    const { base } = fakeBase(() => r);
    await expect(
      new UserRecipes(base).marksRemote("items", { book_id: "1", offset: 0, limit: 10 }),
    ).rejects.toMatchObject({ code: "REQUEST_FAILED" });
  }
});

it("simplification & convention checks: no service_id input on list_community, destructive post_community, slim recipe opts", async () => {
  const listCommunity = tomatoTools.find((t) => t.name === "list_community") as any;
  expect("service_id" in listCommunity.inputSchemaObj.shape).toBe(false);
  const post = tomatoTools.find((t) => t.name === "post_community") as any;
  expect(post.annotations.destructiveHint).toBe(true);

  // marksRemote add/delete take no fake pagination options; progressList('books') takes only book_ids.
  const { base, run } = fakeBase(() => ({
    status: 200,
    code: 0,
    json: { code: 0, data: { del_count: 1 } },
    traceLabel: "API-169:0",
  }));
  const usr = new UserRecipes(base);
  await usr.marksRemote("delete", { bookmark_ids: ["123456"] });
  expect((run.mock.calls[0]![0] as any).bodyText).toBe('{"bookmark_ids":[123456]}');
});
