import type { ServiceSlug } from "../shared/services";
import metadata from "./meta.json" with { type: "json" };
export const meta: Record<
  ServiceSlug,
  { serverInfo: { name: string; version: string }; instructions?: string }
> = metadata;
import { services, type Service } from "../shared/services.ts";
import tools from "./tools.json" with { type: "json" };
export type Entry = Service & { tools: { name: string; title: string }[] };
export const catalog: Entry[] = services.map((e) => ({
  ...e,
  tools: tools
    .filter((t) => t.service === e.slug)
    .map(({ name, title }) => ({ name, title })),
}));
export { endpoint } from "../shared/services.ts";
export { tiers } from "../shared/policy.ts";
