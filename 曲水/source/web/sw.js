/* 离线也能打开。V 和 SHELL 由主机写在最前面。 */
const APP = 'app-' + V, KEEP = 'media';
self.addEventListener('install', e => e.waitUntil((async () => { const c = await caches.open(APP); await Promise.all(SHELL.map(async u => { const r = await fetch(u, { cache: u === '/' ? 'reload' : 'default' }); if (r.ok && !r.redirected) await c.put(u, r); else if (u !== '/') throw new Error(u); })); await self.skipWaiting(); })()));
self.addEventListener('activate', e => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== APP && k !== KEEP) await caches.delete(k); await self.clients.claim(); })()));

/* 主机睡着时不会有回音，等一小会儿就先用上次的；是自己要求刷新的，多等等新的。只存和自己同一版的，新版的由新版自己存。 */
const late = ms => new Promise((_, no) => setTimeout(no, ms));
async function page(req) {
  const c = await caches.open(APP), old = await c.match('/');
  const net = fetch(req).then(r => { if (r.ok && !r.redirected) { const k = r.clone(); k.clone().text().then(t => t.includes(`/a/${V}/`) && c.put('/', k)).catch(() => {}); } return r; });
  try { const r = await (old ? Promise.race([net, late(req.cache === 'default' ? 700 : 4000)]) : net); return r.status < 500 ? r : old || r; } catch { return old || Response.error(); }
}
async function asset(req) { const hit = await caches.match(req); if (hit) return hit; const r = await fetch(req); if (r.ok && req.url.includes('/a/' + V + '/')) (await caches.open(APP)).put(req, r.clone()); return r; }
let n = 0;
async function media(req) {
  const c = await caches.open(KEEP), hit = await c.match(req); if (hit) return hit;
  const r = await fetch(req); if (r.status === 200) { c.put(req, r.clone()).catch(() => {}); if (++n % 40 === 0) { const L = await c.keys(); for (const k of L.slice(0, Math.max(0, L.length - 600))) c.delete(k); } }
  return r;
}
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url); if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (r.mode === 'navigate') { if (u.pathname === '/' && !u.search) e.respondWith(page(r)); }
  else if (u.pathname.startsWith('/a/')) e.respondWith(asset(r));
  else if (/^\/f\/[^/]+\/(thumb|poster|view|page-\d+|frame-\d+)$/.test(u.pathname) && !r.headers.has('range')) e.respondWith(media(r));
});

/* 提醒：内容和 iOS 自己认的格式一样 */
self.addEventListener('push', e => { let o = {}; try { o = e.data.json().notification || {}; } catch {} e.waitUntil(Promise.all([self.registration.showNotification(o.title || '曲水', { body: o.body, tag: o.tag, renotify: !!o.tag, icon: `/a/${V}/icons/192.png`, badge: `/a/${V}/icons/badge.png`, data: o.navigate }), o.app_badge && navigator.setAppBadge?.(+o.app_badge)])); });
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil((async () => { const to = e.notification.data || '/', L = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }), w = L.find(x => x.focused) || L[0]; if (w) { await w.focus(); w.postMessage({ open: decodeURIComponent(to.split('#')[1] || '') }); } else await self.clients.openWindow(to); })()); });
