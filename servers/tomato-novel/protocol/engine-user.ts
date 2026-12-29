import { TomatoError } from "../errors";
import { H_SINF_B } from "./engine-base";
import type { LaneCallSpec } from "./lanes";
import type { BaseEngine } from "./engine-base";

type Trace = string[];

export class UserRecipes {
  constructor(private base: BaseEngine) {}

  private get b(): BaseEngine {
    return this.base;
  }

  private async writeCall(
    spec: Omit<LaneCallSpec, "lane" | "apiId">,
    trace: Trace,
    apiId: string,
  ) {
    const r = await this.b.run(
      { ...spec, apiId, lane: "user", exclusive: true },
      trace,
    );
    if (r.status !== 200 || Number(r.code) !== 0)
      throw new TomatoError(
        this.b.isRateSignal(r) ? "RATE_LIMITED" : "REQUEST_FAILED",
        "Upstream write was not accepted",
        {
          retryable: this.b.isRateSignal(r),
          httpStatus: r.status,
          upstreamCode: r.code ?? undefined,
          trace,
        },
      );
    return r;
  }

  async communityWrite(
    action: "add_book_review" | "add_para_comment" | "add_reply" | "react",
    args: Record<string, any>,
  ): Promise<{ data: Record<string, any>; trace: Trace }> {
    const trace: Trace = [];
    const now = Date.now();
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
      const cid =
        r.json?.data?.comment_id ??
        r.json?.data?.comment?.comment_id ??
        r.json?.data?.comment_info?.comment_id ??
        r.json?.data?.id ??
        "";
      return {
        data: { ok: true as const, comment_id: String(cid || "") },
        trace,
      };
    }
    if (action === "add_reply") {
      const paraContent = String(args.para_content ?? "");
      const paraIdx = Number(args.para_index ?? 0);
      // Never include comment_type on API-120 (verified upstream rule).
      const bodyObj: Record<string, any> = {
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
      const cid =
        r.json?.data?.reply_id ??
        r.json?.data?.reply?.reply_id ??
        r.json?.data?.reply_info?.reply_id ??
        r.json?.data?.reply?.comment_id ??
        r.json?.data?.reply_info?.comment_id ??
        r.json?.data?.comment_info?.comment_id ??
        r.json?.data?.comment_id ??
        r.json?.data?.id ??
        "";
      return {
        data: { ok: true as const, comment_id: String(cid || "") },
        trace,
      };
    }
    const actionMap: Record<string, number> = {
      like: 8,
      unlike: 9,
      dislike: 10,
      undislike: 11,
    };
    const actionType = actionMap[args.reaction] ?? 8;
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
    upstream: "shelf" | "history" | "enrich",
    payload: Record<string, any>,
  ) {
    const trace: Trace = [];
    if (upstream === "shelf") {
      const r = await this.b.run(
        {
          apiId: "API-123",
          lane: "user",
          host: H_SINF_B,
          path: "/reading/bookapi/bookshelf/list/v1/",
          method: "GET",
          bag: "appRpc",
          sign: "maicy",
          query: { server_time: "0", count: "5000" },
        },
        trace,
      );
      return { json: r.json ?? {}, trace };
    }
    if (upstream === "history") {
      const valid = (r: {
        status: number;
        code: number | string | null;
        json: any;
      }) =>
        r.status === 200 &&
        Number(r.code) === 0 &&
        Array.isArray(r.json?.data?.data_list);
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
        if (valid(app)) return { json: app.json ?? {}, trace };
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
      return { json: web.json ?? {}, trace };
    }
    const r = await this.b.run(
      {
        apiId: "API-130",
        lane: "user",
        host: "https://fanqienovel.com",
        path: "/api/bookshelf/multidetail",
        method: "POST",
        sign: "none",
        web: true,
        bodyObj: {
          books: (payload.books as any[]).slice(0, 20).map((x) => ({
            book_id: String(x.book_id),
            item_id: String(x.item_id ?? "0"),
          })),
        },
      },
      trace,
    );
    return { json: r.json ?? {}, trace };
  }

  async shelfWrite(
    action: "add" | "remove" | "move_group",
    bookIds: string[],
    opts: { group_name?: string; group_id?: string; now: number },
  ) {
    const trace: Trace = [];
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
      return { json: r.json, trace };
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
      return { json: r.json, trace };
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
    return { json: r.json, trace };
  }

  async progressList(
    kind: "all" | "read_chapters",
    opts: { book_id?: string; offset: number; limit: number },
  ) {
    const trace: Trace = [];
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
      const d = r.json?.data;
      const arr = Array.isArray(d)
        ? d
        : d?.data_list || d?.list || d?.progress_list || [];
      return { list: Array.isArray(arr) ? arr : [], json: r.json ?? {}, trace };
    }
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
    const data = r.json?.data;
    const list = Array.isArray(data)
      ? data.map((x) => String(typeof x === "object" ? x?.item_id : x))
      : [];
    return { list, json: r.json ?? {}, trace };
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
    return { json: r.json, trace };
  }

  async marksRemote(
    kind: "books" | "items",
    opts: { book_id?: string; offset: number; limit: number; next_id?: string },
  ) {
    const trace: Trace = [];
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
            offset: String(opts.offset),
            limit: String(opts.limit),
          },
        },
        trace,
      );
      return { json: r.json ?? {}, trace };
    }
    const r = await this.b.run(
      {
        apiId: "API-145",
        lane: "user",
        host: "https://fanqienovel.com",
        path: "/reading/reader/bookmark/list/",
        method: "GET",
        sign: "none",
        web: true,
        bag: "raw",
        queryOrder: "urlsearch",
        query: {
          ...qs,
          book_id: opts.book_id!,
          limit: String(opts.limit),
          offset: String(opts.offset),
          next_id: String(opts.next_id ?? "0"),
        },
      },
      trace,
    );
    return { json: r.json ?? {}, trace };
  }
}
