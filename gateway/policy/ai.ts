import type { WorkerModel } from "../../shared/models";
import { start } from "../usage";
import type { Env } from "../env";
export const generation = {
  temperature: 0,
  chat_template_kwargs: { enable_thinking: false },
} as const;
export function output(result: any) {
  const value = result.response ?? result.choices?.[0]?.message?.content;
  return typeof value === "string" ? JSON.parse(value) : value;
}
export async function runAI(
  env: Env,
  model: WorkerModel,
  input: unknown,
  options?: AiOptions,
) {
  const finish = await start(env, model.provider, model.id, "tokens");
  try {
    const result: any = await env.AI.run(
      model.id as string,
      input as Record<string, unknown>,
      options,
    );
    const u = result?.usage,
      inputTokens = u?.prompt_tokens,
      outputTokens = u?.completion_tokens;
    const split = [inputTokens, outputTokens].every(
      (x) => Number.isSafeInteger(x) && x >= 0,
    );
    const total =
      u?.total_tokens ?? (split ? inputTokens + outputTokens : undefined);
    await finish("ok", {
      units: Number.isSafeInteger(total) && total >= 0 ? total : undefined,
      meta: split
        ? { prompt_tokens: inputTokens, completion_tokens: outputTokens }
        : {},
    });
    return result;
  } catch (e) {
    await finish("failed");
    throw e;
  }
}
