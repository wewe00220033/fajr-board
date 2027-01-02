/*
  Service Worker — كاش ملفات الواجهة بس عشان اللوحة تفتح أوفلاين (PWA)،
  وتبقى جاهزة تتلف APK بعدين (TWA/Capacitor).

  اللي عمره ما بيتكاش:
    - config.js (فيه viewToken، ولازم أي تغيير فيه يبان فورًا)
    - طلبات الـAPI (أي أصل تاني، أو أي مسار /api/) — البيانات دايمًا من الخادم
  لو غيّرت ملفات الواجهة، زوّد رقم النسخة في CACHE عشان الكاش القديم يتمسح.
*/
'use strict';

const CACHE = 'fajr-board-v183';
// علامة v136 طابقت v1360 كبادئة فعدّى أصل أحدث بهوية أقدم (مراجعة 09:56): حد رقمي صريح.
const hasUiMark = (text, version) => new RegExp(`fajr-ui v${version}(?!\\d)`).test(text.slice(0, 64));
// حرجة ذرّيًا وغير حرجة أفضل-جهد: أيقونة 404 كانت تجمّد تحديث SW
// للأبد لأن addAll يرفض الكل (تدريب 11:26 منفذ).
const ASSETS = [
  './',
  'index.html',
  'styles.css?v=183',
  'app.js?v=183',
];
const OPTIONAL_ASSETS = [
  'manifest.webmanifest',
  'icons/icon.svg',
  '404.html',
];

// رفض قراءة الكاش كان يكسر التنقل رغم شبكة سليمة (مراجعة 00:26 منفذة):
// فشل الكاش يعني «لا نسخة» لا فشل الطلب.
// caches.match على كل كاشات الأصل كان قد يقدّم نسخة كاش قديم رفض الحذف
// رغم تفعيل الجديد (مراجعة 08:26): القراءة من كاش النسخة الحالية بس.
// تعليق Cache Storage بلا رفض كان يوقف التنقل قبل بدء الشبكة أصلًا
// (مراجعة 14:56 منفذة في vm): قراءة الكاش لها مهلة وبعدها «لا نسخة».
const withTimeout = (promise, ms, fallback) => Promise.race([
  promise,
  new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
]);
// 200 مش إثبات هوية الأصل: صفحة صيانة HTML ردت على app.js فدهست
// النسخة السليمة في الكاش (تدريب 16:26 منفذ). قبل التخزين نوع
// المحتوى لازم يطابق المتوقع للأصل، والمخالف لا يُخزَّن ولا يدهس.
// مطابقة جزئية على الترويسة كلها مرّرت text/html; note=javascript كـJS
// (مراجعة 17:14 منفذة): الـmedia type قبل ; بس، ومطابقة تامة بقائمة سماح.
const expectedTypes = (pathname) =>
  pathname.endsWith('.js') ? ['text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript']
  : pathname.endsWith('.css') ? ['text/css']
  : pathname.endsWith('.webmanifest') ? ['application/manifest+json', 'application/json']
  : pathname.endsWith('.svg') ? ['image/svg+xml']
  : ['text/html'];
const typeMatches = (request, response) => {
  const type = response.headers?.get?.('content-type') ?? '';
  const pathname = new URL(request.url).pathname;
  // غياب النوع كان قبولًا: صيانة بلا content-type تدهس JS/CSS السليم
  // (مراجعة 16:56 منفذة): غياب النوع عدم تطابق لملفات js/css تحديدًا.
  // رد مُحوَّل لأصل/مسار آخر هويته مش هوية المطلوب ولو نوعه صح
  // (مراجعة 17:14 منفذة): التحويل لغير المطلوب رفض تخزين وتقديم.
  if (response.redirected && response.url) {
    const final = new URL(response.url);
    const req = new URL(request.url);
    if (final.origin !== req.origin) return false;
    if (final.pathname !== req.pathname && final.pathname !== req.pathname + 'index.html'
      && !(req.pathname.endsWith('/') && final.pathname === req.pathname + 'index.html')) return false;
  }
  if (!type) return false; // غياب النوع قبول للأصول الاختيارية سمّم manifest/أيقونة بصفحة صيانة (مراجعة 01:56)
  return expectedTypes(pathname).includes(type.split(';')[0].trim().toLowerCase());
};
// التخزين المسبق بـaddAll/add كان بلا فحص نوع أصلًا فصفحة صيانة وقت
// التثبيت تسمّم الكاش (مراجعة 16:56 منفذة): جلب يدوي وفحص قبل put،
// والحرج يفشل التثبيت كله لو نوعه غلط فتبقى النسخة القديمة شغالة.
// مهلة التثبيت سباق وعد فقط: جلب متأخر كان يكتب في الكاش بعد رفض
// التثبيت فيعبّي نسخة فاشلة (مراجعة 18:56 منفذة). رمز جيل يُفحص قبل
// put، والمهلة تقلبه فلا كتابات متأخرة.
let precacheGeneration = 0;
// قابلية التخزين وصلت فرع cache-first بس وبقي التخزين المسبق والفرع
// الرئيسي يخزّنان no-store/private (مراجعة 11:56 منفذة بـvm): دالة
// واحدة لكل فروع الكاش، وطلب بمصادقة لا يُخزَّن ولا يُقدَّم من الكاش.
const storable = (request, response) => {
  if (request?.headers?.get?.('authorization') || request?.headers?.get?.('cookie')) return false;
  // Cookie هيدر ممنوع القراءة في SW فيرجع null دائمًا (مراجعة 12:56):
  // Vary على cookie/authorization إشارة الخادم أن الرد مخصص فلا يُخزَّن.
  // regex بـ\b بعد * غير الحرفية مرّر Vary: * (مراجعة 18:26 منفذة):
  // تقسيم على الفواصل ومقارنة مجموعة صريحة.
  const varyParts = (response.headers?.get?.('vary') ?? '').toLowerCase().split(',').map((p) => p.trim());
  if (varyParts.some((p) => p === 'cookie' || p === 'authorization' || p === '*')) return false;
  const cc = (response.headers?.get?.('cache-control') ?? '').toLowerCase();
  return !/(?:^|,)\s*(?:no-store|private)\b/.test(cc);
};
// عدّ المراجع وحده قبل مرجعًا واحدًا (طفرة 13:56) ومرجعين لنفس الأصل
// بلا الآخر (مراجعة 13:56): كل أصل مرة على الأقل وبنفس نسخة الكاش.
const bundleVersionOk = (html, version) => {
  // تعليق صيانة فيه السلسلتان بلا script/link عدّى كمطابقة نصية
  // فرعية (مراجعة 01:26): المراجع داخل وسوم script/link فعلية فقط.
  // مرجع وهمي في data-note عدّى بينما src/href قديمان (تدريب 06:56):
  // الحقول الدلالية اللي المتصفح يستهلكها بس (src للسكريبت، href للرابط).
  // بحث السمة regex مش واعي بالاقتباس فمرجع وهمي داخل قيمة سمة مقتبسة
  // كسب المرجع الحقيقي القديم (تدريب 10:56)، ومرجع من أصل خارجي بنفس
  // الاسم والنسخة عدّى هوية حزمة (مراجعة 10:56): محلل سمات واعٍ
  // بالاقتباس، وتكرار السمة أو <base> أو مرجع غير نسبي محلي رفض.
  // محتوى <template> الخامل لا يُجلب في المتصفح فمرجع v جديد داخله
  // زوّر هوية حزمة قديمة، وكيان في المرجع الحقيقي (app&#46;js) فكّه
  // المتصفح وتجاهله المسح (تدريب 11:26): الخامل يُحذف، والكيان رفض.
  let bare = html.replace(/<!--[\s\S]*?-->/g, '');
  for (let prev = ''; prev !== bare;) {
    prev = bare;
    bare = bare.replace(/<(template|textarea|title|noscript|style|xmp|iframe|noembed|noframes)(?=[\s/>])[\s\S]*?<\/\1\s*>/gi, ''); // سياقات خاملة أخرى زوّرت الهوية (مراجعة 12:26)
  }
  if (/<base\b/i.test(bare)) return false;
  // meta refresh/CSP مانعة تقتل الحزمة أو تحوّلها والمراجع سليمة فتُخزَّن
  // هوية ميتة وتحذف السابق السليم (مراجعة 14:56): أي http-equiv refresh
  // أو CSP بـ'none' على script/default رفض.
  for (const mm of bare.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) { // > داخل قيمة مقتبسة قطع الوسم ففات refresh/CSP (مراجعة 16:56)
    // كيانات في الوسم (ref&#114;esh) فكّها المتصفح وتجاهلها المسح،
    // وCSP بلا 'self' قتلت app.js وعدّت لأن الفحص طلب 'none' بس
    // (مراجعة 15:26): فكّ كيانات رقمية قبل الفحص، وأي refresh/CSP
    // رفض كامل لحد ما مهمة 60 تعرّف CSP شرعية للوحة.
    const tag = mm[0].toLowerCase()
      .replace(/&#x([0-9a-f]+);?/g, (_, h) => { const n = parseInt(h, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD'; }) // كيان خارج النطاق رمى فجمّد تحديث SW صامتًا (تدريب 01:26)
      .replace(/&#(\d+);?/g, (_, d) => { const n = Number(d); return n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD'; })
      .replace(/&(tab|newline|colon|sol|equals|quot|apos|amp|lt|gt);/g,
        (_, n) => ({ tab: '\t', newline: '\n', colon: ':', sol: '/', equals: '=', quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' })[n]);
    if (/http-equiv\s*=\s*["']?\s*(?:refresh|content-security-policy)\b/.test(tag)) return false;
  }
  if (/<plaintext(?=[\s/>])/i.test(bare)) return false;
  // مرجعان في سياق أجنبي (svg/math) أو script ذاتي الإغلاق لا يُنفَّذان
  // فحزمة بلا JS/CSS زوّرت هوية سليمة (مراجعة 05:26): رفض صريح.
  if (/<(svg|math)(?=[\s/>])(?:[^>\"']|\"[^\"]*\"|'[^']*')*>(?:(?!<\/\1\s*>)[\s\S])*?<(script|link)(?=[\s/>])/i.test(bare)) return false;
  if (/<script\b(?:[^>"']|"[^"]*"|'[^']*')*\/>/i.test(bare)) return false; // بقية المستند نص فالمراجع بعده لا تُجلب (مراجعة 12:56)
  const refs = [];
  const tagRe = /<(script|link)(?=[\s/>])/gi;
  let tm;
  while ((tm = tagRe.exec(bare))) {
    const want = tm[1].toLowerCase() === 'script' ? 'src' : 'href';
    let i = tm.index + tm[0].length;
    const attrs = new Map();
    let closed = false;
    while (i < bare.length) {
      while (i < bare.length && /\s/.test(bare[i])) i += 1;
      if (bare[i] === '>') { closed = true; i += 1; break; }
      if (bare[i] === '/' && bare[i + 1] === '>') { closed = true; i += 2; break; }
      const nameM = /^[a-zA-Z_@:][a-zA-Z0-9_.:@-]*/.exec(bare.slice(i)); // data_x قانونية كانت تكسر المحلل فترفض حزمة سليمة (تدريب 11:26)
      if (!nameM) break;
      const name = nameM[0].toLowerCase();
      i += nameM[0].length;
      while (i < bare.length && /\s/.test(bare[i])) i += 1;
      let value = '';
      if (bare[i] === '=') {
        i += 1;
        while (i < bare.length && /\s/.test(bare[i])) i += 1;
        const q = bare[i];
        if (q === '"' || q === "'") {
          const endQ = bare.indexOf(q, i + 1);
          if (endQ === -1) { i = bare.length; break; }
          value = bare.slice(i + 1, endQ);
          i = endQ + 1;
        } else {
          const vm2 = /^[^\s>]+/.exec(bare.slice(i));
          value = vm2 ? vm2[0] : '';
          i += value.length;
        }
      }
      if (attrs.has(name)) return false; // سمة مكررة: المتصفح يأخذ الأولى والمسح قد يأخذ غيرها
      attrs.set(name, value);
    }
    if (!closed) return false;
    tagRe.lastIndex = i;
    if (/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/i.test(attrs.get(want) ?? '')) return false; // كيان يفكّه المتصفح ولا يراه المسح (تدريب 11:26)
    // سمات خاملة: type=text/plain وmedia=print وdisabled وalternate
    // stylesheet عدّت هوية حزمة بلا تنفيذ/تطبيق فعلي (تدريب 12:26).
    const inert = tm[1].toLowerCase() === 'script'
      ? attrs.has('nomodule') || attrs.has('integrity') // nomodule لا ينفذه داعم SW وintegrity غلط يمنع التنفيذ (مراجعة 12:56)
        || !['', 'text/javascript', 'application/javascript', 'module'].includes((attrs.get('type') ?? '').trim().toLowerCase())
      : attrs.has('disabled') || attrs.has('integrity')
        || !/(?:^|\s)stylesheet(?:\s|$)/.test((attrs.get('rel') ?? '').toLowerCase()) // بلا rel أصلًا لا يُطبَّق كـstylesheet فزوّر الهوية (مراجعة 13:56)
        || !['', 'text/css'].includes((attrs.get('type') ?? '').trim().toLowerCase()) // type=text/plain خامل (مراجعة 13:56)
        || /(?:^|\s)alternate(?:\s|$)/.test((attrs.get('rel') ?? '').toLowerCase())
        || (attrs.has('media') && !['', 'all', 'screen'].includes(attrs.get('media').trim().toLowerCase()));
    if (inert && /(?:^|\/)(app\.js|styles\.css|config\.js)(?:[?#]|$)/.test(attrs.get(want) ?? '')) return false;
    if (tm[1].toLowerCase() === 'script') {
      // سلسلة داخل سكربت حقيقي فيها وسما المرجعين زوّرت الهوية
      // (مراجعة 12:26): محتوى السكربت لا يُمسح، الوسم الافتتاحي فقط.
      const close = bare.toLowerCase().indexOf('</script', i);
      if (close !== -1) tagRe.lastIndex = close;
    }
    if (tm[1].toLowerCase() === 'script' && attrs.has('async') && /(?:^|\/)app\.js(?:[?#]|$)/.test(attrs.get(want) ?? '')) return false; // app async قد يفوت DOMContentLoaded فيعلق التحميل وهوية الحزمة خضراء (مراجعة 07:56)
    const ref = (attrs.get(want) ?? '').match(/^(?:\.\/)?(app\.js|styles\.css)\?v=(\d+)(?:[&#]|$)/);
    if (ref) refs.push(ref);
    else if (attrs.has(want) && /(?:^|\/)(app\.js|styles\.css)(?:[?#]|$)/.test(attrs.get(want))) return false;
    // هوية الحزمة بلا config.js: صفحة بلا إعداد أو config async بعد
    // app المؤجل خُزّنت وحذفت السابق السليم ثم عملت تجريبيًا (مراجعة
    // 07:26): config مرة واحدة قبل app وبلا async، وتكرار أي مرجع رفض.
    if (tm[1].toLowerCase() === 'script' && /^(?:\.\/)?config\.js(?:[?#]|$)/.test(attrs.get(want) ?? '')) {
      if (attrs.has('async') || refs.some((m) => m[1] === 'config.js') || refs.some((m) => m[1] === 'app.js')) return false;
      refs.push([null, 'config.js', version]); // نفس شكل match: [كامل، اسم، نسخة]
    } else if (attrs.has(want) && /(?:^|\/)config\.js(?:[?#]|$)/.test(attrs.get(want))) return false;
  }
  return Boolean(version) && ['config.js', 'app.js', 'styles.css'].every((n) => refs.filter((m) => m[1] === n).length === 1)
    && refs.every((m) => m[2] === version);
};
const precacheOne = async (cache, asset, generation) => {
  const url = new URL(asset, self.registration.scope).href;
  const response = await fetch(url, { credentials: 'omit', cache: 'reload' }); // بلا reload قرأ التثبيت أصولًا قديمة من كاش HTTP فرفضها فحص النسخة بدل جلب الجديد (مراجعة 07:56) // كوكيز same-origin كانت تصل precache فتُخزَّن نسخة مخصصة (مراجعة 12:26)
  if (!response.ok || !typeMatches({ url }, response) || !storable(null, response)) {
    throw new Error('precache type mismatch: ' + asset);
  }
  // حزمة مختلطة النسخ: HTML قديم من كاش HTTP مع JS جديد خُزّنا معًا
  // فكسر الأوفلاين (تدريب 00:26): مراجع ?v= في HTML المستلم لازم
  // تساوي نسخة الكاش قبل أي put، وإلا يفشل التثبيت وتبقى القديمة.
  if (asset === './' || asset === 'index.html') {
    const html = await response.clone().text();
    const version = CACHE.match(/v(\d+)$/)?.[1];
    if (!bundleVersionOk(html, version)) {
      throw new Error('precache bundle version mismatch: ' + asset);
    }
  }
  // انتشار مختلط: HTML جديد مع JS/CSS قديم تحت ?v= الجديد خُزّن كأنه
  // الجديد (تدريب 05:26 منفذ): علامة نسخة داخل محتوى الأصل نفسه.
  if (/^(?:app\.js|styles\.css)\?v=\d+$/.test(asset)) {
    const version = CACHE.match(/v(\d+)$/)?.[1];
    const text = await response.clone().text();
    if (!version || !hasUiMark(text, version) /* علامة بذيل ملف قديم عدّت: العلامة في الرأس فقط (مراجعة 01:26) */) {
      throw new Error('precache asset version marker mismatch: ' + asset);
    }
  }
  if (generation !== precacheGeneration) return;
  try {
    await cache.put(asset, response);
  } catch (err) {
    // امتلاء تخزين الجهاز قتل التثبيت كله صامتًا فلا نسخة جديدة ولا
    // أوفلاين منها (تدريب 10:26 منفذ): الامتلاء تدهور معلن في اللوج
    // والنسخة تتفعّل للشبكة، وباقي الأخطاء تفضل قاتلة للتثبيت.
    if (err?.name === 'QuotaExceededError') { console.error('precache quota exceeded:', asset); return 'quota'; }
    throw err;
  }
};
// فحص علامة النسخة كان في التثبيت بس: أصل قديم وقت التشغيل دهس
// السليم في الكاش (مراجعة 05:56). نفس الفحص قبل أي put وقت التشغيل،
// والمخالف يُقدَّم للمستخدم دون دهس المخزّن.
const runtimeVersionOk = async (request, response, isNavigate) => {
  const version = CACHE.match(/v(\d+)$/)?.[1];
  if (!version) return false;
  const pathname = new URL(request.url).pathname;
  if (isNavigate) {
    const html = await response.clone().text();
    return bundleVersionOk(html, version);
  }
  if (/\/(?:app\.js|styles\.css)$/.test(pathname)) {
    return hasUiMark(await response.clone().text(), version);
  }
  return true;
};
// Vary: Accept من الاستضافة أخطأ الأصل المخزن (طلب تخزين Accept مختلف
// عن طلب التنقل) فمات الأوفلاين صامتًا (مراجعة 16:26): ignoreVary
// للأصول الثابتة المعروفة، وبوابة storable ترفض cookie/authorization.
const safeCacheMatch = (req, opts = {}) => withTimeout(
  caches.open(CACHE).then((cache) => cache.match(req, { ...opts, ignoreVary: true })).catch(() => undefined),
  1500, undefined,
);
// كاش قديم كامل محفوظ عند امتلاء الحالي بلا مسار قراءة فالأوفلاين مات
// والنسخة السليمة على الجهاز (تدريب 15:26): ملاذ أخير عند فشل الشبكة
// وغياب الأصل من الحالي، أحدث سابق أولًا.
const previousCacheMatch = async (req, opts = {}) => {
  try {
    const keys = (await withTimeout(caches.keys(), 3000, []))
      // نسخة أحدث فشل تثبيتها قُدّمت بديلًا مختلطًا (مراجعة 20:26):
      // الملاذ أقدم من الحالية فقط، لا أي مختلف عنها.
      .filter((k) => /^fajr-board-v\d+$/.test(k) && Number(k.match(/v(\d+)$/)[1]) < Number(CACHE.match(/v(\d+)$/)[1]))
      .sort((a, b) => Number(b.match(/v(\d+)$/)[1]) - Number(a.match(/v(\d+)$/)[1])); // القص عند 11 رجّع v89 فالمقارن NaN والفرز لا-عملية (تدريب 16:56)
    for (const k of keys) {
      const hit = await withTimeout(caches.open(k).then(async (c) => {
        // كاش سابق ناقص (تثبيت فشل في المنتصف) قدّم HTML منه وJS من
        // أقدم فحزمة مختلطة أوفلاين (تدريب 09:26): لا يُقدَّم إلا كاش
        // مكتمل الأصول الحرجة كلها، والناقص يُتخطى للأقدم الكامل.
        const bundle = await Promise.all(ASSETS.map((a) => c.match(a, { ignoreSearch: true, ignoreVary: true }).catch(() => undefined)));
        if (bundle.some((r) => !r)) return undefined;
        return c.match(req, { ...opts, ignoreVary: true });
      }).catch(() => undefined), 1500, undefined);
      if (hit) return hit;
    }
  } catch { /* ملاذ أخير: فشله كغيابه */ }
  return undefined;
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    withTimeout(caches.open(CACHE), 10000, null)
      .then(async (cache) => {
        if (!cache) throw new Error('cache open timeout');
        // precache معلّق كان يعلّق التثبيت بلا مهلة (مراجعة 15:26)
        const generation = precacheGeneration;
        // رفض أصل فوري لم يقلب الجيل فكتب أصل متأخر بعد فشل التثبيت
        // (مراجعة 18:26 منفذة): أي رفض يقلب الجيل قبل إعادة الرمي.
        const precached = await withTimeout(Promise.all(ASSETS.map((a) => precacheOne(cache, a, generation))), 15000, null)
          .then((r) => { if (r === null) { precacheGeneration += 1; throw new Error('precache timeout'); } return r; })
          .catch((err) => { precacheGeneration += 1; throw err; });
        // عند الامتلاء لا نستهلك الباقي في اختيارية: الحرجة أولى،
        // والتفعيل يكمل بوضع شبكة معلن في اللوج لا موت صامت (10:26).
        if (precached.includes('quota')) { precacheGeneration += 1; return; }
        // أصل اختياري معلّق كان يمنع skipWaiting فلا تتفعل النسخة
        // الجديدة رغم نجاح الحرجة (مراجعة 14:56): مهلة لكل اختياري.
        // مهلة الاختياري سباق وعد بلا قلب جيل، فجلب بطيء كتب في الكاش
        // بعد حسم التثبيت وskipWaiting (مراجعة 22:26 منفذة في vm): جيل
        // خاص بالاختيارية يُقلب بعد حسمها فلا كتابة متأخرة تبدأ بعده.
        const optionalGeneration = precacheGeneration;
        // فشل اختياري ابتُلع بلا أثر ثم مسح التفعيل السابق الحامل له
        // (مراجعة 00:56): إعلان لكل أصل فاشل، والنسخ من السابق عند التفعيل.
        const optionalResults = await Promise.allSettled(OPTIONAL_ASSETS.map((a) => withTimeout(precacheOne(cache, a, optionalGeneration), 5000, undefined)));
        optionalResults.forEach((r, i) => { if (r.status === 'rejected' || r.value === undefined) console.error('optional precache failed:', OPTIONAL_ASSETS[i]); });
        precacheGeneration += 1;
      })
      .then(() => Promise.resolve(self.skipWaiting()).catch(() => {})) // رفض skipWaiting لا يفشل كاشًا سليمًا (مراجعة 15:26)
  );
});

self.addEventListener('activate', (event) => {
  // نمط نسخنا الدقيق بس: بادئة واسعة مسحت كاش بيئة شقيقة staging/preview على نفس الأصل (تدريب 21:56)
  event.waitUntil(
    // رفض حذف كاش قديم واحد كان يمنع clients.claim فتفضل التبويبات
    // بلا سيطرة النسخة الجديدة (مراجعة 07:26): الحذف أفضل جهد والسيطرة دائمة.
    // keys/claim معلّقة كانت تعلّق التفعيل (مراجعة 15:26): مهلات صريحة
    withTimeout(caches.keys(), 5000, [])
      .then(async (keys) => {
        // نسخة متدهورة بالامتلاء فعّلت نفسها ومسحت الكاش القديم الكامل
        // فمات الأوفلاين الذي كان يعمل (مراجعة 10:56 منفذة): لا حذف
        // للقديم إلا وكاش النسخة الحالية فيه كل الأصول الحرجة فعلًا.
        const cache = await withTimeout(caches.open(CACHE), 5000, null).catch(() => null);
        // وجود المفاتيح وحده مسح السابق رغم محتوى حالي مسموم النوع
        // (مراجعة 18:26 منفذة): سلامة نوع كل أصل قبل حذف أي سابق.
        const matched = cache && typeof cache.match === 'function'
          ? await Promise.all(ASSETS.map((a) => withTimeout(cache.match(a, { ignoreVary: true }), 1500, undefined).catch(() => undefined))) // ignoreVary وإلا بقيت الكاشات القديمة للأبد (مراجعة 16:56)
          : [];
        const version = CACHE.match(/v(\d+)$/)?.[1];
        const identity = await Promise.all(matched.map(async (hit, i) => {
          if (!hit || !typeMatches({ url: new URL(ASSETS[i], self.registration.scope).href }, hit)) return false;
          // نوع صحيح بمحتوى نسخة أقدم حذف الملاذ السابق (مراجعة 18:56):
          // هوية المحتوى كالتثبيت قبل حذف أي سابق.
          try {
            const text = await withTimeout(hit.clone().text(), 1500, '');
            if (ASSETS[i] === './' || ASSETS[i] === 'index.html') return bundleVersionOk(text, version);
            return hasUiMark(text, version) /* علامة بذيل ملف قديم عدّت: العلامة في الرأس فقط (مراجعة 01:26) */;
          } catch { return false; }
        }));
        const complete = matched.length === ASSETS.length && identity.every(Boolean);
        if (!complete) { console.error('activate: current cache incomplete, keeping previous caches'); return; }
        // اختياري غائب من الحالية وحاضر في سابقة كان يُمسح معها (مراجعة
        // 00:56): نسخ الناقص من أحدث سابقة قبل حذف أي سابق، أفضل جهد.
        const olderKeys = keys.filter((k) => /^fajr-board-v\d+$/.test(k) && Number(k.match(/v(\d+)$/)[1]) < Number(CACHE.match(/v(\d+)$/)[1]))
          .sort((a, b) => Number(b.match(/v(\d+)$/)[1]) - Number(a.match(/v(\d+)$/)[1]));
        for (const asset of OPTIONAL_ASSETS) {
          try {
            if (await withTimeout(cache.match(asset, { ignoreVary: true }), 1500, undefined).catch(() => undefined)) continue;
            for (const k of olderKeys) {
              const hit = await withTimeout(caches.open(k).then((c) => c.match(asset, { ignoreVary: true })).catch(() => undefined), 1500, undefined);
              // نسخ بلا فحص نوع نقل مسموم الأحدث فوق صالح الأقدم ثم مسح
              // الصالح (مراجعة 01:56): النوع شرط والرفض يكمل للأقدم.
              if (hit && typeMatches({ url: new URL(asset, self.registration.scope).href }, hit)) { await withTimeout(cache.put(asset, hit.clone()), 1500, undefined).catch(() => {}); break; }
            }
          } catch { /* نسخ اختياري أفضل جهد */ }
        }
        await Promise.all(keys.filter((k) => /^fajr-board-v\d+$/.test(k) && Number(k.match(/v(\d+)$/)[1]) < Number(CACHE.match(/v(\d+)$/)[1])).map((k) => withTimeout(caches.delete(k), 5000, false).catch(() => false))); // تفعيل نسخة أقدم مسح كاش أحدث منها (مراجعة 21:56)
      })
      .catch(() => {})
      .then(() => withTimeout(self.clients.claim(), 5000, undefined).catch(() => {}))
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;          // الـAPI: شبكة بس
  // مسار مرمّز (%63onfig.js) تجاوز حظر كاش config ودخل cache-first
  // (مراجعة 17:56 منفذة بمحاكاة): فك ترميز المقاطع قبل كل فحص مسار،
  // وفشل الفك فشل مغلق (شبكة بس) لا مرور للكاش.
  let pathname;
  try {
    pathname = url.pathname.split('/').map((seg) => decodeURIComponent(seg)).join('/');
  } catch { return; }
  if (pathname.endsWith('/config.js')) {
    // تجاوز كاش SW لا يلغي كاش HTTP: config قديم بعد تدوير التوكن
    // عاش لحد freshness الاستضافة (تدريب 14:56): شبكة بلا كاش صراحة.
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }
  if (pathname.includes('/api/')) return;                     // أي API على نفس الأصل: شبكة بس
  // أصل مشروع شقيق على نفس الأصل كُتب فوق مفتاح أيقونة اللوحة القانوني
  // باللاحقة وحدها (مراجعة 08:56): خارج نطاق التسجيل شبكة بس، لا كاش.
  const scopePath = new URL(self.registration.scope).pathname;
  if (!pathname.startsWith(scopePath)) return;

  if (request.mode === 'navigate' || pathname.endsWith('/app.js') || pathname.endsWith('/styles.css')) {
    /* الشبكة الأول عشان أي نشر جديد يبان، والكاش بديل أوفلاين.
       مفتاح الكاش هوية المورد نفسه: app.js/styles.css كانا يكتبان فوق
       'index.html' فيقدَّم مصدر JS بدل اللوحة أول فتح أوفلاين (تدريب 10:56). */
    // تنقّل لملف معروف غير اللوحة (manifest/styles) كان يدهس بديل
    // الأوفلاين بمحتواه (تدريب 15:56): الكتابة فوق index.html لمسار اللوحة بس.
    const isNavigate = request.mode === 'navigate' &&
      (pathname === scopePath || pathname === scopePath + 'index.html');
    // شبكة معلّقة لا فاشلة كانت تحبس التنقل رغم نسخة مخزنة (مراجعة
    // 21:26): لو فيه كاش، الشبكة لها مهلة وبعدها الكاش يكسب؛ ولو مفيش
    // كاش ننتظر الشبكة نفسها بدل إلغائها بلا بديل.
    event.respondWith((async () => {
      const rawCached = await safeCacheMatch(isNavigate ? 'index.html' : request, { ignoreSearch: true });
      // مخزّن مسموم النوع كان يُقدَّم في سباق البطء بلا فحص (مراجعة
      // 16:56 منفذة): المخالف النوع كأنه غير موجود في كل البدائل.
      // الفرع الرئيسي قدّم الكاش لطلب Authorization رغم ادعاء storable
      // العكس (مراجعة 12:26 منفذة بـvm): بوابة تقديم كفرع cache-first.
      const requestPrivate = request.headers?.get?.('authorization') || request.headers?.get?.('cookie');
      const cached = !requestPrivate && rawCached && typeMatches(request, rawCached) ? rawCached : undefined;
      // نسخة أصل قديمة (?v= أقدم) بديل فشل شبكة بس، مش بديل بطء: تقديمها
      // بعد المهلة يخلط HTML جديد بـJS/CSS قديمين (مراجعة 21:56)
      const rawExact = isNavigate ? cached : await safeCacheMatch(request);
      const exactCached = !requestPrivate && rawExact && typeMatches(request, rawExact) ? rawExact : undefined;
      // شبكة معلّقة لا فاشلة مع غياب النسخة الدقيقة ووجود أقدم كانت تحبس
      // الصفحة بلا مهلة أصلًا (مراجعة 22:26): سقف مطلق 12 ثانية بعده
      // الإلغاء يحوّل التعليق لفشل فتكسب النسخة الأقدم كبديل فشل (قاعدة
      // 229: لا بديل بطء قصير، لكن لا تعليق أبدي).
      const hangGuard = cached && !exactCached ? new AbortController() : null;
      const hangTimer = hangGuard ? setTimeout(() => hangGuard.abort(), 12000) : null;
      // بناء Request من طلب navigate يرمي TypeError دائمًا فيُرفض
      // respondWith رغم سلامة الشبكة والكاش (مراجعة 07:56): التنقل
      // لغير اللوحة بـquery يبنى من الرابط لا من الطلب نفسه.
      const networkRequest = hangGuard
        ? (request.mode === 'navigate'
          ? new Request(request.url, { signal: hangGuard.signal, credentials: 'same-origin' })
          : new Request(request, { signal: hangGuard.signal }))
        : request;
      const network = (() => { try { return fetch(networkRequest, { cache: 'reload' }); } catch { return fetch(networkRequest); } })() // network-first كانت تُشبَع من كاش HTTP (تدريب 14:56)
        .then(async (response) => {
          // جسم علّق بعد الترويسات: مهلة hangGuard/سباق البطء تحسم عند
          // وصول الترويسات فالصفحة تعلّق رغم كاش أقدم (تدريب 17:56).
          // عند وجود بديل كاش يُقرأ الجسم بسباق مهلة والتعليق/الخطأ
          // يرجع للكاش كفشل شبكة، لا ردًا معلّقًا بلا نهاية.
          const bodyFallback = exactCached || cached;
          if (response.ok && bodyFallback && typeMatches(request, response)
            && typeof response.clone === 'function') {
            const probe = response.clone();
            if (typeof probe?.text === 'function') {
              const bodyOk = await withTimeout(
                Promise.resolve().then(() => probe.text()).then(() => true, () => false),
                exactCached ? 3500 : 12000, false,
              );
              if (!bodyOk) return bodyFallback;
            }
          }
          if (response.ok && !typeMatches(request, response)) {
            // محتوى غلط النوع (صيانة/SPA fallback): النسخة السليمة أولى
            return (isNavigate ? cached : exactCached) || response;
          }
          if (response.ok) {
            const copy = response.clone();
            // تنقّل لمسار غير اللوحة اتخزّن في كاش اللوحة (مراجعة
            // 18:26 منفذة): التخزين لتنقّل اللوحة والأصول المعروفة بس.
            const storablePath = isNavigate || request.mode !== 'navigate';
            // كتابة عائمة قد يقطعها إنهاء SW قبل put (مراجعة 06:56)
            event.waitUntil?.(runtimeVersionOk(request, copy, isNavigate)
              .then((ok) => ok && storablePath && storable(request, response) && caches.open(CACHE).then((cache) => cache.put(isNavigate ? 'index.html' : `${pathname.split('/').pop()}?v=${CACHE.match(/v(\d+)$/)[1]}`, copy) /* query عشوائي صنع مفاتيح كاش بلا سقف وسرًّا في المفتاح (مراجعة 03:56): الهوية المعروفة بس */))
              .catch(() => {})); // رفض put (امتلاء/Vary) كان unhandled صامتًا (تدريب 12:56)
            return response;
          }
          /* رد خطأ HTTP (404/500) مش نجاح: النسخة المخزنة السليمة أولى
             من صفحة خطأ (مراجعة 12:56 بمحاكاة). بس أصل مرقّم النسخة
             (?v=41) خطؤه الدائم كان يتغطى بنسخة أقدم للأبد بلا إشارة
             فيركد الإصلاح المنشور صامتًا (تدريب 06:56 منفذ): البديل
             للنسخة الدقيقة أو التنقّل بس، والخطأ يظهر لغيرهما. */
          return (isNavigate ? cached : exactCached) || response;
        })
        // تنقّل أوفلاين لمسار مجهول كان يرجع undefined لصفحة خطأ
        // المتصفح (مراجعة 11:26 منفذة): بديل 404/لوحة مخزن صريح.
        .catch(async () => {
          if (cached) return cached;
          if (!requestPrivate) {
            const prev = await previousCacheMatch(isNavigate ? 'index.html' : request, { ignoreSearch: true });
            if (prev && typeMatches(request, prev)) return prev;
          }
          if (request.mode !== 'navigate') return undefined;
          // بديلا الأوفلاين بلا فحص نوع قدّما مخزّنًا مسمومًا كصفحة
          // (مراجعة 20:56 منفذة في vm): المخالف كأنه غير موجود.
          // تنقّل لمسار مجهول بامتداد ملف (missing.js) كان يرجع undefined:
          // فحص نوع البديل بامتداد المطلوب رفض HTML لأنه مش JS (مراجعة
          // 21:26 منفذة في vm): البديل يُفحص كصفحة HTML دائمًا، و404 بحالتها.
          if (requestPrivate) return undefined; // بديل أوفلاين لطلب مصادقة تقديم كاش أيضًا (مراجعة 12:26)
          const htmlRequest = { url: new URL('404.html', request.url).href };
          const notFound = await safeCacheMatch('404.html');
          if (notFound && typeMatches(htmlRequest, notFound)) {
            return new Response(notFound.body, { status: 404, headers: notFound.headers });
          }
          const home = await safeCacheMatch('index.html');
          return home && typeMatches(htmlRequest, home) ? home : undefined;
        })
        .finally(() => { if (hangTimer) clearTimeout(hangTimer); });
      // سباق البطء حسم للكاش قبل وصول الترويسات فلا waitUntil مسجل
      // بعدُ وإنهاء SW يقطع تحديث الكاش صامتًا (مراجعة 03:56): إبقاء
      // الشبكة حية من لحظة إنشائها كفرع cache-first.
      try { event.waitUntil?.(network.catch(() => {})); } catch { /* حدث منتهٍ: الرد نفسه ماشي */ }
      if (!exactCached) return network;
      return Promise.race([
        network,
        new Promise((resolve) => setTimeout(() => resolve(exactCached), 3500)),
      ]);
    })());
    return;
  }

  // فرع cache-first كان يخزّن أي GET نفس الأصل بلا قائمة سماح ولا فحص
  // قابلية تخزين: رد محمي no-store اتخزّن بمفتاح URL واتقدّم بلا مصادقة
  // (تدريب 11:26 منفذ). المعروف بس يدخل الكاش، وغيره شبكة بس.
  const knownAsset = /(?:^|\/)(?:manifest\.webmanifest|404\.html)$/.test(pathname)
    || pathname.endsWith('/icons/icon.svg');
  if (!knownAsset) return;
  const requestPrivate = request.headers?.get?.('authorization') || request.headers?.get?.('cookie');
  /* باقي ملفات الواجهة المعروفة: الكاش الأول، وبعدين الشبكة مع تحديث الكاش */
  event.respondWith(
    safeCacheMatch(request, { ignoreSearch: true }).then((rawCached) => { // كتابة بمفتاح قانوني وقراءة بلا ignoreSearch: أيقونة ?v= ماتت أوفلاين رغم وجودها (تدريب 09:26)
      // فرع cache-first قدّم المخزّن بلا فحص نوع عكس الفرع الرئيسي
      // (مراجعة 20:56): المخالف miss والشبكة تحدّث الكاش.
      const cached = !requestPrivate && rawCached && typeMatches(request, rawCached) ? rawCached : undefined;
      // فرع cache-first بلا مهلة تعليق: شبكة معلّقة وبلا كاش حبست
      // الأيقونة/manifest بلا سقف (مراجعة 22:26 منفذة في vm): سقف مطلق
      // 12 ثانية كفرع اللوحة، وبعده الكاش أو فشل صريح.
      const hangGuard = new AbortController();
      const hangTimer = setTimeout(() => hangGuard.abort(), 12000);
      const network = fetch(request, { cache: 'reload', signal: hangGuard.signal }) // كاش HTTP أشبع التحديث الخلفي بقديم (مراجعة 13:26)
        .then((response) => {
          if (response.ok && storable(request, response) && typeMatches(request, response)) {
            const copy = response.clone();
            // وعد waitUntil(network) لم يشمل put المتسلسل (مراجعة 06:56)
            event.waitUntil?.(runtimeVersionOk(request, copy, false)
              .then((ok) => ok && caches.open(CACHE).then((cache) => cache.put(pathname.endsWith('/icons/icon.svg') ? 'icons/icon.svg' : pathname.split('/').pop(), copy)) /* query عشوائي على أصل معروف صنع مفاتيح بلا سقف (مراجعة 03:56) */)
              .catch(() => {}));
          }
          return response;
        })
        .catch(() => cached)
        .finally(() => clearTimeout(hangTimer));
      // تحديث كاش عائم قد يضيع بإنهاء SW بعد الرد (مراجعة 20:56)
      event.waitUntil?.(network.catch(() => {}));
      return cached || network;
    })
  );
});
