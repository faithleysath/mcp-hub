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

CREATE TABLE call_logs (
 id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, parent_id TEXT, service TEXT NOT NULL, tool TEXT NOT NULL,
 endpoint TEXT NOT NULL, auth_kind TEXT NOT NULL, credential_id TEXT NOT NULL, auth_label TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('ok','tool_error','error','timeout','busy')), http_status INTEGER NOT NULL,
 error_code TEXT, error_message TEXT CHECK(length(error_message)<=512),
 cache_status TEXT CHECK(cache_status IN ('hit','miss','bypass')), duration_ms INTEGER NOT NULL,
 req_bytes INTEGER NOT NULL, res_bytes INTEGER NOT NULL, args_preview TEXT CHECK(length(args_preview)<=1024),
 meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
);
CREATE INDEX logs_time ON call_logs(created_at DESC,id DESC);
CREATE INDEX logs_trace ON call_logs(trace_id);
CREATE INDEX logs_parent ON call_logs(parent_id);
CREATE INDEX logs_status ON call_logs(status,created_at DESC);
CREATE TABLE usage_events (
 id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, call_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('elevenlabs','workers_ai','hk_media')), model_or_op TEXT NOT NULL,
 units INTEGER, unit_type TEXT NOT NULL CHECK(unit_type IN ('seconds','neurons','tokens','bytes')),
 estimated_usd REAL, status TEXT NOT NULL CHECK(status IN ('started','ok','failed','unknown')),
 provider_request_id TEXT, meta_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX events_trace ON usage_events(trace_id);
CREATE INDEX events_time ON usage_events(created_at);
CREATE TABLE usage_daily (
 day TEXT NOT NULL, provider TEXT NOT NULL, model_or_op TEXT NOT NULL, unit_type TEXT NOT NULL,
 units INTEGER, estimated_usd REAL, call_count INTEGER NOT NULL,
 PRIMARY KEY(day,provider,model_or_op,unit_type)
);
CREATE TRIGGER aggregate_usage AFTER UPDATE OF status ON usage_events
WHEN OLD.status='started' AND NEW.status!='started'
BEGIN
 INSERT INTO usage_daily VALUES(date(NEW.created_at/1000,'unixepoch'),NEW.provider,NEW.model_or_op,NEW.unit_type,NEW.units,NEW.estimated_usd,1)
 ON CONFLICT(day,provider,model_or_op,unit_type) DO UPDATE SET
 units=CASE WHEN units IS NOT NULL OR excluded.units IS NOT NULL THEN coalesce(units,0)+coalesce(excluded.units,0) END,
 estimated_usd=CASE WHEN estimated_usd IS NOT NULL OR excluded.estimated_usd IS NOT NULL THEN coalesce(estimated_usd,0)+coalesce(excluded.estimated_usd,0) END,
 call_count=call_count+1;
END;
