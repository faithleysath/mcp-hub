import {
  covers,
  cards,
  title,
  type PortalEntry,
  type AssetUrl,
} from "../../content/portal";
import { toolTitles } from "../../content/tool-titles.zh-CN";
import { keywords } from "../../../shared/tool-keywords";
import type { Listing } from "../../content/portal-contracts";
import { Companion } from "./detail";
import { ToolIconDefs } from "../icons";
import { SearchBar, Poster, StatusBadge } from "../components";
import { Icon } from "../icons";
type Group = { entry: PortalEntry; tools: Listing[]; companions: Listing[] };
export function Servers({
  groups,
  platform,
  url,
}: {
  groups: Group[];
  platform: Listing[];
  url: AssetUrl;
}) {
  const columns = Array.from({ length: 3 }, () => ({
    height: 0,
    items: [] as Group[],
  }));
  for (const group of groups) {
    const column = columns.reduce((a, b) => (a.height <= b.height ? a : b));
    column.items.push(group);
    column.height +=
      group.entry.slug === "hub" ? 260 : cards[group.entry.slug].height;
  }
  const searchTerms = (slug: string, t: Listing) => {
    const id = slug + "." + t.name;
    return [id, t.title, toolTitles[id], keywords[id]].join(" ");
  };
  return (
    <div class="wrap inner">
      <template id="platform-tools">
        <ToolIconDefs />
        <div class="companions">
          <Companion tools={platform} source="platform" url={url} />
        </div>
      </template>
      {covers.map((k) => (
        <template id={"cover-" + k}>
          <div class={"poster poster-" + k}>
            <img src={url("/files/" + k + ".svg")} alt="" />
          </div>
        </template>
      ))}
      <div class="bar">
        <h1>
          服务目录
          <span class="aster" aria-hidden="true">
            ✳
          </span>
        </h1>
        <SearchBar hint="搜服务或工具" />
      </div>
      <div id="wall">
        {columns.map(({ items }) => (
          <div class="column">
            {items.map(({ entry: e, tools, companions }) => (
              <a
                class="tile"
                href={"/servers/" + e.slug}
                data-slug={e.slug}
                data-search={[
                  ...e.tags,
                  e.slug === "hub" ? "安灯 日志" : "",
                  ...tools.map((t) => searchTerms(e.slug, t)),
                  ...companions.map((t) => searchTerms("files", t)),
                ].join(" ")}
              >
                <Poster slug={e.slug} url={url} />
                <div class="caption">
                  <div class="row">
                    <h2>{title(e)}</h2>
                    {e.slug === "hub" ? null : <StatusBadge />}
                    <Icon id="up" n={24} />
                  </div>
                  <p>
                    {e.slug === "hub"
                      ? e.summary
                      : (cards[e.slug].description ?? e.summary)}
                  </p>
                  <strong>
                    {tools.length} 个工具
                    {e.slug === "hub" ? (
                      <code class="endpoint">/mcp</code>
                    ) : companions.length ? (
                      <small>含 {companions.length} 个文件工具</small>
                    ) : null}
                  </strong>
                </div>
              </a>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
