export function account() {
  return `<div class="garden-title">
        <h1>
          接线花园<svg viewBox="0 0 60 54" aria-hidden="true">
            <path
              fill="none"
              stroke="currentColor"
              stroke-width="7"
              stroke-linecap="round"
              d="M6 26 11 5M25 32 43 12 M35 49 55 44"
            />
          </svg>
        </h1>
        <p id="summary" role="status">正在读取花园…</p>
        <div id="note" hidden><span role="status"></span></div>
      </div>
      <div class="scene">
        <svg
          id="garden"
          role="group"
          aria-label="黑猫的接线花园"
          stroke-linecap="round"
          stroke-linejoin="round"
        ></svg>
        <div id="pages" hidden>
          <button id="prev" aria-label="上一片花圃">←</button><span></span
          ><button id="next" aria-label="下一片花圃">→</button>
        </div>
      </div>
      <div class="garden-actions">
        <button id="retry" hidden class="primary">重新加载</button>
        <button id="seed" hidden class="primary" title="开启 10 分钟单次 OAuth 配对窗口">
          <svg
            viewBox="0 0 28 28"
            width="24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
          >
            <path d="M14 23Q16 14 10 11M14 19Q14 13 20 9M5 24Q14 21 23 24" />
            <path
              d="M12 15Q3 16 2 7Q11 6 12 15M16 13Q15 4 26 3Q25 13 16 13"
              fill="currentColor"
              stroke-width="1"
            />
          </svg>
          <span>种一朵新花</span>
        </button>
        <button id="signIn" class="primary" hidden>
          <svg viewBox="0 0 24 24" width="21" fill="currentColor" aria-hidden="true">
            <path
              d="M12 .6A11.7 11.7 0 0 0 8.3 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.7-1.3-1.7-1.1-.8.1-.8.1-.8 1.2.1 1.8 1.3 1.8 1.3 1 1.8 2.7 1.3 3.4 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.4-1.3-5.4-5.8 0-1.3.5-2.4 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11 11 0 0 1 6 0c2.3-1.5 3.2-1.2 3.2-1.2.7 1.7.3 2.9.2 3.2.8.8 1.2 1.9 1.2 3.2 0 4.5-2.8 5.5-5.4 5.8.4.4.8 1.1.8 2.2v3.2c0 .3.2.7.8.6A11.7 11.7 0 0 0 12 .6"
            /></svg
          >使用 GitHub 登录
        </button>
        <section id="pair" aria-label="配对窗口" hidden>
          <div class="pairRow">
            <strong>等待配对 <time id="clock" role="timer">10:00</time></strong>
            <div class="pair-address">
              <code id="url">https://mcp.isok.dev/mcp</code
              ><button class="icon" id="copy" aria-label="复制接入地址" title="复制接入地址">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  stroke="currentColor"
                  fill="none"
                  stroke-width="1.9"
                  stroke-linecap="round"
                  aria-hidden="true"
                >
                  <path
                    d="M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2ZM16 5V4q0-2-2-2H5Q3 2 3 4v11q0 2 2 2"
                  />
                </svg>
              </button>
            </div>
            <button class="plain" id="stop">提前收起</button>
          </div>

        </section>
      </div>
    <dialog aria-labelledby="detailTitle" id="card">
      <div class="card-paper">
      <button id="close" class="icon" aria-label="关闭">
        <svg
          width="21"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="M5 5l14 14M19 5 5 19" />
        </svg>
      </button>
      <div class="row">
        <svg id="sample" viewBox="-90 -90 180 180" width="55" aria-hidden="true"></svg>
        <h2 id="detailTitle"></h2>
      </div>
      <div id="info">
        <dl>
          <dt>首次授权</dt>
          <dd id="first"></dd>
          <dt>最近活跃</dt>
          <dd id="recent"></dd>
          <dt>当前状态</dt>
          <dd id="status"></dd>
        </dl>
        <button class="cut" id="cut">
          <svg
            width="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <circle cx="6" cy="6" r="3.1" />
            <circle cx="6" cy="18" r="3.1" />
            <path d="M8 8l13 13M8 16L21 3" /></svg
          >剪断接线 · 撤销授权
        </button>
      </div>
      <div id="confirm" hidden>
        <h3>确定撤销授权？</h3>
        <p>剪断后，这个客户端的所有授权都会失效，需要重新授权才能接入。</p>
        <div class="row">
          <button class="soft" id="cancel">保留</button><button class="danger" id="revoke">确认剪断</button>
        </div>
      </div>

    </div></dialog>

    <template id="head"
      ><svg>
        <g transform="translate(0 0)">
          <path
            d="M-94 -28 Q-100 -96 -91 -101 Q-86 -107 -40 -68 Q-13 -75 32 -68 Q75 -105 81 -102 Q89 -101 93 -33 C126 52 71 82 -4 82 C-85 82 -119 42 -94 -28Z"
            fill="#191a18"
            stroke="none"
            stroke-width="3"
          />
          <path
            d="M-70 19 L-130 7 M-67 29 L-137 34 M-69 38 L-118 58 M65 21 L123 8 M70 31 L137 37 M70 39 L119 60"
            fill="none"
            stroke="#191a18"
            stroke-width="3.6"
          />
          <g transform="translate(-45 0) rotate(-6) scale(1)">
            <g class="eye">
              <ellipse cx="0" cy="0" rx="29" ry="34" fill="#fffbed" stroke="none" stroke-width="3" />
              <g class="pupil">
                <ellipse cx="0" cy="0" rx="13" ry="27" fill="#191a18" stroke="none" stroke-width="3" />
                <ellipse cx="-5" cy="-12" rx="3.5" ry="3.5" fill="#fffbed" stroke="none" stroke-width="3" />
              </g>
            </g>
            <path class="smile" d="M-21 5Q0-16 20 4" stroke="#fffbed" stroke-width="6" fill="none" />
          </g>
          <g transform="translate(33 0) rotate(-6) scale(1)">
            <g class="eye">
              <ellipse cx="0" cy="0" rx="29" ry="34" fill="#fffbed" stroke="none" stroke-width="3" />
              <g class="pupil">
                <ellipse cx="0" cy="0" rx="13" ry="27" fill="#191a18" stroke="none" stroke-width="3" />
                <ellipse cx="-5" cy="-12" rx="3.5" ry="3.5" fill="#fffbed" stroke="none" stroke-width="3" />
              </g>
            </g>
            <path class="smile" d="M-21 5Q0-16 20 4" stroke="#fffbed" stroke-width="6" fill="none" />
          </g>
          <path
            d="M-69 19L-93 14 M-70 29L-102 32 M-68 38L-90 47 M64 21L103 13 M66 31L115 36 M66 39L98 54"
            fill="none"
            stroke="#fffbed"
            stroke-width="2.7"
          />
          <path d="M-16 29 Q-9 26 2 29 L-7 37Z" fill="#ff91b9" stroke="none" stroke-width="3" />
          <path
            d="M-7 37 Q-17 53 -27 41 M-7 37 Q1 54 13 41"
            fill="none"
            stroke="#fffbed"
            stroke-width="3.5"
          />
        </g></svg
    ></template>`;
}
