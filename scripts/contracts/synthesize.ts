import { Ajv2020 } from "ajv/dist/2020.js";
import { z } from "zod";
import { unsafe } from "./hygiene";
import type { Variant } from "./registry";

// Unknown keys may themselves be user data. Only project known field names.
const fields = new Set(
  `Common Content CreateTime MsgId User abstract add_shelf_time algo_type asterisked author author_book_info author_id author_name base_info book_count book_data book_id book_info book_infos book_list book_name book_num book_shelf_info book_shelf_info_all book_type bookmark_data bookmark_form_type bookmark_id bookmark_type books category_data category_id category_list category_name category_tab_config category_tab_data cell_abstract cell_data cell_id cell_id_str cell_list cell_name cell_view chapter_id chapter_title chapters character_groups characters chase_book_info_all chase_book_list childrenTags cloudCount cloudTrackCount code code_i32 comment commentCount comment_and_at_me_count comment_count comment_data comment_id comment_info comment_list comments common_list_info content content_md5 count countList cover createDays createTime create_time creation_status creator cursor data dataList data_list data_type data_v1 data_version del_count description detail_list djRadioCount djRadios down_category dt duration empty end_para_index end_word_pos episode eventCount events excerpt_data expireTime fail_bookids folder_count folder_id folder_list folder_name followeds follows forum_data forum_id forward full_field gender group_id group_list group_name hasMore hasNext has_more heat highlight_items highlight_paras history_list hotAlbums hotArtists hotComments hotSongs hot_value hots html_content id im_digg_count index is_delete is_empty is_finish is_hot is_public item_data_list item_data_list_md5 item_id item_infos item_list item_progress_list item_show_title item_summary item_title item_version items keyword keywords klyric last_operate_time lasttime level library likedIds likedIdsMap limit list listId list_data listenSongs lrc lyric maxSize message message_list messages mixed_data modify_time more msg msg_id musicPackage mv mvCount mvid mvs name newCount newMsgCount newProgramCount nextLoginCount nextPlayCount next_cursor next_offset nickname notes notice noticeCount notification_count notifications nowLoginCount nowPlayCount offset op_topic order p page_progress_rate para_content para_index paragraphs personal_bookmark_data picId playCount playTime playlist playlistBeSubscribedCount playlistCount playlists position_info_v2 post_data post_id praise_list praise_total_num privacy privateMsg privilege privileges profile program programCount programId programs progress progress_list province pure_content query query_result query_result_v2 radio radioId rank rank_algo_list rank_list rank_with_category_data read_count read_day read_history_list read_item_list read_progress read_time read_timestamp_ms realkeyword reason recommended recommendedSongs record recordList records redVipLevel redplus reply replyCount reply_id reply_info reply_list result resultCount search_book_data search_data search_high_light search_id search_result search_result_type search_tabs search_tag_data serial_count server_time shareCount shelf_list shelf_status shelf_version showFloorComment showKeyword signature simpleSong size song songCount songId songInfo songList songName songs sort specialType start_para_index start_word_pos status subCount subPlaylistCount sub_info_list subcount subscribe_items subscribed subscribedCount success suggest_words summary summary_item_data tab_item tab_list tab_name tab_type tabs tagId tag_attached tag_title tag_title_text tags text time timestamp title tlyric toc_md5 topic topic_list topic_title topping_list total totalCount totalSize total_cnt total_count total_read_time track trackCount trackIds trackNumber trackNumberUpdateTime trackUpdateTime tracks tracksUpdateTime transliteration type ugc_msg_content updateTime update_time userId userName userPoint userType user_id user_info user_name user_topic version videos vipLevel vipType volume_name weekData word word_num word_number words yrc account album albumCount albums allData ar al artist artistCount artistId artistSubCount artists associator at backgroundImgId beReplied birthday body city commentId copyright createDjRadioCount createdPlaylistCount fee fileName fileSize follow like playTime publishTime resource resourceId resourceType resources score searchWord search_type_id`.split(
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
    const t = Array.isArray(node.type)
      ? (node.type.find((x) => x !== "null") ?? "null")
      : node.type;
    if (t === "null") return null;
    if (t === "object")
      return Object.fromEntries(
        Object.entries(node.properties ?? {})
          .filter(([k]) => node.required?.includes(k))
          .map(([k, v]) => [k, sample(v as z.core.JSONSchema.JSONSchema, k)]),
      );
    if (t === "array")
      return node.maxItems === 0 || (empty && !node.minItems)
        ? []
        : [sample(node.items as z.core.JSONSchema.JSONSchema, key)];
    if (t === "boolean") return false;
    if (t === "integer" || t === "number")
      return key === "read_timestamp_ms" || key === "modify_time"
        ? 1700000000000
        : key === "create_time"
          ? 1700000000
          : Math.max(node.minimum ?? 0, 1);
    if (t === "string") {
      if (!node.pattern) {
        if (key === "c") return JSON.stringify([{ id: big }]);
        if (key === "tags")
          return JSON.stringify({ 地区: "全部", 类型: "全部", 排序: "上升最快" });
        if (
          key === "ids" ||
          key === "trackIds" ||
          key === "mvIds" ||
          key === "artistIds"
        )
          return JSON.stringify([big]);
        if (key === "extJson")
          return JSON.stringify({
            states: { playingResource: { current: big, scene: "songWiki" } },
          });
        if (key === "sceneParams") return JSON.stringify({ code: 2 });
      }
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
    : v.service === "netease"
      ? { code: 301 }
      : { code: v.lane === "user" ? 103006 : 110001 };
  const invalid = {
    ...full,
    [Object.keys(full).find((k) => k !== "code" && k !== "status") ?? "code"]:
      null,
  };
  const rows = {
    ...(v.id === "nosAlloc"
      ? {
          image: { code: 200, result: { objectKey: "合成内容", docId: big } },
          audio: { code: 200, result: { objectKey: "合成内容", resourceId: big } },
        }
      : v.id === "qrPoll"
        ? {
            expired: { code: 800 },
            waiting: { code: 801 },
            scanned: { code: 802 },
            confirmed: { code: 803 },
          }
        : v.scenario
          ? { [v.scenario]: full }
          : { full }),
    ...(v.id === "API-147"
      ? Object.fromEntries(
          ["confirmed", "new", "scanned", "expired"].map((status) => [
            status,
            { code: 0, data: { status } },
          ]),
        )
      : {}),
    ...(v.id === "qrPoll" ||
    v.id === "nosAlloc" ||
    JSON.stringify(full) === JSON.stringify(empty)
      ? {}
      : { empty }),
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
  const rows = {
    full: row(false),
    empty: row(true),
    rejected: { code: v.service === "tomato" ? 103006 : 301 },
    invalid: { code: null },
  };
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
    !envelope.safeParse(rows.rejected).success ||
    !ajv.compile(z.toJSONSchema(envelope, { io: "input" }))(rows.rejected) ||
    Object.entries(rows).some(([name, r]) => {
      const success = name === "full" || name === "empty";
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
    JSON.stringify(rows.full) === JSON.stringify(rows.empty)
  )
    throw Error("No full member evidence");
  return json;
}
