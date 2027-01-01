import { createHash } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { observedEndpoints } from "../shared/drift";
import { resourceId } from "../shared/contracts";
import { ALL_UPSTREAM_IDS } from "../servers/tomato-novel/protocol/catalog-ids";
import { contracts } from "../servers/tomato-novel/protocol/contracts";
import { endpoints } from "../servers/netease-music/protocol/endpoints";
import { channels, refusalCodes } from "../servers/netease-music/constants";

const dialect = "https://json-schema.org/draft/2020-12/schema";
const playlist = z.looseObject({ id: resourceId, n: z.int(), s: z.int() });
const requests = {
  playlist,
  privatePlaylist: playlist,
  tracks: z.looseObject({
    c: z.string().describe("JSON-encoded song ID records"),
  }),
  intelligence: z.looseObject({
    type: z.literal("fromPlayOne"),
    playlistId: resourceId,
    songId: resourceId,
    startMusicId: resourceId,
    count: z.int(),
  }),
};
const reasons = refusalCodes();
const refusalReason = {
  required: ["reason"],
  properties: {
    reason: { enum: ["captcha", ...reasons, ...reasons.map(String)] },
  },
};
const tested = [
  "API-089",
  "API-092",
  "API-123",
  "API-130",
  "API-157",
  "playlist",
  "privatePlaylist",
  "tracks",
  "intelligence",
];
function schema(value: z.ZodType) {
  return z.toJSONSchema(value, { io: "input", target: "draft-2020-12" });
}
function ref(id: string) {
  return { $ref: `#/components/schemas/${id}` };
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, sorted(obj[k])]),
  );
}
export function route(path: string) {
  const template = path.replace(/:(\w+)/g, "{$1}");
  const parameters = Array.from(template.matchAll(/\{(\w+)\}/g), (m) => ({
    in: "path",
    name: m[1],
    required: true,
    schema: { type: "string", pattern: "^\\d{1,24}$" },
  }));
  return { template, parameters };
}
type Entry = {
  id: string;
  path: string;
  host: string;
  method: string;
  lane: string;
  wire: z.ZodType;
  encrypted: boolean;
};
export const entries: Entry[] = [
  ...Object.values(contracts).map(({ route: r, wire }) => ({
    id: r.apiId,
    ...r,
    wire,
    encrypted: false,
  })),
  ...Object.entries(endpoints).flatMap(([id, e]) =>
    "contract" in e
      ? [
          {
            id,
            path: `/${e.channel}/${e.path}`,
            host: channels[e.channel],
            method: "POST",
            lane: e.lane,
            wire: e.contract.wire,
            encrypted: true,
          },
        ]
      : [],
  ),
];
export function document(reads = entries) {
  const schemas: Record<string, unknown> = {};
  const paths: Record<string, Record<string, unknown>> = {};
  const groups = new Map<string, Entry[]>();
  const exported = new Set<string>();
  for (const entry of [...reads].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )) {
    const { id, method, path, wire, encrypted } = entry;
    const key = method.toLowerCase() + " " + route(path).template;
    const group = groups.get(key) ?? [];
    if (
      exported.has(id) ||
      group.some(
        (other) =>
          other.lane === entry.lane ||
          other.host !== entry.host ||
          !encrypted ||
          !other.encrypted ||
          other.path !== path,
      )
    )
      throw Error("OpenAPI route conflict: " + key);
    group.push(entry);
    groups.set(key, group);
    exported.add(id);
    const success = schema(wire);
    schemas[id + "Success"] = success;
    const envelope = encrypted
      ? schema(endpoints[id as keyof typeof requests].contract.envelope)
      : schema(z.looseObject({ code: z.int() }));
    const refusedCode = {
      not: { properties: { code: success.properties!.code } },
    };
    schemas[id + "Refusal"] = {
      ...envelope,
      anyOf: encrypted ? [refusedCode, refusalReason] : [refusedCode],
    };
    if (encrypted)
      schemas[id + "Request"] = schema(requests[id as keyof typeof requests]);
  }
  for (const group of groups.values()) {
    const first = group[0]!;
    const { template, parameters } = route(first.path);
    const encrypted = first.encrypted;
    const lanes = group.map(({ id, lane }) => {
      const response = {
        oneOf: [
          {
            ...ref(id + "Success"),
            ...(encrypted ? { not: refusalReason } : {}),
          },
          ref(id + "Refusal"),
        ],
      };
      const variants: Record<string, unknown> = {};
      if (id === "playlist" || id === "privatePlaylist") {
        schemas[id + "Metadata"] = schema(endpoints[id].contract.metadataWire);
        variants.metadata = ref(id + "Metadata");
        if (id === "privatePlaylist") {
          schemas[id + "Owner"] = schema(
            endpoints.privatePlaylist.contract.ownerWire,
          );
          variants.owner = ref(id + "Owner");
        }
      }
      return {
        id,
        lane,
        ...(encrypted
          ? {
              "x-decoded-request": ref(id + "Request"),
              "x-decoded-response": response,
              "x-consumer-views": variants,
            }
          : { response }),
      };
    });
    const response = "response" in lanes[0]! ? lanes[0].response : undefined;
    const operation = {
      operationId: group.map((e) => e.id).join("_"),
      servers: [{ url: first.host }],
      parameters,
      "x-lanes": lanes,
      "x-direct-call": false,
      description: encrypted
        ? "Encrypted EAPI. Decoded business fields omit session and device headers. Success schemas cover structure only. Runtime checks identity, completeness and refusal reasons."
        : "Read-only reference. Required signing or session context is omitted.",
      ...(encrypted
        ? {
            requestBody: {
              required: true,
              content: {
                "application/x-www-form-urlencoded": {
                  schema: {
                    type: "object",
                    required: ["params"],
                    properties: {
                      params: { type: "string", pattern: "^[0-9A-F]+$" },
                    },
                  },
                },
              },
            },
          }
        : {}),
      responses: {
        "200": {
          description:
            "Business success or refusal after decoding. Refusal takes precedence over success payload fields.",
          content: encrypted
            ? {
                "application/octet-stream": {
                  schema: { type: "string", format: "binary" },
                },
                "application/json": {
                  schema: {
                    anyOf: lanes.map((lane) =>
                      "x-decoded-response" in lane
                        ? lane["x-decoded-response"]
                        : lane.response,
                    ),
                  },
                },
              }
            : { "application/json": { schema: response } },
        },
      },
    };
    (paths[template] ??= {})[first.method.toLowerCase()] = operation;
  }
  const registered = [
    ...new Set([...ALL_UPSTREAM_IDS, ...Object.keys(endpoints)]),
  ].sort();
  const shaped = entries.map((e) => e.id).sort();
  const coverage = {
    registered,
    shaped,
    "fixture-tested": [...tested].sort(),
    observed: [...observedEndpoints].sort(),
    exported: [...exported].sort(),
    "observed-definition":
      "Passive instrumentation installed, not evidence of live traffic.",
    uncovered: registered
      .filter((id) => !exported.has(id))
      .map((id) => ({
        id,
        reason: shaped.includes(id) ? "not_exported" : "no_read_contract",
      })),
  };
  const body = {
    openapi: "3.1.0",
    jsonSchemaDialect: dialect,
    paths,
    components: { schemas },
    "x-coverage": coverage,
  };
  const version = createHash("sha256")
    .update(JSON.stringify(sorted(body)))
    .digest("hex");
  return {
    ...body,
    info: { title: "Private upstream read contracts", version },
  };
}
export function render() {
  return JSON.stringify(sorted(document()), null, 2) + "\n";
}
if (import.meta.main) {
  const {
    values: { out },
  } = parseArgs({ options: { out: { type: "string" } } });
  if (out === undefined) process.stdout.write(render());
  else {
    const path = resolve(out);
    const dest = join(realpathSync(dirname(path)), basename(path));
    if (!dest.startsWith(realpathSync("/tmp") + "/"))
      throw Error("--out requires a new file under /tmp/");
    writeFileSync(dest, render(), { flag: "wx", mode: 0o600 });
  }
}
