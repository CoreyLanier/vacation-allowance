const CACHE_NAME = 'vacation-allowance-v18';
const CORE_ASSETS = ['./', './index.html', './styles.css?v=18', './app.js?v=18', './manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin requests (Firebase RTDB, Auth, App Check, Remote Config, Functions, FCM, reCAPTCHA, gstatic)
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((hit) => {
          if (hit) return hit;
          if (req.mode === 'navigate') return caches.match('./index.html');
          return Response.error();
        })
      )
  );
});

// Firebase Cloud Messaging / Web Push background notifications (works on Spark & Blaze)
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    payload = { notification: { title: 'Vacation Allowance', body: event.data ? event.data.text() : '' } };
  }

  const notif = payload.notification || payload.data || {};
  const data = payload.data || {};
  const title = String(notif.title || data.title || '✈️ Vacation Allowance');
  const body = String(notif.body || data.body || 'Your trip allowance was updated.');
  const tag = String(data.tag || notif.tag || payload.fcmMessageId || 'vacation-allowance-push');

  // Keep click target strictly same-origin
  let safeUrl = './';
  const rawUrl = data.url || notif.click_action || './';
  try {
    const resolved = new URL(rawUrl, self.location.origin);
    if (resolved.origin === self.location.origin) safeUrl = resolved.href;
  } catch (_) {}

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      renotify: true,
      data: { url: safeUrl }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
