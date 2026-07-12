/* Nigeria Security Alerts — service worker
 * Offline-first app shell + data precache.
 * Bump VERSION to invalidate old caches on deploy.
 */
'use strict';

const VERSION = 'v1';
const SHELL_CACHE = 'nsa-shell-' + VERSION;
const DATA_CACHE = 'nsa-data-' + VERSION;

/* App shell — everything inside the SW scope (/mobile-pwa/). */
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.svg'
];

/* Processed data lives OUTSIDE the SW scope (repo /data/), so the SW cannot
 * intercept those fetches. We still precache them here so the very first
 * offline session works; the page reads them back via the Cache API. */
const DATA_ASSETS = [
  '../data/latest.json',
  '../data/states.json',
  '../data/lga.json',
  '../data/national_timeseries.json',
  '../data/news.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // addAll is atomic; if one shell asset fails the install fails (correct).
    await shell.addAll(SHELL_ASSETS);

    // Data is best-effort: a thin/updating feed must not break install.
    const data = await caches.open(DATA_CACHE);
    await Promise.all(DATA_ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (res && res.ok) await data.put(url, res.clone());
      } catch (_) { /* offline or missing — page will retry */ }
    }));

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, DATA_CACHE]);
    const names = await caches.keys();
    await Promise.all(names.map((n) => keep.has(n) ? null : caches.delete(n)));
    await self.clients.claim();
  })());
});

/* Only in-scope requests reach this handler (the app shell).
 * Strategy: cache-first with background revalidation (stale-while-revalidate).
 * Navigations fall back to the cached shell so the app opens fully offline. */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        const cache = await caches.open(SHELL_CACHE);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch (_) {
        const cache = await caches.open(SHELL_CACHE);
        return (await cache.match('./index.html')) ||
               (await cache.match('./')) ||
               Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const cached = await cache.match(req);
    const network = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => null);

    if (cached) { event.waitUntil(network); return cached; }
    const res = await network;
    return res || Response.error();
  })());
});

/* Let the page trigger a foreground data refresh (e.g. pull-to-refresh). */
self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'refresh-data') return;
  event.waitUntil((async () => {
    const data = await caches.open(DATA_CACHE);
    await Promise.all(DATA_ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (res && res.ok) await data.put(url, res.clone());
      } catch (_) { /* ignore */ }
    }));
    const clients = await self.clients.matchAll();
    clients.forEach((c) => c.postMessage({ type: 'data-refreshed' }));
  })());
});
