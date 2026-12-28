import { catalog } from "../../catalog";
import { MetaError, ToolError } from "./errors";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newVariant,
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
} from "quickjs-emscripten-core";
import wasmModule from "./wasm";
import { codeMode } from "../../shared/policy";

type Dispatch = (
  service: string,
  tool: string,
  args: Record<string, unknown>,
  raw: boolean,
) => Promise<string>;
export interface CodeSandbox {
  run(
    code: string,
    call: Dispatch,
    signal: AbortSignal,
    allowedMap: Record<string, string[]>,
    local?: (input: unknown) => unknown,
  ): Promise<{ value: unknown; logs: string[] }>;
}
let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
const bytes = (s: string) => new TextEncoder().encode(s).length;
const setup = (allowedMap: Record<string, string[]>) => `
((bridge,log,deny,local)=>{
 delete globalThis.local
 delete globalThis.bridge;delete globalThis.log;delete globalThis.deny
 for(const f of [function(){},async function(){},function*(){},async function*(){}])
   Object.defineProperty(Object.getPrototypeOf(f),"constructor",{value:undefined,writable:false,configurable:false})
 delete globalThis.Function; delete globalThis.eval
 const decode=JSON.parse, encode=JSON.stringify
 const guard=(target,slug="")=>new Proxy(Object.freeze(target),{
   get(o,k){
     if(typeof k==="string" && !(k in o) && k!=="then" && k!=="toJSON") deny(slug,k)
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
     hub[slug]=hub[slug.replaceAll("-","_")]=guard(service,slug)
   }
   if(!raw){
     hub.raw=bindings(true)
     hub.api=input=>decode(local(encode(input)))
   }
   return guard(hub)
 }
 Object.defineProperty(globalThis,"hub",{value:bindings(false)})
 globalThis.print=(...a)=>log(a.map(x=>typeof x==="string"?x:encode(x)).join(" "))
 globalThis.console={log:print,info:print,warn:print,error:print}
})(bridge,log,deny,local)
`;
function nearest(tool: string, names: string[]) {
  if (!tool || tool.length > 80) return "";
  let best = "",
    distance = Infinity;
  for (const name of names) {
    const row = Array.from({ length: name.length + 1 }, (_, i) => i);
    for (let i = 0; i < tool.length; i++) {
      let diagonal = row[0];
      row[0] = i + 1;
      for (let j = 1; j <= name.length; j++) {
        const previous = row[j];
        row[j] = Math.min(
          row[j - 1] + 1,
          previous + 1,
          diagonal + Number(tool[i] !== name[j - 1]),
        );
        diagonal = previous;
      }
    }
    if (row[name.length] < distance) {
      distance = row[name.length];
      best = name;
    }
  }
  return best;
}

// Only fixed diagnostics cross the trust boundary, never a guest message or stack.
function denied(
  service: string,
  tool: string,
  allowedMap: Record<string, string[]>,
) {
  const norm = (s: string) => s.replaceAll("-", "_");
  const entry = catalog.find((e) => norm(e.slug) === norm(service || tool));
  const suggestion =
    entry && service
      ? nearest(norm(tool).toLowerCase(), allowedMap[entry.slug] ?? [])
      : "";
  return entry &&
    (!service || entry.tools.some((t) => norm(t.name) === norm(tool)))
    ? new MetaError(
        "TOOL_NOT_ALLOWED: Tool not allowed in this endpoint",
        undefined,
        "TOOL_NOT_ALLOWED",
      )
    : new MetaError(
        "UNKNOWN_TOOL: check the service and tool name with search_tools" +
          (suggestion ? ". Did you mean " + suggestion + "?" : ""),
        undefined,
        "INVALID_ARGUMENTS",
      );
}
const reasons: Record<string, string> = {
  SyntaxError: "SyntaxError: check JavaScript syntax",
  TypeError: "TypeError: check value types and property access",
  ReferenceError: "ReferenceError: check variable names and scope",
  RangeError: "RangeError: check lengths and numeric ranges",
  Error: "Script threw an error: check explicit throw statements",
};
export const quickjs: CodeSandbox = {
  async run(code, call, signal, allowedMap, local) {
    if (bytes(code) > 32768) throw new MetaError("Code exceeds 32 KiB");
    const q = await (engine ??= newQuickJSWASMModuleFromVariant(
      newVariant(variant, { wasmModule }),
    ));
    const c = q.newContext(),
      rt = c.runtime;
    let ticks = 0,
      calls = 0,
      queries = 0,
      size = 0,
      failed = "";
    let fatal: MetaError | undefined;
    const logs: string[] = [];
    const allowed = new Set(
      Object.entries(allowedMap).flatMap(([slug, names]) =>
        names.map((name) => (slug + "." + name).replaceAll("-", "_")),
      ),
    );
    const pending = new Map<
      QuickJSDeferredPromise,
      Promise<{ d: QuickJSDeferredPromise; value: string; reject?: ToolError }>
    >();
    const queue: Array<{ d: QuickJSDeferredPromise; start: () => void }> = [];
    const diagnostics = new Map<QuickJSHandle, ToolError>();
    function check() {
      if (signal.aborted) throw new MetaError("Timeout");
      if (fatal) throw fatal;
      if (failed) throw new MetaError(failed);
    }
    function append(s: string) {
      size += bytes(JSON.stringify(s)) + 1;
      if (size > 32768) failed = "Output exceeds 32 KiB";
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
      rt.setMemoryLimit(16 * 1024 * 1024);
      rt.setMaxStackSize(256 * 1024);
      rt.setInterruptHandler(() => {
        if (++ticks >= 10000 || signal.aborted) failed = "interrupted";
        return !!failed || !!fatal;
      });
      c.newFunction("log", (h) => {
        if (failed || !h || c.typeof(h) !== "string") return;
        append(c.getString(h));
      }).consume((h) => c.setProp(c.global, "log", h));
      c.newFunction("deny", (s, k) => {
        fatal ??= denied(c.getString(s), c.getString(k), allowedMap);
      }).consume((h) => c.setProp(c.global, "deny", h));
      c.newFunction("local", (input) => {
        if (++queries > 20) failed = "hub.api limit: 20 queries";
        if (fatal || failed || !local) return c.undefined;
        try {
          const raw =
            c.typeof(input) === "string" ? c.getString(input) : undefined;
          if (raw && bytes(raw) > 8192)
            throw new MetaError("Local arguments exceed 8 KiB");
          const result = JSON.stringify(
            local(raw ? JSON.parse(raw) : undefined),
          );
          if (bytes(result) > 32768)
            throw new MetaError("hub.api result exceeds 32 KiB");
          return c.newString(result);
        } catch (err) {
          fatal =
            err instanceof MetaError
              ? err
              : new MetaError(
                  "Invalid local arguments",
                  undefined,
                  "INVALID_ARGUMENTS",
                );
          return c.undefined;
        }
      }).consume((h) => c.setProp(c.global, "local", h));
      c.newFunction("bridge", (service, tool, input, mode) => {
        if (++calls > codeMode.calls)
          failed = `Tool call limit: ${codeMode.calls}`;
        if (fatal || failed) return c.undefined;
        if (c.typeof(service) !== "string" || c.typeof(tool) !== "string") {
          fatal = new MetaError(
            "Invalid tool arguments",
            undefined,
            "INVALID_ARGUMENTS",
          );
          return c.undefined;
        }
        const s = c.getString(service),
          t = c.getString(tool);
        if (!allowed.has((s + "." + t).replaceAll("-", "_"))) {
          fatal ??= denied(s, t, allowedMap);
          return c.undefined;
        }
        const raw = c.typeof(input) === "string" ? c.getString(input) : "null";
        if (bytes(raw) > 131072 || bytes(s) + bytes(t) > 4096) {
          fatal = new MetaError(
            "Invalid tool arguments",
            undefined,
            "INVALID_ARGUMENTS",
          );
          return c.undefined;
        }
        const a = JSON.parse(raw);
        const d = c.newPromise();
        const isRaw = c.eq(mode, c.true);
        const start = () =>
          pending.set(
            d,
            call(s, t, a, isRaw).then(
              (value) => ({ d, value }),
              (err) => {
                if (err instanceof ToolError) {
                  const value = (s + "." + t + ": " + err.message).slice(
                    0,
                    200,
                  );
                  return { d, value, reject: err };
                }
                fatal ??=
                  err instanceof MetaError
                    ? err
                    : new MetaError("Execution failed");
                return { d, value: "null" };
              },
            ),
          );
        if (!queue.length && pending.size < codeMode.parallel) start();
        else queue.push({ d, start });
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
})())??"null"} catch(e){throw e?.name==="ToolError"?e:e?.name}
})()`,
      );
      if (result.error) {
        result.error.dispose();
        throw (
          fatal ??
          new MetaError(
            failed || reasons.SyntaxError,
            undefined,
            "INVALID_ARGUMENTS",
          )
        );
      }
      const p = result.value;
      try {
        for (let jobs = 0; jobs < 10000; jobs++) {
          check();
          if (rt.hasPendingJob()) {
            const job = rt.executePendingJobs(1);
            if (job.error) {
              job.error.dispose();
              throw fatal ?? new MetaError(failed || "Job failed");
            }
            continue;
          }
          const state = c.getPromiseState(p);
          if (state.type === "rejected") {
            const reason = state.error.consume((h) => {
              // Trust the original host-created object, not guest-controlled error fields.
              for (const [handle, error] of diagnostics)
                if (c.eq(h, handle)) return error;
              return c.typeof(h) === "string" ? c.getString(h) : "";
            });
            if (reason instanceof ToolError) throw reason;
            throw new MetaError(
              Object.hasOwn(reasons, reason) ? reasons[reason] : reasons.Error,
            );
          }
          // Let guest continuations reject the script before refilling a slot.
          while (queue.length && pending.size < codeMode.parallel)
            queue.shift()!.start();
          if (pending.size) {
            if (state.type === "fulfilled") state.value.dispose();
            const { d, value, reject } = await Promise.race([
              timeout,
              ...pending.values(),
            ]);
            check();
            if (reject) {
              const error = c.newError({ name: "ToolError", message: value });
              diagnostics.set(
                error,
                new ToolError(value, reject.code, reject.retry_after_seconds),
              );
              c.newString(reject.code).consume((h) =>
                c.setProp(error, "code", h),
              );
              d.reject(error);
            } else c.newString(value).consume((h) => d.resolve(h));
            pending.delete(d);
            d.dispose();
            continue;
          }
          if (state.type === "pending")
            throw new MetaError("Unresolved promise");
          const json = state.value.consume((h) => {
            if (c.typeof(h) !== "string") throw new MetaError("Invalid result");
            return c.getString(h);
          });
          check();
          if (size + bytes(json) + 20 > 32768)
            throw new MetaError("Output exceeds 32 KiB");
          return { value: JSON.parse(json), logs };
        }
        throw new MetaError("interrupted");
      } finally {
        p.dispose();
      }
    } finally {
      for (const h of diagnostics.keys()) h.dispose();
      for (const d of pending.keys()) d.dispose();
      for (const { d } of queue) d.dispose();
      c.dispose();
    }
  },
};
