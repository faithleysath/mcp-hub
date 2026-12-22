import { edgeCache } from "../adapters/cache";
import index from "../../catalog/tools.json";
import type { Env } from "../env";
type Counts = Record<string, Record<string, number>>;
const query =
  "SELECT blob1 AS slug, blob3 AS tool, COUNT(*) AS calls FROM events.analyticsEngine.mcp_hub WHERE timestamp >= NOW() - INTERVAL '7' DAY AND blob2 = 'tools/call' AND blob4 = 'ok' GROUP BY slug, tool";
type Row = { slug: string; tool: string; calls: number | string };
function publish(rows: Row[]) {
  const counts: Counts = Object.create(null);
  for (const { slug, tool, calls } of rows) {
    const count = Number(calls);
    if (
      Number.isSafeInteger(count) &&
      count >= 5 &&
      !["other", "search_tools", "run_code", "submit_feedback"].includes(
        tool,
      ) &&
      index.some((t) => t.service === slug && t.name === tool)
    ) {
      (counts[slug] ??= Object.create(null))[tool] = count;
    }
  }
  return counts;
}
export class UsageSnapshot {
  constructor(private sql: SqlStorage) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS usage_snapshot (id INTEGER PRIMARY KEY CHECK(id=1),checked INTEGER NOT NULL,data TEXT)",
    );
  }
  get(data?: { counts: Counts; checked: number }) {
    if (data) {
      this.sql.exec(
        "UPDATE usage_snapshot SET data=? WHERE id=1 AND checked=?",
        JSON.stringify(data.counts),
        data.checked,
      );
      return true;
    }
    const now = Date.now();
    const prior = this.sql
      .exec<{ checked: number; data: string | null }>(
        "SELECT checked,data FROM usage_snapshot WHERE id=1",
      )
      .toArray()[0];
    const stale = () => {
      if (!prior?.data) return null;
      const counts = JSON.parse(prior.data) as Counts;
      return publish(
        Object.entries(counts).flatMap(([slug, tools]) =>
          Object.entries(tools).map(([tool, calls]) => ({ slug, tool, calls })),
        ),
      );
    };
    if (prior && now - prior.checked < 900000) return { counts: stale() };
    // Reserve the interval before I/O, including failures and object restarts.
    this.sql.exec(
      "INSERT INTO usage_snapshot(id,checked) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET checked=excluded.checked",
      now,
    );
    return { counts: stale(), checked: now };
  }
}
export async function usage(r: Request, env: Env, ctx: ExecutionContext) {
  if (r.method !== "GET")
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  if (r.url.includes("?")) return new Response(null, { status: 400 });
  const key = "https://mcp.isok.dev/api/usage";
  const policy = "public, max-age=300, s-maxage=600";
  try {
    const hit = await edgeCache().match(key);
    if (hit) {
      // Cache API may substitute the zone's four-hour browser TTL on reads.
      const response = new Response(hit.body, hit);
      response.headers.set("Cache-Control", policy);
      return response;
    }
    const snapshot = await env.LEDGER.get(
      env.LEDGER.idFromName("global"),
    ).fetch("https://internal/usage");
    if (!snapshot.ok) throw Error();
    let { counts, checked } = await snapshot.json<{
      counts: Counts | null;
      checked?: number;
    }>();
    if (checked) {
      try {
        counts = publish((await env.SQL.query<Row>({ query })).data);
        await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(
          "https://internal/usage",
          { method: "POST", body: JSON.stringify({ counts, checked }) },
        );
      } catch {
        /* Retain last successful snapshot. */
      }
    }
    if (!counts) throw Error();
    const response = Response.json(counts, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": policy,
      },
    });
    ctx.waitUntil(
      edgeCache()
        .put(key, response.clone())
        .catch(() => {}),
    );
    return response;
  } catch {
    return new Response(null, { status: 503 });
  }
}
