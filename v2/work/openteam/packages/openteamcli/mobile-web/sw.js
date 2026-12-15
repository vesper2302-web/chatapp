self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  // Always hit network so chat updates and UI edits take effect immediately.
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
