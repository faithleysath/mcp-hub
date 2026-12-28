import type { Config } from "../../shared/policy";
import type { ServiceSlug } from "../../shared/services";
import { hasBucket } from "./files";
import type { Env } from "../env";
import { Fault } from "../../shared/failure";
export { Fault };
export function guard(env: Env, c: Config, ...deps: (ServiceSlug | "r2")[]) {
  const ready = {
    r2: hasBucket(env),
  };
  for (const k of deps) {
    if (Object.hasOwn(ready, k)) {
      const key = k as keyof typeof ready;
      if (!ready[key] || c.upstreams[key] === false)
        throw new Fault("MAINTENANCE");
    } else if (c.services[k as ServiceSlug]?.enabled === false)
      throw new Fault("MAINTENANCE");
  }
}
