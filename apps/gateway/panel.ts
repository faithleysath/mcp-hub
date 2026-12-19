export const panel = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>运营概览 · MCP Hub</title><style>
*{box-sizing:border-box}body{max-width:1100px;margin:5vh auto;padding:0 20px;background:#f6f7fa;font:15px system-ui;color:#1e1e24}header,article,li{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}button{color:inherit;background:white;padding:12px 18px;border:1px solid #ccd1dc;border-radius:9px;cursor:pointer}button[aria-pressed=true]{color:white;background:#35376e}section{flex:1;min-width:195px;background:white;border:1px solid #dedfe5;border-radius:16px;padding:20px;margin:8px 0}strong{display:block;font-size:32px;font-variant-numeric:tabular-nums}h2{font-size:17px;margin:0 0 18px}li{padding:8px 0;border-top:1px solid #eee}ul{padding:0}#bars{height:185px;display:flex;align-items:end;gap:4px}i{flex:1;display:flex;flex-direction:column-reverse;background:#eee}b{display:block}article{align-items:stretch}small{color:#555}#span{display:flex;justify-content:space-between}details{margin-top:15px}summary{cursor:pointer} @media(max-width:680px){section{min-width:42%;padding:14px}.lists section{min-width:100%}}
</style><header><h1>运营概览</h1><nav><button value="1">24h</button> <button value="7">7d</button> <button value="30">30d</button></nav></header><p role="status"></p><main hidden><article id="stats"></article><section><h2>调用趋势　<span style="color:#5555b8">■ 成功</span>　<span style="color:#be3043">■ 错误（含工具错误和超时）</span>　<span style="color:#995400">■ IP 限速</span>　<span style="color:#6749a8">■ 后端繁忙</span></h2><div id="bars"></div><small id="span"></small><details><summary>查看每个时段的明细（UTC）</summary><ul id="detail"></ul></details></section><article class="lists"></article></main>
<script>
const $=s=>document.querySelector(s)
function node(p,t,v=''){const el=document.createElement(t);el.textContent=v;p.append(el);return el}
async function load(d){
 const buttons=document.querySelectorAll('button')
 buttons.forEach(b=>{b.disabled=true;b.setAttribute('aria-pressed',String(+b.value===d))})
 $('main').hidden=true;$('[role=status]').textContent='正在查询…'
 try{
 const r=await fetch('/api/admin/metrics?days='+d)
 if(!r.ok)throw Error()
 const rows=await r.json()
 const times=new Map,services=new Map,tools=new Map,outcomes=new Map
 const add=(m,k,n)=>m.set(k,(m.get(k)||0)+n)
 const step=d===1?3600000:86400000, now=Math.floor(Date.now()/step)*step
 for(let i=d===1?24:d;i>=0;i--)times.set(now-i*step,{ok:0,error:0,busy:0,rate_limited:0})
 let total=0
 for(const row of rows){
 const n=Number(row.calls),t=Date.parse(row.bucket.replace(' ','T')+(/Z$/.test(row.bucket)?'':'Z'))
 total+=n;add(services,row.slug,n);if(row.tool)add(tools,row.tool,n);add(outcomes,row.outcome,n)
 const group=row.group ?? row.outcome
 if(times.has(t))times.get(t)[group]+=n
 }
 for(const key of ['#stats','.lists','#detail','#bars','#span'])$(key).replaceChildren()
 for(const [label,val] of [['总请求',total],['成功',outcomes.get('ok')],['协议/服务错误',outcomes.get('error')],['工具错误',outcomes.get('tool_error')],['超时',outcomes.get('timeout')],['后端繁忙',outcomes.get('busy')],['IP 限速',outcomes.get('rate_limited')]])node(node($('#stats'),'section',label),'strong',(val||0).toLocaleString())
 for(const [label,items] of [['MCP 分布',services],['工具排行',tools]]){const box=node($('.lists'),'section');node(box,'h2',label);const ul=node(box,'ul');if(!items.size)node(ul,'li','暂无调用');for(const [k,v] of [...items].sort((a,b)=>b[1]-a[1]))node(node(ul,'li',k),'span',v.toLocaleString())}
 const peak=Math.max(1,...[...times.values()].map(v=>v.ok+v.busy+v.error+v.rate_limited))
 const fmt=t=>new Date(t).toISOString().slice(5,d===1?16:10).replace('T',' ')
 for(const [time,v] of times){const bar=node($('#bars'),'i');bar.style.height='100%';bar.title=fmt(time)+' · 成功 '+v.ok+' / 错误 '+v.error+' / 后端繁忙 '+v.busy+' / IP 限速 '+v.rate_limited;node($('#detail'),'li',bar.title)
 for(const [key,color] of [['ok','#5555b8'],['error','#be3043'],['busy','#6749a8'],['rate_limited','#e99524']])node(bar,'b').style.cssText='background:'+color+';height:'+100*v[key]/peak+'%'}
 node($('#span'),'span',fmt([...times.keys()][0]));node($('#span'),'span',fmt(now))
 $('main').hidden=false;$('[role=status]').textContent=total?'Workers Analytics Engine · UTC · 数据可能有延迟':'该时段暂无数据'
 }catch{$('[role=status]').textContent='查询失败，请确认登录状态后重试。'}finally{buttons.forEach(b=>b.disabled=false)}
}
document.querySelectorAll('button').forEach(b=>b.onclick=()=>load(+b.value));load(1)
</script></html>`;
