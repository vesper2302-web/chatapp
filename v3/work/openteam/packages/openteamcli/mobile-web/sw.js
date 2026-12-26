// Xingyu v3 Offline-Capable Service Worker (inspired by Qushui PWA)
const CACHE_NAME = 'xingyu-v3-shell-r1';
const VENDOR_CACHE = 'xingyu-v3-vendor-r1';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/avatar-gpt.png',
  '/avatar-gemini.png',
  '/avatar-deepseek.png',
  '/avatar-dsh.svg',
  '/rich-render.js',
  '/idb-cache.js',
  '/vendor/katex.css',
  '/vendor/marked.js',
  '/vendor/purify.js',
  '/vendor/katex.js',
  '/vendor/highlight.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k !== CACHE_NAME && k !== VENDOR_CACHE).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache live API calls
  if (url.pathname.startsWith('/v1/')) {
    event.respondWith(fetch(req));
    return;
  }

  // Cache-first for immutable vendor libraries & fonts (KaTeX, Highlight.js, Marked, DOMPurify)
  if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/desktop/vendor/')) {
    event.respondWith(
      caches.open(VENDOR_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // Network-first with cache fallback for HTML / JS / CSS so updates arrive immediately AND offline still opens!
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('/index.html');
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
  );
});
