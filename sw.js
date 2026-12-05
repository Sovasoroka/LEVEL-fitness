// LEVEL Service Worker v6.10.5 — безопасное обновление кеша и офлайн-режим
const CACHE_NAME = 'level-v6.10.5-anatomy-fix3';
const CACHE_PREFIX = 'level-';
const APP_SHELL = ['./', './index.html', './style.css', './script.js', './level-core.js', './flow-exercises.js', './manifest.json', './assets/anatomy/front.png', './assets/anatomy/side.png', './assets/anatomy/back.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if(request.method !== 'GET') return;
  const url = new URL(request.url);
  // Не перехватываем сторонние запросы, API и другие origin.
  if(url.origin !== self.location.origin || /\/(api|auth|push)(\/|$)/i.test(url.pathname)) return;

  if(request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if(fresh && fresh.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put('./index.html', fresh.clone());
        }
        return fresh;
      } catch(error) {
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  const networkUpdate = fetch(request).then(async response => {
    if(response && response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  });
  event.waitUntil(networkUpdate.catch(() => {}));
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if(cached) return cached;
    try { return await networkUpdate; } catch(error) { return Response.error(); }
  })());
});

self.addEventListener('push', event => {
  let data = { title: 'LEVEL', body: 'Пора уделить время себе!' };
  try { if(event.data) data = { ...data, ...event.data.json() }; } catch(error) {
    try { data.body = event.data.text(); } catch(_) {}
  }
  event.waitUntil(self.registration.showNotification(data.title || 'LEVEL', {
    body: data.body || '',
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' fill='%2311151c'/%3E%3Ctext x='96' y='130' font-size='96' font-family='Arial' font-weight='900' text-anchor='middle' fill='%23ff7a1a'%3EL%3C/text%3E%3C/svg%3E",
    tag: data.tag || 'level',
    data: { url: data.url || './' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for(const client of windows) {
      if(client.url.startsWith(self.location.origin) && 'focus' in client) {
        await client.focus();
        if('navigate' in client) await client.navigate(target);
        return;
      }
    }
    if(self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
