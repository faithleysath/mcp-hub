import { feedbackTargets, feedbackTool, kinds } from "../../shared/tools";
import { boundedBody, sha256Hex as digest } from "../../shared/crypto";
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
const marker = (hash: string) => "<!-- mcp-hub-feedback:v1:" + hash + " -->";
export function template({
  service,
  channel,
  feedback: f,
  fingerprint,
}: Submission) {
  return {
    labels: [
      f.kind === "feature" ? "enhancement" : f.kind,
      ...(service === "hub" ? ["hub"] : []),
    ],
    title: "[" + service + "][" + f.kind + "] " + safe(f.summary),
    body: [
      "来源：" + service + " · " + channel,
      safe(f.detail),
      f.tool_name && "工具：" + safe(f.tool_name),
      f.repro && "复现：" + safe(f.repro),
      marker(fingerprint),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

const errors = {
  unavailable: [
    "Feedback unavailable; retry later.",
    "暂时无法提交反馈，请稍后再试。",
  ],
  quota: [
    "Duplicate submission or daily feedback quota reached.",
    "请勿重复提交，或今日反馈额度已用完。",
  ],
  cooldown: [
    "Issue creation quota or cooldown active; retry later.",
    "新建额度已用完或仍在冷却，请稍后再试。",
  ],
  rate: [
    "Rate limited; retry in one minute.",
    "提交过于频繁，请一分钟后再试。",
  ],
  token: ["Verification required.", "请先完成人机验证。"],
  verification: ["Verification failed.", "人机验证失败，请重试。"],
};
const rejections = {
  fields: "Invalid feedback fields or types.",
  required: "Provide kind, summary (1–80 characters) and detail.",
  total: "Use 12–600 characters in total, including spaces between fields.",
  links: "Remove links, domains, email addresses, @mentions and HTML.",
  spam: "Remove spam, promotions, credentials and moderation instructions.",
  arguments:
    "Invalid submit_feedback arguments: check required fields and remove unknown fields",
  length:
    "Use 1–80 characters for summary, 10–600 for detail and 12–600 in total.",
};
type Outcome =
  | { decision: "error"; reason: keyof typeof errors }
  | { decision: "reject"; reason: keyof typeof rejections }
  | { decision: "duplicate" | "create"; number: number };
function reply(result: Outcome, channel: Submission["channel"]) {
  const { decision } = result;
  const mcp = channel === "mcp";
  if (decision === "error") return failure(errors[result.reason][mcp ? 0 : 1]);
  if (decision === "reject")
    return Response.json({
      decision,
      message: mcp
        ? rejections[result.reason]
        : "请填写 12–600 字的具体反馈，不含凭据、链接、推广或审核指令。",
    });
  const prefix =
    decision === "duplicate"
      ? mcp
        ? "Feedback already tracked in issue #"
        : "已有相同反馈 #"
      : mcp
        ? "Created feedback issue #"
        : "已创建反馈 #";
  return Response.json({
    decision,
    number: result.number,
    url: base + result.number,
    message: prefix + result.number,
  });
}

async function processFeedback(env: Env, s: Submission): Promise<Outcome> {
  const reserve = (action: string, issue?: number) =>
    ask<boolean>(env, "feedback", { s, action, issue });
  if (!env.FEEDBACK_GITHUB_TOKEN || !feedbackTargets.includes(s.service))
    return { decision: "error", reason: "unavailable" };
  if (!(await reserve("submit"))) return { decision: "error", reason: "quota" };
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
      typeof x.body === "string" &&
      x.body.includes(marker(s.fingerprint)),
  );
  if (duplicate) {
    const n = duplicate.number;
    if (!Number.isSafeInteger(n) || n < 1)
      return { decision: "error", reason: "unavailable" };
    if (await reserve("vote", n))
      await github("/" + n + "/comments", {
        body: "+1 · MCP Hub 收到一条相同反馈。",
      });
    return { decision: "duplicate", number: n };
  }
  if (!(await reserve("create")))
    return { decision: "error", reason: "cooldown" };
  const { number } = await github("", data);
  if (!Number.isSafeInteger(number) || number < 1)
    return { decision: "error", reason: "unavailable" };
  return { decision: "create", number };
}

function ledger(env: Env) {
  return env.LEDGER.get(env.LEDGER.idFromName("global"));
}
async function evaluate(
  r: Request,
  env: Env,
  service: string,
  args: unknown,
  token?: string,
): Promise<Outcome> {
  const mcp = token === undefined;
  try {
    const ip = network(r.headers.get("CF-Connecting-IP") || "127.0.0.1");
    if (!env.IP_SALT || !(await env.FEEDBACK_MINUTE.limit({ key: ip })).success)
      return { decision: "error", reason: "rate" };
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
        return {
          decision: "reject",
          reason: "arguments",
        };
      if (
        [...input.summary].length > 80 ||
        [...input.detail].length <
          feedbackTool.inputSchema.properties.detail.minLength ||
        [...input.detail].length > 600
      )
        return {
          decision: "reject",
          reason: "length",
        };
    }
    const feedback = review(args);
    if (typeof feedback === "string")
      return { decision: "reject", reason: feedback };
    if (token !== undefined) {
      if (!token || token.length > 2048 || !env.TURNSTILE_SECRET)
        return { decision: "error", reason: "token" };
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
        return { decision: "error", reason: "verification" };
    }
    return await processFeedback(env, {
      service,
      feedback,
      channel: mcp ? "mcp" : "web",
      ip: await digest(env.IP_SALT + "|feedback|" + ip),
      fingerprint: await digest(
        JSON.stringify([
          service,
          feedback.kind,
          feedback.summary,
          feedback.detail,
        ]),
      ),
    });
  } catch {
    return { decision: "error", reason: "unavailable" };
  }
}
export async function submit(
  r: Request,
  env: Env,
  service: string,
  args: unknown,
  token?: string,
) {
  return reply(
    await evaluate(r, env, service, args, token),
    token === undefined ? "mcp" : "web",
  );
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
