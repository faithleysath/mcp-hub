import type { ServiceSlug } from "./services.ts";
export const neteasePlaybackEnabled: boolean = true;
export const codeMode = { calls: 32, parallel: 4, timeoutMs: 120000 };
export type Config = {
  services: Partial<Record<ServiceSlug, { enabled: boolean }>>;
  upstreams: { r2?: boolean };
  file_ttl_sec: number;
};
export const policy: Config = {
  services: {},
  upstreams: {},
  file_ttl_sec: 259200,
};
