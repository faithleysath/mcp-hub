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
  private inFlight?: Promise<Counts | null>;
  constructor(
    private sql: SqlStorage,
    private binding: AnalyticsSQLBinding,
  ) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS usage_snapshot (id INTEGER PRIMARY KEY CHECK(id=1),checked INTEGER NOT NULL,data TEXT)",
    );
  }
  async get() {
    if (!this.inFlight)
      this.inFlight = this.refresh().finally(() => {
        this.inFlight = undefined;
      });
    const counts = await this.inFlight;
    return counts ? Response.json(counts) : new Response(null, { status: 503 });
  }
  private async refresh() {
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
    if (prior && now - prior.checked < 900000) return stale();
    // Reserve the interval before I/O, including failures and object restarts.
    this.sql.exec(
      "INSERT INTO usage_snapshot(id,checked) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET checked=excluded.checked",
      now,
    );
    try {
      const counts = publish((await this.binding.query<Row>({ query })).data);
      this.sql.exec(
        "UPDATE usage_snapshot SET data=? WHERE id=1",
        JSON.stringify(counts),
      );
      return counts;
    } catch {
      return stale();
    }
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
    const response = new Response(snapshot.body, {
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
