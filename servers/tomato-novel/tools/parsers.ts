import { collectBookCards, normalizeBookCard } from "../storage/library-store";
import { decodeHtmlEntities } from "../protocol/device";

export function toInt(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)))
    return Math.trunc(Number(v));
  return fallback;
}

export function cleanText(v: unknown, max = 2000): string {
  const s =
    typeof v === "string"
      ? v
      : typeof v === "number" || typeof v === "boolean"
        ? String(v)
        : "";
  return decodeHtmlEntities(
    s
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .trim()
    .slice(0, max);
}

export function parseTags(v: unknown): string[] {
  if (Array.isArray(v))
    return v
      .map((x) => cleanText(x, 32))
      .filter(Boolean)
      .slice(0, 12);
  if (typeof v === "string") {
    const s = v.trim();
    if (s.startsWith("[")) {
      try {
        return parseTags(JSON.parse(s));
      } catch {
        // Fall through.
      }
    }
    return s
      .split(/[,，\s]+/)
      .filter(Boolean)
      .slice(0, 12);
  }
  return [];
}

export function bookCards(json: unknown) {
  return collectBookCards(json, 50);
}

export function detailBook(bookId: string, d: any) {
  const base = normalizeBookCard({ ...d, book_id: bookId }) ?? {
    book_id: bookId,
    title: cleanText(d?.book_name, 200),
    author: cleanText(d?.author, 100),
    cover_url: "",
    abstract: "",
    category: "",
  };
  return {
    ...base,
    author_id: String(d?.author_id ?? ""),
    tags: parseTags(d?.tags),
  };
}

export function parseAuthorData(authorId: string, d: any) {
  const books = collectBookCards(d?.author_book_info ?? [], 50);
  return {
    author_id: String(d?.user_id ?? authorId),
    name: cleanText(d?.user_name || d?.author_name || d?.name, 100),
    bio: cleanText(
      d?.author_desc || d?.abstract || d?.desc || d?.introduction,
      1000,
    ),
    book_num: toInt(d?.author_book_num, books.length),
    books,
  };
}

export function parseCategories(json: any) {
  const d = json?.data ?? {};
  const out: {
    category_id: string;
    name: string;
    category_type?: string;
    selection?: Record<string, string>;
  }[] = [];
  const seen = new Set<string>();

  const add = (
    id: unknown,
    name: unknown,
    type?: unknown,
    extra?: Record<string, any>,
  ) => {
    const cid = String(id ?? "").trim();
    const nm = cleanText(name, 80);
    if (!cid || !nm || seen.has(cid)) return;
    seen.add(cid);
    const sel: Record<string, string> = { category_id: cid };
    if (type !== undefined && type !== null) sel.category_type = String(type);
    for (const k of ["genre_type", "query_gender", "selected_items"] as const)
      if (extra?.[k] !== undefined) sel[k] = String(extra[k]);
    out.push({
      category_id: cid,
      name: nm,
      ...(type !== undefined && type !== null
        ? { category_type: String(type) }
        : {}),
      selection: sel,
    });
  };

  const tabData = d.category_tab_data;
  const visitNode = (n: any, depth: number) => {
    if (!n || typeof n !== "object" || depth > 6) return;
    if (Array.isArray(n)) {
      for (const x of n) visitNode(x, depth + 1);
      return;
    }
    const cid = n.category_id ?? n.categoryId ?? n.id;
    const nm = n.category_name ?? n.name ?? n.title;
    if (cid !== undefined && nm) add(cid, nm, n.category_type ?? n.type);
    for (const key of [
      "category_list",
      "sub_category_list",
      "sub_list",
      "list",
      "data",
    ])
      if (n[key]) visitNode(n[key], depth + 1);
  };
  if (Array.isArray(tabData)) visitNode(tabData, 0);
  else if (tabData && typeof tabData === "object")
    visitNode(Object.values(tabData), 0);
  for (const t of d.category_tab_config?.tab_list ?? []) {
    if (t?.name || t?.title)
      add(
        t.category_id ?? t.id ?? t.tab_type ?? t.name,
        t.name ?? t.title,
        t.category_type,
      );
  }
  for (const dc of d.down_category ?? []) {
    if (dc && typeof dc === "object")
      add(
        dc.category_id ?? dc.id,
        dc.category_name ?? dc.name,
        dc.category_type ?? "7",
      );
  }
  return out.slice(0, 300);
}

export function parseMallChannels(json: any) {
  const tabs = json?.data?.tab_item ?? json?.data?.channels ?? [];
  if (!Array.isArray(tabs)) return { channels: [], rank_cards: [] };
  const channels: { tab_type: number; title: string }[] = [];
  const rank_cards: { cell_id: string; title: string }[] = [];
  const seenRank = new Set<string>();
  for (const t of tabs) {
    const title = cleanText(t?.title ?? t?.tab_name, 60);
    const tabType = toInt(t?.tab_type, -1);
    if (title && !/听书|有声|短剧|漫剧|漫画|剧场/.test(title) && tabType >= 0)
      channels.push({ tab_type: tabType, title });
    for (const cell of t?.cell_data ?? []) {
      const cid = cell?.cell_id_str ?? cell?.cell_id;
      const ct = cleanText(cell?.title ?? cell?.cell_name, 60);
      const isRank =
        !/猜你喜欢|推荐/.test(ct) &&
        (/排行榜|榜单/.test(ct) || Boolean(cell?.rank_with_category_data));
      if (
        isRank &&
        cid &&
        ct &&
        !seenRank.has(String(cid)) &&
        rank_cards.length < 20
      ) {
        seenRank.add(String(cid));
        rank_cards.push({ cell_id: String(cid), title: ct });
      }
    }
  }
  return { channels, rank_cards };
}

export function parseHotTerms(json: any) {
  const raw = Array.isArray(json?.data) ? json.data : [];
  const list = raw.some((x: any) => Array.isArray(x?.search_tag_data))
    ? raw.flatMap((x: any) =>
        Array.isArray(x?.search_tag_data) ? x.search_tag_data : [],
      )
    : raw;
  return list
    .map((x: any, i: number) => {
      const attached =
        typeof x?.tag_attached === "string" ? x.tag_attached : "";
      const m = /(\d+)\s*热搜值/.exec(attached);
      const heat = m
        ? toInt(m[1], 0)
        : toInt(x?.hot_value ?? x?.heat ?? x?.tag_attached, 0);
      return {
        title: cleanText(x?.tag_title ?? x?.tag_title_text ?? x?.title, 80),
        heat,
        rank: toInt(x?.rank, i + 1),
      };
    })
    .filter((x: any) => x.title)
    .slice(0, 60);
}

export function parseSuggestions(json: any) {
  const arr = json?.data?.query_result || json?.data?.query_result_v2 || [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x: any) =>
      cleanText(
        typeof x === "string" ? x : (x?.query ?? x?.word ?? x?.text),
        60,
      ),
    )
    .filter(Boolean)
    .slice(0, 20);
}

export function parseSearchBooks(json: any, tabType?: number) {
  if (Array.isArray(json?.search_tabs)) {
    if (tabType !== undefined) {
      const wanted = json.search_tabs.find(
        (t: any) => Number(t?.tab_type) === tabType,
      );
      if (wanted && Array.isArray(wanted.data))
        return collectBookCards(wanted.data, 50);
      if (wanted && wanted.data === null) return [];
    }
    const cards = collectBookCards(json.search_tabs, 50);
    return cards;
  }
  return bookCards(json?.data ?? json);
}

export function rawCommunityListLength(json: any, kind?: string): number {
  const d = json?.data;
  if (!d || typeof d !== "object") return 0;
  if (kind === "excerpts")
    return Array.isArray(d.excerpt_data) ? d.excerpt_data.length : 0;
  if (kind === "circle_topics") {
    if (Array.isArray(d.user_topic) && d.user_topic.length)
      return d.user_topic.length;
    return Array.isArray(d.op_topic) ? d.op_topic.length : 0;
  }
  if (Array.isArray(d.data_list)) return d.data_list.length;
  if (Array.isArray(d.comment)) return d.comment.length;
  if (Array.isArray(d.comments)) return d.comments.length;
  if (Array.isArray(d.reply_list)) return d.reply_list.length;
  if (Array.isArray(d)) return d.length;
  return 0;
}

export function parseComments(
  json: any,
  opts: { lane?: "public" | "user" } = {},
) {
  const d = json?.data;
  let raw: any[] = [];
  if (Array.isArray(d?.data_list)) raw = d.data_list;
  else if (Array.isArray(d?.comment)) raw = d.comment;
  else if (Array.isArray(d?.comments)) raw = d.comments;
  else if (Array.isArray(d?.reply_list)) raw = d.reply_list;
  else if (Array.isArray(d)) raw = d;
  else if (d?.comment && typeof d.comment === "object") raw = [d.comment];
  const items = raw
    .map((w: any) => {
      const c = w?.comment && typeof w.comment === "object" ? w.comment : w;
      if (!c || typeof c !== "object") return null;
      const cidRaw =
        c.comment_id ?? c.reply_id ?? c.id ?? c.cid ?? c.comment_id_str;
      const cid = cidRaw !== undefined && cidRaw !== null ? String(cidRaw) : "";
      const text = cleanText(
        c.common?.content?.text ??
          c.Common?.content?.text ??
          c.text ??
          (typeof c.content === "string" ? c.content : undefined) ??
          c.para_content,
        2000,
      );
      if (!text || !cid) return null;
      const cUser = c.common?.user_info ?? c.Common?.user_info ?? c.user_info;
      const piRaw =
        c.para_index ??
        c.expand?.comment_pos?.start_para_index ??
        c.comment_pos?.start_para_index ??
        c.position_info_v2?.start_container_index;
      const pi = Number(piRaw);
      const rawUid = cUser?.user_id ?? cUser?.base_info?.user_id ?? c.user_id;
      const uid =
        rawUid !== undefined && rawUid !== null ? String(rawUid).trim() : "";
      const sidRaw =
        c.service_id ?? c.common?.service_id ?? w?.service_id;
      const sid = Number(sidRaw);
      const delFlag =
        c.can_user_del ?? c.user_action?.can_user_del ?? w?.can_user_del;
      const canDel =
        typeof delFlag === "boolean"
          ? delFlag
          : delFlag === 1
            ? true
            : delFlag === 0
              ? false
              : undefined;
      return {
        comment_id: cid,
        text,
        author_name: cleanText(
          cUser?.base_info?.user_name ??
            cUser?.user_name ??
            c.user_name ??
            c.author_name ??
            c.nickname ??
            cUser?.name,
          80,
        ),
        like_count: toInt(
          c.stat?.digg_count ?? c.digg_count ?? c.digg_cnt ?? c.like_count,
          0,
        ),
        reply_count: toInt(
          c.stat?.reply_count ?? c.reply_count ?? c.reply_num,
          0,
        ),
        ...(/^\d{1,32}$/.test(uid) ? { author_user_id: uid } : {}),
        ...(piRaw !== undefined && piRaw !== null && Number.isFinite(pi)
          ? { para_index: pi }
          : {}),
        ...(Number.isInteger(sid) && sidRaw !== undefined && sidRaw !== ""
          ? { service_id: sid }
          : {}),
        ...(opts.lane !== "public" && canDel !== undefined
          ? { can_user_del: canDel }
          : {}),
      };
    })
    .filter((x: any): x is NonNullable<typeof x> => Boolean(x && x.comment_id));
  const totalCandidates = [
    d?.common_list_info?.total,
    d?.comment_list_info?.total,
    d?.total,
    d?.total_count,
    d?.comment_cnt,
    d?.count,
  ].filter((v) => v !== undefined && v !== null);
  const positiveTotal = totalCandidates.find((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0;
  });
  const scoreExtra = d?.extra ?? {};
  const scoreCnt = scoreExtra.score_cnt ?? d?.score_cnt;
  const scoreText = scoreExtra.score_text ?? d?.score_text;
  const rawCursor =
    d?.common_list_info?.cursor ??
    d?.comment_list_info?.cursor ??
    d?.cursor ??
    d?.next_cursor;
  const rawHasMore =
    d?.common_list_info?.has_more ??
    d?.comment_list_info?.has_more ??
    d?.has_more;
  return {
    comments: items,
    total:
      positiveTotal !== undefined
        ? toInt(positiveTotal, items.length)
        : totalCandidates.length
          ? toInt(totalCandidates[0], items.length)
          : undefined,
    hasMore:
      typeof rawHasMore === "boolean"
        ? rawHasMore
        : rawHasMore === 1
          ? true
          : rawHasMore === 0
            ? false
            : undefined,
    score_summary:
      scoreCnt !== undefined || scoreText !== undefined
        ? {
            score_count: toInt(scoreCnt, 0),
            score_text: cleanText(scoreText, 80),
          }
        : undefined,
    nextRawCursor:
      rawCursor !== undefined && rawCursor !== null && String(rawCursor) !== ""
        ? String(rawCursor)
        : undefined,
  };
}

export function parseParaCounts(json: any) {
  const map = json?.data?.data;
  if (!map || typeof map !== "object") return [];
  return Object.entries(map)
    .map(([k, v]) => ({
      para_index: Number(k),
      count:
        typeof v === "object" && v !== null
          ? toInt((v as any).count, 0)
          : toInt(v, 0),
    }))
    .filter((x) => Number.isFinite(x.para_index) && x.count > 0)
    .sort((a, b) => a.para_index - b.para_index)
    .slice(0, 1000);
}

export function parseHighlights(json: any, excerptMode: boolean) {
  const d = json?.data;
  const out: { text: string; para_index?: number }[] = [];
  const excerptArr =
    d?.excerpt_data || d?.list || (Array.isArray(d) ? d : []);
  if (
    excerptMode &&
    !(Array.isArray(excerptArr) && excerptArr.length === 0)
  ) {
    const arr = Array.isArray(excerptArr) ? excerptArr : [];
    for (const x of Array.isArray(arr) ? arr : []) {
      const t = cleanText(
        x?.cell_abstract ??
          x?.content ??
          x?.excerpt ??
          x?.abstract ??
          x?.para_content,
        1000,
      );
      if (!t) continue;
      let piRaw = x?.para_index;
      if (
        piRaw === undefined &&
        typeof x?.cell_url === "string" &&
        x.cell_url.includes("?")
      ) {
        const sp = new URLSearchParams(
          x.cell_url.slice(x.cell_url.indexOf("?") + 1),
        ).get("startParaId");
        if (sp !== null && sp !== "") piRaw = Number(sp);
      }
      const pi = Number(piRaw);
      out.push({
        text: t,
        ...(piRaw !== undefined && piRaw !== null && Number.isFinite(pi)
          ? { para_index: pi }
          : {}),
      });
    }
  } else {
    const items = d?.highlight_items || (Array.isArray(d) ? d : []);
    for (const it of Array.isArray(items) ? items : []) {
      const paras = Array.isArray(it?.highlight_paras)
        ? it.highlight_paras
        : null;
      if (paras) {
        for (const p of paras) {
          const t = cleanText(p?.content ?? p?.text, 1000);
          if (!t) continue;
          const pi = Number(
            p?.position?.start_container_index ?? p?.para_index,
          );
          out.push({
            text: t,
            ...(Number.isFinite(pi) ? { para_index: pi } : {}),
          });
        }
      } else {
        const t = cleanText(it?.content ?? it?.para_content ?? it?.text, 1000);
        if (t) out.push({ text: t });
      }
    }
  }
  return out.slice(0, 100);
}

export function parseTopics(json: any) {
  const d = json?.data;
  const arr =
    Array.isArray(d?.user_topic) && d.user_topic.length
      ? d.user_topic
      : Array.isArray(d?.op_topic) && d.op_topic.length
        ? d.op_topic
        : Array.isArray(d?.topic_list)
          ? d.topic_list
          : Array.isArray(d)
            ? d
            : [];
  const out: { topic_id: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const t of arr) {
    const id = String(t?.topic_id ?? t?.id ?? "");
    const title = cleanText(t?.title ?? t?.topic_title ?? t?.name, 100);
    if (id && title && !seen.has(id)) {
      seen.add(id);
      out.push({ topic_id: id, title });
    }
  }
  return out.slice(0, 50);
}

function toFlag(v: unknown): boolean {
  return v === true || v === 1 || v === "1";
}

function isoTime(v: unknown): string {
  const n = Number(v);
  const ms = Number.isFinite(n) && n > 0 ? (n < 1e12 ? n * 1000 : n) : 0;
  return new Date(ms).toISOString();
}

function idText(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return /^\d{1,24}$/.test(s) && s !== "0" ? s : undefined;
}

export function parseUnreadSummary(json: any) {
  const d =
    (json?.data && typeof json.data === "object" ? json.data : json) ?? {};
  const comments = toInt(d.comment_and_at_me_count, 0);
  const likes = toInt(d.im_digg_count ?? d.digg_count ?? d.praise_count, 0);
  const topics = toInt(d.topic_comment_count, 0);
  const notifications = toInt(
    d.notification_count ?? d.system_notification_count,
    0,
  );
  return {
    total:
      d.total !== undefined && d.total !== null
        ? toInt(d.total, 0)
        : comments + likes + topics + notifications,
    comments,
    likes,
    topics,
    notifications,
  };
}

export function parseMessageItems(
  view: "notifications" | "comments" | "topics" | "likes",
  json: any,
) {
  const d = json?.data ?? {};
  let raw: any[] = [];
  if (view === "notifications") {
    if (Array.isArray(d?.data)) raw = d.data;
    else if (Array.isArray(d?.items)) raw = d.items;
    else if (Array.isArray(d?.messages)) raw = d.messages;
  } else {
    if (Array.isArray(d?.messages)) raw = d.messages;
    else if (Array.isArray(d?.data)) raw = d.data;
    else if (Array.isArray(d?.items)) raw = d.items;
  }
  const itemKind =
    view === "notifications"
      ? "notification"
      : view === "comments"
        ? "comment"
        : view === "topics"
          ? "topic"
          : "like";
  const items: Array<{
    id: string;
    kind: "notification" | "comment" | "topic" | "like";
    title: string;
    text: string;
    sender_name?: string;
    time: string;
    unread: boolean;
    comment_id?: string;
    book_id?: string;
  }> = [];
  for (const entry of raw) {
    const m =
      entry && typeof entry === "object"
        ? entry.msg && typeof entry.msg === "object"
          ? { ...entry, ...entry.msg }
          : entry.message && typeof entry.message === "object"
            ? { ...entry, ...entry.message }
            : entry
        : null;
    if (!m) continue;
    const id = String(m.msg_id ?? m.MsgId ?? m.id ?? "").trim();
    if (!id) continue;
    let title = "";
    let text = "";
    let sender: unknown;
    if (view === "notifications") {
      let content: any = m.Content ?? m.content;
      if (typeof content === "string") {
        try {
          const parsed = JSON.parse(content);
          content = parsed && typeof parsed === "object" ? parsed : content;
        } catch {
          // Plain string content.
        }
      }
      const cObj = content && typeof content === "object" ? content : null;
      title = cleanText(cObj?.title ?? m.ContentTitle ?? m.msg_title, 120);
      text = cleanText(
        cObj?.content ??
          cObj?.text ??
          cObj?.body ??
          (typeof content === "string" ? content : undefined),
        500,
      );
      if (!text) text = title;
      sender = m.user_info?.user_name ?? m.user_info?.base_info?.user_name;
    } else {
      const ugc = m.ugc_msg_content;
      const uc = ugc?.content;
      title = cleanText(
        m.title ??
          m.msg_title ??
          ugc?.title ??
          m.msg_expand?.msg_jump_tag?.text,
        120,
      );
      text = cleanText(
        (uc && typeof uc === "object"
          ? (uc.body ?? uc.text ?? uc.content)
          : uc) ??
          ugc?.origin_content?.body ??
          m.text ??
          m.pure_content ??
          m.comment_text ??
          (typeof m.content === "string" ? m.content : undefined),
        500,
      );
      sender =
        m.msg_sender?.base_info?.user_name ??
        m.msg_sender?.user_name ??
        m.user_info?.user_name ??
        m.user_info?.base_info?.user_name;
    }
    const senderName = cleanText(sender, 80);
    const commentId = idText(m.extra?.comment_id);
    const bookId = idText(m.extra?.book_id);
    items.push({
      id,
      kind: itemKind,
      title,
      text,
      ...(senderName ? { sender_name: senderName } : {}),
      time: isoTime(
        m.create_time ?? m.CreateTime ?? m.timestamp,
      ),
      unread: toFlag(
        m.is_unread_message ?? m.IsNew ?? m.is_new ?? m.unread,
      ),
      ...(commentId ? { comment_id: commentId } : {}),
      ...(bookId ? { book_id: bookId } : {}),
    });
  }
  const nextRaw = view === "notifications"
    ? ""
    : String(d?.next_cursor ?? d?.next_max_msg_id ?? "");
  const cleanNext = nextRaw && nextRaw !== "0" ? nextRaw : "";
  return {
    items,
    rawHasMore: d?.has_more === true || d?.has_more === 1,
    nextRawCursor: cleanNext,
  };
}

export function mapMarkRow(r: any) {
  let tags: string[] = [];
  try {
    tags = JSON.parse(r.tags_json || "[]");
  } catch {
    tags = [];
  }
  return {
    id: String(r.id),
    origin: r.origin as "local" | "remote",
    kind: r.kind as "highlight" | "bookmark" | "note",
    book_id: String(r.book_id),
    item_id: String(r.item_id ?? ""),
    ...(r.para_index !== null && r.para_index !== undefined
      ? { para_index: Number(r.para_index) }
      : {}),
    quote_text: String(r.quote_text ?? ""),
    note_text: String(r.note_text ?? ""),
    tags,
    updated_at: new Date(Number(r.updated_at)).toISOString(),
  };
}
