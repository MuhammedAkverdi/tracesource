self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (new URL(event.request.url).pathname === '/api/sw')
    event.respondWith(Promise.resolve(new Response('A7_SW_HANDLED', { status: 200 })));
});
