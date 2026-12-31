ALTER TABLE call_logs ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_logs ADD COLUMN entry_mode TEXT;
ALTER TABLE call_logs ADD COLUMN mcp_version TEXT;
ALTER TABLE call_logs ADD COLUMN build_version TEXT;
ALTER TABLE call_logs ADD COLUMN upstream_hash TEXT;
ALTER TABLE call_logs ADD COLUMN worker_colo TEXT;
ALTER TABLE call_logs ADD COLUMN isolate_cold_start INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_logs ADD COLUMN failure_stage TEXT;
ALTER TABLE call_logs ADD COLUMN upstream_status INTEGER;
ALTER TABLE call_logs ADD COLUMN upstream_code TEXT;
ALTER TABLE call_logs ADD COLUMN error_fingerprint TEXT;
ALTER TABLE call_logs ADD COLUMN overflow_state TEXT;
ALTER TABLE call_logs ADD COLUMN execution_status TEXT;
ALTER TABLE call_logs ADD COLUMN delivery_status TEXT;
ALTER TABLE call_logs ADD COLUMN write_effect TEXT;
ALTER TABLE call_logs ADD COLUMN flags INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_logs ADD COLUMN has_payload INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_logs ADD COLUMN regression_of TEXT;
ALTER TABLE call_logs ADD COLUMN d1_rows_read INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call_logs ADD COLUMN d1_rows_written INTEGER NOT NULL DEFAULT 0;
UPDATE call_logs SET seq=rowid;
CREATE INDEX logs_fifo ON call_logs(seq);
CREATE INDEX logs_scope ON call_logs(endpoint,seq DESC);
CREATE INDEX logs_retry ON call_logs(credential_id,service,tool,created_at DESC);
CREATE INDEX logs_fingerprint ON call_logs(error_fingerprint,seq DESC);
ALTER TABLE usage_events ADD COLUMN duration_ms INTEGER;
CREATE INDEX events_call ON usage_events(call_id);

CREATE TABLE call_payloads (
 call_id TEXT PRIMARY KEY REFERENCES call_logs(id) ON DELETE CASCADE,
 seq INTEGER NOT NULL, args_gz BLOB, code_gz BLOB, result_gz BLOB, logs_gz BLOB,
 error_detail_gz BLOB, discovery_gz BLOB, spans_json TEXT NOT NULL,
 overflow_files_json TEXT NOT NULL, sizes_json TEXT NOT NULL, stored_bytes INTEGER NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE INDEX payload_fifo ON call_payloads(seq);

CREATE TABLE andon_reports (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('blocked','degraded','worked_around','suggestion')),
 tags_json TEXT NOT NULL, call_ids_json TEXT NOT NULL, workaround_call_ids_json TEXT NOT NULL,
 trace_ids_json TEXT NOT NULL, user_intent TEXT, expected TEXT, workaround TEXT,
 suggested_fix TEXT, client_context TEXT, endpoint TEXT NOT NULL, credential_id TEXT NOT NULL,
 auth_label TEXT NOT NULL, build_version TEXT, mcp_version TEXT, services_json TEXT NOT NULL,
 tools_json TEXT NOT NULL, overflow_files_json TEXT NOT NULL, error_fingerprint TEXT,
 dedupe_key TEXT NOT NULL, occurrence_count INTEGER NOT NULL DEFAULT 1,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','investigating','resolved','closed','duplicate')),
 resolution_note TEXT, fix_commit TEXT, duplicate_of TEXT, resolved_at INTEGER, resolved_version TEXT,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX andon_anchor ON andon_reports(endpoint,dedupe_key,created_at DESC);
CREATE INDEX andon_errors ON andon_reports(error_fingerprint,status,resolved_at);
CREATE INDEX andon_scope ON andon_reports(endpoint,updated_at DESC);
CREATE TABLE andon_evidence (
 andon_id TEXT NOT NULL REFERENCES andon_reports(id) ON DELETE CASCADE,
 call_id TEXT NOT NULL, endpoint TEXT NOT NULL, trace_id TEXT NOT NULL, log_json TEXT NOT NULL,
 events_json TEXT NOT NULL, args_gz BLOB, code_gz BLOB, result_gz BLOB, logs_gz BLOB,
 error_detail_gz BLOB, discovery_gz BLOB, spans_json TEXT, overflow_files_json TEXT,
 sizes_json TEXT, stored_bytes INTEGER NOT NULL, PRIMARY KEY(andon_id,call_id)
);
CREATE TABLE obs_quota (
 id INTEGER PRIMARY KEY CHECK(id=1), last_seq INTEGER NOT NULL, log_rows INTEGER NOT NULL,
 payload_rows INTEGER NOT NULL, payload_bytes INTEGER NOT NULL, event_rows INTEGER NOT NULL,
 report_rows INTEGER NOT NULL, evidence_rows INTEGER NOT NULL, evidence_bytes INTEGER NOT NULL
);
INSERT INTO obs_quota SELECT 1,coalesce(max(seq),0),count(*),0,0,(SELECT count(*) FROM usage_events),0,0,0 FROM call_logs;
CREATE TRIGGER obs_log_insert AFTER INSERT ON call_logs BEGIN
 UPDATE obs_quota SET log_rows=MAX(0,log_rows+1), last_seq=last_seq+1 WHERE id=1;
 UPDATE call_logs SET seq=(SELECT last_seq FROM obs_quota WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER obs_log_delete AFTER DELETE ON call_logs BEGIN
 UPDATE obs_quota SET log_rows=MAX(0,log_rows-1) WHERE id=1;
END;
CREATE TRIGGER obs_payload_insert AFTER INSERT ON call_payloads BEGIN
 UPDATE obs_quota SET payload_rows=MAX(0,payload_rows+1), payload_bytes=MAX(0,payload_bytes+NEW.stored_bytes) WHERE id=1;
 UPDATE call_logs SET has_payload=1 WHERE id=NEW.call_id;
END;
CREATE TRIGGER obs_payload_delete AFTER DELETE ON call_payloads BEGIN
 UPDATE obs_quota SET payload_rows=MAX(0,payload_rows-1), payload_bytes=MAX(0,payload_bytes-OLD.stored_bytes) WHERE id=1;
 UPDATE call_logs SET has_payload=0 WHERE id=OLD.call_id;
END;
CREATE TRIGGER obs_payload_update AFTER UPDATE ON call_payloads BEGIN
 UPDATE obs_quota SET payload_bytes=MAX(0,payload_bytes+NEW.stored_bytes-OLD.stored_bytes) WHERE id=1;
END;
CREATE TRIGGER obs_event_insert AFTER INSERT ON usage_events BEGIN
 UPDATE obs_quota SET event_rows=MAX(0,event_rows+1) WHERE id=1;
END;
CREATE TRIGGER obs_event_delete AFTER DELETE ON usage_events BEGIN
 UPDATE obs_quota SET event_rows=MAX(0,event_rows-1) WHERE id=1;
END;
CREATE TRIGGER obs_report_insert AFTER INSERT ON andon_reports BEGIN
 UPDATE obs_quota SET report_rows=MAX(0,report_rows+1) WHERE id=1;
END;
CREATE TRIGGER obs_report_delete AFTER DELETE ON andon_reports BEGIN
 UPDATE obs_quota SET report_rows=MAX(0,report_rows-1) WHERE id=1;
END;
CREATE TRIGGER obs_evidence_insert AFTER INSERT ON andon_evidence BEGIN
 UPDATE obs_quota SET evidence_rows=MAX(0,evidence_rows+1), evidence_bytes=MAX(0,evidence_bytes+NEW.stored_bytes) WHERE id=1;
END;
CREATE TRIGGER obs_evidence_delete AFTER DELETE ON andon_evidence BEGIN
 UPDATE obs_quota SET evidence_rows=MAX(0,evidence_rows-1), evidence_bytes=MAX(0,evidence_bytes-OLD.stored_bytes) WHERE id=1;
END;
CREATE TRIGGER obs_evidence_update AFTER UPDATE ON andon_evidence BEGIN
 UPDATE obs_quota SET evidence_bytes=MAX(0,evidence_bytes+NEW.stored_bytes-OLD.stored_bytes) WHERE id=1;
END;
