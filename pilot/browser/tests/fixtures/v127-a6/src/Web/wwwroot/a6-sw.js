self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (new URL(event.request.url).pathname === '/api/history')
    event.respondWith(Promise.resolve(new Response('A6_SW_HANDLED', { status: 200 })));
});
