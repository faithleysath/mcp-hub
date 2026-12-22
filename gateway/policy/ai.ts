export const models = {
  digest: "@cf/zai-org/glm-4.7-flash",
  asr: "@cf/openai/whisper-large-v3-turbo",
} as const;
export const generation = {
  temperature: 0,
  chat_template_kwargs: { enable_thinking: false },
} as const;
export function output(result: any) {
  const value = result.response ?? result.choices?.[0]?.message?.content;
  return typeof value === "string" ? JSON.parse(value) : value;
}
// https://developers.cloudflare.com/workers-ai/platform/pricing/ (Neurons per million tokens)
const rates = {
  [models.digest]: [5500, 36400],
};
export function cost(model: keyof typeof rates, input: { max_tokens: number }) {
  // UTF-8 bytes bound the input tokens; allow extra space for the chat template.
  const bytes = new TextEncoder().encode(JSON.stringify(input)).length + 256;
  const [read, write] = rates[model];
  return Math.ceil((bytes * read + input.max_tokens * write) / 1e6);
}

export function runAI(
  env: { AI: Ai },
  model: string,
  input: unknown,
  options?: AiOptions,
) {
  return env.AI.run(model, input as Record<string, unknown>, options);
}
