import { sql } from "../../../shared/d1";
import { gunzipBytes, gzipBytes, sha256hex } from "../protocol/crypto";
import { tokenizeForIndex } from "../search/bigram";
import type { LibraryBlobStore } from "../ports";

export const BACKUP_KEEP_WEEKS = 8;
export const BACKUP_TABLES = [
  "tomato_books",
  "tomato_chapters",
  "tomato_chapter_versions",
  "tomato_shelf",
  "tomato_progress",
  "tomato_read_chapters",
  "tomato_marks",
  "tomato_snapshots",
  "tomato_archive_jobs",
] as const;

export type BackupTable = (typeof BACKUP_TABLES)[number];

const PK_MAP: Record<BackupTable, string> = {
  tomato_books: "book_id",
  tomato_chapters: "item_id",
  tomato_chapter_versions: "id",
  tomato_shelf: "book_id",
  tomato_progress: "book_id",
  tomato_read_chapters: "book_id, item_id",
  tomato_marks: "id",
  tomato_snapshots: "cache_key",
  tomato_archive_jobs: "book_id",
};

export function isoWeekKey(ms: number): string {
  const d = new Date(ms);
  const date = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function isWeeklyBackupDue(
  nowMs: number,
  lastWeek: string | null,
): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay(); // Mon=1
  const mondayOffset = (day + 6) % 7;
  const monday3 = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() - mondayOffset,
    3,
    0,
    0,
    0,
  );
  if (nowMs < monday3) return false;
  return lastWeek !== isoWeekKey(nowMs);
}

export async function exportWeeklySnapshot(
  db: D1Database,
  library: LibraryBlobStore,
  nowMs: number,
): Promise<{ week: string; tables: Record<string, number> }> {
  const week = isoWeekKey(nowMs);
  const counts: Record<string, number> = {};
  const checksums: Record<string, string> = {};
  for (const table of BACKUP_TABLES) {
    const rows = await db
      .prepare(`SELECT * FROM ${table}`)
      .all<Record<string, unknown>>();
    const lines = rows.results.map((r) => JSON.stringify(r)).join("\n");
    const body = gzipBytes(new TextEncoder().encode(lines ? lines + "\n" : ""));
    counts[table] = rows.results.length;
    checksums[table] = sha256hex(body);
    await library.put(`tomato/snapshots/${week}/${table}.jsonl.gz`, body, {
      contentType: "application/gzip",
      onlyIfAbsent: false,
    });
  }
  // Manifest committed last so a visible manifest implies complete table objects.
  const manifest = JSON.stringify({
    format: 1,
    week,
    exported_at: new Date(nowMs).toISOString(),
    tables: BACKUP_TABLES,
    counts,
    checksums,
  });
  await library.put(
    `tomato/snapshots/${week}/manifest.json`,
    new TextEncoder().encode(manifest),
    { contentType: "application/json", onlyIfAbsent: false },
  );

  await sql`UPDATE tomato_app_state SET snapshot_week = ${week}, snapshot_at = ${nowMs}, updated_at = ${nowMs} WHERE id = 1`
    .prepare(db)
    .run();

  // Retain only the newest 8 weekly directories.
  let cursor: string | undefined;
  const allKeys: string[] = [];
  do {
    const page = await library.list("tomato/snapshots/", cursor, 1000);
    allKeys.push(...page.keys);
    cursor = page.cursor;
  } while (cursor);
  const weeks = new Set<string>();
  for (const k of allKeys) {
    const parts = k.split("/");
    if (parts.length >= 4 && parts[2]) weeks.add(parts[2]);
  }
  const sorted = [...weeks].sort().reverse();
  const staleWeeks = new Set(sorted.slice(BACKUP_KEEP_WEEKS));
  const toDelete = allKeys.filter((k) => staleWeeks.has(k.split("/")[2] ?? ""));
  for (let i = 0; i < toDelete.length; i += 100)
    await library.delete(toDelete.slice(i, i + 100));

  return { week, tables: counts };
}

export async function restoreWeeklySnapshot(
  db: D1Database,
  library: LibraryBlobStore,
  week: string,
): Promise<{ week: string; restored: Record<string, number> }> {
  if (!/^\d{4}-W\d{2}$/.test(week)) throw new Error("Invalid backup week key");
  const manifestObj = await library.get(
    `tomato/snapshots/${week}/manifest.json`,
  );
  if (!manifestObj) throw new Error("Backup manifest not found");
  const manifest = JSON.parse(new TextDecoder().decode(manifestObj.bytes)) as {
    checksums: Record<string, string>;
    tables: BackupTable[];
    counts: Record<string, number>;
  };
  const restored: Record<string, number> = {};

  for (const table of BACKUP_TABLES) {
    if (!manifest.tables.includes(table)) continue;
    const obj = await library.get(`tomato/snapshots/${week}/${table}.jsonl.gz`);
    if (!obj || sha256hex(obj.bytes) !== manifest.checksums?.[table])
      throw new Error("Backup table missing or checksum mismatch");
    const text = new TextDecoder().decode(gunzipBytes(obj.bytes));
    const lines = text.split("\n").filter((l) => l.trim());
    const pkCols = PK_MAP[table].split(", ");
    const stmts: D1PreparedStatement[] = [];
    for (const line of lines) {
      const row = JSON.parse(line) as Record<string, unknown>;
      // An older snapshot must not inherit cache provenance from the overwritten row.
      if (table === "tomato_chapters") row.summary_cache_key ??= null;
      if (table === "tomato_books") row.toc_item_ids ??= null;
      const cols = Object.keys(row).filter((c) => /^[a-z][a-z0-9_]*$/.test(c));
      const updates = cols.filter((c) => !pkCols.includes(c));
      const values = sql.list(
        cols.map((c) => row[c] as string | number | null),
      );
      const target = sql`${sql.identifier(table)} (${sql.list(cols.map(sql.identifier))}) VALUES (${values})`;
      const statement = updates.length
        ? sql`INSERT INTO ${target} ON CONFLICT(${sql.list(pkCols.map(sql.identifier))}) DO UPDATE SET ${sql.list(updates.map((c) => sql`${sql.identifier(c)}=excluded.${sql.identifier(c)}`))}`
        : sql`INSERT OR IGNORE INTO ${target}`;
      stmts.push(statement.prepare(db));
    }
    for (let i = 0; i < stmts.length; i += 40)
      await db.batch(stmts.slice(i, i + 40));
    restored[table] = lines.length;
  }
  await rebuildMetadataFts(db);
  await sql`UPDATE tomato_app_state SET snapshot_week = ${week}, snapshot_at = ${Date.now()}, updated_at = ${Date.now()} WHERE id = 1`
    .prepare(db)
    .run();
  return { week, restored };
}

async function rebuildMetadataFts(db: D1Database): Promise<void> {
  const books = await db
    .prepare(
      "SELECT id, title, author, abstract, category, tags_json FROM tomato_books",
    )
    .all<Record<string, unknown> & { id: number }>();
  const bStmts: D1PreparedStatement[] = [];
  for (const b of books.results) {
    let tags = "";
    try {
      const parsed = JSON.parse(String(b.tags_json || "[]"));
      if (Array.isArray(parsed)) tags = parsed.join(" ");
    } catch {}
    bStmts.push(
      db.prepare("DELETE FROM tomato_book_fts WHERE rowid = ?").bind(b.id),
      sql`INSERT INTO tomato_book_fts (rowid, title_bi, author_bi, abstract_bi, tags_bi) VALUES (${b.id},${tokenizeForIndex(String(b.title ?? ""))},${tokenizeForIndex(String(b.author ?? ""))},${tokenizeForIndex(String(b.abstract ?? ""))},${tokenizeForIndex(`${b.category ?? ""} ${tags}`)})`.prepare(
        db,
      ),
    );
  }
  for (let i = 0; i < bStmts.length; i += 40)
    await db.batch(bStmts.slice(i, i + 40));

  const chapters = await db
    .prepare("SELECT id, title, volume_name FROM tomato_chapters")
    .all<Record<string, unknown> & { id: number }>();
  const cStmts: D1PreparedStatement[] = [];
  for (const c of chapters.results)
    cStmts.push(
      db
        .prepare("DELETE FROM tomato_chapter_title_fts WHERE rowid = ?")
        .bind(c.id),
      sql`INSERT INTO tomato_chapter_title_fts (rowid, title_bi, volume_bi) VALUES (${c.id},${tokenizeForIndex(String(c.title ?? ""))},${tokenizeForIndex(String(c.volume_name ?? ""))})`.prepare(
        db,
      ),
    );
  for (let i = 0; i < cStmts.length; i += 40)
    await db.batch(cStmts.slice(i, i + 40));

  const marks = await db
    .prepare(
      "SELECT seq, quote_text, note_text, tags_json, deleted_at FROM tomato_marks",
    )
    .all<Record<string, unknown> & { seq: number }>();
  const mStmts: D1PreparedStatement[] = [];
  for (const m of marks.results) {
    mStmts.push(
      db.prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?").bind(m.seq),
    );
    if (m.deleted_at !== null && m.deleted_at !== undefined) continue;
    let tags = "";
    try {
      const parsed = JSON.parse(String(m.tags_json || "[]"));
      if (Array.isArray(parsed)) tags = parsed.join(" ");
    } catch {}
    mStmts.push(
      sql`INSERT INTO tomato_mark_fts (rowid, quote_bi, note_bi, tags_bi) VALUES (${m.seq},${tokenizeForIndex(String(m.quote_text ?? ""))},${tokenizeForIndex(String(m.note_text ?? ""))},${tokenizeForIndex(tags)})`.prepare(
        db,
      ),
    );
  }
  for (let i = 0; i < mStmts.length; i += 40)
    await db.batch(mStmts.slice(i, i + 40));
}
