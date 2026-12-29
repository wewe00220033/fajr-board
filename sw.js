/*
  Service Worker — كاش ملفات الواجهة بس عشان اللوحة تفتح أوفلاين (PWA)،
  وتبقى جاهزة تتلف APK بعدين (TWA/Capacitor).

  اللي عمره ما بيتكاش:
    - config.js (فيه viewToken، ولازم أي تغيير فيه يبان فورًا)
    - طلبات الـAPI (أي أصل تاني، أو أي مسار /api/) — البيانات دايمًا من الخادم
  لو غيّرت ملفات الواجهة، زوّد رقم النسخة في CACHE عشان الكاش القديم يتمسح.
*/
'use strict';

const CACHE = 'fajr-board-v28';
const ASSETS = [
  './',
  'index.html',
  'styles.css?v=28',
  'app.js?v=28',
  'manifest.webmanifest',
  'icons/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fajr-board-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;          // الـAPI: شبكة بس
  if (url.pathname.endsWith('/config.js')) return;           // الإعدادات: شبكة بس
  if (url.pathname.includes('/api/')) return;                 // أي API على نفس الأصل: شبكة بس

  if (request.mode === 'navigate' || url.pathname.endsWith('/app.js') || url.pathname.endsWith('/styles.css')) {
    /* الشبكة الأول عشان أي نشر جديد يبان، والكاش بديل أوفلاين.
       مفتاح الكاش هوية المورد نفسه: app.js/styles.css كانا يكتبان فوق
       'index.html' فيقدَّم مصدر JS بدل اللوحة أول فتح أوفلاين (تدريب 10:56). */
    // تنقّل لملف معروف غير اللوحة (manifest/styles) كان يدهس بديل
    // الأوفلاين بمحتواه (تدريب 15:56): الكتابة فوق index.html لمسار اللوحة بس.
    const scopePath = new URL(self.registration.scope).pathname;
    const isNavigate = request.mode === 'navigate' &&
      (url.pathname === scopePath || url.pathname === scopePath + 'index.html');
    // شبكة معلّقة لا فاشلة كانت تحبس التنقل رغم نسخة مخزنة (مراجعة
    // 21:26): لو فيه كاش، الشبكة لها مهلة وبعدها الكاش يكسب؛ ولو مفيش
    // كاش ننتظر الشبكة نفسها بدل إلغائها بلا بديل.
    event.respondWith((async () => {
      const cached = await caches.match(isNavigate ? 'index.html' : request, { ignoreSearch: true });
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(isNavigate ? 'index.html' : request, copy));
            return response;
          }
          /* رد خطأ HTTP (404/500) مش نجاح: النسخة المخزنة السليمة أولى
             من صفحة خطأ (مراجعة 12:56 بمحاكاة). */
          return cached || response;
        })
        .catch(() => cached);
      if (!cached) return network;
      return Promise.race([
        network,
        new Promise((resolve) => setTimeout(() => resolve(cached), 3500)),
      ]);
    })());
    return;
  }

  /* باقي ملفات الواجهة: الكاش الأول، وبعدين الشبكة مع تحديث الكاش */
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
