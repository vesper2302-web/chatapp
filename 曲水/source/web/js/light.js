/* 看图在正中央；文件、视频是一张浮起来的纸。 */
import { S, ai, msgs, names, shots } from './store.js';
import { $, $$, app, calm, clock, el, esc, ic, ios, layer, phone, size, toast } from './util.js';
import { call, get } from './net.js';
import { ICON, file } from './files.js';
import { cid } from './feed.js';
import { html, load, polish, tint } from './md.js';

const light = $('#light'), EASE = 'cubic-bezier(.2,.8,.2,1)';
export function view(f, from, m, t) { if (!f) return; if (f.kind === 'image') { const L = msgs(cid).flatMap(x => (x.files || []).map(file).filter(y => y?.kind === 'image')), i = L.findIndex(y => y.id === f.id); return show(i < 0 ? [f] : L, Math.max(0, i), from); } if (!f.rev) return toast('还在上传，传完就能看'); paper(f, t); }

/* ---- 图片 */
let L = [], at = 0, k = 1, x = 0, y = 0, fitb = null, one = null, img = null, off = null, shut = true;
const src = f => shots.get(f.id) || `/f/${f.id}/${f.view ? 'view' : 'raw'}`;
const spot = f => $$(`.pic[data-f="${f.id}"]`).find(e => { const r = e.getBoundingClientRect(); return r.width && r.bottom > 0 && r.top < innerHeight; });
function rectOf() {
  const f = L[at], W = app.clientWidth, H = app.clientHeight, a = (f.w || 4) / (f.h || 3), w = Math.min(W * (phone() ? 1 : .88), H * (phone() ? .8 : .84) * a, Math.max(240, (f.w || 1200) * 1.5));
  return { w, h: w / a, x: (W - w) / 2, y: (H - w / a) / 2 };
}
const put = () => { img.style.transform = k === 1 && !x && !y ? '' : `translate(${x}px,${y}px) scale(${k})`; light.classList.toggle('big', k > 1.01); };
function mount() {
  const f = L[at], thumb = f.thumb ? `/f/${f.id}/thumb` : src(f); fitb = rectOf(); k = 1; x = y = 0;
  one = el(`<div class="one"><img src="${esc(shots.get(f.id) || thumb)}" alt="${esc(f.name)}" draggable="false" style="left:${fitb.x}px;top:${fitb.y}px;width:${fitb.w}px;height:${fitb.h}px;${phone() ? 'border-radius:0' : ''}"></div>`); img = one.firstChild; $('.one', light)?.remove(); light.prepend(one);
  if (!shots.has(f.id)) { const big = new Image(), me = img; big.src = src(f); big.decode().then(() => { me.src = big.src; }, () => {}); }
  const who = (f.read || []).filter(i => S.ais.has(i)); $('p', light).textContent = [L.length > 1 ? `${at + 1} / ${L.length}` : '', who.length ? `${names(who)} 看过` : ''].filter(Boolean).join('　'); $('.dl', light).href = `/f/${f.id}/raw?dl=1`;
  $('.pv', light).hidden = !at; $('.nx', light).hidden = at === L.length - 1;
}
/* 从缩略图长出来：裁切的那部分一起展开，不变形。 */
function near(from) {
  const a = app.getBoundingClientRect(), r = from.getBoundingClientRect(), b = fitb, s = Math.max(r.width / b.w, r.height / b.h), cx = (b.w * s - r.width) / 2 / s, cy = (b.h * s - r.height) / s;
  return { transform: `translate(${r.left - a.left - b.x - cx * s}px,${r.top - a.top - b.y}px) scale(${s})`, clipPath: `inset(0px ${cx}px ${cy}px ${cx}px round ${17 / s}px)` };
}
const open0 = { transform: 'translate(0px,0px) scale(1)', clipPath: 'inset(0px 0px 0px 0px round 12px)' };
export function show(list, i, from) {
  L = list; at = i; shut = false; light.innerHTML = `<p></p><a class="ib dl" aria-label="下载原图" download>${ic('save')}</a><button class="ib x" aria-label="关闭">${ic('x')}</button><button class="ib pv" aria-label="上一张">${ic('back')}</button><button class="ib nx" aria-label="下一张">${ic('next')}</button>`;
  light.hidden = false; light.style.removeProperty('--o'); mount(); from = from?.closest?.('.pic') || spot(L[at]);
  if (from) { img.animate([near(from), open0], { duration: calm.matches ? 1 : 380, easing: EASE }); from.style.visibility = 'hidden'; setTimeout(() => from.style.visibility = '', 420); } else one.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
  void light.offsetWidth; light.classList.add('on'); off = layer(() => { off = null; close(); });
  $('.x', light).onclick = close; $('.pv', light).onclick = () => step(-1); $('.nx', light).onclick = () => step(1); light.tabIndex = -1; light.focus({ preventScroll: true });
}
export function close() {
  if (shut) return false; shut = true; off?.(); off = null; light.classList.remove('on', 'drag', 'big'); light.style.removeProperty('--o');
  const to = spot(L[at]), end = () => { if (shut) { light.hidden = true; light.innerHTML = ''; if (to) to.style.visibility = ''; } };
  if (document.hidden) { end(); return true; }
  const d = calm.matches ? 1 : 300, t = one.style.transform;
  if (to) { to.style.visibility = 'hidden'; one.animate([{ transform: t || 'none' }, { transform: 'none' }], { duration: d, easing: EASE, fill: 'forwards' }); img.animate([{ transform: `translate(${x}px,${y}px) scale(${k})`, clipPath: open0.clipPath }, near(to)], { duration: d, easing: EASE, fill: 'forwards' }).finished.then(end, end); }
  else one.animate([{ transform: t || 'none', opacity: 1 }, { transform: (t || '') + ' scale(.95)', opacity: 0 }], { duration: 220, fill: 'forwards' }).finished.then(end, end);
  return true;
}
function step(d, fromX = 0) {
  const n = at + d; if (n < 0 || n >= L.length) return one.animate([{ transform: `translateX(${fromX}px)` }, { transform: 'none' }], { duration: 260, easing: EASE });
  const w = app.clientWidth, old = one; at = n;
  old.animate([{ transform: `translateX(${fromX}px)` }, { transform: `translateX(${-d * w}px)` }], { duration: 230, easing: EASE, fill: 'forwards' }).finished.finally(() => old.remove());
  one = null; const keep = old; mount(); light.prepend(keep); one.animate([{ transform: `translateX(${d * w}px)` }, { transform: 'none' }], { duration: 300, easing: EASE });
}
function clamp() { const w = fitb.w * k, h = fitb.h * k, W = app.clientWidth, H = app.clientHeight, f = (p, s, o, V) => s <= V ? (V - s) / 2 - o : Math.min(-o, Math.max(V - s - o, p)); x = f(x, w, fitb.x, W); y = f(y, h, fitb.y, H); }
function zoom(to, cx, cy, soft) { const a = app.getBoundingClientRect(), px = cx - a.left - fitb.x, py = cy - a.top - fitb.y, was = `translate(${x}px,${y}px) scale(${k})`; to = Math.max(1, Math.min(8, to)); x = px - (px - x) * to / k; y = py - (py - y) * to / k; k = to; clamp(); if (k === 1) x = y = 0; put(); if (soft) img.animate([{ transform: was }, { transform: `translate(${x}px,${y}px) scale(${k})` }], { duration: 260, easing: EASE }); }
const pts = new Map(); let g = null, tap = 0;
light.addEventListener('pointerdown', e => {
  if (shut || e.button || e.target.closest('.ib')) return; pts.set(e.pointerId, [e.clientX, e.clientY]); try { light.setPointerCapture(e.pointerId); } catch {}
  const P = [...pts.values()]; g = P.length > 1 ? { pin: Math.hypot(P[0][0] - P[1][0], P[0][1] - P[1][1]), k, mid: [(P[0][0] + P[1][0]) / 2, (P[0][1] + P[1][1]) / 2] } : { x: e.clientX, y: e.clientY, ox: x, oy: y, t: e.timeStamp, on: '', img: e.target === img };
});
light.addEventListener('pointermove', e => {
  if (!g || !pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
  if (g.pin) { const P = [...pts.values()]; if (P.length < 2) return; const mid = [(P[0][0] + P[1][0]) / 2, (P[0][1] + P[1][1]) / 2]; x += mid[0] - g.mid[0]; y += mid[1] - g.mid[1]; g.mid = mid; zoom(g.k * Math.hypot(P[0][0] - P[1][0], P[0][1] - P[1][1]) / g.pin, ...mid); return; }
  const dx = e.clientX - g.x, dy = e.clientY - g.y; if (!g.on) { if (Math.hypot(dx, dy) < 7) return; g.on = k > 1.01 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? 'side' : 'down'; if (g.on === 'down') light.classList.add('drag'); }
  g.dx = dx; g.dy = dy; g.v = [dx / Math.max(1, e.timeStamp - g.t), dy / Math.max(1, e.timeStamp - g.t)];
  if (g.on === 'pan') { x = g.ox + dx; y = g.oy + dy; clamp(); put(); } else if (g.on === 'side') one.style.transform = `translateX(${L.length > 1 ? dx : dx * .3}px)`;
  else { one.style.transform = `translate(${dx * .5}px,${dy}px) scale(${1 - Math.min(.25, Math.abs(dy) / 1600)})`; light.style.setProperty('--o', Math.max(.2, 1 - Math.abs(dy) / 480)); }
});
function up(e) {
  if (!pts.delete(e.pointerId) || !g) return; const d = g;
  if (d.pin) { g = null; if (pts.size) pts.clear(); return; } g = null;
  if (d.on === 'side') { const go = Math.abs(d.dx) > app.clientWidth * .22 || Math.abs(d.v[0]) > .45; one.style.transform = ''; return step(go ? (d.dx < 0 ? 1 : -1) : 0, L.length > 1 ? d.dx : d.dx * .3); }
  if (d.on === 'down') { if (Math.abs(d.dy) > 90 || Math.abs(d.v[1]) > .6) return close(); const t = one.style.transform; one.style.transform = ''; light.classList.remove('drag'); light.style.removeProperty('--o'); return one.animate([{ transform: t }, { transform: 'none' }], { duration: 260, easing: EASE }); }
  if (d.on) return;
  if (!d.img) return close();
  if (e.pointerType === 'mouse') return zoom(k > 1.01 ? 1 : Math.max(2, Math.min(4, (L[at].w || 0) / devicePixelRatio / fitb.w)), e.clientX, e.clientY, 1);
  if (tap) { clearTimeout(tap); tap = 0; zoom(k > 1.01 ? 1 : 2.6, e.clientX, e.clientY, 1); } else tap = setTimeout(() => { tap = 0; if (k <= 1.01) close(); }, 260);
}
light.addEventListener('pointerup', up); light.addEventListener('pointercancel', e => { pts.delete(e.pointerId); if (g?.on && one) one.style.transform = ''; g = null; });
light.addEventListener('wheel', e => { if (shut) return; e.preventDefault(); zoom(k * Math.exp(-e.deltaY * (e.ctrlKey ? .012 : .0022)), e.clientX, e.clientY); }, { passive: false });
/* Mac 的 Safari 把触控板的捏合当作另一种手势 */
let gk = 1;
for (const v of ['gesturestart', 'gesturechange']) light.addEventListener(v, e => { if (shut || pts.size) return; e.preventDefault(); if (v === 'gesturestart') gk = k; else zoom(gk * e.scale, e.clientX, e.clientY); });
export const step1 = d => { if (shut) return false; step(d); return true; };

/* 从 iPhone 主屏幕打开时，系统的下载会变成一页退不回来的预览。改成取好了交给分享菜单。 */
if (ios) document.addEventListener('click', async e => {
  const a = e.target.closest('a[download]'), f = a && file(a.getAttribute('href').split('/')[2]); if (!f || !navigator.standalone) return;
  e.preventDefault(); if (!navigator.share) return toast('这样连接存不了文件，改用 Tailscale 的地址就可以'); if (f.size > 4e8) return toast('文件太大，到电脑上下载');
  toast('正在取');
  try {
    const r = await fetch(a.href); if (!r.ok) throw 0; const b = await r.blob(), give = () => navigator.share({ files: [new File([b], f.name, { type: b.type })] });
    await give().catch(x => { if (x.name === 'NotAllowedError') toast('取好了', () => give().catch(() => {}), '存下来'); else if (x.name !== 'AbortError') throw x; });
  } catch { toast('没有取到，连上主机再试'); }
});

/* ---- 文件 */
let sheet = null, offs = null;
export function shutPaper() { if (!sheet) return false; const s = sheet; sheet = null; offs?.(); offs = null; $$('video,audio', s).forEach(v => v.pause()); s.classList.add('out'); setTimeout(() => s.remove(), calm.matches ? 0 : 190); return true; }
export const busy = () => !shut || !!sheet;
function frame(f, cls, body, sub) {
  shutPaper(); const own = S.me === 'local' && !f.link;
  sheet = el(`<div class="sheetv" role="dialog" aria-modal="true" aria-label="${esc(f.title || f.name)}"><div class="paper ${cls}"><header><span><b>${esc(f.title || f.name)}</b><small>${esc(sub ?? f.label ?? '')}</small></span>${f.link ? `<a class="ib" href="${esc(f.link)}" target="_blank" rel="noopener noreferrer" aria-label="打开原网页" title="打开原网页">${ic('out')}</a>` : `${own ? `<button class="ib" data-folder aria-label="在文件夹里看" title="在文件夹里看">${ic('folder')}</button>` : ''}<a class="ib" href="/f/${f.id}/raw?dl=1" download aria-label="下载" title="下载">${ic('save')}</a>`}<button class="ib" data-x aria-label="关闭" title="关闭">${ic('x')}</button></header>${body}</div></div>`);
  app.append(sheet); const s = sheet; $('[data-x]', s).onclick = shutPaper; s.addEventListener('pointerdown', e => { if (e.target === s) shutPaper(); }); const b = $('[data-folder]', s); if (b) b.onclick = () => call('open', { what: 'file', file: f.id }).catch(e => toast(e.message));
  offs = layer(() => { offs = null; shutPaper(); }); s.tabIndex = -1; s.focus({ preventScroll: true });
  return s;
}
const nothing = t => `<div class="load">${esc(t)}</div>`;
async function paper(f, t) {
  if (f.kind === 'video') return film(f, t);
  if (f.kind === 'audio') { const s = frame(f, 'small', `<div class="inn scroll"><audio controls src="/f/${f.id}/raw"></audio><div class="doc txt">${nothing('正在听写')}</div></div>`), o = await get(`/f/${f.id}/text`).catch(() => ({})); const d = $('.doc', s); d.innerHTML = o.text ? o.text.split('\n').map(l => `<p>${esc(l).replace(/^\[([\d:]+)\]/, '<button class="tc" data-t="$1">$1</button>')}</p>`).join('') : nothing(S.sys?.voice?.ready ? '没有听出说话声' : '装好听写组件后，这里会有文字'); d.onclick = e => { const b = e.target.closest('.tc'); if (b) { const a = $('audio', s); a.currentTime = sec(b.dataset.t); a.play(); } }; return; }
  if (['pdf', 'word', 'ppt'].includes(f.kind)) return pages(f);
  if (['sheet', 'text', 'code', 'zip'].includes(f.kind)) return words(f);
  frame(f, 'small', `<div class="big">${ic(ICON[f.kind] || 'doc')}<span>这种文件只能下载后打开。</span></div>`);
}
const sec = t => String(t).split(':').reduce((a, b) => a * 60 + +b, 0);
async function pages(f) {
  const s = frame(f, '', `<div class="tabs" role="tablist"><button role="tab" aria-selected="true">原样</button><button role="tab" aria-selected="false">文字</button></div><div class="inn pg scroll" tabindex="0">${nothing(f.kind === 'pdf' ? '正在打开' : '正在用主机上的 Office 排版')}</div>`), box = $('.inn', s), tabs = $$('.tabs button', s);
  let text = null; const plain = async () => { box.className = 'inn scroll'; box.innerHTML = nothing('正在取文字'); text ??= (await get(`/f/${f.id}/text`).catch(() => ({}))).text || ''; box.innerHTML = text ? `<div class="doc txt">${text.split(/\n{2,}/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</div>` : nothing('没有读出文字，可能是扫描件'); };
  let leaves = null; const real = async () => {
    box.className = 'inn pg scroll'; leaves ??= (await get(`/f/${f.id}/pages`).catch(() => ({}))).pages || [];
    if (!leaves.length) { tabs[0].remove(); tabs[1].setAttribute('aria-selected', true); return plain(); }
    box.innerHTML = leaves.map((r, i) => `<img loading="lazy" decoding="async" src="/f/${f.id}/page-${i + 1}" alt="第 ${i + 1} 页" style="aspect-ratio:1/${r}">`).join('');
  };
  tabs.forEach((b, i) => b.onclick = () => { tabs.forEach(c => c.setAttribute('aria-selected', c === b)); i ? plain() : real(); }); real();
}
/* 简单的 CSV：引号里可以有逗号和换行。 */
function csv(t, sep = ',') { const R = [[]]; let c = '', q = false; for (let i = 0; i < t.length; i++) { const a = t[i]; if (q) { if (a === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += a; } else if (a === '"' && !c) q = true; else if (a === sep) { R.at(-1).push(c); c = ''; } else if (a === '\n') { R.at(-1).push(c); c = ''; R.push([]); if (R.length > 600) break; } else if (a !== '\r') c += a; } if (c || R.at(-1).length) R.at(-1).push(c); return R.filter(r => r.length); }
const LANG = { py: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript', jsx: 'javascript', rs: 'rust', kt: 'kotlin', h: 'c', cc: 'cpp', hpp: 'cpp', cs: 'csharp', rb: 'ruby', pl: 'perl', sh: 'bash', zsh: 'bash', ps1: 'powershell', bat: 'dos', cmd: 'dos', htm: 'xml', html: 'xml', vue: 'xml', svelte: 'xml', yml: 'yaml', toml: 'ini', cfg: 'ini', conf: 'ini', env: 'ini', m: 'objectivec', tex: 'latex', md: 'markdown', jsonl: 'json', patch: 'diff' };
async function words(f) {
  const s = frame(f, '', `<div class="inn scroll" tabindex="0">${nothing('正在打开')}</div>`), box = $('.inn', s), o = await get(`/f/${f.id}/text`).catch(() => null), t = o?.text || '', x = (f.ext || '').toLowerCase();
  if (!t) return box.innerHTML = nothing(o ? '没有读出文字' : '没有取到，连上主机再看');
  if (f.kind === 'sheet') {
    const parts = t.split(/^\[工作表 (.*)\]$/m), tabs = parts.length > 2 ? parts.slice(1).reduce((a, v, i) => (i % 2 ? a.at(-1).push(v) : a.push([v]), a), []) : [['', t]];
    const draw = i => { const R = csv(tabs[i][1].trim(), x === 'tsv' || (/\t/.test(t.slice(0, 500)) && !/,/.test(t.slice(0, 200))) ? '\t' : ','), w = Math.max(...R.map(r => r.length), 1), more = R.length > 500; box.innerHTML = `<table class="grid">${R.slice(0, 500).map(r => `<tr>${Array.from({ length: w }, (_, j) => `<td>${esc(r[j] ?? '')}</td>`).join('')}</tr>`).join('')}</table>${more ? '<p class="none">这里先显示前 500 行，完整内容请下载。</p>' : ''}`; };
    if (tabs.length > 1) { const bar = el(`<div class="tabs" role="tablist">${tabs.map((b, i) => `<button role="tab" aria-selected="${!i}">${esc(b[0])}</button>`).join('')}</div>`); box.before(bar); $$('button', bar).forEach((b, i) => b.onclick = () => { $$('button', bar).forEach(c => c.setAttribute('aria-selected', c === b)); draw(i); }); }
    return draw(0);
  }
  if (['md', 'markdown', 'ipynb'].includes(x) && t.length < 3e5) { await load(); box.innerHTML = `<div class="doc txt">${html('file:' + f.id, 1, t)}</div>`; return polish(box); }
  if (f.kind === 'code' || ['json', 'jsonl', 'srt', 'vtt', 'log'].includes(x)) { box.innerHTML = '<div class="code"><pre><code></code></pre></div>'; const c = $('code', box); c.textContent = t; return t.length < 2e5 && tint(c, LANG[x] || x, t); }
  box.innerHTML = `<div class="doc txt" style="white-space:pre-wrap">${esc(t)}</div>`;
}

/* ---- 视频：左边画面，右边笔记，点时间就跳过去 */
const jump = (f, t) => { try { const u = new URL(f.link); t = Math.floor(t); if (f.yt) return `https://www.youtube.com/watch?v=${f.yt}&t=${t}s`; if (/bilibili/.test(u.host)) u.searchParams.set('t', t); return u.href; } catch { return f.link; } };
async function film(f, t) {
  const o = await get(`/f/${f.id}/notes`).catch(() => ({})), local = !f.link || o.film, url = f.link ? `/f/${f.id}/film` : `/f/${f.id}/raw`, sub = f.link ? [f.host, f.author, f.dur && clock(f.dur)].filter(Boolean).join(' · ') : f.label;
  await load(); const how = { gem: 'Gemini 看完原片写的笔记', sub: '根据字幕整理', asr: '主机听写的内容', pic: '没有字幕和对白，只有截图' }[o.how];
  const s = frame(f, 'film2', `<div class="two"><div class="stagev scroll">${local ? `<video class="own" style="aspect-ratio:${f.w && f.h ? f.w / f.h : 16 / 9}" controls playsinline preload="metadata" src="${url}${t ? '#t=' + t : ''}" ${f.poster ? `poster="/f/${f.id}/poster"` : ''}></video>` : `<a class="still" href="${esc(f.link)}" target="_blank" rel="noopener noreferrer" aria-label="到原网页看" style="${f.poster ? `background-image:url('/f/${f.id}/poster')` : ''}"><span class="film" style="background:none;width:auto"><span class="th" style="background:none;width:80px">${ic('play')}</span></span></a>`}${o.frames?.length ? `<div class="shots">${o.frames.map((x, i) => `<button data-t="${x}" aria-label="${clock(x)} 的画面"><img src="/f/${f.id}/frame-${i}" alt="" loading="lazy"><time>${clock(x)}</time></button>`).join('')}</div>` : ''}</div><div class="side2 scroll"><p class="readers" style="margin:4px 0 12px">${how || '这段还没有写过笔记'}</p><div class="txt">${o.text ? html('notes:' + f.id, o.how, o.text.replace(/^(\[?[\d:]{4,8}\]?)/gm, '\n$1')) : ''}</div></div></div>`, sub);
  polish($('.txt', s), f); const v = $('video', s);
  v?.addEventListener('loadedmetadata', () => { if (v.videoWidth) v.style.aspectRatio = v.videoWidth / v.videoHeight; });
  if (v && !f.link) v.addEventListener('error', () => {              // 原片放不了：请主机换成能放的，再试一次
    const tip = el(`<p class="readers" style="justify-content:center;margin:10px 0">这种格式这里放不了，正在换一种</p>`); v.after(tip); v.poster = v.poster || '';
    v.addEventListener('error', () => { tip.textContent = '放不了这个视频，可以下载后用别的播放器看'; }, { once: true }); v.addEventListener('loadeddata', () => tip.remove(), { once: true }); v.src = `/f/${f.id}/film`; v.load();
  }, { once: true });
  const go = x => { if (v) { v.currentTime = x; v.play().catch(() => {}); } else open(jump(f, x), '_blank', 'noopener'); };
  s.addEventListener('click', e => { const b = e.target.closest('.shots button,.tc'); if (b) { e.stopPropagation(); go(+b.dataset.t); } });
  if (v && t) v.addEventListener('loadedmetadata', () => go(t), { once: true }); else if (t && !v) { $('.still', s).href = jump(f, t); go(t); }
}
