import { collectBookCards, normalizeBookCard } from "../storage/library-store";
import { decodeHtmlEntities } from "../protocol/device";
import { asArray, asRecord } from "../protocol/json";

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

export function detailFields(d: Record<string, unknown>) {
  const rank = asRecord(d.dianfeng_rank_label);
  return {
    forum_id: idText(d.forum_id),
    first_chapter_item_id: idText(d.first_chapter_item_id),
    first_chapter_title: cleanText(d.first_chapter_title, 200) || undefined,
    finish_rate_10: cleanText(d.finish_rate_10, 32) || undefined,
    dianfeng_rank_label: d.dianfeng_rank_label
      ? {
          main: cleanText(asRecord(rank.main).content, 80),
          sub: cleanText(asRecord(rank.sub).content, 80),
        }
      : undefined,
    read_count: optionalInt(
      d.read_count ?? asRecord(d.reader_schema).read_count,
    ),
    listen_count: optionalInt(d.listen_count),
    all_bookshelf_count: optionalInt(d.all_bookshelf_count),
    read_count_text:
      cleanText(d.read_count_text || d.sub_info, 80) || undefined,
    sub_abstract: cleanText(d.sub_abstract, 200) || undefined,
    role: cleanText(d.role, 120) || undefined,
    exclusive: optionalFlag(d.exclusive),
    is_ebook: optionalFlag(d.is_ebook),
    show_vip_tag: optionalFlag(d.show_vip_tag),
    tts_status: cleanText(d.tts_status, 16) || undefined,
    gender: cleanText(d.gender, 16) || undefined,
    total_price: cleanText(d.total_price, 32) || undefined,
    original_book_name: cleanText(d.original_book_name, 200) || undefined,
    chase_book_state: cleanText(d.chase_book_state, 16) || undefined,
  };
}
export function detailBook(bookId: string, raw: unknown, now = Date.now()) {
  const d = asRecord(raw);
  const base = normalizeBookCard({ ...d, book_id: bookId }, now) ?? {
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

export function parseAuthorData(authorId: string, raw: unknown) {
  const d = asRecord(raw);
  const tag = asRecord(d.user_read_time_tag);
  const books = collectBookCards(d.author_book_info ?? [], 50);
  return {
    author_id: String(d?.user_id ?? authorId),
    name: cleanText(d?.user_name || d?.author_name || d?.name, 100),
    bio: cleanText(
      d?.author_desc ||
        d?.description ||
        d?.abstract ||
        d?.desc ||
        d?.introduction,
      1000,
    ),
    stats: {
      read_book_num: optionalInt(d.read_book_num),
      read_book_time: optionalInt(d.read_book_time),
      recv_digg_num: optionalInt(d.recv_digg_num),
      fans_num: optionalInt(d.fans_num),
      follow_user_num: optionalInt(d.follow_user_num),
      ugc_read_book_count: optionalInt(d.ugc_read_book_count),
      ugc_savior_comment_count: optionalInt(d.ugc_savior_comment_count),
      has_medal: optionalFlag(d.has_medal),
      is_vip: optionalFlag(d.is_vip),
      is_pub_vip: optionalFlag(d.is_pub_vip),
      is_story_vip: optionalFlag(d.is_story_vip),
      is_ad_free_vip: optionalFlag(d.is_adFree_vip),
      is_official_cert: optionalFlag(d.is_official_cert),
      is_cp: optionalFlag(d.is_cp),
      is_author: optionalFlag(d.is_author),
      author_type: optionalInt(d.author_type),
      user_avatar: cleanText(d.user_avatar, 512) || undefined,
      expand_user_avatar: cleanText(d.expand_user_avatar, 512) || undefined,
    },
    user_read_time_tag: d.user_read_time_tag
      ? {
          read_time_this_month:
            cleanText(tag.read_time_this_month, 80) || undefined,
          read_time_this_month_rank:
            cleanText(tag.read_time_this_month_rank, 80) || undefined,
          read_minute_total: optionalInt(tag.read_minute_total),
          schema: cleanText(tag.schema, 512) || undefined,
        }
      : undefined,
    book_num: toInt(d?.author_book_num, books.length),
    books,
  };
}

export function parseCategories(json: unknown) {
  const d = asRecord(asRecord(json).data);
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
    extra?: Record<string, unknown>,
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
  const visitNode = (n: unknown, depth: number) => {
    if (!n || typeof n !== "object" || depth > 6) return;
    const node = asRecord(n);
    if (Array.isArray(n)) {
      for (const x of n) visitNode(x, depth + 1);
      return;
    }
    const link = Object.values(node).find(
      (v) =>
        typeof v === "string" && v.startsWith("dragon1967://categorySearch?"),
    );
    if (typeof link === "string") {
      const q = new URLSearchParams(link.slice(link.indexOf("?") + 1));
      add(
        q.get("categoryId"),
        node.category_name ?? node.name ?? node.title ?? q.get("categoryName"),
        q.get("category_type"),
        {
          genre_type: q.get("genreType") ?? undefined,
          query_gender: q.get("gender") ?? undefined,
          selected_items: q.get("selected_items") ?? undefined,
        },
      );
    }
    const cid = node.category_id ?? node.categoryId ?? node.id;
    const nm = node.category_name ?? node.name ?? node.title;
    if (cid !== undefined && nm) add(cid, nm, node.category_type ?? node.type);
    for (const child of Object.values(node)) visitNode(child, depth + 1);
  };
  if (Array.isArray(tabData)) visitNode(tabData, 0);
  else if (tabData && typeof tabData === "object")
    visitNode(Object.values(tabData), 0);
  for (const t of asArray(asRecord(d.category_tab_config).tab_list).map(
    asRecord,
  )) {
    if (t?.name || t?.title)
      add(
        t.category_id ?? t.id ?? t.tab_type ?? t.name,
        t.name ?? t.title,
        t.category_type,
      );
  }
  for (const dc of asArray(d.down_category).map(asRecord)) {
    if (dc && typeof dc === "object")
      add(
        dc.category_id ?? dc.id,
        dc.category_name ?? dc.name,
        dc.category_type ?? "7",
      );
  }
  return out.slice(0, 300);
}

export function parseMallChannels(json: unknown) {
  const data = asRecord(asRecord(json).data);
  const tabs = data.tab_item ?? data.channels ?? [];
  if (!Array.isArray(tabs)) return { channels: [], rank_cards: [] };
  const channels: { tab_type: number; title: string }[] = [];
  const rank_cards = [];
  const seenRank = new Set<string>();
  for (const t of asArray(tabs).map(asRecord)) {
    const title = cleanText(t.title ?? t.tab_name, 60);
    const tabType = toInt(t.tab_type, -1);
    if (title && !/听书|有声|短剧|漫剧|漫画|剧场/.test(title) && tabType >= 0)
      channels.push({ tab_type: tabType, title });
    for (const cell of asArray(t.cell_data).map(asRecord)) {
      const cid = cell.cell_id_str ?? cell.cell_id;
      const ct = cleanText(cell.title ?? cell.cell_name, 60);
      const isRank =
        !/猜你喜欢/.test(ct) &&
        (Boolean(cell.rank_with_category_data) ||
          (!/推荐/.test(ct) && /排行榜|榜单/.test(ct)));
      if (
        isRank &&
        cid &&
        ct &&
        !seenRank.has(String(cid)) &&
        rank_cards.length < 20
      ) {
        seenRank.add(String(cid));
        const rank = asRecord(cell.rank_with_category_data);
        const rank_algo_list = asArray(rank.rank_algo_list)
          .map(asRecord)
          .flatMap((x) => {
            const algo_type = optionalInt(x.algo_type);
            return algo_type
              ? [{ algo_type, name: cleanText(x.algo_name ?? x.name, 32) }]
              : [];
          });
        const sub_info_list = [
          ...asArray(rank.sub_info_list),
          ...asArray(rank.category_list).flatMap((x) =>
            asArray(asRecord(x).sub_info_list),
          ),
        ]
          .map(asRecord)
          .flatMap((x) => {
            const info_id = optionalInt(x.info_id);
            return info_id === undefined
              ? []
              : [{ info_id, name: cleanText(x.info_name ?? x.name, 32) }];
          });
        rank_cards.push({
          cell_id: String(cid),
          title: ct,
          ...(rank_algo_list.length ? { rank_algo_list } : {}),
          ...(sub_info_list.length ? { sub_info_list } : {}),
        });
      }
    }
  }
  return { channels, rank_cards };
}

function displayTags(raw: unknown) {
  return asArray(raw)
    .map((x) => cleanText(asRecord(x).text, 40))
    .filter(Boolean)
    .slice(0, 5);
}
export function parseHotTerms(json: unknown) {
  const root = asRecord(json);
  const raw = Array.isArray(root.data) ? root.data : [];
  const list = raw.some((x) => Array.isArray(asRecord(x).search_tag_data))
    ? raw.flatMap((x) => {
        const record = asRecord(x);
        return Array.isArray(record.search_tag_data)
          ? record.search_tag_data
          : [];
      })
    : raw;
  return list
    .map((x, i: number) => {
      const record = asRecord(x);
      const attached =
        typeof record.tag_attached === "string" ? record.tag_attached : "";
      const m = /(\d+)\s*热搜值/.exec(attached);
      const heat = m
        ? toInt(m[1], 0)
        : toInt(record.hot_value ?? record.heat ?? record.tag_attached, 0);
      return {
        title: cleanText(
          record.tag_title ?? record.tag_title_text ?? record.title,
          80,
        ),
        heat,
        ...(typeof record.is_hot === "boolean"
          ? { is_hot: record.is_hot }
          : {}),
        ...(record.recommend_info
          ? { recommend_info: cleanText(record.recommend_info, 60) }
          : {}),
        ...(record.display_tag
          ? { display_tags: displayTags(record.display_tag) }
          : {}),
        rank: toInt(record.rank, i + 1),
      };
    })
    .filter((x) => x.title)
    .slice(0, 60);
}

export function parseSuggestions(json: unknown) {
  const data = asRecord(asRecord(json).data);
  const arr = data.query_result || data.query_result_v2 || [];
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) =>
      cleanText(
        typeof x === "string"
          ? x
          : (() => {
              const r = asRecord(x);
              return r.query ?? r.word ?? r.text;
            })(),
        60,
      ),
    )
    .filter(Boolean)
    .slice(0, 20);
}

export function searchTab(json: unknown, tabType: number) {
  return asArray(asRecord(json).search_tabs)
    .map(asRecord)
    .find((t) => Number(t.tab_type) === tabType);
}
export function parseSearchBooks(json: unknown, tabType?: number) {
  const root = asRecord(json);
  if (Array.isArray(root.search_tabs)) {
    if (tabType !== undefined) {
      const wanted = searchTab(root, tabType);
      if (wanted && Array.isArray(wanted.data)) {
        const seen = new Set<string>();
        const books = [];
        for (const cell of wanted.data) {
          const use_recommend = optionalFlag(asRecord(cell).use_recommend);
          for (const card of collectBookCards(cell, 50)) {
            if (seen.has(card.book_id)) continue;
            seen.add(card.book_id);
            books.push({ ...card, use_recommend });
            if (books.length === 50) return books;
          }
        }
        return books;
      }
      if (wanted && wanted.data === null) return [];
    }
    const cards = collectBookCards(root.search_tabs, 50);
    return cards;
  }
  return bookCards(root.data ?? root);
}

export function rawCommunityListLength(json: unknown, kind?: string): number {
  const rawData = asRecord(json).data;
  if (Array.isArray(rawData)) return rawData.length;
  const d = asRecord(rawData);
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
  return 0;
}

export function optionalInt(value: unknown) {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
export function optionalFlag(value: unknown) {
  return value == null ? undefined : toFlag(value);
}
function replyText(raw: unknown) {
  const r = asRecord(raw);
  return cleanText(
    asRecord(asRecord(r.common ?? r.Common).content).text ?? r.text,
    240,
  );
}
export function parseComments(
  json: unknown,
  opts: { lane?: "public" | "user" } = {},
) {
  const rawData = asRecord(json).data;
  const d = Array.isArray(rawData) ? {} : asRecord(rawData);
  let raw: unknown[] = asArray(rawData);
  if (Array.isArray(d?.data_list)) raw = d.data_list;
  else if (Array.isArray(d?.comment)) raw = d.comment;
  else if (Array.isArray(d?.comments)) raw = d.comments;
  else if (Array.isArray(d?.reply_list)) raw = d.reply_list;
  else if (d?.comment && typeof d.comment === "object") raw = [d.comment];
  const items = raw
    .map((w) => {
      const wr = asRecord(w);
      const c = asRecord(
        wr.comment && typeof wr.comment === "object" ? wr.comment : w,
      );
      if (!c || typeof c !== "object") return null;
      const common = asRecord(c.common);
      const commonUpper = asRecord(c.Common);
      const expand = asRecord(c.expand);
      const commentPos = asRecord(c.comment_pos);
      const position = asRecord(c.position_info_v2);
      const userAction = asRecord(c.user_action);
      const stat = asRecord(c.stat);
      const cidRaw =
        c.comment_id ?? c.reply_id ?? c.id ?? c.cid ?? c.comment_id_str;
      const cid = cidRaw !== undefined && cidRaw !== null ? String(cidRaw) : "";
      const text = cleanText(
        asRecord(common.content).text ??
          asRecord(commonUpper.content).text ??
          c.text ??
          (typeof c.content === "string" ? c.content : undefined) ??
          c.para_content,
        2000,
      );
      const images = asArray(
        asRecord(asRecord(common.content).image_data_list).image_data,
      );
      if ((!text && !images.length) || !cid) return null;
      const cUser = asRecord(
        common.user_info ?? commonUpper.user_info ?? c.user_info,
      );
      const piRaw =
        c.para_index ??
        asRecord(expand.comment_pos).start_para_index ??
        commentPos.start_para_index ??
        position.start_container_index;
      const pi = Number(piRaw);
      const rawUid =
        cUser.user_id ?? asRecord(cUser.base_info).user_id ?? c.user_id;
      const uid =
        rawUid !== undefined && rawUid !== null ? String(rawUid).trim() : "";
      const sidRaw = c.service_id ?? common.service_id ?? wr.service_id;
      const sid = Number(sidRaw);
      const delFlag =
        c.can_user_del ?? userAction.can_user_del ?? wr.can_user_del;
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
        create_timestamp: optionalInt(
          common.create_timestamp ??
            commonUpper.create_timestamp ??
            c.create_timestamp,
        ),
        score: optionalInt(expand.score),
        score_suffix_text: cleanText(expand.score_suffix_text, 80) || undefined,
        read_duration: optionalInt(stat.read_duration ?? c.read_duration),
        listen_duration: optionalInt(stat.listen_duration ?? c.listen_duration),
        forwarded_count: optionalInt(stat.forwarded_count ?? c.forwarded_count),
        show_pv: optionalInt(stat.show_pv ?? c.show_pv),
        comment_type: Number.isSafeInteger(
          common.comment_type ?? c.comment_type,
        )
          ? Number(common.comment_type ?? c.comment_type)
          : undefined,
        disagree_count: optionalInt(stat.disagree_count ?? c.disagree_count),
        has_author_digg: optionalFlag(
          c.has_author_digg ?? stat.has_author_digg,
        ),
        read_item_count: optionalInt(
          asRecord(expand.extra).novelapp_read_item_cnt,
        ),
        addition_comment: replyText(c.addition_comment) || undefined,
        is_author: optionalFlag(
          cUser.is_author ?? userAction.author ?? c.author,
        ),
        is_author_stick: optionalFlag(userAction.is_author_stick),
        is_vip: optionalFlag(cUser.is_vip),
        is_official_cert: optionalFlag(cUser.is_official_cert),
        read_book_count: optionalInt(cUser.ugc_read_book_count),
        image_count: images.length || undefined,
        reply_to_comment_id: idText(c.reply_to_comment_id),
        reply_to_reply_id: idText(c.reply_to_reply_id),
        reply_to_user:
          cleanText(
            asRecord(asRecord(c.reply_to_user_info).base_info).user_name ??
              asRecord(c.reply_to_user_info).user_name,
            80,
          ) || undefined,
        ...(asArray(c.sub_reply).length
          ? {
              sub_reply: asArray(c.sub_reply)
                .slice(0, 2)
                .map(replyText)
                .filter(Boolean),
            }
          : {}),
        text,
        author_name: cleanText(
          asRecord(cUser.base_info).user_name ??
            cUser?.user_name ??
            c.user_name ??
            c.author_name ??
            c.nickname ??
            cUser?.name,
          80,
        ),
        like_count: toInt(
          stat.digg_count ?? c.digg_count ?? c.digg_cnt ?? c.like_count,
          0,
        ),
        reply_count: toInt(stat.reply_count ?? c.reply_count ?? c.reply_num, 0),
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
    .filter((x): x is NonNullable<typeof x> => Boolean(x && x.comment_id));
  const commonList = asRecord(d.common_list_info);
  const commentList = asRecord(d.comment_list_info);
  const scoreExtra = asRecord(d.extra);
  const totalCandidates = [
    commonList.total,
    commentList.total,
    d?.total,
    d?.total_count,
    d?.comment_cnt,
    d?.count,
  ].filter((v) => v !== undefined && v !== null);
  const positiveTotal = totalCandidates.find((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0;
  });
  const scoreCnt = scoreExtra.score_cnt ?? d.score_cnt;
  const scoreText = scoreExtra.score_text ?? d.score_text;
  const rawCursor =
    commonList.cursor ?? commentList.cursor ?? d?.cursor ?? d?.next_cursor;
  const rawHasMore = commonList.has_more ?? commentList.has_more ?? d?.has_more;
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

export function parseParaCounts(json: unknown) {
  const rawData = asRecord(asRecord(json).data).data;
  const map = Array.isArray(rawData) ? rawData : asRecord(rawData);
  return Object.entries(map)
    .map(([k, v]) => ({
      para_index: Number(k),
      hot: cleanText(asRecord(v).hot, 80) || undefined,
      user_count: optionalInt(asRecord(v).user_count),
      is_author_comment: optionalFlag(asRecord(v).is_author_comment),
      count:
        typeof v === "object" && v !== null
          ? toInt(asRecord(v).count, 0)
          : toInt(v, 0),
    }))
    .filter((x) => Number.isFinite(x.para_index) && x.count > 0)
    .sort((a, b) => a.para_index - b.para_index)
    .slice(0, 1000);
}

export function parseHighlights(json: unknown, excerptMode: boolean) {
  const rawData = asRecord(json).data;
  const d = Array.isArray(rawData) ? {} : asRecord(rawData);
  const out: {
    text: string;
    para_index?: number;
    item_id?: string | undefined;
    comment_count?: number | undefined;
    tag?: string | undefined;
    tags?: string[] | undefined;
  }[] = [];
  const excerptArr = d?.excerpt_data || d?.list || asArray(rawData);
  if (excerptMode && !(Array.isArray(excerptArr) && excerptArr.length === 0)) {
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
    const items = d?.highlight_items || asArray(rawData);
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
            item_id: idText(it.item_id),
            comment_count: optionalInt(
              p.comment_cnt ?? it.highlight_comment_num,
            ),
            tag: cleanText(p.tag?.text, 40) || undefined,
            tags: displayTags(it.style?.tags),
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

export function parseTopics(json: unknown) {
  const rawData = asRecord(json).data;
  const d = Array.isArray(rawData) ? {} : asRecord(rawData);
  const arr =
    Array.isArray(d?.user_topic) && d.user_topic.length
      ? d.user_topic
      : Array.isArray(d?.op_topic) && d.op_topic.length
        ? d.op_topic
        : Array.isArray(d?.topic_list)
          ? d.topic_list
          : asArray(rawData);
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

export function parseUnreadSummary(json: unknown) {
  const root = asRecord(json);
  const d = asRecord(root.data ?? root);
  const comments = toInt(d.comment_and_at_me_count, 0);
  const likes = toInt(d.im_digg_count ?? d.digg_count ?? d.praise_count, 0);
  const topics = toInt(d.topic_comment_count, 0);
  const notifications = toInt(
    d.notification_count ?? d.system_notification_count,
    0,
  );
  const fans = optionalInt(d.fans_count ?? d.interactivation_count);
  const im = optionalInt(d.im_conversation_msg_count ?? d.im_msg_count);
  return {
    ...(fans !== undefined ? { fans } : {}),
    ...(im !== undefined ? { im } : {}),
    total:
      d.total !== undefined && d.total !== null
        ? toInt(d.total, 0)
        : comments + likes + topics + notifications + (fans ?? 0) + (im ?? 0),
    comments,
    likes,
    topics,
    notifications,
  };
}

export function parseMessageItems(
  view: "notifications" | "comments" | "topics" | "likes",
  json: unknown,
) {
  const d = asRecord(asRecord(json).data);
  let raw: unknown[] = [];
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
    sender_user_id?: string | undefined;
    item_id?: string | undefined;
    service_id?: number | undefined;
    group_id?: string | undefined;
    relative_id?: string | undefined;
    post_id?: string | undefined;
    reply_id?: string | undefined;
    origin_content?: string | undefined;
    time: string;
    unread: boolean;
    comment_id?: string;
    book_id?: string;
  }> = [];
  for (const entry of raw) {
    const entryRecord = asRecord(entry);
    const m =
      entry && typeof entry === "object"
        ? entryRecord.msg && typeof entryRecord.msg === "object"
          ? { ...entryRecord, ...asRecord(entryRecord.msg) }
          : entryRecord.message && typeof entryRecord.message === "object"
            ? { ...entryRecord, ...asRecord(entryRecord.message) }
            : entryRecord
        : null;
    if (!m) continue;
    const id = String(m.msg_id ?? m.MsgId ?? m.id ?? "").trim();
    if (!id) continue;
    let title = "";
    let text = "";
    let sender: unknown;
    if (view === "notifications") {
      let content: unknown = m.Content ?? m.content;
      if (typeof content === "string") {
        try {
          const parsed = JSON.parse(content);
          content = parsed && typeof parsed === "object" ? parsed : content;
        } catch {
          // Plain string content.
        }
      }
      const cObj = asRecord(content);
      title = cleanText(cObj?.title ?? m.ContentTitle ?? m.msg_title, 120);
      text = cleanText(
        cObj?.content ??
          cObj?.text ??
          cObj?.body ??
          (typeof content === "string" ? content : undefined),
        500,
      );
      if (!text) text = title;
      const userInfo = asRecord(m.user_info);
      sender = userInfo.user_name ?? asRecord(userInfo.base_info).user_name;
    } else {
      const ugc = asRecord(m.ugc_msg_content);
      const uc = ugc.content;
      title = cleanText(
        m.title ??
          m.msg_title ??
          ugc.title ??
          asRecord(asRecord(m.msg_expand).msg_jump_tag).text,
        120,
      );
      const ucRecord = asRecord(uc);
      text = cleanText(
        (uc && typeof uc === "object"
          ? (ucRecord.body ?? ucRecord.text ?? ucRecord.content)
          : uc) ??
          asRecord(ugc.origin_content).body ??
          m.text ??
          m.pure_content ??
          m.comment_text ??
          (typeof m.content === "string" ? m.content : undefined),
        500,
      );
      const senderInfo = asRecord(m.msg_sender);
      const userInfo = asRecord(m.user_info);
      sender =
        asRecord(senderInfo.base_info).user_name ??
        senderInfo.user_name ??
        userInfo.user_name ??
        asRecord(userInfo.base_info).user_name;
    }
    const senderName = cleanText(sender, 80);
    const extra = asRecord(m.extra);
    const senderInfo = asRecord(m.msg_sender ?? m.user_info);
    const commentId = idText(extra.comment_id);
    const bookId = idText(extra.book_id);
    items.push({
      id,
      kind: itemKind,
      sender_user_id: idText(
        m.sender_user_id ??
          asRecord(senderInfo.base_info).user_id ??
          senderInfo.user_id,
      ),
      item_id: idText(extra.item_id),
      service_id: optionalInt(extra.service_id) || undefined,
      group_id: idText(extra.group_id ?? m.group_id),
      relative_id: idText(extra.relative_id ?? m.relative_id),
      post_id: idText(extra.post_id ?? m.post_id),
      reply_id: idText(extra.reply_id),
      origin_content:
        view === "notifications"
          ? undefined
          : cleanText(
              asRecord(asRecord(m.ugc_msg_content).origin_content).body,
              500,
            ) || undefined,
      title,
      text,
      ...(senderName ? { sender_name: senderName } : {}),
      time: isoTime(m.create_time ?? m.CreateTime ?? m.timestamp),
      unread: toFlag(m.is_unread_message ?? m.IsNew ?? m.is_new ?? m.unread),
      ...(commentId ? { comment_id: commentId } : {}),
      ...(bookId ? { book_id: bookId } : {}),
    });
  }
  const nextRaw =
    view === "notifications"
      ? ""
      : String(d?.next_cursor ?? d?.next_max_msg_id ?? "");
  const cleanNext = nextRaw && nextRaw !== "0" ? nextRaw : "";
  return {
    items,
    rawHasMore: d?.has_more === true || d?.has_more === 1,
    nextRawCursor: cleanNext,
  };
}

export function mapMarkRow(r: Record<string, unknown>) {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(String(r.tags_json || "[]"));
    tags = Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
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
    created_at: new Date(Number(r.created_at)).toISOString(),
    updated_at: new Date(Number(r.updated_at)).toISOString(),
  };
}
