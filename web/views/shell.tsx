import { Icon } from "./icons";
import type { AssetUrl } from "../content/portal";
const github = "https://github.com/faithleysath/mcp-hub";
function SessionAvatar() {
  return (
    <div class="row account">
      <svg
        id="avatar"
        hidden
        width="34"
        height="34"
        viewBox="0 0 40 40"
        aria-label="个人头像"
        role="img"
      >
        <circle cx="20" cy="20" r="20" fill="#ffcf20" />
        <g transform="translate(20 21) rotate(-10)" fill="#fffbed">
          <ellipse rx="6" ry="9" cx="-7" />
          <ellipse rx="6" ry="9" cx="7" />
          <g fill="#191a18">
            <ellipse rx="3" ry="5.6" cx="-9" />
            <ellipse rx="3" ry="5.6" cx="5" />
          </g>
        </g>
      </svg>
      <button id="auth" class="plain" hidden>
        登录
      </button>
    </div>
  );
}
function Nav({ active }: { active: string }) {
  return (
    <nav>
      {[
        ["index", "首页"],
        ["servers", "服务目录"],
        active === "account" ? ["account", "我的空间"] : ["github", "GitHub ↗"],
      ].map(([id, label]) => (
        <a
          href={id === "github" ? github : id === "index" ? "/" : "/" + id}
          aria-current={id === active ? "page" : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
export function Header({ active, url }: { active: string; url: AssetUrl }) {
  return (
    <header>
      <div class="wrap row spread">
        <a class="brand" href="/">
          <img width="278" height="210" src={url("/cat.svg")} alt="" />
          isok<span>.</span>
        </a>
        <Nav active={active} />
        {active === "account" ? (
          <SessionAvatar />
        ) : (
          <a href="/account" class="login">
            <Icon id="person" n={18} />
            我的空间
          </a>
        )}
      </div>
    </header>
  );
}
function BloomTemplate() {
  return (
    <template id="bloom">
      <svg
        viewBox="0 0 112 88"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        class="art"
      >
        <g transform="translate(53 45)">
          <g class="bloom">
            <ellipse
              transform="rotate(12)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(57)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(102)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(147)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(192)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(237)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(282)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
            <ellipse
              transform="rotate(327)"
              rx="11.5"
              ry="17"
              cy="-21"
              fill="#ff5935"
            />
          </g>
          <circle r="17" fill="#ffcf22" />
          <g fill="#191a18" transform="rotate(-12)">
            <ellipse cx="-5" cy="-4" rx="1.9" ry="3.5" />
            <ellipse cx="5" cy="-4" rx="1.9" ry="3.5" />
            <path
              d="M-7 3Q-1 13 8 3"
              stroke="#191a18"
              fill="none"
              stroke-width="2.4"
            />
          </g>
        </g>
        <g transform="translate(93 20)" fill="#294de4" class="star">
          <path d="M0 -11Q1 -1 8 0Q1 1 0 11Q-1 1-8 0Q-1-1 0-11" />
        </g>
        <g transform="translate(13 63) scale(.7)">
          <path d="M0 -11Q1 -1 8 0Q1 1 0 11Q-1 1-8 0Q-1-1 0-11" />
        </g>
      </svg>
    </template>
  );
}
export function Footer() {
  return (
    <>
      <BloomTemplate />
      <footer>
        <div class="wrap row spread">
          <span>© isok.dev</span>
          <a href="/servers">服务目录</a>
          <a href={github}>GitHub 源码 · AGPL-3.0-or-later</a>
        </div>
      </footer>
    </>
  );
}
