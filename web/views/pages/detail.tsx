import type { Listing } from "../../content/portal-contracts";
import {
  directInstructions,
  HUB_INSTRUCTIONS,
} from "../../../shared/wire-catalog";
import { codeMode } from "../../../shared/tools";
import {
  cards,
  title,
  entries,
  type PortalEntry,
  type AssetUrl,
} from "../../content/portal";
import { toolTitles } from "../../content/tool-titles.zh-CN";
import { keywords } from "../../../shared/tool-keywords";
import { meta } from "../../../catalog";
import { Icon, ToolIconDefs, ToolIconUse } from "../icons";
import {
  SearchBar,
  Poster,
  StatusBadge,
  CloseButton,
  ConnectBox,
} from "../components";
function ToolRow({ tool: t, slug }: { tool: Listing; slug: string }) {
  const id = slug + "." + t.name;
  const { readOnlyHint: read, destructiveHint: risk } = t.annotations;
  const brief = t.description;
  return (
    <details
      class="tool"
      id={t.name}
      data-search={[t.title, toolTitles[id], keywords[id], brief].join(" ")}
    >
      <summary class="tool-title">
        <code>{t.name}</code>
        <span class="zh">{toolTitles[id] ?? t.title}</span>
        <span class={risk ? "mode risk" : "mode"}>
          <ToolIconUse id={risk ? "risk" : read ? "eye" : "pen"} />
          {read ? "只读" : "写入"}
        </span>
        <ToolIconUse id="plus" />
      </summary>
      <div class="params">
        {risk ? <span class="danger-note">可能破坏数据</span> : null}
        <p class="brief" lang="zh-CN">
          {brief}
        </p>
      </div>
    </details>
  );
}
export function Companion({
  tools,
  source,
  url,
}: {
  tools: Listing[];
  source: "platform" | "files";
  url: AssetUrl;
}) {
  return (
    <details class="companion" data-contracts={url("/" + source + ".json")}>
      <summary>
        单挂伴随 · {source === "files" ? "文件工具" : "平台观测"}{" "}
        <span>({tools.length})</span>
        <Icon id="plus" n={18} />
      </summary>
      {tools.map((tool) => (
        <ToolRow slug={source} tool={tool} />
      ))}
    </details>
  );
}
export function Detail({
  entry: e,
  tools,
  companions,
  platform,
  url,
}: {
  entry: PortalEntry;
  tools: Listing[];
  companions: Listing[];
  platform: Listing[];
  url: AssetUrl;
}) {
  const appMeta = e.account;
  const hub = e.slug === "hub";
  const instructions = hub
    ? HUB_INSTRUCTIONS
    : directInstructions("inline", meta[e.slug].instructions ?? "");
  const limits = hub
    ? [
        `每次运行最多调用 ${codeMode.calls} 次，最多并行 ${codeMode.parallel} 次，限时 ${codeMode.timeoutMs / 1000} 秒。`,
        "代码在沙箱中执行，只能调用已授权的工具。写入前请确认目标和影响。",
      ]
    : cards[e.slug].metrics(e);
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
            {hub ? null : <StatusBadge />}
          </div>
          <div class="topics">
            {e.tags.map((tag) => (
              <span>{tag}</span>
            ))}
          </div>
          <p>
            {hub
              ? "一个地址接入全部服务。先查找工具，再在沙箱中组合调用。"
              : (cards[e.slug].description ?? e.summary)}
          </p>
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
              <div class="instructions" lang="zh-CN">
                {instructions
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
                {limits.map((item) => (
                  <li>{item}</li>
                ))}
              </ul>
            </details>
            {hub ? (
              <details class="fold" id="members" hidden>
                <summary>
                  已聚合服务
                  <Icon id="plus" n={18} />
                </summary>
                <div class="members">
                  内置
                  {entries.map((entry) => (
                    <a href={"/servers/" + entry.slug}>{title(entry)}</a>
                  ))}
                </div>
              </details>
            ) : null}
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
              <ToolRow tool={t} slug={e.slug} />
            ))}
            {hub ? null : (
              <div class="companions">
                {companions.length ? (
                  <Companion tools={companions} source="files" url={url} />
                ) : null}
                <Companion tools={platform} source="platform" url={url} />
              </div>
            )}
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
          <template id="scan-art">
            <svg
              aria-hidden="true"
              viewBox="0 0 180 142"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <g transform="translate(90 74) rotate(-6)">
                <rect
                  x="-49"
                  y="-50"
                  width="100"
                  height="101"
                  rx="14"
                  fill="#ffd96a"
                  stroke="#191a18"
                  stroke-width="2.5"
                />
                <rect
                  x="-52"
                  y="-54"
                  width="100"
                  height="101"
                  rx="14"
                  fill="#fffef9"
                  stroke="#191a18"
                  stroke-width="2.5"
                />
                <path
                  d="M-34-22v-13h13m27 0h14m-54 47v15h14m42 0h10v-15"
                  stroke="#294de4"
                  stroke-width="4"
                  fill="none"
                />
                <path
                  d="M-22-13l2-14 11 8q7-2 13 0l10-9 2 15Q29 14-3 15T-22-13"
                  fill="#191a18"
                />
                <g fill="#fffef9">
                  <ellipse cx="-11" cy="-5" rx="5.5" ry="7" />
                  <ellipse cx="4" cy="-5" rx="5.5" ry="7" />
                </g>
                <g fill="#191a18">
                  <ellipse cx="-10" cy="-5" rx="2.6" ry="5" />
                  <ellipse cx="5" cy="-5" rx="2.6" ry="5" />
                </g>
                <path
                  d="M-19 1l-12-3m11 6-11 2m45-5 12-3M14 4l11 2"
                  stroke="#191a18"
                  stroke-width="1.6"
                />
                <path d="M-6 2h5l-3 3z" fill="#ff91b9" />
                <path
                  d="M-61 19Q-7 15 60 21"
                  stroke="#294de4"
                  fill="none"
                  stroke-width="3.5"
                />
              </g>
              <path
                d="M140 6Q141 25 157 26Q141 27 140 46Q138 27 123 26Q138 25 140 6"
                fill="#ff5935"
              />
              <path
                d="M22 69Q23 80 32 81Q23 82 22 93Q21 82 12 81Q21 80 22 69"
                fill="#191a18"
              />
              <path
                d="M16 41l10 3M22 28l9 8m124 61 10 4m-15 4 5 8"
                stroke="#294de4"
                stroke-width="3"
                fill="none"
              />
            </svg>
          </template>
          <div class="topline">
            <h2 id="manage-title" tabindex="-1" autofocus>
              管理应用账号
            </h2>
            <span id="app-name">{appMeta.appName}</span>
            <CloseButton />
          </div>
          <div id="message" class="notice" role="alert" hidden>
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
