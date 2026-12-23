'use strict';
/* Tri-OP service worker: makes the interface installable and lets the app shell open without a connection.
   Only the interface's own files (the page, assets/ and pages/) are handled. API calls, which live elsewhere on the server, always go to the network
   and are never cached, so no business data is stored by the worker. Files are fetched from the network first so a new release is picked up
   at once, with the last copy used when offline. */
const CACHE = 'triop-shell-v138';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'assets/css/app.css', 'assets/css/figma.css', 'assets/css/figma-dash.css', 'assets/css/figma-admin.css', 'assets/css/figma-sales.css', 'assets/css/figma-finance.css', 'assets/css/figma-work.css', 'assets/css/figma-people.css', 'assets/css/theme.css', 'assets/css/brand.css', 'assets/css/shell2.css', 'assets/css/shell3.css', 'assets/css/motion.css', 'assets/css/mobile.css', 'assets/fonts/inter-latin-wght-normal.woff2', 'assets/img/login-hero.jpg', 'assets/img/logo-full.png', 'assets/img/logo-mark.png', 'assets/icons/favicon-32.png', 'assets/icons/favicon-64.png', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('triop-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url); const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;   // not part of the interface: leave it to the network
  // The site now lives at the root, so the worker's scope also contains the API. Only the interface's own files are handled here.
  const inside = url.pathname.slice(scope.pathname.length);
  if (!(inside === '' || inside === 'index.html' || inside === 'manifest.webmanifest' || inside.startsWith('assets/') || inside.startsWith('pages/'))) return;
  e.respondWith(fetch(req).then(res => {
    if (res && res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? (await caches.match('index.html')) || (await caches.match('./')) : Response.error())));
});
