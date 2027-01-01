import { format } from "prettier";
import { contractErrors } from "../shared/tool-contract";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { services, type ServiceSlug } from "../shared/services";
import { toToolSchema, type ServiceManifest } from "../shared/mcp";
import { registerServices } from "../service-manifests";
import { reservedPlatformName } from "../shared/platform-tools";

export function checkNames(names: readonly string[], services = false) {
  const seen = new Set(services ? ["oauth", "call", "raw", "api"] : []);
  for (const name of names) {
    const key = name.replaceAll("-", "_");
    assert.ok(
      !reservedPlatformName(key) && !seen.has(key),
      "catalog/reserved-name: " + name,
    );
    seen.add(key);
  }
}

export function checkText(value: unknown, field = "") {
  if (typeof value === "string") {
    const text = value.replace(
      /(\p{Extended_Pictographic})[\uFE0E\uFE0F]/gu,
      "$1",
    );
    assert.ok(
      !/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(
        text,
      ) &&
        (["description", "instructions"].includes(field) ||
          !/[\t\n\r]/.test(text)),
      "MCP03: 隐形字符",
    );
    assert.doesNotMatch(
      text.normalize("NFKC").replace(/\s+/gu, ""),
      /<\|(?:im_start|im_end|system|assistant|user|endoftext|start_header_id|end_header_id|eot_id)\|>|\[\/?INST\]|<<\/?SYS>>/i,
      "MCP03: 对话控制标记",
    );
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      checkText(key);
      checkText(child, key);
    }
  }
}

export const manifests: { [S in ServiceSlug]: ServiceManifest<S> } =
  registerServices();
assert.deepEqual(
  Object.keys(manifests).sort(),
  services.map(({ slug }) => slug).sort(),
  "catalog-schema: service-manifests.ts 与服务清单不一致",
);

export function buildCatalog(registry = manifests) {
  checkNames(
    services.map((s) => s.slug),
    true,
  );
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
      checkNames(m.tools.map((t) => t.name));
      return [slug, { serverInfo: m.serverInfo, instructions: m.instructions }];
    }),
  );
  const tools = services.flatMap(({ slug }) =>
    registry[slug].tools.map((tool) => {
      const t = toToolSchema(tool);
      const { write, openWorld } = tool.effect;
      assert.ok(
        typeof openWorld === "boolean" &&
          (write === undefined ||
            (typeof write?.destructive === "boolean" &&
              typeof write.idempotent === "boolean" &&
              ["caller", "caller_and_precondition"].includes(
                write.confirmation,
              ))),
        "tool/effect: " + slug + "." + t.name,
      );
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
        fetchFile ||
          /^(echo|get|list|search|discover|recognize|put|create|complete|extend|delete|revoke|post|update|manage)(_[a-z0-9]+)*$/.test(
            t.name,
          ),
        "catalog-schema: " + slug + "/" + t.name,
      );
      const id = slug + "." + t.name;
      return { id, service: slug, ...t };
    }),
  );
  checkText({ meta, tools });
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
