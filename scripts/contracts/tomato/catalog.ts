import { z } from "zod";
import {
  domain,
  o,
  list,
  lit,
  str,
  text,
  n,
  bool,
  dec,
  id,
  book,
  item,
  page,
  limit,
  card,
  A,
  C,
  sdk,
} from "./primitives";
const get = domain("catalog");
const searchCell = z.union([
  o({ book_data: z.union([list(card).min(1), card]) }),
  card.extend({ book_data: z.never().optional() }),
]);
const searchTabs = list(
  z.union([
    o({ tab_type: n, data: list(searchCell).nullable() }),
    o({ tab_type: n, data: z.never().optional() }),
  ]),
);
const mall = (personal: boolean) =>
  domain("catalog", personal ? "user" : "public")(
    personal ? "API-082" : "API-081",
    "/reading/bookapi/bookmall/tab/v",
    o({ tab_type: dec, client_req_type: lit("1"), offset: dec }),
    o({
      tab_item: list(
        o({
          tab_type: n,
          title: text,
          cell_data: list(
            z.union([
              o({ cell_id: id, cell_name: text }),
              o({ cell_id: id, title: text }),
            ]),
          ).optional(),
        }),
      ),
    }),
    personal ? { reason: "recommendation" } : {},
  );
export const catalog = [
  get(
    "API-070",
    "/reading/bookapi/search/tab/v",
    o({ query: text, tab_type: dec, ...page }),
    null,
    {
      wire: z.union([
        o({
          code: lit(0),
          search_tabs: searchTabs,
        }),
        o({
          code: lit(0),
          data: list(searchCell),
          search_tabs: z.never().optional(),
        }),
      ]),
      quirks: ["TQ-02"],
    },
  ),
  get(
    "API-071",
    "/reading/bookapi/search/suggest/v",
    o({ q: str }),
    o({ query_result: list(z.union([o({ query: text }), text])) }),
  ),
  get(
    "API-072",
    "/reading/bookapi/search/rank_list/v:version/",
    o({ show_type: lit("472") }),
    list(o({ search_tag_data: list(o({ tag_title: text })) })),
    { host: C },
  ),
  get(
    "API-073",
    "/reading/bookapi/search/cue/v",
    o({ cue_type: lit("0"), bookstore_tab: lit("2") }),
    null,
    {
      root: {
        data: o({ text, book_id: id.optional() }).optional(),
        data_v1: list(o({ text, book_id: id.optional() })),
      },
    },
  ),
  get(
    "API-077",
    "/reading/bookapi/new_category/front/v",
    o({ category_tab: z.enum(["1", "2"]), need_hot: lit("0") }),
    z.union([
      o({ down_category: list(o({ category_id: id, category_name: text })) }),
      o({
        category_tab_data: o({
          cell_data: list(o({ cell_name: str })),
          tab_name: str,
        }),
      }),
    ]),
  ),
  get(
    "API-079",
    "/reading/bookapi/new_category/landing/v/",
    o({
      offset: dec,
      category_id: dec,
      selected_items: str.optional(),
      sort_by: dec.optional(),
    }),
    z.union([o({ book_info: list(card) }), o({ book_list: list(card) })]),
  ),
  mall(false),
  mall(true),
  get(
    "API-085",
    "/reading/bookapi/bookmall/cell/change/v1/",
    o({ cell_id: dec, algo_type: dec, tab_type: dec, ...limit }),
    o({
      cell_view: o({
        cell_data: list(
          z.union([
            o({ cell_id: id, cell_name: str, book_data: list(card) }),
            card,
          ]),
        ),
      }),
    }),
  ),
  get(
    "API-086",
    "/reading/ugc/feed/cell_data/v",
    o({ offset: dec, tab_type_new: lit("8"), aid: lit("1967") }),
    o({
      cell_view: o({
        cell_data: list(
          o({
            mixed_data: o({
              post_data: o({
                post_id: dec,
                book_id: str,
                title: str,
                content: str,
                create_time: n,
                user_info: o({ user_id: str, user_name: str }),
              }),
            }),
          }),
        ),
      }),
      has_more: bool,
      next_offset: n,
    }),
    { host: A, variant: "feed", quirks: ["TQ-09"] },
  ),
  get(
    "API-087",
    "/novel/articleapi/character/list/v1/",
    o({ query: text, limit: dec, aid: lit("1967") }),
    o({
      character_groups: list(
        o({
          book_id: id,
          characters: list(
            o({ user_info: o({ base_info: o({ user_name: text }) }) }),
          ),
        }),
      ),
    }),
    { host: sdk, post: true, reason: "requires_target" },
  ),
  get(
    "API-088",
    "/reading/bookapi/detail/v",
    o(book),
    o({
      book_name: text,
      book_id: id.optional(),
      author: str.optional(),
      abstract: str.optional(),
    }),
  ),
  get(
    "API-094",
    "/reading/reader/recommend/book/",
    o({ bookId: dec, book_num: lit("20") }),
    list(card),
    { host: sdk, reason: "recommendation" },
  ),
  get(
    "API-096",
    "/reading/user/basic_info/get/v",
    o({ user_id: text }),
    o({
      user_id: id,
      user_name: text,
      author_book_info: list(card).optional(),
    }),
    { reason: "requires_target" },
  ),
  get(
    "API-097",
    "/reading/ugc/person/bookshelf/v",
    o({ user_id: text, tab_name: str, offset: id, count: id }),
    o({ items: list(card), has_more: bool }),
    { reason: "requires_target" },
  ),
  get(
    "API-098",
    "/reading/user/share/info/v",
    o({ group_id: dec, share_type: lit("0") }),
    o({ share_url: text, copy_link_text: str.optional() }),
    { reason: "requires_target" },
  ),
  get("API-099", "/reading/user/share/short_url/", o({ target: text }), text, {
    reason: "requires_target",
  }),
  get(
    "API-100",
    "/reading/ugc/urge_update/get/v:version/",
    o({ ...book, ...item, urge_type: lit("1") }),
    o({ total_cnt: n }),
    { host: sdk },
  ),
  get(
    "API-102",
    "/reading/ugc/postdata/detail/v",
    o({ post_id: dec, source_type: lit("16") }),
    o({ post_id: id, title: str, content: text, html_content: str.optional() }),
    { host: "https://api3-normal-sinfonlinea.fqnovel.com" },
  ),
  get("API-103", "/t/:slug", o({ slug: str.regex(/^[A-Za-z0-9_-]+$/) }), null, {
    host: "https://changdunovel.com",
    status: true,
    root: {
      status: z.int().min(300).max(399),
      location: str.regex(
        /^(?:[^?#]*\/page\/\d{6,24}(?:[/?#]|$)|[^#]*[?&]book_id=\d{6,24}(?:[&#]|$))/,
      ),
    },
    reason: "requires_target",
    quirks: ["TQ-10"],
  }),
  get(
    "API-160",
    "/api/novel/channel/homepage/search/search/v1/",
    o({ q: text, offset: dec }),
    list(card),
    {
      host: "https://api.fanqiesdk.com",
      variant: "fallback",
      reason: "fallback_not_taken",
      quirks: ["TQ-02"],
    },
  ),
];
