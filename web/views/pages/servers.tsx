import { cards, title, type Tool, type AssetUrl } from "../../content/portal";
import { toolTitles, toolDescriptions } from "../../content/tool-titles.zh-CN";
import { keywords } from "../../../shared/tool-keywords";
import type { Entry } from "../../../catalog";
import { SearchBar, Poster, StatusBadge } from "../components";
import { Icon } from "../icons";
type Group = { entry: Entry; tools: Tool[] };
export function Servers({ groups, url }: { groups: Group[]; url: AssetUrl }) {
  const columns = Array.from({ length: 3 }, () => ({
    height: 0,
    items: [] as Group[],
  }));
  for (const group of groups) {
    const column = columns.reduce((a, b) => (a.height <= b.height ? a : b));
    column.items.push(group);
    column.height += cards[group.entry.slug].height;
  }
  const searchTerms = (t: Tool) =>
    (t.service === "tomato-novel" || t.service === "files"
      ? [t.id, t.title, toolTitles[t.id], keywords[t.id]]
      : [
          t.id,
          t.title,
          toolTitles[t.id],
          toolDescriptions[t.id],
          keywords[t.id],
          t.description,
        ]
    ).join(" ");
  return (
    <div class="wrap inner">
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
            {items.map(({ entry: e, tools }) => (
              <a
                class="tile"
                href={"/servers/" + e.slug}
                data-slug={e.slug}
                data-search={[...e.tags, ...tools.map(searchTerms)].join(" ")}
              >
                <Poster slug={e.slug} url={url} />
                <div class="caption">
                  <div class="row">
                    <h2>{title(e)}</h2>
                    <StatusBadge />
                    <Icon id="up" n={24} />
                  </div>
                  <p>{cards[e.slug].description}</p>
                  <strong>{tools.length} 个工具 </strong>
                </div>
              </a>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
