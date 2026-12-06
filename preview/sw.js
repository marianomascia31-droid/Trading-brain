importScripts('./pwa-assets.js');

const scope = self.registration.scope;
const prefix = 'trading-brain-shell|' + scope + '|';
const cacheName = prefix + BUILD_VERSION;
const shell = new URL('./index.html', scope).href;
const shellUrls = new Set(ASSETS.map(path => new URL(path, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll([...shellUrls].map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(name => name.startsWith(prefix) && name !== cacheName).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const target = new URL(scope);
  if (url.origin !== target.origin || !url.href.startsWith(scope)) return;
  const entry = request.mode === 'navigate' && (url.pathname === target.pathname || url.pathname === new URL(shell).pathname);
  if (!entry && !shellUrls.has(url.href)) return;
  event.respondWith(caches.open(cacheName).then(async cache =>
    (await cache.match(entry ? shell : url.href)) ?? fetch(request)));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const window = clients.find(client => client.url.startsWith(scope));
    if (window) await window.focus();
    else await self.clients.openWindow(scope);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'activate-release' && event.source?.url?.startsWith(scope)) event.waitUntil(self.skipWaiting());
});
