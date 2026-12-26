/* 语音输入：声音只送到自己的主机上识别。说完放进输入框，或者直接发出。 */
import { S } from './store.js';
import { $, $$, el, esc, toast, wait } from './util.js';
import { add, focus, send } from './composer.js';
import { call } from './net.js';

const bar = $('#voice'), said = $('#heard'), bars = $('#bars');
let rec = null;
export const on = () => !!rec;
bars.innerHTML = '<i></i>'.repeat(34);
const levels = Array(34).fill(0);
function show() { const t = rec.done, p = rec.part; said.classList.toggle('idle', !t && !p); said.innerHTML = t || p ? `${esc(t)}<span>${esc(p)}</span>` : esc(!rec.live ? '正在打开麦克风' : rec.over ? '正在转成文字' : rec.load ? '在听，先说着，文字马上跟上' : '在听，说吧'); said.scrollTop = 1e6; }

export async function start() {
  if (rec) return;
  if (!navigator.mediaDevices?.getUserMedia) return toast(isSecureContext ? '这个浏览器不让用麦克风' : '这样连接没有加密，浏览器不让用麦克风。改用 Tailscale 的地址就可以');
  if (S.link !== 'on') return toast('还没连上主机。语音是在主机上识别的');
  const v = S.sys?.voice; if (v && !v.ready) return need(v);
  const r = rec = { done: '', part: '', q: [], live: false }; levels.fill(0); bar.hidden = false; show();
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    try { r.ctx = new Ctx({ sampleRate: 16000, latencyHint: 'interactive' }); } catch { r.ctx = new Ctx(); }
    r.ctx.resume?.()?.catch(() => {});
    const worklet = r.ctx.audioWorklet.addModule(new URL('./ear.js', import.meta.url)); worklet.catch(() => {});
    r.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await worklet; if (rec !== r) return shut(r);
    let src; try { src = r.ctx.createMediaStreamSource(r.stream); } catch { r.ctx.close(); r.ctx = new Ctx(); await r.ctx.audioWorklet.addModule(new URL('./ear.js', import.meta.url)); src = r.ctx.createMediaStreamSource(r.stream); }
    const node = new AudioWorkletNode(r.ctx, 'ear', { numberOfInputs: 1, numberOfOutputs: 1 });
    node.port.onmessage = e => { const { pcm, level } = e.data; if (r.ws?.readyState === 1) r.ws.send(pcm); else if (r.q.length < 100) r.q.push(pcm); if (rec === r && !r.over) { levels.shift(); levels.push(Math.min(1, Math.pow(level * 7, .62))); $$('i', bars).forEach((b, i) => { b.style.transform = `scaleY(${(.1 + levels[i] * .9).toFixed(2)})`; }); } };
    src.connect(node); node.connect(r.ctx.destination);
    r.live = true; show(); r.ctx.resume?.()?.catch(() => {});
    const cut = () => { if (rec === r && !r.over) end(true); };              // 来电话、叫出 Siri 会把麦克风拿走：听到的先放进输入框
    r.ctx.onstatechange = () => { if (r.ctx && r.ctx.state !== 'running') cut(); }; r.stream.getTracks()[0].onended = cut;
  } catch (e) {
    shut(r); if (rec === r) close();
    return toast({ NotAllowedError: '麦克风没有打开。到浏览器或系统设置里允许一下', NotFoundError: '没有找到麦克风', NotReadableError: '麦克风正被别的程序占用' }[e.name] || '麦克风没有打开');
  }
  const ws = r.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/voice`);
  ws.onopen = () => { for (const p of r.q) ws.send(p); r.q = []; };
  ws.onmessage = e => {
    const o = JSON.parse(e.data);
    if (o.t === 'part') r.part = o.text; else if (o.t === 'end') { r.done = join(r.done, o.text); r.part = ''; }
    else if (o.t === 'load' || o.t === 'on') r.load = o.t === 'load';
    else if (o.t === 'bye') r.bye?.(); else if (o.t === 'none') { end(false); need(S.sys.voice); }
    if (rec === r) show();
  };
  ws.onclose = () => { r.bye?.(); if (rec === r && !r.over) { toast('和主机断开了，听到的先放进输入框'); end(true); } };
}
const join = (a, b) => a && b && /[A-Za-z0-9,.!?]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? a + ' ' + b : a + b;
function shut(r) { r.stream?.getTracks().forEach(t => t.stop()); r.ctx?.close?.().catch(() => {}); r.stream = r.ctx = null; }
function close() { rec = null; bar.hidden = true; }
export async function end(keep, now) {
  const r = rec; if (!r) return;
  if (r.over) { if (!keep) { r.drop = true; r.bye?.(); } return; }          // 最后一句还没认完就点了叉：不要了
  r.over = true; shut(r);
  if (keep && r.ws?.readyState === 1) { const bye = new Promise(ok => r.bye = ok); r.ws.send('{"t":"stop"}'); show(); await Promise.race([bye, wait(20000)]); }       // 刚开机时模型要装载几秒，等得起；断线会提前结束
  r.ws?.close(); if (rec === r) close(); if (!keep || r.drop) return;
  const t = join(r.done, r.part).trim(); if (!t) return toast('没有听到声音');
  add(t); if (now) send(); else focus();
}
$('#voiceX').onclick = () => end(false);
$('#voiceOk').onclick = () => end(true);
$('#voiceGo').onclick = () => end(true, true);
document.addEventListener('keydown', e => { if (rec && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopImmediatePropagation(); end(true, true); } }, true);

/* 主机上还没有听写模型。 */
function need(v) {
  if (v.at !== null && v.at !== undefined) return toast(`听写组件正在下载，${v.at}%`);
  toast(`语音在主机上识别，要先取一次听写组件，约 ${Math.round(v.size / 1048576)} MB`, () => call('voice.get').then(() => toast('开始下载，好了就能用'), e => toast(e.message)), '下载');
}
