export const consent = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="theme-color" content="#fbf9ef" />
    <meta
      name="viewport"
      content="width=device-width,initial-scale=1,viewport-fit=cover"
    />
    <title>确认连接 · 接线花园</title>
    <link rel="icon" href="/cat.svg" />
    <link rel="stylesheet" href="/style.css" />
    <script type="module" src="/consent.js"></script>
  </head>
  <body class="consent-page">
    <main class="permission" data-state="ready" data-nonce="{{nonce}}">
      <svg
        class="consent-art"
        viewBox="0 0 640 540"
        fill="none"
        aria-hidden="true"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <defs>
          <path id="star" d="M0-24Q3-3 18 0Q3 4 0 24Q-3 4-18 0Q-3-3 0-24" />
          <path id="blade" d="M0 0C-32-13-45-68-7-119C34-91 42-27 0 0Z" />
          <path
            id="line"
            d="M0 0Q7-29-3-85"
            stroke="currentColor"
            stroke-width="3.5"
          />
          <g id="leaf">
            <use href="#blade" />
            <use href="#line" />
          </g>
          <path
            id="lead"
            d="M159 444C40 487 7 353 63 342C122 328 116 458 54 415C15 388 51 502 176 487C281 473 428 524 422 437C417 361 308 409 316 352Q318 329 349 316"
          />
          <path
            id="feed"
            d="M467 256C547 214 578 304 543 315C496 332 538 217 484 164"
          />
          <g id="eye">
            <ellipse rx="33" ry="42" fill="#fffbeb" />
            <g class="iris">
              <ellipse cx="11" cy="-4" rx="17" ry="32" fill="currentColor" />
              <ellipse cx="7" cy="-19" rx="4.6" ry="5.6" fill="#fffbeb" />
            </g>
          </g>
          <g id="bell">
            <circle
              r="18"
              fill="#ffce1b"
              stroke="currentColor"
              stroke-width="3"
            />
            <path
              d="M-18-2Q1-7 18-2M1-4V6"
              stroke="currentColor"
              stroke-width="3"
            />
            <circle cx="1" cy="7" r="4" fill="currentColor" />
          </g>
        </defs>
        <!-- The garden floor and the far bank -->
        <g stroke="currentColor" stroke-width="3.7">
          <path
            d="M19 470Q73 465 131 469M109 477Q236 479 319 475M327 473Q427 470 478 473M459 469Q552 466 617 470M46 495H92M239 511Q280 512 311 510M449 485L505 484M558 479H592"
          />
          <path
            d="M495 468C522 391 551 354 584 366Q601 370 603 386M479 468Q454 433 440 429M104 467L116 440"
          />
        </g>
        <g fill="#3d9655">
          <use
            href="#leaf"
            transform="translate(509 435) rotate(-28) scale(.79)"
          />
          <use
            href="#leaf"
            transform="translate(521 469) rotate(36) scale(.98)"
          />
          <use
            href="#leaf"
            transform="translate(86 469) rotate(-48) scale(.64)"
          />
        </g>
        <g fill="#aad873">
          <use
            href="#leaf"
            transform="translate(83 468) rotate(16) scale(.59)"
          />
          <use
            href="#leaf"
            transform="translate(482 469) rotate(-19) scale(.62)"
          />
          <use
            href="#leaf"
            transform="translate(541 469) rotate(68) scale(.58)"
          />
        </g>
        <g transform="translate(468 460) rotate(-25)">
          <path d="M0 0Q-6-44 6-66" stroke="currentColor" stroke-width="4" />
          <g transform="translate(6 -67)" fill="#ff92b8">
            <ellipse cy="-13" rx="10" ry="15" />
            <ellipse cy="-13" rx="10" ry="15" transform="rotate(72)" />
            <ellipse cy="-13" rx="10" ry="15" transform="rotate(144)" />
            <ellipse cy="-13" rx="10" ry="15" transform="rotate(216)" />
            <ellipse cy="-13" rx="10" ry="15" transform="rotate(288)" />
            <circle r="10" fill="#ffcf22" />
          </g>
        </g>
        <path
          d="M597 387Q605 377 611 383L615 391Q608 403 599 402Z"
          fill="#294de4"
          stroke="currentColor"
          stroke-width="3"
        />
        <path
          d="M603 401L606 408M611 397L615 404"
          stroke="currentColor"
          stroke-width="3.3"
        />
        <use href="#lead" stroke="currentColor" stroke-width="14" />
        <use href="#lead" class="charge" stroke-width="7" pathLength="100" />
        <!-- Curled hind leg, bib and collar -->
        <path
          d="M144 286C171 278 239 287 263 301C277 351 299 413 278 463Q250 482 168 469C77 482 91 403 113 367Q140 323 144 286"
          fill="currentColor"
        />
        <path
          d="M140 399Q162 370 183 401M160 461Q169 438 157 423M223 380Q218 419 224 441M264 384Q253 410 267 439"
          stroke="#fffbeb"
          stroke-width="3.4"
        />
        <path
          d="M173 457Q154 428 184 363L218 380L221 445C247 446 246 474 229 476L170 476Q155 471 173 457M236 453L253 384L269 392L283 441C314 436 318 471 300 471L242 472Z"
          fill="currentColor"
        />
        <path
          d="M218 443Q223 439 230 443M227 456Q218 460 222 476M214 456Q205 461 210 476M301 454Q294 457 296 469M286 455Q280 459 282 470M258 384L267 437M153 468Q153 452 166 452M141 469Q139 461 145 455"
          stroke="#fffbeb"
          stroke-width="3.4"
        />
        <path
          d="M125 294Q213 345 269 307L272 327Q207 366 122 311Z"
          fill="#ff5734"
        />
        <use href="#bell" transform="translate(219 344) rotate(-10)" />
        <!-- A very interested garden keeper -->
        <g transform="translate(198 229) rotate(8)">
          <path
            fill="currentColor"
            d="M-116-41C-116-60-112-108-105-127Q-102-136-94-131Q-79-122-48-90Q-5-101 39-87C62-105 94-130 101-125Q109-123 115-45C155 47 99 103-1 101C-96 103-157 63-116-41Z"
          />
          <g fill="#ff946f">
            <path d="M-104-70L-99-109L-76-85Z" />
            <path d="M70-85L94-107L99-74Z" />
          </g>
          <g class="eyes">
            <use href="#eye" transform="translate(-40 -3) rotate(-8)" />
            <use href="#eye" transform="translate(49 -7) rotate(-5)" />
          </g>
          <g stroke="#fffbeb" stroke-width="5" class="smiles">
            <path d="M-68 0Q-48-31-18-8M25-8Q46-35 73-9" />
          </g>
          <path d="M-3 33Q5 30 18 32L8 42Z" fill="#ff95b9" />
          <path
            d="M8 41Q-2 59-17 46M8 41Q21 59 32 44"
            stroke="#fffbeb"
            stroke-width="4.5"
          />
          <path
            d="M-75 24L-163 14M-73 35L-171 46M-70 45L-143 73M87 14L156-8M89 27L157 16M86 38L129 45"
            stroke="currentColor"
            stroke-width="4"
          />
          <path
            d="M-75 24L-136 17M-73 35L-134 42M-70 45L-115 62M87 14L132 0M89 27L136 19M86 38L126 45"
            stroke="#fffbeb"
            stroke-width="3.3"
          />
        </g>
        <!-- A budding cable: socket, stem and two pairs of leaves -->
        <use href="#feed" stroke="currentColor" stroke-width="10" />
        <use
          href="#feed"
          class="charge stem"
          stroke-width="5"
          pathLength="100"
        />
        <use
          href="#leaf"
          fill="#39965b"
          transform="translate(510 221) rotate(-62) scale(.88 .92)"
        />
        <use
          href="#leaf"
          fill="#a9d96b"
          transform="translate(513 224) rotate(56) scale(.9 1.04)"
        />
        <g transform="translate(480 161) rotate(-14)">
          <g class="petals">
            <path
              d="M-59-78C-76-130-34-140-15-104C-1-153 57-137 51-88C66-121 101-91 72-54L-3 1Z"
              fill="#ed3e21"
            />
            <path d="M-51-42Q-42-125 2-92Q38-120 55-60L18-10Z" fill="#ffb618" />
            <g stroke="currentColor" stroke-width="4">
              <path d="M-1-52L-20-94M0-52L4-107M2-52L30-95" />
              <g fill="currentColor">
                <circle cx="-20" cy="-96" r="5" />
                <circle cx="4" cy="-108" r="5" />
                <circle cx="30" cy="-97" r="5" />
              </g>
            </g>
            <path
              d="M3 0C-47-1-81-38-84-85C-86-117-43-101-23-70C-26-108 10-99 20-69C49-101 87-100 82-74C77-28 43 2 3 0Z"
              fill="#ff5935"
            />
            <path
              d="M-68-74Q-59-48-46-43M-49-70L-44-62"
              stroke="#ffb2a2"
              stroke-width="5"
            />
            <path
              d="M-36-7Q-19-8-8 0Q-18-12-17-23Q1-17 7-5Q15-16 37-16Q25-2 11 5L3 13Z"
              fill="#33894f"
            />
          </g>
        </g>
        <g
          transform="translate(448 265) rotate(-26)"
          stroke="currentColor"
          stroke-width="5"
        >
          <rect
            x="17"
            y="-10"
            width="18"
            height="20"
            rx="4"
            fill="currentColor"
          />
          <path d="M-10-23H10Q23-23 23-10V11Q23 22 10 22H-10Z" fill="#ffcc21" />
          <rect
            x="-15"
            y="-26"
            width="10"
            height="52"
            rx="4"
            fill="currentColor"
          />
          <path d="M6-9V9" stroke-width="3.5" />
        </g>
        <g class="joining">
          <path
            d="M216 369Q291 353 320 318C334 294 364 311 349 344C333 382 295 403 232 410Z"
            fill="currentColor"
          />
          <path
            d="M264 407Q309 402 340 361"
            stroke="#fffbeb"
            stroke-width="3.2"
          />
          <path
            d="M316 351Q315 328 350 311"
            stroke="currentColor"
            stroke-width="13"
          />
          <g transform="translate(361 307) rotate(-26)" stroke="currentColor">
            <path d="M18-13L46-13M18 13H46" stroke-width="8.5" />
            <rect
              x="-39"
              y="-13"
              width="20"
              height="25"
              rx="5"
              fill="currentColor"
            />
            <path
              d="M-11-27H21V27H-11Q-29 26-29 9V-10Q-29-26-11-27"
              fill="#294de4"
              stroke-width="5"
            />
            <rect
              x="15"
              y="-30"
              width="10"
              height="60"
              rx="4"
              fill="currentColor"
              stroke-width="3"
            />
            <path d="M-16-9V8M-6-9V8M4-9V8" stroke="#fffbeb" stroke-width="3" />
          </g>
          <path
            d="M295 350Q300 327 324 325C335 325 344 327 352 335C368 349 337 371 324 368Z"
            fill="currentColor"
          />
          <path
            d="M320 327Q351 321 357 341M341 329Q331 330 329 339M351 335Q341 338 339 346"
            stroke="#fffbeb"
            stroke-width="3"
          />
        </g>
        <g class="signal" stroke="#294de4" stroke-width="5.5">
          <path d="M386 246L369 230M404 237L400 212M421 239L429 223" />
        </g>
        <g class="power">
          <use
            href="#star"
            fill="#ffca12"
            transform="translate(430 282) scale(1.1)"
          />
          <use
            href="#star"
            fill="#294de4"
            transform="translate(448 313) scale(.66)"
          />
        </g>
        <g fill="currentColor">
          <use href="#star" transform="translate(343 136) scale(.84)" />
          <use href="#star" transform="translate(359 117) scale(.36)" />
          <use href="#star" transform="translate(34 295) scale(.57)" />
          <use href="#star" transform="translate(596 287) scale(.7)" />
        </g>
        <g fill="#294de4">
          <use href="#star" transform="translate(51 181) scale(.9)" />
          <use href="#star" transform="translate(576 71) scale(.62)" />
          <circle cx="364" cy="181" r="4" />
          <circle cx="180" cy="78" r="5.4" />
        </g>
        <g fill="#ffcb15">
          <use href="#star" transform="translate(368 72) scale(.88)" />
          <circle cx="70" cy="86" r="6" />
          <circle cx="455" cy="362" r="5" />
          <circle cx="606" cy="217" r="5.5" />
        </g>
        <circle cx="62" cy="318" r="5" fill="#ff8cb5" />
        <g transform="translate(277 66) rotate(13)">
          <path
            d="M-6 5C-21 25-104 27-82-2C-68-20-44 17-78 22C-100 24-106 6-122 0"
            stroke="currentColor"
            stroke-width="2.5"
            stroke-dasharray="3 7"
          />
          <path d="M0 1C-40-35-44 5-24 3C-30 27-4 21 0 1Z" fill="#ff5835" />
          <path d="M0 2C27-46 47-9 25-3C43 15 14 26 0 2" fill="#ff91b9" />
          <path
            d="M-10-14L-2-6L1 9M-2-6L2-17"
            stroke="currentColor"
            stroke-width="3.5"
          />
        </g>
      </svg>
      <section id="invalid" hidden><h1>无法连接</h1><p>连接信息不匹配或没有访问权限，请从应用重新连接。</p><a href="/account">查看我的空间</a></section>
      <section id="approve" hidden class="request" aria-labelledby="request-title">
        <h1 id="request-title">
          <span class="client-name"
            ><bdi id="client" data-value="{{app}}"></bdi
            ><svg
              class="rays"
              viewBox="0 0 58 53"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-width="7"
            >
              <path d="M5 25L10 5M23 32L42 11M35 48L54 43" /></svg
          ></span>
          <span class="ask"
            >请求接入你的<span class="name"
              >接线花园<svg viewBox="0 0 146 14" aria-hidden="true">
                <path
                  d="M1 11Q64-5 140 5Q148 7 141 8Q78 5 3 14Z"
                  fill="currentColor"
                /></svg></span
          ></span>
        </h1>
        <div class="plate">
          <i></i><i></i><i></i><i></i>
          <dl>
            <div>
              <dt>
                <svg viewBox="0 0 24 24">
                  <path d="M20 4v7q0 4-4 4H4m5-6-6 6 6 6" /></svg
                >回调地址
              </dt>
              <dd><code dir="ltr" id="host" data-value="{{host}}"></code></dd>
            </div>
            <div>
              <dt>
                <svg viewBox="0 0 24 24">
                  <rect x="3" y="3" width="7" height="7" rx="2" />
                  <rect x="14" y="14" width="7" height="7" rx="2" />
                  <rect x="3" y="14" width="7" height="7" rx="2" />
                  <path d="M17.5 2v9M13 6.5h9" /></svg
                >接入范围
              </dt>
              <dd><span id="scope" data-value="{{resource}}"></span></dd>
            </div>
            <div>
              <dt>
                <svg viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="9.2" />
                  <path d="M12 6.5v6l4 2.5" /></svg
                >授权时长
              </dt>
              <dd id="duration">
                <span data-value="{{prefix}}"></span><code id="amount" data-value="{{amount}}"></code> <span id="unit" data-value="{{unit}}"></span>
              </dd>
            </div>
          </dl>
        </div>
        <div class="actions">
          <button type="button" value="deny">拒绝</button>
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
        <p role="alert"></p>
      </section>
    </main>
  </body>
</html>`;
