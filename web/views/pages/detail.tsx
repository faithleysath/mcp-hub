import {
  cards,
  metrics,
  title,
  type Tool,
  type AssetUrl,
} from "../../content/portal";
import { toolTitles, toolDescriptions } from "../../content/tool-titles.zh-CN";
import { keywords } from "../../../shared/tool-keywords";
import { appAccounts } from "../../../shared/app-accounts";
import type { Entry } from "../../../catalog";
import { Icon, ToolIconDefs, ToolIconUse } from "../icons";
import {
  SearchBar,
  Poster,
  AuthBadge,
  Parameters,
  Address,
  CloseButton,
  ConnectBox,
} from "../components";
function ToolRow({ tool: t }: { tool: Tool }) {
  return (
    <details
      class="tool"
      data-search={[t.title, keywords[t.id], t.description].join(" ")}
    >
      <summary>
        <b>{t.name}</b>
        <span>{toolTitles[t.id]}</span>
        <ToolIconUse id="plus" />
      </summary>
      <div class="params">
        <p>{toolDescriptions[t.id]}</p>
        <Parameters schema={t.inputSchema} />
        <Address value={t.id} tool />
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
            <AuthBadge />
          </div>
          <div class="topics">
            {e.tags.map((tag) => (
              <span>{tag}</span>
            ))}
          </div>
          <p>{cards[e.slug].description}</p>
          {appMeta ? (
            <>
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
              <small id="hint">连接番茄账号，供此服务使用。</small>
            </>
          ) : (
            <div class="row">
              <button class="primary" id="connect">
                <Icon id="plug" />
                接入服务
              </button>
            </div>
          )}
          <p class="warn" hidden></p>
          <details class="fold">
            <summary>使用限制</summary>
            <small>{metrics[e.slug].join(" · ")}</small>
          </details>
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
          <div id="toolrows">
            <ToolIconDefs />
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
