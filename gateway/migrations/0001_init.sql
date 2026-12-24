CREATE TABLE web_sessions (
 session_hash TEXT PRIMARY KEY, github_login TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX web_expiry ON web_sessions(expires_at);
CREATE TABLE api_keys (
 id TEXT PRIMARY KEY, label TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'mcp' CHECK(role IN ('mcp','debug')),
 key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
 created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER
);
CREATE TABLE runtime_config (
 key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE oauth_clients (
 id TEXT PRIMARY KEY, dynamic INTEGER NOT NULL,
 name TEXT NOT NULL, redirects TEXT NOT NULL, method TEXT NOT NULL,
 secret_hash TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE oauth_requests (
 hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_pending ON oauth_requests(expires_at);
CREATE TABLE oauth_grants (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
 resource TEXT NOT NULL, scope TEXT NOT NULL, redirect_uri TEXT NOT NULL,
 challenge TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_client_grants ON oauth_grants(client_id);
CREATE INDEX oauth_expiry ON oauth_grants(expires_at);
CREATE TABLE oauth_tokens (
 hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('code','access','refresh')),
 expires_at INTEGER NOT NULL, consumed_by TEXT
);
CREATE INDEX oauth_family ON oauth_tokens(grant_id);
CREATE INDEX oauth_token_expiry ON oauth_tokens(expires_at) WHERE kind!='refresh';

CREATE TABLE ai_cache (
 cache_key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('digest','transcript')),
 value_json TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX ai_expiry ON ai_cache(expires_at);
CREATE TABLE leases (
 key TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX lease_expiry ON leases(expires_at);
