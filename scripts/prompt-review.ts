import { isDeepStrictEqual } from "node:util";
import { catalog } from "../catalog";
import { searchServices } from "../gateway/codemode";
import { keywords } from "../shared/tool-keywords";
import { scope } from "../gateway/mcp/scope";
import { directTools } from "../gateway/mcp/protocol";
import { buildCatalog } from "./catalog";
import { promptInputs } from "./review-inputs";
import { lintAllPrompts } from "./prompt-lint";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { z } from "zod";
import {
  getHubPromptSnapshot,
  type PromptMeta,
  type PromptTool,
} from "./prompt-lint";

import { system, project, decide, promptReviewSchema } from "./review/copy";
const field = z.string().trim().min(1);
const issue = z.strictObject({
  location: field,
  rule: field,
  reason: field,
  suggestion: field,
});
export const reviewSchema = z.strictObject({
  verdict: z.enum(["PASS", "FAIL"]),
  blocks: z.array(issue),
  nits: z.array(issue),
});
export function passed(review: z.infer<typeof reviewSchema>) {
  return review.verdict === "PASS" && review.blocks.length === 0;
}

export const reviewEffort = "high";
export function reviewConfig() {
  const model = process.env.PROMPT_REVIEW_MODEL || "kimi/k3.2-flash";
  const base = new URL(process.env.MAGPIE_BASE_URL || "http://127.0.0.1:3425");
  if (
    !["http:", "https:"].includes(base.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error("MAGPIE_BASE_URL 须为本机无凭证地址。");
  return { model, base };
}

async function requestJson(
  { model, base }: ReturnType<typeof reviewConfig>,
  system: string,
  data: unknown,
) {
  const response = await fetch(new URL("/v1/chat/completions", base), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(300000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      reasoning_effort: reviewEffort,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: JSON.stringify(data) },
      ],
    }),
  });
  if (!response.ok) throw new Error(`magpie HTTP ${response.status}`);
  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return JSON.parse(body.choices?.[0]?.message?.content ?? "null") as unknown;
}
export async function requestReview(...args: Parameters<typeof requestJson>) {
  const result = reviewSchema.safeParse(await requestJson(...args));
  if (!result.success) throw new Error("审稿结果不符合 JSON 契约。");
  return result.data;
}

export function git(...args: string[]) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
type PromptReview = z.infer<typeof promptReviewSchema>;
const version = "TDQS-2";
export const CONCURRENCY = 6;
const digestHex = z.string().regex(/^[0-9a-f]{64}$/);
const ticketSchema = z.strictObject({
  version: z.literal(version),
  context: digestHex,
  batches: z.record(digestHex, z.unknown()),
});

type Snapshot = {
  meta: PromptMeta;
  tools: (PromptTool & { id: string; service: string })[];
};
function snapshot(read: (path: string) => string): Snapshot {
  return {
    meta: JSON.parse(read("catalog/meta.json")),
    tools: JSON.parse(read("catalog/tools.json")),
  };
}
function summary(t: Snapshot["tools"][number]) {
  const { id, title, description } = t;
  return { id, title, description, keywords: keywords[id] };
}
export function reviewBatches(
  current: Snapshot,
  previous?: Snapshot,
  changed: string[] = [],
) {
  const access = scope();
  const hub = getHubPromptSnapshot();
  const group = (s: Snapshot, slug: string) => ({
    instructions: s.meta[slug]?.instructions,
    tools: s.tools.filter((t) => t.service === slug),
  });
  const before = new Map(previous?.tools.map((t) => [t.id, t]));
  const diff = previous
    ? {
        removed: previous.tools
          .filter((t) => !current.tools.some((item) => item.id === t.id))
          .map((t) => t.id),
        changed: current.tools
          .filter((t) => JSON.stringify(t) !== JSON.stringify(before.get(t.id)))
          .map((t) => t.id),
      }
    : undefined;
  const root = {
    scope: access.map,
    services: Object.fromEntries(searchServices),
    ownsInstructions: true,
    group: {
      instructions: hub.instructions,
      tools: hub.tools.map((t) => project(t, "hub." + t.name)),
    },
    targets: hub.tools.map((t) => "hub." + t.name),
    siblings: current.tools.map(summary),
    diff,
  };
  const all =
    !previous ||
    changed.some((p) =>
      [
        "shared/tool-keywords.ts",
        "scripts/prompt-review.ts",
        "gateway/mcp/protocol.ts",
        "shared/services.ts",
        "shared/tool-contract.ts",
      ].includes(p),
    );
  const services = catalog.flatMap((entry) => {
    const slug = entry.slug;
    const body = group(current, slug);
    const companions = new Set(
      directTools(entry, access)
        .filter((t) => t.owner.slug !== slug)
        .map((t) => t.def.id),
    );
    const siblings = current.tools
      .filter((t) => companions.has(t.id))
      .map(summary);
    if (
      !all &&
      previous &&
      JSON.stringify(group(previous, slug)) === JSON.stringify(body) &&
      !diff?.changed.some((id) => companions.has(id)) &&
      !diff?.removed.some((id) => entry.fileIO && id.startsWith("files."))
    )
      return [];
    const count = Math.max(1, Math.min(3, Math.ceil(body.tools.length / 10)));
    const size = Math.ceil(body.tools.length / count);
    return Array.from({ length: count }, (_, i) => {
      const tools = body.tools.slice(i * size, (i + 1) * size);
      const targets = tools.map((t) => t.id);
      const others = body.tools
        .filter((t) => !targets.includes(t.id))
        .map(({ id, name, description }) => ({
          id,
          name,
          description: description?.split(/(?<=[。！？])/u, 1)[0],
        }));
      return {
        scope: slug,
        targets,
        ownsInstructions: i === 0,
        group: {
          instructions: body.instructions,
          tools: tools.map((t) => project(t, t.id)),
        },
        siblings: [...siblings, ...others],
        diff: diff && {
          removed: diff.removed.filter(
            (id) =>
              before.get(id)?.service === slug ||
              (entry.fileIO && id.startsWith("files.")),
          ),
          changed: diff.changed.filter(
            (id) => targets.includes(id) || companions.has(id),
          ),
        },
      };
    });
  });
  return [root, ...services];
}

export function atomicWrite(path: string, value: string) {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, value, "utf8");
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export async function runWithConcurrency(
  count: number,
  limit: number,
  worker: (index: number) => Promise<void>,
) {
  let next = 0;
  const workers = Math.min(Math.max(1, limit), count);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < count) {
        await worker(next++);
      }
    }),
  );
}

const io = {
  read: (path: string) => readFileSync(path, "utf8"),
  git,
  exists: existsSync,
  write: atomicWrite,
  ask: requestJson,
  log: (value: unknown) => console.log(JSON.stringify(value)),
};
export async function review(mode: "staged" | "all", ops = io) {
  const all = mode === "all";
  const staged = (path: string) => ops.git("show", ":" + path);
  const current = snapshot(all ? ops.read : staged);
  if (all) {
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(buildCatalog())), current))
      throw Error("目录与工作树不一致，请运行 npm run catalog");
  } else {
    for (const path of promptInputs)
      if (ops.read(path) !== staged(path))
        throw Error("请先对齐工作区与暂存区的审稿输入");
  }
  const errors = lintAllPrompts({
    meta: current.meta,
    catalogTools: current.tools,
  });
  if (errors.length) throw Error(errors.join("\n"));
  const previous = all
    ? undefined
    : snapshot((path) => ops.git("show", "HEAD:" + path));
  const changed = all
    ? []
    : ops
        .git("diff", "--cached", "--name-only", "--", ...promptInputs)
        .trim()
        .split("\n");
  const batches = reviewBatches(current, previous, changed);
  const config = reviewConfig();
  const instruction =
    system +
    (all ? "只审当前工作树快照。" : "只审暂存后的快照，删除项仅供对照。");
  const digest = (value: unknown) =>
    createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const context = all
    ? undefined
    : digest({
        version,
        instruction,
        config,
        previous,
        source: [
          "shared/tool-keywords.ts",
          "scripts/prompt-review.ts",
          "shared/tool-contract.ts",
          "scripts/prompt-lint.ts",
        ].map(staged),
      });
  const batchKeys = context
    ? batches.map((batch) => digest({ context, batch }))
    : [];
  const ticket = all
    ? undefined
    : ops.git("rev-parse", "--git-path", "prompt-review-pass.json").trim();
  const cachedBatches: Record<string, PromptReview> = {};
  if (ticket && context && ops.exists(ticket)) {
    try {
      const parsed = ticketSchema.safeParse(JSON.parse(ops.read(ticket)));
      if (parsed.success && parsed.data.context === context) {
        Object.assign(cachedBatches, parsed.data.batches);
      }
    } catch {
      /* 旧票据或损坏 JSON 按未命中处理，重审后覆盖为新格式 */
    }
  }
  const persist = (entries: Record<string, PromptReview>) => {
    if (!ticket || !context) return;
    ops.write(
      ticket,
      JSON.stringify({ version, context, batches: entries }) + "\n",
    );
  };
  const results: (ReturnType<typeof decide> | undefined)[] = Array(
    batches.length,
  );
  const reused: boolean[] = Array(batches.length).fill(false);
  const pending: number[] = [];
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    const batchKey = batchKeys[i];
    const cached = batchKey ? cachedBatches[batchKey] : undefined;
    if (batchKey && cached) {
      try {
        const assessed = decide(cached, batch);
        if (assessed.ok) {
          results[i] = assessed;
          reused[i] = true;
          continue;
        }
      } catch {
        /* 无效评分或阻断项需重新审稿 */
      }
      delete cachedBatches[batchKey];
    }
    pending.push(i);
  }
  const activeEntries = () =>
    Object.fromEntries(batchKeys.map((key, i) => [key, results[i]!.review]));
  if (pending.length === 0 && context) {
    if (Object.keys(cachedBatches).length !== batchKeys.length) {
      persist(activeEntries());
    }
    ops.log("复用通过票据 " + digest(current));
    return;
  }
  const failures: unknown[] = [];
  await runWithConcurrency(pending.length, CONCURRENCY, async (slot) => {
    const index = pending[slot]!;
    const batch = batches[index]!;
    try {
      const result = decide(await ops.ask(config, instruction, batch), batch);
      results[index] = result;
      const batchKey = batchKeys[index];
      if (result.ok && batchKey) {
        const nextEntries = { ...cachedBatches, [batchKey]: result.review };
        persist(nextEntries);
        cachedBatches[batchKey] = result.review;
      }
    } catch (error) {
      failures[index] = error;
    }
  });
  let ok = true;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    if (reused[i]) {
      const label = batch.targets.join(",");
      ops.log(`复用批次票据 ${label} ${batchKeys[i]}`);
    } else if (results[i]) {
      ops.log(results[i]);
      ok &&= results[i]!.ok;
    }
  }
  const firstFailure = failures.find((error) => error !== undefined);
  if (firstFailure !== undefined) throw firstFailure;
  if (!ok) throw Error("提示词审稿未通过，请按阻断项修正");
  if (context && Object.keys(cachedBatches).length !== batchKeys.length) {
    persist(activeEntries());
  }
}

if (import.meta.main)
  review(process.argv.includes("--all") ? "all" : "staged").catch(
    (error: unknown) => {
      const reason =
        error instanceof SyntaxError
          ? "无效 JSON"
          : error instanceof Error
            ? error.message
            : "请求失败";
      console.error(
        `[prompt-review] ${reason}。请确认本机 magpie 已启动，检查 MAGPIE_BASE_URL、/v1/models 和 PROMPT_REVIEW_MODEL，超时请稍后重试。`,
      );
      process.exitCode = 1;
    },
  );
