import { Icon } from "./icons";
import {
  cards,
  entries,
  title,
  posterFile,
  type AssetUrl,
} from "../content/portal";
import type { ServiceSlug } from "../../shared/services";
export function Poster({
  slug,
  url,
  priority,
}: {
  slug: ServiceSlug | "hub";
  url: AssetUrl;
  priority?: boolean;
}) {
  if (slug === "hub")
    return (
      <div class="poster poster-hub">
        <img
          width="420"
          height="260"
          src={url("/files/plug.svg")}
          fetchpriority={priority ? "high" : undefined}
          alt="黑猫和黄色插头"
        />
      </div>
    );
  const image = cards[slug];
  const entry = entries[image.order];
  if (!entry) throw Error("Missing service card");
  return (
    <div class={"poster poster" + image.order}>
      <img
        width="420"
        height={image.height}
        src={url("/" + posterFile(slug))}
        fetchpriority={priority ? "high" : undefined}
        alt={title(entry)}
      />
    </div>
  );
}
export function StatusBadge() {
  return (
    <span class="tag status" role="status">
      待测
    </span>
  );
}
export function CloseButton() {
  return (
    <button class="icon close" type="button" aria-label="关闭">
      <Icon id="x" />
    </button>
  );
}
export function Address({ value }: { value: string }) {
  return (
    <div class="addr">
      <code>{value}</code>
      <button class="icon copy" aria-label="复制">
        <Icon id="copy" />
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
