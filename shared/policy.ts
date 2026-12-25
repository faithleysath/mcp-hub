import type { ServiceSlug } from "./services.ts";
import { models, type upstreams } from "./models.ts";
export const codeMode = { calls: 16, parallel: 4 };
export const media = { bytes: 100 * 1024 ** 3 };
export type Config = {
  services: Partial<Record<ServiceSlug, { enabled: boolean }>>;
  upstreams: Partial<Record<(typeof upstreams)[number], boolean>>;
  file_ttl_sec: number;
  models: { [K in keyof typeof models]: (typeof models)[K][number] };
};
export const policy: Config = {
  services: {},
  upstreams: {},
  file_ttl_sec: 259200,
  models: {
    summary: models.summary[0],
    vision: models.vision[0],
    embedding: models.embedding[0],
    rerank: models.rerank[0],
    transcription: models.transcription[0],
  },
};
