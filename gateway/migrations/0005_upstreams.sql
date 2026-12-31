CREATE TABLE upstreams (
 id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
 endpoint_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 protocol_version TEXT, session_id TEXT,
 auth_kind TEXT NOT NULL CHECK(auth_kind IN ('none','bearer','headers','oauth2')),
 auth_status TEXT NOT NULL CHECK(auth_status IN ('ready','pending','expired','error')),
 credential_epoch INTEGER NOT NULL DEFAULT 0, row_version INTEGER NOT NULL DEFAULT 0,
 public_headers_json TEXT NOT NULL DEFAULT '{}', credentials_enc TEXT, token_expires_at INTEGER,
 approved_hash TEXT, approved_snapshot_json TEXT, latest_hash TEXT, latest_snapshot_json TEXT,
 last_synced_at INTEGER, last_sync_error TEXT,
 review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending','reviewing','approved','rejected','quota_exceeded','review_error')),
 review_trigger TEXT CHECK(review_trigger IN ('auto','manual')), review_id TEXT, review_started_at INTEGER,
 review_report_json TEXT, reviewed_at INTEGER, auto_review_day TEXT NOT NULL DEFAULT '',
 auto_review_count INTEGER NOT NULL DEFAULT 0 CHECK(auto_review_count BETWEEN 0 AND 10),
 created_at INTEGER NOT NULL
);
CREATE TABLE upstream_oauth_flows (
 state_hash TEXT PRIMARY KEY, upstream_id TEXT NOT NULL REFERENCES upstreams(id) ON DELETE CASCADE,
 owner_hash TEXT NOT NULL, expected_issuer TEXT NOT NULL, secret_enc TEXT NOT NULL,
 credential_epoch INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX upstream_oauth_flows_expiry ON upstream_oauth_flows(expires_at);
ALTER TABLE oauth_grants ADD COLUMN upstream_id TEXT REFERENCES upstreams(id) ON DELETE CASCADE;
CREATE INDEX oauth_upstream_grants ON oauth_grants(upstream_id);
