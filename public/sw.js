// Marvel SMS service worker — offline app shell + last-seen data for read-only offline use.
const VERSION = 'v3.8.0';
const SHELL = `marvel-shell-${VERSION}`;
const API = 'marvel-api';
const ASSETS = [
  '/', '/css/app.css', '/js/app.js', '/js/core.js', '/js/icons.js', '/js/state.js', '/manifest.webmanifest',
  '/js/views/auth.js', '/js/views/home.js', '/js/views/students.js', '/js/views/staff.js', '/js/views/sessions.js',
  '/js/views/payments.js', '/js/views/cbt.js', '/js/views/certificates.js', '/js/views/mycert.js', '/js/views/inbox.js', '/js/views/reports.js',
  '/js/views/oversight.js', '/js/views/settings.js', '/js/views/system.js', '/js/views/profile.js',
  '/js/views/designer.js', '/js/views/enquiries.js', '/js/tour.js', '/js/push.js', '/js/geo.js', '/js/views/extenrol.js', '/js/views/lessonplan.js', '/js/views/devtools.js', '/js/assistant.js',
  '/icons/logo-128.jpg', '/icons/icon-192.png', '/icons/favicon.png',
  '/certificates/merit.jpg', '/certificates/sample-qr.png',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never re-caches the previous version's files.
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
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
    const cacheable = !/\.(pdf|csv)$|\/uploads\/|\/backup|\/public\/|\/pulse$|\/unread-count$/.test(url.pathname);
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

// ───── Phone push notifications ─────
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  // Any open app window checks for news straight away (dashboards and badges update without waiting).
  self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => ws.forEach((w) => w.postMessage({ type: 'pulse' })));
  e.waitUntil(self.registration.showNotification(d.title || 'Marvel SMS', {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/favicon.png',
    tag: d.tag || undefined,
    data: { url: typeof d.url === 'string' && d.url.startsWith('#/') ? d.url : '#/inbox' },
  }));
});

// Tapping a notification opens the app on the right page (reusing an open window when there is one).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL('/' + (e.notification.data?.url || '#/inbox'), self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find((c) => new URL(c.url).origin === self.location.origin);
    if (w) { await w.focus(); return w.navigate(url).catch(() => w.postMessage({ type: 'open', url })); }
    return self.clients.openWindow(url);
  })());
});
