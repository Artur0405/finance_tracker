const cacheName = 'finance-tracker-shell-v5';
const shell = [
  '/',
  '/index.html',
  '/styles.css',
  '/app.mjs',
  '/entry.mjs',
  '/passkey/client.js',
  '/passkey/utils.js',
  '/storage.mjs',
  '/ledger.mjs',
  '/icon.png',
  '/icon-192.png',
  '/manifest.webmanifest',
];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell)));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) => k.startsWith('finance-tracker-shell-') && k !== cacheName,
            )
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method === 'GET' &&
    url.origin === location.origin &&
    shell.includes(url.pathname)
  ) {
    event.respondWith(
      caches
        .open(cacheName)
        .then(
          async (cache) =>
            (await cache.match(url.pathname)) || fetch(event.request),
        ),
    );
  }
});
