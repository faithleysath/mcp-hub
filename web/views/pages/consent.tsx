import { ConsentArt } from "../consent-art";
import { Document } from "../document";
import type { AssetUrl } from "../../content/portal";
export function Consent({ url }: { url: AssetUrl }) {
  return (
    <Document
      title="确认连接 · 接线花园"
      url={url}
      bodyClass="consent-page"
      consent
    >
      <main class="permission" data-state="ready" data-nonce="{{nonce}}">
        <ConsentArt />
        <section id="fallback">
          <p>授权页需要加载脚本才能继续。如果长时间没有响应，请返回后重试。</p>
          <a class="primary" href="/account">
            返回我的空间
          </a>
        </section>
        <section id="invalid" hidden>
          <h1>无法连接</h1>
          <p>连接信息不匹配或没有访问权限，请从应用重新连接。</p>
          <a class="primary" href="/account">
            返回我的空间
          </a>
        </section>
        <section
          id="approve"
          hidden
          class="request"
          aria-labelledby="request-title"
        >
          <h1 id="request-title">
            <span class="client-name">
              <bdi id="client" data-value="{{app}}"></bdi>
              <svg
                class="rays"
                viewBox="0 0 58 53"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-linecap="round"
                stroke-width="7"
              >
                <path d="M5 25L10 5M23 32L42 11M35 48L54 43" />
              </svg>
            </span>
            <span class="ask">
              请求接入你的
              <span class="name">
                接线花园
                <svg viewBox="0 0 146 14" aria-hidden="true">
                  <path
                    d="M1 11Q64-5 140 5Q148 7 141 8Q78 5 3 14Z"
                    fill="currentColor"
                  />
                </svg>
              </span>
            </span>
          </h1>
          <div class="plate">
            <i></i>
            <i></i>
            <i></i>
            <i></i>
            <dl>
              <div>
                <dt>
                  <svg viewBox="0 0 24 24">
                    <path d="M20 4v7q0 4-4 4H4m5-6-6 6 6 6" />
                  </svg>
                  回调地址
                </dt>
                <dd>
                  <code dir="ltr" id="host" data-value="{{host}}"></code>
                </dd>
              </div>
              <div>
                <dt>
                  <svg viewBox="0 0 24 24">
                    <rect x="3" y="3" width="7" height="7" rx="2" />
                    <rect x="14" y="14" width="7" height="7" rx="2" />
                    <rect x="3" y="14" width="7" height="7" rx="2" />
                    <path d="M17.5 2v9M13 6.5h9" />
                  </svg>
                  接入范围
                </dt>
                <dd>
                  <span id="scope" data-value="{{resource}}"></span>
                </dd>
              </div>
              <div>
                <dt>
                  <svg viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="9.2" />
                    <path d="M12 6.5v6l4 2.5" />
                  </svg>
                  授权时长
                </dt>
                <dd id="duration">
                  <span data-value="{{prefix}}"></span>
                  <code id="amount" data-value="{{amount}}"></code>{" "}
                  <span id="unit" data-value="{{unit}}"></span>
                </dd>
              </div>
            </dl>
          </div>
          <div class="actions">
            <button type="button" value="deny">
              拒绝
            </button>
            <button type="button" value="allow">
              <svg
                class="plug"
                viewBox="0 0 26 26"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                stroke-linejoin="round"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <g transform="rotate(36 13 13)">
                  <path d="M9 8V2M17 8V2M5 8h16M6 8v4a7 7 0 0 0 14 0V8M13 19v5" />
                </g>
              </svg>
              <svg class="pulse" viewBox="0 0 48 24" aria-hidden="true">
                <path d="M2 12H14L18 6 24 21 30 3 34 12H46" />
              </svg>
              <span>允许连接</span>
            </button>
          </div>
          <div id="decision" role="status" aria-live="polite"></div>
        </section>
        <section id="failed" hidden>
          <h1>这次没有接上</h1>
          <div class="plate">
            <i></i>
            <i></i>
            <i></i>
            <i></i>
            <p role="alert"></p>
          </div>
          <a class="primary" href="/account">
            返回我的空间
          </a>
        </section>
      </main>
    </Document>
  );
}
