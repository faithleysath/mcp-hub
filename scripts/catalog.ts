import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { services, type ServiceSlug } from "../shared/services";
import { READ_ONLY, toToolSchema, type ServiceManifest } from "../shared/mcp";
import { manifest as tomato } from "../servers/tomato-novel/manifest";
import { manifest as bilibili } from "../servers/bilibili/manifest";
import { manifest as music } from "../servers/netease-music/manifest";

import { manifest as files } from "../servers/files/manifest";
import { manifest as ai } from "../servers/ai/manifest";
export const manifests: Record<ServiceSlug, ServiceManifest> = {
  "tomato-novel": tomato,
  bilibili,
  files,
  ai,
  "netease-music": music,
};

function checkBusinessSchema(node: unknown, label: string, output: boolean) {
  if (!node || typeof node !== "object") return;
  const schema = node as Record<string, unknown>;
  if (
    schema.type === "object" ||
    (Array.isArray(schema.type) && schema.type.includes("object"))
  ) {
    const extra = schema.additionalProperties;
    const dictionary =
      !output &&
      extra &&
      typeof extra === "object" &&
      "type" in extra &&
      !schema.properties;
    assert.ok(extra === false || dictionary, "catalog-schema: open " + label);
  }
  for (const key of Object.keys(schema.properties ?? {})) {
    assert.ok(
      (key === "$media" || /^[a-z][a-z0-9_]*$/.test(key)) &&
        !["alias_of", "promoted", "include_aliases"].includes(key),
      "catalog-schema: " + label + "." + key,
    );
  }
  for (const value of Object.values(schema))
    checkBusinessSchema(value, label, output);
}
export function buildCatalog(registry = manifests) {
  const names = new Set<string>();
  const meta = Object.fromEntries(
    services.map(({ slug }) => {
      const m = registry[slug];
      assert.ok(
        m?.slug === slug &&
          m.serverInfo?.name.trim() &&
          m.serverInfo.version.trim() &&
          m.tools.length,
        "catalog-schema: " + slug,
      );
      return [slug, { serverInfo: m.serverInfo, instructions: m.instructions }];
    }),
  );
  const tools = services.flatMap(({ slug }) =>
    registry[slug].tools.map((tool) => {
      const t = toToolSchema(tool);
      const a = t.annotations;
      if (slug === "files")
        assert.ok(
          !/"url":/.test(JSON.stringify(t.inputSchema)),
          "catalog-schema: URL input",
        );
      if (
        /^(put|create|complete|extend|delete|revoke|post|update|manage)_/.test(
          t.name,
        ) ||
        Object.hasOwn(t.inputSchema.properties ?? {}, "delivery")
      )
        assert.ok(
          !a.readOnlyHint &&
            (!Object.hasOwn(t.inputSchema.properties ?? {}, "delivery") ||
              !a.idempotentHint),
          "catalog-schema: writable tool",
        );
      assert.ok(
        /^(get|list|resolve|search|find|discover|call|put|create|complete|extend|delete|revoke|post|update|manage|summarize|describe|transcribe|extract|inspect|embed|rerank)(_[a-z0-9]+)*$/.test(
          t.name,
        ) &&
          !names.has(slug + "." + t.name) &&
          t.title?.trim() &&
          t.description?.trim() &&
          Object.keys(a).length === 4 &&
          Object.keys(READ_ONLY).every(
            (k) => typeof a[k as keyof typeof a] === "boolean",
          ) &&
          t.inputSchema.$schema ===
            "https://json-schema.org/draft/2020-12/schema" &&
          t.inputSchema.additionalProperties === false &&
          t.outputSchema.type === "object",
        "catalog-schema: " + slug + "/" + t.name,
      );
      assert.ok(
        !Object.hasOwn(t.inputSchema.properties ?? {}, "count"),
        "catalog-schema: use limit",
      );
      checkBusinessSchema(t.inputSchema, t.name, false);
      checkBusinessSchema(t.outputSchema, t.name, true);
      const id = slug + "." + t.name;
      names.add(id);
      return { id, service: slug, ...t };
    }),
  );
  return { meta, tools };
}
async function snapshot(file: string, value: unknown) {
  const data = JSON.stringify(value, null, 2) + "\n";
  if (process.argv.includes("--check"))
    assert.deepEqual(
      JSON.parse(await readFile(file, "utf8")),
      JSON.parse(data),
    );
  else await writeFile(file, data);
}

if (import.meta.main) {
  const { meta, tools } = buildCatalog();
  await snapshot("catalog/meta.json", meta);
  await snapshot("catalog/tools.json", tools);
}
