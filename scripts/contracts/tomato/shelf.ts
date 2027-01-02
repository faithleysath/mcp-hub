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
  card,
  web,
  write,
} from "./primitives";
const shelf = domain("shelf", "user");
const history = {
  offset: dec,
  book_type: lit("0"),
  is_first_load: z.enum(["true", "false"]),
  full_field: lit("true"),
};
const row = card.extend({
  item_id: id.optional(),
  read_timestamp_ms: n.optional(),
});
const bookRef = o({ book_id: id, book_name: str.optional() });
const change = { ...book, book_type: lit(0), modify_time: n };
const receipt = { ...write, host: web, receipt: true };
const zeroDevice = { ...receipt, reason: "zero_device_placeholder" } as const;
const shelfBook = o({
  book_id: id,
  serial_count: z.union([z.int(), str]).nullish(),
});
export const shelfSpecs = [
  shelf(
    "API-123",
    "/reading/bookapi/bookshelf/list/v1/",
    o({ server_time: lit("0"), count: lit("5000") }),
    null,
    {
      wire: o({
        code: lit(0),
        data: o({
          book_shelf_info_all: list(
            shelfBook.extend({ group_name: str.nullish() }),
          ),
        }),
      }),
      envelope: o({ code: z.int() }),
      quirks: ["TQ-04"],
      reason: "wire_drift",
    },
  ),
  shelf(
    "API-126",
    "/reading/distribution/bookshelf_folder/list/v1/",
    o({
      offset: n,
      count: lit(50),
      preview_items_limit: lit(50),
      has_detail: lit(true),
    }),
    z.union([
      o({
        folder_list: list(
          o({
            folder_id: id,
            folder_name: str.optional(),
            book_count: n.optional(),
          }),
        ),
      }),
      o({ folder_count: lit(0), folder_list: z.never().optional() }),
    ]),
    { post: true },
  ),
  shelf(
    "API-127",
    "/reading/distribution/bookshelf_folder/detail/v1/",
    o({ folder_id: id, offset: n, limit: lit(50), has_detail: lit(true) }),
    o({ book_list: list(bookRef) }),
    { post: true, reason: "requires_target" },
  ),
  shelf(
    "API-128",
    "/reading/bookapi/bookshelf/topping/get/v1/",
    o({ min_data_version: lit("0") }),
    z.union([
      o({ topping_list: list(o({ book_id: id })) }),
      o({ data_version: lit(0), topping_list: list(card).optional() }),
    ]),
  ),
  shelf(
    "API-129",
    "/reading/bookapi/bookshelf/tab/v1/",
    o({ session_data: lit("") }),
    o({
      tab_list: list(
        z.union([
          o({ tab_type: n, name: text }),
          o({ tab_type: n, tab_name: text }),
        ]),
      ),
    }),
  ),
  shelf(
    "API-130",
    "/api/bookshelf/multidetail",
    o({
      books: list(o({ ...book, item_id: dec }))
        .min(1)
        .max(20),
    }),
    o({
      detail_list: list(
        shelfBook.extend({
          book_name: str.nullish(),
          author_name: str.nullish(),
          author: str.nullish(),
          abstract: str.nullish(),
        }),
      ),
    }),
    { host: web, post: true, quirks: ["TQ-04"], reason: "requires_target" },
  ),
  shelf(
    "API-133",
    "/reading/bookapi/read_history/list/v1/",
    o({ ...history, limit: dec.regex(/^[1-9]\d*$/) }),
    o({ data_list: list(row) }),
  ),
  shelf(
    "API-133",
    "/reading/bookapi/read_history/list/v:version/",
    o({ ...history, limit: lit("0"), iid: lit("0") }),
    o({ data_list: list(row) }),
    { host: web, reason: "fallback_not_taken" },
  ),
  shelf(
    "API-134",
    "/reading/bookapi/bookshelf/add/v:version/",
    o({
      identify_data: list(o({ ...change, asterisked: lit(false) })).min(1),
      add_book_source: lit(0),
    }),
    null,
    zeroDevice,
  ),
  shelf(
    "API-135",
    "/reading/bookapi/bookshelf/delete/v:version/",
    o({ identify_data: list(o({ ...change, remove_type: lit(1) })).min(1) }),
    null,
    zeroDevice,
  ),
  shelf(
    "API-136",
    "/reading/bookapi/bookshelf/update/v:version/",
    o({
      book_data: list(
        o({ ...change, group_name: str, group_id: dec.optional() }),
      ).min(1),
    }),
    null,
    receipt,
  ),
  shelf(
    "API-170",
    "/reading/bookapi/chase_book/list/v1/",
    o({ aid: lit("1967") }),
    o({ data_list: list(card).nullable() }),
  ),
  shelf(
    "API-171",
    "/reading/bookapi/chase_book/update/v1/",
    o({
      update_datas: list(o({ ...book, is_add: bool, book_type: lit(0) })).min(
        1,
      ),
    }),
    o({ fail_bookids: list(id).max(0).nullable() }),
    { ...write, scenario: "confirmed" },
  ),
  shelf(
    "API-180",
    "/reading/user/subscribe/list/v1/",
    o({ offset: dec, limit: dec, tab_type: dec.optional() }),
    o({ subscribe_items: list(o({ book_info: card })) }),
  ),
  shelf(
    "API-181",
    "/reading/bookapi/bookshelf/panel_info/v1/",
    o({ book_list: list(o({ book_id: id, book_type: lit(0) })).min(1) }),
    list(bookRef),
    { post: true },
  ),
];
