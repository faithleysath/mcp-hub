import { TomatoError, TomatoInputError } from "../errors";
import { type BaseEngine, H_SINF_B } from "./engine-base";
import { asArray, asRecord } from "./json";

export type ProfileQuery = {
  userId: string;
  tab?: number;
  sub?: number;
  cursor: string;
};
function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}
function label(value: unknown) {
  const x = asRecord(value),
    tab_type = count(x.tab_type);
  return tab_type === undefined || typeof x.name !== "string"
    ? []
    : [{ tab_type, name: x.name.slice(0, 40), total: count(x.total) }];
}
export async function fetchProfile(
  engine: BaseEngine,
  lane: "public" | "user",
  q: ProfileQuery,
) {
  if (!/^(?:2_)?\d{1,24}$/.test(q.userId))
    throw new TomatoInputError("主页账号编号无效");
  const trace: string[] = [];
  const r = await engine.run(
    {
      apiId: "API-174",
      lane,
      method: "POST",
      host: H_SINF_B,
      path: `/novel/commentapi/user/profile/${q.userId}/v1`,
      sign: "maicy",
      bag: "reading724",
      cookieMode: "none",
      bodyObj: {
        aid: 1967,
        comment_source: 1506,
        target_user_id: q.userId,
        sort: "time_desc",
        ...(q.tab === undefined
          ? { extra_param: { enter_source: "12" }, locate_album_id: "" }
          : {
              tab_type: q.tab,
              sub_tab_type: q.sub,
              count: 50,
              cursor: q.cursor,
              profile_user_type: 0,
              locate_post_id: "",
              extra_param: { is_video_tab_comment: "1" },
            }),
      },
    },
    trace,
  );
  const d = asRecord(asRecord(r.json).data),
    info = asRecord(d.common_list_info);
  if (
    r.status !== 200 ||
    String(r.code) !== "0" ||
    (q.tab === undefined
      ? !Array.isArray(d.tabs)
      : !Array.isArray(d.data_list) && info.has_more !== false)
  )
    throw new TomatoError("REQUEST_FAILED", "无法确认主页内容", { trace });
  const tabs = asArray(d.tabs).flatMap((v) =>
    label(v).map((t) => ({
      ...t,
      sub_tabs: asArray(asRecord(v).sub_tabs).flatMap(label),
    })),
  );
  const rows = asArray(d.data_list);
  const items = rows.flatMap((v) => {
    const x = asRecord(v),
      data_type = x.data_type;
    if (data_type !== 3 && data_type !== 4 && data_type !== 6) return [];
    const body = asRecord(
        data_type === 6 ? x.topic : data_type === 4 ? x.comment : x.post,
      ),
      common = asRecord(body.common),
      stat = asRecord(body.stat),
      id = String(
        body.topic_id ??
          body.comment_id ??
          body.post_id ??
          common.comment_id ??
          common.post_id ??
          "",
      );
    const content = asRecord(common.content);
    const raw = content.pure_text || content.text || common.title || body.title;
    return [
      {
        data_type,
        id: /^\d{1,24}$/.test(id) ? id : undefined,
        text:
          typeof raw === "string" ? Array.from(raw).slice(0, 100).join("") : "",
        digg_count: count(stat.digg_count),
        reply_count: count(
          data_type === 6 ? stat.comment_count : stat.reply_count,
        ),
        show_pv: count(stat.show_pv),
      },
    ];
  });
  return {
    trace,
    tabs,
    items,
    scanned: rows.length,
    more: info.has_more !== false,
    cursor:
      typeof info.cursor === "string" && info.cursor.length <= 1024
        ? info.cursor
        : "",
  };
}
