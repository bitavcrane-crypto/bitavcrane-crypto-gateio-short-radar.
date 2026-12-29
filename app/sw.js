// Кешуємо лише оболонку застосунку. Ринкові дані ніколи не кешуються: завжди свіжі або UNAVAILABLE.
const V = 'cra-v1.17.3';
const SHELL = ['./', 'index.html', 'core.js', 'app.js', 'pump.js', 'vk07.js', 'vk3.js', 'vk08.js', 'claude.js', 'whales.js', 'claude-link.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return; // біржові запити йдуть напряму в мережу
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return; // ончейн-проксі: завжди свіже, не кешуємо
  e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(V).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.matchAll({ type: 'window' }).then((cs) => (cs[0] ? cs[0].focus() : self.clients.openWindow('./')))); });
