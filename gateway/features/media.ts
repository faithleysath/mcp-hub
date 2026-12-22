import { mediaOutputs } from "../../shared/media";
import { runAI } from "../policy/ai";
import type { Env } from "../env";
import { Limited, limiter } from "../policy/limits";
import { runtime } from "../policy/runtime";
import { media as limits, aiBudget } from "../../shared/policy";
import { boundedBody } from "../../shared/crypto";
import { models } from "../policy/ai";
import { digestLimits } from "../../shared/policy";
const day = 86400000;
class Notice extends Error {}
async function origin(env: Env, body: object, audio = false) {
  const r = await fetch(
    "https://bili-origin.isok.dev/internal/" + (audio ? "audio" : "media"),
    {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa("gateway:" + env.BILIBILI_ORIGIN_KEY),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(22000),
    },
  );
  if (!r.ok) {
    void r.body?.cancel();
    throw new Notice(
      r.status === 400
        ? "请核对视频、分 P、时间和参数范围"
        : r.status === 429
          ? "媒体服务繁忙或流量已用完"
          : "媒体暂时不可用，请稍后再试",
    );
  }
  if (audio && r.headers.get("Content-Type") !== "audio/mpeg") throw Error();
  return boundedBody(r, audio ? 1048576 : 512 * 1024);
}
const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));
export async function mediaCall(
  env: Env,
  id: number | string,
  tool: string,
  args: unknown,
  ip: string,
  miss?: () => Promise<void>,
) {
  try {
    const ledger = env.LEDGER.get(env.LEDGER.idFromName("global"));
    const ask = async (data: object) => {
      const response = await ledger.fetch("https://internal/media", {
        method: "POST",
        body: JSON.stringify({ tool, ip, ...data }),
      });
      if (!response.ok) throw Error("Budget unavailable");
      const reply = await response.json<any>();
      if (reply.error) throw new Notice(reply.error);
      if (tool !== "transcript" && reply.ok !== true)
        throw Error("Budget unavailable");
      return reply;
    };
    const transcript = tool === "transcript";
    if (!transcript) await ask({});
    await miss?.();
    const reply = json(await origin(env, { tool, args }));
    const data = transcript
      ? reply.segments
        ? reply
        : await ask({ meta: reply })
      : reply.structuredContent;
    const structuredContent =
      mediaOutputs[tool as keyof typeof mediaOutputs].parse(data);
    const result = {
      structuredContent,
      content: [
        { type: "text", text: JSON.stringify(structuredContent) },
        ...(transcript
          ? []
          : reply.content.filter(
              (block: { type: string }) => block.type === "image",
            )),
      ],
    };
    const res = Response.json(
      { jsonrpc: "2.0", id, result },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
    await boundedBody(
      res.clone(),
      1024 * (transcript ? 128 : tool === "overview" ? 160 : 384),
    );
    return res;
  } catch (e) {
    if (e instanceof Limited) throw e;
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: e instanceof Notice ? e.message : "媒体服务暂不可用",
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
  }
}
type Meta = {
  video: string;
  videoKey: string;
  page: number;
  cid: string;
  language: string;
  start: number;
  end: number;
};
type Segment = { start: number; end: number; text: string };
export function blocks({ start, end }: Meta) {
  const offsets = [Math.floor(start / 60) * 60];
  if (end > offsets[0] + 60) offsets.push(offsets[0] + 60);
  return offsets;
}
export class MediaLedger {
  private active?: { key: string; job: Promise<Segment[]> };
  constructor(
    private store: DurableObjectStorage,
    private env: Env,
  ) {
    store.sql.exec(
      "CREATE TABLE IF NOT EXISTS media_usage (k TEXT PRIMARY KEY,n INTEGER NOT NULL,expires INTEGER NOT NULL)",
    );
    store.sql.exec(
      "CREATE TABLE IF NOT EXISTS transcript_cache (k TEXT PRIMARY KEY,data TEXT NOT NULL,expires INTEGER NOT NULL)",
    );
  }
  // Use the existing ASR minute counter so deploys and audio refunds preserve today's balance.
  usage(now = Date.now()) {
    return this.store.sql
      .exec<{ k: string; n: number }>(
        "SELECT k,n FROM media_usage WHERE expires>? AND k IN ('asr','digest')",
        now,
      )
      .toArray()
      .reduce(
        (sum, r) => sum + r.n * (r.k === "asr" ? limits.asr.perMinute : 1),
        0,
      );
  }
  private fits(extra: number, now: number, cap: number) {
    return this.usage(now) + extra <= cap - aiBudget.review;
  }
  reserveDigest(
    ip: string,
    n: number,
    now = Date.now(),
    budget = aiBudget.total,
  ) {
    if (!ip || !Number.isSafeInteger(n) || n < 1) return false;
    return this.store.transactionSync(() => {
      const sql = this.store.sql,
        midnight = (Math.floor(now / day) + 1) * day;
      sql.exec("DELETE FROM media_usage WHERE expires<=?", now);
      const used = (key: string) =>
        sql
          .exec<{ n: number }>("SELECT n FROM media_usage WHERE k=?", key)
          .toArray()[0]?.n ?? 0;
      if (
        !this.fits(n, now, budget) ||
        used("digest") + n > digestLimits.neurons ||
        (!ip.startsWith("user:") && used("digest:" + ip) >= digestLimits.ip)
      )
        return false;
      for (const key of ip.startsWith("user:")
        ? ["digest"]
        : ["digest", "digest:" + ip])
        sql.exec(
          "INSERT INTO media_usage VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET n=n+excluded.n",
          key,
          key === "digest" ? n : 1,
          midnight,
        );
      return true;
    });
  }
  reserve(
    tool: "overview" | "frames" | "asr",
    ip: string,
    video = "",
    now = Date.now(),
    budget = aiBudget.total,
  ) {
    const sql = this.store.sql,
      midnight = (Math.floor(now / day) + 1) * day,
      cap = limits[tool];
    const rows: [string, number, number][] = [[tool, cap.total, midnight]];
    if (!ip.startsWith("user:")) rows.push([tool + ":" + ip, cap.ip, midnight]);
    if (tool === "overview")
      rows.push(["minute:" + ip, limits.overview.minute, now + 60000]);
    if (tool === "asr") {
      rows.push(["video:" + video, limits.asr.video, midnight]);
      // Ring-fence all feedback calls plus a margin, independently of today's submissions.
      if (
        limits.asr.total * limits.asr.perMinute > limits.asr.neurons ||
        limits.asr.neurons + limits.asr.reserved > aiBudget.total
      )
        throw new Notice("保留意见箱额度，暂停转写");
    }
    return this.store.transactionSync(() => {
      sql.exec("DELETE FROM media_usage WHERE expires<=?", now);
      if (tool === "asr" && !this.fits(limits.asr.perMinute, now, budget))
        throw new Notice("业务 AI 额度已用完");
      for (const [key, max] of rows)
        if (
          (sql
            .exec<{ n: number }>("SELECT n FROM media_usage WHERE k=?", key)
            .toArray()[0]?.n ?? 0) >= max
        )
          throw new Notice("已达媒体额度上限，请稍后再试");
      for (const [k, , expires] of rows)
        sql.exec(
          "INSERT INTO media_usage VALUES (?,1,?) ON CONFLICT(k) DO UPDATE SET n=n+1",
          k,
          expires,
        );
      return () =>
        this.store.transactionSync(() => {
          for (const [k] of rows)
            sql.exec(
              "UPDATE media_usage SET n=n-1 WHERE k=? AND expires=?",
              k,
              midnight,
            );
        });
    });
  }
  private async infer(
    m: Meta,
    offset: number,
    key: string,
    ip: string,
    budget: number,
  ) {
    const reservedDay = Math.floor(Date.now() / day);
    const refund = this.reserve("asr", ip, m.videoKey, Date.now(), budget);
    let audio = "";
    try {
      await limiter(this.env, await runtime(this.env.DB), null, ip).miss(
        "bilibili",
      );
      const bytes = await origin(
        this.env,
        { video: m.video, page: m.page, start: offset },
        true,
      );
      if (!bytes.length || !this.env.AI) throw Error();
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      audio = btoa(binary);
    } catch (e) {
      refund();
      throw e;
    }
    if (Math.floor(Date.now() / day) !== reservedDay)
      throw new Notice("额度重置，请重试");
    const output: any = await runAI(
      this.env,
      models.asr,
      { audio, language: m.language, vad_filter: true },
      { signal: AbortSignal.timeout(45_000) },
    );
    const segments: Segment[] = output.segments
      .map((s: any) => ({
        start: offset + Math.max(0, +s.start),
        end: offset + Math.min(60, +s.end),
        text: String(s.text).trim(),
      }))
      .filter((s: Segment) => s.text && s.end > s.start);
    const data = JSON.stringify(segments);
    if (new TextEncoder().encode(data).length > 26000) throw Error();
    this.store.sql.exec(
      "INSERT OR REPLACE INTO transcript_cache VALUES (?,?,?)",
      key,
      data,
      Date.now() + day,
    );
    return segments;
  }
  async handle(
    {
      tool,
      ip,
      meta: m,
    }: {
      tool: "overview" | "frames" | "transcript";
      ip: string;
      meta: Meta;
    },
    budget = aiBudget.total,
  ) {
    try {
      if (tool !== "transcript") {
        this.reserve(tool, ip);
        return Response.json({ ok: true });
      }
      const sql = this.store.sql,
        segments: Segment[] = [];
      sql.exec("DELETE FROM transcript_cache WHERE expires<=?", Date.now());
      let chargedMinutes = 0;
      for (const offset of blocks(m)) {
        const key = [m.videoKey, m.cid, m.language, offset].join(":");
        const row = sql
          .exec<{ data: string }>(
            "SELECT data FROM transcript_cache WHERE k=?",
            key,
          )
          .toArray()[0];
        if (row) {
          segments.push(...JSON.parse(row.data));
          continue;
        }
        if (this.active && this.active.key !== key)
          throw new Notice("转写正在使用中，请稍后再试");
        if (!this.active) {
          chargedMinutes++;
          this.active = {
            key,
            job: this.infer(m, offset, key, ip, budget).finally(() => {
              this.active = undefined;
            }),
          };
        }
        segments.push(...(await this.active.job));
      }
      return Response.json({
        source: "asr",
        language: m.language,
        start: m.start,
        end: m.end,
        segments: segments.filter((s) => s.end > m.start && s.start < m.end),
        cached: !chargedMinutes,
        chargedMinutes,
      });
    } catch (e) {
      return Response.json({
        error:
          e instanceof Notice
            ? e.message
            : "转写失败或 AI 额度不足，未自动重试",
      });
    }
  }
}
