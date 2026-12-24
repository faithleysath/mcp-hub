import { it, expect, vi } from "vitest";
import { smoke } from "../scripts/smoke";
it("requires a smoke key before sending requests", async () => {
  vi.stubEnv("SMOKE_API_KEY", "");
  try {
    await expect(smoke()).rejects.toThrow(/SMOKE_API_KEY/);
  } finally {
    vi.unstubAllEnvs();
  }
});
