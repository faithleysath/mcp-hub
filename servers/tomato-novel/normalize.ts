/**
 * Normalizers for the novel-sound `/api/v1/*` responses.
 *
 * The loopback API returns upstream-shaped payloads: 100–200 field objects,
 * numeric strings, embedded JSON strings, and deeply nested card trees. The MCP
 * tools return compact, LLM-friendly summaries instead of those raw payloads.
 *
 * Field priority and semantics are ported from the Flutter app's models
 * (`lib/models/media_item.dart`, `book_detail.dart`,
 * `book_comment.dart`, `chapter_ideas.dart`) from novel-sound 1.0.207.
 */

export type JsonObject = Record<string, any>;

export function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Best-effort scalar → trimmed string (never "[object Object]"). */
export function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export function int(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max).trimEnd()}…`;
}

function compact<T extends JsonObject>(obj: T): T {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === 'string' && value.length === 0) continue;
    out[key] = value;
  }
  return out as T;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const s = text(value);
    if (s) return s;
  }
  return '';
}

function firstInt(...values: unknown[]): number | null {
  for (const value of values) {
    const n = int(value);
    if (n !== null) return n;
  }
  return null;
}

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    const n = numberValue(value);
    if (n !== null) return n;
  }
  return null;
}

function asRecordOrJson(value: unknown): JsonObject | null {
  const direct = asObject(value);
  if (direct) return direct;
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * `category_schema` arrives either as an embedded JSON string, an array, or a
 * comma-separated text. Extract the human-readable names.
 */
export function categoryNames(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    const names = raw
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        const obj = asObject(entry);
        return obj ? text(obj.name) : '';
      })
      .filter(Boolean);
    if (names.length) return [...new Set(names)];
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const names = parsed
          .map((entry) => (asObject(entry) ? text((entry as JsonObject).name) : ''))
          .filter(Boolean);
        if (names.length) return [...new Set(names)];
      }
    } catch {
      // fall through to text splitting
    }
    const quoted = [...raw.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
    if (quoted.length) return [...new Set(quoted)];
    return [...new Set(raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean))];
  }
  return [];
}

function splitTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((v) => text(v)).filter(Boolean))];
  }
  const s = text(raw);
  if (!s) return [];
  return [...new Set(s.split(/[,，]/).map((v) => v.trim()).filter(Boolean))];
}

export interface MediaSummary {
  kind: 'book';
  id: string;
  title: string;
  author?: string;
  cover?: string;
  abstract?: string;
  category?: string;
  categories?: string[];
  tags?: string[];
  score?: number;
  chapter_count?: number;
  word_count?: number;
  read_count?: string;
  read_label?: string;
  status?: string;
  source?: string;
  [key: string]: unknown;
}

function nonNovel(x: JsonObject) {
  const genre = int(x.genre);
  return (x.kind && !['book', 'novel', '小说'].includes(text(x.kind))) ||
    genre === 4 || genre === 205 || (genre === 1 && int(x.genre_type) === 110) ||
    [x.video_id, x.series_id, x.series_id_str, x.album_id, x.comic_id, x.manga_id]
      .some(value => !['', '0'].includes(text(value)));
}

const BOOK_STATUS: Record<number, string> = { 0: 'completed', 1: 'ongoing', 4: 'hiatus' };

/**
 * Normalize one media card. Mirrors the priority rules of
 * `MediaItem.fromRaw()` closely enough for discovery, while dropping the
 * 150+ tracking/reporting fields that are useless to an MCP client.
 */
export function normalizeMediaItem(rawInput: JsonObject): MediaSummary | null {
  const raw = rawInput;
  const bd = asObject(raw.book_data) ?? raw;

  if ([raw, bd].some(nonNovel)) return null;
  const kind = 'book';
  const id = firstText(raw.book_id, bd.book_id, raw.id, raw.item_id);

  if (!id) return null;

  const highlightTitle = text(asRecordOrJson(raw.search_high_light)?.title?.text);
  const title = firstText(
    highlightTitle,
    raw.title,
    raw.name,
    raw.raw_book_name,
    bd.book_name,
    bd.title,
    bd.name,
    raw.book_name,
    raw.cell_name,
  );

  const cover = firstText(
    raw.thumb_url,
    raw.cover,
    raw.cover_url,
    raw.poster,
    raw.cover_primary_color,
    bd.detail_page_thumb_url,
    bd.thumb_url,
    bd.cover,
    bd.cover_url,
    bd.poster,
  );

  const author = firstText(raw.author, raw.author_name, bd.author, bd.author_name);
  const abstract = firstText(
    raw.intro,
    raw.abstract,
    bd.abstract,
    bd.book_abstract_v2,
    raw.book_abstract_v2,
  );
  const category = firstText(raw.category, bd.category);
  const cats = categoryNames(raw.category_schema ?? bd.category_schema);
  const tags = splitTags(raw.pure_category_tags ?? bd.pure_category_tags ?? raw.tags ?? bd.tags);

  const rawScore = firstNumber(raw.score, bd.score);
  const score = rawScore !== null && rawScore > 0 && rawScore <= 10 ? rawScore : null;

  const chapterCount = firstInt(
    bd.serial_count,
    bd.content_chapter_number,
    raw.serial_count,
  );
  const wordCount = firstInt(bd.word_number, raw.word_number);
const statusCode=firstInt(bd.creation_status,raw.creation_status);const status=statusCode===null?'unknown':BOOK_STATUS[statusCode]??'unknown';

  const readCount = firstText(bd.read_count, raw.read_count);
  const readLabel = firstText(
    bd.sub_info,
    bd.read_cnt_text,
    raw.sub_info,
    raw.read_cnt_text,
    raw.rec_text,
    bd.rec_text,
  );

  const summary = compact({
    kind,
    id,
    title,
    author,
    cover,
    abstract: abstract ? truncate(abstract, 160) : '',
    category,
    categories: cats,
    tags: tags.length && !cats.length ? tags.slice(0, 8) : undefined,
    score,
    chapter_count: chapterCount ?? undefined,
    word_count: wordCount ?? undefined,
    read_count: readCount,
    read_label: readLabel,
    status,
    source: firstText(raw.source, bd.source),
  });

  return summary as unknown as MediaSummary;
}

/** Does this search cell carry a media identity? (not an author/user or nested container card) */
function isSearchMediaNode(cell: JsonObject): boolean {
  if (asObject(cell.author_info) || cell.author_info) return false;
  // Section/community entry cells (e.g. show_type 152 with cell_data/topic_data)
  // put module IDs in `book_id` and section labels in `cell_name`, not media works.
  if (asArray(cell.cell_data).length || asArray(cell.topic_data).length) return false;
const idKeys=['book_id','item_id','id'];
  if (!idKeys.some((key) => text(cell[key]) !== '')) return false;
  return firstText(
    cell.title,
    cell.name,
    cell.raw_book_name,
    cell.book_name,
    asRecordOrJson(cell.search_high_light)?.title?.text,
  ) !== '';
}

/**
 * Flatten a `/api/v1/search` tab's `data` list into media summaries.
 * Mirrors `parseSearchTabs` in `lib/models/media_item.dart`: a cell may carry
 * `book_data` arrays, or be a flat media record itself.
 */
function stripEmTags(raw: string): string {
  return raw.replace(/<\/?em>/gi, '').replace(/\s+/g, ' ').trim();
}

function extractFulltextMatches(cell: JsonObject): JsonObject[] | undefined {
  const para = asObject(cell.search_para_item);
  if (!para) return undefined;
  const hitType = int(para.content_hit_type);
  const itemId = text(para.item_id);
  // Only expose matches when upstream confirms a real content hit (content_hit_type === 3 or valid item_id).
  if (hitType !== 3 && !/^\d{1,24}$/.test(itemId)) return undefined;
  const hl = asObject(asRecordOrJson(cell.search_high_light)?.content);
  const snippetRaw = firstText(hl?.text, hl?.rich_text, para.rich_text, para.text);
  const snippet = snippetRaw ? truncate(stripEmTags(snippetRaw), 260) : '';
  const entry = compact({
    item_id: itemId || undefined,
    chapter_order: int(para.order) ?? undefined,
    paragraph_id: int(para.paragraph_id) ?? undefined,
    snippet: snippet || undefined,
  });
  return Object.keys(entry).length ? [entry] : undefined;
}

export function collectSearchItems(data: unknown, fulltext = false): MediaSummary[] {
  const out: MediaSummary[] = [];
  const seen = new Set<string>();
  const add = (raw: JsonObject, sourceCell?: JsonObject) => {
    const item = normalizeMediaItem(raw);
    if (!item) return;
    if (fulltext) {
      const matches = extractFulltextMatches(sourceCell ?? raw);
      if (matches) item.matches = matches;
    }
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  for (const rawCell of asArray(data)) {
    const cell = asObject(rawCell);
    if (!cell) continue;
    const bookData = asArray(cell.book_data);
    if (bookData.length) {
      for (const child of bookData) {
        const childObj = asObject(child);
        if (!childObj) continue;
        add({ ...cell, ...childObj, book_data: childObj }, cell);
      }
      continue;
    }
    if (isSearchMediaNode(cell)) add(cell, cell);
  }
  return out;
}

/**
 * Recursively find media cards in an arbitrary card tree (homepages, rank
 * boards). Ported from `parseMediaItems` in media_item.dart.
 */
export function collectMediaFromTree(payload: unknown): MediaSummary[] {
  const out: MediaSummary[] = [];
  const seen = new Set<string>();

const identityKeys=['book_id'];

  const add = (raw: JsonObject) => {
    // A tree walk meets plenty of UI-only records that happen to carry an
    // `id`/`item_id`. Requiring a title keeps those out of the media list.
    const item = normalizeMediaItem(raw);
    if (!item || !item.title) return;
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };

  const visit = (value: unknown, depth: number) => {
    if (depth > 14 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child, depth + 1);
      return;
    }
    const map = asObject(value);
    if (!map) return;

    if (identityKeys.some((key) => text(map[key]) !== '')) {
      // Media cards may be plain records (rank entries, direct book cards).
      add(map);
    }

    for (const child of Object.values(map)) visit(child, depth + 1);
  };

  visit(payload, 0);
  return out;
}

export class ToolError extends Error {
  constructor(readonly code: string, message: string, readonly next_action: string, readonly retryable = false) {
    super(message);
  }
}

export interface SearchSummary {
  tab_type: number;
  tab_title: string;
  query: string;
  items: MediaSummary[];
  has_more: boolean;
  next_offset: number | null;
  tabs?: { tab_type: number; title: string }[];
  unfiltered_next_offset?: number;
}

export function normalizeSearchResponse(payload: JsonObject, args: {
  tab_type: number; query: string; offset: number;
  include_cover: boolean; include_tabs: boolean;
  min_word_count?: number; min_score?: number;
}): SearchSummary {
  const { tab_type: tabType, query } = args;
  const tabsRaw = asArray(payload.search_tabs);

  const selected = tabsRaw.map((e) => asObject(e)).find((tab) => tab !== null && int(tab.tab_type) === tabType)
    ?? tabsRaw.map((e) => asObject(e)).find((tab) => tab !== null && text(tab.title) === SEARCH_TAB_TITLE[tabType]);

  if (!selected) throw new ToolError('tab_unavailable', 'Search tab unavailable', 'Use the book tab');

  const page = collectSearchItems(selected.data, tabType === 5);
  const items = page.filter(item =>
    (args.min_word_count === undefined || (item.word_count ?? 0) >= args.min_word_count) &&
    (args.min_score === undefined || (item.score ?? 0) >= args.min_score));
  if (!args.include_cover) for (const item of items) delete item.cover;

  const next = int(selected.next_offset);
  const canAdvance = selected.has_more === true && page.length > 0 &&
    next !== null && next > args.offset && next <= 10_000_000;
  const more = canAdvance && items.length > 0;
  return {
    tab_type: tabType,
    tab_title: text(selected.title) || SEARCH_TAB_TITLE[tabType] || '',
    query,
    items,
    has_more: more,
    next_offset: more ? next : null,
    ...(canAdvance && !more ? { unfiltered_next_offset: next } : {}),
    ...(args.include_tabs ? { tabs: tabsRaw.filter(v=>[3,5].includes(Number(asObject(v)?.tab_type))).map(entry => {
      const tab = asObject(entry) ?? {};
      return { tab_type: int(tab.tab_type) ?? 0, title: text(tab.title) };
    }) } : {}),
  };
}

export const SEARCH_TAB_TITLE: Record<number, string> = {
3:'书籍',5:'全文',
};



function resolveDetailData(payload: JsonObject): JsonObject | null {
  let data = asObject(payload.data) ?? payload;
  if (data && !data.book_id && !data.book_name && asObject(data.data)) {
    data = asObject(data.data)!;
  }
  return data;
}

export function normalizeBookDetail(payload: JsonObject): JsonObject {
  const data = resolveDetailData(payload) ?? {};
  if (nonNovel(data)) throw new ToolError('book_unavailable', 'Novel unavailable', 'Use a novel ID from search_works');
  const authorInfo = asObject(data.author_info) ?? {};
  const cats = categoryNames(data.category_schema);
  const tags = splitTags(data.tags);
  const statusCode = int(data.creation_status);
  const score = numberValue(data.score);

  return compact({
    id: text(data.book_id),
    title: text(data.book_name),
    author: {
      name: firstText(authorInfo.user_name, data.author),
      id: firstText(authorInfo.user_id, data.author_id),
      avatar: firstText(authorInfo.user_avatar, authorInfo.expand_user_avatar),
      description: text(authorInfo.description),
      can_follow: authorInfo.can_follow === true,
    },
    abstract: text(data.abstract),
    cover: firstText(data.detail_page_thumb_url, data.thumb_url, data.expand_thumb_url),
    category: firstText(data.category, cats[0]),
    categories: cats,
    tags,
    score: score !== null && score > 0 && score <= 10 ? score : undefined,
    status: statusCode === null ? 'unknown' : BOOK_STATUS[statusCode] ?? 'unknown',
    creation_status: statusCode ?? undefined,
    word_count: int(data.word_number) ?? undefined,
    chapter_count: firstInt(data.serial_count, data.content_chapter_number) ?? undefined,
    read_count: text(data.read_count),
    read_label: firstText(data.sub_info, data.read_cnt_text, data.read_cnt_fallback_text),
    listen_count: int(data.listen_count) ?? undefined,
    first_chapter_id: text(data.first_chapter_item_id),
    first_chapter_title: text(data.first_chapter_title),
    last_chapter_id: text(data.last_chapter_item_id),
    last_chapter_title: text(data.last_chapter_title),
    last_update_time: int(data.last_publish_time) ?? undefined,
    source: text(data.source),
    author_id: firstText(data.author_id, authorInfo.user_id),
  });
}

export interface DirectoryChapter {
  index: number;
  item_id: string;
  title: string;
  volume: string;
  word_count?: number;
  version?: string;
}

export interface DirectorySummary {
  book_id: string;
  book_title: string;
  author: string;
  cover: string;
  total_chapters: number;
  offset: number;
  returned: number;
  has_more: boolean;
  next_offset: number | null;
  chapters: DirectoryChapter[];
}

export interface DirectoryVolume {
  volume: string;
  start_index: number;
  end_index: number;
  chapter_count: number;
  first_item_id: string;
  first_title: string;
  last_item_id: string;
  last_title: string;
}

export interface DirectoryOptions {
  offset?: number;
  limit?: number;
  view?: 'chapters' | 'outline';
  order?: 'asc' | 'desc';
  index?: number;
  item_id?: string;
  title_query?: string;
  around?: number;
}

function mapDirectoryChapter(entry: unknown, index: number): DirectoryChapter | null {
  const ch = asObject(entry);
  if (!ch) return null;
  return compact({
    index,
    item_id: firstText(ch.item_id, ch.itemId, ch.id),
    title: firstText(ch.title, ch.name),
    volume: text(ch.volume_name),
    word_count: int(ch.chapter_word_number) ?? undefined,
    version: text(ch.version) || undefined,
  });
}

function parseAllDirectoryChapters(payload: JsonObject): {
  bookInfo: JsonObject;
  all: DirectoryChapter[];
} {
  const data = asObject(payload.data) ?? {};
  const rawList = asArray(data.item_data_list);
  const bookInfo = asObject(data.book_info) ?? {};
  const all: DirectoryChapter[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const mapped = mapDirectoryChapter(rawList[i], i + 1);
    if (mapped) all.push(mapped);
  }
  return { bookInfo, all };
}

export function findChapterNav(payload: JsonObject, itemId: string): JsonObject | undefined {
  const { all } = parseAllDirectoryChapters(payload);
  const pos = all.findIndex((c) => c.item_id === itemId);
  if (pos < 0) return undefined;
  const cur = all[pos];
  const prev = pos > 0 ? all[pos - 1] : undefined;
  const next = pos + 1 < all.length ? all[pos + 1] : undefined;
  return compact({
    index: cur.index,
    total_chapters: all.length,
    volume: cur.volume || undefined,
    prev_item_id: prev?.item_id || undefined,
    prev_title: prev?.title || undefined,
    next_item_id: next?.item_id || undefined,
    next_title: next?.title || undefined,
  });
}

export function normalizeDirectory(
  payload: JsonObject,
  bookId: string,
  offset = 0,
  limit = 25,
  options: DirectoryOptions = {},
): JsonObject {
  const data = asObject(payload.data) ?? {};
  const rawList = asArray(data.item_data_list);
  const bookInfo = asObject(data.book_info) ?? {};
  const total = rawList.length;
  const base = {
    book_id: bookId,
    book_title: text(bookInfo.book_name),
    author: text(bookInfo.author),
    cover: firstText(bookInfo.detail_page_thumb_url, bookInfo.thumb_url),
    total_chapters: total,
  };

  const view = options.view ?? 'chapters';
  const order = options.order ?? 'asc';

  // Fast path: standard chapter pagination slices rawList BEFORE reading off-page entries.
  const hasLocator =
    options.index !== undefined ||
    options.item_id !== undefined ||
    options.title_query !== undefined;
  if (view === 'chapters' && !hasLocator) {
    const start = Math.max(0, Math.min(offset, total));
    const end = Math.min(total, start + limit);
    const chapters: DirectoryChapter[] = [];
    if (order === 'desc') {
      for (let i = start; i < end; i++) {
        const realPos = total - 1 - i;
        const mapped = mapDirectoryChapter(rawList[realPos], realPos + 1);
        if (mapped) chapters.push(mapped);
      }
    } else {
      for (let i = start; i < end; i++) {
        const mapped = mapDirectoryChapter(rawList[i], i + 1);
        if (mapped) chapters.push(mapped);
      }
    }
    return {
      ...base,
      view: 'chapters',
      order,
      offset: start,
      returned: chapters.length,
      has_more: end < total,
      next_offset: end < total ? end : null,
      chapters,
    };
  }

  const { all } = parseAllDirectoryChapters(payload);

  if (view === 'outline') {
    const volumes: DirectoryVolume[] = [];
    for (const ch of all) {
      const volName = ch.volume || '正文';
      const last = volumes.at(-1);
      if (last && last.volume === volName) {
        last.end_index = ch.index;
        last.chapter_count++;
        last.last_item_id = ch.item_id;
        last.last_title = ch.title;
      } else {
        volumes.push({
          volume: volName,
          start_index: ch.index,
          end_index: ch.index,
          chapter_count: 1,
          first_item_id: ch.item_id,
          first_title: ch.title,
          last_item_id: ch.item_id,
          last_title: ch.title,
        });
      }
    }
    const orderedVols = order === 'desc' ? [...volumes].reverse() : volumes;
    const start = Math.max(0, Math.min(offset, orderedVols.length));
    const slicedVols = orderedVols.slice(start, start + limit);
    const end = start + slicedVols.length;
    return {
      ...base,
      view: 'outline',
      order,
      total_volumes: orderedVols.length,
      offset: start,
      returned: slicedVols.length,
      has_more: end < orderedVols.length,
      next_offset: end < orderedVols.length ? end : null,
      volumes: slicedVols,
      chapters: [],
    };
  }

  // Locator mode (index / item_id / title_query)
  let pos = -1;
  if (options.index !== undefined) {
    pos = all.findIndex((c) => c.index === options.index);
  } else if (options.item_id !== undefined) {
    pos = all.findIndex((c) => c.item_id === options.item_id);
  } else if (options.title_query !== undefined) {
    const q = options.title_query.trim().toLowerCase();
    pos = all.findIndex((c) => (c.title || '').toLowerCase().includes(q));
  }
  if (pos < 0) {
    return {
      ...base,
      view: 'chapters',
      order,
      offset: 0,
      returned: 0,
      has_more: false,
      next_offset: null,
      matched_index: null,
      prev_item_id: null,
      next_item_id: null,
      chapters: [],
    };
  }
  const around = options.around ?? 5;
  const winStart = Math.max(0, pos - around);
  const winEnd = Math.min(all.length, pos + around + 1);
  const slice = all.slice(winStart, winEnd);
  const ordered = order === 'desc' ? [...slice].reverse() : slice;
  const curOffset = order === 'desc' ? all.length - winEnd : winStart;
  const hasMore = order === 'desc' ? winStart > 0 : winEnd < all.length;
  const nextOffset = hasMore
    ? order === 'desc'
      ? all.length - winStart
      : winEnd
    : null;
  return {
    ...base,
    view: 'chapters',
    order,
    offset: curOffset,
    returned: ordered.length,
    has_more: hasMore,
    next_offset: nextOffset,
    matched_index: all[pos].index,
    matched_item_id: all[pos].item_id,
    prev_item_id: pos > 0 ? all[pos - 1].item_id : null,
    next_item_id: pos + 1 < all.length ? all[pos + 1].item_id : null,
    chapters: ordered,
  };
}

/** HTML → plain text for `/api/v1/chapters/{id}/novel` content. */
export function htmlToText(html: string, includeImages = false): string {
  const decode = (s: string) =>
    s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)));

  let out = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '');

  if (includeImages) {
    out = out.replace(/<img\b[^>]*?src\s*=\s*["']([^"']+)["'][^>]*>/gi, (_, src) => `\n[插图] ${src}\n`);
  } else {
    out = out.replace(/<img\b[^>]*>/gi, '');
  }

  out = out
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<\/div\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  out = decode(out);
  return out
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeChapterContent(payload: JsonObject, itemId: string, maxChars: number, includeImages: boolean, format: 'text' | 'html', offset = 0): JsonObject {
  const data = asObject(payload.data) ?? {};
  const title = text(data.title);
  const raw = text(data.content);
  const decrypted = data.content_decrypted === true;
  const full = format === 'html' ? raw : htmlToText(raw, includeImages);
  return { item_id: firstText(data.item_id, itemId), title, content_decrypted: decrypted, format,
    ...contentPage(full, offset, maxChars) };
}

export function contentPage(full: string, offset: number, limit: number) {
  const content = full.slice(offset, offset + limit);
  const end = offset + content.length;
  const more = end < full.length;
  return { content, offset, returned_chars: content.length, total_chars: full.length,
    truncated: more, has_more: more, next_offset: more ? end : null };
}

export function anchorPage(full: string, anchor: string, occurrence = 1, contextChars = 600) {
  const needle = anchor.trim();
  const positions: number[] = [];
  if (needle) {
    let from = 0;
    while (from <= full.length) {
      const idx = full.indexOf(needle, from);
      if (idx < 0) break;
      positions.push(idx);
      from = idx + Math.max(1, needle.length);
    }
    if (!positions.length) {
      const lowerFull = full.toLowerCase();
      const lowerNeedle = needle.toLowerCase();
      let fromCi = 0;
      while (fromCi <= lowerFull.length) {
        const idx = lowerFull.indexOf(lowerNeedle, fromCi);
        if (idx < 0) break;
        positions.push(idx);
        fromCi = idx + Math.max(1, lowerNeedle.length);
      }
    }
  }
  const targetIdx = occurrence - 1;
  if (!positions.length || targetIdx >= positions.length) {
    return {
      content: '',
      offset: 0,
      returned_chars: 0,
      total_chars: full.length,
      truncated: false,
      has_more: false,
      next_offset: null,
      anchor_matched: false,
      occurrence,
      total_occurrences: positions.length,
      message: positions.length
        ? `Only ${positions.length} matches. Choose a lower occurrence than ${occurrence}.`
        : 'Anchor not found in this chapter. Try another phrase.',
    };
  }
  const matchPos = positions[targetIdx];
  const start = Math.max(0, matchPos - contextChars);
  const end = Math.min(full.length, matchPos + needle.length + contextChars);
  const content = full.slice(start, end);
  return {
    content,
    offset: start,
    returned_chars: content.length,
    total_chars: full.length,
    truncated: start > 0 || end < full.length,
    has_more: end < full.length,
    next_offset: end < full.length ? end : null,
    anchor_matched: true,
    anchor_offset: matchPos,
    occurrence,
    total_occurrences: positions.length,
  };
}

export function normalizeBookComments(payload: JsonObject, count: number, offset: number): JsonObject {
  let data = asObject(payload.data) ?? {};
  if (!Array.isArray(data.comment) && asObject(data.data)) data = asObject(data.data)!;
  const comments: JsonObject[] = [];
  for (const raw of asArray(data.comment)) {
    const c = asObject(raw);
    if (!c) continue;
    const user = asObject(c.user_info) ?? {};
    comments.push(
      compact({
        id: text(c.comment_id),
        text: text(c.text),
        score: int(c.score) ?? undefined,
        digg_count: int(c.digg_count) ?? undefined,
        reply_count: int(c.reply_count) ?? undefined,
        user_name: firstText(user.user_name, user.name),
        is_author: user.is_author === true ? true : undefined,
        has_author_digg: c.has_author_digg === true ? true : undefined,
        created_at: int(c.create_timestamp) ?? undefined,
        replied: c.has_reply === true ? true : undefined,
      }),
    );
  }
  return compact({
    total: int(data.comment_cnt) ?? undefined,
    score_count: int(data.score_cnt) ?? undefined,
    score_context: text(data.context),
    offset,
    count,
    has_more: data.has_more === true,
    next_offset: int(data.next_offset) ?? undefined,
    comments,
  });
}

export function normalizeChapterReviews(payload: JsonObject): JsonObject {
  const code = int(payload.code);
  if (code === 103001 || code === 1301008) {
    return { available: false, paragraphs: [], total: 0 };
  }
  const data = asObject(payload.data) ?? {};
  const buckets = asObject(data.data) ?? {};
  const paragraphs: JsonObject[] = [];
  let total = 0;
  for (const [key, value] of Object.entries(buckets)) {
    const paraIndex = Number.parseInt(key, 10);
    const bucket = asObject(value);
    if (!Number.isFinite(paraIndex) || !bucket) continue;
    const count = int(bucket.count) ?? 0;
    total += count;
    if (count <= 0) continue;
    const ids = asArray(bucket.infos)
      .map((info) => text(asObject(info)?.comment_id))
      .filter(Boolean);
    paragraphs.push(
      compact({
        paragraph_index: paraIndex,
        count,
        comment_ids: ids,
        is_author: bucket.is_author_comment === true ? true : undefined,
      }),
    );
  }
  paragraphs.sort((a, b) => Number(a.paragraph_index) - Number(b.paragraph_index));
  return compact({
    available: paragraphs.length > 0,
    item_version: text(data.item_version),
    total,
    paragraphs: paragraphs.slice(0, 120),
    ...(paragraphs.length > 120 ? {truncated:true, returned:120, has_more:false, next_offset:null} : {}),
    paragraphs_truncated: paragraphs.length > 120 ? true : undefined,
  });
}

/** Find the first map carrying `rank_with_category_data`. */
export function findRankCard(node: unknown): { rankId: string; rankData: JsonObject } | null {
  const visit = (value: unknown, depth: number): { rankId: string; rankData: JsonObject } | null => {
    if (depth > 14 || value === null || value === undefined) return null;
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = visit(child, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const map = asObject(value);
    if (!map) return null;
    const rankData = asObject(map.rank_with_category_data);
    if (rankData) {
      const searchId = (obj: unknown, d: number): string => {
        if (d > 12 || obj === null || obj === undefined) return '';
        if (Array.isArray(obj)) return '';
        const o = asObject(obj);
        if (!o) return '';
        const direct = firstText(o.cell_id_str, o.cell_id);
        if (direct) return direct;
        for (const child of Object.values(o)) {
          const found = searchId(child, d + 1);
          if (found) return found;
        }
        return '';
      };
      return { rankId: searchId(map, 0), rankData };
    }
    for (const child of Object.values(map)) {
      const found = visit(child, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return visit(node, 0);
}

export function normalizeRankCatalog(payload: JsonObject): JsonObject {
  const card = findRankCard(payload);
  if (!card) return { available: false, rank_id: '', ranks: [], categories: [] };
  const ranks = asArray(card.rankData.rank_algo_list)
    .map((entry) => {
      const r = asObject(entry) ?? {};
      return { name: text(r.rank_name), algo_type: int(r.rank_algo) };
    })
    .filter((r) => r.name && r.algo_type !== null);
  const categories = asArray(card.rankData.sub_info_list)
    .map((entry) => {
      const c = asObject(entry) ?? {};
      return { id: text(c.info_id) || '0', name: text(c.info_name) };
    })
    .filter((c) => c.name);
  return { available: true, rank_id: card.rankId, ranks, categories };
}

export function normalizeRankBoard(payload: JsonObject, offset: number): JsonObject {
  const data = asObject(payload.data) ?? {};
  const cellView = asObject(data.cell_view) ?? {};
  const items = collectMediaFromTree(cellView.cell_data);
  const withRank = items.map((item, index) => ({ rank: offset + index + 1, ...item }));
  return compact({
    offset,
    count: withRank.length,
    has_more: data.has_more === true,
    next_offset: int(data.next_offset) ?? undefined,
    session_id: text(data.session_id),
    items: withRank,
  });
}

// Match PR #648 discovery.rs: only forward fields from the landing link.
const selectionFields = new Map([
  ['categoryId', 'category_id'],
  ['category_type', 'category_type'],
  ['genreType', 'genre_type'],
  ['gender', 'query_gender'],
  ['selected_items', 'selected_items'],
  ['selected_item_from_front_page', 'selected_item_from_front_page'],
]);

function categorySelection(link: string): string | undefined {
  if (!/^dragon1967:\/\/categorySearch(?:\/|\?)/i.test(link)) return;
  const params = new URLSearchParams();
  for (const [key, value] of new URL(link).searchParams) {
    const field = selectionFields.get(key);
    if (field) params.set(field, value);
  }
  const selected = params.get('selected_items');
  if (
    !selected?.trim() ||
    new TextEncoder().encode(selected).length > 256 ||
    !['7', '8', '2', '3'].includes(params.get('category_type') ?? '')
  )
    return;
  const token = params.toString();
  return token.length <= 1024 ? token : undefined;
}

export function normalizeCategorySelections(payload: JsonObject, tab: number): JsonObject {
  const data = asObject(payload.data);
  if (!data) throw new ToolError('invalid_response', 'Missing category data', 'Retry later', true);
  const channels = asArray(asObject(data.category_tab_config)?.tab_list).map(asObject);
  const tabs = channels.flatMap((row) =>
    row && text(row.tab_name) ? [{ name: text(row.tab_name), value: text(row.category_tab) }] : [],
  );
  const current = asObject(data.category_tab_data);
  const cells = (int(current?.category_tab) ?? tab) === tab ? current?.cell_data : undefined;
  const categories: JsonObject[] = [];
  const dims: JsonObject[] = [];
  const groups = asArray(cells ?? channels.find((row) => int(row?.category_tab) === tab)?.cell_data);
  for (const [index, raw] of groups.entries()) {
    const cell = asObject(raw);
    const name = text(cell?.cell_name);
    if (['口碑', '口味', '状态', '篇幅', '时间'].includes(name)) continue;
    const dim = name ? String(index + 1) : '';
    const before = categories.length;
    for (const atom of asArray(cell?.atom_data)) {
      const tile = asObject(asObject(atom)?.category_data);
      if (!tile || !text(tile.name)) continue;
      const selection = categorySelection(text(tile.category_landpage_url));
      if (selection)
        categories.push({
          id: text(tile.category_id),
          name: text(tile.name),
          dim,
          hot: int(tile.tag) === 1,
          selection,
        });
    }
    if (dim && categories.length > before) dims.push({ name, value: dim });
  }
  return {
    categories,
    tabs,
    dims,
    available: categories.length > 0,
    ...(categories.length ? {} : { message: 'No selection token available. Switch channels or retry later. Do not substitute a category ID.' }),
  };
}

export function normalizeCategory(payload: JsonObject): JsonObject {
  const data = asObject(payload.data) ?? {};
  const down = asArray(data.down_category).map((entry) => {
    const c = asObject(entry) ?? {};
    return compact({
      id: text(c.id),
      name: text(c.name),
      book_num: int(c.book_num) ?? undefined,
      cover: text(c.cover),
      description: text(c.description),
      genre_type: int(c.genre_type) ?? undefined,
      book_type: int(c.book_type) ?? undefined,
    });
  });

  // The wasm 1.0.34 source serves the newer category-front shape
  // (`category_tab_data.cell_data[].atom_data[].category_data`) instead of the
  // legacy `down_category[]` list. Normalize both to the same `categories[]`.
  let categories: JsonObject[] = down;
  if (!categories.length) {
    const tabData = asObject(data.category_tab_data) ?? {};
    for (const cellRaw of asArray(tabData.cell_data)) {
      const cell = asObject(cellRaw) ?? {};
      const group = text(cell.cell_name);
      for (const atomRaw of asArray(cell.atom_data)) {
        const atom = asObject(atomRaw) ?? {};
        const cd = asObject(atom.category_data) ?? {};
        const name = text(cd.name);
        if (!name) continue;
        categories.push(
          compact({
            id: text(cd.category_id),
            name,
            group,
            category_type: int(cd.category_type) ?? undefined,
          }),
        );
      }
    }
  }

  const hot = asArray(data.hot_category).map((entry) => {
    const c = asObject(entry) ?? {};
    return compact({ id: text(c.id), name: text(c.name) });
  });
  const tabConfig = asObject(data.category_tab_config) ?? {};
  const tabs = asArray(tabConfig.tab_list).map((entry) => {
    const t = asObject(entry) ?? {};
    return compact({ category_tab: int(t.category_tab) ?? undefined, name: text(t.tab_name) });
  });

  return compact({
    categories,
    hot_categories: hot,
    rule: data.rule ?? undefined,
    tabs,
  });
}

export function normalizeHotSearch(payload: JsonObject): JsonObject {
  const topics: JsonObject[] = [];
  for (const cellRaw of asArray(payload.data)) {
    const cell = asObject(cellRaw) ?? {};
    for (const tagRaw of asArray(cell.search_tag_data)) {
      const tag = asObject(tagRaw) ?? {};
      const title = firstText(tag.tag_title, tag.title);
      if (!title) continue;
      topics.push(
        compact({
          title,
          hot: text(tag.tag_attached),
          reason: text(tag.recommend_info),
          tag: text(tag.tag_type),
          source_id: text(tag.search_source_id),
          url: text(tag.tag_url),
        }),
      );
    }
  }
  return { topics };
}

export function normalizeAuthor(payload: JsonObject): JsonObject {
  const data = asObject(payload.data) ?? {};
  const works = asArray(data.author_book_info).map((entry) => {
    const b = asObject(entry) ?? {};
    const cats = categoryNames(b.category_schema);
    return compact({
      id: text(b.book_id),
      title: text(b.book_name),
      author: text(b.author),
      cover: firstText(b.thumb_url, b.cover),
      abstract: b.abstract ? truncate(text(b.abstract), 160) : '',
      category: firstText(b.category, cats[0]),
      score: numberValue(b.score) ?? undefined,
      read_count: text(b.read_count),
      read_label: firstText(b.sub_info, b.read_cnt_text),
      creation_status: int(b.creation_status) ?? undefined,
      word_count: int(b.word_number) ?? undefined,
      chapter_count: int(b.serial_count) ?? undefined,
    });
  });
  const titles = asArray(data.user_title_infos)
    .map((entry) => text(asObject(entry)?.title_text))
    .filter(Boolean);
  return compact({
    user_id: text(data.user_id),
    name: text(data.user_name),
    avatar: firstText(data.user_avatar, data.expand_user_avatar),
    description: firstText(data.description, data.author_desc),
    follower_count: int(data.fans_num) ?? undefined,
    work_count: int(data.author_book_num) ?? undefined,
    level: titles[0],
    works,
  });
}

/** Normalize a `/api/v1/books/{id}/related` payload. */
/**
 * Last-resort recursive text lookup, mirroring `_extractChapterText` in
 * api_client.dart (used for legacy text-only chapter responses).
 */
export function extractTextFromAny(payload: unknown): string {
  const visit = (value: unknown, depth: number): string => {
    if (depth > 7 || value === null || value === undefined) return '';
    const map = asObject(value);
    if (map) {
      for (const key of ['content', 'text', 'article_content', 'body']) {
        const candidate = map[key];
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
      }
      for (const child of Object.values(map)) {
        const found = visit(child, depth + 1);
        if (found) return found;
      }
      return '';
    }
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = visit(child, depth + 1);
        if (found) return found;
      }
    }
    return '';
  };
  return visit(payload, 0);
}
