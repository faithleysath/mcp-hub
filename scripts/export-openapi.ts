import { createHash } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { observedEndpoints } from "../shared/drift";
import { resourceId } from "../shared/contracts";
import { endpoints } from "../servers/netease-music/protocol/endpoints";
import { refusalCodes } from "../servers/netease-music/constants";
import {
  variants,
  contractKey,
  describe,
  type Service,
  type Variant,
} from "./contracts/registry";
const dialect = "https://json-schema.org/draft/2020-12/schema";
const codes = refusalCodes();
const refusalReason = {
  required: ["reason"],
  properties: { reason: { enum: ["captcha", ...codes, ...codes.map(String)] } },
};
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, sorted(v)]),
  );
}
const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });
const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, { io: "input", target: "draft-2020-12" });
const atom = schema(resourceId);
function component(s: z.ZodType) {
  return JSON.parse(
    JSON.stringify(schema(s), (key, value) =>
      key === "$schema"
        ? undefined
        : value &&
            typeof value === "object" &&
            "anyOf" in value &&
            JSON.stringify(value.anyOf) === JSON.stringify(atom.anyOf) &&
            Object.keys(value).length === 1
          ? ref("ResourceId")
          : value,
    ),
  );
}
export function route(path: string, slots: readonly string[] = []) {
  const template = path
    .split("/")
    .map((s) =>
      s.startsWith(":") && slots.includes(s.slice(1)) ? `{${s.slice(1)}}` : s,
    )
    .join("/");
  const parameters = slots.map((name) => {
    if (!template.includes(`{${name}}`)) throw Error("Unknown path slot");
    return {
      in: "path",
      name,
      required: true,
      schema: {
        type: "string",
        pattern:
          name === "slug"
            ? "^[A-Za-z0-9_-]+$"
            : name === "userId"
              ? "^(?:2_)?\\d{1,24}$"
              : "^\\d{1,24}$",
      },
    };
  });
  return { template, parameters };
}
export const entries = variants.flatMap((v) =>
  v.wire ? [{ ...v, wire: v.wire, encrypted: !!v.channel }] : [],
);
const key = (v: Variant) => [v.service, v.id, v.variant, v.lane].join("_");
function coverage(selected: Variant[], exported: Variant[]) {
  const ids = (vs: Variant[]) => [...new Set(vs.map((v) => v.id))].sort();
  const live_verification: Record<string, number | Record<string, number>> = {
    live_captured: 0,
    live_empty_only: 0,
    live_non_vip_tier: 0,
    static_from_parser: 0,
  };
  const blockedReason: Record<string, number> = {};
  for (const v of selected) {
    const e = describe(v).evidence;
    live_verification[e.status] = Number(live_verification[e.status]) + 1;
    if (e.status === "static_from_parser")
      blockedReason[e.blockedReason] =
        (blockedReason[e.blockedReason] ?? 0) + 1;
  }
  return {
    registered: ids(variants),
    included: ids(selected),
    excluded: ids(variants).filter((id) => !selected.some((v) => v.id === id)),
    shaped: ids(selected.filter((v) => v.wire)),
    runtime_enforced: ids(selected.filter((v) => v.decoder)),
    fixture_tested: ids(selected.filter((v) => describe(v).fixture_tested)),
    observed: ids(
      selected.filter((v) => observedEndpoints.some((id) => id === v.id)),
    ),
    live_verification: { ...live_verification, blockedReason, unit: "variant" },
    exported: ids(exported),
    unresolved: ids(selected.filter((v) => !v.path)),
    "observed-definition": "Passive instrumentation only.",
  };
}
export function document(reads: Variant[] = variants) {
  const schemas: Record<string, unknown> = {
    ResourceId: atom,
    TomatoEnvelope: schema(z.looseObject({ code: z.int() })),
  };
  const paths: Record<string, Record<string, unknown>> = {};
  const groups = new Map<string, Variant[]>();
  const seen = new Set<string>();
  for (const v of [...reads].sort((a, b) =>
    key(a).localeCompare(key(b), "en"),
  )) {
    if (!v.path || !v.method || !v.host) continue;
    const k = v.method.toLowerCase() + " " + route(v.path, v.slots).template;
    const group = groups.get(k) ?? [];
    if (
      seen.has(key(v)) ||
      group.some(
        (x) =>
          x.path !== v.path ||
          x.channel !== v.channel ||
          x.service !== v.service ||
          (x.lane === v.lane &&
            (x.variant === v.variant ||
              (x.id !== v.id &&
                !(x.id === "API-105" && v.id === "API-111")))) ||
          (x.host !== v.host && x.id !== v.id),
      )
    )
      throw Error("OpenAPI route conflict: " + k);
    seen.add(key(v));
    group.push(v);
    groups.set(k, group);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    const { template, parameters } = route(first.path!, first.slots);
    const lanes = group.map((v) => {
      const { id, lane, variant, wire, envelope, request } = v;
      const base = {
        id,
        lane,
        variant,
        host: v.host,
        state: describe(v).state,
      };
      const componentId = contractKey(v);
      const views: Record<string, unknown> = {};
      if (request) schemas[componentId + "Request"] = component(request);
      const input = request
        ? { "x-decoded-request": ref(componentId + "Request") }
        : {};
      if (!wire) return { ...base, ...input };
      const success = component(wire);
      schemas[componentId + "Success"] = success;
      const refusal = (branch: ReturnType<typeof component>) => {
        const properties = branch.properties;
        const field = properties.status
          ? "status"
          : properties.code_i32
            ? "code_i32"
            : "code";
        return {
          required: [field],
          properties: { [field]: properties[field] },
          ...(field === "code_i32"
            ? {
                not: {
                  required: ["code"],
                  properties: { code: { not: { type: "null" } } },
                },
              }
            : {}),
        };
      };
      const refused = {
        not: { anyOf: (success.anyOf ?? [success]).map(refusal) },
      };
      schemas[componentId + "Refusal"] = {
        allOf: [
          envelope ? component(envelope) : ref("TomatoEnvelope"),
          v.channel && envelope ? { anyOf: [refused, refusalReason] } : refused,
        ],
      };
      const response = {
        oneOf: [
          {
            ...ref(componentId + "Success"),
            ...(v.channel && envelope ? { not: refusalReason } : {}),
          },
          ref(componentId + "Refusal"),
        ],
      };
      if (id === "playlist" || id === "privatePlaylist") {
        schemas[componentId + "Metadata"] = component(
          endpoints[id].contract.metadataWire,
        );
        views.metadata = ref(componentId + "Metadata");
        if (id === "privatePlaylist") {
          schemas[componentId + "Owner"] = component(
            endpoints[id].contract.ownerWire,
          );
          views.owner = ref(componentId + "Owner");
        }
      }
      return {
        ...base,
        ...input,
        ...(v.channel
          ? { "x-decoded-response": response, "x-consumer-views": views }
          : { response }),
      };
    });
    const responses = lanes.flatMap((l) =>
      "response" in l && l.response
        ? [l.response]
        : "x-decoded-response" in l && l["x-decoded-response"]
          ? [l["x-decoded-response"]]
          : [],
    );
    const weapi = first.channel === "weapi";
    const form = weapi
      ? { params: { type: "string" }, encSecKey: { type: "string" } }
      : { params: { type: "string", pattern: "^[0-9A-F]+$" } };
    const encoded =
      first.channel && first.id !== "fingerprint" && first.id !== "unifymatch";
    (paths[template] ??= {})[first.method!.toLowerCase()] = {
      operationId: group.map(key).join("__"),
      servers: [...new Set(group.map((v) => v.host))].map((url) => ({ url })),
      parameters,
      "x-lanes": lanes,
      "x-direct-call": false,
      ...(encoded
        ? {
            requestBody: {
              required: true,
              content: {
                "application/x-www-form-urlencoded": {
                  schema: {
                    type: "object",
                    required: Object.keys(form),
                    properties: form,
                  },
                },
              },
            },
          }
        : {}),
      responses: {
        "200": {
          description: responses.length
            ? "Decoded business payload. Refusal takes precedence."
            : "Pending response contract.",
          ...(responses.length
            ? {
                content: {
                  ...(first.channel === "eapi"
                    ? {
                        "application/octet-stream": {
                          schema: { type: "string", format: "binary" },
                        },
                      }
                    : {}),
                  "application/json": { schema: { anyOf: responses } },
                },
              }
            : {}),
        },
      },
    };
  }
  const body = {
    openapi: "3.1.0",
    jsonSchemaDialect: dialect,
    paths,
    components: { schemas },
    "x-coverage": coverage(reads, [...groups.values()].flat()),
  };
  return {
    ...body,
    info: {
      title: "Private upstream contracts",
      version: createHash("sha256")
        .update(JSON.stringify(sorted(body)))
        .digest("hex"),
    },
  };
}
export function render(
  format: "openapi" | "index" = "openapi",
  service: Service | "all" = "all",
) {
  const selected = variants.filter(
    (v) => service === "all" || service === v.service,
  );
  return (
    JSON.stringify(
      sorted(
        format === "index"
          ? {
              variants: selected.map(describe),
              "x-coverage": coverage(selected, selected),
            }
          : document(selected),
      ),
      null,
      2,
    ) + "\n"
  );
}
if (import.meta.main) {
  const {
    values: { out, format = "openapi", service = "all" },
  } = parseArgs({
    options: {
      out: { type: "string" },
      format: { type: "string" },
      service: { type: "string" },
    },
  });
  if (
    (format !== "openapi" && format !== "index") ||
    (service !== "tomato" && service !== "netease" && service !== "all")
  )
    throw Error("Invalid format or service");
  const data = render(format, service);
  if (out === undefined) process.stdout.write(data);
  else {
    const path = resolve(out);
    const dest = join(realpathSync(dirname(path)), basename(path));
    if (
      !dest.startsWith(realpathSync("/tmp") + "/") ||
      dest.startsWith(realpathSync(".") + "/")
    )
      throw Error("--out requires a new file under /tmp/");
    writeFileSync(dest, data, { flag: "wx", mode: 0o600 });
  }
}
