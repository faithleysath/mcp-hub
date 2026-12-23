CREATE TABLE oauth_clients (
 id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id) ON DELETE CASCADE,
 name TEXT NOT NULL, redirects TEXT NOT NULL, method TEXT NOT NULL,
 secret_hash TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX oauth_owner ON oauth_clients(owner,created_at);
CREATE TABLE oauth_requests (
 hash TEXT PRIMARY KEY, session_hash TEXT, payload TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_pending ON oauth_requests(expires_at);
CREATE TABLE oauth_grants (
 id TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 resource TEXT NOT NULL, scope TEXT NOT NULL, redirect_uri TEXT NOT NULL,
 challenge TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_apps ON oauth_grants(user_id,resource);
CREATE INDEX oauth_client_grants ON oauth_grants(client_id);
CREATE INDEX oauth_expiry ON oauth_grants(expires_at);
CREATE TABLE oauth_tokens (
 hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('code','access','refresh')),
 expires_at INTEGER NOT NULL, consumed_by TEXT
);
CREATE INDEX oauth_family ON oauth_tokens(grant_id);
CREATE INDEX oauth_token_expiry ON oauth_tokens(expires_at) WHERE kind!='refresh';
