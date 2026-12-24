import { it, expect } from "vitest";
import { series, diagnostic } from "./reports";
it("fills UTC gaps across months and copies a placeholder, not a credential", () => {
  const points = series(
    [
      {
        day: "2026-03-01",
        provider: "elevenlabs",
        unit_type: "seconds",
        model_or_op: "scribe_v3",
        units: 10,
        call_count: 1,
        estimated_usd: 0.01,
      },
    ],
    "2026-02-28",
    7,
  );
  expect(points).toHaveLength(7);
  expect(points[0].total).toBe(0);
  expect(points[1].total).toBe(0.01);
  expect(diagnostic("trace")).toContain("$MCP_DEBUG_KEY");
  expect(diagnostic("trace")).toContain("/api/debug/traces/trace");
});
