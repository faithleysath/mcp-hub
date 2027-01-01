import { safeDiagnostic, redact } from "../observability/redact";
import { atIndex } from "../../shared/indexed";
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
import { OVERFLOW_POLICY } from "./overflow";
import { codeMode } from "../../shared/tools";

type RunInfo = {
  trace_id: string;
  calls: import("./errors").Call[];
  platform: string[];
};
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
    maxOutputBytes?: number,
    telemetry?: import("../observability/telemetry").Telemetry,
    info?: RunInfo,
  ): Promise<{ value: unknown; logs: string[] }>;
}
let engine: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
const bytes = (s: string) => new TextEncoder().encode(s).length;
const setup = (
  allowedMap: Record<string, string[]>,
  maxOutputBytes: number,
  info?: RunInfo,
) => `
((bridge,log,deny,local,history)=>{
 delete globalThis.history
 const freeze=Object.freeze, map=Array.prototype.map.call.bind(Array.prototype.map);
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
     hub.trace_id=${JSON.stringify(info?.trace_id)}
     hub.calls=()=>freeze(map(decode(history()),entry=>freeze(entry)))
     for(const name of ${JSON.stringify(info?.platform ?? [])})hub[name]=args=>call("hub",name,args)
     hub.api=input=>decode(local(encode(input)))
   }
   return guard(hub)
 }
 Object.defineProperty(globalThis,"hub",{value:bindings(false)})
 globalThis.print=(...a)=>{
   const s=a.map(x=>{try{return typeof x==="string"?x:encode(x)??"undefined"}catch{return "[Unserializable]"}}).join(" ")
   if(typeof s!=="string" || s.length > ${maxOutputBytes}) return log(null)
   const json=encode(s)
   log(json.length > ${maxOutputBytes} ? null : json)
 }
 globalThis.console={log:print,info:print,warn:print,error:print}
})(bridge,log,deny,local,history)
`;
function nearest(tool: string, names: string[]) {
  if (!tool || tool.length > 80) return "";
  let best = "",
    distance = Infinity;
  for (const name of names) {
    const row = Array.from({ length: name.length + 1 }, (_, i) => i);
    for (let i = 0; i < tool.length; i++) {
      let diagonal = i;
      row[0] = i + 1;
      for (let j = 1; j <= name.length; j++) {
        const previous = atIndex(row, j);
        row[j] = Math.min(
          atIndex(row, j - 1) + 1,
          previous + 1,
          diagonal + Number(tool[i] !== name[j - 1]),
        );
        diagonal = previous;
      }
    }
    const score = atIndex(row, name.length);
    if (score < distance) {
      distance = score;
      best = name;
    }
  }
  return best;
}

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
        "TOOL_NOT_ALLOWED: 请核对入口授权或账号连接",
        undefined,
        "TOOL_NOT_ALLOWED",
      )
    : new MetaError(
        "UNKNOWN_TOOL: 请核对服务和工具名，使用 search_tools" +
          (suggestion ? "。是否要用 " + suggestion + "？" : ""),
        undefined,
        "INVALID_ARGUMENTS",
      );
}
const reasons: Record<string, string> = {
  SyntaxError: "SyntaxError: 请核对 JavaScript 语法",
  TypeError: "TypeError: 请核对类型和属性访问",
  ReferenceError: "ReferenceError: 请核对变量名和作用域",
  RangeError: "RangeError: 请核对长度和数值范围",
  Error: "脚本主动抛错，请检查 throw",
};
const prefix =
  '(async()=>{ "use strict"; const encode=JSON.stringify;\nconst value=await (async()=>{\n';
const offset = prefix.split("\n").length - 1;
function diagnostic(
  code: string,
  raw: string,
  compile: boolean,
  issued?: ReadonlySet<string>,
) {
  const [kind = "", message = "", stack = "", lineNumber] = raw.split("\u001f");
  const name = compile
    ? "SyntaxError"
    : Object.hasOwn(reasons, kind)
      ? kind
      : "Error";
  const line =
    Number(compile ? lineNumber : stack.match(/script\.js:(\d+)/)?.[1]) -
    offset;
  const lines = code.split(/\r\n|[\r\n\u2028\u2029]/);
  const source =
    Number.isSafeInteger(line) && line > 0 ? lines[line - 1] : undefined;
  const at = source !== undefined ? " (line " + line + ")" : "";
  let detail = "";
  if (compile) {
    detail =
      message.match(
        /^(unexpected token(?: in expression)?|expecting|unterminated|invalid|missing|duplicate|illegal|redefinition)\b/,
      )?.[1] ?? "";
  } else if (name === "SyntaxError") {
    detail =
      "运行时解析失败，请核对 JSON 是否已拼齐、格式是否有效或正则表达式是否合法";
  } else if (name === "Error" || /\bthrow\b/.test(code)) {
    const text = safeDiagnostic(issued ? redact(message, issued) : message);
    const frames = Array.from(
      stack.matchAll(/script\.js:(\d{1,6})(?::(\d{1,6}))?/g),
    )
      .filter(
        (m) => Number(m[1]) > offset && Number(m[1]) <= lines.length + offset,
      )
      .slice(0, 4)
      .map(
        (m) =>
          "script.js:" + (Number(m[1]) - offset) + (m[2] ? ":" + m[2] : ""),
      );
    if (text) detail = [text, ...frames].join("\n  at ");
  } else if (source) {
    const prop = message.match(
      /^cannot (?:read|set) property '([A-Za-z0-9_$]{1,40})' of (?:undefined|null)$/,
    );
    const ref = message.match(
      /^(?:'([A-Za-z_$][A-Za-z0-9_$]{0,40})' is not defined|cannot access '([A-Za-z_$][A-Za-z0-9_$]{0,40})' before initialization)$/,
    );
    if (
      name === "TypeError" &&
      ((prop && source.includes("." + prop[1])) ||
        [
          "not a function",
          "cannot convert to object",
          "invalid assignment to const",
          "value is not iterable",
        ].includes(message))
    )
      detail = message;
    if (
      name === "ReferenceError" &&
      ref &&
      ref.slice(1).some((key) => key && source.includes(key))
    )
      detail = message;
    if (
      name === "RangeError" &&
      [
        "invalid array length",
        "Maximum call stack size exceeded",
        "invalid count value",
        "invalid time value",
      ].includes(message)
    )
      detail = message;
  }
  return new MetaError(
    detail ? name + at + ": " + detail : reasons[name] + at,
    undefined,
    "INVALID_ARGUMENTS",
  );
}
export const quickjs: CodeSandbox = {
  async run(
    code,
    call,
    signal,
    allowedMap,
    local,
    maxOutputBytes = OVERFLOW_POLICY.finalInlineBytes,
    telemetry,
    info,
  ) {
    const tooLarge = () =>
      new MetaError(
        "输出超过 32 KiB，超过可转存上限或不可转存，请减少返回字段或日志",
        undefined,
        "RESULT_TOO_LARGE",
      );
    if (bytes(code) > 32768)
      throw new MetaError(
        "代码超过 32 KiB，请缩短脚本",
        undefined,
        "LIMIT_EXCEEDED",
      );
    const init = Date.now();
    const q = await (engine ??= newQuickJSWASMModuleFromVariant(
      newVariant(variant, { wasmModule }),
    ));
    const c = q.newContext(),
      rt = c.runtime;
    telemetry?.span("wasm.init", init);
    const began = Date.now();
    let ticks = 0,
      calls = 0,
      queries = 0,
      size = 0;
    let fatal: MetaError | undefined;
    let diagnosing = false;
    const logs: string[] = telemetry?.logs ?? [];
    const allowed = new Set(
      Object.entries(allowedMap).flatMap(([slug, names]) =>
        names.map((name) => (slug + "." + name).replaceAll("-", "_")),
      ),
    );
    for (const name of info?.platform ?? []) allowed.add("hub." + name);
    const pending = new Map<
      QuickJSDeferredPromise,
      Promise<{ d: QuickJSDeferredPromise; value: string; reject?: ToolError }>
    >();
    const queue: Array<{ d: QuickJSDeferredPromise; start: () => void }> = [];
    const diagnostics = new Map<QuickJSHandle, ToolError>();
    function check() {
      if (signal.aborted) throw new MetaError("调用超时");
      if (fatal) throw fatal;
    }
    function append(json: string) {
      size += bytes(json) + (logs.length ? 1 : 0);
      if (size > maxOutputBytes) fatal ??= tooLarge();
      else logs.push(JSON.parse(json));
    }
    const timeout = new Promise<never>((_, reject) =>
      signal.addEventListener(
        "abort",
        () => reject(new MetaError("调用超时")),
        {
          once: true,
        },
      ),
    );
    // A synchronous result may never need to race an upstream call.
    void timeout.catch(() => {});
    try {
      rt.setMemoryLimit(16 * 1024 * 1024);
      rt.setMaxStackSize(256 * 1024);
      rt.setInterruptHandler(() => {
        if (++ticks >= 10000 || signal.aborted)
          fatal ??= new MetaError("执行已中断", undefined, "INTERRUPTED");
        return !!fatal;
      });
      c.newFunction("log", (h) => {
        if (fatal) return;
        if (!h || c.typeof(h) !== "string") {
          fatal = tooLarge();
          return;
        }
        append(c.getString(h));
      }).consume((h) => c.setProp(c.global, "log", h));
      c.newFunction("deny", (s, k) => {
        fatal ??= denied(c.getString(s), c.getString(k), allowedMap);
      }).consume((h) => c.setProp(c.global, "deny", h));
      c.newFunction("local", (input) => {
        if (++queries > 20)
          fatal ??= new MetaError(
            "hub.api 查询上限为 20 次",
            undefined,
            "LIMIT_EXCEEDED",
          );
        if (fatal || !local) return c.undefined;
        try {
          const raw =
            c.typeof(input) === "string" ? c.getString(input) : undefined;
          if (raw && bytes(raw) > 8192)
            throw new MetaError(
              "本地参数超过 8 KiB",
              undefined,
              "LIMIT_EXCEEDED",
            );
          const result = JSON.stringify(
            local(raw ? JSON.parse(raw) : undefined),
          );
          if (bytes(result) > 32768)
            throw new MetaError(
              "hub.api 结果超过 32 KiB",
              undefined,
              "RESULT_TOO_LARGE",
            );
          return c.newString(result);
        } catch (err) {
          fatal =
            err instanceof MetaError
              ? err
              : new MetaError("本地参数无效", undefined, "INVALID_ARGUMENTS");
          return c.undefined;
        }
      }).consume((h) => c.setProp(c.global, "local", h));
      c.newFunction("bridge", (service, tool, input, mode) => {
        if (diagnosing) return c.undefined;
        if (++calls > codeMode.calls)
          fatal ??= new MetaError(
            `工具调用上限为 ${codeMode.calls} 次`,
            undefined,
            "LIMIT_EXCEEDED",
          );
        if (fatal) return c.undefined;
        if (c.typeof(service) !== "string" || c.typeof(tool) !== "string") {
          fatal = new MetaError("工具参数无效", undefined, "INVALID_ARGUMENTS");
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
          fatal = new MetaError("工具参数无效", undefined, "LIMIT_EXCEEDED");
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
                  const label = s + "." + t;
                  const value = err.overflow
                    ? label.slice(0, 120) + ": " + err.message
                    : (label + ": " + err.message).slice(0, 200);
                  return { d, value, reject: err };
                }
                fatal ??=
                  err instanceof MetaError
                    ? err
                    : new MetaError("脚本执行失败，请核对调用记录与返回值");
                return { d, value: "null" };
              },
            ),
          );
        if (!queue.length && pending.size < codeMode.parallel) start();
        else {
          const queued = Date.now();
          queue.push({
            d,
            start: () => {
              telemetry?.span("sandbox.queue", queued);
              start();
            },
          });
        }
        return d.handle.dup();
      }).consume((h) => c.setProp(c.global, "bridge", h));
      c.newFunction("history", () =>
        c.newString(JSON.stringify(info?.calls ?? [])),
      ).consume((h) => c.setProp(c.global, "history", h));
      c.unwrapResult(
        c.evalCode(setup(allowedMap, maxOutputBytes, info)),
      ).dispose();
      check();
      // Capture intrinsics before user code and bound all guest-controlled fields in the VM.
      const inspect = c.unwrapResult(
        c.evalCode(`(()=>{
const proto=Object.getPrototypeOf,own=Object.getOwnPropertyDescriptor;
const types=[TypeError,RangeError,ReferenceError,SyntaxError],errorProto=Error.prototype;
const cut=String.prototype.slice.call.bind(String.prototype.slice);
return e=>{
try{
if(typeof e==="string")return "Error\\x1f"+cut(e,0,512)+"\\x1f\\x1f";
let name="Error";const p=proto(e);
for(let i=0;i<4;i++)if(p===types[i].prototype)name=["TypeError","RangeError","ReferenceError","SyntaxError"][i];
if(name==="Error"&&p!==errorProto)return "";
const read=(key,n)=>{const v=own(e,key)?.value;return typeof v==="string"?cut(v,0,n):""};
const line=own(e,"lineNumber")?.value;
return name+"\\x1f"+read("message",512)+"\\x1f"+read("stack",512)+"\\x1f"+(typeof line==="number"?line:"");
}catch{return ""}
}
})()`),
      );
      const attachOverflow = c.unwrapResult(
        c.evalCode(`(()=>{
const define=Object.defineProperty,freeze=Object.freeze,parse=JSON.parse;
return (error,json)=>define(error,"overflow",{__proto__:null,value:freeze(parse(json)),enumerable:true})
})()`),
      );
      function describe(h: QuickJSHandle, compile = false) {
        if (telemetry && compile) telemetry.stage = "compile";
        diagnosing = true;
        const info = c.callFunction(inspect, c.undefined, h);
        if (info.error) {
          info.error.dispose();
          check();
          return diagnostic(code, "", compile);
        }
        const raw = info.value.consume((v) => c.getString(v));
        if (telemetry && !compile && raw.startsWith("SyntaxError\u001f"))
          telemetry.stage = "runtime_parse";
        check();
        return diagnostic(
          code,
          raw.split("\u001f").length === 4 ? raw : "",
          compile,
          telemetry?.issued,
        );
      }
      try {
        const wrapped =
          prefix +
          code +
          `\n})();\ntry{const s=encode(value)??"null";return s.length > ${maxOutputBytes} ? 1 : s}catch{return null}\n})()`;
        const result = c.evalCode(wrapped, "script.js");
        if (result.error) {
          try {
            check();
            throw describe(result.error, true);
          } finally {
            result.error.dispose();
          }
        }
        const p = result.value;
        try {
          for (let jobs = 0; jobs < 10000; jobs++) {
            check();
            if (rt.hasPendingJob()) {
              const job = rt.executePendingJobs(1);
              if (job.error) {
                job.error.dispose();
                check();
                throw new MetaError(
                  "异步任务失败",
                  undefined,
                  "INVALID_ARGUMENTS",
                );
              }
              continue;
            }
            const state = c.getPromiseState(p);
            if (state.type === "rejected") {
              const h = state.error;
              try {
                for (const [handle, error] of diagnostics)
                  if (c.eq(h, handle)) throw error;
                throw describe(h);
              } finally {
                h.dispose();
              }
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
                const diagnostic = new ToolError(
                  value,
                  reject.code,
                  reject.retry_after_seconds,
                  reject.overflow,
                );
                if (reject.call_id) diagnostic.call_id = reject.call_id;
                diagnostics.set(error, diagnostic);
                c.newString(reject.code).consume((h) =>
                  c.setProp(error, "code", h),
                );
                if (reject.call_id)
                  c.newString(reject.call_id).consume((h) =>
                    c.defineProp(error, "call_id", {
                      value: h,
                      enumerable: true,
                      configurable: false,
                    }),
                  );
                if (reject.overflow)
                  c.newString(JSON.stringify(reject.overflow)).consume((json) =>
                    c
                      .unwrapResult(
                        c.callFunction(
                          attachOverflow,
                          c.undefined,
                          error,
                          json,
                        ),
                      )
                      .dispose(),
                  );
                d.reject(error);
              } else c.newString(value).consume((h) => d.resolve(h));
              pending.delete(d);
              d.dispose();
              continue;
            }
            if (state.type === "pending")
              throw new MetaError(
                "有未完成的 Promise，请核对 await",
                undefined,
                "INVALID_ARGUMENTS",
              );
            const json = state.value.consume((h) => {
              if (c.typeof(h) === "number") return null;
              return c.typeof(h) === "string" ? c.getString(h) : undefined;
            });
            if (json === null) throw tooLarge();
            if (json === undefined)
              throw new MetaError(
                "TypeError: 返回值无法序列化为 JSON（循环引用或 BigInt）",
                undefined,
                "INVALID_ARGUMENTS",
              );
            check();
            if (size + bytes(json) + 20 > maxOutputBytes) throw tooLarge();
            return { value: JSON.parse(json), logs };
          }
          throw new MetaError("执行已中断", undefined, "INTERRUPTED");
        } finally {
          p.dispose();
        }
      } finally {
        attachOverflow.dispose();
        inspect.dispose();
      }
    } finally {
      if (telemetry) {
        telemetry.span("sandbox.exec", began);
        telemetry.details.sandbox = { ticks, queries, calls };
      }
      for (const h of diagnostics.keys()) h.dispose();
      for (const d of pending.keys()) d.dispose();
      for (const { d } of queue) d.dispose();
      c.dispose();
    }
  },
};
