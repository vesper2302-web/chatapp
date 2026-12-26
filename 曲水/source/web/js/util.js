/* 到处要用的小工具。 */
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const ic = n => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
export const wait = ms => new Promise(r => setTimeout(r, ms));
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const touch = matchMedia('(hover: none), (pointer: coarse)');           // 有的安卓手机说自己能悬停，要两样一起看
export const ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const uid = (p = '') => p + [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');
export const el = html => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
export const size = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
export const clock = s => { s = Math.round(s || 0); const h = s / 3600 | 0, m = (s / 60 | 0) % 60, p = x => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
export const app = $('#app');
export const sz = () => app.dataset.size;
export const phone = () => sz() === 's';
export const num = n => '零一两三四五六七八九'[n] || n;

const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
/* 列表里的时间短，聊天里的时间全。 */
export function when(t, full) {
  const d = new Date(t), n = new Date(), gap = Math.round((day(n) - day(d)) / 864e5), w = '周' + '日一二三四五六'[d.getDay()];
  if (gap <= 0) return full ? '今天 ' + hm(d) : hm(d);
  const s = gap === 1 ? '昨天' : gap < 7 ? w : (d.getFullYear() === n.getFullYear() ? '' : d.getFullYear() + ' 年 ') + `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return full ? s + ' ' + hm(d) : s;
}

export async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const a = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  a.style.cssText = 'position:fixed;top:0;opacity:0';
  document.body.append(a); a.select();
  try { return document.execCommand('copy'); } finally { a.remove(); }
}

/* 底部那行小字。可以带一个撤销。 */
let tt;
export function toast(t, undo, word = '撤销') {
  const e = $('#toast');
  e.innerHTML = `<span>${esc(t)}</span>${undo ? `<button>${word}</button>` : ''}`;
  e.classList.add('on'); clearTimeout(tt);
  const off = () => e.classList.remove('on');
  if (undo) $('button', e).onclick = () => { off(); undo(); };
  tt = setTimeout(off, undo ? 6000 : Math.max(1800, t.length * 130));
}

/* 安卓的返回键：先收起最上面一层，再退回列表。 */
const layers = [], android = /Android/.test(navigator.userAgent);
export function layer(close) {
  if (!android) return () => {};
  layers.push(close); history.pushState({ n: layers.length }, '');
  return () => { const i = layers.indexOf(close); if (i >= 0) { layers.splice(i, 1); skip++; history.back(); } };
}
let skip = 0;
addEventListener('popstate', () => { if (skip) { skip--; return; } layers.pop()?.(); });
