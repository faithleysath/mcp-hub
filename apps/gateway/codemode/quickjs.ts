import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newVariant,
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from "quickjs-emscripten-core";
import wasmModule from "./wasm";
import { codeMode } from "../../../shared/policies";

type Dispatch = (
  service: string,
  tool: string,
  args: Record<string, unknown>,
) => Promise<string>;
export interface CodeSandbox {
  run(
    code: string,
    call: Dispatch,
    signal: AbortSignal,
    allowedMap: Record<string, string[]>,
  ): Promise<string>;
}
let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
const bytes = (s: string) => new TextEncoder().encode(s).length;
const setup = (allowedMap: Record<string, string[]>) => `
((bridge,log)=>{
 delete globalThis.bridge;delete globalThis.log
 for(const f of [function(){},async function(){},function*(){},async function*(){}])
   Object.defineProperty(Object.getPrototypeOf(f),"constructor",{value:undefined,writable:false,configurable:false})
 delete globalThis.Function; delete globalThis.eval
 const decode=JSON.parse, encode=JSON.stringify
 const call=async(s,t,a={})=>decode(await bridge(encode([s,t,a])))
 const hub=Object.create(null)
 hub.call=call
 for(const [slug,names] of Object.entries(${JSON.stringify(allowedMap)})){
   const service=Object.create(null)
   for(const tool of names)service[tool]=service[tool.replaceAll("-","_")]=a=>call(slug,tool,a)
   hub[slug]=hub[slug.replaceAll("-","_")]=Object.freeze(service)
 }
 Object.defineProperty(globalThis,"hub",{value:Object.freeze(hub)})
 globalThis.print=(...a)=>log(a.map(x=>typeof x==="string"?x:encode(x)).join(" "))
 globalThis.console={log:print}
})(bridge,log)
`;
export const quickjs: CodeSandbox = {
  async run(code, call, signal, allowedMap) {
    if (bytes(code) > 8192) throw Error("Code exceeds 8 KiB");
    const q = await (engine ??= newQuickJSWASMModuleFromVariant(
      newVariant(variant, { wasmModule }),
    ));
    const c = q.newContext(),
      rt = c.runtime;
    let ticks = 0,
      calls = 0,
      size = 0,
      failed = "";
    const logs: string[] = [];
    const pending = new Map<
      QuickJSDeferredPromise,
      Promise<{ d: QuickJSDeferredPromise; value: string }>
    >();
    function check() {
      signal.throwIfAborted();
      if (failed) throw Error(failed);
    }
    function append(s: string) {
      size += bytes(s);
      if (size > 16384) failed = "Output exceeds 16 KiB";
      else logs.push(s);
    }
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("Timeout")), {
        once: true,
      }),
    );
    // A synchronous result may never need to race an upstream call.
    void timeout.catch(() => {});
    try {
      rt.setMemoryLimit(8 * 1024 * 1024);
      rt.setMaxStackSize(256 * 1024);
      rt.setInterruptHandler(() => {
        if (++ticks >= 3500 || signal.aborted) failed = "interrupted";
        return !!failed;
      });
      c.newFunction("log", (h) => {
        if (failed || !h || c.typeof(h) !== "string") return;
        append(c.getString(h) + "\n");
      }).consume((h) => c.setProp(c.global, "log", h));
      c.newFunction("bridge", (h) => {
        if (++calls > codeMode.calls || pending.size >= codeMode.parallel)
          failed = "Tool call limit";
        if (failed || !h || c.typeof(h) !== "string") return c.undefined;
        const raw = c.getString(h);
        if (bytes(raw) > 65536) {
          failed = "Invalid tool arguments";
          return c.undefined;
        }
        const [s, t, a] = JSON.parse(raw);
        if (
          typeof s !== "string" ||
          typeof t !== "string" ||
          !a ||
          typeof a !== "object" ||
          Array.isArray(a) ||
          bytes(JSON.stringify(a)) > 60000
        ) {
          failed = "Invalid tool arguments";
          return c.undefined;
        }
        const d = c.newPromise();
        pending.set(
          d,
          call(s, t, a).then(
            (value) => ({ d, value }),
            (err) => {
              failed = err instanceof Error ? err.message : "Tool failed";
              return { d, value: "null" };
            },
          ),
        );
        return d.handle.dup();
      }).consume((h) => c.setProp(c.global, "bridge", h));
      c.unwrapResult(c.evalCode(setup(allowedMap))).dispose();
      const result = c.evalCode(
        '(async()=>{ "use strict"; const encode=JSON.stringify;return encode(await (async()=>{\n' +
          code +
          '\n})())??"null"})()',
      );
      if (result.error) {
        result.error.dispose();
        throw Error(failed || "Invalid code");
      }
      const p = result.value;
      try {
        for (let jobs = 0; jobs < 10000; jobs++) {
          check();
          if (rt.hasPendingJob()) {
            const job = rt.executePendingJobs(1);
            if (job.error) {
              job.error.dispose();
              throw Error(failed || "Job failed");
            }
            continue;
          }
          if (pending.size) {
            const { d, value } = await Promise.race([
              timeout,
              ...pending.values(),
            ]);
            check();
            c.newString(value).consume((h) => d.resolve(h));
            pending.delete(d);
            d.dispose();
            continue;
          }
          const state = c.getPromiseState(p);
          if (state.type === "pending") throw Error("Unresolved promise");
          if (state.type === "rejected") {
            state.error.dispose();
            throw Error(failed || "Script failed");
          }
          state.value.consume((h) => {
            if (c.typeof(h) !== "string") throw Error("Invalid result");
            append(c.getString(h));
          });
          check();
          return logs.join("");
        }
        throw Error("interrupted");
      } finally {
        p.dispose();
      }
    } finally {
      for (const d of pending.keys()) d.dispose();
      c.dispose();
    }
  },
};
