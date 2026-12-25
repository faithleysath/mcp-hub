import type { Config } from "../../shared/policy";
import type { ServiceSlug } from "../../shared/services";
import type { upstreams } from "../../shared/models";
import { hasBucket } from "./files";
import type { Env } from "../env";
import { Fault } from "../../shared/failure";
export { Fault };
export function guard(
  env: Env,
  c: Config,
  ...deps: (ServiceSlug | (typeof upstreams)[number])[]
) {
  const ready = {
    workers_ai: !!env.AI,
    r2: hasBucket(env),
    elevenlabs: !!env.ELEVENLABS_API_KEY,
    hk_media: !!env.BILIBILI_ORIGIN_KEY,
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
