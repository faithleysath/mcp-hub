import { feedback as cap } from "../../shared/policy";
import type { Submission } from "./ledger";
export class Budget {
  constructor(private storage: DurableObjectStorage) {
    storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)",
    );
  }
  remaining(now = Date.now()) {
    return {
      issues: cap.issues - this.used("issues", now),
      mcpIssues: cap.mcpIssues - this.used("mcpIssues", now),
    };
  }
  private used(k: string, now: number) {
    return (
      this.storage.sql
        .exec<{ n: number }>(
          "SELECT n FROM counters WHERE k=? AND expires>?",
          k,
          now,
        )
        .toArray()[0]?.n ?? 0
    );
  }
  reserve(
    action: "submit" | "create" | "vote",
    s: Submission,
    issue?: number,
    now = Date.now(),
  ) {
    const day = 86400000,
      midnight = (Math.floor(now / day) + 1) * day;
    const limits: [string, number, number, number?][] = [];
    if (action === "submit") {
      limits.push(
        [s.channel + ":" + s.ip, cap[s.channel], midnight],
        ["fp:" + s.ip + ":" + s.fingerprint, 1, now + 60000],
      );
    }
    if (action === "create") {
      limits.push(
        ["issues", cap.issues, midnight],
        ["cooldown", 1, now + cap.cooldown * 1000],
      );
      if (s.channel === "mcp")
        limits.push(["mcpIssues", cap.mcpIssues, midnight]);
    }
    if (action === "vote")
      limits.push(["vote:" + s.ip + ":" + issue, 1, now + day]);
    return this.take(limits, now);
  }
  private take(limits: [string, number, number, number?][], now: number) {
    return this.storage.transactionSync(() => {
      const sql = this.storage.sql;
      sql.exec("DELETE FROM counters WHERE expires<=?", now);
      if (limits.some(([k, max, , n = 1]) => this.used(k, now) + n > max))
        return false;
      for (const [key, , expires, n = 1] of limits)
        sql.exec(
          "INSERT INTO counters VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET n=n+excluded.n",
          key,
          n,
          expires,
        );
      return true;
    });
  }
}
