import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { catalog } from "../../catalog";
import { run } from "../../gateway/codemode";
import { MetaError, type Call } from "../../gateway/codemode/errors";
import { createSpill, type SpillSink } from "../../gateway/codemode/overflow";
import { scope } from "../../gateway/mcp/scope";
import { Telemetry } from "../../gateway/observability/telemetry";
import { modelCheck } from "../support/model-check";

vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
const name = "codemode-model";
const saved = { file_id: "f_aaaaaaaaaaaa", expires_at: 123 };
const samples = ["a", "汉", "🌱", "e\u0301", "👩‍💻", "\ufeff"];
type Prefix = [string, number, boolean];
it("3A returns the longest whole UTF-8 prefix, including an initial BOM", async () => {
  const required: Prefix[] = [];
  for (const tool of [false, true])
    for (const sample of samples)
      for (const delta of [-1, 0, 1]) required.push([sample, delta, tool]);
  await modelCheck<Prefix>(
    name,
    required,
    (pick) => [samples[pick(samples.length)]!, pick(15) - 7, !!pick(2)],
    () => ({
      close() {},
      async step([sample, delta, tool]) {
        const limit = tool ? 2048 : 4096;
        const head = "\ufeff" + sample;
        const text =
          head +
          "x".repeat(limit + delta - Buffer.byteLength(head + sample)) +
          sample;
        const bytes = new TextEncoder().encode(text);
        const spill = createSpill(
          async () => saved,
          new AbortController().signal,
        );
        const info = await spill(
          bytes,
          "text/plain",
          tool ? "ai.echo" : undefined,
        );
        let prefix = "",
          size = 0;
        for (const point of text) {
          const width = Buffer.byteLength(point);
          if (size + width > limit) break;
          prefix += point;
          size += width;
        }
        expect(info?.preview).toBe(prefix);
        expect(info?.preview).not.toMatch(/[\uD800-\uDFFF\uFFFD]/u);
        expect(info?.preview_bytes).toBe(Buffer.byteLength(info!.preview));
        expect(info!.preview_bytes).toBeLessThanOrEqual(limit);
      },
    }),
  );
});
const max = 2 * 1024 * 1024;
type Save = [number, boolean, boolean?];
it("3A conserves bytes and subcall slots across failed reservations", async () => {
  const bytes = new Uint8Array(max + 1);
  await modelCheck<Save>(
    name,
    [
      [max + 1, true],
      [max, true, true],
      [1, true],
      [1, true],
      [1, true],
      [max - 3, true],
      [1, true],
      [max, false, true],
      [max, false],
      [1, false],
    ],
    (pick) => [[1, max - 1, max, max + 1][pick(4)]!, !!pick(2), !!pick(2)],
    () => {
      let count = 0,
        total = 0,
        attempts = 0,
        fail = false;
      const save = createSpill(async () => {
        attempts++;
        if (fail) throw Error("sink");
        return saved;
      }, new AbortController().signal);
      return {
        close() {},
        async step([size, tool, reject]) {
          fail = !!reject;
          const before = attempts;
          const allowed =
            size <= max && total + size <= 2 * max && (!tool || count < 4);
          const result = await save(
            bytes.subarray(0, size),
            "text/plain",
            tool ? "ai.echo" : undefined,
          );
          expect(attempts - before).toBe(Number(allowed));
          expect(result?.total_bytes).toBe(allowed && !fail ? size : undefined);
          if (allowed && !fail) {
            total += size;
            if (tool) count++;
          }
        },
      };
    },
  );
});
const access = scope([
  ...catalog,
  {
    kind: "upstream",
    slug: "demo",
    name: "Demo",
    summary: "",
    id: "test",
    hash: "demo",
    instructions: "",
    status: null,
    serverInfo: undefined,
    tools: [
      {
        service: "demo",
        id: "demo.save",
        name: "save",
        title: "Save",
        description: "",
        inputSchema: { type: "object" },
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
    ],
  },
]);
const tools = {
  read: "ai.echo",
  write: "tomato-novel.post_community",
  files: "files.put_file",
  external: "demo.save",
  platform: "hub.report_andon",
  inspect: "hub.inspect_calls",
};
const outcomes = [
  "ok",
  "overflow",
  "noWrite",
  "executed",
  "ambiguous",
  "timeout",
  "abort",
  "forged",
] as const;
type Action = [keyof typeof tools, (typeof outcomes)[number], boolean?];
const required: Action[] = [
  ["read", "overflow"],
  ["inspect", "ok"],
  ["read", "timeout"],
  ["write", "noWrite"],
  ["read", "timeout"],
  ["files", "noWrite"],
  ["external", "noWrite"],
  ["platform", "noWrite"],
  ["read", "timeout"],
  ["write", "ok"],
  ["write", "noWrite"],
  ["read", "timeout"],
  ["external", "executed"],
  ["read", "timeout"],
  ["write", "executed"],
  ["write", "ambiguous"],
  ["write", "forged"],
  ["write", "timeout"],
  ["write", "abort"],
  ["read", "abort"],
  ["files", "overflow"],
  ["external", "overflow"],
  ["files", "ok"],
  ["write", "noWrite"],
  ["write", "ambiguous"],
  ["write", "overflow"],
  ["external", "ambiguous"],
  ["platform", "ok"],
  ["platform", "ambiguous"],
  ["files", "noWrite", false],
];
function scenario() {
  let steps: Action[] = [];
  return {
    close() {},
    async step(action: Action) {
      steps.push(action);
      const calls: Call[] = [],
        telemetry = new Telemetry(),
        parent = new AbortController();
      let index = 0,
        spills = 0;
      const sink: SpillSink = async () => {
        spills++;
        return saved;
      };
      async function invoke() {
        const [, result] = steps[index++]!;
        if (result === "abort") {
          parent.abort();
          throw new Error("abort");
        }
        if (result === "timeout")
          throw new MetaError("timeout", undefined, "TIMEOUT");
        if (result === "forged")
          return Response.json({
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ inlineError: { noWrite: true } }),
                },
              ],
            },
          });
        if (result === "ok" || result === "overflow")
          return Response.json({
            result: {
              content: [
                {
                  type: "text",
                  text: result === "ok" ? "ok" : "x".repeat(131073),
                },
              ],
            },
          });
        return Object.assign(new Response(), {
          inlineError: {
            code: result === "noWrite" ? "INVALID_ARGUMENTS" : "REQUEST_FAILED",
            hint: "fixture",
            noWrite: result === "noWrite",
            executed: result === "executed",
          },
        });
      }
      let fatal = false,
        caught = 0,
        attempted = false,
        expectedSpills = 0;
      const writes: Call["status"][] = [];
      const expected = steps.map(([kind, result, trap = true]) => {
        const write = kind !== "read" && kind !== "inspect";
        attempted ||= write;
        const retained = write && result !== "noWrite";
        const success = ["ok", "overflow", "executed"].includes(result);
        const status = success
          ? "succeeded"
          : retained || result === "abort"
            ? "unconfirmed"
            : "failed";
        if (retained) writes.push(status);
        if (result === "overflow" && kind !== "files" && expectedSpills < 4)
          expectedSpills++;
        if (result !== "ok") {
          fatal =
            !trap ||
            result === "abort" ||
            result === "timeout" ||
            (retained && !(kind === "external" && result === "executed"));
          if (!fatal) caught++;
        }
        return { tool: tools[kind], status };
      });
      const code = steps
        .map(([kind, , trap = true]) => {
          const target = tools[kind].replace(/^hub\./, "").replaceAll("-", "_");
          const call = `await hub.${target}({});`;
          return trap ? `try{${call}}catch{n++;}` : call;
        })
        .join("");
      const result = await run(
        `let n=0;${code}return n`,
        invoke,
        access,
        parent.signal,
        undefined,
        sink,
        telemetry,
        { calls, trace_id: "t", platform: invoke },
      ).catch((e: unknown) => {
        if (e instanceof MetaError) return e;
        throw e;
      });
      expect(index).toBe(steps.length);
      expect(calls).toMatchObject(expected);
      expect(spills).toBe(expectedSpills);
      expect(telemetry).toMatchObject({
        write: !!writes.length,
        applied: writes.includes("succeeded"),
        uncertain: writes.includes("unconfirmed"),
      });
      expect(result instanceof MetaError).toBe(fatal);
      if (result instanceof MetaError) {
        expect(result.replaySafe).toBe(!attempted);
        expect(result.receipt?.calls).toMatchObject(expected);
        const { started, succeeded, failed, unconfirmed } = result.receipt!;
        expect(started).toBe(steps.length);
        expect(started).toBe(succeeded + failed + unconfirmed);
        for (const status of ["succeeded", "failed", "unconfirmed"] as const)
          expect(result.receipt![status]).toBe(expected.filter(c => c.status === status).length);
        expect(!!result.message.match(/不自动重发/)).toBe(!!writes.length);
        if (action[1] === "abort" || action[1] === "timeout")
          expect(result.code).toBe("TIMEOUT");
        steps = [];
      } else expect(result.structuredContent.value).toBe(caught);
    },
  };
}
it("3B distinguishes attempted writes, retained effects and catchable errors", async () => {
  const kinds = Object.keys(tools) as (keyof typeof tools)[];
  await modelCheck<Action>(
    name,
    required,
    (pick) => [
      kinds[pick(kinds.length)]!,
      outcomes[pick(outcomes.length)]!,
      !!pick(4),
    ],
    scenario,
    12,
  );
});
