self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'KOV Internal Portal',
    body: 'Ada pembaruan baru di portal KOV.',
    url: '/',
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
    self.registration.showNotification(payload.title || 'KOV Internal Portal', {
      body: payload.body || '',
      icon: '/logo_kov_2.jpg',
      badge: '/logo_kov_2.jpg',
      tag: payload.tag || 'kov-notif',
      renotify: true,
      data: { ...(payload.data || {}), url: payload.url || '/' }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawTarget = (event.notification.data && event.notification.data.url) || '/';
  const isMobileTarget = String(rawTarget).startsWith('/absen-app');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const targetResolved = new URL(rawTarget, self.location.origin);
      for (const client of clients) {
        if (!client.url) continue;
        try {
          const clientUrl = new URL(client.url);
          const sameContext = isMobileTarget
            ? clientUrl.pathname.startsWith('/absen-app')
            : !clientUrl.pathname.startsWith('/absen-app');
          if (clientUrl.pathname === targetResolved.pathname && clientUrl.search === targetResolved.search && 'focus' in client) {
            return client.focus();
          }
          if (sameContext && 'navigate' in client && 'focus' in client) {
            return client.navigate(targetResolved.href).then((c) => (c ? c.focus() : client.focus())).catch(() => client.focus());
          }
        } catch {}
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetResolved.href);
      }
      return undefined;
    })
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
