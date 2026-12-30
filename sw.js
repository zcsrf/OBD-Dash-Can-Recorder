// sw.js - keeps a copy of the page on the device, so it also opens in the car without internet
const FILES = ['./', 'index.html', 'style.css', 'signals.js', 'can.js', 'usb.js', 'store.js', 'app.js', 'manifest.webmanifest', 'icon.svg'];
const CACHE = 'can-recorder';

self.addEventListener('install', e => {
    self.skipWaiting();
    e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
});
self.addEventListener('activate', e => e.waitUntil(clients.claim()));

// The newest version if there is internet, the copy if not or if it takes too long
self.addEventListener('fetch', e => {
    if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
    e.respondWith((async () => {
        const cache = await caches.open(CACHE), copy = await cache.match(e.request, { ignoreSearch: true });
        const online = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
        if (!copy) return online;
        online.catch(() => {});
        return Promise.race([online, new Promise(r => setTimeout(r, 2000, copy))]).catch(() => copy);
    })());
});
