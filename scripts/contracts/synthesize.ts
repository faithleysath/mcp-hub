import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";
import { unsafe } from "./hygiene";
import type { Variant } from "./registry";

// Unknown keys may themselves be user data. Only project known field names.
const fields = new Set(
  `childrenTags tagId radio radioId program programs programId commentId beReplied showFloorComment replyCount mvid excerpt_data highlight_items topic_id post_id mixed_data post_data cell_view cell_data folder_id data_list book_shelf_info shelf_list group_list hasNext server_time next_cursor cursor specialType peopleCanSeeMyPlayRecord nowPlayCount nextPlayCount nowLoginCount nextLoginCount artistCount albumCount djRadioCount mvCount createDjRadioCount programCount associator redplus musicPackage expireTime follow recordList playCount playTime score resourceType resourceId noticeCount newProgramCount commentCount newMsgCount djRadioCount artistSubCount paidCount songId fileSize fileName songName simpleSong addTime album artistId publishTime trackNumber picId duration dt fee copyright mv playTime createTime subscribedCount shareCount trackUpdateTime trackNumberUpdateTime tracksUpdateTime cloudTrackCount title keyword word showKeyword realkeyword searchWord hots albums tags cat categories toplist videos categoryList programs updateFrequency rank list listId commentCount lrc tlyric klyric yrc lyric transliteration nickname gender birthday province city signature eventCount followeds follows playlistBeSubscribedCount listenSongs userPoint userType createDays createTime backgroundImgId code code_i32 reason message msg data result list items more hasMore has_more next_offset offset total count totalCount size id name type title status version time timestamp createTime updateTime create_time modify_time book_id book_name item_id item_title author author_name author_id abstract summary serial_count group_name item_data_list item_list item_data_list_md5 toc_md5 item_summary summary_item_data content book_shelf_info_all detail_list book_info book_list books book_data book_type category_name category_id category_list category_data search_id search_tabs search_result search_result_type search_book_data search_data suggest_words word words keywords keyword tab_list cell_list rank_list user_id user_name user_info read_count read_time read_progress progress read_history_list history_list folder_list chase_book_list chase_book_info_all personal_bookmark_data bookmark_data bookmark_form_type bookmark_id bookmark_type item_version is_public notes para_content line_pos position_info_v2 del_count start_para_index end_para_index start_word_pos end_word_pos comment_id comment_list comments comment_data comment_count chapter_id chapters paragraphs list_data read_item_list book_ids book_infos notifications message_list playlist playlists song songs trackIds tracks trackCount songId songInfo recommended recommendedSongs at creator userId userName nickname account profile level subCount subPlaylistCount createdPlaylistCount vipType vipLevel redVipLevel privacy description tags subscribed subscribedCount playCount privileges privilege artist artists album albums ar al djRadios programs mvs follows followeds events records weekData allData resource resources record songCount userPoint cloudCount newCount notice comment forward privateMsg lasttime updateTime body success ids likedIds likedIdsMap dataList hotSongs hotAlbums hotArtists hots resultCount songList track playlistCount subcount hotComments totalSize maxSize countList`.split(
    /\s+/,
  ),
);
export const knownField = (key: PropertyKey) =>
  typeof key === "string" && fields.has(key) ? key : "[]";
export type Shape =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | { items: Shape[] }
  | { fields: Record<string, Shape>; omitted: boolean };
export function observeShape(raw: unknown, depth = 0): Shape {
  if (depth > 24) throw Error("shape depth");
  if (raw === null) return "null";
  if (typeof raw === "string") return "string";
  if (typeof raw === "number") return "number";
  if (typeof raw === "boolean") return "boolean";
  if (Array.isArray(raw))
    return { items: raw.slice(0, 2).map((v) => observeShape(v, depth + 1)) };
  if (!raw || typeof raw !== "object") throw Error("shape type");
  const rows: Record<string, Shape> = {};
  let omitted = false;
  let representative: string | undefined;
  for (const [k, v] of Object.entries(raw)) {
    if (fields.has(k)) rows[k] = observeShape(v, depth + 1);
    else if (/^\d{1,24}$/.test(k)) {
      const candidate = JSON.stringify(observeShape(v, depth + 1));
      if (representative === undefined || candidate < representative)
        representative = candidate;
    } else omitted = true;
  }
  if (representative !== undefined) rows.$decimal = JSON.parse(representative);
  return {
    fields: Object.fromEntries(
      Object.keys(rows)
        .sort()
        .map((k) => [k, rows[k]!]),
    ),
    omitted,
  };
}
const big = "9007199254740993";
// Offline declarations are trusted field lists. Never pass captured objects to this path.
export function declaredExample(
  schema: z.ZodType,
  empty = false,
): Record<string, unknown> {
  function sample(node: z.core.JSONSchema.JSONSchema, key: string): unknown {
    if (node.anyOf) return sample(node.anyOf[0]!, key);
    if ("const" in node) return node.const;
    if (node.enum) return node.enum[0];
    if (node.type === "object")
      return Object.fromEntries(
        Object.entries(node.properties ?? {})
          .filter(([k]) => node.required?.includes(k))
          .map(([k, v]) => [k, sample(v as z.core.JSONSchema.JSONSchema, k)]),
      );
    if (node.type === "array")
      return node.maxItems === 0 || (empty && !node.minItems)
        ? []
        : [sample(node.items as z.core.JSONSchema.JSONSchema, key)];
    if (node.type === "boolean") return false;
    if (node.type === "integer" || node.type === "number")
      return key === "read_timestamp_ms" || key === "modify_time"
        ? 1700000000000
        : key === "create_time"
          ? 1700000000
          : Math.max(node.minimum ?? 0, 1);
    if (node.type === "string") {
      if (key === "location") return "/page/" + big;
      if (key === "create_time") return "1700000000";
      if (/(_id|_ids|Id|userid)$/.test(key)) return big;
      if (node.pattern || key === "limit") return "1";
      if (/title|name/.test(key)) return "合成标题";
      return "合成内容";
    }
    throw Error("Unsupported static member " + key);
  }
  return sample(z.toJSONSchema(schema, { io: "input" }), "") as Record<
    string,
    unknown
  >;
}
export function synthesizeDeclared(
  v: Variant,
): Record<string, Record<string, unknown>> {
  if (!v.wire || !v.request || !v.envelope) throw Error("Incomplete " + v.id);
  const full = declaredExample(v.wire),
    empty = declaredExample(v.wire, true);
  const http = "status" in full;
  const rejected = http
    ? { status: 403 }
    : { code: v.lane === "user" ? 103006 : 110001 };
  const invalid = {
    ...full,
    [Object.keys(full).find((k) => k !== "code" && k !== "status") ?? "code"]:
      null,
  };
  const rows = {
    ...(v.scenario ? { [v.scenario]: full } : { full }),
    ...(v.id === "API-147"
      ? Object.fromEntries(
          ["confirmed", "new", "scanned", "expired"].map((status) => [
            status,
            { code: 0, data: { status } },
          ]),
        )
      : {}),
    ...(JSON.stringify(full) === JSON.stringify(empty) ? {} : { empty }),
    rejected,
    invalid,
  };
  const raw = JSON.stringify(rows);
  if (
    unsafe(raw) ||
    /https?:\/\//i.test(raw) ||
    !v.wire.safeParse(full).success ||
    !v.wire.safeParse(empty).success ||
    v.wire.safeParse(invalid).success ||
    !v.envelope.safeParse(rejected).success
  )
    throw Error("Invalid declared examples " + v.id);
  return rows;
}
function generate(s: Shape, k: string, empty: boolean, index = 0): unknown {
  if (s === "null") return null;
  if (s === "boolean") return false;
  if (s === "number" || s === "string") {
    const value = /([iI]d|_id)$/.test(k)
      ? s === "number"
        ? index + 1
        : index
          ? "1"
          : big
      : /Time$|timestamp/.test(k)
        ? 1700000000000
        : /_time$/.test(k)
          ? 1700000000
          : s === "number"
            ? 1
            : /title|name/i.test(k)
              ? "合成标题"
              : "合成内容";
    return s === "string" ? String(value) : value;
  }
  if (typeof s !== "object" || !s) throw Error("shape invalid");
  if ("items" in s)
    return empty
      ? []
      : s.items.slice(0, 2).map((v, i) => generate(v, k, false, i));
  if (empty && "$decimal" in s.fields) return [];
  return Object.fromEntries(
    Object.entries(s.fields).map(([name, v]) => {
      if (!fields.has(name) && name !== "$decimal") throw Error("shape key");
      return [
        name === "$decimal" ? big : name,
        name === "trackCount" &&
        typeof s.fields.trackIds === "object" &&
        "items" in s.fields.trackIds
          ? empty
            ? 0
            : s.fields.trackIds.items.length
          : generate(v, name, empty, index),
      ];
    }),
  );
}
export function synthesize(shape: Shape, v: Variant) {
  if (
    !v.wire ||
    typeof shape !== "object" ||
    !("fields" in shape) ||
    !["string", "number"].includes(String(shape.fields.code))
  )
    throw Error("Missing success contract");
  const code = v.service === "tomato" ? 0 : 200;
  const row = (empty: boolean) => ({
    ...(generate(shape, "", empty) as object),
    code: shape.fields.code === "string" ? String(code) : code,
  });
  const rows = [
    row(false),
    row(true),
    { code: v.service === "tomato" ? 103006 : 301 },
    { code: null },
  ];
  const json = JSON.stringify(rows);
  if (
    Buffer.byteLength(json) > 65536 ||
    unsafe(json) ||
    /https?:\/\//i.test(json)
  )
    throw Error("Fixture hygiene");
  const wire = v.wire;
  const ajv = new Ajv2020({ strict: false });
  const validate = ajv.compile(z.toJSONSchema(wire, { io: "input" }));
  const envelope = v.envelope ?? z.looseObject({ code: z.int() });
  if (
    !envelope.safeParse(rows[2]).success ||
    !ajv.compile(z.toJSONSchema(envelope, { io: "input" }))(rows[2]) ||
    rows.some((r, i) => {
      const success = i < 2;
      return wire.safeParse(r).success !== success || validate(r) !== success;
    })
  )
    throw Error("Fixture validation");
  // Unrelated lists (e.g. playlist tags) are not evidence of a result member.
  const props = (s: Shape | undefined): Record<string, Shape> =>
    typeof s === "object" && "fields" in s ? s.fields : {};
  const root = shape.fields,
    data = props(root.data);
  const members =
    v.id === "playlist" || v.id === "privatePlaylist"
      ? props(root.playlist).trackIds
      : v.id === "tracks"
        ? root.songs
        : v.id === "API-092"
          ? (data.summary_item_data ?? root.data)
          : v.id === "API-123"
            ? data.book_shelf_info_all
            : v.id === "API-130"
              ? data.detail_list
              : v.id === "API-089" || v.id === "API-157"
                ? (data.item_list ?? data.item_data_list)
                : v.id === "intelligence"
                  ? (data.list ?? data.songs ?? root.data)
                  : undefined;
  if (
    (members !== undefined &&
      !(
        typeof members === "object" &&
        ("items" in members
          ? members.items.length > 0
          : "$decimal" in members.fields)
      )) ||
    JSON.stringify(rows[0]) === JSON.stringify(rows[1])
  )
    throw Error("No full member evidence");
  return json;
}
