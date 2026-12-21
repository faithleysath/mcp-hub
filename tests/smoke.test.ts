import { it, expect } from "vitest";
import { active } from "../scripts/smoke";
import { catalog } from "../catalog";
it.each(["online", "maintenance", "degraded"])("smoke: %s", (status) => {
  const services = catalog.map(({ slug }, i) => ({
    slug,
    status: i ? "online" : status,
  }));
  const run = () =>
    active(Object.fromEntries(services.map((s) => [s.slug, s])), {
      ok: true,
      services,
    });
  if (status === "degraded") expect(run).toThrow();
  else expect(run()).toEqual(catalog.slice(status === "online" ? 0 : 1));
});
