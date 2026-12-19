// Ana ekrana eklenen uygulamanın service worker'ı. Randevu hatırlatma bildirimlerini (Web Push) de gösterir.
// Sayfa ve dosyalar: önce ağ, ağ yoksa son kaydedilen kopya (her zaman güncel sürüm gösterilir).
// API (/public/..., /board..., /panel/..., /auth/..., /admin/...): hiç dokunulmaz. Boş saatler ve sıra her zaman canlı veriden gelir,
// müşteri ve sıra bilgisi cihazın önbelleğine yazılmaz, anlık akış (SSE) bekletilmeden geçer.
const CACHE = 'randevu-v4';
const SHELL = '/__uygulama';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// /panel sayfanın kendisi önbelleğe alınabilir; /panel/... ve /auth/... API'dir (kişisel veri: hiç saklanmaz)
const isApi = (path) =>
  path.startsWith('/public/') || path === '/board' || path.startsWith('/board/') || path.startsWith('/panel/') || path.startsWith('/auth/') || path.startsWith('/admin/');

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isApi(url.pathname)) return;
  if ((req.headers.get('accept') || '').includes('text/event-stream')) return;
  const navigation = req.mode === 'navigate';
  event.respondWith(
    (async () => {
      try {
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') {
          // Yanıt hemen döner; kopya arka planda kaydedilir
          const copy = res.clone();
          event.waitUntil(
            caches
              .open(CACHE)
              .then((c) => c.put(navigation ? SHELL : req, copy))
              .catch(() => undefined),
          );
        }
        return res;
      } catch {
        const cached = await caches.match(navigation ? SHELL : req);
        return cached ?? Response.error();
      }
    })(),
  );
});

// ───────────── bildirimler (Web Push) ─────────────
// Sunucu mesajı bu tarayıcının anahtarıyla şifreler; tarayıcı çözüp buraya verir:
// { title, body, url, tag, ts }. Aynı randevunun bildirimleri aynı "tag"i taşır: 1 saatlik hatırlatma
// 24 saatliğin yerine geçer, bildirim merkezinde üst üste birikmez.
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(d.title || 'Randevu hatırlatması', {
      body: d.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: d.tag || undefined,
      renotify: Boolean(d.tag),
      timestamp: d.ts || Date.now(),
      lang: 'tr',
      data: { url: d.url || '/' },
    }),
  );
});

// Dokununca: randevu sayfası (ya da iptalde dükkânın sayfası). Açık bir sekme varsa o öne gelir.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let url = new URL('/', self.location.origin);
  try {
    const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
    if (u.origin === self.location.origin) url = u; // başka siteye yönlendirme yok
  } catch {
    /* varsayılan: ana sayfa */
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const same = windows.find((w) => new URL(w.url).pathname === url.pathname);
      if (same && 'focus' in same) return same.focus();
      return self.clients.openWindow(url.href);
    })(),
  );
});

// Tarayıcı aboneliği kendiliğinden yenilerse (anahtar süresi, tarayıcı güncellemesi) sunucuya yeni adres bildirilir.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      let sub = event.newSubscription;
      if (!sub) {
        const key = (old && old.options && old.options.applicationServerKey) || (await (await fetch('/public/push/key')).json()).publicKey;
        if (!key) return;
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      // Eski adres bilinmiyorsa müşteri randevu sayfasını açınca "Bildirimleri aç" yeniden görünür
      if (!old) return;
      await fetch('/public/push/renew', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ oldEndpoint: old.endpoint, subscription: sub.toJSON() }),
      });
    })().catch(() => undefined),
  );
});
