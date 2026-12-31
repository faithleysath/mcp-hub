// Runs only inside the tracked snapshot. Nothing here sends requests or reads tickets.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { services } from "../../shared/services";
import { rules } from "../rules";
import { agentsContext, lintAgentsDoc } from "../agents-lint";
import type { Fact } from "./agents";
import type { PromptTool } from "../prompt-lint";
import tools from "../../catalog/tools.json";
import meta from "../../catalog/meta.json";

function agents(validate: boolean) {
  const document = readFileSync("AGENTS.md", "utf8");
  if (validate) {
    const errors = lintAgentsDoc(document, agentsContext(true));
    if (errors.length) throw Error(errors.join("\n"));
  }
  const facts: Fact[] = [];
  function fact(
    id: string,
    topic: RegExp,
    source: Fact["source"],
    value: string,
  ) {
    const lines = document
      .split(/\r?\n/)
      .flatMap((line, i) => (topic.test(line) ? [i + 1] : []));
    if (lines.length) facts.push({ id, source, value, lines });
  }
  fact("ci", /CI|推送|发布|部署/, "unknown", "发布步骤及部署状态未核实");
  fact("migration", /迁移/, "convention", rules["migration/append-only"].fix);
  for (const { slug, kind } of services) {
    const names = tools.filter((t) => t.service === slug).map((t) => t.name);
    fact(
      "service:" + slug,
      new RegExp("\\b" + slug + "\\b"),
      "configuration",
      kind + (names.length === 1 && names[0] === "echo" ? " (echo only)" : ""),
    );
  }
  for (const [id, rule] of Object.entries(rules)) {
    if (document.includes("`" + id + "`"))
      fact(
        "rule:" + id,
        new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        "convention",
        rule.fix,
      );
  }
  return { document, facts: facts.sort((a, b) => a.id.localeCompare(b.id)) };
}
async function prompts(validate: boolean) {
  const { buildCatalog } = await import("../catalog");
  const { catalog } = await import("../../catalog/index");
  const { scope } = await import("../../gateway/mcp/scope");
  const { protocol, modern, directTools } =
    await import("../../gateway/mcp/protocol");
  const { searchServices } = await import("../../gateway/codemode/index");
  const { keywords } = await import("../../shared/tool-keywords");
  const { getHubPromptSnapshot, lintAllPrompts } =
    await import("../prompt-lint");
  if (
    validate &&
    !isDeepStrictEqual(JSON.parse(JSON.stringify(buildCatalog())), {
      tools,
      meta,
    })
  )
    throw Error(
      "catalog/tools.json 或 catalog/meta.json 与候选树不一致，请运行 npm run catalog",
    );
  const hub = getHubPromptSnapshot();
  const access = scope();
  const warnings: string[] = [];
  if (validate) {
    const errors = lintAllPrompts({ meta, catalogTools: tools, hub, warnings });
    if (errors.length) throw Error(errors.join("\n"));
  }
  const groups = catalog.map((entry) => {
    const wire = protocol(entry, modern);
    const { instructions } = wire.control("server/discover", access) as {
      instructions?: string;
    };
    const { tools: listed } = wire.control("tools/list", access) as {
      tools: PromptTool[];
    };
    const direct = directTools(entry, access);
    if (listed.length !== direct.length)
      throw Error("tools/list " + entry.slug);
    return {
      slug: entry.slug,
      instructions,
      tools: listed.map((tool, i) => {
        const { def, owner } = direct[i]!;
        const { id, service, ...expected } = def;
        if (!isDeepStrictEqual(tool, expected)) throw Error("tools/list " + id);
        return { ...tool, id, companion: owner.slug !== entry.slug };
      }),
    };
  });
  return {
    warnings,
    groups,
    root: {
      instructions: hub.instructions,
      tools: hub.tools.map((t) => ({ ...t, id: "hub." + t.name })),
      scope: access.map,
      services: Object.fromEntries(searchServices),
    },
    keywords,
    contracts: tools.map(({ id, annotations }) => ({ id, annotations })),
  };
}
export async function projectTree(flags: string[], validate: boolean) {
  return {
    agents: flags.includes("agents") ? agents(validate) : undefined,
    prompts: flags.includes("copy") ? await prompts(validate) : undefined,
  };
}
if (import.meta.main) {
  try {
    console.log(
      JSON.stringify(
        await projectTree(
          process.argv.slice(2),
          !process.argv.includes("base"),
        ),
      ),
    );
  } catch (e) {
    console.error(
      "review/input-mismatch",
      e instanceof Error ? e.message : "检查候选树",
    );
    process.exitCode = 1;
  }
}
