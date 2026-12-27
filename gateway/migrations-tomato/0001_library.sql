-- Tomato Novel v2 permanent library schema. Executed ONLY on D1 binding TOMATO_DB.
-- Never stores cookies, tokens, device keys, or credential ciphertext.

CREATE TABLE tomato_app_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  connected INTEGER NOT NULL DEFAULT 0 CHECK (connected IN (0, 1)),
  session_status TEXT NOT NULL DEFAULT 'unbound' CHECK (session_status IN ('unbound', 'active', 'expired', 'unknown')),
  account_id TEXT,
  display_name TEXT,
  connected_at INTEGER,
  last_verified_at INTEGER,
  last_error_code TEXT,
  shelf_fetched_at INTEGER,
  progress_fetched_at INTEGER,
  history_fetched_at INTEGER,
  marks_fetched_at INTEGER,
  chapter_body_fts_bytes INTEGER NOT NULL DEFAULT 0,
  last_batch_start_at INTEGER NOT NULL DEFAULT 0,
  batch_backoff_until INTEGER NOT NULL DEFAULT 0,
  snapshot_week TEXT,
  snapshot_at INTEGER,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO tomato_app_state (id, updated_at) VALUES (1, 0);

CREATE TABLE tomato_books (
  id INTEGER PRIMARY KEY,
  book_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  abstract TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  score REAL,
  word_count INTEGER,
  chapter_count INTEGER,
  creation_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (creation_status IN ('completed', 'ongoing', 'hiatus', 'updated_today', 'unknown')),
  latest_chapter_id TEXT,
  latest_chapter_title TEXT,
  latest_chapter_at INTEGER,
  toc_md5 TEXT NOT NULL DEFAULT '',
  fulltext_indexed INTEGER NOT NULL DEFAULT 0 CHECK (fulltext_indexed IN (0, 1)),
  detail_fetched_at INTEGER NOT NULL DEFAULT 0,
  toc_fetched_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tomato_books_status ON tomato_books(creation_status, updated_at DESC);
CREATE INDEX tomato_books_indexed ON tomato_books(fulltext_indexed) WHERE fulltext_indexed = 1;

CREATE TABLE tomato_chapters (
  id INTEGER PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES tomato_books(book_id),
  item_id TEXT NOT NULL UNIQUE,
  chapter_order INTEGER NOT NULL,
  volume_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  upstream_version TEXT NOT NULL DEFAULT '',
  body_source_version TEXT NOT NULL DEFAULT '',
  content_md5 TEXT NOT NULL DEFAULT '',
  word_count INTEGER,
  summary_text TEXT,
  summary_fetched_at INTEGER NOT NULL DEFAULT 0,
  active_r2_key TEXT,
  active_content_hash TEXT,
  active_para_count INTEGER,
  active_char_count INTEGER,
  body_source_route TEXT,
  body_indexed_hash TEXT,
  body_indexed_bytes INTEGER NOT NULL DEFAULT 0,
  body_fetched_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tomato_chapters_book_order ON tomato_chapters(book_id, chapter_order);
CREATE INDEX tomato_chapters_missing_body ON tomato_chapters(book_id, chapter_order)
  WHERE active_r2_key IS NULL;

CREATE TABLE tomato_chapter_versions (
  id INTEGER PRIMARY KEY,
  book_id TEXT NOT NULL,
  item_id TEXT NOT NULL REFERENCES tomato_chapters(item_id),
  upstream_version TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  para_count INTEGER NOT NULL,
  source_route TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE (item_id, content_hash)
);
CREATE INDEX tomato_chapter_versions_item ON tomato_chapter_versions(item_id, fetched_at DESC);

CREATE TABLE tomato_shelf (
  book_id TEXT PRIMARY KEY REFERENCES tomato_books(book_id),
  group_id TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT '',
  in_shelf INTEGER NOT NULL DEFAULT 1 CHECK (in_shelf IN (0, 1)),
  add_shelf_time INTEGER NOT NULL DEFAULT 0,
  last_operate_time INTEGER NOT NULL DEFAULT 0,
  modify_time INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL
);
CREATE INDEX tomato_shelf_active ON tomato_shelf(in_shelf, last_operate_time DESC);
CREATE INDEX tomato_shelf_group ON tomato_shelf(group_name, last_operate_time DESC) WHERE in_shelf = 1;

CREATE TABLE tomato_progress (
  book_id TEXT PRIMARY KEY REFERENCES tomato_books(book_id),
  item_id TEXT NOT NULL,
  chapter_order INTEGER,
  chapter_title TEXT NOT NULL DEFAULT '',
  paragraph_id TEXT NOT NULL DEFAULT '0',
  paragraph_offset INTEGER NOT NULL DEFAULT 0,
  progress_rate REAL NOT NULL DEFAULT 0,
  read_timestamp_ms INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('upstream', 'local_write')),
  synced_at INTEGER NOT NULL
);
CREATE INDEX tomato_progress_recent ON tomato_progress(read_timestamp_ms DESC);

CREATE TABLE tomato_read_chapters (
  book_id TEXT NOT NULL REFERENCES tomato_books(book_id),
  item_id TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, item_id)
);

CREATE TABLE tomato_marks (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  origin TEXT NOT NULL CHECK (origin IN ('remote', 'local')),
  kind TEXT NOT NULL CHECK (kind IN ('highlight', 'bookmark', 'note')),
  book_id TEXT NOT NULL,
  item_id TEXT NOT NULL DEFAULT '',
  para_index INTEGER,
  quote_text TEXT NOT NULL DEFAULT '',
  note_text TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX tomato_marks_book ON tomato_marks(book_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX tomato_marks_origin ON tomato_marks(origin, book_id) WHERE deleted_at IS NULL;

CREATE TABLE tomato_snapshots (
  cache_key TEXT PRIMARY KEY,
  lane TEXT NOT NULL CHECK (lane IN ('public', 'user')),
  account_scope TEXT NOT NULL DEFAULT '',
  api_id TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('F0', 'F1', 'F2', 'F3', 'F4', 'F5')),
  entity_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  stale_hint INTEGER NOT NULL DEFAULT 0 CHECK (stale_hint IN (0, 1)),
  fetched_at INTEGER NOT NULL
);
CREATE INDEX tomato_snapshots_entity ON tomato_snapshots(entity_id, api_id);

CREATE TABLE tomato_archive_jobs (
  book_id TEXT PRIMARY KEY REFERENCES tomato_books(book_id),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'cooldown', 'completed', 'partial', 'failed', 'cancelled')),
  start_order INTEGER NOT NULL DEFAULT 0,
  end_order INTEGER,
  cursor_order INTEGER NOT NULL DEFAULT 0,
  contiguous_item_id TEXT NOT NULL DEFAULT '',
  total_chapters INTEGER NOT NULL DEFAULT 0,
  completed_chapters INTEGER NOT NULL DEFAULT 0,
  failed_chapters INTEGER NOT NULL DEFAULT 0,
  retry_pass INTEGER NOT NULL DEFAULT 0,
  build_fulltext_index INTEGER NOT NULL DEFAULT 1 CHECK (build_fulltext_index IN (0, 1)),
  batch_size INTEGER NOT NULL DEFAULT 30 CHECK (batch_size BETWEEN 1 AND 30),
  batches_per_slice INTEGER NOT NULL DEFAULT 6 CHECK (batches_per_slice BETWEEN 4 AND 8),
  pacing_ms INTEGER NOT NULL DEFAULT 1350 CHECK (pacing_ms BETWEEN 1250 AND 1500),
  next_run_at INTEGER NOT NULL DEFAULT 0,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  degraded_streak INTEGER NOT NULL DEFAULT 0,
  heartbeat_at INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX tomato_archive_due ON tomato_archive_jobs(status, next_run_at)
  WHERE status IN ('queued', 'running', 'cooldown');

CREATE VIRTUAL TABLE tomato_book_fts USING fts5(
  title_bi,
  author_bi,
  abstract_bi,
  tags_bi,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE tomato_chapter_title_fts USING fts5(
  title_bi,
  volume_bi,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE tomato_mark_fts USING fts5(
  quote_bi,
  note_bi,
  tags_bi,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE tomato_chapter_body_fts USING fts5(
  body_bi,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);
