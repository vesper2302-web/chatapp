/* 说完了提醒一声。曲水自己的窗口走系统通知，手机和浏览器走推送。 */
import { S } from './store.js';
import { call, dev, hear } from './net.js';
import { ios } from './util.js';

export const host = window.chrome?.webview || null;
const push = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const home = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const flag = v => { try { return v === undefined ? localStorage.notice : (localStorage.notice = v); } catch {} };

/* 现在是开是关；不能开的话，为什么。 */
export async function look() {
  if (host) return { on: flag() !== '0' };
  if (!isSecureContext) return { on: false, no: '这样连接没有加密，不能提醒。改用 Tailscale 的地址就可以' };
  if (ios && !home()) return { on: false, no: '先在 Safari 里点“分享 → 添加到主屏幕”，再从图标打开' };
  if (!push()) return { on: false, no: '这个浏览器不支持提醒' };
  if (Notification.permission === 'denied') return { on: false, no: '系统里关掉了，要到系统设置里允许曲水发通知' };
  const reg = await navigator.serviceWorker.getRegistration(), sub = await reg?.pushManager.getSubscription().catch(() => null);
  return { on: !!sub && flag() !== '0' };
}
export async function turn(on) {
  flag(on ? '1' : '0'); if (host) return;
  if (!on) { const reg = await navigator.serviceWorker.getRegistration(), sub = await reg?.pushManager.getSubscription(); await call('push.off', { dev, endpoint: sub?.endpoint }); await sub?.unsubscribe(); return; }
  if (await Notification.requestPermission() !== 'granted') { flag('0'); throw new Error('没有允许提醒'); }
  const reg = await navigator.serviceWorker.ready, key = Uint8Array.from(atob(S.sys.push.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription(); if (sub && !same(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  try { sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); } catch { flag('0'); throw new Error('没有连上系统的推送服务，换个网络再试'); }
  await call('push.on', { dev, base: location.origin, sub: sub.toJSON() });
}
const same = (a, b) => a && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i]);
/* 换过主机或钥匙以后，悄悄续上。 */
hear('ready', async () => { if (host || flag() !== '1' || !push() || Notification.permission !== 'granted') return; try { const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription(); sub ? await call('push.on', { dev, base: location.origin, sub: sub.toJSON() }) : await turn(true); } catch {} });
hear('done', o => { if (host && !o.mute && flag() !== '0' && (document.hidden || !document.hasFocus())) host.postMessage({ t: 'note', title: o.title, text: o.text, conv: o.conv }); });
