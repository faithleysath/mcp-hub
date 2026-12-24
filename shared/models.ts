export const models = {
  summary: ["@cf/zai-org/glm-4.7-flash"],
  vision: [
    "@cf/google/gemma-4-26b-a4b-it",
    "@cf/meta/llama-4-scout-17b-16e-instruct",
    "@cf/mistralai/mistral-small-3.1-24b-instruct",
  ],
  embedding: ["@cf/baai/bge-m3"],
  rerank: ["@cf/baai/bge-reranker-base"],
  transcription: ["scribe_v3"],
} as const;
export const upstreams = [
  "workers_ai",
  "elevenlabs",
  "hk_media",
  "r2",
] as const;
