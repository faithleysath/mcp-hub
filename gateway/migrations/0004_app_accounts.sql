CREATE TABLE app_accounts (
 slug TEXT PRIMARY KEY NOT NULL,
 binding_epoch INTEGER NOT NULL DEFAULT 0,
 row_version INTEGER NOT NULL DEFAULT 0,
 session_status TEXT NOT NULL DEFAULT 'unbound' CHECK(session_status IN ('unbound','active','expired','unknown')),
 auth_method TEXT CHECK(auth_method IN ('qr','cookie')),
 credentials_enc TEXT, account_id TEXT, display_name TEXT,
 connected_at INTEGER, last_verified_at INTEGER, last_refreshed_at INTEGER,
 last_error_code TEXT, updated_at INTEGER NOT NULL,
 CHECK((session_status='unbound')=(credentials_enc IS NULL))
);
CREATE TABLE app_auth_sessions (
 slug TEXT NOT NULL REFERENCES app_accounts(slug), attempt_id TEXT NOT NULL,
 owner_hash TEXT NOT NULL, base_binding_epoch INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('starting','new','scanned','confirmed','expired','failed')),
 secret_enc TEXT, expires_at INTEGER NOT NULL, next_poll_at INTEGER NOT NULL,
 result_json TEXT CHECK(json_valid(result_json) OR result_json IS NULL),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(slug, attempt_id),
 CHECK((status IN ('new','scanned'))=(secret_enc IS NOT NULL))
);
CREATE UNIQUE INDEX app_auth_current ON app_auth_sessions(slug) WHERE status IN ('starting','new','scanned');
CREATE INDEX app_auth_expiry ON app_auth_sessions(expires_at);
