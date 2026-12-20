CREATE TABLE user_packs (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  revision INTEGER NOT NULL DEFAULT 1,
  tools_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
