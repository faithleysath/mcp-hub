import { sql, selectByIds } from "../../../shared/d1";
import { sha256hex, gunzipBytes, gzipBytes } from "../protocol/crypto";
import { TomatoError } from "../errors";
import type { ParsedChapter } from "../protocol/device";
import { chapterKeyParts, type LibraryBlobStore } from "../ports";
import { tokenizeForIndex } from "../search/bigram";
import type { NormalizedTocItem } from "../protocol/engine-public";

export const FTS_SOFT_BUDGET_BYTES = 4_000_000_000;

const STATUS_MAP: Record<number, string> = {
  0: "completed",
  1: "ongoing",
  4: "hiatus",
};

export type BookCardRow = {
  book_id: string;
  title: string;
  author: string;
  author_id?: string;
  cover_url: string;
  abstract: string;
  category: string;
  score?: number;
  word_count?: number;
  chapter_count?: number;
  creation_status?: string;
  tags?: string[];
  latest_chapter_id?: string;
  latest_chapter_title?: string;
  latest_chapter_at?: number;
};

function cleanStr(v: unknown, max = 2000): string {
  if (typeof v === "string") return v.trim().slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

export function mapStatus(v: unknown): string | undefined {
  if (typeof v === "number" && STATUS_MAP[v]) return STATUS_MAP[v];
  if (typeof v === "string") {
    const value = v.trim();
    if (value === "updated_today" || Object.values(STATUS_MAP).includes(value))
      return value;
    if (/^\d+$/.test(value)) return STATUS_MAP[Number(value)];
  }
  return undefined;
}

function parseTags(v: unknown): string[] {
  if (Array.isArray(v))
    return v
      .map((x) => cleanStr(x, 32))
      .filter(Boolean)
      .slice(0, 12);
  if (typeof v === "string") {
    const s = v.trim();
    if (s.startsWith("[")) {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) return parseTags(arr);
      } catch {
        // Fall through to comma split.
      }
    }
    return s
      .split(/[,，\s]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 12);
  }
  return [];
}

export function timestampMs(raw: unknown) {
  const n = Number(raw);
  const ms = n < 1e12 ? n * 1000 : n;
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000
    ? ms
    : undefined;
}

export function latestChapter(record: Record<string, unknown>) {
  const id = cleanStr(record.last_chapter_item_id, 24);
  const title = cleanStr(record.last_chapter_title, 200);
  const at =
    timestampMs(record.last_chapter_update_time) ??
    timestampMs(record.last_publish_time);
  return {
    ...(/^[1-9]\d*$/.test(id) ? { latest_chapter_id: id } : {}),
    ...(title ? { latest_chapter_title: title } : {}),
    ...(at ? { latest_chapter_at: at } : {}),
  };
}

export function bookStatus(record: Record<string, unknown>, now: number) {
  const status = mapStatus(record.creation_status);
  if (status !== "ongoing") return status;
  const at = latestChapter(record).latest_chapter_at;
  const day = (time: number) => Math.floor((time + 28800000) / 86400000);
  if (
    at
      ? day(at) === day(now)
      : Number(record.update_status) === 1 &&
        Number(record.keep_publish_days) > 0
  )
    return "updated_today";
  return status;
}
export function normalizeBookCard(
  raw: unknown,
  now = Date.now(),
): BookCardRow | null {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  if (!record) return null;
  const bid = cleanStr(record.book_id ?? record.bookId ?? record.group_id, 24);
  if (!/^\d{1,24}$/.test(bid) || bid === "0") return null;
  const title = cleanStr(
    record.book_name ??
      record.bookName ??
      record.title ??
      record.original_book_name,
    200,
  );
  if (!title) return null;
  const scoreRaw = Number(record.score ?? record.book_score ?? 0);
  const wc = Number(record.word_number ?? record.word_count);
  const cc = Number(
    record.serial_count ?? record.chapter_count ?? record.chapter_num,
  );
  const status = bookStatus(record, now);
  return {
    book_id: bid,
    title,
    author: cleanStr(
      record.author ?? record.author_name ?? record.user_name,
      100,
    ),
    author_id: cleanStr(record.author_id, 64),
    tags: parseTags(record.tags),
    ...latestChapter(record),
    cover_url: cleanStr(
      record.thumb_url ??
        record.cover_url ??
        record.book_cover ??
        record.image_url,
      1000,
    ),
    abstract: cleanStr(
      record.abstract ??
        record.book_abstract ??
        record.description ??
        record.desc,
      2000,
    ),
    category: cleanStr(
      record.category ??
        record.category_name ??
        record.genre_type_text ??
        record.genre,
      80,
    ),
    ...(scoreRaw > 0 && scoreRaw <= 10 ? { score: scoreRaw } : {}),
    ...(Number.isFinite(wc) && wc > 0 ? { word_count: wc } : {}),
    ...(Number.isFinite(cc) && cc > 0 ? { chapter_count: cc } : {}),
    ...(status ? { creation_status: status } : {}),
  };
}

export function collectBookCards(json: unknown, max = 100): BookCardRow[] {
  const out = new Map<string, BookCardRow>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 10 || out.size >= max * 2)
      return;
    if (Array.isArray(node)) {
      for (const x of node) visit(x, depth + 1);
      return;
    }
    const card = normalizeBookCard(node);
    if (card && !out.has(card.book_id)) out.set(card.book_id, card);
    for (const v of Object.values(node as Record<string, unknown>))
      visit(v, depth + 1);
  };
  visit(json, 0);
  return [...out.values()].slice(0, max);
}

// Decide once per UPSERT against the current row, including earlier cards in this batch.
const replaceChapter = sql`CASE
 WHEN excluded.latest_chapter_id IS NOT NULL THEN excluded.latest_chapter_id IS NOT tomato_books.latest_chapter_id
 WHEN excluded.latest_chapter_title IS NOT NULL THEN excluded.latest_chapter_title IS NOT tomato_books.latest_chapter_title
 ELSE excluded.latest_chapter_at > tomato_books.latest_chapter_at END`;

async function runBatches(
  db: D1Database,
  stmts: D1PreparedStatement[],
  size = 40,
) {
  for (let i = 0; i < stmts.length; i += size)
    await db.batch(stmts.slice(i, i + size));
}

export async function upsertBooks(
  db: D1Database,
  cards: BookCardRow[],
  now: number,
  opts: { fullDetail?: boolean; preserveExistingTitle?: boolean } = {},
): Promise<void> {
  if (!cards.length) return;
  const bookIds = [...new Set(cards.map((c) => c.book_id))];
  const loadBooks = () =>
    selectByIds<{
      id: number;
      book_id: string;
      title: string;
      author: string;
      abstract: string;
      category: string;
      tags_json: string;
    }>(db, bookIds, {
      before: sql`SELECT id, book_id, title, author, abstract, category, tags_json FROM tomato_books WHERE book_id`,
    });
  const before = new Map((await loadBooks()).map((r) => [r.book_id, r]));
  const bookStmts: D1PreparedStatement[] = [];
  for (const c of cards) {
    bookStmts.push(
      sql`INSERT INTO tomato_books (book_id, title, author, author_id, cover_url, abstract, category, tags_json, score, word_count, chapter_count, creation_status, latest_chapter_id,latest_chapter_title,latest_chapter_at,detail_fetched_at, created_at, updated_at)
           VALUES (${c.book_id},${c.title},${c.author},${c.author_id ?? ""},${c.cover_url},${c.abstract},${c.category},${JSON.stringify(parseTags(c.tags))},${c.score ?? null},${c.word_count ?? null},${c.chapter_count ?? null},${c.creation_status ?? "unknown"},${c.latest_chapter_id ?? null},${c.latest_chapter_title ?? null},${c.latest_chapter_at ?? null},${opts.fullDetail ? now : 0},${now},${now})
           ON CONFLICT(book_id) DO UPDATE SET
             title=CASE WHEN ${opts.preserveExistingTitle ? 1 : 0} = 1 AND tomato_books.title != '' THEN tomato_books.title WHEN excluded.title != '' THEN excluded.title ELSE tomato_books.title END,
             author=CASE WHEN excluded.author != '' THEN excluded.author ELSE tomato_books.author END,
             author_id=CASE WHEN excluded.author_id != '' THEN excluded.author_id ELSE tomato_books.author_id END,
             cover_url=CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE tomato_books.cover_url END,
             abstract=CASE WHEN excluded.abstract != '' THEN excluded.abstract ELSE tomato_books.abstract END,
             category=CASE WHEN excluded.category != '' THEN excluded.category ELSE tomato_books.category END,
             tags_json=CASE WHEN excluded.tags_json != '[]' THEN excluded.tags_json ELSE tomato_books.tags_json END,
             score=COALESCE(excluded.score, tomato_books.score),
             word_count=COALESCE(excluded.word_count, tomato_books.word_count),
             chapter_count=COALESCE(excluded.chapter_count, tomato_books.chapter_count),
             creation_status=CASE WHEN excluded.creation_status != 'unknown' THEN excluded.creation_status ELSE tomato_books.creation_status END,
             latest_chapter_id=CASE WHEN ${replaceChapter} THEN excluded.latest_chapter_id ELSE COALESCE(excluded.latest_chapter_id,tomato_books.latest_chapter_id) END,
             latest_chapter_title=CASE WHEN ${replaceChapter} THEN excluded.latest_chapter_title ELSE COALESCE(excluded.latest_chapter_title,tomato_books.latest_chapter_title) END,
             latest_chapter_at=CASE WHEN ${replaceChapter} THEN excluded.latest_chapter_at ELSE COALESCE(excluded.latest_chapter_at,tomato_books.latest_chapter_at) END,
             detail_fetched_at=CASE WHEN ${opts.fullDetail ? 1 : 0} = 1 THEN excluded.detail_fetched_at ELSE tomato_books.detail_fetched_at END,
             updated_at=excluded.updated_at`.prepare(db),
    );
  }
  await runBatches(db, bookStmts);
  const idRowsAll = await loadBooks();
  const existing = await selectByIds<{ book_id: string }>(db, bookIds, {
    before: sql`SELECT b.book_id FROM tomato_books b JOIN tomato_book_fts f ON f.rowid = b.id WHERE b.book_id`,
  });
  const indexed = new Set(existing.map((r) => r.book_id));
  const ftsStmts: D1PreparedStatement[] = [];
  for (const r of idRowsAll) {
    const old = before.get(r.book_id);
    if (
      indexed.has(r.book_id) &&
      old &&
      old.title === r.title &&
      old.author === r.author &&
      old.abstract === r.abstract &&
      old.category === r.category &&
      old.tags_json === r.tags_json
    )
      continue;
    ftsStmts.push(
      db.prepare("DELETE FROM tomato_book_fts WHERE rowid = ?").bind(r.id),
      sql`INSERT INTO tomato_book_fts (rowid, title_bi, author_bi, abstract_bi, tags_bi) VALUES (${r.id},${tokenizeForIndex(r.title)},${tokenizeForIndex(r.author)},${tokenizeForIndex(r.abstract)},${tokenizeForIndex(r.category + " " + r.author + " " + r.tags_json)})`.prepare(
        db,
      ),
    );
  }
  await runBatches(db, ftsStmts);
}

export async function syncDirectoryRows(
  db: D1Database,
  bookId: string,
  items: NormalizedTocItem[],
  tocMd5: string,
  now: number,
): Promise<{ changed: number; total: number }> {
  await ensureBookRow(db, bookId, now);
  const existing = await db
    .prepare(
      "SELECT item_id, title, volume_name, upstream_version, content_md5, chapter_order FROM tomato_chapters WHERE book_id = ?",
    )
    .bind(bookId)
    .all<{
      item_id: string;
      title: string;
      volume_name: string;
      upstream_version: string;
      content_md5: string;
      chapter_order: number;
    }>();
  const oldMap = new Map(existing.results.map((r) => [r.item_id, r]));
  const stmts: D1PreparedStatement[] = [];
  const changedIds: string[] = [];
  items.forEach((it, idx) => {
    const order = Number.isFinite(it.order) ? it.order : idx;
    const prev = oldMap.get(it.item_id);
    if (
      prev &&
      prev.title === it.title &&
      prev.volume_name === (it.volume_name ?? "") &&
      prev.upstream_version === (it.version ?? "") &&
      prev.content_md5 === (it.content_md5 ?? "") &&
      prev.chapter_order === order
    )
      return;
    changedIds.push(it.item_id);
    stmts.push(
      sql`INSERT INTO tomato_chapters (book_id, item_id, chapter_order, volume_name, title, upstream_version, word_count, content_md5, updated_at)
           VALUES (${bookId},${it.item_id},${order},${it.volume_name ?? ""},${it.title},${it.version ?? ""},${it.word_count ?? null},${it.content_md5 ?? ""},${now})
           ON CONFLICT(item_id) DO UPDATE SET
             book_id=excluded.book_id,
             chapter_order=excluded.chapter_order,
             volume_name=excluded.volume_name,
             title=excluded.title,
             upstream_version=excluded.upstream_version,
             word_count=COALESCE(excluded.word_count, tomato_chapters.word_count),
             content_md5=excluded.content_md5,
             summary_cache_key=CASE WHEN upstream_version=excluded.upstream_version AND content_md5=excluded.content_md5 AND book_id=excluded.book_id THEN summary_cache_key END,
             summary_text=CASE WHEN upstream_version=excluded.upstream_version AND content_md5=excluded.content_md5 AND book_id=excluded.book_id THEN summary_text END,
             summary_fetched_at=CASE WHEN upstream_version=excluded.upstream_version AND content_md5=excluded.content_md5 AND book_id=excluded.book_id THEN summary_fetched_at ELSE 0 END,
             updated_at=excluded.updated_at`.prepare(db),
    );
  });
  await runBatches(db, stmts);

  if (changedIds.length) {
    const merged = await selectByIds<{
      id: number;
      item_id: string;
      title: string;
      volume_name: string;
    }>(db, changedIds, {
      before: sql`SELECT id, item_id, title, volume_name FROM tomato_chapters WHERE book_id = ${bookId} AND item_id`,
    });
    const ftsStmts: D1PreparedStatement[] = [];
    for (const r of merged) {
      ftsStmts.push(
        db
          .prepare("DELETE FROM tomato_chapter_title_fts WHERE rowid = ?")
          .bind(r.id),
        sql`INSERT INTO tomato_chapter_title_fts (rowid, title_bi, volume_bi) VALUES (${r.id},${tokenizeForIndex(r.title)},${tokenizeForIndex(r.volume_name)})`.prepare(
          db,
        ),
      );
    }
    await runBatches(db, ftsStmts);
  }
  // Publish membership only after all chapter and index batches succeed.
  const ordered = items
    .map((it, index) => ({
      id: it.item_id,
      order: Number.isFinite(it.order) ? it.order : index,
    }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const ids = [...new Set(ordered.map((it) => it.id))];
  await sql`UPDATE tomato_books SET chapter_count = ${ids.length}, toc_item_ids=${JSON.stringify(ids)}, toc_md5 = CASE WHEN ${tocMd5} != '' THEN ${tocMd5} ELSE toc_md5 END, toc_fetched_at = ${now}, updated_at = ${now} WHERE book_id = ${bookId}`
    .prepare(db)
    .run();
  return { changed: changedIds.length, total: items.length };
}

export async function ensureBookRow(
  db: D1Database,
  bookId: string,
  now: number,
  title = "",
): Promise<void> {
  await sql`INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (${bookId},${title.slice(0, 200)},${now},${now})`
    .prepare(db)
    .run();
}

export const CHAPTER_BODY_FORMAT_VERSION = 2 as const;

export type StoredChapterJson = {
  v: 2;
  book_id: string;
  item_id: string;
  title: string;
  upstream_version: string;
  source_route: string;
  fetched_at: string;
  paragraphs: { idx: number; text: string }[];
  images: { url: string; alt?: string }[];
  char_count: number;
};

export async function readStoredChapter(
  library: LibraryBlobStore,
  key: string,
): Promise<StoredChapterJson | null> {
  const obj = await library.get(key);
  if (!obj) return null;
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(gunzipBytes(obj.bytes)),
    ) as StoredChapterJson;
    return parsed?.v === CHAPTER_BODY_FORMAT_VERSION ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveChapterBody(
  db: D1Database,
  library: LibraryBlobStore,
  input: {
    bookId: string;
    itemId: string;
    title: string;
    upstreamVersion?: string;
    sourceRoute: string;
    parsed: ParsedChapter;
    forceIndex?: boolean;
    now: number;
  },
): Promise<{
  contentHash: string;
  r2Key: string;
  indexed: boolean;
  budgetLimited: boolean;
}> {
  const { parsed, now } = input;
  if (!parsed.valid || !parsed.plainText.trim() || parsed.puaCount !== 0)
    throw new TomatoError(
      "INVALID_RESPONSE",
      "Chapter failed body verification",
    );
  await ensureBookRow(db, input.bookId, now, input.title);
  const title = input.title || parsedTitleFallback(parsed);
  const payload: StoredChapterJson = {
    v: CHAPTER_BODY_FORMAT_VERSION,
    book_id: input.bookId,
    item_id: input.itemId,
    title,
    upstream_version: input.upstreamVersion ?? "",
    source_route: input.sourceRoute,
    fetched_at: new Date(now).toISOString(),
    paragraphs: parsed.paragraphs,
    images: parsed.images,
    char_count: parsed.plainText.length,
  };
  const contentHash = sha256hex(
    new TextEncoder().encode(
      JSON.stringify({
        v: CHAPTER_BODY_FORMAT_VERSION,
        title: payload.title,
        paragraphs: payload.paragraphs,
        images: payload.images,
      }),
    ),
  );
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const r2Key = chapterKeyParts(input.bookId, input.itemId, contentHash);
  await library.put(r2Key, gzipBytes(jsonBytes), {
    contentType: "application/gzip",
    onlyIfAbsent: true,
    customMetadata: {
      "book-id": input.bookId,
      "item-id": input.itemId,
      "content-hash": contentHash,
      "source-route": input.sourceRoute,
    },
  });

  const book = await db
    .prepare("SELECT id, fulltext_indexed FROM tomato_books WHERE book_id = ?")
    .bind(input.bookId)
    .first<{ id: number; fulltext_indexed: number }>();
  // Ensure a chapter row exists (FK for versions) and get its rowid + old FTS bytes.
  const chapterUp =
    sql`INSERT INTO tomato_chapters (book_id, item_id, chapter_order, title, upstream_version, body_source_version, active_r2_key, active_content_hash, active_para_count, active_char_count, body_source_route, body_fetched_at, updated_at)
       VALUES (${input.bookId}, ${input.itemId}, COALESCE((SELECT MAX(chapter_order)+1 FROM tomato_chapters WHERE book_id=${input.bookId}), 0), ${title}, ${input.upstreamVersion ?? ""}, ${input.upstreamVersion ?? ""}, ${r2Key}, ${contentHash}, ${parsed.paragraphs.length}, ${parsed.plainText.length}, ${input.sourceRoute}, ${now}, ${now})
       ON CONFLICT(item_id) DO UPDATE SET
         active_r2_key=excluded.active_r2_key,
         active_content_hash=excluded.active_content_hash,
         active_para_count=excluded.active_para_count,
         active_char_count=excluded.active_char_count,
         body_source_route=excluded.body_source_route,
         body_fetched_at=excluded.body_fetched_at,
         body_source_version=CASE WHEN excluded.body_source_version != '' THEN excluded.body_source_version ELSE tomato_chapters.body_source_version END,
         title=CASE WHEN excluded.title != '' THEN excluded.title ELSE tomato_chapters.title END,
         updated_at=excluded.updated_at`.prepare(db);
  await chapterUp.run();
  await sql`INSERT OR IGNORE INTO tomato_chapter_versions (book_id, item_id, upstream_version, content_hash, r2_key, byte_size, char_count, para_count, source_route, fetched_at)
       SELECT book_id, item_id, ${input.upstreamVersion ?? ""}, ${contentHash}, ${r2Key}, ${jsonBytes.byteLength}, ${parsed.plainText.length}, ${parsed.paragraphs.length}, ${input.sourceRoute}, ${now} FROM tomato_chapters WHERE item_id = ${input.itemId}`
    .prepare(db)
    .run();

  const ch = await db
    .prepare(
      "SELECT id, body_indexed_hash, body_indexed_bytes FROM tomato_chapters WHERE item_id = ?",
    )
    .bind(input.itemId)
    .first<{
      id: number;
      body_indexed_hash: string | null;
      body_indexed_bytes: number;
    }>();
  const state = await db
    .prepare("SELECT chapter_body_fts_bytes FROM tomato_app_state WHERE id = 1")
    .first<{ chapter_body_fts_bytes: number }>();
  const currentBytes = state?.chapter_body_fts_bytes ?? 0;
  const wantIndex =
    Boolean(input.forceIndex) || (book?.fulltext_indexed ?? 0) === 1;
  const tokens = wantIndex ? tokenizeForIndex(parsed.plainText) : "";
  const estBytes = Math.ceil(new TextEncoder().encode(tokens).byteLength * 1.5);
  const delta = (ch?.body_indexed_bytes ?? 0) * -1 + estBytes;
  const budgetOk =
    currentBytes - (ch?.body_indexed_bytes ?? 0) + estBytes <=
    FTS_SOFT_BUDGET_BYTES;

  if (wantIndex && budgetOk) {
    const unchanged =
      ch?.body_indexed_hash === contentHash && (ch.body_indexed_bytes ?? 0) > 0;
    if (!unchanged) {
      await db.batch([
        db
          .prepare("DELETE FROM tomato_chapter_body_fts WHERE rowid = ?")
          .bind(ch!.id),
        sql`INSERT INTO tomato_chapter_body_fts (rowid, body_bi) VALUES (${ch!.id}, ${tokens})`.prepare(
          db,
        ),
        sql`UPDATE tomato_chapters SET body_indexed_hash = ${contentHash}, body_indexed_bytes = ${estBytes} WHERE id = ${ch!.id}`.prepare(
          db,
        ),
        sql`UPDATE tomato_app_state SET chapter_body_fts_bytes = MAX(0, chapter_body_fts_bytes + ${delta}), updated_at = ${now} WHERE id = 1`.prepare(
          db,
        ),
      ]);
    }
    return { contentHash, r2Key, indexed: true, budgetLimited: false };
  }

  if (ch && ch.body_indexed_hash) {
    await db.batch([
      db
        .prepare("DELETE FROM tomato_chapter_body_fts WHERE rowid = ?")
        .bind(ch.id),
      db
        .prepare(
          "UPDATE tomato_chapters SET body_indexed_hash = NULL, body_indexed_bytes = 0 WHERE id = ?",
        )
        .bind(ch.id),
      sql`UPDATE tomato_app_state SET chapter_body_fts_bytes = MAX(0, chapter_body_fts_bytes - ${ch.body_indexed_bytes}), updated_at = ${now} WHERE id = 1`.prepare(
        db,
      ),
    ]);
  }
  return {
    contentHash,
    r2Key,
    indexed: false,
    budgetLimited: wantIndex && !budgetOk,
  };
}

function parsedTitleFallback(p: ParsedChapter): string {
  return p.paragraphs[0]?.text.slice(0, 40) ?? "";
}

export async function removeBodyFtsForBook(
  db: D1Database,
  bookId: string,
  now: number,
): Promise<number> {
  const rows = await db
    .prepare(
      "SELECT id, body_indexed_bytes FROM tomato_chapters WHERE book_id = ? AND body_indexed_hash IS NOT NULL",
    )
    .bind(bookId)
    .all<{ id: number; body_indexed_bytes: number }>();
  let freed = 0;
  const stmts = rows.results.map((r) => {
    freed += r.body_indexed_bytes;
    return db
      .prepare("DELETE FROM tomato_chapter_body_fts WHERE rowid = ?")
      .bind(r.id);
  });
  stmts.push(
    db
      .prepare(
        "UPDATE tomato_chapters SET body_indexed_hash = NULL, body_indexed_bytes = 0 WHERE book_id = ?",
      )
      .bind(bookId),
  );
  stmts.push(
    sql`UPDATE tomato_app_state SET chapter_body_fts_bytes = MAX(0, chapter_body_fts_bytes - ${freed}), updated_at = ${now} WHERE id = 1`.prepare(
      db,
    ),
  );
  await runBatches(db, stmts);
  return rows.results.length;
}
