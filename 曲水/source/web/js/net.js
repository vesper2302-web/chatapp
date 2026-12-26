/* 和主机说话：一条 WebSocket 收变化，一个接口发命令，断了自己接上。 */
import { S, apply, dropBlob, dropLocal, getBlob, meta, poke, reset } from './store.js';
import { uid, wait } from './util.js';

export const dev = (() => { try { return localStorage.dev ||= uid('v'); } catch { return uid('v'); } })();
const V = import.meta.url.match(/\/a\/([^/]+)\//)?.[1];
const fans = {};
export const hear = (t, fn) => (fans[t] ||= []).push(fn);
const tell = (t, o) => (fans[t] || []).forEach(f => f(o));

export class Oops extends Error { constructor(text, code, status) { super(text); this.code = code; this.status = status; } }

/* 命令带编号，重发也只算一次。 */
export async function call(op, args = {}, id = uid('o')) {
  let r;
  try { r = await fetch('/api/do', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, id, ...args }) }); }
  catch { throw new Oops('还没连上主机，等一下再试', 'net', 0); }
  const o = await r.json().catch(() => ({}));
  if (r.status === 401) location.href = '/pair';
  if (!r.ok) throw new Oops(o.error || '主机没有接受', o.code, r.status);
  return o;
}
export async function get(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Oops('没有取到', 'net', r.status);
  return r.json();
}

/* ---- 连接 */
let ws = null, tries = 0, timer = 0, beat = 0, heard = 0, view = null;
const link = s => { if (S.link !== s) { S.link = s; tell('link', s); } };
export function connect() {
  clearTimeout(timer);
  if (ws && ws.readyState < 2) return;
  const w = ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
  const late = setTimeout(() => w.readyState === 0 && w.close(), 9000);
  w.onopen = () => { clearTimeout(late); heard = Date.now(); w.send(JSON.stringify({ t: 'hi', since: S.rev, hub: S.hub, dev, ...view })); };
  w.onmessage = e => { heard = Date.now(); take(JSON.parse(e.data)); };
  w.onclose = async e => {
    clearTimeout(late);
    if (ws !== w) return;
    ws = null; link(tries > 3 ? 'off' : 'wait');
    if (e.code === 1006 && tries === 1) fetch('/api/ping').then(r => { if (r.status === 401) location.href = '/pair'; }, () => {});
    timer = setTimeout(connect, [300, 700, 1500, 3000, document.hidden ? 12000 : 3000][Math.min(tries++, 4)] * (.8 + Math.random() * .4));
  };
}
function take(o) {
  if (o.t === 'p' || o.t === 's') { if (o.full) reset(); apply(o); }
  else if (o.t === 'hi') {
    tries = 0;
    if (S.hub !== o.hub) { if (S.hub) reset(); S.hub = o.hub; meta('hub', o.hub); }
    S.sys = o.sys; meta('sys', o.sys); S.me = o.me; S.v = o.v;
    if (o.v !== V) tell('new', o.v);
  }
  else if (o.t === 'ok') { S.rev = o.rev; meta('rev', o.rev); link('on'); tell('ready'); drain(); }
  else if (o.t === 'sys') { S.sys = o.sys; meta('sys', o.sys); tell('sys'); }
  else if (o.t === 'pong') { if (o.v !== V) tell('new', o.v); }
  else tell(o.t, o);
}
const raw = o => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };
export function watch(conv, on) { view = { conv, on }; raw({ t: 'view', ...view }); }
/* 回到前台就探一下：手机锁屏后连接常常已经断了，却没有人告诉页面。 */
export function wake() {
  if (!ws || ws.readyState > 1) { tries = 0; return connect(); }
  const t = Date.now(); raw({ t: 'ping' });
  setTimeout(() => { if (heard < t && ws) { const w = ws; ws = null; w.onclose = null; w.close(); link('wait'); tries = 0; connect(); } }, 2500);
}
beat = setInterval(() => { if (!document.hidden) wake(); }, 25000);
addEventListener('online', wake);
addEventListener('focus', wake);
document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });

/* ---- 传文件：四兆一块，断了从断点接着传 */
const jobs = new Map();
export function upload(id, blob, name) {
  if (jobs.has(id)) return jobs.get(id).run;
  const job = { stop: false, x: null }, seen = p => { const r = S.files.get(id); if (r && !r.rev) r.p = p; tell('up', { id, p }); };
  jobs.set(id, job);
  return job.run = (async () => {
    let at = 0, bad = 0;
    for (;;) {
      try {
        if (job.stop) throw new Oops('不传了', 'stop', 1);
        const part = blob.slice(at, at + (4 << 20));
        const r = await put(job, `/api/up/${id}?o=${at}&n=${blob.size}&name=${encodeURIComponent(name)}`, part, n => seen((at + n) / (blob.size || 1)));
        if (r.status !== 200 && r.status !== 409) throw new Oops(r.o.error || '没有传上去', r.o.code, r.status);
        at = r.o.at; bad = 0; seen(at / (blob.size || 1));
        if (r.o.file) { apply({ files: [r.o.file] }); dropBlob(id); return r.o.file; }
      } catch (e) {
        if (e.status || job.stop) throw e;
        if (++bad > 400) throw new Oops('没有传上去', 'net');
        await wait(Math.min(8000, 500 * bad));
        try { at = (await get(`/api/up/${id}`)).at; } catch {}
      }
    }
  })().finally(() => jobs.delete(id));
}
export function drop(id) { const j = jobs.get(id); if (j) { j.stop = true; j.x?.abort(); } dropBlob(id); }
const put = (job, url, body, prog) => new Promise((ok, no) => {
  const x = job.x = new XMLHttpRequest();
  x.open('PUT', url); x.timeout = 120000;
  x.upload.onprogress = e => prog(e.loaded);
  x.onload = () => { let o = {}; try { o = JSON.parse(x.responseText); } catch {} ok({ status: x.status, o }); };
  x.onerror = x.ontimeout = x.onabort = () => no(new Error('net'));
  x.send(body);
});

/* ---- 待发：先写在本机，连上再一条条送。刷新、断网都不丢。 */
let going = false;
export function post(o) { S.out.push(o); meta('out', S.out); drain(); }
const done = o => { S.out = S.out.filter(x => x.msg !== o.msg); meta('out', S.out); };
export function unsend(id) { const o = S.out.find(x => x.msg === id); if (o) { done(o); dropLocal(id); } return o; }
async function drain() {
  if (going) return; going = true;
  try {
    while (S.out.length) {
      const o = S.out[0];
      try {
        for (const f of o.up || []) if (!S.files.get(f.id)?.rev) {
          if (f.link) { await call('link', { url: f.link, file: f.id }); continue; }
          const b = jobs.has(f.id) ? null : await getBlob(f.id);
          if (jobs.has(f.id)) await jobs.get(f.id).run;
          else if (b) await upload(f.id, b, f.name);
          else throw new Oops('有一个文件没有留住，请重新添加', 'lost', 1);
        }
        if (!S.out.includes(o)) continue;                 // 传到一半被撤回了
        await call('send', { conv: o.conv, msg: o.msg, text: o.text, files: o.files, quote: o.quote, order: o.order }, 'o' + o.msg);
        done(o); setTimeout(() => dropLocal(o.msg), 4000);
      } catch (e) {
        if (!e.status) { poke('msgs', o.conv); break; }    // 没连上：留着，连上再送
        done(o); dropLocal(o.msg); tell('back', { o, text: e.message });
      }
    }
  } finally { going = false; }
}
