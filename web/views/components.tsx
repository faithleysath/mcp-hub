import { Icon, ToolIconUse } from "./icons";
import {
  cards,
  entries,
  title,
  posterFile,
  type ParameterSchema,
  type AssetUrl,
} from "../content/portal";
import type { ServiceSlug } from "../../shared/services";
import type { SafeHtml } from "#jsx/jsx-runtime";
export function Poster({
  slug,
  url,
  priority,
}: {
  slug: ServiceSlug;
  url: AssetUrl;
  priority?: boolean;
}) {
  const image = cards[slug];
  return (
    <div class={"poster poster" + image.order}>
      <img
        width="420"
        height={image.height}
        src={url("/" + posterFile(slug))}
        fetchpriority={priority ? "high" : undefined}
        alt={title(entries[image.order])}
      />
    </div>
  );
}
export function AuthBadge() {
  return <span class="tag status">需认证</span>;
}
export function CloseButton() {
  return (
    <button class="icon close" type="button" aria-label="关闭">
      <Icon id="x" />
    </button>
  );
}
export function Address({ value, tool }: { value: string; tool?: boolean }) {
  return (
    <div class="addr">
      <code>{value}</code>
      <button class="icon copy" aria-label="复制">
        {tool ? <ToolIconUse id="copy" /> : <Icon id="copy" />}
      </button>
    </div>
  );
}
export function SearchBar({ hint }: { hint: string }) {
  return (
    <search class="search">
      <Icon id="search" />
      <input
        type="search"
        aria-label={hint}
        placeholder={hint}
        aria-keyshortcuts="/"
      />
      <button
        class="clear-search icon"
        type="button"
        aria-label="清空搜索"
        hidden
      >
        <Icon id="x" n={16} />
      </button>
    </search>
  );
}
export function ConnectBox({ slug = "hub" }: { slug?: ServiceSlug | "hub" }) {
  return (
    <section class="connect" data-slug={slug}>
      <div class="row spread">
        <small>Streamable HTTP</small>
      </div>
      <div class="addr address">
        <code></code>
      </div>
      <div class="clients"></div>
      <div class="command">
        <div>
          <code></code>
        </div>
      </div>
      <a href="/account">首次注册请到我的空间开启 10 分钟配对窗口 ↗</a>
    </section>
  );
}
export function Parameters({
  schema,
  prefix = "",
}: {
  schema: ParameterSchema;
  prefix?: string;
}): SafeHtml {
  const rows = Object.entries(schema.properties ?? {}).map(([key, p]) => {
    const info = [
      p.description,
      p.enum?.join(" / "),
      p.default !== undefined ? "默认 " + JSON.stringify(p.default) : "",
      p.minimum !== undefined && p.minimum !== Number.MIN_SAFE_INTEGER
        ? "最小 " + p.minimum
        : "",
      p.maximum !== undefined && p.maximum !== Number.MAX_SAFE_INTEGER
        ? "最大 " + p.maximum
        : "",
      p.maxLength ? "最长 " + p.maxLength + " 字" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    function types(v: ParameterSchema): string[] {
      return v.anyOf ? v.anyOf.flatMap(types) : [v.type ?? "见定义"];
    }
    const type = [...new Set(types(p))].join(" / ");
    return (
      <>
        <tr>
          <th scope="row">
            <code>
              {prefix ? (
                <span class="prefix">
                  {prefix}
                  <wbr />
                </span>
              ) : null}
              {key.split(/(?<=_)/).map((part, i) => (
                <>
                  {i ? <wbr /> : null}
                  {part}
                </>
              ))}
            </code>
          </th>
          <td>
            <span class="type">{type}</span>{" "}
            {schema.required?.includes(key) ? (
              <span class="required">必填</span>
            ) : null}
          </td>
          <td>{info || "—"}</td>
        </tr>
        {p.properties ? (
          <Parameters schema={p} prefix={prefix + key + "."} />
        ) : null}
      </>
    );
  });
  if (prefix) return <>{rows}</>;
  return rows.length ? (
    <table>
      <thead>
        <tr>
          <th>参数</th>
          <th>类型</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>{rows}</tbody>
    </table>
  ) : (
    <>无需参数</>
  );
}
