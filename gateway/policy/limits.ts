import type { ServiceSlug } from "../../shared/services";
import { tiers, highCostDefault } from "../../shared/policy";
import type { Env } from "../env";
import { expensive, type Config, type Limits } from "./runtime";
type Check = [string, Limits];
export class Windows {
  private counters = new Map<string, { minute: number; burst: number }>();
  private minute = -1;
  private burst = -1;
  take(checks: Check[], now = Date.now()) {
    const m = Math.floor(now / 60000),
      b = Math.floor(now / 10000);
    if (m !== this.minute) {
      this.counters.clear();
      this.minute = m;
    }
    if (b !== this.burst) {
      for (const row of this.counters.values()) row.burst = 0;
      this.burst = b;
    }
    for (const [key, cap] of checks) {
      const row = this.counters.get(key);
      if (!row) continue;
      if (row.minute >= cap.minute) return 60;
      if (row.burst >= cap.burst) return 10;
    }
    for (const [key] of checks) {
      const row = this.counters.get(key) ?? { minute: 0, burst: 0 };
      row.minute++;
      row.burst++;
      this.counters.set(key, row);
    }
    return 0;
  }
}
export class Limited extends Error {
  constructor(readonly retry: number) {
    super("Rate limited");
  }
}
export function limiter(
  env: Env,
  c: Config,
  user: string | null,
  hash: string,
) {
  const actor = user
    ? "user:" + user
    : "ip:" + (parseInt(hash.slice(0, 8), 16) % 64);
  async function take(name: string, checks: Check[]) {
    if (!checks.length) return;
    const stub = env.LIMITER.get(env.LIMITER.idFromName(name));
    const res = await stub.fetch("https://limiter/take", {
      method: "POST",
      body: JSON.stringify(checks),
    });
    if (!res.ok) throw Error("Limit unavailable");
    const retry = await res.json<number>();
    if (retry) throw new Limited(retry);
  }
  return {
    entry(slug: ServiceSlug | "hub", tool: string, child = false) {
      const checks: Check[] = child
        ? []
        : user
          ? [["user", c.user]]
          : [
              [hash, c.anonymous],
              [hash + ":" + slug, c.anonymousByService[slug] ?? c.anonymous],
            ];
      if (expensive.includes(tool))
        checks.push([
          (user ? "" : hash) + ":ai:" + tool,
          c.highCost[tool] ?? highCostDefault,
        ]);
      return take(actor, checks);
    },
    miss(slug: ServiceSlug) {
      return take("svc:" + slug, [
        ["global", c.globalByService[slug] ?? tiers.global],
      ]);
    },
  };
}
