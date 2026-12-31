import { canonical } from "./model";
import { matches } from "./pattern";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function valid(schema: unknown, input: unknown) {
  let budget = 20000,
    work = 100000;
  function spend(amount = 1) {
    work -= amount;
    if (work < 0) throw Error();
  }
  function check(s: unknown, x: unknown, depth = 0): boolean {
    if (--budget < 0 || depth > 48) throw Error();
    if (typeof s === "boolean") return s;
    if (!object(s)) return false;
    const child = (schema: unknown, value = x) =>
      check(schema, value, depth + 1);
    if (
      [
        "patternProperties",
        "unevaluatedProperties",
        "unevaluatedItems",
        "$dynamicRef",
      ].some((k) => k in s)
    )
      return false;
    if ("$ref" in s) {
      if (typeof s.$ref !== "string" || !s.$ref.startsWith("#/")) return false;
      let target = schema;
      for (const part of s.$ref.slice(2).split("/")) {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
        if (!object(target) || !Object.hasOwn(target, key)) return false;
        target = target[key];
      }
      if (!child(target)) return false;
    }
    const kind = x === null ? "null" : Array.isArray(x) ? "array" : typeof x;
    if (
      s.type !== undefined &&
      ![s.type]
        .flat()
        .some((t) => t === kind || (t === "integer" && Number.isInteger(x)))
    )
      return false;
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
    }
    if ("not" in s && child(s.not)) return false;
    if ("if" in s && !child((child(s.if) ? s.then : s.else) ?? true))
      return false;
    if (typeof x === "number")
      return (
        Number.isFinite(x) &&
        x >= Number(s.minimum ?? -Infinity) &&
        x <= Number(s.maximum ?? Infinity) &&
        x > Number(s.exclusiveMinimum ?? -Infinity) &&
        x < Number(s.exclusiveMaximum ?? Infinity) &&
        (!("multipleOf" in s) || Number.isInteger(x / Number(s.multipleOf)))
      );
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
          return false;
      }
      return (
        x.length >= Number(s.minItems ?? 0) &&
        x.length <= Number(s.maxItems ?? Infinity) &&
        (!s.uniqueItems || new Set(x.map(canonical)).size === x.length) &&
        x.every((v, i) => child(prefix[i] ?? s.items ?? true, v))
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
      return (
        object(props) &&
        keys.length >= Number(s.minProperties ?? 0) &&
        keys.length <= Number(s.maxProperties ?? Infinity) &&
        (s.required === undefined ||
          (Array.isArray(s.required) &&
            s.required.every(
              (k) => typeof k === "string" && Object.hasOwn(x, k),
            ))) &&
        keys.every((k) =>
          child(
            Object.hasOwn(props, k)
              ? props[k]
              : (s.additionalProperties ?? true),
            x[k],
          ),
        )
      );
    }
    return true;
  }
  try {
    return object(input) && check(schema, input);
  } catch {
    return false;
  }
}
