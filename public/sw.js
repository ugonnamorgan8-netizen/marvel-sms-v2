// Marvel SMS service worker — offline app shell + last-seen data for read-only offline use.
const VERSION = 'v3.2.0';
const SHELL = `marvel-shell-${VERSION}`;
const API = 'marvel-api';
const ASSETS = [
  '/', '/css/app.css', '/js/app.js', '/js/core.js', '/js/icons.js', '/js/state.js', '/manifest.webmanifest',
  '/js/views/auth.js', '/js/views/home.js', '/js/views/students.js', '/js/views/staff.js', '/js/views/sessions.js',
  '/js/views/payments.js', '/js/views/cbt.js', '/js/views/certificates.js', '/js/views/inbox.js', '/js/views/reports.js',
  '/js/views/oversight.js', '/js/views/settings.js', '/js/views/system.js', '/js/views/profile.js',
  '/js/views/designer.js', '/js/views/enquiries.js',
  '/icons/logo-128.jpg', '/icons/icon-192.png', '/icons/favicon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('marvel-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (url.origin !== location.origin || req.method !== 'GET') return;

  // API: network first; keep a copy of safe JSON reads so pages still open offline.
  if (url.pathname.startsWith('/api/')) {
    const cacheable = !/\.(pdf|csv)$|\/uploads\/|\/backup|\/public\//.test(url.pathname);
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (cacheable && res.ok) {
            const copy = res.clone();
            caches.open(API).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const hit = cacheable && (await caches.match(req, { cacheName: API }));
          return hit || new Response(JSON.stringify({ error: 'You are offline' }), { status: 504, headers: { 'Content-Type': 'application/json' } });
        })
    );
    return;
  }

  // Navigation → app shell
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/')));
    return;
  }

  // Static: stale-while-revalidate
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'clear-api') caches.delete(API);
});
