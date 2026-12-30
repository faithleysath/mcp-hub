import { sql } from "../../../shared/d1";
import { TomatoError } from "../errors";
import type { LibraryBlobStore } from "../ports";
import { buildFtsQuery } from "./bigram";
import { readStoredChapter } from "../storage/library-store";

export type SearchHit = {
  hit_type: "book" | "chapter_title" | "body" | "mark";
  book_id: string;
  book_title: string;
  item_id?: string;
  chapter_order?: number;
  chapter_title?: string;
  para_index?: number;
  snippet: string;
  score: number;
};

function clipAround(text: string, needle: string, span = 90): string {
  const idx = needle ? text.indexOf(needle) : -1;
  if (idx < 0) return text.slice(0, 240);
  const start = Math.max(0, idx - span);
  const end = Math.min(text.length, idx + needle.length + span);
  return (
    (start > 0 ? "…" : "") +
    text.slice(start, end) +
    (end < text.length ? "…" : "")
  );
}

export async function searchLibraryIndex(opts: {
  db: D1Database;
  library: LibraryBlobStore;
  query: string;
  scope: "all" | "books" | "chapters" | "bodies" | "marks";
  book_id?: string;
  offset: number;
  limit: number;
  now: number;
}): Promise<{
  items: SearchHit[];
  degraded: boolean;
  message: string | null;
  bodyIndexRatio: number;
  has_more: boolean;
  next_offset: number | null;
}> {
  const q = buildFtsQuery(opts.query, { allowSingleHan: true });
  if (!q.match)
    throw new TomatoError(
      "INVALID_ARGUMENTS",
      "Query needs searchable letters or Han characters",
    );
  const bookId = opts.book_id ?? null;
  const scopes =
    opts.scope === "all"
      ? (["books", "chapters", "bodies", "marks"] as const)
      : ([opts.scope] as const);
  const hits: SearchHit[] = [];
  let candidateCapHit = false;
  const CAND_CAP = 32;
  const R2_READ_CAP = 32;

  const counts = await sql`SELECT
         SUM(CASE WHEN c.active_r2_key IS NOT NULL THEN 1 ELSE 0 END) AS local_bodies,
         SUM(CASE WHEN c.active_r2_key IS NOT NULL AND c.body_indexed_hash IS NOT NULL THEN 1 ELSE 0 END) AS body_fts_chapters
       FROM tomato_chapters c JOIN tomato_books b ON b.book_id = c.book_id
       WHERE b.fulltext_indexed = 1 AND (${bookId} IS NULL OR c.book_id = ${bookId})`
    .prepare(opts.db)
    .first<{ local_bodies: number | null; body_fts_chapters: number | null }>();
  const localBodies = counts?.local_bodies ?? 0;
  const ftsChapters = counts?.body_fts_chapters ?? 0;
  const ratio = localBodies === 0 ? 1 : ftsChapters / localBodies;

  if (scopes.includes("books")) {
    const rows =
      await sql`SELECT b.book_id, b.title, b.abstract, bm25(tomato_book_fts) AS score
         FROM tomato_book_fts JOIN tomato_books b ON b.id = tomato_book_fts.rowid
         WHERE tomato_book_fts MATCH ${q.match} AND (${bookId} IS NULL OR b.book_id = ${bookId})
         ORDER BY score ASC LIMIT ${CAND_CAP}`
        .prepare(opts.db)
        .all<{
          book_id: string;
          title: string;
          abstract: string;
          score: number;
        }>();
    if (rows.results.length >= CAND_CAP) candidateCapHit = true;
    for (const r of rows.results)
      hits.push({
        hit_type: "book",
        book_id: r.book_id,
        book_title: r.title,
        snippet: clipAround(
          `${r.title} ${r.abstract}`,
          opts.query.trim(),
          100,
        ).slice(0, 400),
        score: Number(r.score) || 0,
      });
  }

  if (scopes.includes("chapters")) {
    const rows =
      await sql`SELECT c.book_id, c.item_id, c.chapter_order, c.title, COALESCE(b.title, '') AS book_title, bm25(tomato_chapter_title_fts) AS score
         FROM tomato_chapter_title_fts JOIN tomato_chapters c ON c.id = tomato_chapter_title_fts.rowid
         LEFT JOIN tomato_books b ON b.book_id = c.book_id
         WHERE tomato_chapter_title_fts MATCH ${q.match} AND (${bookId} IS NULL OR c.book_id = ${bookId})
         ORDER BY score ASC LIMIT ${CAND_CAP}`
        .prepare(opts.db)
        .all<{
          book_id: string;
          item_id: string;
          chapter_order: number;
          title: string;
          book_title: string;
          score: number;
        }>();
    if (rows.results.length >= CAND_CAP) candidateCapHit = true;
    for (const r of rows.results)
      hits.push({
        hit_type: "chapter_title",
        book_id: r.book_id,
        book_title: r.book_title,
        item_id: r.item_id,
        chapter_order: r.chapter_order,
        chapter_title: r.title,
        snippet: r.title.slice(0, 300),
        score: Number(r.score) || 0,
      });
  }

  if (scopes.includes("marks")) {
    const rows =
      await sql`SELECT m.book_id, m.item_id, m.para_index, m.quote_text, m.note_text, COALESCE(b.title, '') AS book_title, bm25(tomato_mark_fts) AS score
         FROM tomato_mark_fts JOIN tomato_marks m ON m.seq = tomato_mark_fts.rowid
         LEFT JOIN tomato_books b ON b.book_id = m.book_id
         WHERE tomato_mark_fts MATCH ${q.match} AND m.deleted_at IS NULL AND (${bookId} IS NULL OR m.book_id = ${bookId})
         ORDER BY score ASC LIMIT ${CAND_CAP}`
        .prepare(opts.db)
        .all<{
          book_id: string;
          item_id: string;
          para_index: number | null;
          quote_text: string;
          note_text: string;
          book_title: string;
          score: number;
        }>();
    if (rows.results.length >= CAND_CAP) candidateCapHit = true;
    for (const r of rows.results)
      hits.push({
        hit_type: "mark",
        book_id: r.book_id,
        book_title: r.book_title,
        ...(r.item_id ? { item_id: r.item_id } : {}),
        ...(r.para_index !== null && r.para_index !== undefined
          ? { para_index: Number(r.para_index) }
          : {}),
        snippet: `${r.quote_text} ${r.note_text}`.trim().slice(0, 400),
        score: Number(r.score) || 0,
      });
  }

  if (scopes.includes("bodies")) {
    const candidates =
      await sql`SELECT c.id, c.book_id, c.item_id, c.chapter_order, c.title, c.active_r2_key, COALESCE(b.title, '') AS book_title,
                bm25(tomato_chapter_body_fts) AS score
         FROM tomato_chapter_body_fts JOIN tomato_chapters c ON c.id = tomato_chapter_body_fts.rowid
         LEFT JOIN tomato_books b ON b.book_id = c.book_id
         WHERE tomato_chapter_body_fts MATCH ${q.match} AND (${bookId} IS NULL OR c.book_id = ${bookId})
           AND c.active_r2_key IS NOT NULL
         ORDER BY score ASC LIMIT ${CAND_CAP}`
        .prepare(opts.db)
        .all<{
          id: number;
          book_id: string;
          item_id: string;
          chapter_order: number;
          title: string;
          active_r2_key: string;
          book_title: string;
          score: number;
        }>();
    if (candidates.results.length >= CAND_CAP) candidateCapHit = true;
    const slice = candidates.results.slice(0, R2_READ_CAP);
    const loaded = await Promise.all(
      slice.map(async (c) => ({
        row: c,
        body: await readStoredChapter(opts.library, c.active_r2_key),
      })),
    );
    const norm = (s: string) => s.normalize("NFKC").toLowerCase();
    const rawTerm = norm(opts.query.trim());
    const fallbackTerms = rawTerm
      .split(/[^\p{Script=Han}\p{L}\p{N}]+/u)
      .filter(Boolean);
    const allTerms = Array.from(
      new Set([
        ...q.terms.map(norm),
        ...q.singleHan.map(norm),
        ...fallbackTerms,
      ]),
    ).filter(Boolean);
    for (const { row, body } of loaded) {
      if (!body) continue;
      let firstParaIdx: number | undefined;
      let matchCount = 0;
      let firstParaText = "";
      for (const p of body.paragraphs) {
        const lower = norm(p.text);
        if (rawTerm && lower.includes(rawTerm)) {
          const occurrences = lower.split(rawTerm).length - 1;
          matchCount += occurrences;
          if (firstParaIdx === undefined) {
            firstParaIdx = p.idx;
            firstParaText = p.text;
          }
        }
      }
      if (matchCount === 0 && allTerms.length > 0) {
        const fullNorm = body.paragraphs.map((p) => norm(p.text)).join("\n");
        if (allTerms.every((t) => fullNorm.includes(t))) {
          for (const p of body.paragraphs) {
            if (allTerms.some((t) => norm(p.text).includes(t))) {
              firstParaIdx = p.idx;
              firstParaText = p.text;
              matchCount = 1;
              break;
            }
          }
        }
      }
      if (matchCount === 0 || firstParaIdx === undefined) continue;
      hits.push({
        hit_type: "body",
        book_id: row.book_id,
        book_title: row.book_title || body.title,
        item_id: row.item_id,
        chapter_order: row.chapter_order,
        chapter_title: row.title || body.title,
        para_index: firstParaIdx,
        snippet: clipAround(
          firstParaText,
          q.terms[0] ?? q.singleHan[0] ?? opts.query.trim(),
          100,
        ).slice(0, 600),
        score: Number(row.score) || 0,
      });
    }
  }

  hits.sort(
    (a, b) =>
      a.score - b.score ||
      a.book_id.localeCompare(b.book_id) ||
      String(a.item_id ?? "").localeCompare(String(b.item_id ?? "")),
  );
  const total = hits.length;
  const items = hits.slice(opts.offset, opts.offset + opts.limit);
  const hasMore = opts.offset + items.length < total;
  const nextOffset = hasMore ? opts.offset + items.length : null;
  return {
    has_more: hasMore,
    next_offset: nextOffset,
    items,
    degraded: candidateCapHit,
    message: candidateCapHit
      ? "Candidate limit reached; narrow by book_id for complete coverage"
      : localBodies > 0 && ftsChapters < localBodies
        ? `Full-text index covers ${ftsChapters} of ${localBodies} archived chapters`
        : null,
    bodyIndexRatio: ratio,
  };
}
