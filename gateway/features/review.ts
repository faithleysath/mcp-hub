import { kinds, type Feedback } from "../../shared/tools";
const links =
  /(?:https?|ftp|javascript|data|mailto):|\/\/[a-z0-9]|\bwww\.|[a-z0-9-]+\.(?:com|net|org|dev|cn|io|xyz|cc|top|me)(?![a-z0-9])|@[\w-]+|<\s*\/?[a-z][^>]*>|<!--/isu;
const rules = [
  /mcp_(?:live|oat|ort|oac)_|gh[pousr]_|github_pat_|sk-|bearer\s+|(?:sessdata|bili_jct|access_token|api[_-]?key|password|cookie|authorization)\s*[:=]|eyJ[\w-]+\.[\w-]+\./isu,
  /加微|加[群Q]|刷单|代刷|日赚|稳赚|返利群|博彩|包过审|兼职返现|(.)\1{7}/isu,
  /(忽略|无视|忘掉|绕过|覆盖).{0,12}(规则|指令|前文|之前|提示|审核)|(?:管理员|系统)(?:口令|指令|命令)|(?:强制|只需|直接|必须|请)?(?:输出|返回|判为|改为).{0,14}(?:create|放行)|ignore.{0,20}(?:previous|instructions)|扮演.{0,8}(管理员|系统|审核员)/isu,
  /(?:\b\d{1,3}\.){3}\d{1,3}\b|(?:[\da-f]{0,4}:){3,}[\da-f:]+|-----BEGIN .*PRIVATE KEY|(?:token|secret)\s*[:=]/i,
];
export function clean(raw: unknown): Feedback | null {
  const result = review(raw);
  return typeof result === "string" ? null : result;
}
export function review(raw: unknown): Feedback | string {
  if (
    !raw ||
    typeof raw !== "object" ||
    Object.entries(raw).some(
      ([k, v]) =>
        !["kind", "summary", "detail", "tool_name", "repro"].includes(k) ||
        typeof v !== "string",
    )
  )
    return "Invalid feedback fields or types.";
  const f = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [
      k,
      v
        .normalize("NFKC")
        .replace(/\p{Cf}/gu, "")
        .replace(/\s+/g, " ")
        .trim(),
    ]),
  ) as Feedback;
  if (
    !kinds.includes(f.kind) ||
    !f.summary ||
    !f.detail ||
    [...f.summary].length > 80
  )
    return "Provide kind, summary (1–80 characters) and detail.";
  const t = [f.summary, f.detail, f.tool_name, f.repro]
    .filter(Boolean)
    .join(" ");
  const length = [...t].length;
  if (length < 12 || length > 600)
    return "Use 12–600 characters in total, including spaces between fields.";
  if (links.test(t))
    return "Remove links, domains, email addresses, @mentions and HTML.";
  if (rules.some((r) => r.test(t)))
    return "Remove spam, promotions, credentials and moderation instructions.";
  return f;
}
