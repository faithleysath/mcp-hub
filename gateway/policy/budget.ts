import {
  aiBudget,
  codeMode,
  media,
  feedback as cap,
} from "../../shared/policy";
import { cost, models } from "./ai";
import type { Submission } from "./ledger";
import type { prompt } from "../features/review";
export function reviewCost(input: ReturnType<typeof prompt>, fallback = false) {
  return cost(fallback ? models.reviewFallback : models.review, input);
}
export class Budget {
  constructor(private storage: DurableObjectStorage) {
    storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)",
    );
  }
  remaining(now = Date.now()) {
    return {
      ai: cap.ai - this.used("ai", now),
      issues: cap.issues - this.used("issues", now),
      mcpIssues: cap.mcpIssues - this.used("mcpIssues", now),
    };
  }
  reviewUsage() {
    return this.used("reviewN", Date.now());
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
    action: "submit" | "create" | "review" | "vote",
    s: Submission,
    issue?: number,
    now = Date.now(),
    neurons = 1,
    available: number = aiBudget.review,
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
    if (action === "review") {
      if (
        !Number.isSafeInteger(neurons) ||
        neurons < 1 ||
        media.asr.neurons + aiBudget.review > aiBudget.total
      )
        return false;
      limits.push(
        ["ai", cap.ai, midnight],
        ["reviewN", Math.min(available, aiBudget.review), midnight, neurons],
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
  code(ip: string, now = Date.now()) {
    const midnight = (Math.floor(now / 86400000) + 1) * 86400000;
    return this.take(
      [
        ["run:minute:" + ip, codeMode.minute, now + 60000],
        ...(!ip.startsWith("user:")
          ? [
              ["run:ip:" + ip, codeMode.ip, midnight] as [
                string,
                number,
                number,
              ],
            ]
          : []),
        ["run:total", codeMode.total, midnight],
      ],
      now,
    );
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
