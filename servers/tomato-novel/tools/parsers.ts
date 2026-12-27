import { collectBookCards, normalizeBookCard } from "../storage/library-store";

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
  return s
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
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
      if (cid && ct && !seenRank.has(String(cid)) && rank_cards.length < 20) {
        seenRank.add(String(cid));
        rank_cards.push({ cell_id: String(cid), title: ct });
      }
    }
  }
  return { channels, rank_cards };
}

export function parseHotTerms(json: any) {
  const arr = Array.isArray(json?.data) ? json.data : [];
  return arr
    .map((x: any, i: number) => ({
      title: cleanText(x?.tag_title ?? x?.tag_title_text ?? x?.title, 80),
      heat: toInt(x?.tag_attached ?? x?.hot_value ?? x?.heat, 0),
      rank: toInt(x?.rank ?? x?.position, i + 1),
    }))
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

export function parseSearchBooks(json: any) {
  if (Array.isArray(json?.search_tabs)) {
    const cards = collectBookCards(json.search_tabs, 50);
    return cards;
  }
  return bookCards(json?.data ?? json);
}

export function parseComments(json: any) {
  const d = json?.data;
  let raw: any[] = [];
  if (Array.isArray(d?.data_list))
    raw = d.data_list.map((x: any) => x?.comment || x);
  else if (Array.isArray(d?.comment)) raw = d.comment;
  else if (Array.isArray(d?.comments)) raw = d.comments;
  else if (Array.isArray(d?.reply_list))
    raw = d.reply_list.map((x: any) => x?.comment || x);
  else if (Array.isArray(d)) raw = d;
  const items = raw
    .map((c: any) => {
      const cid = String(c?.comment_id ?? c?.id ?? c?.cid ?? "");
      const text = cleanText(c?.text ?? c?.content ?? c?.para_content, 2000);
      if (!text) return null;
      const pi = Number(c?.para_index);
      const rawUid = c?.user_id ?? c?.user_info?.user_id;
      const uid =
        rawUid !== undefined && rawUid !== null ? String(rawUid).trim() : "";
      return {
        comment_id: cid || String(toInt(c?.comment_id_str, 0)),
        text,
        author_name: cleanText(
          c?.user_name ?? c?.author_name ?? c?.nickname ?? c?.user_info?.name,
          80,
        ),
        like_count: toInt(c?.digg_count ?? c?.digg_cnt ?? c?.like_count, 0),
        reply_count: toInt(c?.reply_count ?? c?.reply_num, 0),
        ...(uid && uid.length <= 32 ? { author_user_id: uid } : {}),
        ...(Number.isFinite(pi) && c?.para_index !== undefined
          ? { para_index: pi }
          : {}),
      };
    })
    .filter((x: any): x is NonNullable<typeof x> => Boolean(x && x.comment_id));
  const totalRaw = d?.common_list_info?.total ?? d?.total ?? d?.total_count;
  const scoreExtra = d?.extra ?? {};
  const rawCursor = d?.common_list_info?.cursor ?? d?.cursor ?? d?.next_cursor;
  const rawHasMore = d?.common_list_info?.has_more ?? d?.has_more;
  return {
    comments: items,
    total: totalRaw !== undefined ? toInt(totalRaw, items.length) : undefined,
    hasMore:
      typeof rawHasMore === "boolean"
        ? rawHasMore
        : rawHasMore === 1
          ? true
          : rawHasMore === 0
            ? false
            : undefined,
    score_summary:
      scoreExtra.score_cnt !== undefined || scoreExtra.score_text !== undefined
        ? {
            score_count: toInt(scoreExtra.score_cnt, 0),
            score_text: cleanText(scoreExtra.score_text, 80),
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
  if (excerptMode) {
    const arr = d?.excerpt_data || d?.list || (Array.isArray(d) ? d : []);
    for (const x of Array.isArray(arr) ? arr : []) {
      const t = cleanText(
        x?.content ?? x?.excerpt ?? x?.abstract ?? x?.para_content,
        1000,
      );
      if (!t) continue;
      const pi = Number(x?.para_index);
      out.push({
        text: t,
        ...(Number.isFinite(pi) && x?.para_index !== undefined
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
    d?.op_topic ||
    d?.user_topic ||
    d?.topic_list ||
    (Array.isArray(d) ? d : []);
  const out: { topic_id: string; title: string }[] = [];
  for (const t of Array.isArray(arr) ? arr : []) {
    const id = String(t?.topic_id ?? t?.id ?? "");
    const title = cleanText(t?.title ?? t?.topic_title ?? t?.name, 100);
    if (id && title) out.push({ topic_id: id, title });
  }
  return out.slice(0, 50);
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
