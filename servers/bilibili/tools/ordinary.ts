import { defineTool } from "../../../shared/mcp";
import { z } from "zod";
import { inputs, outputs } from "../contracts";
import type { Api } from "../upstream/client";
import { malformed } from "../upstream/failure";
export function rating(score: unknown) {
  return typeof score === "number" && score > 0 ? { rating: score } : {};
}
export function rows(value: any): any[] {
  if (!Array.isArray(value)) throw malformed();
  return value;
}
export function ordinary<K extends keyof typeof inputs>(
  name: K,
  title: string,
  description: string,
  run: (
    args: z.output<(typeof inputs)[K]>,
    get: (
      path: string,
      params?: Record<string, string | number>,
    ) => Promise<any>,
  ) => Promise<object>,
) {
  return defineTool({
    name,
    title,
    description,
    input: inputs[name],
    output: outputs[name],
    handler(a, api: Api) {
      const signal = AbortSignal.timeout(18000);
      return run(a, (path, params = {}) => api(path, params, signal));
    },
  });
}
