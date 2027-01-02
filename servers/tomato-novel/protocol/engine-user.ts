import { fetchProfile, type ProfileQuery } from "./profile";
import { TomatoError, TomatoInputError } from "../errors";
import { H_SINF_B, H_SINF_C } from "./engine-base";
import type { LaneCallSpec } from "./lanes";
import type { BaseEngine } from "./engine-base";
import {
  requireJson,
  asArray,
  asRecord,
  dig,
  str,
  type JsonRecord,
} from "./json";

type Trace = string[];

function decimalId(id: unknown): string {
  if (
    typeof id !== "string" ||
    !/^[1-9]\d{0,18}$/.test(id) ||
    BigInt(id) > 9223372036854775807n
  )
    throw new TomatoInputError("id must be a positive int64 decimal string");
  return id;
}

export function int64ArrayJson(ids: string[]): string {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100)
    throw new TomatoInputError("id list must contain 1 to 100 items");
  return `[${Array.from(ids, decimalId).join(",")}]`;
}

export class UserRecipes {
  constructor(private base: BaseEngine) {}

  private get b(): BaseEngine {
    return this.base;
  }

  private async writeCall(
    spec: Omit<LaneCallSpec, "lane" | "apiId">,
    trace: Trace,
    apiId: string,
    opts: { noRetry?: boolean } = {},
  ) {
    const r = await this.b.run(
      { ...spec, apiId, lane: "user", exclusive: true },
      trace,
    );
    if (r.status !== 200 || (r.code !== 0 && r.code !== "0")) {
      throw new TomatoError(
        "REQUEST_FAILED",
        "Upstream write result unconfirmed or rejected; verify state before manual retry",
        {
          retryable: false,
          httpStatus: r.status,
          upstreamCode: r.code ?? undefined,
          trace,
        },
      );
    }
    return r;
  }

  async communityWrite(
    action:
      | "add_book_review"
      | "add_para_comment"
      | "add_reply"
      | "react"
      | "delete_comment"
      | "delete_reply",
    args: JsonRecord,
  ): Promise<{ data: JsonRecord; trace: Trace }> {
    const trace: Trace = [];
    if (action === "delete_comment") {
      await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/reading/ugc/novel_comment/del/v",
          sign: "maicy",
          bag: "reading724",
          bodyObj: {
            book_id: String(args.book_id),
            comment_id: String(args.comment_id),
          },
          headers: { "Content-Type": "application/json; charset=utf-8" },
          pacingMs: 2000,
          timeoutMs: 20_000,
        },
        trace,
        "API-172",
        { noRetry: true },
      );
      return {
        data: { ok: true as const, comment_id: String(args.comment_id) },
        trace,
      };
    }
    if (action === "delete_reply") {
      await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/reading/ugc/reply/del/v",
          sign: "j3",
          bag: "j3",
          deviceKind: "j3",
          query: { compliance_status: "0" },
          bodyObj: {
            book_id: String(args.book_id),
            comment_id: String(args.parent_comment_id),
            reply_id: String(args.reply_id),
          },
          headers: { "Content-Type": "application/json; charset=utf-8" },
          pacingMs: 2000,
          timeoutMs: 20_000,
        },
        trace,
        "API-173",
        { noRetry: true },
      );
      return {
        data: {
          ok: true as const,
          reply_id: String(args.reply_id),
          parent_comment_id: String(args.parent_comment_id),
        },
        trace,
      };
    }
    const bagQuery = {
      version_code: "73733",
      version_name: "7.3.7.33",
      manifest_version_code: "73733",
      update_version_code: "73733",
    };
    if (action === "add_book_review" || action === "add_para_comment") {
      const isBook = action === "add_book_review";
      const paraContent = String(args.para_content ?? "");
      const paraIdx = Number(args.para_index ?? 0);
      const bodyObj = isBook
        ? {
            business_param: {
              book_id: args.book_id,
              score: args.score ?? 0,
              has_aigc_content: false,
              from_famous_comment_id: 0,
              ignore_urge_rule: false,
              is_confirm_request: false,
              offset: 0,
              read_item_cnt: 0,
              video_is_muted: 0,
            },
            comment_type: 0,
            commit_source: 1,
            data_type: 2,
            group_id: args.book_id,
            group_type: 1,
            rich_text: [],
            text: args.text,
          }
        : {
            business_param: {
              book_id: args.book_id,
              item_version: String(args.item_version ?? "0"),
              para_content: paraContent,
              pos_v1: {
                start_para_index: paraIdx,
                end_para_index: paraIdx,
                start_word_pos: 0,
                end_word_pos: paraContent.length,
                start_media_index: 0,
                end_media_index: 0,
              },
            },
            para_index: paraIdx,
            comment_type: 0,
            commit_source: 2,
            data_type: 1,
            group_id: args.item_id,
            group_type: 15,
            text: args.text,
          };
      const r = await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/novel/commentapi/comment/add/v1/",
          sign: "maicy",
          bag: "waylonCommon",
          query: bagQuery,
          headers: { "User-Agent": "com.dragon.read" },
          bodyObj,
          timeoutMs: 20000,
        },
        trace,
        "API-119",
      );
      const data = asRecord(r.json).data;
      const cid =
        dig(data, "comment_id") ??
        dig(data, "comment", "comment_id") ??
        dig(data, "comment_info", "comment_id") ??
        dig(data, "id") ??
        "";
      const sidRaw =
        dig(data, "comment_info", "common", "service_id") ??
        dig(data, "comment", "common", "service_id") ??
        dig(data, "common", "service_id");
      const sid = Number(sidRaw);
      return {
        data: {
          ok: true as const,
          ...(String(cid || "") ? { comment_id: String(cid) } : {}),
          ...(Number.isInteger(sid) && sidRaw !== undefined && sidRaw !== ""
            ? { service_id: sid }
            : {}),
        },
        trace,
      };
    }
    if (action === "add_reply") {
      const paraContent = String(args.para_content ?? "");
      const paraIdx = Number(args.para_index ?? 0);
      // Never include comment_type on API-120 (verified upstream rule).
      const bodyObj: JsonRecord = {
        business_param: {
          book_id: args.book_id,
          item_version: String(args.item_version ?? "0"),
          para_content: paraContent,
          pos_v1: {
            start_para_index: paraIdx,
            end_para_index: paraIdx,
            start_word_pos: 0,
            end_word_pos: paraContent.length,
            start_media_index: 0,
            end_media_index: 0,
          },
        },
        commit_source: 8,
        data_type: 1,
        group_id: args.item_id,
        group_type: 15,
        reply_to_comment_id: args.reply_to_comment_id,
        reply_to_userid: String(args.reply_to_user_id),
        text: args.text,
      };
      const r = await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/novel/commentapi/reply/add/v1/",
          sign: "maicy",
          bag: "waylonCommon",
          query: bagQuery,
          headers: { "User-Agent": "com.dragon.read" },
          bodyObj,
          timeoutMs: 20000,
        },
        trace,
        "API-120",
      );
      const data = asRecord(r.json).data;
      const rid =
        dig(data, "reply_id") ??
        dig(data, "reply", "reply_id") ??
        dig(data, "reply_info", "reply_id") ??
        "";
      const sidRaw =
        dig(data, "reply", "Common", "service_id") ??
        dig(data, "reply", "common", "service_id") ??
        dig(data, "reply_info", "common", "service_id") ??
        dig(data, "comment_info", "common", "service_id");
      const sid = Number(sidRaw);
      return {
        data: {
          ok: true as const,
          ...(String(rid || "") ? { reply_id: String(rid) } : {}),
          parent_comment_id: String(args.reply_to_comment_id),
          ...(Number.isInteger(sid) && sidRaw !== undefined && sidRaw !== ""
            ? { service_id: sid }
            : {}),
        },
        trace,
      };
    }
    const actionMap: Record<string, number> = {
      like: 8,
      unlike: 9,
      dislike: 10,
      undislike: 11,
    };
    const actionType = actionMap[str(args.reaction)] ?? 8;
    await this.writeCall(
      {
        method: "POST",
        host: H_SINF_B,
        path: "/novel/commentapi/comment/do_action/v1/",
        sign: "maicy",
        bag: "appRpc",
        bodyObj: {
          action_type: actionType,
          business_param: {},
          comment_type: 2,
          object_id: args.object_id,
          object_type: 2,
        },
        timeoutMs: 20000,
      },
      trace,
      "API-122",
    );
    return {
      data: {
        ok: true as const,
        object_id: String(args.object_id),
        reaction: String(args.reaction),
      },
      trace,
    };
  }

  async shelfList(
    upstream:
      | "shelf"
      | "history"
      | "enrich"
      | "chase"
      | "topping"
      | "tabs"
      | "subscriptions"
      | "panel_info",
    payload: JsonRecord,
  ) {
    const trace: Trace = [];
    if (
      upstream === "topping" ||
      upstream === "tabs" ||
      upstream === "subscriptions" ||
      upstream === "panel_info"
    ) {
      const spec = (
        {
          topping: {
            apiId: "API-128",
            path: "/reading/bookapi/bookshelf/topping/get/v1/",
            query: { min_data_version: 0 },
          },
          tabs: {
            apiId: "API-129",
            path: "/reading/bookapi/bookshelf/tab/v1/",
            query: { session_data: "" },
          },
          subscriptions: {
            apiId: "API-180",
            path: "/reading/user/subscribe/list/v1/",
            query: {
              offset: payload.offset,
              limit: payload.limit,
              tab_type: payload.tab_type,
            },
          },
          panel_info: {
            apiId: "API-181",
            path: "/reading/bookapi/bookshelf/panel_info/v1/",
            method: "POST",
            bodyText: `{"book_list":[${Array.from(asArray(payload.book_ids), (id) => `{"book_id":${decimalId(id)},"book_type":0}`).join(",")}]}`,
          },
        } as const
      )[upstream];
      const r = await this.b.run(
        { ...spec, lane: "user", host: H_SINF_B, bag: "appRpc", sign: "maicy" },
        trace,
      );
      if (r.status !== 200 || String(r.code) !== "0")
        throw new TomatoError("REQUEST_FAILED", "书架扩展资料读取失败", {
          trace,
        });
      return { json: asRecord(r.json), trace };
    }
    if (upstream === "chase") {
      const r = await this.b.run(
        {
          apiId: "API-170",
          lane: "user",
          host: H_SINF_B,
          path: "/reading/bookapi/chase_book/list/v1/",
          method: "GET",
          bag: "appRpc",
          sign: "maicy",
        },
        trace,
      );
      if (r.status !== 200 || Number(r.code) !== 0)
        throw new TomatoError("REQUEST_FAILED", "Chase list upstream failed", {
          retryable: this.b.isRateSignal(r),
          httpStatus: r.status,
          upstreamCode: r.code ?? undefined,
          trace,
        });
      return { json: asRecord(r.json), trace };
    }
    if (upstream === "shelf") {
      const r = await this.b.run(
        {
          apiId: "API-123",
          lane: "user",
          host: H_SINF_B,
          method: "GET",
          sign: "maicy",
          bag: "appRpc",
          path: "/reading/bookapi/bookshelf/list/v1/",
          query: { server_time: "0", count: "5000" },
        },
        trace,
      );
      return { json: asRecord(requireJson(r, trace)), trace };
    }
    if (upstream === "history") {
      const valid = (r: {
        status: number;
        code: number | string | null;
        json: unknown;
      }) =>
        r.status === 200 &&
        Number(r.code) === 0 &&
        Array.isArray(dig(r.json, "data", "data_list"));
      const fail = (r: { status: number; code: number | string | null }) =>
        new TomatoError("REQUEST_FAILED", "History upstream failed", {
          retryable: true,
          httpStatus: r.status,
          upstreamCode: r.code ?? undefined,
          trace,
        });
      try {
        const app = await this.b.run(
          {
            apiId: "API-133",
            lane: "user",
            host: H_SINF_B,
            path: "/reading/bookapi/read_history/list/v1/",
            method: "GET",
            bag: "appRpc",
            sign: "maicy",
            timeoutMs: 15_000,
            query: {
              book_type: "0",
              limit: String(
                Math.min(
                  200,
                  Math.max(1, Math.floor(Number(payload.limit)) || 100),
                ),
              ),
              offset: String(payload.offset ?? 0),
              is_first_load: String(!Number(payload.offset)),
              last_min_read_timestamp_ms: "0",
              full_field: "true",
              query_soft_deleted: "false",
            },
          },
          trace,
        );
        if (valid(app)) return { json: asRecord(app.json), trace };
      } catch (e) {
        if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") throw e;
      }
      const web = await this.b.run(
        {
          apiId: "API-133",
          lane: "user",
          host: "https://fanqienovel.com",
          path: "/reading/bookapi/read_history/list/v:version/",
          method: "GET",
          sign: "none",
          web: true,
          bag: "raw",
          queryOrder: "urlsearch",
          query: {
            aid: "1967",
            iid: "0",
            version_code: "57700",
            update_version_code: "57700",
            book_type: "0",
            limit: "0",
            offset: String(payload.offset ?? 0),
            is_first_load: String(!Number(payload.offset)),
            last_min_read_timestamp_ms: "0",
            full_field: "true",
            query_soft_deleted: "false",
          },
        },
        trace,
      );
      if (!valid(web)) throw fail(web);
      return { json: asRecord(web.json), trace };
    }
    const r = await this.b.run(
      {
        apiId: "API-130",
        lane: "user",
        host: "https://fanqienovel.com",
        method: "POST",
        sign: "none",
        web: true,
        path: "/api/bookshelf/multidetail",
        bodyObj: {
          books: asArray(payload.books)
            .slice(0, 20)
            .map(asRecord)
            .map((x) => ({
              book_id: String(x.book_id),
              item_id: String(x.item_id ?? "0"),
            })),
        },
      },
      trace,
    );
    return { json: asRecord(requireJson(r, trace)), trace };
  }

  async shelfWrite(
    action: "add" | "remove" | "move_group" | "add_chase" | "remove_chase",
    bookIds: string[],
    opts: { group_name?: string; group_id?: string; now: number },
  ) {
    const trace: Trace = [];
    if (action === "add_chase" || action === "remove_chase") {
      const r = await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/reading/bookapi/chase_book/update/v1/",
          sign: "maicy",
          bag: "appRpc",
          bodyObj: {
            update_datas: bookIds.map((id) => ({
              book_id: String(id),
              is_add: action === "add_chase",
              book_type: 0,
            })),
          },
          headers: { "Content-Type": "application/json; charset=utf-8" },
          pacingMs: 2000,
          timeoutMs: 20_000,
        },
        trace,
        "API-171",
        { noRetry: true },
      );
      const failIds = dig(r.json, "data", "fail_bookids");
      if (!(
        failIds === null ||
        (Array.isArray(failIds) && failIds.length === 0)
      ))
        throw new TomatoError(
          "REQUEST_FAILED",
          "Chase update result unconfirmed; verify chase list before manual retry",
          { retryable: false, trace },
        );
      return { json: asRecord(r.json), trace };
    }
    const SHELF_QS = {
      aid: "1967",
      iid: "0",
      version_code: "57700",
      update_version_code: "57700",
    };
    if (action === "add") {
      const r = await this.writeCall(
        {
          method: "POST",
          host: "https://fanqienovel.com",
          path: "/reading/bookapi/bookshelf/add/v:version/",
          sign: "none",
          web: true,
          csrf: true,
          bag: "raw",
          queryOrder: "urlsearch",
          query: SHELF_QS,
          bodyObj: {
            identify_data: bookIds.map((book_id) => ({
              book_id,
              book_type: 0,
              asterisked: false,
              modify_time: opts.now,
            })),
            add_book_source: 0,
          },
        },
        trace,
        "API-134",
      );
      return { json: asRecord(r.json), trace };
    }
    if (action === "remove") {
      const r = await this.writeCall(
        {
          method: "POST",
          host: "https://fanqienovel.com",
          path: "/reading/bookapi/bookshelf/delete/v:version/",
          sign: "none",
          web: true,
          csrf: true,
          bag: "raw",
          queryOrder: "urlsearch",
          query: SHELF_QS,
          bodyObj: {
            identify_data: bookIds.map((book_id) => ({
              book_id,
              book_type: 0,
              remove_type: 1,
              modify_time: opts.now,
            })),
          },
        },
        trace,
        "API-135",
      );
      return { json: asRecord(r.json), trace };
    }
    const r = await this.writeCall(
      {
        method: "POST",
        host: "https://fanqienovel.com",
        path: "/reading/bookapi/bookshelf/update/v:version/",
        sign: "none",
        web: true,
        csrf: true,
        bag: "raw",
        queryOrder: "urlsearch",
        query: {
          aid: "1967",
          iid: "0",
          version_code: "57700",
        },
        bodyObj: {
          book_data: bookIds.map((book_id) => ({
            book_id,
            book_type: 0,
            modify_time: opts.now,
            group_name: opts.group_name!,
            ...(opts.group_id ? { group_id: String(opts.group_id) } : {}),
          })),
        },
      },
      trace,
      "API-136",
    );
    return { json: asRecord(r.json), trace };
  }

  ownProfile(query: ProfileQuery) {
    return fetchProfile(this.b, "user", query);
  }
  async shelfFolders(offset: number, folderId?: string) {
    const trace: Trace = [];
    const body =
      folderId === undefined
        ? JSON.stringify({
            offset,
            count: 50,
            preview_items_limit: 50,
            target_id: "",
            has_detail: true,
          })
        : `{"folder_id":${int64ArrayJson([folderId]).slice(1, -1)},"offset":${offset},"limit":50,"target_id":"","has_detail":true}`;
    const r = await this.b.run(
      {
        apiId: folderId === undefined ? "API-126" : "API-127",
        lane: "user",
        host: H_SINF_B,
        method: "POST",
        bag: "appRpc",
        sign: "maicy",
        path: `/reading/distribution/bookshelf_folder/${folderId === undefined ? "list" : "detail"}/v1/`,
        bodyText: body,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      },
      trace,
    );
    if (r.status !== 200 || String(r.code) !== "0")
      throw new TomatoError("REQUEST_FAILED", "云端文件夹读取失败", { trace });
    return { data: asRecord(asRecord(r.json).data), trace };
  }
  async readStatDetail(bookId: string) {
    const trace: Trace = [];
    const r = await this.b.run(
      {
        apiId: "API-175",
        lane: "user",
        host: H_SINF_B,
        method: "GET",
        bag: "appRpc",
        sign: "maicy",
        path: "/reading/bookapi/read_stat_detail/v:version/",
        query: { book_id: bookId },
      },
      trace,
    );
    if (r.status !== 200 || String(r.code) !== "0")
      throw new TomatoError("REQUEST_FAILED", "单书统计读取失败", { trace });
    return { data: asRecord(asRecord(r.json).data), trace };
  }
  async progressList(
    kind: "all" | "read_chapters" | "books",
    opts: {
      book_id?: string;
      book_ids?: string[];
      offset?: number;
      limit?: number;
    } = {},
  ) {
    const trace: Trace = [];
    if (kind === "books") {
      const ids = opts.book_ids ?? [];
      if (!ids.length || ids.length > 50)
        throw new TomatoInputError("book_ids must contain 1 to 50 items");
      const arrJson = int64ArrayJson(ids);
      const bodyText = `{"book_ids":{"0":${arrJson}}}`;
      const r = await this.b.run(
        {
          apiId: "API-164",
          lane: "user",
          host: H_SINF_B,
          path: "/reading/bookapi/read_progress/get/v1/",
          method: "POST",
          sign: "maicy",
          bag: "appRpc",
          bodyText,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          timeoutMs: 15_000,
        },
        trace,
      );
      if (r.status !== 200 || (r.code !== 0 && r.code !== "0"))
        throw new TomatoError("REQUEST_FAILED", "Progress batch query failed", {
          retryable: this.b.isRateSignal(r),
          httpStatus: r.status,
          upstreamCode: r.code ?? undefined,
          trace,
        });
      const d = asRecord(r.json).data;
      return {
        list: asArray(d),
        json: asRecord(r.json),
        trace,
      };
    }
    if (kind === "all") {
      const r = await this.b.run(
        {
          apiId: "API-137",
          lane: "user",
          host: H_SINF_B,
          path: "/reading/bookapi/read_progress/list/v1/",
          method: "GET",
          bag: "appRpc",
          sign: "maicy",
          query: { limit: "0" },
        },
        trace,
      );
      const d = asRecord(r.json).data;
      const data = asRecord(d);
      const arr = Array.isArray(d)
        ? d
        : data.data_list || data.list || data.progress_list;
      return { list: asArray(arr), json: asRecord(r.json), trace };
    }
    try {
      const r = await this.b.run(
        {
          apiId: "API-140",
          lane: "user",
          host: "https://fanqienovel.com",
          path: "/api/reader/book/read_item_list",
          method: "GET",
          sign: "none",
          web: true,
          csrf: true,
          bag: "raw",
          queryOrder: "urlsearch",
          query: { book_id: opts.book_id! },
        },
        trace,
      );
      const data = asRecord(r.json).data;
      if (r.status === 200 && String(r.code) === "0" && Array.isArray(data)) {
        const list = data.map((x) =>
          String(typeof x === "object" ? asRecord(x).item_id : x),
        );
        if (list.every((id) => /^\d{1,24}$/.test(id)))
          return { list, json: asRecord(r.json), trace };
      }
    } catch (error) {
      if (
        !(error instanceof TomatoError) ||
        !["REQUEST_FAILED", "TIMEOUT"].includes(error.code)
      )
        throw error;
    }
    const app = await this.b.run(
      {
        apiId: "API-182",
        lane: "user",
        host: H_SINF_B,
        path: "/reading/bookapi/read_progress/read_item_list/v1/",
        method: "POST",
        sign: "maicy",
        bag: "appRpc",
        bodyObj: {
          book_id: opts.book_id,
          book_type: 0,
          clientItemProgressTime: [],
        },
      },
      trace,
    );
    const data = asRecord(app.json).data;
    const rows = Array.isArray(data) ? data : asRecord(data).item_progress_list;
    const list = asArray(rows).map((x) =>
      String(typeof x === "object" ? asRecord(x).item_id : x),
    );
    if (
      app.status !== 200 ||
      String(app.code) !== "0" ||
      !Array.isArray(rows) ||
      !list.every((id) => /^\d{1,24}$/.test(id))
    )
      throw new TomatoError("REQUEST_FAILED", "无法确认已读章节列表", {
        trace,
      });
    return { list, json: asRecord(app.json), trace };
  }

  async progressUpload(input: {
    book_id: string;
    item_id: string;
    paragraph_id: number;
    progress_rate: number;
    paragraph_offset: number;
    read_timestamp_ms: number;
  }) {
    const trace: Trace = [];
    const para = input.paragraph_id;
    const r = await this.writeCall(
      {
        method: "POST",
        host: H_SINF_B,
        path: "/reading/bookapi/read_progress/upload/v",
        sign: "maicy",
        bag: "appRpc",
        bodyObj: {
          books: [
            {
              book_id: input.book_id,
              item_id: input.item_id,
              book_type: 0,
              read_timestamp_ms: input.read_timestamp_ms,
              page_progress_rate: input.progress_rate,
              paragraph_id: String(para),
              paragraph_offset: input.paragraph_offset,
              progress_pos_info_v2: {
                start_container_index: para,
                start_element_index: 0,
                start_element_offset: input.paragraph_offset,
              },
              genre_type: 0,
              tone_id: 0,
              check_timestamp: false,
              channel_id: 0,
              cur_channel_id: 0,
              current_play_time: 0,
              progress_type: 0,
              is_local_book: false,
              page_index: 0,
              listen_and_read: false,
            },
          ],
        },
      },
      trace,
      "API-142",
    );
    return { json: asRecord(r.json), trace };
  }

  async marksRemote(
    kind: "books" | "items" | "add" | "delete",
    opts: {
      book_id?: string;
      offset?: number;
      limit?: number;
      entries?: JsonRecord[];
      bookmark_ids?: string[];
    } = {},
  ) {
    const trace: Trace = [];
    if (kind === "add") {
      const entries = opts.entries ?? [];
      if (!entries.length || entries.length > 5)
        throw new TomatoInputError("entries must contain 1 to 5 items");
      const r = await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/reading/reader/bookmark/add/",
          sign: "maicy",
          bag: "reading724",
          bodyObj: { bookmark_data: entries },
          headers: { "Content-Type": "application/json; charset=utf-8" },
          pacingMs: 2000,
          timeoutMs: 20_000,
        },
        trace,
        "API-168",
        { noRetry: true },
      );
      return { json: asRecord(r.json), trace };
    }
    if (kind === "delete") {
      const ids = opts.bookmark_ids ?? [];
      const idsJson = int64ArrayJson(ids);
      const r = await this.writeCall(
        {
          method: "POST",
          host: H_SINF_B,
          path: "/reading/reader/bookmark/del/",
          sign: "maicy",
          bag: "reading724",
          bodyText: `{"bookmark_ids":${idsJson}}`,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          pacingMs: 2000,
          timeoutMs: 20_000,
        },
        trace,
        "API-169",
        { noRetry: true },
      );
      const dcRaw = dig(r.json, "data", "del_count");
      const dc = Number(dcRaw);
      if (
        dcRaw === undefined ||
        dcRaw === null ||
        dcRaw === "" ||
        !Number.isInteger(dc) ||
        dc !== ids.length
      )
        throw new TomatoError(
          "REQUEST_FAILED",
          "Bookmark delete count unconfirmed; verify remote list before retry",
          { retryable: false, trace },
        );
      return { json: asRecord(r.json), status: r.status, code: r.code, trace };
    }
    const qs = { aid: "1967", iid: "0", version_code: "74132" };
    if (kind === "books") {
      const r = await this.b.run(
        {
          apiId: "API-144",
          lane: "user",
          host: "https://fanqienovel.com",
          path: "/reading/reader/bookmark/personal_list/",
          method: "GET",
          sign: "none",
          web: true,
          bag: "raw",
          queryOrder: "urlsearch",
          query: {
            ...qs,
            offset: String(opts.offset ?? 0),
            limit: String(opts.limit ?? 20),
          },
        },
        trace,
      );
      return { json: asRecord(r.json), status: r.status, code: r.code, trace };
    }
    // App signed list returns form=3 notes (with `notes`) that the web list omits.
    const r = await this.b.run(
      {
        apiId: "API-145",
        lane: "user",
        host: H_SINF_B,
        path: "/reading/reader/bookmark/list/",
        method: "GET",
        sign: "maicy",
        bag: "waylonCommon",
        query: {
          book_id: opts.book_id!,
          limit: String(opts.limit ?? 100),
          offset: String(opts.offset ?? 0),
        },
      },
      trace,
    );
    if (
      r.status !== 200 ||
      (r.code !== 0 && r.code !== "0") ||
      !Array.isArray(dig(r.json, "data", "bookmark_data"))
    )
      throw new TomatoError("REQUEST_FAILED", "Marks list upstream failed", {
        retryable: this.b.isRateSignal(r),
        httpStatus: r.status,
        upstreamCode: r.code ?? undefined,
        trace,
      });
    return { json: asRecord(r.json), status: r.status, code: r.code, trace };
  }

  async messages(
    view: "summary" | "notifications" | "comments" | "topics" | "likes",
    opts: {
      cursor?: string;
      limit?: number;
      offset?: number;
      force_refresh?: boolean;
    } = {},
  ) {
    const trace: Trace = [];
    const j3Dev = await this.b.device("j3");
    const dev73932 = {
      ...j3Dev,
      version_code: "73932",
      version_name: "7.3.9.32",
      channel: "xiaomi_1967_64",
    };
    const limit = Math.min(
      50,
      Math.max(1, Math.floor(Number(opts.limit) || 20)),
    );
    const base = {
      lane: "user" as const,
      host: H_SINF_C,
      method: "GET" as const,
      sign: "j3" as const,
      bag: "j3" as const,
      deviceKind: "j3" as const,
      device: dev73932,
      headers: { "x-ss-dp": "1967", lc: "101" },
      timeoutMs: 15_000,
    };
    let apiId: string;
    let path: string;
    let query: Record<string, unknown>;
    if (view === "summary") {
      apiId = "API-165";
      path = "/reading/msgapi/getnewmsggroupcount/v";
      query = {
        skip_cache: opts.force_refresh ? "true" : "false",
        im_merchant_msg_count: "0",
        im_conversation_msg_count: "0",
        is_pull_notifications: "false",
        im_show_count: "true",
        msg_group_list_type: "2",
      };
    } else if (view === "notifications") {
      apiId = "API-166";
      path = "/reading/msgapi/getnotification/v2/";
      query = {
        offset: String(Math.max(0, Math.floor(Number(opts.offset) || 0))),
        count: String(limit),
        direction: "0",
        msg_group_type: "5",
      };
    } else {
      apiId = "API-167";
      path = "/reading/msgapi/get_ugc_message/v:version/";
      const groupType = view === "comments" ? 11 : view === "topics" ? 12 : 3;
      query = {
        count: String(limit),
        cursor: opts.cursor ?? "",
        fe_version: "1",
        msg_group_type: String(groupType),
      };
    }
    const r = await this.b.run({ ...base, apiId, path, query }, trace);
    if (r.status !== 200 || Number(r.code) !== 0)
      throw new TomatoError("REQUEST_FAILED", "Messages upstream failed", {
        retryable: this.b.isRateSignal(r),
        httpStatus: r.status,
        upstreamCode: r.code ?? undefined,
        trace,
      });
    return { json: asRecord(r.json), trace };
  }
}
