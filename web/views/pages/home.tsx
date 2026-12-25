import { Address, CloseButton, ConnectBox } from "../components";
import { entries, title, type AssetUrl } from "../../content/portal";
import { Icon } from "../icons";
import { toolCount } from "../../../catalog";
export function Home({ url }: { url: AssetUrl }) {
  return (
    <>
      <div class="wrap">
        <section class="hero">
          <div class="headline">
            <div class="live">
              <i></i>
              {entries.length} 个服务<em>/</em>
              {toolCount} 个工具
            </div>
            <h1>
              MCP Hub
              <svg viewBox="0 0 60 54" aria-hidden="true">
                <path
                  fill="none"
                  stroke="currentColor"
                  stroke-width="7"
                  stroke-linecap="round"
                  d="M6 26 11 5M25 32 43 12 M35 49 55 44"
                />
              </svg>
            </h1>
            <h2>一个入口，接通日常。</h2>
          </div>
          <div class="garden">
            <img
              fetchpriority="high"
              width="724"
              height="531"
              src={url("/garden.svg")}
              alt="黑猫拖着插头尾巴，跳过视频、阅读和音乐三朵花。"
            />
            {entries.slice(0, 3).map((e, i) => (
              <a
                class={"flower f" + i}
                data-count={e.tools.length}
                aria-label={"查看" + title(e)}
                data-label={title(e)}
                href={"/servers/" + e.slug}
              />
            ))}
          </div>
          <div class="intro">
            <p>
              视频、小说、音乐、临时文件和 AI 工具。
              <br />
              复制地址，在客户端授权即可。
            </p>
            <Address value="https://mcp.isok.dev/mcp" />
            <div class="actions row">
              <a href="/servers" class="primary">
                查看服务 <Icon id="arrow" n={22} />
              </a>
              <button id="guide" class="plain">
                如何接入 <Icon id="down" n={17} />
              </button>
            </div>
          </div>
        </section>
      </div>
      <dialog id="help" aria-label="如何接入">
        <div class="row spread">
          <h2>如何接入</h2>
          <CloseButton />
        </div>
        <p>
          聚合入口可调用所有已开启的工具，包括文件写入、删除、分享和 AI
          处理。仅向可信客户端授权。
        </p>
        <ConnectBox />
      </dialog>
    </>
  );
}
