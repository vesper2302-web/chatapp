/* 版面大小、左右两页、长按和右键、键盘弹起。 */
import { $, $$, app, el, esc, ic, ios, layer, phone, sz, touch } from './util.js';
import * as feed from './feed.js';
import * as composer from './composer.js';
import * as list from './list.js';
import { shut } from './panel.js';

/* ---- 大小 */
export function measure() {
  const w = app.clientWidth, s = w < 700 ? 's' : w < (touch.matches ? 980 : 820) ? 'm' : 'l', old = app.dataset.size;
  if (s === old && measure.done) return false;
  measure.done = 1; app.classList.add('still0'); app.dataset.size = s; page(s === 'l' ? 0 : pg, 1);
  requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('still0')));
  return true;
}
let rw = 0;
new ResizeObserver(() => { const w = app.clientWidth; if (w === rw) return; rw = w; measure(); feed.resized(); composer.resized(); list.draw(); tone(); }).observe(app);

/* 手机键盘弹起时，把页面收到看得见的那一块里。安卓自己会缩，iOS 要我们来。 */
const vv = window.visualViewport; let kb = false;
const peek = () => { const f = document.activeElement; if (kb && f?.closest?.('.panel')) f.scrollIntoView({ block: 'nearest' }); };       // 正在填的那一格别被键盘挡住
function fitKeyboard() {
  const up = innerHeight - vv.height > 90 && vv.scale < 1.05, r = document.documentElement.style;
  if (up) { r.setProperty('--vh', Math.round(vv.height) + 'px'); r.setProperty('--vt', Math.round(vv.offsetTop) + 'px'); } else { r.removeProperty('--vh'); r.removeProperty('--vt'); }
  app.toggleAttribute('data-kb', up || (touch.matches && full - innerHeight > 150));
  if (up && !kb) requestAnimationFrame(peek); kb = up;
}
let full = innerHeight;
addEventListener('resize', () => { if (innerHeight > full || Math.abs(innerWidth - fw) > 40) full = innerHeight; fw = innerWidth; });
let fw = innerWidth;
if (vv && touch.matches) { $('#panel').addEventListener('focusin', () => setTimeout(peek, 80)); vv.addEventListener('resize', fitKeyboard); vv.addEventListener('scroll', fitKeyboard); addEventListener('scroll', () => { if (scrollY) scrollTo(0, 0); }, { passive: true }); }

/* ---- 状态栏和窗口边框跟着页面走 */
export function tone() {
  const dark = document.documentElement.hasAttribute('data-dark'), c = phone() && pg === 0 ? (dark ? '#121917' : '#fbfcfb') : (dark ? '#0b110f' : '#dfe9e5');
  for (const m of $$('meta[name=theme-color]')) { m.removeAttribute('media'); m.content = c; }
  window.chrome?.webview?.postMessage({ t: 'look', dark, color: dark ? '#0b110f' : '#dfe9e5' });
}
new MutationObserver(tone).observe(document.documentElement, { attributes: true, attributeFilter: ['data-dark'] });

/* ---- 两页 */
export let pg = 0;
let off = null;
export function page(x, still) {
  if (sz() === 'l') x = 0;
  const same = x === pg; pg = x; try { localStorage.pg = x; } catch {} app.style.setProperty('--x', x); app.dataset.page = x;
  $('#side').inert = sz() !== 'l' && !x; $('#room').inert = phone() && !!x;
  if (phone() && !x && !off) off = layer(() => { off = null; page(1); }); else if ((x || !phone()) && off) { off(); off = null; }
  if (!same || still) { feed.look(); tone(); if (x) { document.activeElement?.blur?.(); list.draw(); } }
}
let g = null, swiping = false;
export let swiped = false;
app.addEventListener('pointerdown', e => {
  if (sz() === 'l' || e.button || !e.isPrimary || (e.pointerType === 'mouse' && !touch.matches) || e.target.closest('textarea,input,select,pre,.tbl,.math,.panel,.light,.menu,.toast,.seats,.tray,.sheetv,.picktext')) return;
  g = { x: e.clientX, y: e.clientY, t: e.timeStamp, p: pg, id: e.pointerId, w: phone() ? app.clientWidth : $('#side').offsetWidth };
});
app.addEventListener('pointermove', e => {
  if (!g || e.pointerId !== g.id) return; const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!swiping) {
    if (Math.hypot(dx, dy) < 9) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.2 || (g.p ? dx > 0 : dx < 0)) { g = null; return; }
    swiping = true; clearTimeout(press); app.classList.add('drag'); try { app.setPointerCapture(g.id); } catch {}
  }
  g.v = (dx - (g.lx || 0)) / Math.max(1, e.timeStamp - (g.lt || g.t)); g.lx = dx; g.lt = e.timeStamp;
  app.style.setProperty('--x', Math.max(0, Math.min(1, g.p + dx / g.w)));
});
function drop() {
  if (!g) return;
  if (swiping) { const x = parseFloat(app.style.getPropertyValue('--x')), v = g.v || 0; app.classList.remove('drag'); swiping = false; swiped = true; setTimeout(() => swiped = false, 60); page(v > .35 ? 1 : v < -.35 ? 0 : x > .5 ? 1 : 0); }
  g = null;
}
app.addEventListener('pointerup', drop); app.addEventListener('pointercancel', drop);
/* iPhone：横着划的时候，别让系统接过去上下滚，不然划到一半会弹回来。 */
if (ios) app.addEventListener('touchmove', e => { if ((swiping || pd?.on) && e.cancelable) e.preventDefault(); }, { passive: false });
$('#listBtn').onclick = () => { if (sz() === 'l') { fold(false); return; } page(1); };
$('#shade').onclick = () => page(0);
export function fold(x) { app.toggleAttribute('data-fold', x); try { x === false || !app.hasAttribute('data-fold') ? delete localStorage.fold : localStorage.fold = 1; } catch {} }
try { if (localStorage.fold) app.setAttribute('data-fold', ''); if (+localStorage.sw) app.style.setProperty('--sw', localStorage.sw + 'px'); } catch {}

/* 拖一下两栏之间，列表变宽变窄；双击收起。 */
const grip = el('<div class="grip" aria-hidden="true"></div>'); app.append(grip);
grip.onpointerdown = e => { grip.setPointerCapture(e.pointerId); const x0 = e.clientX, w0 = $('#side').offsetWidth; app.classList.add('drag'); app.style.transition = 'none';
  grip.onpointermove = m => { const w = Math.max(232, Math.min(420, w0 + m.clientX - x0)); app.style.setProperty('--sw', w + 'px'); try { localStorage.sw = w; } catch {} };
  grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; app.classList.remove('drag'); app.style.transition = ''; }; };
grip.ondblclick = () => fold(true);

/* 手机上的详情页，往右一划就回来 */
const panel = $('#panel'); let pd = null;
panel.addEventListener('pointerdown', e => { if (phone() && !e.button && e.pointerType !== 'mouse' && !e.target.closest('input,select,textarea')) pd = { x: e.clientX, y: e.clientY, t: e.timeStamp, on: 0 }; });
panel.addEventListener('pointermove', e => {
  if (!pd) return; const dx = e.clientX - pd.x, dy = e.clientY - pd.y;
  if (!pd.on) { if (Math.hypot(dx, dy) < 9) return; if (dx < Math.abs(dy) * 1.3) { pd = null; return; } pd.on = 1; panel.setPointerCapture(e.pointerId); panel.style.animation = 'none'; }
  pd.dx = Math.max(0, dx); panel.style.transform = `translateX(${pd.dx}px)`;
});
for (const v of ['pointerup', 'pointercancel']) panel.addEventListener(v, e => {
  const d = pd; pd = null; if (!d?.on) return; const away = v === 'pointerup' && (d.dx > panel.offsetWidth * .34 || d.dx / (e.timeStamp - d.t) > .45), from = panel.style.transform; panel.style.transform = ''; swiped = true; setTimeout(() => swiped = false, 60);
  panel.animate([{ transform: from }, { transform: away ? 'translateX(100%)' : 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' }).finished.finally(() => { if (away) shut(true); panel.style.animation = ''; });
});

/* ---- 菜单：长按或右键 */
const menu = $('#menu'); let press = 0, held = false, offMenu = null;
export function openMenu(items, x, y, pick) {
  menu.innerHTML = items.map(([k, t, i, bad]) => `<button role="menuitem" data-k="${k}" class="${bad ? 'bad' : ''}">${ic(i)}<span>${esc(t)}</span></button>`).join('');
  menu.hidden = false; const a = app.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight, X = x - a.left, Y = y - a.top;
  const L = Math.max(10, Math.min(phone() ? X - w / 2 : X, app.clientWidth - w - 10)), T = Y + 8 + h > app.clientHeight - 16 ? Math.max(12, Y - h - 8) : Y + 8;
  menu.style.left = L + 'px'; menu.style.top = T + 'px'; menu.style.setProperty('--ox', X - L + 'px'); menu.style.setProperty('--oy', Y - T + 'px');
  menu.onclick = e => { const b = e.target.closest('button'); if (b) { closeMenu(); pick(b.dataset.k); } };
  offMenu = layer(() => { offMenu = null; closeMenu(); }); if (!touch.matches) $('button', menu).focus({ preventScroll: true });
}
export function closeMenu() { if (menu.hidden) return false; menu.hidden = true; offMenu?.(); offMenu = null; return true; }
menu.addEventListener('keydown', e => { const L = $$('button', menu), i = L.indexOf(document.activeElement); if (e.key === 'ArrowDown') L[(i + 1) % L.length].focus(); else if (e.key === 'ArrowUp') L[(i - 1 + L.length) % L.length].focus(); else return; e.preventDefault(); });
document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target)) { closeMenu(); held = true; setTimeout(() => held = false, 350); } }, true);

const pickable = e => e.target.closest('.mine,.say:not(.wait):not(.skip),.conv[data-id]' + (touch.matches && navigator.clipboard?.read ? ',#add' : ''));
function show(t, x, y) {
  if (t.id === 'add') return openMenu([['paste', '粘贴图片', 'image'], ['pick', '照片或文件', 'plus']], x, y, k => k === 'paste' ? composer.pasteImage() : $('#pick').click());
  if (t.matches('.conv')) return list.menu(t.dataset.id, x, y);
  const say = t.matches('.say'), L = feed.ACTS[say ? 'say' : 'mine'].map(([k, l, i]) => [k, l, i, k === 'del']); if (touch.matches) L.splice(1, 0, ['pick', '选取文字', 'text']);
  openMenu(L, x, y, k => feed.doAct(k, t));
}
/* Mac 上点右键会顺手选中一个词，所以看按下去之前有没有选字。 */
let had = false; app.addEventListener('pointerdown', () => { had = !!getSelection().toString(); }, true);
app.addEventListener('contextmenu', e => { const t = pickable(e); if (!t || had || (e.target.closest('a') && menu.hidden)) return; e.preventDefault(); if (menu.hidden) { getSelection().removeAllRanges(); show(t, e.clientX, e.clientY); } });
app.addEventListener('pointerdown', e => {
  clearTimeout(press); const t = pickable(e); if (!t || e.button || e.pointerType === 'mouse' || !e.isPrimary) return; const { clientX: x, clientY: y } = e; press = setTimeout(() => { if (swiping || !menu.hidden) return; held = true; g = null; navigator.vibrate?.(8); show(t, x, y); }, 430); press0 = [x, y];
});
let press0 = [0, 0];
app.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - press0[0], e.clientY - press0[1]) > 8) clearTimeout(press); });
for (const v of ['pointerup', 'pointercancel']) app.addEventListener(v, () => { clearTimeout(press); if (held) setTimeout(() => held = false, 320); });
$('#feed').addEventListener('scroll', () => clearTimeout(press), { passive: true }); $('#convs').addEventListener('scroll', () => clearTimeout(press), { passive: true });
/* 长按、滑动之后松手，不算点击 */
app.addEventListener('click', e => { if ((held || swiped) && !menu.contains(e.target)) { e.preventDefault(); e.stopPropagation(); } }, true);
$('#col').addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) feed.doAct(b.dataset.act, b); });
