import { readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { manifests } from "./catalog";
import { diagnostic, type Diagnostic, type RuleId } from "./rules";
import { services } from "../shared/services";
import { keywords } from "../shared/tool-keywords";
import { toolTitles } from "../web/content/tool-titles.zh-CN";
import { toolPolicy, type ServiceManifest, type ToolDef } from "../shared/mcp";
import { adapters } from "../gateway/adapters";
import { appAccountProviders } from "../gateway/adapters/app-accounts";
import tools from "../catalog/tools.json";
import metadata from "../catalog/meta.json";

export function effectValid(
  t: ToolDef,
  allowReplay = t.annotations && toolPolicy(t.annotations).allowReplay,
) {
  if (!t.effect || !t.annotations) return false;
  const { write, openWorld } = t.effect;
  return (
    typeof openWorld === "boolean" &&
    (!write ||
      (!allowReplay &&
        typeof write.destructive === "boolean" &&
        typeof write.idempotent === "boolean" &&
        ["caller", "caller_and_precondition"].includes(write.confirmation))) &&
    isDeepStrictEqual(t.annotations, {
      readOnlyHint: !write,
      destructiveHint: write?.destructive ?? false,
      idempotentHint: write?.idempotent ?? true,
      openWorldHint: openWorld,
    })
  );
}
export function inventory() {
  return {
    slugs: services.map((s) => s.slug) as string[],
    accounts: services
      .filter((s) => "account" in s)
      .map((s) => s.slug) as string[],
    providers: Object.entries(appAccountProviders).map(
      ([key, p]) => [key, p.slug] as [string, string],
    ),
    directories: readdirSync("servers", { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name),
    registry: manifests as Record<string, ServiceManifest>,
    adapters: Object.keys(adapters),
    placeholders: Object.entries(adapters)
      .filter(([, a]) => a.placeholder)
      .map(([key, a]) => [key, a.placeholder] as const),
    meta: Object.keys(metadata),
    ids: tools.map((t) => t.id),
    snapshot: tools,
    keywords: Object.keys(keywords),
    keywordEntries: Object.entries(keywords),
    toolTitles: Object.entries(toolTitles),
  };
}
export function coverage(data = inventory()) {
  const issues: Diagnostic[] = [];
  const report = (rule: RuleId, path: string, key: string, reason: string) =>
    issues.push(
      diagnostic(
        rule,
        path,
        "#/" + (/^[\w.-]+$/.test(key) ? key : "invalid"),
        reason,
      ),
    );
  function compare(
    path: string,
    want: string[],
    have: string[],
    rule: RuleId = "catalog/coverage",
  ) {
    for (const key of new Set([...want, ...have])) {
      if (!have.includes(key)) report(rule, path, key, "缺少键");
      else if (!want.includes(key)) report(rule, path, key, "孤儿键");
      else if (have.indexOf(key) !== have.lastIndexOf(key))
        report(rule, path, key, "重复键");
    }
  }
  const { slugs, providers } = data;
  compare("servers", slugs, data.directories);
  compare("service-manifests.ts", slugs, Object.keys(data.registry));
  compare("gateway/adapters/index.ts", slugs, data.adapters);
  compare("catalog/meta.json", slugs, data.meta);
  const accountPath = "gateway/adapters/app-accounts.ts";
  compare(
    accountPath,
    data.accounts,
    providers.map(([key]) => key),
    "account/coverage",
  );
  for (const [key, slug] of providers)
    if (key !== slug)
      report("account/coverage", accountPath, key, "provider slug 错位");
  for (const t of data.snapshot)
    if (t.id !== t.service + "." + t.name)
      report(
        "catalog/coverage",
        "catalog/tools.json",
        t.id,
        "工具 ID 与所属服务或短名不一致",
      );
  const platform = ["hub", "inspect_calls", "report_andon"];
  const seen = new Set(["oauth", "call", "raw", "api", ...platform]);
  const ids: string[] = [];
  for (const slug of slugs) {
    const normalized = slug.replaceAll("-", "_");
    if (seen.has(normalized))
      report(
        "catalog/reserved-name",
        "shared/services.ts",
        slug,
        "保留或冲突的服务名",
      );
    seen.add(normalized);
    const m = data.registry[slug];
    if (!m) continue;
    const path = `servers/${slug}/manifest.ts`;
    if (m.slug !== slug || !m.tools.length)
      report("catalog/coverage", path, slug, "清单错位或空工具表");
    const placeholder = data.placeholders.find(([key]) => key === slug);
    if (
      placeholder
        ? placeholder[1] !== slug ||
          m.tools.length !== 1 ||
          m.tools[0]?.name !== "echo"
        : m.tools.some((t) => t.name === "echo")
    )
      report(
        "catalog/coverage",
        "gateway/adapters/index.ts",
        slug,
        "占位适配器与服务工具不匹配",
      );
    const names = new Set(platform);
    for (const t of m.tools) {
      const id = slug + "." + t.name;
      ids.push(id);
      const key = t.name.replaceAll("-", "_");
      if (names.has(key))
        report("catalog/reserved-name", path, id, "工具名归一化冲突");
      names.add(key);
      if (t.name === "echo" && m.tools.length !== 1)
        report("catalog/coverage", path, id, "残留占位工具");
      const stored = data.snapshot.find((row) => row.id === id);
      if (stored && !isDeepStrictEqual(stored.annotations, t.annotations))
        report(
          "tool/effect",
          "catalog/tools.json",
          id,
          "快照 hints 与声明不一致，运行 npm run catalog",
        );
      if (!effectValid(t))
        report("tool/effect", path, id, "副作用、重放或注解不一致");
    }
  }
  compare("catalog/tools.json", ids, data.ids);
  compare("shared/tool-keywords.ts", ids, data.keywords);
  for (const [key, value] of data.keywordEntries)
    if (!value?.trim())
      report(
        "catalog/coverage",
        "shared/tool-keywords.ts",
        key,
        "关键词为空",
      );
  compare(
    "web/content/tool-titles.zh-CN.ts",
    ids,
    data.toolTitles.map(([key]) => key),
  );
  for (const [key, value] of data.toolTitles)
    if (!value?.trim())
      report(
        "catalog/coverage",
        "web/content/tool-titles.zh-CN.ts",
        key,
        "标题为空",
      );
  return issues;
}
