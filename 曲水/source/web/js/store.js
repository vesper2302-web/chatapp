/* 本机留一份：主机不在也能看。内存里一份用来画，IndexedDB 里一份用来过夜。 */
export const S = { ais: new Map, convs: new Map, msgs: new Map, files: new Map, low: {}, rev: 0, hub: null, sys: null, me: 'local', link: 'wait', out: [], v: null };
const KINDS = ['ais', 'convs', 'files', 'msgs'];
const by = new Map();                       // 会话 -> 按次序排好的消息
export const local = new Map();             // 刚发出、主机还没回话的
export const shots = new Map();             // 文件编号 -> 本机预览，免得换成缩略图时闪一下
const fans = new Set();
export const on = fn => (fans.add(fn), fn);

/* ---- 变化：攒到一帧里一起说 */
let pend = null;
function note(kind, conv) {
  if (!pend) { pend = { kinds: new Set, convs: new Set }; (document.hidden ? f => setTimeout(f, 30) : requestAnimationFrame)(flush); }
  pend.kinds.add(kind); if (conv) pend.convs.add(conv);
}
export function flush() { const p = pend; pend = null; if (p) for (const f of fans) f(p); }
export const poke = (kind, conv) => note(kind, conv);

/* ---- 取用 */
export const ais = () => [...S.ais.values()].filter(a => !a.gone).sort((a, b) => a.sort - b.sort);
export const ai = id => S.ais.get(id) || { id, name: '一位 AI', glyph: 'any' };
export const convs = () => [...S.convs.values()].sort((a, b) => (b.pin || 0) - (a.pin || 0) || (b.touched || 0) - (a.touched || 0));
export function msgs(conv) {
  let L = by.get(conv);
  if (!L) {
    const low = S.low[conv] || 0; L = [];
    for (const m of S.msgs.values()) if (m.conv === conv && m.seq >= low) L.push(m);
    L.sort((a, b) => a.seq - b.seq);
    for (const m of local.values()) if (m.conv === conv && !S.msgs.has(m.id)) L.push(m);
    by.set(conv, L);
  }
  return L;
}
/* 一轮 = 我的一句，加上接着说的几位。 */
export function rounds(conv) {
  const out = [], seen = new Map();
  for (const m of msgs(conv)) {
    let r = seen.get(m.round);
    if (!r) { r = { id: m.round, me: null, topic: null, says: [], at: m.at }; seen.set(m.round, r); out.push(r); }
    if (m.by === 'me') r.me = m; else if (m.by === 'topic') r.topic = m; else r.says.push(m);
  }
  return out;
}
export const names = ids => ids.map(i => ai(i).name).join('、');

/* ---- 写入 */
const dirty = new Map();
export function apply(pack) {
  for (const k of KINDS) for (const r of pack[k] || []) {
    const T = S[k], old = T.get(r.id);
    if (old && old.rev > r.rev) continue;
    if (r.gone && k !== 'ais') { T.delete(r.id); dirty.set(k + ':' + r.id, null); }
    else { T.set(r.id, r); dirty.set(k + ':' + r.id, r); }
    if (k === 'msgs') { by.delete(r.conv); local.delete(r.id); note(k, r.conv); }
    else note(k, k === 'convs' ? r.id : r.conv || old?.conv);
  }
  if (pack.low) { Object.assign(S.low, pack.low); for (const c in pack.low) by.delete(c); meta('low', S.low); }
  if (pack.rev) meta('rev', S.rev = pack.rev);
  save();
}
export function addLocal(m) { local.set(m.id, { ...m, local: 1, seq: 9e15 + local.size }); by.delete(m.conv); note('msgs', m.conv); }
export function dropLocal(id) { const m = local.get(id); if (m) { local.delete(id); by.delete(m.conv); note('msgs', m.conv); } }
/* 先从眼前拿掉，主机答应了才真删；没送到就原样放回来。 */
export function hide(ids) { const L = ids.map(i => S.msgs.get(i)).filter(Boolean); for (const m of L) { S.msgs.delete(m.id); by.delete(m.conv); note('msgs', m.conv); } return L; }
export function show(L) { for (const m of L) if (!S.msgs.has(m.id)) { S.msgs.set(m.id, m); by.delete(m.conv); note('msgs', m.conv); } }
export function reset() {
  for (const k of KINDS) S[k].clear();
  by.clear(); S.low = {}; S.rev = 0; dirty.clear(); wipe = true; save();
  for (const k of KINDS) note(k);
}

/* ---- IndexedDB。打不开就只用内存。 */
let db = null, wipe = false, timer = 0, rang = 0;
const ask = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export function meta(k, v) { dirty.set('=' + k, v); save(); }
function save() { if (db && !timer) timer = setTimeout(write, 250); }
export function write() {
  clearTimeout(timer); timer = 0;
  if (!db || (!dirty.size && !wipe)) return;
  const had = new Map(dirty), all = wipe;
  try {
    const t = db.transaction('kv', 'readwrite', { durability: 'relaxed' }), s = t.objectStore('kv');
    t.onabort = () => { wipe ||= all; for (const [k, v] of had) if (!dirty.has(k)) dirty.set(k, v); };        // 没写成的并回来，下次一起写
    if (wipe) { s.clear(); wipe = false; meta0(s); }
    for (const [k, v] of dirty) v === null || v === undefined ? s.delete(k) : s.put(v, k);
    dirty.clear();
  } catch { db = null; redial(); }
}
const meta0 = s => { for (const [k, v] of [['hub', S.hub], ['out', S.out]]) if (v) s.put(v, '=' + k); };
const dial = () => new Promise((ok, no) => {
  const r = indexedDB.open('qushui', 1); r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('blobs'); };
  r.onerror = r.onblocked = () => no(r.error); r.onsuccess = () => { const d = r.result; d.onversionchange = () => { d.close(); if (db === d) db = null; }; d.onclose = () => { if (db === d) { db = null; redial(); } }; ok(d); };
});
/* iPhone 会在后台把连接收走：重新接上，攒着的补写进去。 */
function redial() { if (db || Date.now() - rang < 3000) return; rang = Date.now(); dial().then(d => { db = d; save(); }, () => {}); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) redial(); });
export async function open() {
  try {
    db = await Promise.race([dial(), new Promise((_, no) => setTimeout(no, 2500))]);
    const s = db.transaction('kv').objectStore('kv'), [keys, vals] = await Promise.all([ask(s.getAllKeys()), ask(s.getAll())]);
    keys.forEach((k, i) => {
      if (k[0] === '=') { S[k.slice(1)] = vals[i]; return; }
      const j = k.indexOf(':'); S[k.slice(0, j)]?.set(k.slice(j + 1), vals[i]);
    });
  } catch { db = null; }
}
/* 还没传完的文件，刷新页面也不丢。 */
const blobs = async (mode, fn) => { if (!db) return; try { return await ask(fn(db.transaction('blobs', mode).objectStore('blobs'))); } catch {} };
export const keepBlob = (id, f) => blobs('readwrite', s => s.put(f, id));
export const getBlob = id => blobs('readonly', s => s.get(id));
export const dropBlob = id => blobs('readwrite', s => s.delete(id));
