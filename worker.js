import { available, ask, battle } from "./relay.js";
import { authenticate, handleApiRequest, handlePublicRequest, createContext } from "./src/api/routes.js";
import { resolveCredentials } from "./src/application/credentials.js";
import { ProviderNotConfiguredError } from "./src/domain/errors.js";

const PAGE = String.raw`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orqis Relay</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;max-width:720px;margin:auto;padding:16px}textarea,#pw{font:inherit;width:100%;box-sizing:border-box;padding:10px}button,select{font:inherit;min-height:44px;padding:0 16px}label{display:inline-block;min-height:36px;margin-right:16px}.a,.a p{white-space:pre-wrap}.a{border-top:1px solid #8886;padding:12px 0}</style>
<h1>Orqis Relay</h1><input type="password" id="pw" aria-label="App password" placeholder="App password"><button id="load">Connect</button>
<fieldset><legend>Models</legend><div id="models">Connect to see your models</div></fieldset>
<p><label><input type="radio" name="mode" value="chat" checked> Just chat (first ticked model)</label><label><input type="radio" name="mode" value="battle" id="bt" disabled> Battle</label><br><small id="why">Battle needs two ticked models.</small></p>
<p id="ef" hidden><label>Effort <select id="effort"><option>low</option><option selected>medium</option><option>high</option></select></label></p>
<div id="log" aria-live="polite"></div><textarea id="q" rows="3" aria-label="Message"></textarea><button id="send">Send</button>
<script>
const $=i=>document.getElementById(i),chat=[];let models=[];
const ticked=()=>[...document.querySelectorAll('#models input:checked')].map(x=>x.value);
const el=(tag,text,parent)=>{const e=document.createElement(tag);e.textContent=text;parent.append(e);return e};
const api=async(path,body)=>{const r=await fetch(path,{method:body?'POST':'GET',headers:{'x-app-password':$('pw').value},body:body&&JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(d.error);return d};
function sync(){const ids=ticked(),n=ids.length;$('bt').disabled=n<2;if(n<2)document.querySelector('[value=chat]').checked=true;$('why').textContent=n<2?'Battle needs two ticked models.':'Battle uses about '+(n>2?2*n-1:5)+' calls instead of 1.';$('ef').hidden=!models.some(m=>ids.includes(m.id)&&m.effort)}
$('load').onclick=async()=>{try{models=await api('/api/models');$('models').textContent=models.length?'':'No API keys set';for(const m of models){const l=el('label','',$('models')),c=document.createElement('input');c.type='checkbox';c.value=m.id;c.onchange=sync;l.append(c,' '+m.name)}sync()}catch(e){$('models').textContent=e.message}};
$('send').onclick=async()=>{const q=$('q').value.trim();if(!q)return;const mode=document.querySelector('[name=mode]:checked').value;el('div','You: '+q,$('log')).className='a';const out=el('div',mode==='battle'?'Models are arguing. This can take a minute.':'Thinking',$('log'));out.className='a';$('send').disabled=true;chat.push({role:'user',content:q});
try{const d=await api('/api/chat',{messages:chat.slice(-5),ids:ticked(),mode,effort:$('effort').value});chat.push({role:'assistant',content:d.answer});out.textContent=d.answer;$('q').value='';
if(mode==='battle'){el('p',(d.battled?'Battle ran. Judge: '+d.judge+'. ':'Battle did not complete. ')+d.calls+' calls. '+d.failed.join('; '),out);const det=el('details','',out);el('summary','Show the argument',det);for(const x of d.log)el('p',x.model+', '+x.round+':\n'+x.text,det)}}
catch(e){chat.pop();out.textContent=e.message}$('send').disabled=false};
</script>`;

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/") {
      // Built React app when deployed with static assets; baseline page in tests/local use.
      if (env.ASSETS) return env.ASSETS.fetch(new Request(new URL("/index.html", req.url), { headers: req.headers }));
      return new Response(PAGE, { headers: { "content-type": "text/html;charset=utf-8" } });
    }
    const publicRes = await handlePublicRequest(req, env);
    if (publicRes) return publicRes;
    const principal = await authenticate(req, env);
    if (!env.APP_PASSWORD || !principal)
      return Response.json({ error: "Wrong password, or APP_PASSWORD is not set" }, { status: 401 });
    const apiRes = await handleApiRequest(req, env, principal);
    if (apiRes) return apiRes;
    // BYOK: every request resolves only this principal's credentials.
    const credentials = await resolveCredentials({ principal, vault: createContext(env).vault });
    const usable = available(credentials);
    if (pathname === "/api/models") return Response.json(usable.map(({ id, name, effort }) => ({ id, name, effort })));
    if (pathname !== "/api/chat" || req.method !== "POST") return new Response(null, { status: 404 });
    // Strict BYOK: reject before any egress. A global Worker provider secret is
    // never a substitute for this user's own key.
    if (!Object.keys(credentials).length) return Response.json(new ProviderNotConfiguredError().toPublic(), { status: 400 });
    try {
      const { messages, ids, mode, effort } = await req.json();
      const chosen = usable.filter((m) => ids.includes(m.id));
      if (!chosen.length) throw new Error("Choose a configured free model");
      if (mode !== "battle") return Response.json({ answer: await ask(chosen[0], messages, effort, credentials) });
      if (chosen.length < 2) throw new Error("Battle needs two or more models");
      return Response.json(await battle(chosen, messages, effort, credentials));
    } catch (e) {
      return Response.json({ error: e.message }, { status: 502 });
    }
  },
};
