import { expect, it, vi } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  execute,
  key,
  request,
  ask,
  CONCURRENCY,
  type Job,
} from "../../scripts/review/core";
import { materialize, reviews } from "../../scripts/review-inputs";
import { execFileSync } from "node:child_process";

const job = (id: string): Job => ({
  kind: "agents",
  version: "2",
  system: "文档",
  data: { id },
  assess: (reply) => {
    if (typeof reply !== "boolean") throw Error("schema");
    return { ok: reply, verdict: reply ? "PASS" : "FAIL" };
  },
});
const silent = () => {};
it("binds the exact sent request to its endpoint, model, effort, rubric, facts and evaluator", async () => {
  const body = request("system", { fact: "one" });
  const digest = key("agents", "1", body);
  const parsed = JSON.parse(body);
  expect(parsed.model).toBe("kimi/k3.2-flash");
  for (const changed of [
    request("new", { fact: "one" }),
    request("system", { fact: "two" }),
    JSON.stringify({ ...parsed, model: "other" }),
    JSON.stringify({ ...parsed, reasoning_effort: "low" }),
  ])
    expect(key("agents", "1", changed)).not.toBe(digest);
  expect(key("agents", "2", body)).not.toBe(digest);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: "true" } }] }),
    )
    .mockRejectedValueOnce(Error("timeout"))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(new Response("a".repeat(1024 * 1024 + 1)));
  vi.stubEnv("MAGPIE_BASE_URL", "https://example.invalid");
  vi.stubGlobal("fetch", fetch);
  try {
    expect(await ask(body)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "http://127.0.0.1:3425/v1/chat/completions",
      expect.objectContaining({ body, redirect: "error" }),
    );
    for (const error of ["unavailable", "HTTP 500", "invalid-response"])
      await expect(ask(body)).rejects.toThrow(error);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
it("retains only valid passing batches, recovers broken JSON and never resamples content", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tickets-"));
  const a = job("a"),
    b = job("b");
  const send = vi.fn(async (_body: string): Promise<unknown> => true);
  try {
    send.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(execute([a, b], dir, send, silent)).rejects.toThrow(
      "review/content",
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(readdirSync(dir)).toHaveLength(1);
    const path = join(dir, readdirSync(dir)[0]!);
    await execute([a, b], dir, send, silent);
    expect(send).toHaveBeenCalledTimes(3);
    await execute([a, b], dir, send, silent);
    expect(send).toHaveBeenCalledTimes(3);
    const entry = JSON.parse(readFileSync(path, "utf8"));
    for (const value of [
      "{",
      JSON.stringify({ ...entry, reply: false }),
      JSON.stringify({ ...entry, reply: {} }),
    ]) {
      writeFileSync(path, value);
      send.mockClear();
      await execute([a, b], dir, send, silent);
      expect(send).toHaveBeenCalledTimes(1);
    }
    expect(readdirSync(dir)).toHaveLength(2);
    send.mockClear();
    await execute([a, b], undefined, send, silent);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockClear();
    send.mockResolvedValue({});
    await expect(execute([job("invalid")], dir, send, silent)).rejects.toThrow(
      "review/invalid-response",
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    send.mockClear();
    send.mockRejectedValue(Error("review/unavailable"));
    await expect(execute([job("timeout")], dir, send, silent)).rejects.toThrow(
      "review/unavailable",
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("caps concurrent requests while preserving batch order", async () => {
  let active = 0,
    peak = 0;
  const logs: string[] = [];
  const jobs = Array.from({ length: 13 }, (_, i) => job(String(i)));
  await execute(
    jobs,
    undefined,
    async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return true;
    },
    (line) => logs.push(line),
  );
  expect(peak).toBe(CONCURRENCY);
  expect(logs.map((l) => l.split(" ")[1])).toEqual(
    jobs.map((_, i) => "#" + (i + 1)),
  );
});
it("isolates untracked inputs, allows unrelated dirty files and checks the frozen index", () => {
  const dir = mkdtempSync(join(tmpdir(), "index-"));
  try {
    materialize({ kind: "index" }, dir);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(
      execFileSync("git", ["show", ":AGENTS.md"], { encoding: "utf8" }),
    );
    expect(existsSync(join(dir, "build"))).toBe(false);
    expect(existsSync(join(dir, ".local"))).toBe(false);
    expect(reviews(["README.md"], [], ["gateway/router.ts"])).toEqual({
      prompts: false,
      agents: false,
    });
    expect(reviews(["AGENTS.md"], [], ["README.md"]).agents).toBe(true);
    expect(() => reviews(["AGENTS.md"], [], ["AGENTS.md"])).toThrow(
      /input-mismatch/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
