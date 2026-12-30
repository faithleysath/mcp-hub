import { services } from "../../shared/services";
import { it, expect } from "vitest";
import { loadBuiltSite } from "../../scripts/build";

it("renders account modal controls strictly according to service capabilities", async () => {
  const { site } = await loadBuiltSite();
  for (const service of services) {
    const page = site[`servers/${service.slug}.html`]!;
    expect(page).toBeTruthy();
    for (const id of ["manage", "open-account"])
      expect(page.includes('id="' + id + '"')).toBe("account" in service);
  }
});
