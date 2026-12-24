export const generation = {
  temperature: 0,
  chat_template_kwargs: { enable_thinking: false },
} as const;
export function output(result: any) {
  const value = result.response ?? result.choices?.[0]?.message?.content;
  return typeof value === "string" ? JSON.parse(value) : value;
}
export function runAI(
  env: { AI: Ai },
  model: string,
  input: unknown,
  options?: AiOptions,
) {
  return env.AI.run(model, input as Record<string, unknown>, options);
}
