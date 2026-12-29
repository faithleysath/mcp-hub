import type { Config } from "../../shared/policy";
import type { ServiceSlug } from "../../shared/services";
import { Fault, LocalRejection } from "../../shared/failure";
export { Fault };
export function guard(
  bucket: boolean,
  c: Config,
  ...deps: (ServiceSlug | "r2")[]
) {
  const ready = {
    r2: bucket,
  };
  for (const k of deps) {
    if (Object.hasOwn(ready, k)) {
      const key = k as keyof typeof ready;
      if (!ready[key] || c.upstreams[key] === false)
        throw new LocalRejection("MAINTENANCE");
    } else if (c.services[k as ServiceSlug]?.enabled === false)
      throw new LocalRejection("MAINTENANCE");
  }
}
