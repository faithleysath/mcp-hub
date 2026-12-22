import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { services, type ServiceSlug } from "../shared/services";
import { READ_ONLY, toToolSchema, type ServiceManifest } from "../shared/mcp";
import { manifest as tomato } from "../servers/tomato-novel/manifest";
import { manifest as bilibili } from "../servers/bilibili/manifest";
import { manifest as music } from "../servers/netease-music/manifest";

export const manifests: Record<ServiceSlug, ServiceManifest> = {
  "tomato-novel": tomato,
  bilibili,
  "netease-music": music,
};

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
      assert.ok(
        t.name.trim() &&
          !names.has(t.name) &&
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
      names.add(t.name);
      return { service: slug, ...t };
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
