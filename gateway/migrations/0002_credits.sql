ALTER TABLE users ADD COLUMN balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0);
UPDATE users SET status = 'active' WHERE status = 'pending';

CREATE TABLE ip_windows (
  ip_hash TEXT PRIMARY KEY, window_id INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK(used >= 0)
);
CREATE TABLE credit_holds (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, ip_hash TEXT NOT NULL,
  tool TEXT NOT NULL, free_window INTEGER NOT NULL, free_held INTEGER NOT NULL,
  paid_held INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE INDEX holds_expiry ON credit_holds(user_id, status, expires_at);
CREATE TABLE credit_ledger (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL,
  note TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX ledger_recent ON credit_ledger(user_id, created_at DESC);

DROP TABLE IF EXISTS invite_codes;
DROP TABLE IF EXISTS allowlist;
