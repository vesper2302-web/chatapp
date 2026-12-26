/* 右边的面板：聊天详情、接入方式、新的聊天、设置、手机怎么连。一次只打开一页，能退回上一页。 */
import { S, ai, ais, msgs, names, on } from './store.js';
import { $, $$, app, calm, el, esc, ic, layer, num, phone, toast, when } from './util.js';
import { call, hear } from './net.js';
import { av, cid, open, topic } from './feed.js';
import { card, file, filmCard, thumb } from './files.js';
import { view } from './light.js';
import { remove } from './list.js';
import { page } from './touch.js';
import { look as noticeState, turn } from './notice.js';

const panel = $('#panel'); let stack = [], cur = null, off = null, tick = 0;
export function shut(now) {
  if (panel.hidden) return false; stack = []; cur = null; app.removeAttribute('data-panel'); clearInterval(tick); off?.(); off = null;
  if (now || calm.matches) { panel.hidden = true; panel.innerHTML = ''; return true; }
  panel.classList.add('out'); setTimeout(() => { if (!stack.length) { panel.hidden = true; panel.innerHTML = ''; } panel.classList.remove('out'); }, phone() ? 290 : 200); return true;
}
export function back() { if (stack.length < 2) return shut(); stack.pop(); paint(-1); return true; }
/* make 返回 { title, html, run(页), often } */
function sheet(make, deeper) { if (!deeper) stack = []; stack.push(make); paint(deeper ? 1 : 0); }
function paint(dir) {
  const v = cur = stack.at(-1)(); if (!v) return shut(); const s = phone(), deep = stack.length > 1, was = !panel.hidden && !panel.classList.contains('out');
  clearInterval(tick); if (v.often) tick = setInterval(() => { if (!document.hidden) v.often(); }, 4000);
  panel.classList.remove('out'); panel.hidden = false; app.setAttribute('data-panel', ''); panel.setAttribute('aria-label', v.title);
  panel.innerHTML = `<header>${deep || s ? `<button class="ib" data-b aria-label="返回">${ic('back')}</button>` : ''}<b>${esc(v.title)}</b>${s ? '' : `<button class="ib" data-x aria-label="关闭">${ic('x')}</button>`}</header><div class="in">${v.html}</div>`;
  const b = $('[data-b]', panel), x = $('[data-x]', panel); if (b) b.onclick = back; if (x) x.onclick = () => shut(); const i = $('.in', panel); v.run?.(i);
  if (was && dir && !calm.matches) i.animate([{ opacity: 0, transform: `translateX(${dir * 22}px)` }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  if (!off) off = layer(() => { off = null; const n = stack.length > 1; back(); if (n) off = layer(() => { off = null; back(); }); });
}
/* 数据变了就重画；正在填东西的时候不打扰。 */
function redo() {
  if (!cur || panel.hidden) return; const i = $('.in', panel), a = document.activeElement;
  if (i && (panel.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && !/^(radio|checkbox)$/.test(a.type) || $$('input:not([type=radio]):not([type=checkbox])', i).some(x => x.value !== x.defaultValue))) return;
  const v = stack.at(-1)(); if (!v) return shut(); if (v.html === cur.html) return; const y = i.scrollTop; cur = v; i.innerHTML = v.html; v.run?.(i); i.scrollTop = y;
}
on(p => { if (p.kinds.has('ais') || p.kinds.has('convs') || p.kinds.has('files')) redo(); }); hear('sys', redo); hear('link', redo);
const try1 = async (fn, b) => { if (b) b.disabled = true; try { return await fn(); } catch (e) { toast(e.message); } finally { if (b) b.disabled = false; } };
const tog = (k, on, t, d, dis) => `<label class="nolead"><span><b>${t}</b>${d ? `<small>${d}</small>` : ''}</span><input type="checkbox" class="sw" role="switch" data-k="${k}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''}></label>`;

/* ---- 接入方式的说法 */
const WAYS = {
  plan: ['使用你的 ChatGPT 套餐', '用现有的 Plus 或 Pro 额度，在主机上登录一次'], compat: ['兼容接口', '填一个地址和密钥，也可以指向本机模型'],
  key: { openai: ['API Key', '按用量计费'], gemini: ['API Key', '在 Google AI Studio 里获取'], deepseek: ['API Key', '在 DeepSeek 开放平台里获取，按用量计费'] } };
const VIAS = { openai: ['plan', 'key', 'compat'], gemini: ['key', 'compat'], deepseek: ['key', 'compat'], compat: ['compat'] };
const word = (a, v) => v === 'key' ? WAYS.key[a.kind] : WAYS[v];
const KEYS = { openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey', deepseek: 'https://platform.deepseek.com/api_keys' };
const short = a => a.ok ? { plan: 'ChatGPT 套餐', key: 'API Key', compat: '兼容接口' }[a.via] : '还没有接入';
const out = (url, t) => S.me === 'local' ? `<button class="lk" data-open="${url}">${t}${ic('out')}</button>` : `<a class="lk" href="${url}" target="_blank" rel="noopener noreferrer">${t}${ic('out')}</a>`;
document.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) call('open', { what: b.dataset.open }).catch(e => toast(e.message)); });
const model = a => { const w = a.ways?.[a.via] || {}; return (w.models || []).find(m => m.id === w.model)?.name || w.model; };

function can(a) {
  const g = [...S.ais.values()].some(x => x.kind === 'gemini' && x.ok && !x.gone && x.via === 'key'), notes = g ? ' Gemini 看完原片写的笔记' : '字幕或听写的文字';
  if (a.kind === 'gemini' && a.via === 'key') return { 图片: '直接看原图', 文件: 'PDF、Word、PPT、表格和代码都直接读', 视频: '直接看原片，看完给大家留一份带时间点的笔记' };
  if (a.kind === 'openai' && a.via !== 'compat') return { 图片: '直接看原图', 文件: 'PDF、表格和代码直接读，带图的 Word 和 PPT 先转成 PDF', 视频: `读${notes}，加主机截出的关键画面` };
  const m = a.ways?.[a.via] || {}, id = m.model || '', blind = a.via === 'key' && /pro/.test(id);
  if (blind) return { 图片: '这个模型看不了图，由别的 AI 先描述给它', 文件: '由主机先取出文字', 视频: `读${notes}` };
  if (a.kind === 'deepseek' && a.via === 'key') return { 图片: '直接看原图', 文件: 'PDF、Word、PPT 直接读，表格由主机先转成文字', 视频: `读${notes}，加主机截出的关键画面` };
  return { 图片: '模型能看图就看原图，看不了由别的 AI 描述', 文件: '由主机先取出文字', 视频: `读${notes}，能看图的再加关键画面` };
}

/* ---- 某一位的接入方式 */
const state = new Map(), quiet = new Map(), picked = new Map();         // 试连的结果；上次悄悄查的时间；正在看哪种方式
async function check(id, say) {
  if (!say) { if (Date.now() - (quiet.get(id) || 0) < 6e5) return; quiet.set(id, Date.now()); }
  await tryOut(id, ai(id).via, () => call('ai.check', { ai: id, say: say ? 1 : 0 }), say);
}
async function tryOut(id, via, fn, say) {
  const k = id + via; state.set(k, { c: 'wait0', t: '正在试连' }); mark(id); let o;
  try {
    o = await fn(); quiet.set(id, Date.now());
    state.set(k, o.bad ? { c: 'no', t: `没有接上：${o.bad.replace(/^的/, '')}`, why: o.why } : { c: '', t: `${say ? '接上了' : '连接正常'}${o.model ? ' · ' + o.model : ''}` });
  } catch (e) { say ? state.set(k, { c: 'no', t: e.message }) : state.delete(k); }
  mark(id); return o;
}
function line(a, v = picked.get(a.id) || a.via) { const s = state.get(a.id + v) || (a.ok && v === a.via ? { c: 'dim', t: '已经接入' } : null); return s ? `<p class="ok ${s.c}" data-st="${a.id}" title="${esc(s.why || '')}"><i></i><span>${esc(s.t)}</span></p>` : `<p class="ok" data-st="${a.id}" hidden><i></i><span></span></p>`; }
function mark(id) { const p = $(`[data-st="${id}"]`, panel); if (p) p.outerHTML = line(ai(id)); }

export function info(id, deeper) {
  const make = () => {
    const a = S.ais.get(id); if (!a || a.gone) return null;
    const V = VIAS[a.kind], v = picked.get(id) || a.via, w = a.ways?.[v] || {}, local = S.me === 'local', lan = S.me === 'lan', own = a.kind === 'compat', dm = 'dm-' + id;
    let form = '';
    if (v === 'plan') form = w.has ? `<p class="ok"><i></i><span>已登录${w.who ? ' · ' + esc(w.who) : ''}</span></p><div style="display:flex;gap:18px">${out('https://chatgpt.com/settings/usage', '看看用量')}<button class="lk" data-logout>退出登录</button></div>`
      : local ? `<button class="gptbtn" data-login><svg><use href="#g-gpt"/></svg>使用 ChatGPT 账号继续</button><p class="say2" data-tip>登录页会在浏览器里打开。登录后，额度从你的套餐里扣，账号信息只加密存在这台电脑上。</p>` : '<p class="say2">登录要在主机上做：在那台电脑的曲水里打开这一页，点“使用 ChatGPT 账号继续”。</p>';
    else if (lan) form = '<p class="say2">同一个 Wi-Fi 下的连接没有加密，密钥请在主机上填。</p>';
    else form = `<form data-key autocomplete="off">${v === 'compat' ? `<input class="name" name="base" placeholder="地址，比如 https://…/v1" value="${esc(w.base || '')}" inputmode="url" autocapitalize="off" spellcheck="false">` : ''}<div class="keyrow" ${v === 'compat' ? 'style="margin-top:8px"' : ''}><input class="name" name="key" type="password" placeholder="${w.has ? '已经填好，粘贴新的可以替换' : v === 'compat' ? '密钥，本机模型可以空着' : '把密钥粘贴到这里'}" autocomplete="new-password" autocapitalize="off" spellcheck="false"><button class="wide">接入</button></div></form>${v === 'key' ? `<div style="display:flex;gap:18px">${out(KEYS[a.kind], w.has ? '管理密钥' : '去拿一个')}${w.has ? '<button class="lk" data-forget>删掉密钥</button>' : ''}</div>` : ''}<p class="say2">密钥加密后只存在主机上，不会发给其他设备。</p>`;
    const rows = w.models || [], here = v === a.via && (w.has || w.base);
    return { title: own ? a.name : '接入方式', html: `
      <div class="hero">${av(id)}<span><b>${esc(a.name)}</b><small>${esc(a.from)}</small></span></div>
      ${V.length > 1 ? `<h5>怎么连到 ${esc(a.name)}</h5><div class="rows">${V.map(k => `<label><input type="radio" name="way" value="${k}" ${v === k ? 'checked' : ''}><span><b>${word(a, k)[0]}</b><small>${word(a, k)[1]}</small></span><em class="on">${k === a.via && a.ok ? '在用' : ''}</em></label>`).join('')}</div>` : '<h5>怎么连</h5>'}
      ${form}${line(a)}
      ${here ? `<h5>用哪个模型</h5>${rows.length ? `<label class="pickm"><select data-model aria-label="模型">${own ? '' : `<option value="">自动选合适的</option>`}${rows.map(m => `<option value="${esc(m.id)}" ${m.id === w.model ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}${w.model && !rows.some(m => m.id === w.model) ? `<option value="${esc(w.model)}" selected>${esc(w.model)}</option>` : ''}</select>${ic('next')}</label>` : v === 'compat' ? `<input class="name" data-model placeholder="模型名" value="${esc(w.model || '')}" autocapitalize="off" spellcheck="false">` : '<p class="say2" style="margin-top:0">连上以后，这里会列出能用的模型。</p>'}
      <h5>想多久再说</h5><div class="seg" role="radiogroup">${[['quick', '快一点'], ['auto', '自动'], ['deep', '多想想']].map(([k, t]) => `<button role="radio" data-think="${k}" aria-checked="${(a.think || 'auto') === k}">${t}</button>`).join('')}</div>` : ''}
      <h5>给它的内容，它怎么读</h5><dl class="can">${Object.entries(can({ ...a, via: v })).map(([k, t]) => `<div><dt>${k}</dt><dd>${t}</dd></div>`).join('')}</dl>
      ${own ? `<h5>名字</h5><input class="name" data-name value="${esc(a.name)}" maxlength="30">` : ''}
      <button class="wide q" data-dm>${cid === dm ? '开始新话题' : `和 ${esc(a.name)} 单独聊`}</button>${cid === dm ? '<button class="wide bad" data-del>删除这个聊天</button>' : own ? '<button class="wide bad" data-leave>请它离席</button>' : ''}`,
      run(b) {
        const f = $('[data-key]', b), set = o => try1(() => call('ai.set', { ai: id, ...o }));
        b.onchange = e => {
          const t = e.target;
          if (t.name === 'way') { picked.set(id, t.value); state.delete(id + t.value); const has = t.value === 'plan' ? a.ways?.plan?.has : a.ways?.[t.value]?.has || a.ways?.[t.value]?.base; if (has) set({ via: t.value }).then(() => { picked.delete(id); quiet.delete(id); check(id); }); t.blur(); redo(); }
          else if (t.matches('[data-model]')) set({ model: t.value.trim() }).then(() => { t.defaultValue = t.value; t.blur(); check(id, 1); });
          else if (t.matches('[data-name]')) set({ name: t.value }).then(() => { t.defaultValue = t.value; });
        };
        if (f) f.onsubmit = async e => {
          e.preventDefault(); const k = f.key.value.trim(), base = f.base?.value.trim(); if (v === 'key' && !k) return f.key.focus(); if (v === 'compat' && !base) return f.base.focus();
          const b1 = $('button', f); b1.disabled = true;
          const o = await tryOut(id, v, () => call('ai.join', { ai: id, via: v, ...(k ? { key: k } : {}), ...(v === 'compat' ? { base } : {}) }), 1); b1.disabled = false;
          if (!o || o.code === 'key') return f.isConnected && f.key.select();
          $$('input', f).forEach(i => { i.value = i.defaultValue; i.blur(); }); picked.delete(id); redo();
        };
        b.onclick = async e => {
          const t = e.target.closest('button'); if (!t) return;
          if (t.dataset.think) { $$('[data-think]', b).forEach(x => x.setAttribute('aria-checked', x === t)); return set({ think: t.dataset.think }); }
          if ('login' in t.dataset) return try1(async () => { const { url } = await call('ai.login', { ai: id }); const p = $('[data-tip]', b); if (p) p.innerHTML = `登录页已经在浏览器里打开，完成后这里会自己更新。没有看到？<a href="${esc(url)}" target="_blank" rel="noopener">点这里打开</a>`; }, t);
          if ('logout' in t.dataset) return try1(async () => { const o = await call('ai.logout', { ai: id }); state.delete(id + v); if (o.say) toast(o.say); }, t);
          if ('forget' in t.dataset) return try1(async () => { await call('ai.key', { ai: id, via: 'key', key: '' }); state.delete(id + v); }, t);
          if ('dm' in t.dataset) { if (cid === dm) { shut(); page(0); return topic(); } return try1(async () => { const { conv } = await call('conv.new', { members: [id] }); shut(); await until(() => S.convs.has(conv)); open(conv); page(0); }); }
          if ('del' in t.dataset) { shut(); return remove(dm); }
          if ('leave' in t.dataset) { if (!t.dataset.sure) { t.dataset.sure = 1; t.textContent = '再点一下，请它离席。说过的话会留着'; return; } return try1(async () => { await call('ai.del', { ai: id }); back(); }); }
        };
        if (a.ok && v === a.via && !state.has(id + v)) check(id);
      } };
  };
  if (!deeper) picked.delete(id); sheet(make, deeper);
}
const until = async (fn, ms = 4000) => { const t = Date.now(); while (!fn() && Date.now() - t < ms) await new Promise(r => setTimeout(r, 30)); };
hear('login', ({ ai: id, ok, say }) => { if (ok) { picked.delete(id); toast('GPT 已经接上'); check(id, 1); } else state.set(id + 'plan', { c: 'no', t: say || '登录没有完成' }); redo(); mark(id); });

/* ---- 这场聊天 */
export function about(id = cid) {
  const c0 = S.convs.get(id); if (!c0) return; if (c0.members.length === 1) return info(c0.members[0]);
  sheet(() => {
    const c = S.convs.get(id); if (!c) return null;
    const F = [...new Map(msgs(id).flatMap(m => (m.files || []).map(i => [i, { f: file(i), m }]))).values()].filter(x => x.f).reverse(), P = F.filter(x => x.f.kind === 'image').slice(0, 9), D = F.filter(x => x.f.kind !== 'image').slice(0, 8);
    return { title: '这场聊天', html: `
      <h5 class="first">名字</h5><input class="name" data-name value="${esc(c.name)}" placeholder="${esc(names(c.members))}" maxlength="60">
      <h5>在座</h5><div class="rows">${c.members.map(i => `<button data-ai1="${i}">${av(i)}<span><b>${esc(ai(i).name)}</b><small>${short(ai(i))}</small></span>${ic('next')}</button>`).join('')}<button data-swap><span class="lead">${ic('user')}</span><span><b>请人、换人</b></span>${ic('next')}</button></div>
      ${P.length ? `<h5>图片</h5><div class="media">${P.map(x => `<button class="pic" data-f="${x.f.id}" aria-label="看大图"><img src="${esc(thumb(x.f))}" alt="${esc(x.f.name)}" loading="lazy"></button>`).join('')}</div>` : ''}
      ${D.length ? `<h5>文件和视频</h5>${D.map(x => x.f.kind === 'video' ? filmCard(x.f) : card(x.f)).join('')}` : ''}
      <h5></h5><div class="rows">${tog('pin', c.pin, '置顶')}${tog('mute', c.mute, '不再提醒', '说完了也不发通知')}</div>
      <button class="wide q" data-topic>开始新话题</button><button class="wide bad" data-del>删除聊天</button>`,
      run(b) {
        b.onchange = e => { const t = e.target; if (t.matches('[data-name]')) try1(() => call('conv.set', { conv: id, name: t.value })).then(() => { t.defaultValue = t.value; t.blur(); }); else if (t.dataset.k) try1(() => call('conv.set', { conv: id, [t.dataset.k]: t.checked ? 1 : 0 })); };
        b.onclick = e => {
          const t = e.target.closest('button'); if (!t) return;
          if (t.dataset.ai1) return info(t.dataset.ai1, 1); if ('swap' in t.dataset) return swap(id);
          if (t.dataset.f) return view(file(t.dataset.f), t);
          if ('topic' in t.dataset) { shut(); page(0); return topic(); } if ('del' in t.dataset) { shut(); return remove(id); }
        };
      } };
  });
}
function swap(id) {
  sheet(() => { const c = S.convs.get(id); if (!c) return null; return { title: '请人、换人', html: `<div class="rows">${ais().map(a => `<label>${av(a.id)}<span><b>${esc(a.name)}</b><small>${short(a)}</small></span><input type="checkbox" value="${a.id}" ${c.members.includes(a.id) ? 'checked' : ''}></label>`).join('')}</div><p class="say2" data-tip>群聊至少要两位。</p><button class="wide">好了</button>`,
    run(b) { const got = () => $$('input:checked', b).map(i => i.value), w = $('.wide', b); b.onchange = () => { w.disabled = got().length < 2; };
      w.onclick = () => try1(async () => { const g = got(); await call('conv.set', { conv: id, members: [...c.members.filter(i => g.includes(i)), ...g.filter(i => !c.members.includes(i))] }); back(); }, w); } }; }, 1);
}

/* ---- 新的聊天 */
export function fresh() {
  sheet(() => ({ title: '新的聊天', html: `
    <h5 class="first">请谁来</h5><div class="rows">${ais().map(a => `<label>${av(a.id)}<span><b>${esc(a.name)}</b><small>${a.ok ? esc(a.from) : '还没有接入'}</small></span><input type="checkbox" value="${a.id}"></label>`).join('')}<button data-more><span class="lead">${ic('plus')}</span><span><b>再请一位</b><small>别家的模型，或者跑在你电脑上的</small></span>${ic('next')}</button></div>
    <div data-g hidden><h5>给它起个名字</h5><input class="name" data-name placeholder="空着就按话题自动起" maxlength="60"></div><p class="say2" data-tip>选一位是私聊，选两位以上是群聊。</p><button class="wide" disabled>开始</button>`,
    run(b) {
      const L = [], w = $('.wide', b);
      b.onchange = e => { if (e.target.type !== 'checkbox') return; const v = e.target.value, i = L.indexOf(v); i < 0 ? L.push(v) : L.splice(i, 1); w.disabled = !L.length; $('[data-g]', b).hidden = L.length < 2; $('[data-tip]', b).hidden = L.length > 0; w.textContent = L.length === 1 ? `和 ${ai(L[0]).name} 聊` : L.length ? `${num(L.length)}位一起聊` : '开始'; };
      $('[data-more]', b).onclick = () => more();
      w.onclick = () => try1(async () => { const { conv } = await call('conv.new', { members: L, name: $('[data-name]', b).value.trim() }); await until(() => S.convs.has(conv)); shut(); open(conv); page(0); }, w);
    } }));
}
const COMMON = [['Claude', 'https://api.anthropic.com/v1'], ['Grok', 'https://api.x.ai/v1'], ['Kimi', 'https://api.moonshot.cn/v1'], ['Kimi 国际站', 'https://api.moonshot.ai/v1'], ['通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['通义千问 国际站', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'], ['智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4'], ['智谱 GLM 国际站', 'https://api.z.ai/api/paas/v4'], ['豆包', 'https://ark.cn-beijing.volces.com/api/v3'], ['OpenRouter', 'https://openrouter.ai/api/v1'], ['本机的 Ollama', 'http://localhost:11434/v1'], ['本机的 LM Studio', 'http://localhost:1234/v1']];
function more() {
  if (S.me === 'lan') return toast('同一个 Wi-Fi 下的连接没有加密，请在主机上添加');
  sheet(() => ({ title: '再请一位', html: `
    <h5 class="first">从哪里来</h5><label class="pickm"><select data-pre aria-label="从哪里来"><option value="">自己填地址</option>${COMMON.map((c, i) => `<option value="${i}">${c[0]}</option>`).join('')}</select>${ic('next')}</label>
    <form autocomplete="off"><h5>名字</h5><input class="name" name="name1" placeholder="聊天里怎么称呼它" maxlength="30"><h5>接口</h5><input class="name" name="base" placeholder="地址，比如 https://…/v1" inputmode="url" autocapitalize="off" spellcheck="false"><input class="name" name="key" type="password" placeholder="密钥，本机模型可以空着" autocomplete="new-password"><button class="wide">请它入座</button></form><p class="say2">凡是兼容 OpenAI 接口的都可以。接上以后再选模型。</p>`,
    run(b) {
      const f = $('form', b); $('[data-pre]', b).onchange = e => { const c = COMMON[e.target.value]; if (!c) return; f.base.value = c[1]; const plain = x => x.replace(/^本机的 | 国际站$/g, ''); if (!f.name1.value || COMMON.some(x => plain(x[0]) === f.name1.value)) f.name1.value = plain(c[0]); f.key.focus(); };
      f.onsubmit = e => { e.preventDefault(); if (!f.name1.value.trim()) return f.name1.focus(); if (!f.base.value.trim()) return f.base.focus();
        try1(async () => { const { ai: id } = await call('ai.new', { name: f.name1.value.trim(), base: f.base.value.trim(), key: f.key.value.trim() }); await until(() => S.ais.has(id)); f.reset(); stack.pop(); info(id, 1); check(id, 1).then(redo); }, $('.wide', f)); };
    } }), 1);
}

/* ---- 设置 */
let note = null;
export function settings() {
  noticeState().then(n => { note = n; redo(); });
  sheet(() => {
    const s = S.sys || {}, local = S.me === 'local', look = localStorage.look || 'auto', v = s.voice || {}, dis = !local;
    return { title: '设置', html: `
      <p class="ok ${S.link === 'on' ? '' : 'no'}" style="margin-top:0"><i></i><span>${S.link !== 'on' ? '没有连上主机，先看看以前的' : local ? `主机就是这台电脑，${esc(s.name || '')}` : `主机是 ${esc(s.name || '')}`}</span></p>
      <h5>各位 AI</h5><div class="rows">${ais().map(a => `<button data-ai1="${a.id}">${av(a.id)}<span><b>${esc(a.name)}</b><small>${esc([short(a), a.ok && model(a)].filter(Boolean).join(' · '))}</small></span>${ic('next')}</button>`).join('')}<button data-more><span class="lead">${ic('plus')}</span><span><b>再请一位</b></span>${ic('next')}</button></div>
      <h5>这台设备</h5><div class="seg" role="radiogroup" aria-label="深浅">${[['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([k, t]) => `<button role="radio" data-look="${k}" aria-checked="${look === k}">${t}</button>`).join('')}</div>
      <div class="rows" style="margin-top:6px">${tog('notice', note?.on, '说完了提醒我', note?.no || '不在看的时候，发一条系统通知', !note || note.no)}</div>
      <h5>连接</h5><div class="rows"><button data-connect><span class="lead">${ic('phone')}</span><span><b>手机和平板怎么连</b><small>${s.tail?.url ? '已经接上 Tailscale' : s.lan?.on ? '同一个 Wi-Fi 下可以连' : '还没有打开'}</small></span>${ic('next')}</button></div>
      <h5>主机</h5><div class="rows">
        ${s.exe ? tog('auto', s.auto, '开机自动启动', dis ? '要在主机上改' : '', dis) : ''}${tog('awake', s.awake, '不让电脑自动睡着', '睡着以后，其他设备只能看存下来的内容')}
        <div class="nolead"><span><b>听写组件</b><small>${v.ready ? '已经装好，声音只在主机上识别' : v.bad ? esc(v.bad) : v.at !== null && v.at !== undefined ? `正在下载 ${v.at}%` : `说话转文字要用，约 ${Math.round((v.size || 163e6) / 1048576)} MB`}</small></span>${v.ready || (v.at !== null && v.at !== undefined) ? '' : '<button class="lk" data-voice>下载</button>'}</div>
        <div class="nolead"><span><b>视频组件</b><small>yt-dlp ${esc(s.film || '')}。取不到网站上的视频时，更新一下</small></span><button class="lk" data-film>更新</button></div>
        <div class="nolead"><span><b>用 Office 排版</b><small>${s.office ? 'Word 和 PPT 能按原样看，图也不会漏' : '没有找到 Office，Word 和 PPT 只取文字'}</small></span></div>
        ${local ? `<button data-data><span class="lead">${ic('folder')}</span><span><b>聊天和文件存在哪里</b><small>每天自动备份一次，留七份</small></span>${ic('out')}</button>` : ''}</div>
      <p class="say2">曲水 ${esc(s.v || '')}。更新只在主机上装一次，其他设备打开就是新的${local ? '：把更新包拖进聊天窗口就行' : ''}。</p>${s.broken ? '<p class="ok no"><i></i><span>原来的密钥打不开了，请重新填一次</span></p>' : ''}`,
      run(b) {
        b.onchange = e => { const t = e.target, k = t.dataset.k; if (k === 'notice') return try1(async () => { try { await turn(t.checked); } finally { note = await noticeState(); t.checked = note.on; } }); if (k) try1(() => call('set', { [k]: t.checked ? 1 : 0 })).then(o => { if (!o) t.checked = !t.checked; }); };
        b.onclick = e => {
          const t = e.target.closest('button'); if (!t) return;
          if (t.dataset.ai1) return info(t.dataset.ai1, 1); if ('more' in t.dataset) return more(); if ('connect' in t.dataset) return connect();
          if (t.dataset.look) { try { t.dataset.look === 'auto' ? delete localStorage.look : localStorage.look = t.dataset.look; } catch {} window.setLook(); $$('[data-look]', b).forEach(x => x.setAttribute('aria-checked', x === t)); return; }
          if ('voice' in t.dataset) return try1(() => call('voice.get'), t); if ('data' in t.dataset) return try1(() => call('open', { what: 'data' }));
          if ('film' in t.dataset) return try1(async () => { t.textContent = '正在更新'; try { const o = await call('film.update'); toast(o.same ? '已经是最新的' : `更新到 ${o.v}，下次启动时换上`); } finally { t.textContent = '更新'; } }, t);
        };
      } };
  });
}

/* ---- 手机和平板怎么连 */
let codes = {};
function connect() {
  codes = {}; const seen = () => call('tail.look').catch(() => {}); seen();
  sheet(() => {
    const s = S.sys || {}, t = s.tail || {}, l = s.lan || {}, local = S.me === 'local', run = t.run === 'Running', q = c => `<svg class="qr" viewBox="0 0 ${c.qr.n} ${c.qr.n}" shape-rendering="crispEdges" role="img" aria-label="二维码"><path d="${c.qr.d}"/></svg>`;
    if (t.url && local && !codes.tail) call('pair', { way: 'tail' }).then(o => { codes.tail = o; redo(); }, () => {});
    return { title: '手机和平板怎么连', often: seen, html: `
      <h5 class="first">在哪里都能连</h5><p class="say2" style="margin-top:0">用 Tailscale 把你自己的几台设备连成一个专用网络，全程加密，不经过公网公开。语音、安装到桌面、提醒都能用。</p>
      <ol class="steps" style="margin-top:16px"><li class="${run ? 'done' : ''}">在这台电脑上装好 Tailscale 并登录${run ? '' : `<small>${t.has ? '已经装了，还没有登录或没有打开' : '个人使用免费'}</small>${local ? out('https://tailscale.com/download', '打开下载页') : ''}`}</li><li>在手机、平板、Mac 上也装一个，登录同一个账号</li><li class="${t.url ? 'done' : ''}">${t.url ? '曲水已经接进去了' : `把曲水接进去${t.need ? '<small>第一次用，要在网页上点一下同意，然后再点一次“接上”</small>' : ''}${t.bad ? `<small>${esc(t.bad)}</small>` : ''}`}${t.need && !t.url && local ? out(t.need, '去网页上同意') : ''}${local && !t.url ? `<button class="wide" data-on ${run ? '' : 'disabled'} style="margin-top:10px">接上</button>` : ''}</li><li>用手机扫码打开，再“添加到主屏幕”<small>以后从桌面图标进来，和普通应用一样</small></li></ol>
      ${codes.tail ? q(codes.tail) : ''}${t.url ? `<span class="url">${esc(t.url)}</span>` : ''}
      <h5 style="margin-top:34px">只在家里用</h5><div class="rows">${tog('lan', l.on, '同一个 Wi-Fi 下直接连', local ? '不用装别的。不加密，所以手机上不能用语音和提醒' : '要在主机上改', !local)}</div>
      ${l.on && local ? `${codes.lan ? `${q(codes.lan)}<b class="codeb">${codes.lan.code}</b><span class="url">${esc(codes.lan.url)}</span><p class="say2">扫码就能进，或者在浏览器里打开上面的地址，填这六位数字。十分钟内有效，只能用一次。Windows 第一次会问要不要放行，选“专用网络”。</p>` : ''}<button class="wide q" data-code>${codes.lan ? '换一个配对码' : '显示配对码'}</button>
      ${l.devs?.length ? `<h5>配对过的设备</h5><div class="rows">${l.devs.map(d => `<div class="nolead"><span><b>${esc(d.name || '一台设备')}</b><small>${when(d.at, 1)} 配对</small></span><button class="lk" data-drop="${d.id}">移除</button></div>`).join('')}</div>` : ''}` : ''}`,
      run(b) {
        b.onchange = e => { const t = e.target; if (t.dataset.k === 'lan') { codes.lan = null; try1(() => call('set', { lan: t.checked ? 1 : 0 })).then(o => { if (!o) t.checked = !t.checked; }); } };
        b.onclick = e => { const t = e.target.closest('button'); if (!t) return;
          if ('on' in t.dataset) return try1(() => call('tail.on'), t); if ('code' in t.dataset) return try1(async () => { codes.lan = await call('pair', { way: 'lan' }); redo(); }, t); if (t.dataset.drop) return try1(() => call('device.del', { dev: t.dataset.drop }), t); };
      } };
  }, !panel.hidden && stack.length ? 1 : 0);
}
export const phoneHelp = connect;

/* ---- 第一次用 */
export function welcome(ids) {
  const L = ids.map(ai), here = L.filter(a => a.ok);
  const e = el(`<div class="hello"><b>${here.length ? `${esc(names(here.map(a => a.id)))} 已经入座` : '请他们入座'}</b><p>${here.length ? '现在就可以开始聊，其余的什么时候接都行。' : '先接入一位就能开始聊，其余的以后再说。'}</p><div class="rows">${L.map(a => `<button data-ai1="${a.id}">${av(a.id)}<span><b>${esc(a.name)}</b><small>${a.ok ? short(a) : { openai: '用 ChatGPT 套餐，或者 API Key', gemini: '用 API Key，看视频靠它', deepseek: '用 API Key' }[a.kind] || '兼容接口'}</small></span><em class="${a.ok ? '' : 'on'}">${a.ok ? '已接入' : '接入'}</em></button>`).join('')}</div></div>`);
  e.onclick = x => { const b = x.target.closest('[data-ai1]'); if (b) info(b.dataset.ai1); }; return e;
}
