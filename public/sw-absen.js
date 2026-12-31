self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Internal KOV Absen',
    body: 'Ada pembaruan baru di portal KOV.',
    url: '/absen-app/',
    tag: 'kov-notif',
    data: {}
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    try {
      payload.body = event.data.text() || payload.body;
    } catch {}
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Internal KOV Absen', {
      body: payload.body || '',
      icon: '/logo_kov_2.jpg',
      badge: '/logo_kov_2.jpg',
      tag: payload.tag || 'kov-notif',
      renotify: true,
      data: { ...(payload.data || {}), url: payload.url || '/absen-app/' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/absen-app/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url && client.url.includes(targetUrl) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
