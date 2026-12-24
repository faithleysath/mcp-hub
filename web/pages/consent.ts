export const consent = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>确认连接 · 接线花园</title><link rel="icon" href="/cat.svg"><link rel="stylesheet" href="/style.css"><script type="module" src="/consent.js"></script></head>
<body><main class="permission">
<a href="/" class="row"><img src="/cat.svg" alt="" width="62" height="48">接线花园</a>
<section class="panel" data-nonce="{{nonce}}">
<div id="invalid" hidden><h1>无法连接</h1><p>连接信息不匹配，或当前账号无权使用。请核对应用和回调地址，再从应用重新连接。</p><a href="/account">查看我的空间</a></div>
<div id="approve" hidden><h1>允许应用使用工具？</h1>
<dl><dt>当前账号</dt><dd>@<bdi data-value="{{account}}"></bdi></dd>
<dt>应用名称（由应用填写）</dt><dd><bdi data-value="{{app}}"></bdi></dd>
<dt>授权后返回</dt><dd><strong data-value="{{host}}"></strong></dd>
<dt>连接端点</dt><dd><code data-value="{{resource}}"></code></dd></dl>
<p class="cost"><span data-value="{{duration}}"></span></p>
<p>授权范围取决于连接端点。聚合入口可写入、删除和分享私人文件，并调用 AI 处理文本、图片、音频与视频。</p><p>请核对返回域名，只允许你信任的应用连接。可随时在「我的空间」撤销授权。</p>
<div class="row"><button value="deny">拒绝</button><button class="primary" value="allow">允许连接</button></div>
<div id="decision" role="status"></div><p role="alert"></p></div></section></main></body></html>`;
