import { MetaError } from "./errors";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newVariant,
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
} from "quickjs-emscripten-core";
import wasmModule from "./wasm";
import { codeMode } from "../../shared/policy";

type Dispatch = (
  service: string,
  tool: string,
  args: Record<string, unknown>,
  raw: boolean,
) => Promise<string | null>;
export interface CodeSandbox {
  run(
    code: string,
    call: Dispatch,
    signal: AbortSignal,
    allowedMap: Record<string, string[]>,
  ): Promise<{ value: unknown; logs: string[] }>;
}
let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
const bytes = (s: string) => new TextEncoder().encode(s).length;
const setup = (allowedMap: Record<string, string[]>) => `
((bridge,log,deny)=>{
 delete globalThis.bridge;delete globalThis.log;delete globalThis.deny
 for(const f of [function(){},async function(){},function*(){},async function*(){}])
   Object.defineProperty(Object.getPrototypeOf(f),"constructor",{value:undefined,writable:false,configurable:false})
 delete globalThis.Function; delete globalThis.eval
 const decode=JSON.parse, encode=JSON.stringify
 const guard=target=>new Proxy(Object.freeze(target),{
   get(o,k){
     if(typeof k==="string" && !(k in o) && k!=="then" && k!=="toJSON") deny(k)
     return o[k]
   }
 })
 function bindings(raw){
   const hub=Object.create(null)
   const call=async(s,t,a={})=>decode(await bridge(s,t,encode(a),raw))
   hub.call=call
   for(const [slug,names] of Object.entries(${JSON.stringify(allowedMap)})){
     const service=Object.create(null)
     for(const tool of names)service[tool]=service[tool.replaceAll("-","_")]=a=>call(slug,tool,a)
     hub[slug]=hub[slug.replaceAll("-","_")]=guard(service)
   }
   if(!raw)hub.raw=bindings(true)
   return guard(hub)
 }
 Object.defineProperty(globalThis,"hub",{value:bindings(false)})
 globalThis.print=(...a)=>log(a.map(x=>typeof x==="string"?x:encode(x)).join(" "))
 globalThis.console={log:print,info:print,warn:print,error:print}
})(bridge,log,deny)
`;
// Only fixed diagnostics cross the trust boundary, never a guest message or stack.
const reasons: Record<string, string> = {
  SyntaxError: "SyntaxError: check JavaScript syntax",
  TypeError: "TypeError: check value types and property access",
  ReferenceError: "ReferenceError: check variable names and scope",
  RangeError: "RangeError: check lengths and numeric ranges",
  ToolError: "Tool failed",
  Error: "Script threw an error: check explicit throw statements",
};
export const quickjs: CodeSandbox = {
  async run(code, call, signal, allowedMap) {
    if (bytes(code) > 8192) throw new MetaError("Code exceeds 8 KiB");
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
    const allowed = new Set(
      Object.entries(allowedMap).flatMap(([slug, names]) =>
        names.map((name) => (slug + "." + name).replaceAll("-", "_")),
      ),
    );
    const pending = new Map<
      QuickJSDeferredPromise,
      Promise<{ d: QuickJSDeferredPromise; value: string; reject?: boolean }>
    >();
    function check() {
      if (signal.aborted) throw new MetaError("Timeout");
      if (failed) throw new MetaError(failed);
    }
    function append(s: string) {
      size += bytes(JSON.stringify(s)) + 1;
      if (size > 16384) failed = "Output exceeds 16 KiB";
      else logs.push(s);
    }
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new MetaError("Timeout")), {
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
        append(c.getString(h));
      }).consume((h) => c.setProp(c.global, "log", h));
      c.newFunction("deny", (k) => {
        failed =
          c.getString(k).replaceAll("-", "_") === "submit_feedback"
            ? "submit_feedback forbidden"
            : "Tool not allowed in this endpoint";
      }).consume((h) => c.setProp(c.global, "deny", h));
      c.newFunction("bridge", (service, tool, input, mode) => {
        if (++calls > codeMode.calls || pending.size >= codeMode.parallel)
          failed = "Tool call limit";
        if (failed) return c.undefined;
        if (c.typeof(service) !== "string" || c.typeof(tool) !== "string") {
          failed = "Invalid tool arguments";
          return c.undefined;
        }
        const s = c.getString(service),
          t = c.getString(tool);
        if (!allowed.has((s + "." + t).replaceAll("-", "_"))) {
          failed =
            t.replaceAll("-", "_") === "submit_feedback"
              ? "submit_feedback forbidden"
              : "Tool not allowed in this endpoint";
          return c.undefined;
        }
        const raw = c.typeof(input) === "string" ? c.getString(input) : "null";
        if (bytes(raw) > 60000 || bytes(s) + bytes(t) > 4096) {
          failed = "Invalid tool arguments";
          return c.undefined;
        }
        const a = JSON.parse(raw);
        const d = c.newPromise();
        pending.set(
          d,
          call(s, t, a, c.eq(mode, c.true)).then(
            (value) =>
              value === null
                ? { d, value: "Tool failed", reject: true }
                : { d, value },
            (err) => {
              failed =
                err instanceof MetaError ? err.message : "Execution failed";
              return { d, value: "null" };
            },
          ),
        );
        return d.handle.dup();
      }).consume((h) => c.setProp(c.global, "bridge", h));
      c.unwrapResult(c.evalCode(setup(allowedMap))).dispose();
      check();
      const result = c.evalCode(
        `(async()=>{ "use strict"; const encode=JSON.stringify;
        try {return encode(await (async()=>{
` +
          code +
          `
})())??"null"} catch(e){throw e?.name}
})()`,
      );
      if (result.error) {
        result.error.dispose();
        throw new MetaError(failed || reasons.SyntaxError);
      }
      const p = result.value;
      try {
        for (let jobs = 0; jobs < 10000; jobs++) {
          check();
          if (rt.hasPendingJob()) {
            const job = rt.executePendingJobs(1);
            if (job.error) {
              job.error.dispose();
              throw new MetaError(failed || "Job failed");
            }
            continue;
          }
          if (pending.size) {
            const { d, value, reject } = await Promise.race([
              timeout,
              ...pending.values(),
            ]);
            check();
            if (reject)
              c.newError({ name: "ToolError", message: value }).consume((h) =>
                d.reject(h),
              );
            else c.newString(value).consume((h) => d.resolve(h));
            pending.delete(d);
            d.dispose();
            continue;
          }
          const state = c.getPromiseState(p);
          if (state.type === "pending")
            throw new MetaError("Unresolved promise");
          if (state.type === "rejected") {
            const name = state.error.consume((h) =>
              c.typeof(h) === "string" ? c.getString(h) : "",
            );
            throw new MetaError(
              failed ||
                (Object.hasOwn(reasons, name) ? reasons[name] : reasons.Error),
            );
          }
          const json = state.value.consume((h) => {
            if (c.typeof(h) !== "string") throw new MetaError("Invalid result");
            return c.getString(h);
          });
          check();
          if (size + bytes(json) + 20 > 16384)
            throw new MetaError("Output exceeds 16 KiB");
          return { value: JSON.parse(json), logs };
        }
        throw new MetaError("interrupted");
      } finally {
        p.dispose();
      }
    } finally {
      for (const d of pending.keys()) d.dispose();
      c.dispose();
    }
  },
};
