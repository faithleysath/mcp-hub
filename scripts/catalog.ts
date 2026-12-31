import { format } from "prettier";
import { contractErrors } from "../shared/tool-contract";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { services, type ServiceSlug } from "../shared/services";
import { toToolSchema, type ServiceManifest } from "../shared/mcp";
import { manifest as tomato } from "../servers/tomato-novel/manifest";
import { manifest as bilibili } from "../servers/bilibili/manifest";
import { manifest as music } from "../servers/netease-music/manifest";

import { manifest as files } from "../servers/files/manifest";
import { manifest as ai } from "../servers/ai/manifest";
export const manifests: { [S in ServiceSlug]: ServiceManifest<S> } = {
  "tomato-novel": tomato,
  bilibili,
  files,
  ai,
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
      assert.ok(tool.effect, "catalog-schema: 缺少 effect");
      const errors = contractErrors(t, tool.effect);
      assert.ok(
        !errors.length,
        "catalog-schema: " + slug + " " + errors.join(", "),
      );
      const a = t.annotations;
      const fetchFile = slug === "files" && t.name === "fetch_file";
      if (slug === "files") {
        const schema = structuredClone(t.inputSchema);
        if (fetchFile) {
          const url = schema.properties?.url;
          assert.ok(
            url &&
              typeof url === "object" &&
              url.type === "string" &&
              url.minLength === 1 &&
              url.maxLength === 2048 &&
              schema.required?.includes("url"),
            "catalog-schema: fetch URL",
          );
          assert.ok(
            !a.readOnlyHint &&
              !a.destructiveHint &&
              !a.idempotentHint &&
              a.openWorldHint,
            "catalog-schema: fetch annotations",
          );
          assert.ok(
            !/"url":/.test(JSON.stringify(url)),
            "catalog-schema: nested URL input",
          );
          delete schema.properties!.url;
        }
        assert.ok(
          !/"url":/.test(JSON.stringify(schema)),
          "catalog-schema: URL input",
        );
      }
      assert.ok(
        (fetchFile ||
          /^(echo|get|list|search|discover|recognize|put|create|complete|extend|delete|revoke|post|update|manage)(_[a-z0-9]+)*$/.test(
            t.name,
          )) &&
          !names.has(slug + "." + t.name),
        "catalog-schema: " + slug + "/" + t.name,
      );
      const id = slug + "." + t.name;
      names.add(id);
      return { id, service: slug, ...t };
    }),
  );
  return { meta, tools };
}
async function snapshot(file: string, value: unknown) {
  const data = await format(JSON.stringify(value), { filepath: file });
  if (process.argv.includes("--check"))
    assert.ok(
      (await readFile(file, "utf8")) === data,
      file + " 已过期，请运行 npm run catalog",
    );
  else await writeFile(file, data);
}

if (import.meta.main) {
  const { meta, tools } = buildCatalog();
  await snapshot("catalog/meta.json", meta);
  await snapshot("catalog/tools.json", tools);
}
