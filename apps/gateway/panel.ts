import { nav, footer } from "../../shared/nav";
export const panel = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>治理台 · MCP Hub</title><link rel="icon" href="/cat.svg"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/admin.css"><script type="module" src="/admin.js"></script></head>
<body>${nav("admin")}<main class="wrap inner admin"><div class="bar"><h1>管理台</h1><span class="tag">Access · 管理员</span></div><div id="tabs" class="tabs"></div><section id="view" aria-live="polite"></section></main>${footer}</body></html>`;
