/* 输入框：写字、放文件、点亮席位、发出去。写了一半的话按聊天分别留着。 */
import { S, addLocal, ai, convs, dropLocal, getBlob, keepBlob, names, on, poke, shots } from './store.js';
import { $, $$, app, clock, el, esc, ic, num, phone, toast, touch, uid } from './util.js';
import { call, drop, hear, post, upload } from './net.js';
import { ICON, kindOf, look, thumb } from './files.js';
import { av, cid, conv, group } from './feed.js';
import { info } from './panel.js';
import { page } from './touch.js';
import * as voice from './voice.js';

const box = $('#box'), ta = $('#say'), tray = $('#tray'), seats = $('#seats'), go = $('#go'), veil = $('#veil');
let held = [], quoted = null, thinking = false;
const file = id => S.files.get(id);

/* ---- 草稿 */
const drafts = new Map(), slim = i => { const f = file(i); return f && { id: i, kind: f.kind, name: f.name, label: f.label, size: f.size, w: f.w, h: f.h, dur: f.dur, link: f.link, host: f.host }; };
let timer = 0;
export function snap() { return { text: ta.value, held: held.slice(), quoted }; }
export function restore(d) { ta.value = d.text; held = d.held.filter(file); quoted = d.quoted; draw(); }
function keep() { clearTimeout(timer); timer = setTimeout(put, 400); }
function put() {
  clearTimeout(timer); if (!cid) return; const d = snap(), k = 'd:' + cid;
  drafts.set(cid, d);
  try { d.text || d.held.length || d.quoted ? localStorage.setItem(k, JSON.stringify({ text: d.text, quoted: d.quoted, files: d.held.map(slim).filter(Boolean) })) : localStorage.removeItem(k); } catch {}
}
export const leave = () => put();
export function enter(id) {
  let d = drafts.get(id);
  if (!d) {
    try { d = JSON.parse(localStorage.getItem('d:' + id)); } catch {}
    d = d ? { text: d.text || '', quoted: d.quoted, held: (d.files || []).map(f => { if (!file(f.id)) revive(f); return f.id; }) } : { text: '', held: [], quoted: null };
  }
  chips.clear(); tray.textContent = ''; seatKey = ''; restore(d); drawSeats(false);
}
/* 上次没传完的文件，从本机留的那份接着传。 */
export async function revive(f) {
  S.files.set(f.id, { ...f, p: 0 });
  if (f.link) return;
  const b = await getBlob(f.id);
  if (!b) { const r = file(f.id); if (r && !r.rev) { r.err = '没有留住，请重新添加'; draw(); } return; }
  if (f.kind === 'image') shots.set(f.id, URL.createObjectURL(b));
  begin(f.id, b, f.name); draw(); poke('files');
}

/* ---- 席位：亮着的回答，按点亮的次序 */
let seatKey = '';
const seatOf = id => $(`.seat[data-by="${id}"]`, seats);
const lit = c => c.seats.filter(i => ai(i).ok && c.members.includes(i));
export function asked(c) { const L = lit(c); return L.length || c.seats.length === 0 || c.members.some(i => ai(i).ok) ? L : c.seats.slice(0, 1); }
export function drawSeats(tell = true) {
  const c = conv(); if (!c) return;
  const many = c.members.length > 1; seats.hidden = !many;
  ta.placeholder = many ? (phone() ? '说点什么' : '说点什么，或把文件拖进来') : `和 ${ai(c.members[0]).name} 说点什么`;
  if (!many) return;
  const key = c.id + c.members.map(i => i + ai(i).name + ai(i).glyph);
  if (seatKey !== key) { seatKey = key; tell = false; seats.innerHTML = `<span class="chain"><svg width="900" aria-hidden="true"><path/></svg></span>${c.members.map(i => `<button type="button" class="seat" data-by="${i}">${av(i)}</button>`).join('')}<span class="hint"></span>`; }
  const L = lit(c), n = L.length, all = c.members.length, cs = getComputedStyle(seats), room = seats.clientWidth - (phone() ? 96 : 60), h = phone() ? 22 : 20;
  let a = parseFloat(cs.getPropertyValue('--on')), b = parseFloat(cs.getPropertyValue('--off'));
  const need = n * a + (all - n) * b; if (room > 0 && need > room) { const k = Math.max(.55, room / need); a *= k; b *= k; }
  let x = 0;
  for (const i of L) { seatOf(i).style.setProperty('--l', x); x += a; }
  if (n && n < all) x += 4;
  for (const i of c.members) if (!L.includes(i)) { seatOf(i).style.setProperty('--l', x); x += b; }
  c.members.forEach(i => {
    const k = L.indexOf(i), s = seatOf(i), nm = ai(i).name, t = !ai(i).ok ? `${nm} 还没有接入` : k >= 0 ? `${nm}：第 ${k + 1} 位回答` : `请 ${nm} 回答`;
    s.setAttribute('aria-pressed', k >= 0); s.toggleAttribute('data-no', !ai(i).ok); s.title = t; s.setAttribute('aria-label', k >= 0 ? `${nm}，第 ${k + 1} 位回答，点一下请它先歇着` : t);
  });
  let d = `M0 ${h}`; for (let i = 0; i < n; i++) d += `q${a / 2} ${i % 2 ? 9 : -9} ${a} 0`;
  $('.chain path', seats).setAttribute('d', d); $('.chain', seats).style.width = Math.max(0, (n - 1) * a) + 'px';
  const none = !c.members.some(i => ai(i).ok), t = none ? '还没有接入，点头像去接' : !n ? '这条只记下来，不请人回答' : n === 1 ? `这次只请 ${ai(L[0]).name}` : phone() || n > 3 ? `${num(n)}位依次接力` : `${ai(L[0]).name} 先说，${names(L.slice(1))} 接着`, q = $('.hint', seats);
  q.style.setProperty('--l', x + 4);
  if (q.textContent !== t) { if (tell) { q.classList.add('swap'); setTimeout(() => { q.textContent = t; q.classList.remove('swap'); }, 180); } else q.textContent = t; }
}
let st = 0;
seats.addEventListener('click', e => {
  const b = e.target.closest('.seat'), c = conv(); if (!b || !c) return; const id = b.dataset.by;
  if (!ai(id).ok) return info(id);
  const L = lit(c), next = L.includes(id) ? L.filter(i => i !== id) : [...L, id], rest = c.seats.filter(i => !ai(i).ok);
  c.seats = [...next, ...rest]; drawSeats(); clearTimeout(st);
  st = setTimeout(() => call('seats', { conv: c.id, order: c.seats }).catch(() => {}), 350);
});
export function now(by) { for (const b of $$('.seat', seats)) b.classList.toggle('now', b.dataset.by === by); }
export function busy(x) { if (thinking !== x) { thinking = x; grow(); } }

/* ---- 高度和发送钮 */
export function grow() {
  ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, phone() ? 132 : 168) + 'px';
  const some = !!(ta.value.trim() || held.length), halt = thinking && !some;
  box.toggleAttribute('data-empty', !some && !thinking); box.toggleAttribute('data-busy', halt);
  if (go.dataset.k !== String(halt)) { go.dataset.k = halt; go.innerHTML = ic(halt ? 'stop' : 'up'); go.setAttribute('aria-label', halt ? '停下' : '发送'); go.title = halt ? '停下' : ''; }
}

/* ---- 待发的东西 */
const chips = new Map();
export function draw() {
  tray.hidden = !held.length && !quoted;
  const want = [...(quoted ? ['q'] : []), ...held];
  for (const [k, e] of chips) if (!want.includes(k)) { e.remove(); chips.delete(k); }
  want.forEach((k, i) => {
    let h, f = file(k);
    if (k === 'q') h = `<span class="ft">${ic('quote')}</span><span><b>引用 ${esc(quoted.by === 'me' ? '自己' : ai(quoted.by).name)}</b><small>${esc(quoted.text)}</small></span><button type="button" class="del" data-k="q" aria-label="不引用了">${ic('x')}</button>`;
    else {
      const t = thumb(f), pic = t && (f.kind === 'image' || f.kind === 'video'), sub = f.err ? f.err : f.busy ? '正在识别' : f.link ? (f.title || f.state !== 'reading' ? [f.host, f.dur && clock(f.dur)].filter(Boolean).join(' · ') : '正在认这个视频') : f.label;
      h = `<span class="ft">${pic ? `<img src="${esc(t)}" alt="">` : ic(ICON[f.kind] || 'doc')}</span><span><b>${esc(f.title || f.name)}</b><small class="${f.err ? 'bad' : ''}">${esc(sub || '')}</small></span><button type="button" class="del" data-k="${k}" aria-label="移除 ${esc(f.name)}">${ic('x')}</button>${f.rev || f.link || f.err ? '' : `<i class="bar" data-bar="${k}" style="--p:${f.p || 0}"></i>`}`;
    }
    let e = chips.get(k); if (!e) { e = el('<div class="chip new"></div>'); chips.set(k, e); }
    if (e.h !== h) { e.h = h; e.innerHTML = h; }
    if (tray.children[i] !== e) tray.insertBefore(e, tray.children[i] || null);
  });
  grow();
}
for (const x of [seats, tray]) x.addEventListener('mousedown', e => e.preventDefault());         // 点头像、移走文件时，键盘别收起来
tray.addEventListener('click', e => { const b = e.target.closest('.del'); if (!b) return; const k = b.dataset.k; if (k === 'q') quoted = null; else { if (!file(k)?.rev) drop(k); held = held.filter(i => i !== k); } draw(); keep(); });
hear('up', ({ id, p }) => { $(`[data-bar="${id}"]`, tray)?.style.setProperty('--p', p); });
on(p => { if (p.kinds.has('files') && held.length) { held = held.filter(file); draw(); } if (p.kinds.has('ais') || (p.kinds.has('convs') && p.convs.has(cid))) drawSeats(); });

function begin(id, blob, name) {
  upload(id, blob, name).then(f => { if (f.kind === 'zip' && S.me === 'local' && /^(曲水|qushui)/i.test(name)) toast('这是曲水的更新包', () => install(id), '现在换上'); }, e => { const r = file(id); if (r && !r.rev && e.code !== 'stop') { r.err = e.message; draw(); } });
}
async function install(id) { held = held.filter(i => i !== id); draw(); try { const { v } = await call('update', { file: id }); toast(`正在换上 ${v}，几秒就好`); } catch (e) { toast(e.message); } }
export function take(list) {
  let L = [...list].filter(f => f.size || f.type); if (!L.length) return;
  if (held.length + L.length > 30) { L = L.slice(0, Math.max(0, 30 - held.length)); toast('一次最多放 30 个'); }
  for (const f of L) {
    const id = uid('f'), t = new Date(), name = !f.name || (f.name === 'image.png' && f.type === 'image/png') ? `截图 ${t.getHours()}.${String(t.getMinutes()).padStart(2, '0')}.png` : f.name;
    S.files.set(id, { id, kind: kindOf(name, f.type), name, size: f.size, busy: 1, p: 0, label: '' }); held.push(id);
    const named = f.name === name ? f : new File([f], name, { type: f.type });
    look(named).then(d => { if (d.src) shots.set(id, d.src); const r = file(id); if (r && !r.rev) { delete d.src; Object.assign(r, d, { busy: 0 }); poke('files'); } draw(); });
    keepBlob(id, named); begin(id, named, name);
  }
  draw(); keep(); if (!touch.matches) ta.focus({ preventScroll: true });
}
$('#add').onclick = () => $('#pick').click();
$('#pick').onchange = e => { take(e.target.files); e.target.value = ''; tip(); };
/* 手机的输入框自己不肯粘贴图片，长按加号可以。第一次加过文件以后说一声。 */
function tip() { if (!touch.matches || !navigator.clipboard?.read) return; try { if (localStorage.tip) return; localStorage.tip = 1; } catch { return; } toast('复制好的图片，长按 + 就能粘贴'); }
export async function pasteImage() {
  try {
    const L = [];
    for (const it of await navigator.clipboard.read()) { const t = it.types.find(t => t.startsWith('image/')); if (t) L.push(new File([await it.getType(t)], t === 'image/png' ? 'image.png' : '图片.' + t.slice(6).replace('jpeg', 'jpg').replace(/\+.*/, ''), { type: t })); }
    L.length ? take(L) : toast('剪贴板里没有图片');
  } catch (e) { toast(e.name === 'NotAllowedError' ? '没有允许读取剪贴板' : '没有取到剪贴板里的图片'); }
}

/* ---- 粘贴和拖放：哪里都接 */
const typing = () => /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement !== ta;
document.addEventListener('beforepaste', e => { if (!typing()) e.preventDefault(); });          // Mac 的 Safari 要先这样说，光标不在输入框里时 ⌘V 才有反应
document.addEventListener('paste', e => {
  if (typing()) return; const d = e.clipboardData, f = [...(d?.files || [])], t = d?.getData('text/plain');
  if (f.length && !t?.trim()) { e.preventDefault(); take(f); }
  else if (t && document.activeElement !== ta) { e.preventDefault(); add(t); spot(true); }
});
async function walk(it) {
  const out = [], go = async (x, deep) => {
    if (out.length >= 60 || /^(\.|node_modules$|__pycache__$)/.test(x.name)) return;
    if (x.isFile) return new Promise(r => x.file(f => { out.push(f); r(); }, r));
    if (deep > 4) return; const rd = x.createReader();
    for (;;) { const L = await new Promise(r => rd.readEntries(r, () => r([]))); if (!L.length) break; for (const y of L) await go(y, deep + 1); }
  };
  for (const x of it) await go(x, 0); return out;
}
let deep = 0; const files = e => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragenter', e => { if (!files(e)) return; e.preventDefault(); if (++deep === 1) cover(e.dataTransfer.items?.length || 1); });
document.addEventListener('dragover', e => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
document.addEventListener('dragleave', e => { if (files(e) && --deep <= 0) { deep = 0; veil.hidden = true; } });
document.addEventListener('drop', async e => {
  if (!files(e)) return; e.preventDefault(); deep = 0; veil.hidden = true; page(0);
  const plain = [...e.dataTransfer.files], it = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  take(it.some(x => x.isDirectory) ? await walk(it) : plain);
});
function cover(n) { const c = conv(); if (!c) return; const m = c.members, w = m.length > 1 ? `${num(m.length)}位都会` : `${ai(m[0]).name} 会`; $('#veilText').textContent = `松手就好，${w}读到${n > 1 ? `这 ${n} 个文件` : '它'}`; veil.hidden = false; }

/* ---- 视频链接：贴进来就认出，变成一张卡片 */
const LINK = /https?:\/\/[^\s<>"'，。；、）)】」]+/g, FILM = /(youtube\.com\/(watch|shorts|live|embed)|youtu\.be\/|bilibili\.com\/(video|bangumi|festival)|b23\.tv\/|douyin\.com\/|vimeo\.com\/\d|xiaohongshu\.com\/|xhslink\.com\/|weixin\.qq\.com\/sph|ixigua\.com\/|tiktok\.com\/|weibo\.com\/tv|video\.weibo\.com|twitch\.tv\/videos|dailymotion\.com\/video|\.(mp4|mov|webm|mkv|m3u8)(\?|$))/i;
let was = 0, slow = 0;
const peeked = new Map();           // 名单以外的网站：请主机悄悄看一眼，那一页真有视频才变成卡片
function peek(u) { if (peeked.has(u) || S.link !== 'on') return; peeked.set(u, 0); call('link.look', { url: u }).then(o => { if (o.film) { peeked.set(u, 1); if (ta.value.includes(u)) spot(true); } }, () => peeked.delete(u)); }
function spot(all) {
  clearTimeout(slow); const every = [...ta.value.matchAll(LINK)].filter(m => all || m.index + m[0].length < ta.value.length), L = every.filter(m => FILM.test(m[0]) || peeked.get(m[0]));
  for (const [u] of every) if (!FILM.test(u)) peek(u);
  if (!all) slow = setTimeout(() => spot(true), 1500);
  for (const [u] of L) {
    ta.value = ta.value.replace(u, '').replace(/[ \t]{2,}/g, ' ').trim();
    if (held.some(i => file(i)?.link === u)) continue;
    const id = uid('f'); let host = '视频'; try { host = new URL(u).hostname.replace(/^(www|m)\./, ''); } catch {}
    S.files.set(id, { id, kind: 'video', name: u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 80), link: u, host, state: 'reading', label: '视频链接' });
    held.push(id); call('link', { url: u, file: id }).catch(e => { const f = file(id); if (e.status && f && !f.rev) { f.err = e.message; draw(); } });
  }
  if (L.length) { draw(); keep(); }
}
ta.addEventListener('input', e => { const jump = ta.value.length - was > 8 || /^insertFrom/.test(e.inputType || ''); was = ta.value.length; if (/https?:\/\//.test(ta.value)) spot(jump); grow(); keep(); });

/* ---- 键盘 */
const soft = () => touch.matches && (window.visualViewport ? innerHeight - visualViewport.height > 120 || app.hasAttribute('data-kb') : true);
ta.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  if (e.ctrlKey || e.metaKey || (!e.shiftKey && !soft())) { e.preventDefault(); send(); }
});
document.addEventListener('keydown', e => {
  if (touch.matches || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 && e.key !== 'Process' || /^(TEXTAREA|INPUT|SELECT|BUTTON)$/.test(document.activeElement?.tagName) || document.querySelector('.sheetv,.picktext,.light:not([hidden]),.panel:not([hidden])')) return;
  ta.focus({ preventScroll: true });
});
box.addEventListener('submit', e => { e.preventDefault(); if (box.hasAttribute('data-busy')) call('stop', { conv: cid }).catch(e => toast(e.message)); else send(); });

/* ---- 发出去 */
export function send() {
  spot(true); const text = ta.value.trim(), c = conv();
  if (!c || (!text && !held.length)) return;
  if (held.some(i => file(i)?.err)) return toast('有一个文件没传上去，先把它移走');
  const id = uid('m'), t = Date.now(), L = held.slice(), order = asked(c), quote = quoted;
  addLocal({ id, conv: c.id, round: id, by: 'me', state: 'ok', text, files: L.length ? L : null, quote, at: t, done: t });
  ta.value = ''; was = 0; held = []; quoted = null; draw(); put();
  S.convs.set(c.id, { ...c, touched: t, last: { by: 'me', text: text || file(L[0])?.name || '文件', at: t } }); poke('convs', c.id);
  post({ msg: id, conv: c.id, text, files: L, quote, order, at: t, up: L.filter(i => !file(i)?.rev).map(slim) });
}
hear('back', ({ o, text }) => { toast(text); if (o.conv === cid) fill(o); });
/* 撤回的内容放回输入框，原来写的留在后面。 */
export function fill(o) {
  const mine = ta.value.trim();
  ta.value = [o.text, mine].filter(Boolean).join('\n'); held = [...new Set([...(o.files || []), ...held])].filter(file); quoted = o.quote || quoted;
  was = ta.value.length; draw(); keep(); if (!touch.matches) ta.focus({ preventScroll: true });
}
export function quote(q) { quoted = q; draw(); keep(); ta.focus({ preventScroll: true }); }
/* 语音听到的话，接在光标处。 */
export function add(t) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a, left = ta.value.slice(0, a), gap = /[A-Za-z0-9,.!?]$/.test(left) && /^[A-Za-z0-9]/.test(t) ? ' ' : '';
  ta.setRangeText(gap + t, a, b, 'end'); was = ta.value.length; grow(); keep(); ta.scrollTop = 1e6;
}
export const focus = () => { if (!touch.matches) ta.focus({ preventScroll: true }); };
$('#mic').onclick = () => voice.start();
addEventListener('pagehide', put);
document.addEventListener('visibilitychange', () => { if (document.hidden) put(); });
export function resized() { drawSeats(false); grow(); }
