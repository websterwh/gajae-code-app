// Push receiver for the installed web app. This worker deliberately has no
// fetch handler: nothing is cached and there is no offline mode, so a rebuild
// plus reload always serves the current assets. Its only jobs are to show a
// pushed notification and to bring the app to the pushed session on tap.

// Ask one open page to play the app chime. If a page is focused or visible,
// suppress the OS notification so alerts do not interrupt active in-app use.
async function hasActiveClient() {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    return clients.some(candidate => candidate.focused || candidate.visibilityState === 'visible');
  } catch {
    return false;
  }
}

async function requestAppSound() {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = clients.find(candidate => candidate.focused)
      || clients.find(candidate => candidate.visibilityState === 'visible')
      || clients[0];
    if (!client) return false;
    return await new Promise(resolve => {
      const channel = new MessageChannel();
      const finish = handled => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(handled);
      };
      const timeout = setTimeout(() => finish(false), 900);
      channel.port1.onmessage = event => finish(event.data === true);
      try {
        client.postMessage({ type: 'notification:sound', deadline: Date.now() + 700 }, [channel.port2]);
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  }
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Gajae Code App', body: event.data.text() };
  }
  const data = payload.data || {};
  event.waitUntil((async () => {
    const [active, handled] = await Promise.all([hasActiveClient(), requestAppSound()]);
    if (active) return;
    await self.registration.showNotification(payload.title || 'Gajae Code App', {
      body: payload.body || '',
      icon: '/icons/icon-192x192.png',
      badge: '/icons/icon-96x96.png',
      data,
      tag: data.tag || `${data.sessionId || 'global'}:${data.code || 'default'}`,
      renotify: true,
      ...(handled ? { silent: true } : {}),
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const sessionId = event.notification.data?.sessionId;
  const urlPath = sessionId ? `/session/${sessionId}` : '/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    const client = clients.find((candidate) => candidate.url.startsWith(self.location.origin));
    if (!client) return self.clients.openWindow(urlPath);
    await client.focus();
    // The client owns navigation; a window reload would drop its live socket.
    client.postMessage({ type: 'notification:navigate', urlPath });
    return undefined;
  }));
});
