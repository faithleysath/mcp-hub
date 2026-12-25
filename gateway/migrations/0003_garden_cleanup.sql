DROP TABLE api_keys;
DROP TABLE ai_cache;
DROP TABLE runtime_config;
CREATE TABLE oauth_pairing (id INTEGER PRIMARY KEY CHECK(id=1), expires_at INTEGER NOT NULL);
ALTER TABLE oauth_grants ADD COLUMN last_used_at INTEGER;
