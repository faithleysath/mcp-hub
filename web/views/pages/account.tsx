import { WaitingGarden } from "../waiting-garden";
export function Account() {
  return (
    <>
      <h1 class="sr-only">接线花园</h1>

      <div id="stage">
        <svg
          id="garden"
          viewBox="0 0 1100 464"
          aria-busy="true"
          role="group"
          aria-label="已授权的客户端"
          stroke-linejoin="round"
          stroke-linecap="round"
        >
          <g id="scene"></g>
          <WaitingGarden interactive />
        </svg>
      </div>
      <div class="actions">
        <noscript>请启用 JavaScript 后重新加载花园。</noscript>
        <p id="summary" role="status"></p>
        <button id="retry" class="primary" hidden>
          重新加载
        </button>
        <div id="pages" hidden>
          <button id="prev" aria-label="上一页">
            ‹
          </button>
          <span></span>
          <button id="next" aria-label="下一页">
            ›
          </button>
        </div>
        <button
          class="primary"
          id="seed"
          hidden
          title="开启 10 分钟单次 OAuth 配对窗口"
        >
          <svg
            viewBox="0 0 24 24"
            width="23"
            height="23"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 21v-5C12 9 7 8 2 8q0 9 10 8Zm0-1Q11 4 22 3q0 10-10 11M7 21h10" />
          </svg>
          <span>种一朵新花</span>
        </button>
        <button class="primary" id="signIn" hidden>
          <svg
            width="22"
            height="22"
            fill="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M12 1a11 11 0 0 0-3.5 21.43c.55.1.75-.24.75-.53v-2.1c-3.06.67-3.7-1.3-3.7-1.3-.5-1.27-1.22-1.61-1.22-1.61-1-.7.08-.68.08-.68 1.1.08 1.69 1.13 1.69 1.13.98 1.69 2.58 1.2 3.2.91.1-.71.39-1.19.7-1.47-2.44-.28-5-1.22-5-5.44 0-1.2.42-2.2 1.13-2.97-.11-.28-.49-1.4.11-2.92 0 0 .93-.3 3.03 1.13a10.5 10.5 0 0 1 5.52 0c2.1-1.43 3.03-1.13 3.03-1.13.6 1.52.22 2.64.1 2.92a4.3 4.3 0 0 1 1.14 2.97c0 4.23-2.57 5.16-5.02 5.43.4.35.75 1.02.75 2.06v3.07c0 .3.2.64.76.53A11 11 0 0 0 12 1Z" />
          </svg>
          使用 GitHub 登录
        </button>
        <section id="pair" class="plate" hidden aria-label="单次配对">
          <i></i>
          <i></i>
          <i></i>
          <i></i>
          <div class="clock">
            <span id="paired-count" hidden></span>
            <b></b>
            等待配对
            <time role="timer" id="clock">
              10:00
            </time>
          </div>
          <div class="address">
            <code id="url">https://mcp.isok.dev/mcp</code>
            <button id="copy" aria-label="复制接入地址">
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                stroke="currentColor"
                stroke-width="1.8"
                fill="none"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <rect x="8" y="8" width="13" height="14" rx="2.5" />
                <path d="M5 16q-2 0-2-2V5q0-2 2-2h9q2 0 2 2" />
              </svg>
              复制
            </button>
          </div>
          <button id="stop">提前收起</button>
        </section>
      </div>
      <dialog id="card" aria-labelledby="detailTitle">
        <div class="handle"></div>
        <button id="close" aria-label="关闭花签">
          <svg
            viewBox="0 0 24 24"
            width="21"
            height="21"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          >
            <path d="M5 5l14 14M19 5 5 19" />
          </svg>
        </button>
        <div class="title">
          <svg
            id="sample"
            width="54"
            height="54"
            viewBox="-64 -64 128 128"
            aria-hidden="true"
          ></svg>
          <div>
            <h2 id="detailTitle"></h2>
            <small id="status"></small>
          </div>
        </div>
        <section id="info">
          <dl>
            <div>
              <dt>首次授权</dt>
              <dd id="first"></dd>
            </div>
            <div>
              <dt>最近使用</dt>
              <dd id="recent"></dd>
            </div>
          </dl>
          <button id="cut">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <circle cx="6" cy="6" r="3.3" />
              <circle cx="6" cy="18" r="3.3" />
              <path d="m8.5 8.5 12 12m-12-5 12-12" />
            </svg>
            剪断接线
          </button>
        </section>
        <section id="confirm" hidden>
          <p>
            撤销这个客户端的全部授权？
            <br />
            再次使用时需要重新授权。
          </p>
          <div>
            <button id="cancel">取消</button>
            <button id="revoke">确认撤销</button>
          </div>
        </section>
      </dialog>
      <div id="feedback">
        <div role="status" id="notice" hidden></div>
      </div>
    </>
  );
}
