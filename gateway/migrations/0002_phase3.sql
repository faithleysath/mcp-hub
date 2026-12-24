DROP TRIGGER aggregate_usage;
ALTER TABLE usage_events RENAME TO old_usage_events;
CREATE TABLE usage_events (
 id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, call_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('elevenlabs','workers_ai','hk_media','r2')), model_or_op TEXT NOT NULL,
 units INTEGER, unit_type TEXT NOT NULL CHECK(unit_type IN ('seconds','neurons','tokens','bytes','ops')),
 estimated_usd REAL, status TEXT NOT NULL CHECK(status IN ('started','ok','failed','unknown')),
 provider_request_id TEXT, meta_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
INSERT INTO usage_events SELECT * FROM old_usage_events;
DROP TABLE old_usage_events;
CREATE INDEX events_trace ON usage_events(trace_id);
CREATE INDEX events_time ON usage_events(created_at);
CREATE TRIGGER aggregate_usage AFTER UPDATE OF status ON usage_events
WHEN OLD.status='started' AND NEW.status!='started'
BEGIN
 INSERT INTO usage_daily VALUES(date(NEW.created_at/1000,'unixepoch'),NEW.provider,NEW.model_or_op,NEW.unit_type,NEW.units,NEW.estimated_usd,1)
 ON CONFLICT(day,provider,model_or_op,unit_type) DO UPDATE SET
 units=CASE WHEN units IS NOT NULL OR excluded.units IS NOT NULL THEN coalesce(units,0)+coalesce(excluded.units,0) END,
 estimated_usd=CASE WHEN estimated_usd IS NOT NULL OR excluded.estimated_usd IS NOT NULL THEN coalesce(estimated_usd,0)+coalesce(excluded.estimated_usd,0) END,
 call_count=call_count+1;
END;

CREATE TABLE files (
 id TEXT PRIMARY KEY, object_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 mime_type TEXT NOT NULL, kind TEXT NOT NULL, source_service TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','ready','deleting')),
 max_bytes INTEGER NOT NULL CHECK(max_bytes BETWEEN 1 AND 104857600),
 size_bytes INTEGER CHECK(size_bytes BETWEEN 1 AND max_bytes), etag TEXT,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, upload_until INTEGER NOT NULL
);
CREATE INDEX files_page ON files(state,created_at DESC,id DESC);
CREATE INDEX files_expiry ON files(state,expires_at);
CREATE TABLE file_links (
 id TEXT PRIMARY KEY, file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE, filename TEXT NOT NULL,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE INDEX links_file ON file_links(file_id,expires_at);
CREATE INDEX links_expiry ON file_links(expires_at);
CREATE INDEX links_revoked ON file_links(revoked_at) WHERE revoked_at IS NOT NULL;
