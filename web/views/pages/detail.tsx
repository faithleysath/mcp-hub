import {
  cards,
  metrics,
  title,
  type Tool,
  type AssetUrl,
} from "../../content/portal";
import {
  toolTitles,
  portalToolDescription,
  toolDescriptionLang,
} from "../../content/tool-titles.zh-CN";
import { keywords } from "../../../shared/tool-keywords";
import { appAccounts } from "../../../shared/app-accounts";
import { meta, type Entry } from "../../../catalog";
import { Icon, ToolIconDefs, ToolIconUse } from "../icons";
import {
  SearchBar,
  Poster,
  StatusBadge,
  CloseButton,
  ConnectBox,
} from "../components";
function ToolRow({ tool: t }: { tool: Tool }) {
  const { readOnlyHint: read, destructiveHint: risk } = t.annotations;
  const brief = portalToolDescription(t);
  return (
    <details
      class="tool"
      id={t.name}
      data-search={[t.title, toolTitles[t.id], keywords[t.id], brief].join(" ")}
    >
      <summary class="tool-title">
        <code>{t.name}</code>
        <span class="zh">{toolTitles[t.id]}</span>
        <span class={risk ? "mode risk" : "mode"}>
          <ToolIconUse id={risk ? "risk" : read ? "eye" : "pen"} />
          {read ? "只读" : "写入"}
        </span>
        <ToolIconUse id="plus" />
      </summary>
      <div class="params">
        {risk ? <span class="danger-note">可能破坏数据</span> : null}
        <p class="brief" lang={toolDescriptionLang(brief)}>
          {brief}
        </p>
      </div>
    </details>
  );
}
export function Detail({
  entry: e,
  tools,
  url,
}: {
  entry: Entry;
  tools: Tool[];
  url: AssetUrl;
}) {
  const appMeta = appAccounts[e.slug as keyof typeof appAccounts];
  return (
    <div class="wrap inner">
      <a class="crumb row" href="/servers">
        <Icon id="back" n={18} /> 服务目录
      </a>
      <section class="detail" data-slug={e.slug}>
        <aside>
          <Poster slug={e.slug} url={url} priority />
          <div class="row spread">
            <h1>{title(e)}</h1>
            <StatusBadge />
          </div>
          <div class="topics">
            {e.tags.map((tag) => (
              <span>{tag}</span>
            ))}
          </div>
          <p>{cards[e.slug].description}</p>
          {appMeta ? (
            <div class="row entry">
              <button
                class="primary"
                id="connect"
                type="button"
                aria-haspopup="dialog"
              >
                <Icon id="plug" />
                接入服务
              </button>
              <button
                id="open-account"
                class="login"
                type="button"
                aria-haspopup="dialog"
                aria-controls="manage"
              >
                <Icon id="person" n={18} />
                管理应用账号
              </button>
            </div>
          ) : (
            <div class="row">
              <button class="primary" id="connect">
                <Icon id="plug" />
                接入服务
              </button>
            </div>
          )}
          <p class="warn" hidden></p>
          <div class="notes">
            <details class="fold" id="instructions">
              <summary>
                MCP 说明 <code>instructions</code>
                <Icon id="plus" n={18} />
              </summary>
              <div
                class="instructions"
                lang={toolDescriptionLang(meta[e.slug].instructions ?? "")}
              >
                {meta[e.slug].instructions
                  ?.split(/(\b[a-z]+(?:_[a-z]+)+\b)/g)
                  .map((token) =>
                    token.includes("_") ? <code>{token}</code> : token,
                  )}
              </div>
            </details>
            <details class="fold" id="limits">
              <summary>
                使用限制
                <Icon id="plus" n={18} />
              </summary>
              <ul>
                {metrics[e.slug].map((item) => (
                  <li>{item}</li>
                ))}
              </ul>
            </details>
          </div>
        </aside>
        <div class="library">
          <div class="bar">
            <h2>
              工具目录{" "}
              <small aria-label={tools.length + " 个工具"}>
                {tools.length}
              </small>
            </h2>
            <SearchBar hint="按名称或用途查找" />
          </div>
          <div id="toolrows" data-contracts={url("/" + e.slug + ".json")}>
            <ToolIconDefs />
            <noscript>
              <a href={url("/" + e.slug + ".json")}>查看原始契约</a>
            </noscript>
            {tools.map((t) => (
              <ToolRow tool={t} />
            ))}
          </div>
        </div>
      </section>
      <dialog id="setup" aria-label={"接入" + title(e)}>
        <div class="row spread">
          <h2>接入{title(e)}</h2>
          <CloseButton />
        </div>
        <ConnectBox slug={e.slug} />
      </dialog>
      {appMeta ? (
        <dialog
          id="manage"
          aria-labelledby="manage-title"
          aria-describedby="app-name"
          data-slug={e.slug}
          data-cat-url={url("/cat.svg")}
        >
          <div class="row spread">
            <div class="row">
              <h2 id="manage-title" tabindex="-1">
                管理应用账号
              </h2>
              <span class="tag" id="app-name">
                {appMeta.appName}
              </span>
            </div>
            <CloseButton />
          </div>
          <div id="message" role="alert" hidden>
            <span></span>
            <button id="retry" class="plain" type="button">
              重试
            </button>
          </div>
          <div id="account-view"></div>
        </dialog>
      ) : null}
    </div>
  );
}
