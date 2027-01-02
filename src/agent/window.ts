// The window for the person: what the connected AI is doing, questions to allow or refuse, and the button that ends a
// recording. It is a page of its own in the same browser. It has no address, so nothing that the AI can call reaches it.
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Approval } from './approvals';

export interface WindowState { client: string; site: string | null; doing: string; conditions: string[]; approvals: Pick<Approval, 'id' | 'kind' | 'what' | 'because' | 'why'>[]; recording: { name: string; steps: number } | null; log: { at: string; what: string }[] }
export interface WindowDeps { state(): WindowState; decide(id: string, allow: boolean): void; done(): void; normal(): void }

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vortex - connected AI</title><style>
:root{color-scheme:light dark;--bg:#f5f6fa;--card:#fff;--ink:#1b2033;--soft:#5d6480;--line:#dfe2ec;--main:#4f46e5;--warn:#b45309;--warnbg:#fff7e6}
@media(prefers-color-scheme:dark){:root{--bg:#14161f;--card:#1e2130;--ink:#e9ebf5;--soft:#a3a9c2;--line:#31364a;--main:#8b85ff;--warn:#fbbf24;--warnbg:#2b2414}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,Segoe UI,sans-serif}main{max-width:640px;margin:0 auto;padding:20px}
h1{font-size:19px;margin:0 0 2px}h2{font-size:15px;margin:0 0 6px}p{margin:0 0 8px}.soft{color:var(--soft);font-size:14px}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin-top:14px;overflow-wrap:anywhere}
.ask{background:var(--warnbg);border:2px solid var(--warn)}.ask .what{font-size:17px;font-weight:600}.row{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
button{font:inherit;font-weight:600;min-height:44px;padding:8px 18px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}button.main{background:var(--main);border-color:var(--main);color:#fff}
button:focus-visible{outline:3px solid var(--main);outline-offset:2px}ol{list-style:none;margin:0;padding:0;max-height:300px;overflow:auto}li{padding:5px 0;border-top:1px solid var(--line);font-size:14px}li:first-child{border:0}li time{color:var(--soft);margin-right:8px}
</style></head><body><main><h1 id="who">Connected AI</h1><p class="soft" id="site"></p><div id="asks" aria-live="assertive"></div><div id="rec"></div>
<section><h2>Now</h2><p id="now" aria-live="polite"></p><div id="cond"></div></section><section><h2>What the AI did</h2><ol id="log"></ol><p class="soft" id="none">Nothing yet.</p></section>
<p class="soft" style="margin-top:14px">Keep this window open. Vortex asks here before the AI pays, calls, sends, deletes or posts anything.</p></main><script>
function el(tag,text,cls){var e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e}
function btn(text,cls,f){var b=el('button',text,cls);b.type='button';b.onclick=function(){b.disabled=true;f()};return b}
var KIND={pay:'This may cost money',call:'This may start a call',message:'This may send a message',delete:'This may delete something',post:'This may publish or submit something',unknown:'Nobody can tell what this does',memory:'The AI wants to remember something'};
var last={};function fresh(k,v){var s=JSON.stringify(v);if(last[k]===s)return false;last[k]=s;return true}
window.render=function(s){
document.getElementById('who').textContent=s.client+' is connected';document.getElementById('site').textContent=s.site?'Website: '+s.site:'No website is open yet.';document.getElementById('now').textContent=s.doing;
if(fresh('asks',s.approvals)){var a=document.getElementById('asks');a.replaceChildren();s.approvals.forEach(function(q){var b=el('section','','ask');b.appendChild(el('h2',KIND[q.kind]||'Question'));b.appendChild(el('p',q.what,'what'));b.appendChild(el('p','Vortex asks because: '+q.because));if(q.why)b.appendChild(el('p','The AI says: '+q.why,'soft'));
var r=el('div','','row');r.appendChild(btn('Allow once','main',function(){__vortexDecide(q.id,true)}));r.appendChild(btn('Refuse','',function(){__vortexDecide(q.id,false)}));b.appendChild(r);a.appendChild(b)});document.title=s.approvals.length?'(!) Vortex needs your answer':'Vortex - connected AI'}
if(fresh('rec',s.recording&&s.recording.name)){var d=document.getElementById('rec');d.replaceChildren();if(s.recording){var c=el('section');c.appendChild(el('h2','Your turn: show the AI how it works'));c.appendChild(el('p','Recording "'+s.recording.name+'". Do the steps in the recorder browser that has just opened. Then press the button.'));c.appendChild(el('p','','soft')).id='count';var w=el('div','','row');w.appendChild(btn('I am done','main',function(){__vortexDone()}));c.appendChild(w);d.appendChild(c)}}
var n=document.getElementById('count');if(n&&s.recording)n.textContent=s.recording.steps+' step(s) so far.';
if(fresh('cond',s.conditions)){var k=document.getElementById('cond');k.replaceChildren();if(s.conditions.length){k.appendChild(el('p','Changed for the test: '+s.conditions.join(', ')));k.appendChild(btn('Back to normal','',function(){__vortexNormal()}))}}
if(fresh('log',s.log)){var o=document.getElementById('log');o.replaceChildren();s.log.slice().reverse().forEach(function(l){var i=el('li');i.appendChild(el('time',l.at));i.appendChild(document.createTextNode(l.what));o.appendChild(i)});document.getElementById('none').hidden=s.log.length>0}};
</script></body></html>`;

export function createWindow(d: WindowDeps) {
  let context: BrowserContext | null = null, page: Page | null = null, opening: Promise<Page> | null = null;
  const draw = () => page?.evaluate(`window.render && render(${JSON.stringify(d.state())})`).catch(() => {});
  async function open(browser: Browser): Promise<Page> {
    if (page && !page.isClosed()) return page;
    opening ??= (async () => {
      await context?.close().catch(() => {});
      context = await browser.newContext({ viewport: null });
      await context.exposeBinding('__vortexDecide', (_s, id: string, allow: boolean) => d.decide(id, allow === true));
      await context.exposeBinding('__vortexDone', () => d.done());
      await context.exposeBinding('__vortexNormal', () => d.normal());
      page = await context.newPage();
      await page.setContent(HTML);
      await draw();
      return page;
    })().finally(() => { opening = null; });
    return opening;
  }
  return { open, draw, page: () => page, /** In front of the other windows, because it has a question. */ async show(browser: Browser) { const p = await open(browser); await draw(); await p.bringToFront().catch(() => {}); } };
}
export type PersonWindow = ReturnType<typeof createWindow>;
