/* 开场：先把上次的内容摆好，再去连主机。 */
import { S, addLocal, convs, on, open as openStore, poke, write } from './store.js';
import { $, app, calm, layer, phone, toast, wait } from './util.js';
import { connect, hear, wake } from './net.js';
import { load } from './md.js';
import * as feed from './feed.js';
import * as composer from './composer.js';
import * as list from './list.js';
import * as light from './light.js';
import * as panel from './panel.js';
import * as touch from './touch.js';
import * as voice from './voice.js';
import { host } from './notice.js';

const root = document.documentElement, V = import.meta.url.match(/\/a\/([^/]+)\//)?.[1];
async function start() {
  const md = load().catch(() => {});
  await openStore();
  for (const o of S.out) { for (const f of o.up || []) composer.revive(f); addLocal({ id: o.msg, conv: o.conv, round: o.msg, by: 'me', state: 'ok', text: o.text, files: o.files?.length ? o.files : null, quote: o.quote, at: o.at, done: o.at }); }
  await md; touch.measure(); list.hub(); list.draw();
  if (S.convs.size) first(); connect();
  if (!S.convs.size) await Promise.race([new Promise(r => { gate = r; }), wait(4500)]);
  await document.fonts?.ready;
  const left = root.dataset.quick ? 0 : calm.matches ? 500 : 1980 - performance.now(); if (left > 0 && !document.hidden) await wait(left);
  $('#splash').classList.add('done'); app.classList.remove('opening'); app.classList.add('opened'); setTimeout(() => app.classList.remove('opened'), 800); setTimeout(() => $('#splash').remove(), 900);
  if (!S.convs.size) list.hub(); host?.postMessage({ t: 'ready' }); if (!phone() || !touch.pg) composer.focus();
}
let gate = null, chosen = false; const was = (() => { try { return localStorage.pg; } catch {} })();
function first() {
  if (chosen) return; chosen = true;
  const want = decodeURIComponent(location.hash.slice(1)), last = (() => { try { return localStorage.conv; } catch {} })(), id = S.convs.has(want) ? want : S.convs.has(last) ? last : convs()[0]?.id;
  if (location.hash) history.replaceState(null, '', '/'); if (!id) { chosen = false; return; }
  touch.page(phone() && id !== want && (!root.dataset.quick || was === '1') ? 1 : 0, 1); feed.open(id); list.draw();
}
export function goto(id) { if (S.convs.has(id)) { panel.shut(true); light.shutPaper(); feed.open(id); list.draw(); touch.page(0); } }
hear('ready', () => { first(); gate?.(); list.draw(); if (feed.cid && !S.convs.has(feed.cid)) { const c = convs()[0]; if (c) feed.open(c.id); } });
addEventListener('hashchange', () => { const id = decodeURIComponent(location.hash.slice(1)); if (id) { history.replaceState(null, '', '/'); goto(id); } });

/* ---- 键盘 */
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) { if (light.close() || touch.closeMenu() || light.shutPaper()) return e.preventDefault(); if (voice.on()) return voice.end(false); if ($('.picktext')) return $('.picktext .wide').click(); if (panel.shut()) return composer.focus(); if (list.searching()) return list.search(false); }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); list.search(true); }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b' && app.dataset.size === 'l') { e.preventDefault(); touch.fold(); }
  else if (mod && !e.shiftKey && e.key.toLowerCase() === 'n' && (host || matchMedia('(display-mode: standalone)').matches)) { e.preventDefault(); panel.fresh(); }
  else if (mod && e.key === ',') { e.preventDefault(); panel.settings(); }
  else if (/^Arrow(Left|Right)$/.test(e.key) && light.step1(e.key === 'ArrowLeft' ? -1 : 1)) e.preventDefault();
});

/* ---- 新版本：没人在忙的时候换上，不打断 */
let fresh = null, told = null;
const idle = () => !composer.snap().text && !composer.snap().held.length && !S.out.length && !voice.on() && !light.busy() && $('#panel').hidden;
function renew() { if (!fresh) return; try { if (sessionStorage.renewed === fresh) return; sessionStorage.renewed = fresh; } catch {} write(); mark(); location.reload(); }
hear('new', v => { if (v === V) return; fresh = v; if (document.hidden || root.dataset.quick === undefined && performance.now() < 4000) return renew(); setTimeout(() => { if (idle()) renew(); else if (told !== v) { told = v; toast('曲水有新版本', renew, '换上'); } }, 1200); });
const mark = () => { try { localStorage.seen = Date.now(); } catch {} };
document.addEventListener('visibilitychange', () => { mark(); if (document.hidden) { write(); if (fresh && idle()) renew(); } feed.look(); });
addEventListener('pagehide', () => { mark(); write(); }); setInterval(() => { if (!document.hidden) mark(); }, 30000);
addEventListener('focus', feed.look); addEventListener('blur', () => setTimeout(feed.look, 50));

/* ---- 图标上的数字、通知中心里的提醒，看过就收走 */
let tidying = 0;
function tidy() {
  clearTimeout(tidying); if (host || document.hidden) return;
  tidying = setTimeout(() => {
    const n = convs().filter(c => c.unread).length; (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {});
    if (isSecureContext) navigator.serviceWorker?.getRegistration().then(r => r?.getNotifications()).then(L => L?.forEach(x => { if (x.tag && !S.convs.get(x.tag)?.unread) x.close(); })).catch(() => {});
  }, 400);
}
on(p => { if (p.kinds.has('convs')) tidy(); }); hear('ready', tidy); document.addEventListener('visibilitychange', tidy);

/* ---- 离线外壳，和外面的窗口 */
if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.open) goto(e.data.open); });
}
host?.addEventListener('message', e => { const o = e.data || {}; if (o.t === 'open') goto(o.conv); else if (o.t === 'settings') panel.settings(); else if (o.t === 'phone') panel.phoneHelp(); else if (o.t === 'wake') wake(); });
navigator.storage?.persist?.().catch(() => {});
start();
