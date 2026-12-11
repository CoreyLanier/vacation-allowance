const CACHE_NAME = 'vacation-allowance-v19';
const FIREBASE_SDK_CACHE = 'vacation-allowance-firebase-11.6.1';
const FIREBASE_SDK_PREFIX = 'https://www.gstatic.com/firebasejs/11.6.1/';
const CORE_ASSETS = ['./', './index.html', './styles.css?v=19', './app.js?v=19', './manifest.json'];
const FIREBASE_SDK_ASSETS = [
  `${FIREBASE_SDK_PREFIX}firebase-app.js`,
  `${FIREBASE_SDK_PREFIX}firebase-app-check.js`,
  `${FIREBASE_SDK_PREFIX}firebase-auth.js`,
  `${FIREBASE_SDK_PREFIX}firebase-database.js`,
  `${FIREBASE_SDK_PREFIX}firebase-remote-config.js`
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)),
      caches.open(FIREBASE_SDK_CACHE).then((cache) =>
        Promise.allSettled(
          FIREBASE_SDK_ASSETS.map((url) =>
            fetch(new Request(url, { mode: 'cors', credentials: 'omit' }))
              .then((res) => {
                if (res && res.ok) return cache.put(url, res);
              })
              .catch(() => {})
          )
        )
      )
    ])
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  const validCaches = new Set([CACHE_NAME, FIREBASE_SDK_CACHE]);
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !validCaches.has(k)).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Cache-first for immutable versioned Firebase v11.6.1 ESM modules so offline cold-start works
  if (url.href.startsWith(FIREBASE_SDK_PREFIX)) {
    event.respondWith(
      caches.open(FIREBASE_SDK_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res && res.ok) {
          cache.put(req, res.clone());
        }
        return res;
      })
    );
    return;
  }

  // Never intercept other cross-origin requests (RTDB, Auth, App Check, Remote Config, Functions, FCM, reCAPTCHA)
  if (url.origin !== self.location.origin) return;

  // Stale-while-revalidate for same-origin app shell so flaky travel networks boot instantly from cache
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      const networkPromise = fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            cache.put(req, res.clone());
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const fresh = await networkPromise;
      if (fresh) return fresh;

      if (req.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
      return Response.error();
    })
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
