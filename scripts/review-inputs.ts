import { execFileSync } from "node:child_process";

export const promptInputs = [
  "catalog/tools.json",
  "catalog/meta.json",
  "catalog/index.ts",
  "shared/tools.ts",
  "shared/failure.ts",
  "shared/services.ts",
  "shared/policy.ts",
  "shared/mcp.ts",
  "gateway/codemode/prompts.ts",
  "gateway/codemode/index.ts",
  "gateway/mcp/protocol.ts",
  "gateway/mcp/scope.ts",
  "scripts/prompt-lint.ts",
  "shared/tool-keywords.ts",
  "scripts/prompt-review.ts",
  "shared/tool-contract.ts",
];
export function reviews(staged: string[], deleted: string[], dirty: string[]) {
  if (deleted.includes("AGENTS.md")) throw Error("禁止删除 AGENTS.md");
  const prompts = staged.some((p) => promptInputs.includes(p));
  const agents = staged.includes("AGENTS.md");
  if (
    dirty.some(
      (p) =>
        (prompts && promptInputs.includes(p)) || (agents && p === "AGENTS.md"),
    )
  )
    throw Error("请先对齐工作区与暂存区的审稿输入");
  return { prompts, agents };
}
if (import.meta.main) {
  const paths = (...args: string[]) =>
    execFileSync(
      "git",
      ["diff", "--no-renames", "--name-only", "-z", ...args],
      { encoding: "utf8" },
    ).split("\0");
  const { prompts, agents } = reviews(
    paths("--cached"),
    paths("--cached", "--diff-filter=D"),
    paths(),
  );
  console.log(
    [prompts ? "prompts" : "", agents ? "agents" : ""]
      .filter(Boolean)
      .join(" "),
  );
}
