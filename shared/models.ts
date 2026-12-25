export const upstreams = [
  "workers_ai",
  "elevenlabs",
  "hk_media",
  "r2",
] as const;
export type Provider = (typeof upstreams)[number];
const worker = <T extends string, I extends string>(task: T, id: I) =>
  ({ task, id, provider: "workers_ai" }) as const;
export const models = {
  summary: [worker("summary", "@cf/zai-org/glm-4.7-flash")],
  vision: [
    {
      ...worker("vision", "@cf/google/gemma-4-26b-a4b-it"),
      disableThinking: true,
    },
    {
      ...worker("vision", "@cf/meta/llama-4-scout-17b-16e-instruct"),
      disableThinking: false,
    },
    {
      ...worker("vision", "@cf/mistralai/mistral-small-3.1-24b-instruct"),
      disableThinking: false,
    },
  ],
  embedding: [worker("embedding", "@cf/baai/bge-m3")],
  rerank: [worker("rerank", "@cf/baai/bge-reranker-base")],
  transcription: [
    { task: "transcription", id: "scribe_v3", provider: "elevenlabs" },
  ],
} as const;
export type WorkerModel = Extract<
  (typeof models)[keyof typeof models][number],
  { provider: "workers_ai" }
>;
