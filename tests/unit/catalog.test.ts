import { expect, expectTypeOf, it } from "vitest";
import { catalog } from "../../catalog";
import { adapters } from "../../gateway/adapters";
import { hubTools } from "../../gateway/codemode";
import { directTools, modern, protocol } from "../../gateway/mcp/protocol";
import { scope } from "../../gateway/mcp/scope";
import {
  buildCatalog,
  checkNames,
  checkText,
  manifests,
} from "../../scripts/catalog";
import { registerServices } from "../../service-manifests";
import { platformTools } from "../../shared/platform-tools";
import { keywords, type ToolId } from "../../shared/tool-keywords";
import { hub } from "../../shared/tools";
import { toolTitles } from "../../web/content/tool-titles.zh-CN";

type Registry = ReturnType<typeof registerServices>;
type RegisteredId = {
  [S in keyof Registry]: `${S}.${Registry[S]["tools"][number]["name"]}`;
}[keyof Registry];
it("covers every registered tool in search and the portal", () => {
  expectTypeOf<ToolId>().toEqualTypeOf<RegisteredId>();
  for (const { id } of buildCatalog().tools) {
    expect(keywords[id]?.trim(), id).toBeTruthy();
    expect(toolTitles[id]?.trim(), id).toBeTruthy();
  }
  for (const entry of catalog) {
    const placeholder = adapters[entry.slug].placeholder;
    if (placeholder) {
      expect(placeholder).toBe(entry.slug);
      expect(entry.tools.map((t) => t.name)).toEqual(["echo"]);
    } else expect(entry.tools.some((t) => t.name === "echo")).toBe(false);
  }
});
it("rejects reserved and normalized collisions in service and tool namespaces", () => {
  for (const services of [true, false]) {
    for (const name of ["inspect-calls", "report_andon", "hub"])
      expect(() => checkNames([name], services)).toThrow(/reserved-name/);
    expect(() => checkNames(["a-b", "a_b"], services)).toThrow(/reserved-name/);
    expect(() =>
      checkNames(["hubspot", "inspect_calls_today"], services),
    ).not.toThrow();
  }
  for (const name of ["api", "raw", "call", "oauth"])
    expect(() => checkNames([name], true)).toThrow(/reserved-name/);
});
it("rejects mismatched effects and invalid write confirmation", () => {
  const tool = manifests.files.tools.find((t) => t.effect.write)!;
  for (const patch of [
    { annotations: { ...tool.annotations, readOnlyHint: true } },
    {
      effect: {
        ...tool.effect,
        write: { ...tool.effect.write!, confirmation: "invalid" },
      },
    },
  ]) {
    const files = {
      ...manifests.files,
      tools: [Object.assign({}, tool, patch)],
    };
    expect(() => buildCatalog({ ...manifests, files })).toThrow(
      /tool\/effect|与工具效果不符/,
    );
  }
});
it("rejects hidden characters and normalized chat delimiters in keys and values", () => {
  for (const token of [
    "\u200B",
    "\u202E",
    "\u0000",
    "\uFEFF",
    "<|im_start|>",
    "［ INST ］",
    "<</SYS>>",
  ]) {
    expect(() => checkText({ description: token })).toThrow(/MCP03/);
    expect(() => checkText({ properties: { [token]: {} } })).toThrow(/MCP03/);
  }
  expect(() =>
    checkText({ instructions: "第一行\n第二行", title: "☀️" }),
  ).not.toThrow();
});
it("projects exactly the declared tools, file companions and platform tools on each endpoint", () => {
  const access = scope();
  for (const endpoint of [hub, ...catalog]) {
    const wire = protocol(endpoint, modern);
    const list = wire.control("tools/list", access) as {
      tools: { name: string }[];
    };
    checkText([wire.control("server/discover", access), list]);
    if (endpoint.kind === "hub") {
      expect(list.tools.map((t) => t.name)).toEqual(
        hub.tools.map((t) => t.name),
      );
      continue;
    }
    const files = endpoint.fileIO
      ? [
          "put_file",
          "fetch_file",
          "create_upload",
          "complete_upload",
          "get_file",
          "create_link",
        ]
      : [];
    const expected = [
      ...endpoint.tools.map((t) => `${endpoint.slug}.${t.name}`),
      ...files.map((n) => `files.${n}`),
      ...platformTools.map((t) => `hub.${t.name}`),
    ];
    const direct = directTools(endpoint, access);
    const ids = direct.map(({ owner, def }) => {
      expect(def.service).toBe(owner.slug);
      expect(def.id).toBe(`${owner.slug}.${def.name}`);
      return def.id;
    });
    expect(ids.sort()).toEqual(expected.sort());
    const names = list.tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.sort()).toEqual(expected.map((id) => id.split(".")[1]).sort());
    const limited = scope([endpoint]);
    for (const name of files) limited.allowed.add(`files.${name}`);
    if (files.length) limited.map.files = files;
    checkText(hubTools(limited));
  }
});
