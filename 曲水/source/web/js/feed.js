/* 聊天正文。一轮 = 我的一句，加上依次接着说的几位。只画看得到的那一段，往上翻再补。 */
import { S, ai, apply, hide, local, msgs, names, on, rounds, show } from './store.js';
import { $, $$, app, calm, copy, el, esc, ic, ios, layer, num, phone, sz, toast, when } from './util.js';
import { call, get, hear, unsend, watch as seeing } from './net.js';
import { card, file, filmCard, thumb } from './files.js';
import { html, polish } from './md.js';
import * as composer from './composer.js';
import { view } from './light.js';
import { about, info, welcome } from './panel.js';

const feed = $('#feed'), col = $('#col'), pad = $('#pad'), fresh = $('#fresh'), foot = $('#foot'), room = $('#room');
const PAGE = 8;
export let cid = null;
export const conv = () => S.convs.get(cid);
export const group = () => (conv()?.members.length || 1) > 1;
let first = null, last = null, tail = null, busy = false, stuck = false;
const spots = new Map();                                    // 每个聊天上次看到哪

/* ---- 头像 */
export const av = id => { const a = ai(id); return `<span class="av" data-ai="${a.glyph}" ${a.glyph === 'any' ? `data-hue="${a.hue || 0}"` : ''} aria-hidden="true">${a.glyph === 'any' ? `<b>${esc([...a.name][0] || '?')}</b>` : `<svg><use href="#g-${a.glyph}"/></svg>`}</span>`; };
export const faces = ids => ids.length === 1 ? av(ids[0]) : `<span class="cluster n${Math.min(3, ids.length)}" aria-hidden="true">${ids.slice(0, 3).map(av).join('')}</span>`;

/* ---- 我的一句 */
const act = (k, l, n) => `<button class="ib" data-act="${k}" aria-label="${l}" title="${l}">${ic(n)}</button>`;
export const ACTS = { mine: [['copy', '复制', 'copy'], ['recall', '撤回，放回输入框', 'recall'], ['del', '删除', 'trash']], say: [['copy', '复制', 'copy'], ['quote', '引用', 'quote'], ['redo', '重新回答', 'retry'], ['del', '删除', 'trash']] };
const shape = f => { const a = (f.w || 4) / (f.h || 3), w = Math.max(150, Math.min(272, 332 * a)); return `--w:${Math.round(w)}px;aspect-ratio:${(w / Math.min(332, w / a)).toFixed(4)}`; };
const filesOf = m => (m.files || []).map(i => file(i) || { id: i, kind: 'other', name: '文件', label: '正在取' });
function mineHTML(m) {
  const F = filesOf(m), pics = F.filter(f => f.kind === 'image'), films = F.filter(f => f.kind === 'video'), docs = F.filter(f => f.kind !== 'image' && f.kind !== 'video');
  const q = m.quote && `${m.quote.by === 'me' ? '我' : ai(m.quote.by).name}：${m.quote.text}`;
  return `${q ? `<button class="q" data-act="toquote" data-q="${esc(m.quote.id || '')}">引用 ${esc(q.replace(/\s+/g, ' ').slice(0, 160))}</button>` : ''}`
    + (pics.length ? `<div class="pics ${pics.length > 1 ? 'many' : ''}">${pics.map(f => `<button class="pic" data-act="file" data-f="${f.id}" aria-label="看大图：${esc(f.name)}" style="${shape(f)}"><img src="${esc(thumb(f))}" alt="${esc(f.name)}" draggable="false" decoding="async"><small data-up="${f.id}"></small></button>`).join('')}</div>` : '')
    + (docs.length ? `<div class="cards ${docs.length > 2 ? 'many' : ''}">${docs.map(card).join('')}</div>` : '') + films.map(filmCard).join('') + '<div class="readers" hidden></div>'
    + `<div class="last"><div class="acts">${ACTS.mine.map(a => act(...a)).join('')}</div>${m.text ? `<div class="bub">${link(m.text)}</div>` : ''}</div>`;
}
const link = t => esc(t).replace(/https?:\/\/[^\s<>"'，。；、）】」]+/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
const mineSig = m => [m.text, m.quote?.text, ...filesOf(m).map(f => [f.id, f.kind, f.label, f.title, f.thumb, f.poster, f.dur, f.state, f.w].join())].join('|');
function readers(box, m) {
  const F = filesOf(m), all = [...new Set(F.flatMap(f => f.read || []))].filter(i => S.ais.has(i)), r = $('.readers', box), key = all.join();
  if (!r || r.dataset.k === key) return; r.dataset.k = key; r.hidden = !all.length;
  r.innerHTML = `${all.slice(0, 5).map(av).join('')}<span>${all.length > 1 ? '都' : ''}${F.every(f => f.kind === 'image' || f.kind === 'video') ? '看过了' : '读过了'}</span>`;
}

/* ---- 某一位说的 */
const RILL = '<svg class="rill" viewBox="0 0 24 100" preserveAspectRatio="none" aria-hidden="true"><path d="M12 0C19 16 19 34 12 50S5 84 12 100"/></svg>';
const FIX = { none: '去接入', key: '去看看', login: '去看看', model: '换个模型', deny: '去看看' };
const saySig = m => [m.state, m.done, m.state === 'ok' ? m.note : '', m.err?.text, ai(m.by).name, ai(m.by).gone].join('|');
function sayEl(m, cls, film) {
  const a = ai(m.by), e = document.createElement('article');
  e.className = 'say ' + cls; e.dataset.by = m.by; e.dataset.id = m.id; e.sig = saySig(m);
  if (m.state === 'skip') {
    e.classList.add('skip');
    e.innerHTML = `<span class="avb">${av(m.by)}</span><p>${esc(a.name)} ${esc(m.err?.text || '这次没接上，先跳过了。')}<button class="lnk" data-act="${FIX[m.err?.code] ? 'who' : 'redo'}">${FIX[m.err?.code] || '再试一次'}</button></p>`;
    if (m.err?.why) $('p', e).title = m.err.why;
    return e;
  }
  const w = m.state === 'wait';
  e.innerHTML = `<button class="avb" data-act="who" aria-label="${esc(a.name)} 的接入方式">${av(m.by)}</button>${group() ? RILL : ''}<div class="body"><h4><span ${m.model ? `title="${esc(m.model)}"` : ''}>${esc(a.name)}</span><small>${esc((w ? m.label : m.note) || '')}</small></h4>${w ? '' : `<div class="txt">${html(m.id, m.done, m.text)}</div><div class="acts">${ACTS.say.map(x => act(...x)).join('')}</div>`}</div>`;
  if (!w) polish($('.txt', e), film);
  return e;
}

/* ---- 一轮 */
function roundEl(r, stamp, live) {
  const e = document.createElement('section'); e.className = 'round'; e.dataset.id = r.id;
  if (r.topic) { e.innerHTML = '<div class="topic">新话题，前面的内容不再带入</div>'; return e; }
  if (stamp) e.append(el(`<time class="at">${when(r.at, 1)}</time>`));
  if (r.me) {
    const m = el(`<div class="mine ${live ? 'arrive' : ''}">${mineHTML(r.me)}</div>`); m.sig = mineSig(r.me); readers(m, r.me); e.append(m);
    e.append(el(group() ? '<div class="bend" hidden><svg aria-hidden="true"><path/></svg></div>' : '<div class="gap"></div>'));
  }
  patch(e, r, live);
  return e;
}
function patch(e, r, live) {
  if (r.topic) return;
  const box = $(':scope>.mine', e), film = r.me && filesOf(r.me).find(f => f.kind === 'video');
  if (r.me && box) { const s = mineSig(r.me); if (box.sig !== s) { box.sig = s; box.innerHTML = mineHTML(r.me); } readers(box, r.me); note(box, r.me); }
  else if (box && !r.me) { gone(box); $(':scope>.bend,:scope>.gap', e)?.remove(); }
  else if (r.me && !box) { const n = roundEl(r); e.replaceWith(n); return bends(n); }
  const bend = $(':scope>.bend', e), have = new Map($$(':scope>.say', e).filter(x => !x.out).map(x => [x.dataset.id, x]));
  let prev = null;
  for (const m of r.says) {
    let x = have.get(m.id); have.delete(m.id);
    if (x && x.sig !== saySig(m)) {
      const was = x.classList.contains('wait'), n = sayEl(m, m.state === 'wait' ? 'wait' : was && m.state === 'ok' ? 'landed' : '', film);
      x.replaceWith(n); x = n; if (was && m.state === 'ok') spot(n);
    } else if (x) { if (m.state === 'wait') { const s = $('h4 small', x); if (s.textContent !== (m.label || '')) s.textContent = m.label || ''; } }
    else {
      x = sayEl(m, m.state === 'wait' ? 'wait' : '', film);
      if (prev) prev.after(x); else if (bend) bend.after(x); else e.append(x);
      if (live !== undefined && m.state === 'wait') flow(e, prev, x);
      else if (live !== undefined && m.state === 'ok') spot(x);
    }
    prev = x;
  }
  for (const x of have.values()) gone(x);
  if (bend) bend.hidden = !r.says.length;
}
/* 还没送到的时候，在我那句旁边说一声。 */
function note(box, m) {
  let t = $('.sent', box); const s = !m.local ? '' : S.link === 'on' ? '' : '连上主机就发出去';
  if (!s) return t?.remove();
  if (!t) box.append(t = el('<small class="sent"></small>')); t.textContent = s;
}

/* ---- 水流：杯子顺着水走到下一位面前 */
function flow(round, prev, x) {
  if (!group() || document.hidden) return;
  if (!prev) {
    const b = $(':scope>.bend', round); if (!b) return; b.hidden = false; bends(round);
    const s = $('svg', b), p = $('path', b); s.classList.remove('pourin'); void b.offsetWidth; s.classList.add('pourin'); x.style.animationDelay = '.5s';
    if (!calm.matches) { const L = p.getTotalLength(); cup(b, [...Array(26)].map((_, k) => { const q = p.getPointAtLength(L * k / 25); return [q.x, q.y]; }), 820); }
  } else {
    const h = prev.offsetHeight - 44; if (h <= 0) return;
    x.style.animationDelay = '.5s'; $('.rill', prev)?.classList.add('pourin');
    cup(prev, [...Array(18)].map((_, k) => { const t = k / 17; return [(phone() ? 14 : 15) + 3.6 * Math.sin(t * Math.PI * 2), 36 + h * t]; }), 760);
  }
}
function cup(host, pts, ms) {
  if (calm.matches) return; const d = el('<i class="cup"></i>'); host.append(d);
  d.animate(pts.map((p, i) => ({ transform: `translate(${p[0]}px,${p[1]}px)`, opacity: i === 0 || i === pts.length - 1 ? 0 : 1 })), { duration: ms, easing: 'cubic-bezier(.45,.05,.35,1)' }).finished.finally(() => d.remove());
}
let bw = 0;
function bends(root = col) {
  const c = getComputedStyle(col), w = col.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight); if (w <= 0) return; bw = w;
  const a = w - 34, z = phone() ? 14 : 15, d = `M${a} 2C${a} 43 ${z} 6 ${z} 46`;
  for (const s of $$('.bend svg', root)) { s.setAttribute('viewBox', `0 0 ${w} 50`); s.firstElementChild.setAttribute('d', d); }
}

/* ---- 收起一条 */
function gone(x) {
  if (x.out) return; x.out = 1;
  const f = feed.getBoundingClientRect(), r = x.getBoundingClientRect(), h = x.offsetHeight, end = () => { x.remove(); hollow(); fit(); };
  if (r.bottom < f.top) { x.remove(); feed.scrollTop -= h; hollow(); return fit(); }
  if (calm.matches || document.hidden || r.top > f.bottom || x.classList.contains('wait')) return end();
  x.style.overflow = 'hidden';
  x.animate([{ height: h + 'px', opacity: 1 }, { height: h + 'px', opacity: 0, offset: .35 }, { height: 0, opacity: 0, paddingBottom: 0 }], { duration: 360, easing: 'cubic-bezier(.3,.1,.1,1)' }).finished.then(end, end);
}

/* ---- 对照数据把页面补齐 */
const stamp = (r, p) => !r.topic && (!p || p.topic || r.at - p.at > 6e5);
function sync(init) {
  const c = conv(); if (!c) return;
  const R = rounds(cid), ix = i => R.findIndex(r => r.id === i);
  let a = first ? ix(first) : -1; if (a < 0) a = Math.max(0, R.length - Math.max(PAGE, $$(':scope>.round', col).length));
  let z = last ? ix(last) : -1; if (z < 0) { z = R.length - 1; last = null; }
  first = R[a]?.id || null;
  const near = init || atEnd(), want = R.slice(a, z + 1), have = new Map($$(':scope>.round', col).filter(x => !x.out).map(x => [x.dataset.id, x]));
  let prev = null, made = false;
  want.forEach((r, i) => {
    let e = have.get(r.id); have.delete(r.id);
    if (e) patch(e, r, init ? undefined : false);
    else { e = roundEl(r, stamp(r, R[a + i - 1]), init ? undefined : Date.now() - r.at < 2e4 && r.id === R.at(-1).id); made = true; }
    e = $(`:scope>.round[data-id="${r.id}"]`, col) || e;
    const ref = prev ? prev.nextElementSibling : col.firstElementChild;
    if (ref !== e) { if (prev) prev.after(e); else col.prepend(e); }
    prev = e;
  });
  for (const x of have.values()) gone(x);
  if (made) bends();
  hollow(); fit();
  const t = R.at(-1)?.id;
  if (!init && t !== tail && t && !last) { const mine = local.has(t); if (mine || near) glide(rest()); }
  tail = t; mark(); pill();
}
const atEnd = () => { const e = col.lastElementChild; return !e || e.offsetTop + e.offsetHeight - feed.scrollTop <= feed.clientHeight + 90; };

/* ---- 空着的时候 */
function hollow() {
  const c = conv(), old = $(':scope>.empty,:scope>.hello', col), some = !!$(':scope>.round', col);
  if (some || !c) return old?.remove();
  const one = c.members.length === 1 && ai(c.members[0]), ok = one || c.members.every(i => ai(i).ok), key = [c.id, ...c.members.map(i => ai(i).ok + ai(i).name)].join();
  if (old?.dataset.k === key) return; old?.remove();
  let e;
  if (!ok) e = welcome(c.members);
  else {
    const n = c.members.length, d = n > 4 ? 72 : 92; let p = 'M0 30'; for (let i = 1; i < n; i++) p += `q${d / 2} ${i % 2 ? -20 : 20} ${d} 0`;
    e = el(`<div class="empty"><span class="row" style="gap:${d - 52}px">${n > 1 ? `<svg width="${d * (n - 1)}" height="60" aria-hidden="true"><path d="${p}"/></svg>` : ''}${c.members.map(av).join('')}</span>${n > 1 ? '<p>都到了，你先说。</p>' : one.ok ? `<p>和 ${esc(one.name)} 从头聊起。</p>` : `<p>${esc(one.name)} 还没有接入。<button class="lnk">去接入</button></p>`}</div>`);
    const b = $('.lnk', e); if (b) b.onclick = () => info(one.id);
  }
  e.dataset.k = key; col.append(e);
}

/* ---- 顶上那一行 */
export function head() {
  const c = conv(); if (!c) return; const g = c.members.length > 1, w = $('#who');
  const sub = S.link === 'on' ? (g ? (c.name === names(c.members) ? `${num(c.members.length)}位在座` : names(c.members)) : ai(c.members[0]).from) : S.link === 'off' ? '主机没有回应，先看看以前的' : '正在重新连上';
  const h = `${faces(c.members)}<span><b>${esc(c.name)}</b><small ${S.link === 'on' ? '' : 'class="off"'}>${esc(sub)}</small></span>`;
  if (w.dataset.h !== h) { w.dataset.h = h; w.innerHTML = h; w.setAttribute('aria-label', `${c.name}，查看详情`); }
}

/* ---- 停在哪：我那句靠上，回答往下展开 */
const top0 = () => phone() ? $('.top', room).offsetHeight + 18 : 86;
const lastRound = () => { const L = $$(':scope>.round', col); return L.findLast(x => !x.out); };
function rest() { const e = lastRound(); if (!e) return 0; const m = $('.mine', e), skip = m ? Math.max(0, m.offsetHeight - feed.clientHeight * .44) : 0; return e.offsetTop - top0() + skip; }
export function fit() {
  const e = lastRound(), low = foot.offsetHeight + 26;
  const h = e && !last ? Math.max(low, feed.clientHeight + rest() - (e.offsetTop + e.offsetHeight)) : low;
  if (Math.abs(parseFloat(pad.style.height) - h) > .5 || !pad.style.height) pad.style.height = h + 'px';
}
let gl = 0;
export function glide(to, ms = 560) {
  cancelAnimationFrame(gl); to = Math.max(0, Math.min(to, feed.scrollHeight - feed.clientHeight)); const a = feed.scrollTop, d = to - a;
  if (calm.matches || document.hidden || Math.abs(d) < 2) { feed.scrollTop = to; return; }
  if (Math.abs(d) > feed.clientHeight * 3) ms = 420;
  let t0 = 0; const f = t => { t0 ||= t; const k = Math.min(1, (t - t0) / ms); feed.scrollTop = a + d * (1 - Math.pow(1 - k, 4)); if (k < 1) gl = requestAnimationFrame(f); }; gl = requestAnimationFrame(f);
}
for (const e of ['wheel', 'touchstart', 'pointerdown']) feed.addEventListener(e, () => cancelAnimationFrame(gl), { passive: true });
new ResizeObserver(() => { if (Math.abs(col.clientWidth - bw) > 1) bends(); fit(); }).observe(col);
let fh = 0;
new ResizeObserver(() => { const d = feed.clientHeight - fh; fh = feed.clientHeight; fit(); if (d < 0 && d > -500 && phone() && document.activeElement?.id === 'say' && !atTop()) feed.scrollTop -= d; }).observe(feed);
const atTop = () => feed.scrollTop < 4;
new ResizeObserver(() => { app.style.setProperty('--foot', foot.offsetHeight + 'px'); fit(); }).observe(foot);

/* ---- 屏幕外有人说完了：一个小提示，点了到那条的开头，不是最底下 */
let below = [];
const eye = new IntersectionObserver(es => { es.forEach(e => { if (e.isIntersecting) { below = below.filter(x => x !== e.target); eye.unobserve(e.target); } }); pill(); }, { root: feed, rootMargin: '0px 0px -150px 0px' });
function spot(e) { requestAnimationFrame(() => { if (e.isConnected && e.getBoundingClientRect().top > feed.getBoundingClientRect().bottom - 150) { below.push(e); eye.observe(e); pill(); } }); }
function pill() {
  below = below.filter(x => x.isConnected); const b = below[0], far = !!last;
  fresh.hidden = !b && !far; if (fresh.hidden) return;
  const who = [...new Set(below.map(x => x.dataset.by))], h = b ? `${av(b.dataset.by)}<span>${who.length < below.length ? `有 ${below.length} 条新的回答` : `${esc(names(who))} ${who.length > 1 ? '都' : ''}说完了`}</span>${ic('down')}` : `<span class="pl">回到最近的</span>${ic('down')}`;
  if (fresh.dataset.h !== h) { fresh.dataset.h = h; fresh.innerHTML = h; }
}
fresh.onclick = () => { const b = below[0]; if (b) glide(b.offsetTop + b.parentElement.offsetTop - top0() + 4); else live(); };
function live() { first = last = null; col.textContent = ''; sync(true); feed.scrollTop = Math.max(0, rest()); }

/* ---- 打开一个聊天 */
export function open(id, { jump } = {}) {
  if (!S.convs.has(id)) return false;
  if (cid && cid !== id) stash();
  const same = cid === id; cid = id; app.dataset.conv = id; try { localStorage.conv = id; } catch {}
  if (!same || jump) {
    below = []; first = last = null; tail = null; stuck = false; col.textContent = '';
    const p = !jump && spots.get(id); if (p) first = p.first;
    sync(true); composer.enter(id); head();
    if (p && p.tail === tail) feed.scrollTop = p.y; else feed.scrollTop = rest();
    if (!calm.matches && !jump) col.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' });
  }
  look(); if (jump) seek(jump); else topUp();
  return true;
}
function stash() { spots.set(cid, { y: feed.scrollTop, first, tail }); if (last) spots.delete(cid); composer.leave(cid); }
export const look = () => { if (cid) seeing(cid, !document.hidden && !(phone() && app.dataset.page === '1')); };

/* ---- 往上翻 */
let mt = 0;
feed.addEventListener('scroll', () => {
  const y = feed.scrollTop; clearTimeout(mt);
  if (y < (ios ? 300 : 1600)) more(); else if (ios && y < 1600) mt = setTimeout(more, 120);        // iPhone 上补内容会打断惯性，等它慢下来，或者快到头了再补
  if (last && feed.scrollHeight - y - feed.clientHeight < 1200) later();
}, { passive: true });
const topUp = () => { if (feed.scrollHeight < feed.clientHeight * 2) more(); };
async function more() {
  if (busy || !first) return; busy = true;
  const me = cid;
  try {
    let R = rounds(cid), a = R.findIndex(r => r.id === first);
    if (a < PAGE && S.low[cid] > 0 && !stuck) {
      try { const o = await get(`/api/history?conv=${cid}&before=${S.low[cid]}`); if (me !== cid) return; apply({ msgs: o.msgs, files: o.files, low: { [cid]: o.low } }); R = rounds(cid); a = R.findIndex(r => r.id === first); }
      catch { stuck = true; }                                   // 没连上，等连上再取
    }
    if (a <= 0) return;
    const b = Math.max(0, a - PAGE), h = feed.scrollHeight, f = document.createDocumentFragment();
    for (let i = b; i < a; i++) f.append(roundEl(R[i], stamp(R[i], R[i - 1])));
    const old = $(`:scope>.round[data-id="${first}"]`, col), at = $(':scope>.at', old); if (at && !stamp(R[a], R[a - 1])) at.remove();
    col.prepend(f); bends(); first = R[b].id; feed.scrollTop += feed.scrollHeight - h;
  } finally { busy = false; if (me === cid && feed.scrollTop < 400) requestAnimationFrame(() => first && rounds(cid)[0]?.id !== first && more()); }
}
function later() {
  const R = rounds(cid), z = R.findIndex(r => r.id === last); if (z < 0) return;
  const e = Math.min(R.length - 1, z + PAGE); last = e === R.length - 1 ? null : R[e].id; sync();
}
/* 从搜索或引用跳到某一条。 */
export async function seek({ id, seq }) {
  if (!S.msgs.has(id) && seq && S.low[cid] > seq) {
    try { const o = await get(`/api/history?conv=${cid}&before=${S.low[cid]}&until=${seq}`); apply({ msgs: o.msgs, files: o.files, low: { [cid]: o.low } }); } catch { return toast('这一段还没有存在本机，连上主机再看'); }
  }
  const m = S.msgs.get(id); if (!m || m.conv !== cid) return toast('那条已经不在了');
  const R = rounds(cid), i = R.findIndex(r => r.id === m.round); if (i < 0) return;
  if (!$(`:scope>.round[data-id="${m.round}"]`, col)) { first = R[Math.max(0, i - 3)].id; const e = Math.min(R.length - 1, i + 6); last = e === R.length - 1 ? null : R[e].id; col.textContent = ''; sync(true); }
  const x = m.by === 'me' ? $(`.round[data-id="${m.round}"] .mine`, col) : $(`.say[data-id="${id}"]`, col); if (!x) return;
  feed.scrollTop = x.offsetTop + (x.offsetParent === col ? 0 : x.offsetParent.offsetTop) - top0() - 40;
  x.classList.add('hitme'); setTimeout(() => x.classList.remove('hitme'), 1900);
}

/* ---- 席位上谁正在想 */
function mark() { const w = msgs(cid).findLast(m => m.state === 'wait'); composer.now(w?.by); composer.busy(!!conv()?.job || !!w); }

/* ---- 对一条消息做点什么，都能反悔 */
export function find(x) { const s = x.closest('.say'), r = x.closest('.round')?.dataset.id, m = s ? S.msgs.get(s.dataset.id) : S.msgs.get(r) || local.get(r); return { m, box: s || x.closest('.mine'), round: r }; }
export async function doAct(k, x) {
  const { m, box } = find(x); if (!m) return;
  if (k === 'who') return info(m.by);
  if (k === 'file') return view(file(x.dataset.f), x, m);
  if (k === 'seek') return view(file(x.dataset.f), null, m, +x.dataset.t);
  if (k === 'toquote') { const q = S.msgs.get(x.dataset.q); return q ? seek({ id: q.id, seq: q.seq }) : toast('引用的那条已经不在了'); }
  if (k === 'pick') return pickText(box, m);
  if (k === 'copy') return await rich(m, box) && toast('已复制');
  if (k === 'quote') { const s = getSelection(), t = s && !s.isCollapsed && box.contains(s.anchorNode) ? s.toString() : $('.txt', box).innerText; return composer.quote({ by: m.by, id: m.id, text: t.replace(/\s+/g, ' ').trim().slice(0, 600) }); }
  try {
    if (k === 'redo') { if (conv().job) return toast('等这一轮说完再重来'); await call('redo', { msg: m.id }); }
    if (k === 'recall') {
      if (m.local) { const o = unsend(m.id); if (o) { composer.fill(o); return toast('已撤回，内容放回输入框'); } }
      const old = composer.snap(), o = call('recall', { msg: m.id }), all = hide(msgs(cid).filter(y => y.round === m.id).map(y => y.id));
      composer.fill(m);
      const { undo } = await o.catch(e => { show(all); composer.restore(old); throw e; });
      toast('已撤回，内容放回输入框', async () => { composer.restore(old); await back(undo); });
    }
    if (k === 'del') {
      if (m.local) { unsend(m.id); return; }
      const o = call('del', { msgs: [m.id] }), one = hide([m.id]);
      const { undo } = await o.catch(e => { show(one); throw e; });
      toast(m.by === 'me' ? '已删除' : '已删除，之后也不会再带给大家', () => back(undo));
    }
  } catch (e) { toast(e.message); }
}
const back = async undo => { try { await call('undel', { msgs: undo }); } catch (e) { toast(e.message); } };
async function rich(m, box) {
  try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([m.text], { type: 'text/plain' }), ...(m.by === 'me' ? {} : { 'text/html': new Blob([clean(box)], { type: 'text/html' }) }) })]); return true; }
  catch { return copy(m.text); }
}
const clean = box => { const c = $('.txt', box).cloneNode(true); $$('.code-top', c).forEach(x => x.remove()); return c.innerHTML; };
function pickText(box, m) {
  const p = el(`<div class="picktext"><div class="inn">${m.by === 'me' ? `<div class="txt"><p style="white-space:pre-wrap">${esc(m.text)}</p></div>` : `<div class="txt">${clean(box)}</div>`}</div><button class="wide q">好了</button></div>`);
  app.append(p); const done = layer(() => p.remove()); $('.wide', p).onclick = () => { p.remove(); done(); };
}
export async function topic() { if (!msgs(cid).length) return; try { const { msg } = await call('topic', { conv: cid }); if (msg) setTimeout(() => glide(1e9), 60); } catch (e) { toast(e.message); } }

/* ---- 跟着变化走 */
on(p => { if (!cid) return; if (!S.convs.has(cid)) return; if (p.convs.has(cid) || p.kinds.has('ais') || p.kinds.has('files')) { sync(); head(); } });
hear('link', () => { stuck = false; head(); if (cid && local.size) sync(); });
hear('up', ({ id, p }) => { for (const x of $$(`[data-up="${id}"]`)) { x.textContent = p < 1 ? `正在上传 ${Math.round(p * 100)}%` : ''; } });
$('#who').onclick = $('#moreBtn').onclick = () => about();
export function resized() { const e = atEnd(); head(); bends(); fit(); if (e) feed.scrollTop = Math.min(feed.scrollTop, rest()); }
export { rest };
