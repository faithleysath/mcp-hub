import { fetchProfile, type ProfileQuery } from "./profile";
import { TomatoError, TomatoInputError } from "../errors";
import {
  asArray,
  expectTomatoOk,
  invalidShape,
  isDecimalId,
  isOptText,
  requireJson,
  asRecord,
  dig,
  isRecord,
  optNum,
  type JsonRecord,
} from "./json";
import {
  buildCmRequest,
  buildDhRequest,
  decryptCmResponse,
  decryptDhResponse,
  decodeChapterItem,
  j3RegisterKey,
  parseChapterHtml,
  UA_ANDROID_BROWSER,
  UA_NOVEL_DETAIL,
  type ParsedChapter,
  type RuntimeDevice,
} from "./device";
import type { HttpTransport, TransportResponse } from "./transport";
import { b64encode } from "./crypto";
import {
  BaseEngine,
  H_SINF_A,
  H_SINF_B,
  H_SINF_C,
  H_SSDK,
} from "./engine-base";

export type NormalizedTocItem = {
  item_id: string;
  title: string;
  order: number;
  volume_name: string;
  version: string;
  word_count?: number;
  content_md5?: string;
};

function companions(item: JsonRecord) {
  const speak = item.author_speak;
  const author_speak =
    typeof speak === "string" ? speak : asRecord(speak).content;
  const notes = item.annotation_descriptions;
  const annotation_descriptions = (
    Array.isArray(notes) ? notes : Object.values(asRecord(notes))
  )
    .slice(0, 20)
    .map((v) => (typeof v === "string" ? v : asRecord(v).description))
    .filter((v): v is string => typeof v === "string" && !!v)
    .map((v) => v.slice(0, 300));
  return {
    ...(typeof author_speak === "string" && author_speak
      ? { author_speak: author_speak.slice(0, 2000) }
      : {}),
    ...(annotation_descriptions.length ? { annotation_descriptions } : {}),
  };
}
export type DecodedChapter = {
  author_speak?: string;
  annotation_descriptions?: string[];
  parsed: ParsedChapter;
  title: string;
  route: "104" | "154" | "155" | "156";
  upstreamVersion: string;
  trace: string[];
};

function hasFulltextResults(tabs: unknown): boolean {
  return asArray(tabs).some((value) => {
    const tab = asRecord(value);
    return Number(tab.tab_type) === 5 && asArray(tab.data).length > 0;
  });
}

function chapters(rows: unknown, trace: string[]): JsonRecord[] {
  if (!Array.isArray(rows)) invalidShape(trace);
  for (const row of rows) {
    if (
      !isRecord(row) ||
      (row.item_id === undefined && row.id === undefined) ||
      (row.item_id !== undefined && !isDecimalId(row.item_id)) ||
      (row.id !== undefined && !isDecimalId(row.id)) ||
      (row.title !== undefined && typeof row.title !== "string") ||
      (row.item_title !== undefined && typeof row.item_title !== "string")
    )
      invalidShape(trace);
  }
  return rows;
}
export function decodeDirectory(json: unknown, trace: string[]) {
  const { data } = expectTomatoOk(json, trace);
  if (
    !isRecord(data) ||
    !isOptText(data.toc_md5) ||
    !isOptText(data.item_data_list_md5)
  )
    invalidShape(trace);
  return {
    item_data_list: chapters(data.item_data_list, trace),
    toc_md5: data.toc_md5,
    item_data_list_md5: data.item_data_list_md5,
  };
}
export function decodeFallback(json: unknown, trace: string[]) {
  const { data } = expectTomatoOk(json, trace);
  if (!isRecord(data)) invalidShape(trace);
  return chapters(
    data.item_list === undefined ? data.item_data_list : data.item_list,
    trace,
  );
}
export function decodeSummaries(json: unknown, ids: string[], trace: string[]) {
  const { data } = expectTomatoOk(json, trace);
  const rows =
    isRecord(data) && Object.hasOwn(data, "summary_item_data")
      ? data.summary_item_data
      : data;
  const array = Array.isArray(rows);
  if (!array && (!isRecord(rows) || Object.hasOwn(rows, "summary_item_data")))
    invalidShape(trace);
  const entries = Object.entries<unknown>(rows).filter(([key]) =>
    /^\d+$/.test(key),
  );
  if (!array && !entries.length) invalidShape(trace);
  const positional =
    array && rows.every((row) => asRecord(row).item_id === undefined);
  if (positional && rows.length && rows.length !== ids.length)
    invalidShape(trace);
  const remaining = new Set(ids);
  return entries.map(([key, value]) => {
    const row = asRecord(value);
    const explicit = row.item_id;
    if (explicit !== undefined && !isDecimalId(explicit)) invalidShape(trace);
    const item_id = array
      ? positional
        ? ids[Number(key)]
        : explicit === undefined
          ? undefined
          : String(explicit)
      : key;
    if (
      !item_id ||
      !remaining.delete(item_id) ||
      (explicit !== undefined && String(explicit) !== item_id)
    )
      invalidShape(trace);
    const fields = [row.summary, row.item_summary, row.abstract, row.content];
    const summary =
      typeof value === "string" ? value : fields.find((x) => x !== undefined);
    if (
      typeof summary !== "string" ||
      fields.some((x) => x !== undefined && typeof x !== "string")
    )
      invalidShape(trace);
    return { ...row, item_id, summary };
  });
}
export class PublicRecipes extends BaseEngine {
  async search(
    mode: "search" | "suggest" | "hot" | "cue" | "character",
    args: {
      query?: string;
      tab?: "all" | "book" | "fulltext";
      offset: number;
      limit: number;
    },
  ): Promise<{ json: JsonRecord; trace: string[]; viaFallback?: string[] }> {
    const trace: string[] = [];
    if (mode === "search") {
      const tabType =
        args.tab === "all" ? "1" : args.tab === "fulltext" ? "5" : "3";
      try {
        const r = await this.run(
          {
            apiId: "API-070",
            lane: "public",
            host: H_SINF_B,
            path: "/reading/bookapi/search/tab/v",
            sign: "maicy",
            bag: "reading724",
            query: {
              query: args.query!,
              tab_type: tabType,
              offset: String(args.offset),
              count: String(args.limit),
              passback: "0",
              search_source: "1",
              bookshelf_search_plan: "4",
              user_is_login: "0",
              bookstore_tab: "2",
              use_lynx: "false",
              use_correct: "true",
              tab_name: "store",
            },
          },
          trace,
        );
        const json = asRecord(r.json);
        if (
          r.status === 200 &&
          r.code === 0 &&
          (tabType === "5"
            ? hasFulltextResults(json.search_tabs)
            : Array.isArray(json.search_tabs) || json.data !== undefined)
        )
          return { json, trace };
        if (tabType === "5") {
          try {
            const rj = await this.run(
              {
                apiId: "API-070",
                lane: "public",
                host: H_SINF_A,
                path: "/reading/bookapi/search/tab/v",
                method: "GET",
                sign: "j3",
                bag: "j3",
                deviceKind: "j3",
                cookieMode: "none",
                query: {
                  query: args.query ?? "",
                  offset: String(args.offset),
                  passback: "0",
                  tab_type: "5",
                  count: String(args.limit),
                  search_source: "1",
                  tab_name: "store",
                  user_is_login: "0",
                },
              },
              trace,
            );
            if (
              rj.status === 200 &&
              rj.code === 0 &&
              hasFulltextResults(asRecord(rj.json).search_tabs)
            )
              return {
                json: asRecord(rj.json),
                trace,
                viaFallback: ["API-070:J3"],
              };
          } catch {
            // Fall through to SSDK search domain.
          }
        }
      } catch {
        // Fall through to independent SSDK search domain.
      }
      const dev = await this.device("maicy");
      const suffix = `enterfrom_aid=&enter_from=inner_search&app_name=news_article&version_name=7.0.8&app_version=7.0.8&channel=tt_huawei2019_yz&version_code=708&device_platform=android&parent_enterfrom=novel_list&novel_host=&aid=13&scm_version=1.0.0.4112&device_type=25053RT47C&device_brand=Redmi&language=zh&os_api=35&os_version=15&openudid=${dev.openudid}&update_version_code=70899&plugin=0&tma_jssdk_version=1.10.0.0&rom_version=miui__os2.0.209.0.volcnxm`;
      const r2 = await this.run(
        {
          apiId: "API-160",
          lane: "public",
          host: "https://api.fanqiesdk.com",
          path: "/api/novel/channel/homepage/search/search/v1/",
          sign: "maicy",
          device: dev,
          rawQuery: `q=${encodeURIComponent(args.query ?? "")}&offset=${args.offset}&${suffix}`,
          headers: { "User-Agent": "com.ss.android.article.news/13400" },
          cookieMode: "none",
        },
        trace,
      );
      if (r2.status !== 200 || r2.code !== 0 || !isRecord(r2.json))
        throw new TomatoError("RATE_LIMITED", "Search upstream unavailable", {
          retryable: true,
          trace,
        });
      return { json: r2.json, trace, viaFallback: ["API-160"] };
    }
    if (mode === "suggest") {
      const r = await this.run(
        {
          apiId: "API-071",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/bookapi/search/suggest/v",
          sign: "maicy",
          bag: "reading724",
          query: { q: args.query ?? "" },
        },
        trace,
      );
      return { json: asRecord(r.json), trace };
    }
    if (mode === "hot") {
      const r = await this.run(
        {
          apiId: "API-072",
          lane: "public",
          host: H_SINF_C,
          path: "/reading/bookapi/search/rank_list/v:version/",
          sign: "maicy",
          bag: "reading724",
          query: { show_type: "472" },
        },
        trace,
      );
      return { json: asRecord(r.json), trace };
    }
    if (mode === "cue") {
      const r = await this.run(
        {
          apiId: "API-073",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/bookapi/search/cue/v",
          sign: "maicy",
          bag: "reading724",
          query: {
            cue_type: "0",
            bookstore_tab: "2",
            user_is_login: "0",
            search_source: "1",
          },
        },
        trace,
      );
      return { json: asRecord(r.json), trace };
    }
    const dev = await this.device("maicy");
    const r = await this.run(
      {
        apiId: "API-087",
        lane: "public",
        method: "POST",
        host: H_SSDK,
        path: "/novel/articleapi/character/list/v1/",
        sign: "none",
        device: dev,
        rawQuery: `aid=1967&query=${encodeURIComponent(args.query ?? "")}&limit=${args.limit}&device_id=${dev.device_id}`,
        cookieMode: "none",
      },
      trace,
    );
    return { json: asRecord(r.json), trace };
  }

  async publicShelf(
    userId: string,
    tab: string,
    offset: number,
    count: number,
  ) {
    const trace: string[] = [];
    const r = await this.run(
      {
        lane: "public",
        apiId: "API-097",
        host: H_SINF_B,
        path: "/reading/ugc/person/bookshelf/v",
        sign: "maicy",
        bag: "reading724",
        cookieMode: "none",
        query: { user_id: userId, tab_name: tab, offset, count },
      },
      trace,
    );
    const data = asRecord(asRecord(r.json).data);
    if (
      r.status !== 200 ||
      String(r.code) !== "0" ||
      typeof data.has_more !== "boolean" ||
      (!Array.isArray(data.items) && data.total !== 0)
    )
      throw new TomatoError(
        "REQUEST_FAILED",
        "无法确认公开书架，作者编号须保留原前缀",
        { trace },
      );
    return { data, trace };
  }

  userProfile(query: ProfileQuery) {
    return fetchProfile(this, "public", query);
  }
  async discover(
    mode: "categories" | "category_books" | "mall" | "rank" | "short_stories",
    args: {
      gender?: "male" | "female";
      selection?: Record<string, string | undefined>;
      personalized?: boolean;
      tab_type?: number;
      cell_id?: string;
      query_gender?: number;
      sort_by?: number;
      book_status?: number;
      cell_gender?: number;
      list_gender?: number;
      genre_tab?: number;
      algo_type?: number;
      rank_sub_info_id?: number;
      offset: number;
      limit: number;
    },
  ): Promise<{ json: JsonRecord; trace: string[]; lane: "public" | "user" }> {
    const trace: string[] = [];
    if (mode === "categories") {
      const r = await this.run(
        {
          apiId: "API-077",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/bookapi/new_category/front/v",
          sign: "maicy",
          bag: "reading724",
          query: {
            category_tab: args.gender === "female" ? "2" : "1",
            need_hot: "0",
            last_chose_tab: "1",
            source: "0",
            distinct_style: "0",
            new_category_tab: "1",
            sub_category_tab: "0",
            req_scene: "0",
            category_tab_v2: "1",
            last_choose_tab_v2: "1",
            category_new_page_715: "1",
          },
        },
        trace,
      );
      return { json: asRecord(r.json), trace, lane: "public" };
    }
    if (mode === "category_books") {
      const selection = { ...args.selection };
      for (const key of ["query_gender", "book_status", "sort_by"] as const)
        if (args[key] !== undefined) {
          delete selection.selected_items;
          selection[key] = String(args[key]);
        }
      const r = await this.run(
        {
          apiId: "API-079",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/bookapi/new_category/landing/v/",
          sign: "maicy",
          bag: "reading724",
          query: {
            ...selection,
            offset: String(args.offset),
          },
        },
        trace,
      );
      return { json: asRecord(r.json), trace, lane: "public" };
    }
    if (mode === "mall") {
      const user = Boolean(args.personalized);
      const r = await this.run(
        {
          apiId: user ? "API-082" : "API-081",
          lane: user ? "user" : "public",
          host: H_SINF_B,
          path: "/reading/bookapi/bookmall/tab/v",
          sign: "maicy",
          bag: "reading724",
          query: {
            tab_type: String(args.tab_type ?? 2),
            client_req_type: "1",
            tab_index: "0",
            last_tab_index: "0",
            last_tab_type: "0",
            offset: String(args.offset),
            client_template: "0",
            screen_width_px: "1281",
          },
        },
        trace,
      );
      return { json: asRecord(r.json), trace, lane: user ? "user" : "public" };
    }
    if (mode === "rank") {
      if (!args.cell_id)
        throw new TomatoInputError("请从 mall 获取榜单 cell_id");
      const r = await this.run(
        {
          apiId: "API-085",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/bookapi/bookmall/cell/change/v1/",
          sign: "maicy",
          bag: "reading724",
          query: {
            cell_gender: String(args.cell_gender ?? 2),
            main_algo_type: "101,100,108,207,109,102,200,208,188,111,205",
            genre_tab: String(args.genre_tab ?? 2),
            gender_list_type: "1",
            change_type: "1",
            rank_list_sub_tab_type_list: "1,2",
            algo_type: String(args.algo_type ?? 101),
            web_page_version_code: "1",
            tab_type: String(args.tab_type ?? 2),
            list_gender: String(args.list_gender ?? 1),
            limit: String(args.limit),
            genre_tab_name_list: "小说,出版,短剧,漫剧,听书,短篇",
            support_gender_list: "true",
            cell_id: args.cell_id,
            rank_sub_info_type: args.rank_sub_info_id === undefined ? "0" : "1",
            offset: String(args.offset),
            rank_sub_info_id: String(args.rank_sub_info_id ?? 0),
          },
        },
        trace,
      );
      return { json: asRecord(r.json), trace, lane: "public" };
    }
    const r = await this.run(
      {
        apiId: "API-086",
        lane: "public",
        host: H_SINF_A,
        path: "/reading/ugc/feed/cell_data/v",
        sign: "none",
        rawQuery: `offset=${args.offset}&tab_type_new=8&aid=1967`,
        cookieMode: "none",
      },
      trace,
    );
    return { json: asRecord(r.json), trace, lane: "public" };
  }

  async bookDetail(
    bookId: string,
  ): Promise<{ data: JsonRecord; trace: string[] }> {
    const trace: string[] = [];
    const r = await this.run(
      {
        apiId: "API-088",
        lane: "public",
        host: H_SINF_B,
        path: "/reading/bookapi/detail/v",
        sign: "maicy",
        bag: "reading724",
        query: { book_id: bookId },
        headers: { "User-Agent": UA_ANDROID_BROWSER },
      },
      trace,
    );
    const data = asRecord(asRecord(r.json).data);
    if (r.status !== 200 || r.code !== 0 || !data.book_name)
      throw new TomatoError("NOT_FOUND", "Book is unavailable", {
        retryable: false,
        httpStatus: r.status,
        trace,
      });
    return { data, trace };
  }

  async bookView(
    view: "related" | "author" | "share" | "short_url" | "urge" | "short_story",
    args: {
      book_id?: string;
      item_id?: string;
      author_id?: string;
      post_id?: string;
      url?: string;
      limit: number;
      offset: number;
    },
  ): Promise<{ data: JsonRecord; trace: string[] }> {
    const trace: string[] = [];
    if (view === "related") {
      const dev = await this.device("maicy");
      const r = await this.run(
        {
          apiId: "API-094",
          lane: "public",
          host: H_SSDK,
          path: "/reading/reader/recommend/book/",
          sign: "none",
          device: dev,
          bag: "raw",
          queryOrder: "urlsearch",
          query: {
            bookId: args.book_id!,
            book_num: "20",
            enablePage: "false",
            genreType: "1",
            offset: "0",
            aid: "1967",
            device_id: dev.device_id,
          },
          cookieMode: "none",
        },
        trace,
      );
      return { data: asRecord(r.json), trace };
    }
    if (view === "author") {
      const r = await this.run(
        {
          apiId: "API-096",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/user/basic_info/get/v",
          sign: "maicy",
          bag: "reading724",
          query: { user_id: args.author_id! },
        },
        trace,
      );
      const json = asRecord(r.json);
      return { data: asRecord(json.data ?? json), trace };
    }
    if (view === "share" || view === "short_url") {
      let target = "";
      if (view === "short_url" && args.url) {
        try {
          const u = new URL(args.url);
          if (
            u.protocol === "https:" &&
            u.hostname === "changdunovel.com" &&
            u.pathname.startsWith("/wap/")
          )
            target = u.toString();
        } catch {
          target = "";
        }
        if (!target)
          throw new TomatoError(
            "INVALID_ARGUMENTS",
            "url must be a https://changdunovel.com/wap/ link",
          );
      }
      if (!target) {
        const sh = await this.run(
          {
            apiId: "API-098",
            lane: "public",
            host: H_SINF_B,
            path: "/reading/user/share/info/v",
            sign: "maicy",
            bag: "reading724",
            query: {
              tone_id: "0",
              share_type: "0",
              group_id: args.book_id!,
              only_share_status: "false",
              status: "0",
            },
          },
          trace,
        );
        const d = asRecord(asRecord(sh.json).data);
        if (view === "share")
          return {
            data: {
              share_url: String(d.share_url || ""),
              schema: String(d.schema || ""),
              copy_text: String(d.copy_link_text || d.copy_text || ""),
            },
            trace,
          };
        target = String(d.share_url || "");
      }
      const su = new URL(target || "https://invalid.local");
      if (
        su.protocol !== "https:" ||
        su.hostname !== "changdunovel.com" ||
        !su.pathname.startsWith("/wap/")
      )
        throw new TomatoError(
          "INVALID_RESPONSE",
          "Official changdunovel share target is unavailable",
          { trace },
        );
      const r = await this.run(
        {
          apiId: "API-099",
          lane: "public",
          host: H_SINF_B,
          path: "/reading/user/share/short_url/",
          sign: "maicy",
          bag: "reading724",
          query: { target },
        },
        trace,
      );
      return {
        data: { short_url: String(asRecord(r.json).data || "") },
        trace,
      };
    }
    if (view === "urge") {
      const dev = await this.device("maicy");
      const r = await this.run(
        {
          apiId: "API-100",
          lane: "public",
          host: H_SSDK,
          path: "/reading/ugc/urge_update/get/v:version/",
          sign: "none",
          device: dev,
          bag: "raw",
          queryOrder: "urlsearch",
          query: {
            book_id: args.book_id!,
            item_id: args.item_id!,
            urge_type: "1",
            aid: "1967",
            device_id: dev.device_id,
          },
          cookieMode: "none",
        },
        trace,
      );
      return {
        data: {
          total_count: Number(dig(r.json, "data", "total_cnt") ?? 0),
          item_id: String(args.item_id!),
        },
        trace,
      };
    }
    const r = await this.run(
      {
        apiId: "API-102",
        lane: "public",
        host: "https://api3-normal-sinfonlinea.fqnovel.com",
        path: "/reading/ugc/postdata/detail/v",
        sign: "maicy",
        bag: "raw",
        query: {
          relative_id: "0",
          source_type: "16",
          relative_type: "5",
          post_id: args.post_id!,
          ac: "wifi",
          channel: "43536133a",
          aid: "1967",
          app_name: "novelapp",
          version_code: "70932",
          version_name: "7.0.9.32",
          device_platform: "android",
          os: "android",
          ssmix: "a",
          device_type: "2112123AC",
          device_brand: "Xiaomi",
          language: "zh",
          os_api: "33",
          os_version: "13",
          manifest_version_code: "70932",
          resolution: "1080*2313",
          dpi: "440",
          update_version_code: "70932",
          host_abi: "armeabi-v7a",
          dragon_device_type: "phone",
          pv_player: "70932",
          compliance_status: "0",
          need_personal_recommend: "1",
          player_so_load: "1",
          is_android_pad_screen: "0",
          rom_version: "miui_V816_V816.0.10.0.TLDCNXM",
        },
        headers: {
          "User-Agent": UA_NOVEL_DETAIL,
          "x-vc-bdturing-sdk-version": "4.0.3.cn",
          "passport-sdk-version": "5051451",
          "x-ss-dp": "1967",
        },
      },
      trace,
    );
    return { data: asRecord(asRecord(r.json).data), trace };
  }

  async resolveLink(rawUrl: string): Promise<{
    book_id: string;
    item_id?: string;
    canonical_url: string;
    trace: string[];
    live: boolean;
  }> {
    const trace: string[] = [];
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new TomatoError("INVALID_ARGUMENTS", "Invalid URL");
    }
    const share =
      u.protocol === "https:" &&
      /^(?:www\.)?(?:changdunovel|fanqienovel)\.com$/.test(u.hostname) &&
      /\/share-v2\.html$/.test(u.pathname);
    const deep = u.protocol === "dragon1967:" && !!u.hostname;
    const bookId =
      share || deep
        ? (u.searchParams.get("book_id") ??
          u.searchParams.get("bookId") ??
          u.searchParams.get("group_id"))
        : u.protocol === "https:" &&
            /^(?:www\.)?fanqienovel\.com$/.test(u.hostname)
          ? /^\/page\/(\d{6,24})\/?$/.exec(u.pathname)?.[1]
          : null;
    if (
      !u.username &&
      !u.password &&
      !u.port &&
      bookId &&
      /^\d{6,24}$/.test(bookId)
    ) {
      const itemId =
        u.searchParams.get("item_id") ?? u.searchParams.get("itemId");
      return {
        book_id: bookId,
        ...(itemId && /^\d{1,24}$/.test(itemId) ? { item_id: itemId } : {}),
        canonical_url: `https://fanqienovel.com/page/${bookId}`,
        trace,
        live: false,
      };
    }
    if (
      u.protocol === "https:" &&
      u.hostname === "changdunovel.com" &&
      !u.username &&
      !u.password &&
      /^\/t\/[A-Za-z0-9_-]+\/?$/.test(u.pathname)
    ) {
      const r = await this.run(
        {
          apiId: "API-103",
          lane: "public",
          host: u.origin,
          path: u.pathname,
          sign: "none",
          rawQuery: "",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15",
          },
          cookieMode: "none",
        },
        trace,
      );
      const loc = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && loc) {
        const target = new URL(loc, u);
        const bid =
          target.searchParams.get("book_id") ||
          /\/page\/(\d{6,24})/.exec(target.pathname)?.[1];
        if (bid && /^\d{6,24}$/.test(bid)) {
          const iid = target.searchParams.get("item_id") || undefined;
          return {
            book_id: bid,
            ...(iid && /^\d+$/.test(iid) ? { item_id: iid } : {}),
            canonical_url: `https://fanqienovel.com/page/${bid}`,
            trace,
            live: true,
          };
        }
      }
      throw new TomatoError(
        "NOT_FOUND",
        "Short link did not resolve to a book",
        {
          trace,
        },
      );
    }
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "Only fanqienovel.com/page or changdunovel.com/t links are supported",
    );
  }

  async directory(bookId: string): Promise<{
    items: NormalizedTocItem[];
    tocMd5: string;
    trace: string[];
    viaFallback?: boolean;
  }> {
    const trace: string[] = [];
    try {
      const r = await this.run(
        {
          apiId: "API-089",
          lane: "public",
          host: H_SINF_B,
          method: "GET",
          sign: "maicy",
          bag: "reading724",
          path: "/reading/bookapi/directory/all_items/v",
          query: {
            book_type: "0",
            item_data_list_md5: "",
            catalog_data_md5: "",
            book_id: bookId,
            book_info_md5: "",
            need_version: "true",
          },
          headers: { "User-Agent": UA_ANDROID_BROWSER },
        },
        trace,
      );
      const json = requireJson(r, trace);
      const data = decodeDirectory(json, trace);
      return {
        items: normalizeToc(data.item_data_list),
        tocMd5: data.toc_md5 || data.item_data_list_md5 || "",
        trace,
      };
    } catch {
      // Try fallback directory endpoint below.
    }
    const dev = await this.device("maicy");
    const rawQuery = `app_name=news_article&version_name=7.0.8&app_version=7.0.8&device_id=${dev.device_id}&channel=tt_huawei2019_yz&version_code=708&device_platform=android&parent_enterfrom=&book_id=${bookId}&aid=13&device_type=25053RT47C&os_version=15&openudid=${dev.openudid}&manifest_version_code=708&update_version_code=70899`;
    const r2 = await this.run(
      {
        apiId: "API-157",
        lane: "public",
        host: "https://novel.snssdk.com",
        method: "GET",
        sign: "maicy",
        path: "/api/novel/book/directory/list/v1/",
        device: dev,
        rawQuery,
        headers: { "User-Agent": "com.ss.android.article.news" },
        cookieMode: "none",
      },
      trace,
    );
    const json = requireJson(r2, trace);
    const list = decodeFallback(json, trace);
    return {
      items: normalizeToc(list),
      tocMd5: "",
      trace,
      viaFallback: true,
    };
  }

  async itemInfo(
    itemIds: string[],
    bookId?: string,
  ): Promise<{ data: unknown[]; trace: string[] }> {
    const trace: string[] = [];
    const r = await this.run(
      {
        apiId: "API-090",
        lane: "public",
        host: H_SINF_C,
        path: "/reading/bookapi/directory/all_infos/v",
        sign: "maicy",
        bag: "reading724",
        query: {
          item_ids: itemIds.join(","),
          ...(bookId ? { book_id: bookId } : {}),
        },
        headers: { "User-Agent": UA_NOVEL_DETAIL },
      },
      trace,
    );
    const data = asRecord(r.json).data;
    return {
      data: Array.isArray(data) ? asArray(data) : Object.values(asRecord(data)),
      trace,
    };
  }

  async summaries(bookId: string, itemIds: string[]) {
    const trace: string[] = [];
    const r = await this.run(
      {
        apiId: "API-092",
        lane: "public",
        host: H_SINF_B,
        method: "GET",
        sign: "maicy",
        bag: "reading724",
        path: "/reading/reader/item_summary/mget/v",
        query: { book_id: bookId, item_ids: itemIds.join(",") },
      },
      trace,
    );
    const json = requireJson(r, trace);
    const data = decodeSummaries(json, itemIds, trace);
    return { data, trace };
  }

  async searchBookText(
    bookId: string,
    query: string,
    offset: number,
    limit: number,
  ): Promise<{ json: JsonRecord; trace: string[] }> {
    const trace: string[] = [];
    const dev = await this.device("maicy");
    const r = await this.run(
      {
        apiId: "API-101",
        lane: "public",
        host: H_SSDK,
        path: "/reading/bookapi/search/reader_content/v:version/",
        sign: "none",
        device: dev,
        bag: "raw",
        queryOrder: "urlsearch",
        query: {
          book_id: bookId,
          query,
          count: String(limit),
          nextOffset: String(offset),
          forwardOffset: "0",
          isForward: "false",
          line_num: "10",
          show_line_num: "10",
          aid: "1967",
          device_id: dev.device_id,
        },
        cookieMode: "none",
      },
      trace,
    );
    return { json: asRecord(r.json), trace };
  }

  private async refreshJ3Key(
    dev: RuntimeDevice,
    trace: string[],
  ): Promise<RuntimeDevice | null> {
    try {
      if (dev.refreshKey) {
        const key = await dev.refreshKey();
        dev.keyBytes = key.keyBytes;
        dev.keyver = key.keyver;
        return dev;
      }
      const transport: HttpTransport = {
        send: async (req): Promise<TransportResponse> => {
          const u = new URL(req.url);
          const r = await this.run(
            {
              apiId: "API-153",
              lane: "public",
              host: u.origin,
              path: u.pathname,
              method: "POST",
              sign: "none",
              bag: "raw",
              deviceKind: "j3",
              device: dev,
              rawQuery: u.search.slice(1),
              headers: req.headers,
              bodyB64: req.body ? b64encode(req.body) : undefined,
              cookieMode: "none",
            },
            trace,
          );
          return {
            status: r.status,
            headers: r.headers,
            setCookies: [],
            body: r.body,
            json: () => asRecord(r.json),
            text: () => r.text,
          };
        },
      };
      const key = await j3RegisterKey(
        transport,
        dev,
        AbortSignal.timeout(30_000),
      );
      dev.keyBytes = key.keyBytes;
      dev.keyver = key.keyver;
      return dev;
    } catch {
      return null;
    }
  }

  async fetchBatch155(
    bookId: string,
    itemIds: string[],
    trace: string[] = [],
  ): Promise<{
    topCode: number;
    httpStatus: number;
    cleanCount: number;
    items: Record<
      string,
      {
        text: string;
        plainText: string;
        puaCount: number;
        title: string;
        clean: boolean;
      }
    >;
  }> {
    if (itemIds.length < 1 || itemIds.length > 30)
      throw new TomatoError(
        "LIMIT_EXCEEDED",
        "batch_full requires between 1 and 30 chapters",
      );
    const callBatch = (dev: RuntimeDevice) =>
      this.run(
        {
          apiId: "API-155",
          lane: "public",
          host: H_SINF_A,
          path: "/reading/reader/batch_full/v",
          method: "GET",
          sign: "j3",
          bag: "j3",
          deviceKind: "j3",
          device: dev,
          query: {
            item_ids: itemIds.join(","),
            book_id: bookId,
            req_type: "1",
            key_register_ts: "0",
          },
          cookieMode: "none",
        },
        trace,
      );
    let dev = await this.device("j3");
    let r = await callBatch(dev);
    const entriesOf = (json: unknown): [string, unknown][] => {
      const data = asRecord(json).data;
      return Array.isArray(data)
        ? asArray(data).map((v, i) => [
            String(asRecord(v).item_id || itemIds[i] || i),
            v,
          ])
        : Object.entries(asRecord(data));
    };
    const hasKeyMismatch = (json: unknown, keyver: number | string) => {
      const root = asRecord(json);
      const rootKv = root.key_version ?? asRecord(root.data).key_version;
      if (
        rootKv !== undefined &&
        rootKv !== null &&
        String(rootKv) !== String(keyver)
      )
        return true;
      return entriesOf(json).some(([, it]) => {
        const item = asRecord(it);
        const kv = item.key_version ?? item.keyver;
        return kv !== undefined && kv !== null && String(kv) !== String(keyver);
      });
    };
    if (hasKeyMismatch(r.json, dev.keyver)) {
      const refreshed = await this.refreshJ3Key(dev, trace);
      if (refreshed) {
        dev = refreshed;
        r = await callBatch(dev);
      }
    }
    const topCode =
      optNum(asRecord(r.json).code) ?? (r.code !== null ? Number(r.code) : -1);
    const rawEntries = entriesOf(r.json);
    const items: Record<
      string,
      {
        text: string;
        plainText: string;
        puaCount: number;
        title: string;
        clean: boolean;
      }
    > = {};
    for (const [id, value] of rawEntries) {
      const it = asRecord(value);
      const dec = decodeChapterItem(value, dev.keyBytes);
      const text = dec.text ?? "";
      const parsed = dec.ok && text ? parseChapterHtml(text) : null;
      const clean = Boolean(
        (it.code === undefined || Number(it.code) === 0) &&
        dec.ok &&
        parsed &&
        parsed.valid,
      );
      const keyId = String(it.item_id || id);
      items[keyId] = {
        text: clean ? text : "",
        plainText: clean ? parsed!.plainText : "",
        puaCount: dec.puaCount || 0,
        ...companions(it),
        title: String(it.title || dec.title || ""),
        clean,
      };
    }
    const cleanCount = itemIds.filter((id) => items[id]?.clean).length;
    return { topCode, httpStatus: r.status, cleanCount, items };
  }

  async readChapter(bookId: string, itemId: string): Promise<DecodedChapter> {
    const checkRate = (status: number, code: unknown) => {
      if (status === 429 || status === 412 || Number(code) === 101003)
        throw new TomatoError("RATE_LIMITED", "Chapter upstream throttled", {
          httpStatus: status,
          upstreamCode: Number(code) === 101003 ? 101003 : undefined,
          trace,
        });
    };
    const trace: string[] = [];
    const failures: string[] = [];

    // 1. API-104 DH channel (zero Cookie)
    try {
      const dev = await this.device("maicy");
      const dh = buildDhRequest(itemId, dev);
      const u = new URL(dh.url);
      const r = await this.run(
        {
          apiId: "API-104",
          lane: "public",
          host: u.origin,
          path: u.pathname,
          sign: "none",
          device: dev,
          rawQuery: u.search.slice(1),
          headers: dh.headers,
          cookieMode: "none",
          timeoutMs: 20_000,
        },
        trace,
      );
      checkRate(r.status, r.code);
      const html = decryptDhResponse(r.status, r.headers, r.json, dh.priv);
      if (html) {
        const parsed = parseChapterHtml(html);
        if (parsed.valid)
          return {
            parsed,
            title: "",
            ...companions(asRecord(asRecord(r.json).data)),
            route: "104",
            upstreamVersion: "",
            trace,
          };
      }
      failures.push("API-104:EMPTY");
    } catch (e) {
      if (e instanceof TomatoError && e.code === "RATE_LIMITED") throw e;
      failures.push("API-104:ERR");
    }

    // 2. API-154 J3 full/v
    try {
      let dev = await this.device("j3");
      const call154 = (d: RuntimeDevice) =>
        this.run(
          {
            apiId: "API-154",
            lane: "public",
            host: H_SINF_A,
            path: "/reading/reader/full/v",
            sign: "j3",
            bag: "j3",
            deviceKind: "j3",
            device: d,
            query: {
              book_id: bookId,
              item_id: itemId,
              keyver: String(d.keyver || 0),
            },
            cookieMode: "none",
          },
          trace,
        );
      let r = await call154(dev);
      checkRate(r.status, r.code);
      const json = asRecord(r.json);
      let item = asRecord(json.data);
      let dec = decodeChapterItem(item, dev.keyBytes);
      const itemKeyver =
        json.key_version ?? json.keyver ?? item.key_version ?? item.keyver;
      if (
        itemKeyver !== undefined &&
        itemKeyver !== null &&
        String(itemKeyver) !== String(dev.keyver)
      ) {
        const refreshed = await this.refreshJ3Key(dev, trace);
        if (refreshed) {
          dev = refreshed;
          r = await call154(dev);
          checkRate(r.status, r.code);
          item = asRecord(asRecord(r.json).data);
          dec = decodeChapterItem(item, dev.keyBytes);
        }
      }
      if (dec.ok && dec.text) {
        const parsed = parseChapterHtml(dec.text);
        if (parsed.valid)
          return {
            parsed,
            title: String(dec.title || item.title || ""),
            ...companions(item),
            route: "154",
            upstreamVersion: String(item.version || ""),
            trace,
          };
      }
      failures.push("API-154:DECRYPT");
    } catch (e) {
      if (e instanceof TomatoError && e.code === "RATE_LIMITED") throw e;
      failures.push("API-154:ERR");
    }

    // 3. API-155 single item batch_full
    try {
      const b = await this.fetchBatch155(bookId, [itemId], trace);
      checkRate(b.httpStatus, b.topCode);
      const got = b.items[itemId];
      if (b.topCode === 0 && got?.clean && got.text) {
        return {
          parsed: parseChapterHtml(got.text),
          title: got.title,
          ...companions(got),
          route: "155",
          upstreamVersion: "",
          trace,
        };
      }
      failures.push(`API-155:${b.topCode}`);
    } catch (e) {
      if (e instanceof TomatoError && e.code === "RATE_LIMITED") throw e;
      failures.push("API-155:ERR");
    }

    // 4. API-156 CM full/mget
    try {
      const dev = await this.device("maicy");
      const cm = buildCmRequest(bookId, [itemId], dev);
      const u = new URL(cm.url);
      const r = await this.run(
        {
          apiId: "API-156",
          lane: "public",
          host: u.origin,
          path: u.pathname,
          sign: "none",
          device: dev,
          rawQuery: u.search.slice(1),
          method: "POST",
          bodyB64: b64encode(cm.bodyBytes),
          headers: cm.headers,
          cookieMode: "none",
          timeoutMs: 20_000,
        },
        trace,
      );
      checkRate(r.status, r.code);
      const map = decryptCmResponse(r.json, cm.priv);
      const got = map[itemId];
      if (got?.ok && got.text) {
        const parsed = parseChapterHtml(got.text);
        if (parsed.valid)
          return {
            parsed,
            title: String(got.title || ""),
            route: "156",
            upstreamVersion: "",
            trace,
          };
      }
      failures.push("API-156:DECRYPT");
    } catch (e) {
      if (e instanceof TomatoError && e.code === "RATE_LIMITED") throw e;
      failures.push("API-156:ERR");
    }

    throw new TomatoError(
      "NOT_FOUND",
      "Chapter body is unavailable across all read channels",
      { trace, retryable: true },
    );
  }

  async communityRead(
    kind: string,
    args: JsonRecord,
    trace: string[] = [],
  ): Promise<{ json: JsonRecord; trace: string[]; fallbackUsed?: boolean }> {
    const lim = String(args.limit ?? 20);
    const off = String(args.offset ?? 0);
    const rawCursor = args.cursor ? String(args.cursor) : "";
    const sortNum = args.sort === "latest" ? 3 : 1;
    const unsignedGet = async (
      apiId: string,
      path: string,
      query: Record<string, unknown>,
    ) => {
      const uDev = await this.device("maicy");
      return this.run(
        {
          apiId,
          lane: "public",
          host: H_SSDK,
          path,
          sign: "none",
          bag: "raw",
          device: uDev,
          queryOrder: "urlsearch",
          query: {
            ...query,
            aid: "1967",
            device_id: uDev.device_id,
          },
          cookieMode: "none",
        },
        trace,
      );
    };

    switch (kind) {
      case "topic":
      case "topic_comments":
      case "praise_status":
      case "praise_list": {
        const [apiId, path, query] = (
          {
            topic: [
              "API-176",
              "topic/content/v1/",
              { topic_id: args.topic_id, book_id: "11111" },
            ],
            topic_comments: [
              "API-177",
              "novel_comment/topic/v1/",
              {
                topic_id: args.topic_id,
                book_id: "11111",
                service_id: 6,
                source: "bookstore",
                has_book: "true",
                count: lim,
                offset: off,
                sort: args.sort === "latest" ? "create_time" : "smart_hot",
              },
            ],
            praise_status: [
              "API-178",
              "praise/status/v/",
              { book_id: args.book_id },
            ],
            praise_list: [
              "API-179",
              "praise/list/v/",
              { book_id: args.book_id },
            ],
          } as const
        )[kind];
        const r = await this.run(
          {
            apiId,
            lane: "public",
            host: H_SINF_B,
            path: "/reading/ugc/" + path,
            sign: "maicy",
            bag: "reading724",
            cookieMode: "none",
            query,
          },
          trace,
        );
        if (r.status !== 200 || String(r.code) !== "0")
          throw new TomatoError("REQUEST_FAILED", "社区读取失败", { trace });
        return { json: asRecord(r.json), trace };
      }
      case "book_reviews": {
        const bodyObj = {
          business_param: {
            book_id: args.book_id,
            comment_sort_debug: false,
            end_offset_time: 0,
            fold_type: 1,
            item_count: 0,
            item_version: "",
            max_item_count: 0,
            need_danmaku_occlusion_face_data: false,
            para_index: 0,
            playlet_item_duration: 0,
            read_item_count: 0,
            req_type: 0,
            start_offset_time: 0,
            need_count: true,
          },
          comment_source: 1,
          comment_type: 2,
          count: args.limit ?? 20,
          group_id: args.book_id,
          group_type: 1,
          server_channel: 7,
          sort: sortNum,
          ...(rawCursor ? { cursor: rawCursor } : {}),
        };
        const r = await this.run(
          {
            apiId: "API-105",
            lane: "public",
            method: "POST",
            host: H_SINF_B,
            path: `/novel/commentapi/comment/list/${args.book_id}/v1`,
            sign: "maicy",
            bag: "reading724",
            bodyObj,
          },
          trace,
        );
        if (r.code === 110001 || r.code === "110001") {
          const fb = await this.run(
            {
              apiId: "API-106",
              lane: "public",
              host: H_SINF_A,
              path: "/reading/ugc/novel_comment/book/v2/",
              sign: "maicy",
              bag: "reading724",
              query: {
                book_id: args.book_id,
                count: lim,
                offset: off,
                sort: String(sortNum),
              },
            },
            trace,
          );
          return { json: asRecord(fb.json), trace, fallbackUsed: true };
        }
        return { json: asRecord(r.json), trace };
      }
      case "comment_detail": {
        const r = await this.run(
          {
            apiId: "API-163",
            lane: "public",
            host: H_SINF_B,
            path: "/reading/ugc/novel_comment/book_detail/v/",
            sign: "maicy",
            bag: "reading724",
            query: {
              book_id: args.book_id,
              comment_id: args.comment_id,
              count: lim,
              offset: off,
              service_id: String(args.service_id ?? 2),
            },
          },
          trace,
        );
        return { json: asRecord(r.json), trace };
      }
      case "chapter_comments": {
        const r = await unsignedGet(
          "API-109",
          "/reading/ugc/novel_comment/item/v2/",
          {
            book_id: args.book_id,
            item_id: args.item_id,
            offset: off,
            count: lim,
            sort: String(sortNum),
            need_reply: "0",
          },
        );
        return { json: asRecord(r.json), trace };
      }
      case "para_counts": {
        const r = await this.run(
          {
            apiId: "API-110",
            lane: "public",
            method: "POST",
            host: H_SINF_B,
            path: `/novel/commentapi/idea/list/${args.item_id}/v1/`,
            sign: "maicy",
            bag: "reading724",
            bodyObj: {
              comment_source: 3,
              compliance_status: 0,
              item_id: args.item_id,
              item_version: args.item_version ?? "",
              server_channel: 7,
            },
          },
          trace,
        );
        return { json: asRecord(r.json), trace };
      }
      case "para_comments": {
        const bodyObj = {
          business_param: {
            book_id: args.book_id,
            item_version: args.item_version ?? "",
            para_index: Number(args.para_index ?? 0),
            fold_type: 1,
            need_count: true,
            comment_sort_debug: false,
            end_offset_time: 0,
            item_count: 0,
            max_item_count: 0,
            need_danmaku_occlusion_face_data: false,
            playlet_item_duration: 0,
            read_item_count: 0,
            req_type: 0,
            start_offset_time: 0,
          },
          comment_source: 2,
          comment_type: 1,
          count: args.limit ?? 20,
          group_id: args.item_id,
          group_type: 15,
          server_channel: 38,
          sort: sortNum,
          ...(rawCursor ? { cursor: rawCursor } : {}),
        };
        const r = await this.run(
          {
            apiId: "API-111",
            lane: "public",
            method: "POST",
            host: H_SINF_B,
            path: `/novel/commentapi/comment/list/${args.item_id}/v1`,
            sign: "maicy",
            bag: "reading724",
            bodyObj,
          },
          trace,
        );
        if (r.code === 110001 || r.code === "110001") {
          const fb = await this.run(
            {
              apiId: "API-159",
              lane: "public",
              host: H_SINF_B,
              path: "/reading/ugc/idea/comment_list/v/",
              sign: "maicy",
              bag: "reading724",
              query: {
                book_id: args.book_id,
                item_id: args.item_id,
                para_index: String(args.para_index ?? 0),
                item_version: args.item_version ?? "",
                count: lim,
                offset: off,
                sort: String(sortNum),
              },
            },
            trace,
          );
          return { json: asRecord(fb.json), trace, fallbackUsed: true };
        }
        return { json: asRecord(r.json), trace };
      }
      case "bullet_comments": {
        const path = "/reading/ugc/item/bullet/comment/v:version/";
        const r = await this.run(
          {
            apiId: "API-112",
            lane: "public",
            host: H_SINF_B,
            path,
            sign: "maicy",
            bag: "reading724",
            query: { item_id: args.item_id, offset: off, count: lim },
          },
          trace,
        );
        if (r.status === 200 && Number(r.code) === 0)
          return { json: asRecord(r.json), trace };
        const fb = await unsignedGet("API-112", path, {
          item_id: args.item_id,
          offset: off,
          count: lim,
        });
        return { json: asRecord(fb.json), trace, fallbackUsed: true };
      }
      case "replies": {
        const space = args.reply_space ?? "book";
        const tuple =
          space === "paragraph"
            ? {
                comment_source: 503,
                comment_type: 1,
                group_type: 1,
                server_channel: 38,
              }
            : space === "chapter"
              ? {
                  comment_source: 501,
                  comment_type: 3,
                  group_type: 1,
                  server_channel: 7,
                }
              : space === "sub_reply"
                ? {
                    comment_source: 1002,
                    comment_type: 2,
                    group_type: 1,
                    server_channel: 7,
                  }
                : {
                    comment_source: 501,
                    comment_type: 2,
                    group_type: 1,
                    server_channel: 7,
                  };
        const r = await this.run(
          {
            apiId: "API-113",
            lane: "public",
            method: "POST",
            host: H_SINF_B,
            path: `/novel/commentapi/reply/list/${args.comment_id}/v1/`,
            sign: "maicy",
            bag: "reading724",
            bodyObj: {
              business_param: {
                book_id: args.book_id,
                need_count: true,
                ...(args.ref_reply_id
                  ? { ref_reply_id: args.ref_reply_id }
                  : {}),
              },
              comment_id: args.comment_id,
              count: args.limit ?? 20,
              group_id: args.book_id ?? args.comment_id,
              ...(rawCursor ? { cursor: rawCursor } : {}),
              ...(space === "sub_reply" && args.ref_reply_id
                ? { ref_reply_id: args.ref_reply_id }
                : {}),
              ...tuple,
            },
          },
          trace,
        );
        return { json: asRecord(r.json), trace };
      }
      case "highlights": {
        const r = await unsignedGet(
          "API-114",
          "/reading/reader/book/highlight/v:version/",
          {
            book_id: args.book_id,
          },
        );
        return { json: asRecord(r.json), trace };
      }
      case "excerpts": {
        const r = await this.run(
          {
            apiId: "API-115",
            lane: "public",
            host: H_SINF_B,
            path: "/reading/bookapi/excerpt/list/v",
            sign: "maicy",
            bag: "reading724",
            query: { book_id: args.book_id, limit: lim, offset: off },
          },
          trace,
        );
        const json = asRecord(r.json);
        const data = asRecord(json.data);
        const exList = data.excerpt_data ?? data.list;
        // API-115 returns an empty excerpt_data shell on CF overseas egress; API-114 serves CF normally.
        if (
          json.code === 0 &&
          (!Array.isArray(exList) || exList.length === 0)
        ) {
          const fb = await unsignedGet(
            "API-114",
            "/reading/reader/book/highlight/v:version/",
            { book_id: args.book_id },
          );
          const fallback = asRecord(fb.json);
          const hi = asArray(asRecord(fallback.data).highlight_items);
          if (fallback.code === 0 && hi.length > 0) {
            return { json: fallback, trace, fallbackUsed: true };
          }
        }
        return { json, trace };
      }
      case "circle_topics": {
        const r = await this.run(
          {
            apiId: "API-116",
            lane: "public",
            host: H_SINF_B,
            path: "/reading/ugc/book/circle/topic/v:version/",
            sign: "maicy",
            bag: "reading724",
            query: {
              book_id: args.book_id,
              offset: off,
              count: lim,
            },
          },
          trace,
        );
        return { json: asRecord(r.json), trace };
      }
      case "circle_comments": {
        const path = "/reading/ugc/book/circle/comment/v:version/";
        const r = await this.run(
          {
            apiId: "API-117",
            lane: "public",
            host: H_SINF_B,
            path,
            sign: "maicy",
            bag: "reading724",
            query: { book_id: args.book_id, offset: off, count: lim },
          },
          trace,
        );
        if (r.status === 200 && Number(r.code) === 0)
          return { json: asRecord(r.json), trace };
        const fb = await unsignedGet("API-117", path, {
          book_id: args.book_id,
          offset: off,
          count: lim,
        });
        return { json: asRecord(fb.json), trace, fallbackUsed: true };
      }
      case "circle_forum":
      default: {
        const r = await this.run(
          {
            apiId: "API-118",
            lane: "public",
            method: "POST",
            host: H_SINF_B,
            path: "/reading/ugc/item/mix_data/get/v",
            sign: "maicy",
            bag: "reading724",
            query: { resolution: "1280*2772" },
            bodyObj: {
              author_user_id: String(args.author_user_id ?? "0"),
              book_id: args.book_id,
              count: 0,
              include_other_item_data: false,
              item_id: args.item_id,
              should_not_impr: false,
              source_type: 38,
            },
          },
          trace,
        );
        return { json: asRecord(r.json), trace };
      }
    }
  }
}

function normalizeToc(list: readonly unknown[]): NormalizedTocItem[] {
  return list
    .map(asRecord)
    .map((it, idx) => ({
      item_id: String(it.item_id ?? it.id ?? ""),
      title: String(it.title || it.item_title || ""),
      order: Number.isFinite(Number(it.order ?? it.index))
        ? Number(it.order ?? it.index)
        : idx,
      volume_name: String(it.volume_name || ""),
      version: String(
        it.version ||
          it.content_md5 ||
          `fallback-${idx}-${String(it.title || "").length}`,
      ),
      ...(it.word_number !== undefined || it.chapter_word_number !== undefined
        ? { word_count: Number(it.word_number ?? it.chapter_word_number) }
        : {}),
      ...(it.content_md5 ? { content_md5: String(it.content_md5) } : {}),
    }))
    .map((x, i) => ({ ...x, order: x.order >= 0 ? x.order : i }));
}
