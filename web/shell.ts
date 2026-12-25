const icons: Record<string, string> = {
  arrow: "M3 12h18m-7-7 7 7-7 7",
  up: "M5 19 19 5M6 5h13v13",
  back: "M21 12H3m7-7-7 7 7 7",
  copy: "M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2ZM16 5V4q0-2-2-2H5Q3 2 3 4v11q0 2 2 2",
  x: "M5 5l14 14M19 5 5 19",
  plus: "M4 12h16M12 4v16",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0zm-2 5 6 6",
  person: "M16 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0M4 21a8 7 0 0 1 16 0",
  plug: "M5 8h14v3a7 7 0 0 1-14 0zM9 8V2m6 6V2m-3 16v4",
  down: "M5 9l7 7 7-7",
};
export const I = (id: string, n = 20) =>
  `<svg aria-hidden="true" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[id]}"/></svg>`;

const session = `<div class="row account">
          <svg id="avatar" hidden width="34" height="34" viewBox="0 0 40 40" aria-label="个人头像" role="img">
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
          <button id="auth" class="plain" hidden>登录</button>
        </div>`;
const github = "https://github.com/faithleysath/mcp-hub";
export const nav = (active: string) =>
  `<header><div class="wrap row spread"><a class="brand" href="/"><img width="278" height="210" src="/cat.svg" alt="">isok<span>.</span></a><nav>${[
    ["index", "首页"],
    ["servers", "服务目录"],
    active === "account" ? ["account", "我的空间"] : ["github", "GitHub ↗"],
  ]
    .map(
      ([id, label]) =>
        `<a href="${id === "github" ? github : id === "index" ? "/" : "/" + id}" ${id === active ? 'aria-current="page"' : ""}>${label}</a>`,
    )
    .join(
      "",
    )}</nav>${active === "account" ? session : `<a href="/account" class="login">${I("person", 18)}我的空间</a>`}</div></header>`;
export const footer = `<template id="bloom"><svg viewBox="0 0 112 88" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="art" > <g transform="translate(53 45)"> <g class="bloom"> <ellipse transform="rotate(12)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(57)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(102)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(147)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(192)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(237)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(282)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> <ellipse transform="rotate(327)" rx="11.5" ry="17" cy="-21" fill="#ff5935" /> </g> <circle r="17" fill="#ffcf22" /> <g fill="#191a18" transform="rotate(-12)"> <ellipse cx="-5" cy="-4" rx="1.9" ry="3.5" /> <ellipse cx="5" cy="-4" rx="1.9" ry="3.5" /> <path d="M-7 3Q-1 13 8 3" stroke="#191a18" fill="none" stroke-width="2.4" /> </g> </g> <g transform="translate(93 20)" fill="#294de4" class="star"> <path d="M0 -11Q1 -1 8 0Q1 1 0 11Q-1 1-8 0Q-1-1 0-11" /> </g> <g transform="translate(13 63) scale(.7)"> <path d="M0 -11Q1 -1 8 0Q1 1 0 11Q-1 1-8 0Q-1-1 0-11" /> </g></svg></template><footer><div class="wrap row spread"><span>© isok.dev</span><a href="/servers">服务目录</a><a href="${github}">GitHub 源码 · AGPL-3.0-or-later</a></div></footer>`;
