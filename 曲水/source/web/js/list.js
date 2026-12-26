/* 左边的聊天列表，和搜索。 */
import { S, ai, convs, msgs, on } from './store.js';
import { $, $$, app, calm, el, esc, ic, phone, sz, toast, when } from './util.js';
import { call, get, hear } from './net.js';
import { cid, faces, open } from './feed.js';
import { about, fresh, settings } from './panel.js';
import { openMenu, page } from './touch.js';

const ul = $('#convs'), box = $('#findBox'), find = $('#find');
let q = '', hits = null, seqn = 0;

function row(c) {
  const g = c.members.length > 1, l = c.last, w = c.job && msgs(c.id).findLast(m => m.state === 'wait');
  const gist = w ? `<em class="now ${c.unread ? '' : 'all'}">${g ? esc(ai(w.by).name) + ' ' : ''}正在想</em>` : `<em class="${c.unread ? '' : 'all'}">${esc(l ? (g && l.by !== 'me' ? ai(l.by).name + '：' : '') + l.text : '还没开始聊')}</em>`;
  return `<button class="conv" data-id="${c.id}">${faces(c.members)}<span><b>${esc(c.name)}</b><time>${c.mute ? ic('mute') : ''}${c.pin ? ic('pin') : ''}${l ? when(l.at) : ''}</time>${gist}${c.unread ? '<i role="img" aria-label="有新消息"></i>' : ''}</span></button>`;
}
const rows = new Map();
export function draw() {
  if (q) return results();
  if (hits) { hits = null; ul.textContent = ''; rows.clear(); }
  const L = convs(), move = !calm.matches && !document.hidden && ul.childElementCount && ul.scrollTop < 40, was = move && new Map($$('li', ul).slice(0, 16).map(x => [x, x.offsetTop]));
  for (const [id, x] of rows) if (!S.convs.has(id)) { x.remove(); rows.delete(id); }
  L.forEach((c, i) => {
    const h = row(c), now = c.id === cid && !phone(); let x = rows.get(c.id);
    if (!x) { x = document.createElement('li'); rows.set(c.id, x); }
    if (x.h !== h) { x.h = h; x.innerHTML = h; x.now = undefined; }
    if (x.now !== now) { x.now = now; x.firstChild.setAttribute('aria-current', now); }
    if (ul.children[i] !== x) ul.insertBefore(x, ul.children[i] || null);
  });
  if (was) for (const [x, y] of was) { const d = x.isConnected ? y - x.offsetTop : 0; if (d) x.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' }); }
}
ul.addEventListener('click', e => {
  const b = e.target.closest('.conv'); if (!b) return;
  if (b.dataset.msg) { open(b.dataset.c, { jump: { id: b.dataset.msg, seq: +b.dataset.seq } }); $$('.conv', ul).forEach(x => x.setAttribute('aria-current', x === b && !phone())); return page(0); }
  open(b.dataset.id); draw(); page(0);
});

/* ---- 搜索：本机的先出，主机的接着补 */
const lit = t => { const i = t.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(t) : esc(t.slice(0, i)) + `<mark>${esc(t.slice(i, i + q.length))}</mark>` + esc(t.slice(i + q.length)); };
const close = t => { const i = t.toLowerCase().indexOf(q.toLowerCase()); return i > 5 ? '…' + t.slice(i - 3).replace(/^[\s。，、.…]+/, '') : t; };
function near() {
  const k = q.toLowerCase(), out = [];
  for (const m of [...S.msgs.values()].sort((a, b) => b.seq - a.seq)) {
    if (!S.convs.has(m.conv) || out.length > 40) continue; const t = (m.text || '').replace(/[*`#>|]/g, '').replace(/\s+/g, ' '), i = t.toLowerCase().indexOf(k);
    if (i >= 0) { const a = Math.max(0, i - 14); out.push({ id: m.id, conv: m.conv, seq: m.seq, by: m.by, at: m.at, text: (a ? '…' : '') + t.slice(a, a + 90) }); }
  }
  return out;
}
function results() {
  rows.clear(); const L = convs().filter(c => c.name.toLowerCase().includes(q.toLowerCase()));
  ul.innerHTML = (L.length ? `<h6>聊天</h6>${L.slice(0, 12).map(c => `<li>${row(c).replace(`<b>${esc(c.name)}</b>`, `<b>${lit(c.name)}</b>`)}</li>`).join('')}` : '')
    + (hits?.length ? `<h6>说过的话</h6>${hits.map(h => { const c = S.convs.get(h.conv); return c ? `<li><button class="conv" data-c="${h.conv}" data-msg="${h.id}" data-seq="${h.seq}">${faces(c.members)}<span><b>${esc(c.name)}</b><time>${when(h.at)}</time><em class="all">${c.members.length > 1 || h.by === 'me' ? (h.by === 'me' ? '我' : esc(ai(h.by).name)) + '：' : ''}${lit(close(h.text))}</em></span></button></li>` : ''; }).join('')}` : '')
    || `<li class="none">没有找到</li>`;
}
let wait = 0;
find.oninput = () => {
  q = find.value.trim(); clearTimeout(wait); const n = ++seqn;
  if (!q) return draw();
  hits = near(); results(); ul.scrollTop = 0;
  wait = setTimeout(async () => { try { const o = await get('/api/search?q=' + encodeURIComponent(q)); if (n === seqn && q) { hits = o.hits; results(); } } catch {} }, 220);
};
find.addEventListener('keydown', e => { if (e.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') { e.preventDefault(); $('.conv', ul)?.click(); if (phone()) find.blur(); } if (e.key === 'ArrowDown') { e.preventDefault(); $('.conv', ul)?.focus(); } });
ul.addEventListener('keydown', e => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!d) return; e.preventDefault(); const L = $$('.conv', ul), i = L.indexOf(document.activeElement) + d; i < 0 ? (box.hidden || find.focus()) : L[i]?.focus(); });
export function search(x) {
  if (x === undefined) x = box.hidden; box.hidden = !x; $('#findBtn').setAttribute('aria-expanded', x);
  if (x) { if (sz() !== 'l') page(1); app.removeAttribute('data-fold'); find.focus(); find.select(); } else { find.value = q = ''; seqn++; draw(); }
}
export const searching = () => !box.hidden;
$('#findBtn').onclick = () => search();
$('#newBtn').onclick = () => fresh();
$('#hub').onclick = () => settings();

/* ---- 长按一个聊天 */
export function menu(id, x, y) {
  const c = S.convs.get(id); if (!c) return;
  openMenu([['pin', c.pin ? '取消置顶' : '置顶', 'pin'], ['mute', c.mute ? '恢复提醒' : '不再提醒', c.mute ? 'bell' : 'mute'], ...(c.kind === 'group' ? [['name', '改名、换人', 'edit']] : []), ['del', '删除聊天', 'trash', 1]], x, y, k => {
    if (k === 'name') { open(id); page(0); return about(); }
    if (k === 'del') return remove(id);
    call('conv.set', { conv: id, [k]: c[k] ? 0 : 1 }).catch(e => toast(e.message));
  });
}
export async function remove(id) {
  try {
    const { undo } = await call('conv.del', { conv: id }), next = convs().find(c => c.id !== id);
    if (id === cid && next) open(next.id);
    toast('聊天已删除', () => call('conv.undel', { conv: id, msgs: undo }).then(() => setTimeout(() => open(id), 80), e => toast(e.message)));
  } catch (e) { toast(e.message); }
}

/* ---- 底下那一行：主机连着没有 */
export function hub() {
  const h = $('#hub'), s = S.link; if (s === 'on') h.removeAttribute('data-off'); else h.dataset.off = s;
  $('span', h).textContent = s === 'on' ? (S.me === 'local' ? '这台电脑是主机' : `已连上 ${S.sys?.name || '主机'}`) : s === 'off' ? '主机没有回应' : S.rev ? '正在重新连上' : '正在连上主机';
}
hear('link', hub); hear('sys', hub);
on(p => { if (p.kinds.has('convs') || p.kinds.has('ais') || p.kinds.has('msgs')) draw(); });
setInterval(() => { if (!document.hidden) draw(); }, 60000);
