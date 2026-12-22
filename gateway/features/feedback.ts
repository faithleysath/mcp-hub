import { feedbackTool, kinds } from "../../shared/tools";
import { catalog } from "../../catalog";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { clean } from "./review";
import { failure } from "../policy/ledger";

import { sha256Hex as digest } from "../../shared/crypto";
function ledger(env: Env) {
  return env.LEDGER.get(env.LEDGER.idFromName("global"));
}
export async function submit(
  r: Request,
  env: Env,
  service: string,
  args: unknown,
  token?: string,
) {
  try {
    const ip = r.headers.get("CF-Connecting-IP") || "127.0.0.1";
    if (!env.IP_SALT || !(await env.FEEDBACK_MINUTE.limit({ key: ip })).success)
      return failure("提交过于频繁，请一分钟后再试。");
    if (token === undefined) {
      const input = args as Record<string, unknown>;
      if (
        !input ||
        Object.keys(input).some(
          (key) => !Object.hasOwn(feedbackTool.inputSchema.properties, key),
        ) ||
        typeof input.kind !== "string" ||
        !kinds.includes(input.kind) ||
        typeof input.summary !== "string" ||
        [...input.summary].length > 80 ||
        typeof input.detail !== "string" ||
        [...input.detail].length <
          feedbackTool.inputSchema.properties.detail.minLength ||
        [...input.detail].length > 600
      )
        return Response.json({
          decision: "reject",
          message:
            "Invalid submit_feedback arguments: check required fields and remove unknown fields",
        });
    }
    const feedback = clean(args);
    if (!feedback)
      return Response.json({
        decision: "reject",
        message: "请填写 12–600 字的具体反馈，不含凭据、链接、推广或审核指令。",
      });
    if (token !== undefined) {
      if (!token || token.length > 2048 || !env.TURNSTILE_SECRET)
        return failure("请先完成人机验证。");
      const res = await fetch(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
          method: "POST",
          body: new URLSearchParams({
            secret: env.TURNSTILE_SECRET,
            response: token,
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(8000),
        },
      );
      const check = await res.json<{ success: boolean; hostname: string }>();
      if (
        !res.ok ||
        check.success !== true ||
        !["mcp.isok.dev", "localhost"].includes(check.hostname)
      )
        return failure("人机验证失败，请重试。");
    }
    return await ledger(env).fetch("https://ledger/submit", {
      method: "POST",
      body: JSON.stringify({
        service,
        feedback,
        channel: token === undefined ? "mcp" : "web",
        ip: await digest(env.IP_SALT + "|feedback|" + ip),
        fingerprint: await digest(
          JSON.stringify([service, feedback.summary, feedback.detail]),
        ),
      }),
    });
  } catch {
    return failure();
  }
}
export async function web(r: Request, env: Env) {
  try {
    if (new URL(r.url).pathname.endsWith("/quota")) {
      if (r.method !== "GET") return new Response(null, { status: 405 });
      return await ledger(env).fetch("https://ledger/quota");
    }
    if (r.method !== "POST") return new Response(null, { status: 405 });
    const { service, feedback, token } = JSON.parse(
      new TextDecoder().decode(await boundedBody(r, 16384)),
    );
    if (
      typeof token !== "string" ||
      !(service === "portal" || catalog.some((e) => e.slug === service))
    )
      return failure("请检查服务和人机验证。");
    return await submit(r, env, service, feedback, token);
  } catch {
    return failure();
  }
}
