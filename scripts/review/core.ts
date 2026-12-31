import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  renameSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from "node:fs";
import { join } from "node:path";

export const CONCURRENCY = 6;
const endpoint = "http://127.0.0.1:3425/v1/chat/completions";
export function request(system: string, data: unknown) {
  return JSON.stringify({
    model: "kimi/k3.2-flash",
    reasoning_effort: "high",
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: system },
      { role: "user", content: JSON.stringify(data) },
    ],
  });
}
export function key(kind: string, version: string, body: string) {
  return createHash("sha256")
    .update(JSON.stringify([endpoint, kind, version]))
    .update(body)
    .digest("hex");
}
const invalid = "review/invalid-response";
export async function ask(body: string): Promise<unknown> {
  let text: string;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(300000),
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) throw Error("HTTP " + res.status);
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of res.body ?? []) {
      bytes += chunk.byteLength;
      if (bytes > 1024 * 1024) throw Error(invalid);
      parts.push(chunk);
    }
    text = Buffer.concat(parts).toString("utf8");
  } catch (e) {
    if (e instanceof Error && e.message === invalid) throw e;
    throw Error(
      "review/unavailable 请检查本机 Magpie " +
        (e instanceof Error && /^HTTP \d+$/.test(e.message)
          ? e.message
          : "连接或超时"),
    );
  }
  try {
    const choice = JSON.parse(text).choices[0];
    if (
      choice.finish_reason === "length" ||
      typeof choice.message.content !== "string"
    )
      throw Error();
    return JSON.parse(choice.message.content);
  } catch {
    throw Error(invalid);
  }
}
export function atomicWrite(path: string, value: string) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, value, { mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export type Job = {
  kind: "agents" | "copy";
  system: string;
  version: string;
  data: unknown;
  assess: (raw: unknown) => { ok: boolean; verdict: string };
};
async function review(job: Job, dir: string | undefined, send: typeof ask) {
  const body = request(job.system, job.data);
  const digest = key(job.kind, job.version, body);
  const path = dir && join(dir, digest + ".json");
  if (path) {
    try {
      const entry = JSON.parse(readFileSync(path, "utf8"));
      if (entry.key === digest && job.assess(entry.reply).ok)
        return { ok: true, verdict: "PASS", cached: digest };
    } catch {
      /* 损坏、过期或未命中均重新审稿 */
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    let result, reply;
    try {
      reply = await send(body);
      result = job.assess(reply);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("review/unavailable"))
        throw e;
      if (attempt === 0) continue;
      throw Error(invalid + " 两次响应格式或定位依据无效 " + digest);
    }
    if (path && dir && result.ok) {
      mkdirSync(dir, { recursive: true });
      atomicWrite(path, JSON.stringify({ key: digest, reply }));
    }
    return result;
  }
  throw Error(invalid);
}
export async function execute(
  jobs: Job[],
  dir?: string,
  send = ask,
  log: (line: string) => void = console.log,
) {
  const results: ({ ok: boolean } | Error)[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(jobs.length, CONCURRENCY) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        try {
          results[i] = await review(jobs[i]!, dir, send);
        } catch (e) {
          results[i] = e instanceof Error ? e : Error("review/unavailable");
        }
      }
    }),
  );
  const failures = [];
  for (const [i, r] of results.entries()) {
    const label = jobs[i]!.kind + " #" + (i + 1);
    if (r instanceof Error) failures.push(label + " " + r.message);
    else {
      log(label + " " + JSON.stringify(r));
      if (!r.ok) failures.push(label + " review/content 请按定位依据修正文案");
    }
  }
  if (failures.length) throw Error(failures.join("\n"));
}
