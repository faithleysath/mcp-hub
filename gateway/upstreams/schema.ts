import { canonical } from "./model";
import { matches } from "./pattern";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
function pointer(root: unknown, ref: unknown) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return;
  let target = root;
  for (const part of ref.slice(2).split("/")) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (
      (!object(target) && !Array.isArray(target)) ||
      !Object.hasOwn(target, key)
    )
      return;
    target = Reflect.get(target, key);
  }
  return target;
}

// Only visit schema positions. Property names and literal values are data.
export function schemaProblem(root: unknown) {
  const draft7 =
    object(root) &&
    typeof root.$schema === "string" &&
    /^https?:\/\/json-schema\.org\/draft-07\/schema#?$/.test(root.$schema);
  const types = new Set([
    "object",
    "array",
    "integer",
    "number",
    "boolean",
    "null",
    "string",
  ]);
  const active = new Map<object, number>(),
    done = new Set<object>();
  function visit(
    node: unknown,
    path: string,
    depth: number,
    descent: number,
  ): string | undefined {
    if (typeof node === "boolean") return;
    if (!object(node) || depth > 48) return path;
    if (done.has(node)) return;
    const at = active.get(node);
    if (at !== undefined) return descent > at ? undefined : path;
    active.set(node, descent);
    for (const suffix of ["Length", "Items", "Properties", "Contains"]) {
      const min = node["min" + suffix],
        max = node["max" + suffix];
      for (const key of ["min" + suffix, "max" + suffix]) {
        const n = node[key];
        if (n !== undefined && (!Number.isInteger(n) || Number(n) < 0))
          return path + "." + key;
      }
      if (Number(min) > Number(max)) return path + ".min" + suffix;
    }
    for (const key of [
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
    ])
      if (key in node && !Number.isFinite(node[key])) return path + "." + key;
    const low = Math.max(
      Number(node.minimum ?? -Infinity),
      Number(node.exclusiveMinimum ?? -Infinity),
    );
    const high = Math.min(
      Number(node.maximum ?? Infinity),
      Number(node.exclusiveMaximum ?? Infinity),
    );
    if (
      low > high ||
      (low === high &&
        (low === node.exclusiveMinimum || high === node.exclusiveMaximum))
    )
      return path + ".minimum";
    if ("uniqueItems" in node && typeof node.uniqueItems !== "boolean")
      return path + ".uniqueItems";
    const names = (v: unknown) =>
      Array.isArray(v) &&
      v.every((k) => typeof k === "string") &&
      new Set(v).size === v.length;
    if (
      "dependentRequired" in node &&
      (!object(node.dependentRequired) ||
        !Object.values(node.dependentRequired).every(names))
    )
      return path + ".dependentRequired";
    for (const [key, value] of Object.entries(node)) {
      const here = path + "." + key;
      // Reject dialect-specific constraints we cannot evaluate faithfully.
      if (
        draft7 &&
        [
          "dependencies",
          "additionalItems",
          "prefixItems",
          "minContains",
          "maxContains",
          "dependentRequired",
          "dependentSchemas",
          "$id",
        ].includes(key)
      )
        return here;
      if (
        draft7 &&
        "$ref" in node &&
        !["$ref", "title", "description", "$comment"].includes(key)
      )
        return here;
      if (
        [
          "patternProperties",
          "unevaluatedProperties",
          "unevaluatedItems",
          "$dynamicRef",
          "$dynamicAnchor",
          "$recursiveRef",
          "x-mcp-header",
          "$vocabulary",
        ].includes(key)
      )
        return here;
      if (
        key === "$schema" &&
        (draft7
          ? value !== root.$schema
          : value !== "https://json-schema.org/draft/2020-12/schema")
      )
        return here;
      if (
        key === "type" &&
        (Array.isArray(value)
          ? new Set(value).size !== value.length ||
            !value.length ||
            value.some((t) => !types.has(t))
          : typeof value !== "string" || !types.has(value))
      )
        return here;
      if (key === "required" && !names(value)) return here;
      if (key === "enum" && (!Array.isArray(value) || !value.length))
        return here;
      if (
        key === "multipleOf" &&
        (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
      )
        return here;
      if (key === "pattern") {
        try {
          matches(value, "", () => {});
        } catch {
          return here;
        }
      }
      if (
        ["properties", "$defs", "definitions", "dependentSchemas"].includes(key)
      ) {
        if (!object(value)) return here;
        for (const [name, child] of Object.entries(value)) {
          const problem = visit(
            child,
            here + "." + name,
            depth + 1,
            descent + Number(key === "properties"),
          );
          if (problem) return problem;
        }
      } else if (["allOf", "anyOf", "oneOf", "prefixItems"].includes(key)) {
        if (!Array.isArray(value) || !value.length) return here;
        for (const [i, child] of value.entries()) {
          const problem = visit(
            child,
            here + "." + i,
            depth + 1,
            descent + Number(key === "prefixItems"),
          );
          if (problem) return problem;
        }
      } else if (
        [
          "$ref",
          "items",
          "contains",
          "additionalProperties",
          "propertyNames",
          "not",
          "if",
          "then",
          "else",
        ].includes(key)
      ) {
        const problem = visit(
          key === "$ref" ? pointer(root, value) : value,
          here,
          depth + 1,
          descent +
            Number(
              [
                "items",
                "contains",
                "additionalProperties",
                "propertyNames",
              ].includes(key),
            ),
        );
        if (problem) return problem;
      }
    }
    active.delete(node);
    done.add(node);
  }
  return visit(root, "$", 0, 0);
}
function decimal(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa!.split(".");
  return {
    coefficient: BigInt(whole + fraction),
    scale: fraction.length - Number(exponent),
  };
}
function isMultiple(value: number, step: number) {
  const a = decimal(value),
    b = decimal(step);
  const scale = Math.max(a.scale, b.scale);
  const aligned = (n: ReturnType<typeof decimal>) =>
    n.coefficient * 10n ** BigInt(scale - n.scale);
  return aligned(a) % aligned(b) === 0n;
}
export function valid(schema: unknown, input: unknown) {
  return !validationProblem(schema, input);
}
export function validationProblem(schema: unknown, input: unknown) {
  let issue: string | undefined;
  const field = (path: string, key: string) =>
    path + (/^[\w-]{1,64}$/.test(key) ? "." + key : ".[field]");
  let budget = 20000,
    work = 100000;
  function spend(amount = 1) {
    work -= amount;
    if (work < 0) throw Error();
  }
  function check(s: unknown, x: unknown, depth = 0, path = "$"): boolean {
    const previous = issue;
    issue = undefined;
    const ok = test(s, x, depth, path);
    issue = ok ? previous : (previous ?? issue ?? path + ": invalid value");
    return ok;
  }
  function test(s: unknown, x: unknown, depth: number, path: string): boolean {
    const fail = (reason: string) => {
      issue = path + ": " + reason;
      return false;
    };
    if (--budget < 0 || depth > 48) throw Error();
    if (typeof s === "boolean") return s;
    if (!object(s)) return false;
    const child = (schema: unknown, value = x, next = path) =>
      check(schema, value, depth + 1, next);
    if ("$ref" in s) {
      const target = pointer(schema, s.$ref);
      if (!child(target)) return false;
    }
    const kind = x === null ? "null" : Array.isArray(x) ? "array" : typeof x;
    if (
      s.type !== undefined &&
      ![s.type]
        .flat()
        .some((t) => t === kind || (t === "integer" && Number.isInteger(x)))
    )
      return fail("invalid type");
    if ("const" in s && canonical(s.const) !== canonical(x)) return false;
    if (
      "enum" in s &&
      (!Array.isArray(s.enum) ||
        !s.enum.some((v) => canonical(v) === canonical(x)))
    )
      return false;
    for (const k of ["allOf", "anyOf", "oneOf"]) {
      const a = s[k];
      if (a === undefined) continue;
      if (!Array.isArray(a)) return false;
      const n = a.filter((v) => child(v)).length;
      if (k === "allOf" ? n !== a.length : k === "oneOf" ? n !== 1 : n === 0)
        return false;
      issue = undefined;
    }
    if ("not" in s && child(s.not)) return false;
    if ("if" in s) {
      const branch = child(s.if) ? s.then : s.else;
      issue = undefined;
      if (!child(branch ?? true)) return false;
    }
    issue = undefined;
    if (typeof x === "number") {
      if (
        x > Number(s.maximum ?? Infinity) ||
        x >= Number(s.exclusiveMaximum ?? Infinity)
      )
        return fail("exceeds maximum");
      if (
        x < Number(s.minimum ?? -Infinity) ||
        x <= Number(s.exclusiveMinimum ?? -Infinity)
      )
        return fail("below minimum");
      return (
        Number.isFinite(x) &&
        (!("multipleOf" in s) ||
          (typeof s.multipleOf === "number" && isMultiple(x, s.multipleOf)))
      );
    }
    if (typeof x === "string") {
      if ("pattern" in s) {
        spend(
          x.length + (typeof s.pattern === "string" ? s.pattern.length : 0),
        );
        if (!matches(s.pattern, x, spend)) return false;
      }
      if (!("minLength" in s || "maxLength" in s)) return true;
      const size = Array.from(x).length;
      return (
        size >= Number(s.minLength ?? 0) &&
        size <= Number(s.maxLength ?? Infinity)
      );
    }
    if (Array.isArray(x)) {
      const prefix = Array.isArray(s.prefixItems) ? s.prefixItems : [];
      if ("contains" in s) {
        const count = x.filter((v) => child(s.contains, v)).length;
        if (!(
          count >= Number(s.minContains ?? 1) &&
          count <= Number(s.maxContains ?? Infinity)
        ))
          return fail("contains constraint failed");
        issue = undefined;
      }
      return (
        x.length >= Number(s.minItems ?? 0) &&
        x.length <= Number(s.maxItems ?? Infinity) &&
        (!s.uniqueItems || new Set(x.map(canonical)).size === x.length) &&
        x.every((v, i) =>
          child(prefix[i] ?? s.items ?? true, v, path + "[" + i + "]"),
        )
      );
    }
    if (object(x)) {
      const props = s.properties ?? {},
        keys = Object.keys(x);
      if ("propertyNames" in s && !keys.every((k) => child(s.propertyNames, k)))
        return false;
      if ("dependentRequired" in s) {
        const deps = s.dependentRequired;
        if (
          !object(deps) ||
          !keys.every(
            (k) =>
              !Object.hasOwn(deps, k) ||
              (Array.isArray(deps[k]) &&
                deps[k].every(
                  (name) => typeof name === "string" && Object.hasOwn(x, name),
                )),
          )
        )
          return false;
      }
      if ("dependentSchemas" in s) {
        const deps = s.dependentSchemas;
        if (
          !object(deps) ||
          !keys.every((k) => !Object.hasOwn(deps, k) || child(deps[k]))
        )
          return false;
      }
      if (Array.isArray(s.required))
        for (const key of s.required)
          if (!Object.hasOwn(x, key)) {
            issue = field(path, key) + ": missing required";
            return false;
          }
      return (
        object(props) &&
        keys.length >= Number(s.minProperties ?? 0) &&
        keys.length <= Number(s.maxProperties ?? Infinity) &&
        keys.every((k) =>
          child(
            Object.hasOwn(props, k)
              ? props[k]
              : (s.additionalProperties ?? true),
            x[k],
            Object.hasOwn(props, k)
              ? field(path, k)
              : path + ".[additional property]",
          ),
        )
      );
    }
    return true;
  }
  try {
    return object(input) && !schemaProblem(schema) && check(schema, input)
      ? undefined
      : (issue ?? "$: invalid arguments");
  } catch {
    return "$: validation limit exceeded";
  }
}
