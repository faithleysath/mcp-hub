import { runtime } from "./platform/runtime";
import { UsageSnapshot } from "./usage";
import {
  aiBudget,
  codeMode,
  media,
  feedback as cap,
} from "../../shared/policies";
import type { Feedback } from "../../shared/feedback";
import type { Env } from "./index";
import { parse, prompt, type Issue } from "./review";

const repo = "faithleysath/mcp-hub",
  base = "https://github.com/" + repo + "/issues/";
export const failure = (message = "暂时无法完成审校，请稍后再试。") =>
  Response.json({ decision: "error", message, url: base + "new" });
type Channel = "web" | "mcp";
export type Submission = {
  channel: Channel;
  service: string;
  ip: string;
  fingerprint: string;
  feedback: Feedback;
};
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

function safe(s: string) {
  return s.replace(/[`<>@#&[\]\\*_~!|]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) + 0xfee0),
  );
}
export function template({ service, channel, feedback: f }: Submission) {
  return {
    labels: [f.kind === "feature" ? "enhancement" : f.kind],
    title: "[" + service + "][" + f.kind + "] " + safe(f.summary),
    body: [
      "来源：" + service + " · " + channel,
      "说明：" + safe(f.detail),
      f.tool_name && "工具：" + safe(f.tool_name),
      f.repro && "复现：" + safe(f.repro),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
import { MediaLedger } from "./media";
import { models, cost } from "./ai";
import { DigestLedger } from "./digest";
export class FeedbackLedger {
  private media: MediaLedger;
  private digests: DigestLedger;
  private usage: UsageSnapshot;
  private budget: Budget;
  private env: Env;
  private cache?: { until: number; open: Issue[] };
  constructor(ctx: DurableObjectState, env: Env) {
    this.budget = new Budget(ctx.storage);
    this.usage = new UsageSnapshot(ctx.storage.sql, env.SQL);
    this.media = new MediaLedger(ctx.storage, env);
    this.digests = new DigestLedger(ctx.storage.sql, this.media, env);
    this.env = env;
  }
  private async github(path: string, data?: object) {
    const r = await fetch(
      "https://api.github.com/repos/" + repo + "/issues" + path,
      {
        method: data ? "POST" : "GET",
        headers: {
          "User-Agent": "mcp-hub-feedback",
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + this.env.FEEDBACK_GITHUB_TOKEN,
          "Content-Type": "application/json",
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok) throw Error("GitHub unavailable");
    return r.json<any>();
  }
  private async candidates() {
    if (this.cache && this.cache.until > Date.now()) return this.cache.open;
    const issues = await this.github("?state=open&sort=updated&per_page=30");
    const open: Issue[] = issues
      .filter((x: any) => !x.pull_request)
      .slice(0, 10)
      .map((x: any) => [
        x.number,
        x.title.slice(0, 100),
        (x.body ?? "").slice(0, 160),
      ]);
    this.cache = { open, until: Date.now() + 300000 };
    return open;
  }
  async fetch(r: Request) {
    const path = new URL(r.url).pathname;
    if (path === "/neurons")
      return Response.json(this.budget.reviewUsage() + this.media.usage());
    if (path === "/usage") return this.usage.get();
    if (path === "/code")
      return Response.json(this.budget.code(await r.text()));
    if (path === "/digests") return this.digests.lookup(await r.json());
    if (r.method === "POST")
      this.media.dailyCap = (await runtime(this.env.DB)).aiDailyNeuronsCap;
    if (path === "/digest") return this.digests.handle(await r.json());
    if (path === "/media") return this.media.handle(await r.json());
    if (r.method === "GET")
      return Response.json(this.budget.remaining(), {
        headers: { "Cache-Control": "public, max-age=30" },
      });
    try {
      const s = await r.json<Submission>();
      if (!this.env.FEEDBACK_GITHUB_TOKEN || !this.env.AI) return failure();
      // Reserve before external I/O. Never retry an ambiguous GitHub write.
      if (!this.budget.remaining().ai || !this.budget.reserve("submit", s))
        return failure("请勿重复提交，或今日反馈额度已用完。");
      const open = await this.candidates().catch(() => null);
      if (!open) return failure("暂时无法查询已有反馈，请稍后再试。");
      const input = prompt(s.service + " " + JSON.stringify(s.feedback), open);
      if (
        !this.budget.reserve(
          "review",
          s,
          undefined,
          Date.now(),
          reviewCost(input),
          this.media.dailyCap - this.media.usage(),
        )
      )
        return failure();
      let result;
      try {
        result = await this.env.AI.run(models.review, input);
      } catch {
        if (
          !this.budget.reserve(
            "review",
            s,
            undefined,
            Date.now(),
            reviewCost(input, true),
            this.media.dailyCap - this.media.usage(),
          )
        )
          return failure();
        result = await this.env.AI.run(models.reviewFallback, input);
      }
      const { decision, candidate } = parse(result, open);
      if (decision === "reject")
        return Response.json({
          decision,
          message: "请具体描述产品问题或建议，不要包含审核指令。",
        });
      if (decision === "duplicate" && candidate) {
        if (this.budget.reserve("vote", s, candidate))
          await this.github("/" + candidate + "/comments", {
            body: "+1 · MCP Hub 收到一条相同反馈。",
          });
        return Response.json({
          decision,
          number: candidate,
          url: base + candidate,
          message: "已有相同反馈 #" + candidate,
        });
      }
      if (!this.budget.reserve("create", s))
        return failure("新建额度已用完或仍在冷却，请稍后再试。");
      const data = template(s);
      const { number } = await this.github("", data);
      if (!Number.isSafeInteger(number) || number < 1) throw Error();
      this.cache = {
        until: Date.now() + 300000,
        open: [[number, data.title, data.body.slice(0, 160)], ...open].slice(
          0,
          10,
        ) as Issue[],
      };
      return Response.json({
        decision,
        number,
        url: base + number,
        message: "已创建反馈 #" + number,
      });
    } catch {
      return failure();
    }
  }
}
