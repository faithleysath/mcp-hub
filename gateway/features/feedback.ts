import { feedbackTargets, feedbackTool, kinds } from "../../shared/tools";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { review } from "./review";
import type { Submission } from "../policy/ledger";
import { ask } from "../policy/inference";
import { network } from "../policy/credits";
const repo = "faithleysath/mcp-hub",
  base = "https://github.com/" + repo + "/issues/";
export const failure = (message = "暂时无法提交反馈，请稍后再试。") =>
  Response.json({ decision: "error", message, url: base + "new" });

function safe(s: string) {
  return s.replace(/[`<>@#&[\]\\*_~!|]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) + 0xfee0),
  );
}
export function template({ service, channel, feedback: f }: Submission) {
  return {
    labels: [
      f.kind === "feature" ? "enhancement" : f.kind,
      ...(service === "hub" ? ["hub"] : []),
    ],
    title: "[" + service + "][" + f.kind + "] " + safe(f.summary),
    body: [
      "来源：" + service + " · " + channel,
      "说明：" + safe(f.detail),
      f.tool_name && "工具：" + safe(f.tool_name),
      f.repro && "复现：" + safe(f.repro),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

function unavailable(mcp: boolean) {
  return failure(mcp ? "Feedback unavailable; retry later." : undefined);
}

async function processFeedback(env: Env, s: Submission) {
  const mcp = s.channel === "mcp";
  const reserve = (action: string, issue?: number) =>
    ask<boolean>(env, "feedback", { s, action, issue });
  if (!env.FEEDBACK_GITHUB_TOKEN || !feedbackTargets.includes(s.service))
    return unavailable(mcp);
  if (!(await reserve("submit")))
    return failure(
      mcp
        ? "Duplicate submission or daily feedback quota reached."
        : "请勿重复提交，或今日反馈额度已用完。",
    );
  async function github(path: string, data?: object) {
    const r = await fetch(
      "https://api.github.com/repos/" + repo + "/issues" + path,
      {
        method: data ? "POST" : "GET",
        headers: {
          "User-Agent": "mcp-hub-feedback",
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + env.FEEDBACK_GITHUB_TOKEN,
          "Content-Type": "application/json",
        },
        body: data ? JSON.stringify(data) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok) throw Error("GitHub unavailable");
    return r.json<any>();
  }

  const data = template(s);
  const issues = await github("?state=open&sort=updated&per_page=30");
  const duplicate = issues.find(
    (x: any) =>
      !x.pull_request &&
      x.title === data.title &&
      x.body?.split("\n\n")[1] === data.body.split("\n\n")[1],
  );
  if (duplicate) {
    const n = duplicate.number;
    if (!Number.isSafeInteger(n) || n < 1) return unavailable(mcp);
    if (await reserve("vote", n))
      await github("/" + n + "/comments", {
        body: "+1 · MCP Hub 收到一条相同反馈。",
      });
    return Response.json({
      decision: "duplicate",
      number: n,
      url: base + n,
      message:
        (mcp ? "Feedback already tracked in issue #" : "已有相同反馈 #") + n,
    });
  }
  if (!(await reserve("create")))
    return failure(
      mcp
        ? "Issue creation quota or cooldown active; retry later."
        : "新建额度已用完或仍在冷却，请稍后再试。",
    );
  const { number } = await github("", data);
  if (!Number.isSafeInteger(number) || number < 1) return unavailable(mcp);
  return Response.json({
    decision: "create",
    number,
    url: base + number,
    message: (mcp ? "Created feedback issue #" : "已创建反馈 #") + number,
  });
}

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
  const mcp = token === undefined;
  try {
    const ip = network(r.headers.get("CF-Connecting-IP") || "127.0.0.1");
    if (!env.IP_SALT || !(await env.FEEDBACK_MINUTE.limit({ key: ip })).success)
      return failure(
        mcp
          ? "Rate limited; retry in one minute."
          : "提交过于频繁，请一分钟后再试。",
      );
    if (mcp) {
      const input = args as Record<string, unknown>;
      if (
        !input ||
        Object.keys(input).some(
          (key) => !Object.hasOwn(feedbackTool.inputSchema.properties, key),
        ) ||
        typeof input.kind !== "string" ||
        !kinds.includes(input.kind) ||
        typeof input.summary !== "string" ||
        typeof input.detail !== "string"
      )
        return Response.json({
          decision: "reject",
          message:
            "Invalid submit_feedback arguments: check required fields and remove unknown fields",
        });
      if (
        [...input.summary].length > 80 ||
        [...input.detail].length <
          feedbackTool.inputSchema.properties.detail.minLength ||
        [...input.detail].length > 600
      )
        return Response.json({
          decision: "reject",
          message:
            "Use 1–80 characters for summary, 10–600 for detail and 12–600 in total.",
        });
    }
    const feedback = review(args);
    if (typeof feedback === "string")
      return Response.json({
        decision: "reject",
        message: mcp
          ? feedback
          : "请填写 12–600 字的具体反馈，不含凭据、链接、推广或审核指令。",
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
    return await processFeedback(env, {
      service,
      feedback,
      channel: mcp ? "mcp" : "web",
      ip: await digest(env.IP_SALT + "|feedback|" + ip),
      fingerprint: await digest(
        JSON.stringify([service, feedback.summary, feedback.detail]),
      ),
    });
  } catch {
    return unavailable(mcp);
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
    if (typeof token !== "string" || !feedbackTargets.includes(service))
      return failure("请检查服务和人机验证。");
    return await submit(r, env, service, feedback, token);
  } catch {
    return failure();
  }
}
