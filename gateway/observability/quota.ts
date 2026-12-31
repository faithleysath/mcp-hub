import { sql } from "../../shared/d1";
export const limits = {
  logs: 20000,
  events: 50000,
  payloads: 5000,
  bytes: 128 * 1024 * 1024,
  reports: 500,
};
export function rotate(db: D1Database, reconcile = false) {
  const low = (n: number) => Math.floor(n * 0.92);
  return db.batch([
    ...(reconcile
      ? [
          sql`UPDATE obs_quota SET log_rows=(SELECT count(*) FROM call_logs),event_rows=(SELECT count(*) FROM usage_events),payload_rows=(SELECT count(*) FROM call_payloads),payload_bytes=(SELECT coalesce(sum(stored_bytes),0) FROM call_payloads),report_rows=(SELECT count(*) FROM andon_reports),evidence_rows=(SELECT count(*) FROM andon_evidence),evidence_bytes=(SELECT coalesce(sum(stored_bytes),0) FROM andon_evidence) WHERE id=1`.prepare(
            db,
          ),
        ]
      : []),
    sql`DELETE FROM call_payloads WHERE seq <= (SELECT max(seq) FROM (
 SELECT seq,row_number() OVER (ORDER BY seq DESC) AS n,sum(stored_bytes) OVER (ORDER BY seq DESC) AS b FROM call_payloads
 WHERE (SELECT payload_rows>${limits.payloads} OR payload_bytes>${limits.bytes} FROM obs_quota WHERE id=1)
 ) WHERE n>${low(limits.payloads)} OR b>${low(limits.bytes)})`.prepare(db),
    sql`DELETE FROM call_logs WHERE id IN (SELECT id FROM call_logs ORDER BY seq LIMIT (SELECT CASE WHEN log_rows>${limits.logs} THEN log_rows-${low(limits.logs)} ELSE 0 END FROM obs_quota WHERE id=1))`.prepare(
      db,
    ),
    sql`DELETE FROM usage_events WHERE rowid IN (SELECT rowid FROM usage_events ORDER BY created_at,rowid LIMIT (SELECT CASE WHEN event_rows>${limits.events} THEN event_rows-${low(limits.events)} ELSE 0 END FROM obs_quota WHERE id=1))`.prepare(
      db,
    ),
  ]);
}
