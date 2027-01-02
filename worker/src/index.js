// Cloudflare Worker للوحة «مبادرة رجال الفجر» — مصدر بيانات واحد (D1)
// بيخدم الموقع (API) وبوت Telegram (webhook) والتذكيرات (cron).
//
// الأسرار من env فقط ولا تُخترع قيم لها في الكود:
//   BOT_TOKEN, ADMIN_TOKEN, VIEW_TOKEN, OWNER_TELEGRAM_ID, WEBHOOK_SECRET,
//   BOARD_URL (رابط اللوحة لأزرار البوت)، ALLOWED_ORIGIN (أصل الموقع لـ CORS).
//
// الـ API:
//   GET  /api/board?view=VIEW_TOKEN
//        → { participants:[{id,name,baseStreak,sort}],
//            records:{date:{participantId:status}},
//            settings:{title,showStreaks,showTable,showRecordCard},
//            serverDate }   (serverDate بتوقيت Africa/Cairo)
//        ويُقبل أيضًا Authorization: Bearer ADMIN_TOKEN بدل رابط المشاهدة.
//   POST /api/record   Authorization: Bearer ADMIN_TOKEN
//        body { date, participantId, status: 'present'|'absent'|null }
//        status = null يمسح التسجيل ويرجع اليوم «؟/ناقص».
//   POST /telegram/webhook   (يتحقق من X-Telegram-Bot-Api-Secret-Token)

import {
  cairoNowParts,
  getBoardData,
  allowedOrigin,
  safeBoardUrl,
  handleUpdate,
  isPublicSecret,
  INITIATIVE_START,
  isValidDateString,
  recordStatus,
} from './bot.js';
import { runReminders } from './reminders.js';

// مقارنة ثابتة الزمن تقريبًا عشان التوكنات ما تتسربش من توقيت الرد.
// بياض طرفي من لصق السر (سطر جديد أخير) كان يقتل البوت والـAPI صامتًا
// بلا قناة إبلاغ (مراجعة 12:26 منفذة): تطبيع عند الاستهلاك، والعقود
// أصلًا ترفض البياض داخل التوكنات.
// سر رقمي في TOML بلا اقتباس كان يقفل كل شيء بـ401 مضلل (مراجعة
// 05:26): الرقم/الكبير نصّه هو السر المقصود.
const envSecret = (v) => (typeof v === 'string' ? v.trim()
  : (typeof v === 'number' || typeof v === 'bigint') ? String(v) : v);

// سر يساوي قيمة عامة منشورة لا سر أصلًا مهما طال (تدريب 16:26)،
// وصيغه المكافئة دلاليًا (حروف كبيرة/نقطة أخيرة/مضيف+مسار/t.me)
// عدّت مصادقة (مراجعتا 18:56 و19:26): مصدر صيغ واحد مشترك مع البوت.
// مقارنة الصيغ العامة بلا حساسية حالة: سر بحروف كبيرة لمضيف عام عدّى
// لأن القائمة خزّنت الصغيرة بس (مراجعة 19:26).
const secretIsPublic = (env, secret) => isPublicSecret(env, secret);
// readiness العامة بلا مصادقة كانت 6 استعلامات D1 لكل ضربة غريب فيستهلك
// الحصة ويسقط اللوحة والبوت (مراجعة 13:26): كاش isolate قصير بمفتاح
// هوية DB وبصمة إعداد، فتغيير سر/إعداد أو DB أخرى لا يرث نتيجة قديمة.
const readinessCache = new WeakMap();
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = allowedOrigin(env) ?? '';
  if (!origin || !allowed) return {};
  // ALLOWED_ORIGIN أصل واحد مضبوط من المالك (مثل https://example.pages.dev).
  // لا نعكس أي Origin جاي من المتصفح، ولا نستخدم * مع بيانات محمية بتوكن.
  // الوارد كان يُقارن خامًا بالمطبَّع فمكافئ دلالي (نقطة أخيرة/:443)
  // ياخد preflight 403 صامتًا (تدريب 04:26 منفذ): نفس التطبيع للطرفين،
  // والمكرر/غير القابل للتحليل لا CORS كما كان.
  if (allowedOrigin({ ALLOWED_ORIGIN: origin }) !== allowed) return {};
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin, Authorization',
  };
}

// شرطة أخيرة على مسار معروف أخفت سببًا بسيطًا خلف 404 عامة (تدريب
// 23:56): التشخيص يسمّي الشرطة، والفشل يبقى مغلقًا بلا توجيه ضمني.
function nearMissPath(pathname) {
  const known = ['/api/board', '/api/record', '/telegram/webhook'];
  if (pathname.length > 1 && pathname.endsWith('/') && known.includes(pathname.slice(0, -1))) {
    return 'المسار مش موجود — شيل الشرطة الأخيرة من العنوان.';
  }
  return 'المسار مش موجود.';
}

function json(request, env, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    // nosniff على كل رد لا الرئيسي بس: نوع معلن بلا تثبيت يخمنه متصفح (مراجعة 20:56)
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', Vary: 'Authorization', ...corsHeaders(request, env) }, // رد المشرف يختلف لنفس الرابط (مراجعة 18:56)
  });
}

function textResponse(body, status) {
  return new Response(body, { status, headers: { 'x-content-type-options': 'nosniff' } });
}

// مفاتيح JSON مكررة غموض عقد: المحلّل يبقي الأخير صامتًا فطلب يبدأ
// بمشارك غائب يكتب مشاركًا آخر حاضرًا (تدريب 23:26). مسح نصي قبل
// التحليل يرفض التكرار في أي مستوى، وفك هروب المفاتيح بالمقارنة بعد
// JSON.parse لكل مفتاح فالصيغة المهربية نفس المفتاح دلاليًا.
function hasDuplicateJsonKeys(text) {
  const stack = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      const top = stack[stack.length - 1];
      if (top?.keys && top.expectKey) {
        let key;
        try { key = JSON.parse(text.slice(i, j + 1)); } catch { return false; }
        if (top.keys.has(key)) return true;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j + 1;
    } else if (ch === '{') { stack.push({ keys: new Set(), expectKey: true }); i++; }
    else if (ch === '[') { stack.push({}); i++; }
    else if (ch === '}' || ch === ']') { stack.pop(); i++; }
    else if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top?.keys) top.expectKey = true;
      i++;
    } else i++;
  }
  return false;
}

// سقف بايتات أثناء القراءة لا بعدها: جسم ضخم كان يُقرأ كله في الذاكرة
// قبل أي فحص (مراجعة 17:56). التسجيل جسمه صغير ثابت (64KB سخية)،
// والويبهوك تحديث Telegram واحد (256KB). التجاوز 413 قبل التحليل،
// وchunked بلا Content-Length يقع في نفس السقف أثناء التدفق.
const RECORD_BODY_MAX_BYTES = 64 * 1024;
const WEBHOOK_BODY_MAX_BYTES = 256 * 1024;
// سقف الحجم بلا سقف زمن حبس الاستدعاء على جسم متقاطر وأخّر إقرار
// الويبهوك فتكرر التسليم ودهست كتابة متأخرة تصحيحًا أحدث (تدريب
// 18:26 منفذ): مهلة كلية لقراءة الجسم وإلغاء القارئ عندها.
const BODY_READ_TIMEOUT_MS = 10000;
async function readJsonBody(request, maxBytes, timeoutMs = BODY_READ_TIMEOUT_MS) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  let text;
  const reader = request.body?.getReader?.();
  if (reader) {
    const chunks = []; let total = 0;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      // رفض القارئ (انقطاع منتصف الجسم) عطل نقل لا JSON سام: كان يصل
      // catch العام فيرد الويبهوك 200 ويضيع التحديث بلا إعادة (مراجعة 23:56)
      let step;
      try {
        step = remaining <= 0 ? null : await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve(null), remaining)),
        ]);
      } catch { return { readError: true }; }
      if (step === null) {
        try { await reader.cancel(); } catch { /* الإلغاء أفضل جهد */ }
        return { timeout: true };
      }
      const { done, value } = step;
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* الإلغاء أفضل جهد */ }
        return { tooLarge: true };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    // فك متسامح استبدل بايتات فاسدة بـU+FFFD وخزّن اسمًا مشوهًا وختم
    // التحديث (تدريب/مراجعة 18:26 منفذ): fatal يرفض قبل أي كتابة.
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return { badEncoding: true }; }
  } else {
    try {
      text = await Promise.race([
        request.text(),
        new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
    } catch { return { readError: true }; }
    if (text === null) return { timeout: true };
    if (new TextEncoder().encode(text).byteLength > maxBytes) return { tooLarge: true };
  }
  if (hasDuplicateJsonKeys(text)) return { duplicate: true };
  return { value: JSON.parse(text) };
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') ?? '';
  const match = header.match(/^Bearer[ \t]+(.+)$/i); // NBSP فاصلًا عدّى رغم عقد المسافة/Tab (مراجعة 01:26)
  return match ? match[1].trim() : null;
}

// هيدرا Authorization مكرران يندمجان بفاصلة في Fetch فيرجعان 401
// عامًا حتى لو القيمتان صحيحتين، بلا إشارة للتكرار (تدريب 04:26
// منفذ) — عكس view/charset/مفاتيح JSON المكررة المسمّاة. الرفض
// يسمّي التكرار ولا يكشف صحة أي قيمة فليس عرّافًا.
function hasDuplicateAuth(request) {
  const header = request.headers.get('Authorization') ?? '';
  return /,\s*Bearer\s/i.test(header) || /\s/.test(bearerToken(request) ?? '');
}

async function handleBoard(request, env, url) {
  // بارامتر أمني مكرر غموض عقد: الأول-يكسب كان قرار مكتبة تحليل لا قرارنا،
  // ونفس الرابط ينجح أو يفشل بترتيب البارامترات (تدريب 14:26).
  if (url.searchParams.getAll('view').length > 1) {
    return json(request, env, { error: 'بارامتر المشاهدة مكرر.' }, 400);
  }
  if (hasDuplicateAuth(request)) {
    return json(request, env, { error: 'هيدر Authorization مكرر أو مشوّه — ابعت واحدًا بس.' }, 400);
  }
  const viewToken = url.searchParams.get('view');
  // VIEW المنشور مساوٍ BOT_TOKEN ينشر توكن البوت، وADMIN مساوٍ BOT/WEBHOOK
  // يسلّمه لكل مشرف: فشل مغلق بشكل الرفض العادي (مراجعة 16:56).
  // VIEW مساوٍ قيمة عامة (معرّف مالك/رابط) قرأ اللوحة بلا config أصلًا
  // (مراجعة 18:26 منفذة): نفس فشل ADMIN/BOT/WEBHOOK المغلق.
  const viewBad = envSecret(env.VIEW_TOKEN) && (safeEqual(envSecret(env.VIEW_TOKEN), envSecret(env.BOT_TOKEN))
    || secretIsPublic(env, envSecret(env.VIEW_TOKEN)));
  // ADMIN مساوٍ VIEW المنشور أو قيمة عامة: حامل المعروف أخذ تشخيص
  // المشرف من قراءة اللوحة رغم إغلاق الكتابة (مراجعة 17:26).
  const adminBad = envSecret(env.ADMIN_TOKEN) && (safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.BOT_TOKEN))
    || safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.WEBHOOK_SECRET))
    || safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.VIEW_TOKEN))
    || secretIsPublic(env, envSecret(env.ADMIN_TOKEN)));
  const authorized =
    (!viewBad && safeEqual(viewToken, envSecret(env.VIEW_TOKEN)))
    || (!adminBad && safeEqual(bearerToken(request), envSecret(env.ADMIN_TOKEN)));
  if (!authorized) {
    return json(request, env, { error: 'رابط المشاهدة غير صالح.' }, 401);
  }
  const { participants, records, settings, startDate, startDateInvalid, startDateOutOfRange, settingsConflictKeys, settingsTypeInvalidKeys, settingsNearMatchKeys, settingsBoolInvalidKeys, isolatedParticipantIds, isolatedCount, isolatedDiagnostics, orphanParticipantCount, orphanRecordCount, orphanRecordDates, invalidRecordCount, unknownStatusCount, invalidParticipantFieldCount } = await getBoardData(env);
  const isAdmin = !adminBad && safeEqual(bearerToken(request), envSecret(env.ADMIN_TOKEN));
  return json(request, env, {
    participants,
    records,
    settings,
    // start_date يعرفه البوت ولا تعرفه الواجهة فالرقمان يتباعدان جذريًا
    // (تدريب 21:26 منفذ: بوت 19 وموقع 2): نفس المرساة للسطحين.
    startDate,
    isolatedParticipantIds,
    isolatedCount,
    orphanRecordDates: orphanRecordDates ?? {}, // تواريخ اليتيم بلا معرّفات: شارة الويب أعلنت اكتمالًا فوق يتيم اليوم (مراجعة 08:56)
    // تحذيرا start_date للبوت بس فالويب بلا تفسير (مراجعة 15:26):
    // للمشرف فقط لا لكل مشاهد.
    ...(isAdmin ? { startDateInvalid: !!startDateInvalid, startDateOutOfRange: startDateOutOfRange ?? null, settingsConflictKeys: settingsConflictKeys ?? [], settingsTypeInvalidKeys: settingsTypeInvalidKeys ?? [], settingsNearMatchKeys: settingsNearMatchKeys ?? [], settingsBoolInvalidKeys: settingsBoolInvalidKeys ?? [], viewTokenValid: !viewBad && safeEqual(viewToken, envSecret(env.VIEW_TOKEN)), isolatedDiagnostics: isolatedDiagnostics ?? [], orphanParticipantCount: orphanParticipantCount ?? 0, orphanRecordCount: orphanRecordCount ?? 0, invalidRecordCount: invalidRecordCount ?? 0, unknownStatusCount: unknownStatusCount ?? 0, invalidParticipantFieldCount: invalidParticipantFieldCount ?? 0 } : {}), // عدّاد حقول فاسدة سقط من الحمولة (مراجعة 04:26)
    // توكن مشرف غلط صامت طول ما رابط المشاهدة سليم (مراجعة 20:56):
    // علم صريح لحامل الهيدر وحده، بلا مسح تلقائي عند العميل.
    ...(bearerToken(request) ? { adminTokenValid: isAdmin } : {}),
    serverDate: cairoNowParts().date,
  });
}

async function handleRecord(request, env, url) {
  if (hasDuplicateAuth(request)) {
    return json(request, env, { error: 'هيدر Authorization مكرر أو مشوّه — ابعت واحدًا بس.' }, 400);
  }
  // وسيط جرّد Authorization فالواجهة مسحت توكنًا سليمًا كأنه مرفوض
  // ودخل المشرف حلقة إعادة إدخال (تدريب 13:26): الغائب يُسمّى غائبًا
  // (لا يكشف صحة أي قيمة) والمرفوض وحده يمسح المحفوظ عند العميل.
  if (!bearerToken(request)) {
    return json(request, env, { error: 'غير مصرح بالتسجيل.', code: 'auth-missing' }, 401);
  }
  if (!envSecret(env.ADMIN_TOKEN)) {
    // غياب الإعداد رُدّ كرفض قيمة فمسح العميل توكنًا صحيحًا (مراجعة
    // 20:26): كود مميز لا يكشف صحة أي قيمة مرسلة.
    return json(request, env, { error: 'غير مصرح بالتسجيل.', code: 'auth-unconfigured' }, 401);
  }
  if (!safeEqual(bearerToken(request), envSecret(env.ADMIN_TOKEN))) {
    return json(request, env, { error: 'غير مصرح بالتسجيل.', code: 'auth-rejected' }, 401);
  }
  // تساوي توكن المشاهدة المنشور مع توكن المشرف بالغلط كان يحوّل رابط
  // المشاهدة لصلاحية تسجيل كاملة صامتًا (تدريب 19:26 منفذ): فشل مغلق.
  if (secretIsPublic(env, envSecret(env.ADMIN_TOKEN))) {
    console.error('token config error: ADMIN_TOKEN equals a public value; record blocked');
    return json(request, env, { error: 'غير مصرح بالتسجيل.', code: 'auth-rejected' }, 401);
  }
  if (envSecret(env.ADMIN_TOKEN) && ((envSecret(env.VIEW_TOKEN) && safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.VIEW_TOKEN)))
    || safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.BOT_TOKEN))
    || safeEqual(envSecret(env.ADMIN_TOKEN), envSecret(env.WEBHOOK_SECRET)))) { // ADMIN=BOT/WEBHOOK يسلّم السر الأعلى لكل مشرف (مراجعة 16:56)
    // الرد الخارجي لازم يطابق رفض أي توكن غلط حرفيًا: رسالة 503 صريحة
    // قبل المصادقة كانت عرّافًا يؤكد لأي غريب أن التوكن المنشور هو
    // توكن التسجيل (تدريب 22:56). التشخيص في السجل الداخلي فقط.
    console.error('token config error: VIEW_TOKEN equals ADMIN_TOKEN; record blocked');
    return json(request, env, { error: 'غير مصرح بالتسجيل.', code: 'auth-rejected' }, 401); // نفس شكل الرفض العادي (مراجعة 15:26)
  }
  // جسم مضغوط gzip سليم اترفض «مش UTF-8» مضللًا (تدريب 09:26): عقد
  // ترميز النقل صريح كـcharset — 415 يسمّي Content-Encoding، بلا كتابة.
  const contentEncoding = (request.headers.get('content-encoding') ?? '').trim().toLowerCase();
  if (contentEncoding && contentEncoding !== 'identity') {
    return json(request, env, { error: `ترميز نقل الجسم (${contentEncoding}) غير مدعوم — ابعت JSON بلا ضغط.` }, 415);
  }
  // ترميز معلن غير UTF-8 (UTF-16) كان يُقرأ UTF-8 فيُرفض JSON سليم
  // برسالة «مش JSON صالح» المضللة (تدريب 08:26 منفذ): عقد الترميز
  // صريح — 415 يسمي الترميز غير المدعوم، بلا كتابة.
  // regex على الترويسة كلها كان يطابق charset داخل قيمة بارامتر آخر
  // ويقبل تكرارًا متعارضًا (مراجعة 08:56 بتنفيذ): تحليل بارامترات
  // باحترام الاقتباس، اسم charset بالضبط، والتكرار رفض قبل الكتابة.
  const ctParams = [];
  {
    let cur = ''; let quoted = false; let escaped = false;
    for (const ch of (request.headers.get('content-type') ?? '')) {
      // اقتباس مهرب \" داخل بارامتر سابق قلب حالة الاقتباس فرفض طلبًا
      // سليمًا 415 (مراجعة 09:26): الهروب داخل الاقتباس لا يبدّل الحالة.
      if (escaped) { cur += ch; escaped = false; continue; }
      if (quoted && ch === '\\') { cur += ch; escaped = true; continue; }
      if (ch === '"') quoted = !quoted;
      if (ch === ';' && !quoted) { ctParams.push(cur); cur = ''; } else cur += ch;
    }
    ctParams.push(cur);
  }
  const charsets = ctParams.slice(1).map((p) => p.trim())
    .filter((p) => /^charset\s*=/i.test(p))
    .map((p) => p.replace(/^charset\s*=\s*/i, '').replace(/^"([^"]*)"$/, '$1').trim());
  if (charsets.length > 1) {
    return json(request, env, { error: 'بارامتر charset مكرر في Content-Type — ابعت ترميزًا واحدًا UTF-8.' }, 415);
  }
  // أي media type (أو غيابه) كان يكتب رغم عقد JSON الصارم (مراجعة
  // 05:26): application/json بس، والبارامترات بعدها مفحوصة.
  if ((ctParams[0] ?? '').trim().toLowerCase() !== 'application/json') {
    return json(request, env, { error: 'Content-Type لازم يكون application/json.' }, 415);
  }
  const charset = charsets[0];
  if (charset !== undefined && charset.toLowerCase() !== 'utf-8' && charset.toLowerCase() !== 'utf8') { // charset فارغ عدّى البوابة (مراجعة 01:26)
    return json(request, env, { error: `ترميز الجسم (${charset}) غير مدعوم — ابعت JSON بترميز UTF-8.` }, 415);
  }
  let body;
  try {
    const parsed = await readJsonBody(request, RECORD_BODY_MAX_BYTES);
    if (parsed.tooLarge) {
      return json(request, env, { error: 'جسم الطلب أكبر من الحد المسموح.' }, 413);
    }
    if (parsed.duplicate) {
      return json(request, env, { error: 'جسم الطلب فيه مفتاح مكرر.' }, 400);
    }
    if (parsed.timeout) {
      return json(request, env, { error: 'جسم الطلب اتأخر عن المهلة — جرّب تاني.' }, 408);
    }
    if (parsed.badEncoding) {
      return json(request, env, { error: 'جسم الطلب مش UTF-8 سليم.' }, 400);
    }
    if (parsed.readError) {
      return json(request, env, { error: 'قراءة جسم الطلب انقطعت — جرّب تاني.' }, 400);
    }
    body = parsed.value;
  } catch {
    return json(request, env, { error: 'جسم الطلب مش JSON صالح.' }, 400);
  }

  // مفاتيح مجهولة/query كانت تُبتلع فحقل CAS متوهَّم لا يحمي وتوكن في
  // URL يسافر للوجات (مراجعة 00:56 منفذة): عقد مغلق قبل أي كتابة.
  if (url?.search) return json(request, env, { error: 'مسار التسجيل لا يقبل query.' }, 400);
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some((k) => !['date', 'participantId', 'status', 'expected'].includes(k))) {
    return json(request, env, { error: 'جسم التسجيل فيه مفاتيح غير معروفة.' }, 400);
  }
  const { date, participantId } = body;
  if (!isValidDateString(date)) {
    return json(request, env, { error: 'التاريخ لازم يكون YYYY-MM-DD صالح.' }, 400);
  }
  if (date > cairoNowParts().date && body?.status !== null) {
    // الكتابة لمستقبل مرفوضة والمسح التصحيحي مسموح (مراجعة 01:26 منفذة)
    return json(request, env, { error: 'ما ينفعش تسجيل يوم لسه جاي.' }, 400);
  }
  if (date < INITIATIVE_START && body?.status !== null) {
    // مسح تصحيحي لسجل ملوث قبل البداية مسموح، والكتابة لا (مراجعة 15:26)
    return json(request, env, { error: 'التاريخ قبل بداية المبادرة (22/12).' }, 400);
  }
  // فوق 2^53 يُقرَّب المعرّف عند JSON.parse فيكتب مشاركًا آخر (تدريب 12:26)
  if (!Number.isSafeInteger(participantId) || participantId <= 0) {
    return json(request, env, { error: 'participantId لازم يكون رقمًا صحيحًا.' }, 400);
  }
  // status: 'present' | 'absent' | null فقط (null = مسح/رجوع لـ ؟).
  // غياب الحقل نفسه خطأ 400 مش مسح: طلب ناقص ما يمسحش تسجيل بالغلط.
  if (!body || !('status' in body)) {
    return json(request, env, { error: "status لازم تتبعت: 'present' أو 'absent' أو null للمسح." }, 400);
  }
  let status = null;
  if (body.status !== null) {
    // عقد API صارم: 'present'|'absent'|null حرفيًا. أسماء مستعارة ('#'/عربي)
    // أو أنواع ملفوفة (['present']) كانت تعدّي normalizeStatus العام وتتكتب
    // بره العقد (مراجعة 04:26)؛ التطبيع مكانه حساب السلاسل مش بوابة الكتابة.
    status = body.status;
    if (status !== 'present' && status !== 'absent') {
      return json(request, env, { error: "status لازم تكون 'present' أو 'absent' أو null." }, 400);
    }
  }

  let expected = undefined;
  if ('expected' in body) {
    if (body.expected !== null && body.expected !== 'present' && body.expected !== 'absent') {
      return json(request, env, { error: "expected لازم تكون 'present' أو 'absent' أو null." }, 400);
    }
    expected = body.expected;
  }
  let ok;
  try {
    ok = await recordStatus(env, { date, participantId, status, updatedBy: 'web-admin', expected });
  } catch { // فشل قراءة إعدادات كان 500 عامًا لا 503 مصنفة (مراجعة 05:26)
    return json(request, env, { error: 'الكتابة فشلت في قاعدة البيانات — جرّب تاني.' }, 503);
  }
  if (ok === 'before-start') {
    return json(request, env, { error: 'التاريخ قبل بداية التسجيل المضبوطة.' }, 400);
  }
  if (ok === 'conflict') {
    return json(request, env, { error: 'الحالة اتغيرت من سطح تاني — حدّث اللوحة قبل التسجيل.' }, 409);
  }
  if (ok === 'write-failed') {
    return json(request, env, { error: 'الكتابة فشلت في قاعدة البيانات — جرّب تاني.' }, 503);
  }
  if (!ok) {
    return json(request, env, { error: 'المشارك مش موجود أو غير نشط.' }, 404);
  }
  if (ok !== true) { // نتيجة كتابة غير معروفة كانت نجاحًا مفتوحًا (مراجعة 09:56)
    return json(request, env, { error: 'الكتابة فشلت في قاعدة البيانات — جرّب تاني.' }, 503);
  }
  return json(request, env, { ok: true, date, participantId, status });
}

async function handleWebhook(request, env, url) {
  // من غير WEBHOOK_SECRET مضبوط في env نرفض: webhook مفتوح يعني أي حد يقدر
  // يزوّر تحديثات باسم المالك.
  const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  // WEBHOOK_SECRET مساوٍ لتوكن منشور/موزّع (VIEW في config.js أو ADMIN
  // في روابط المشرفين) يحوّل حامله لمزوّر ويبهوك: فشل مغلق (مراجعة 15:56).
  const webhookSecret = envSecret(env.WEBHOOK_SECRET);
  const secretShared = webhookSecret && (safeEqual(webhookSecret, envSecret(env.VIEW_TOKEN))
    || safeEqual(webhookSecret, envSecret(env.ADMIN_TOKEN)) || safeEqual(webhookSecret, envSecret(env.BOT_TOKEN)) || secretIsPublic(env, webhookSecret));
  // وسيط كرّر هيدر السر فجمعه Fetch بفاصلة وقتل البوت 403 بلا تمييز
  // (تدريب 18:56): تكرار متطابق للقيمة الصحيحة نفس الاعتماد، وغيره
  // يُسمّى في اللوج والرد الخارجي موحّد ضد العرّافة.
  const secretParts = typeof secret === 'string' ? secret.split(',').map((s) => s.trim()) : [];
  const duplicated = secretParts.length > 1 && secretParts.every((s) => s === secretParts[0]);
  // سر فيه فاصلة بمقاطع مكررة ('aa,aa') مات 403 بهيدره الصحيح الواحد
  // لأن فك التكرار سبق المطابقة الحرفية (مراجعة 19:26): الحرفي أولًا.
  const presented = secret && webhookSecret && safeEqual(secret, webhookSecret)
    ? secret : duplicated ? secretParts[0] : secret;
  if (duplicated && !safeEqual(presented, webhookSecret)) console.error('webhook secret header duplicated');
  if (!webhookSecret || secretShared || !safeEqual(presented, webhookSecret)) {
    return textResponse('forbidden', 403);
  }
  // عقد ويبهوك مغلق كمسار التسجيل: text/plain وquery عدّيا ونُفّذا
  // (مراجعة 01:26). الإسقاط بـ200 كالجسم السام حتى لا تعيد Telegram
  // تسليم ما لن يُنفَّذ أبدًا، وبلا أي تنفيذ.
  const webhookCt = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const webhookEncoding = (request.headers.get('content-encoding') ?? '').trim().toLowerCase();
  if (webhookCt !== 'application/json' || url?.search || (webhookEncoding && webhookEncoding !== 'identity')) { // gzip ويبهوك كمسار التسجيل (تدريب 09:26)
    console.error('webhook bad content-type/query dropped');
    return textResponse('ok', 200);
  }
  let update;
  try {
    const parsed = await readJsonBody(request, WEBHOOK_BODY_MAX_BYTES);
    // جسم أكبر من الحد تحديث سام دائم: 413 أعاد تسليمه للأبد (مراجعة 06:56)؛ إسقاط بـ200 كالجسم الفاسد.
    if (parsed.tooLarge) { console.error('webhook body too large dropped'); return textResponse('ok', 200); }
    // جسم فاسد/مكرر بعد مصادقة صحيحة: 400 يدعو Telegram لإعادة تسليم
    // تحديث سام للأبد (مراجعة 04:56)؛ يُسقَط بـ200 ولوج، لا تنفيذ.
    if (parsed.duplicate) { console.error('webhook duplicate keys dropped'); return textResponse('ok', 200); }
    // مهلة/ترميز فاسد عطل نقل لا تحديث سام: 500 يدعو Telegram لإعادة
    // تسليم نظيفة بدل ختم فساد أو ضياع أمر (تدريب 18:26 منفذ).
    if (parsed.timeout) { console.error('webhook body timeout'); return textResponse('body timeout', 500); }
    if (parsed.badEncoding) { console.error('webhook bad utf-8'); return textResponse('bad encoding', 500); }
    if (parsed.readError) { console.error('webhook body read error'); return textResponse('body read error', 500); }
    update = parsed.value;
  } catch {
    console.error('webhook bad json dropped');
    return textResponse('ok', 200);
  }
  // نرد 200 دايمًا بعد التحقق عشان Telegram ما يعيدش الإرسال وينتج تسجيل مكرر؛
  // الأخطاء الداخلية بتتسجل في لوج الـ Worker.
  // غياب update_id من ويبهوك حقيقي تزوير/فساد: حجز منع التكرار بلا
  // مفتاح = إعادة منح صلاحية عند إعادة التسليم (تدريب 18:56 منفذ).
  if (!Number.isSafeInteger(update?.update_id) || update.update_id <= 0) { // سالب/ضخم يُحجز ويبتلع غيره (مراجعة 01:26)
    console.error('webhook bad update_id dropped');
    return textResponse('ok', 200);
  }
  try {
    const result = await handleUpdate(update, env);
    // فشل ختم إتمام الحجز مع 200 كان يترك إعادة تسليم متأخرة تعيد منح
    // admin فوق تخفيض أحدث (مراجعة 02:56 منفذة): 500 يدعو Telegram
    // لإعادة تسليم سريعة والحجز لسه جارٍ فيُختم كتكرار لا إعادة تنفيذ.
    if (result?.stampFailed) return textResponse('stamp failed', 500);
    // حجز جارٍ بائت بإقرار 200 ضاع نهائيًا (تدريب 17:26): 500 يبقي
    // إعادة تسليم Telegram حية لحد استرداد الحجز بعد 21 دقيقة.
    // إعادة تسليم أثناء تنفيذ طازج أُقرّت 200 فلو مات الأول ضاع الأمر
    // بلا رجوع (تدريب 18:26 منفذ): الجارٍ كالبائت يرد 500 حتى يُختم
    // الأول done=1 فتأخذ إعادة التسليم duplicate-update بـ200.
    if (result?.reason === 'duplicate-in-progress' || result?.reason === 'duplicate-in-progress-stale') return textResponse('claim in progress', 500);
    // فشل عابر غير ملتزم بـ200 منع إعادة تسليم Telegram فضاع الأمر
    // صامتًا رغم فك الحجز (مراجعة 03:56): 500 للعابر فقط، والتجاهل
    // الدائم (غير مدعوم/بوت/غريب) يفضل 200.
    if (['edited-reply-failed', 'edited-claim-error', 'claim-error', 'claim-failed', 'auto-delete-warn-failed'].includes(result?.reason) // claim-failed عابر كرمي الحجز: 200 ضيّع الأمر (مراجعة 06:56)
      || (result?.reason === 'error' && !result?.committed)) return textResponse('transient failure', 500);
  } catch (err) {
    console.error('webhook error:', err);
  }
  return textResponse('ok', 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // مضيف الـworker نفسه قيمة عامة منشورة في config.js: سر يساويه يعدّي
    // كل حراس القيمة العامة (مراجعة 21:26) فأصل الطلب يدخل الفحص.
    env = { ...env, API_BASE: env.API_BASE || url.origin };
    // محلّل URL يطبّع \\ ومقاطع النقطة قبل المقارنة فظهرت أسماء مستعارة
    // صامتة لمسارات الكتابة (/api\\record و/api/./board) لا تعرفها أي
    // قاعدة رصد حرفية (تدريب 11:56 منفذ): المسار الخام قبل التوجيه،
    // وما فيه شرطة معكوسة أو مقطع نقطة/نقطتين (ولو مرمّز %2e) مرفوض.
    const rawPath = String(request.url).replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (rawPath.includes('\\') || rawPath.split('/').some((seg) => /^(?:\.|%2e){1,2}$/i.test(seg))) {
      return json(request, env, { error: nearMissPath(url.pathname) }, 404);
    }

    if (request.method === 'OPTIONS') {
      // preflight ناجح لأي مسار عقد CORS أوسع من الحقيقي (مراجعة 20:56)
      if (!['/api/board', '/api/record'].includes(url.pathname)) {
        const knownOpt = { '/': 'GET, HEAD', '/telegram/webhook': 'POST' }[url.pathname];
        if (knownOpt) {
          const res = json(request, env, { error: 'الطريقة غير مدعومة على المسار ده.' }, 405);
          res.headers.set('allow', knownOpt);
          return res;
        }
        return json(request, env, { error: nearMissPath(url.pathname) }, 404);
      }
      const headers = corsHeaders(request, env);
      if (!headers['Access-Control-Allow-Origin']) {
        return new Response(null, { status: 403, headers: { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } }); // preflight بلا nosniff رغم إغلاق كل الردود (مراجعة 21:56)
      }
      return new Response(null, { status: 204, headers: { ...headers, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
    }

    try {
      // HEAD من مراقب uptime كان 404 رغم صحة الخدمة فانذار كاذب،
      // ومسار معروف بطريقة غلط لا يفرّق عن مسار غائب (تدريب 04:00
      // منفذ): HEAD يعكس حالة GET بلا جسم، والباقي 405 بـAllow.
      if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/') {
        // ok ثابت أخضر واللوحة 500 أخفى العطل عن المراقب (تدريب 18:56)،
        // وreadiness الأولى بقيت خضراء فوق أسرار متساوية وجداول غائبة
        // وتوكن بوت مشوّه (مراجعة 19:26 منفذة): فحص الأسرار تمييزًا
        // وصيغة وعمومية، ووجود الجداول الأساسية، لا SELECT 1 وحده.
        const secrets = ['VIEW_TOKEN', 'ADMIN_TOKEN', 'BOT_TOKEN', 'WEBHOOK_SECRET'].map((k) => envSecret(env[k]));
        // مالك مشوّه/غائب: البوت يرفض المالك والتذكير يستبعده وreadiness
        // خضراء (مراجعة 20:56): صيغة قانونية ومختلف عن معرّف البوت.
        const ownerRaw = String(env.OWNER_TELEGRAM_ID ?? '').trim();
        let ready = Boolean(env.DB && /^[1-9]\d{0,15}$/.test(ownerRaw) && Number(ownerRaw) <= 4503599627370495
          // مقارنة نصية: توكن بصفر بادئ (0123:) جعل المالك 123 هو البوت
          // نفسه وreadiness خضراء والمالك مقفول بره (مراجعة 15:26):
          // مقارنة رقمية وصيغة معرّف بوت قانونية بلا صفر بادئ.
          && Number(ownerRaw) !== Number(String(secrets[2] ?? '').split(':')[0])
          && secrets.every((s) => typeof s === 'string' && s)
          && new Set(secrets).size === secrets.length
          && /^[\x21-\x7E]+$/.test(secrets[0]) && /^[\x21-\x7E]+$/.test(secrets[1]) // مسافة/غير ASCII: الويب يرفض وreadiness خضراء (مراجعة 07:26)
          && /^[1-9]\d{0,15}:[A-Za-z0-9_-]+$/.test(secrets[2]) && Number(secrets[2].split(':')[0]) <= 4503599627370495 // معرّف بوت فوق 52 بت كسر عقد from.id (مراجعة 07:26)
          && /^[A-Za-z0-9_-]{1,256}$/.test(secrets[3]) // صيغة secret_token عند Telegram؛ غيرها يموت البوت وreadiness خضراء (مراجعة 04:56)
          && !secrets.some((s) => secretIsPublic(env, s))
          // روابط/أوامر موجهة مكسورة وreadiness خضراء (مراجعة 06:26):
          // BOARD_URL/ALLOWED_ORIGIN صالحان معًا وBOT_USERNAME بصيغة بوت.
          && Boolean(safeBoardUrl(env))
          && /^(?!.*__)[A-Za-z][A-Za-z0-9_]{1,28}bot$/i.test(String(env.BOT_USERNAME ?? '').trim().replace(/^@/, '')));
        const readyKey = [ownerRaw, ...secrets.map((s) => String(s ?? '')), String(env.BOARD_URL ?? ''), String(env.ALLOWED_ORIGIN ?? ''), String(env.BOT_USERNAME ?? ''), String(env.API_BASE ?? '')].join('\n'); // أصل الطلب المشتق بره مفتاح كاش readiness فورث مضيف خضرة مضيف آخر (مراجعة 03:56)
        // خانة واحدة + مفتاح فيه أصل الطلب: تناوب مضيفين أبطل الكاش
        // كل مرة (20 ضعف استعلامات، تدريب 07:26): خريطة بسقف 4 مفاتيح.
        const readyMap = env.DB && typeof env.DB === 'object' ? readinessCache.get(env.DB) : null;
        const cachedReady = readyMap?.get(readyKey);
        if (ready && cachedReady && cachedReady.expires > Date.now()) {
          ready = cachedReady.ready;
        } else if (ready) {
        if (ready) {
          try {
            const r = await env.DB.prepare(
              // processed_updates خارج الجرد فصحة خضراء فوق view يكسر
              // كل أمر بوت (تدريب 20:26 منفذ): الجداول الستة كلها نوعًا.
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('participants','records','telegram_users','settings','reminder_log','processed_updates')",
            ).all();
            ready = r?.success !== false && Array.isArray(r?.results)
              && new Set(r.results.map((x) => x.name)).size === 6;
            if (ready) {
              // جدول ناقص عمود من استعادة قديمة: اللوحة 500 وreadiness
              // خضراء (مراجعة 20:56): أعمدة أساسية لكل جدول.
              const cols = await env.DB.prepare(
                "SELECT 'participants' AS t, name, type, pk, [notnull], dflt_value FROM pragma_table_info('participants') UNION ALL SELECT 'records', name, type, pk, [notnull], dflt_value FROM pragma_table_info('records') UNION ALL SELECT 'telegram_users', name, type, pk, [notnull], dflt_value FROM pragma_table_info('telegram_users') UNION ALL SELECT 'settings', name, type, pk, [notnull], dflt_value FROM pragma_table_info('settings') UNION ALL SELECT 'reminder_log', name, type, pk, [notnull], dflt_value FROM pragma_table_info('reminder_log') UNION ALL SELECT 'processed_updates', name, type, pk, [notnull], dflt_value FROM pragma_table_info('processed_updates')",
              ).all();
              const have = new Set((cols?.results ?? []).map((x) => `${x.t}.${x.name}`));
              const need = ['participants.id','participants.name','participants.base_streak','participants.sort','participants.active','records.date','records.participant_id','records.status','records.updated_by','records.updated_at','telegram_users.telegram_id','telegram_users.display_name','telegram_users.role','telegram_users.can_view','telegram_users.can_edit','telegram_users.active','settings.key','settings.value','reminder_log.date','reminder_log.slot','reminder_log.sent_at','processed_updates.update_id','processed_updates.seen_at','processed_updates.claim_token','processed_updates.done']; // أعمدة مستخدمة غائبة من القائمة فصحة خضراء فوق بوت مكسور (مراجعة 21:26)
              // أعمدة بلا مفاتيح أساسية: الحجز INSERT OR IGNORE وON CONFLICT
              // ينهاران وreadiness خضراء (تدريب 21:56 منفذ) — القيد نفسه يُفحص.
              const pkHave = new Set((cols?.results ?? []).filter((x) => Number(x.pk) > 0).map((x) => `${x.t}.${x.name}`));
              const needPk = ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'];
              // PK زائد الأعمدة (records+status) مرّ لأن المطلوب جزء منه ثم
              // انهار ON CONFLICT عند أول كتابة (مراجعة 22:26 منفذة):
              // مجموعة المفتاح مطابقة تمامًا لا احتواء.
              // أنواع أعمدة معكوسة (id نصي/name BLOB) مرّت خضراء فوق
              // لوحة صفر مشاركين (مراجعة 01:26): affinity معلنة لكل عمود.
              const typeOf = new Map((cols?.results ?? []).map((x) => [`${x.t}.${x.name}`, String(x.type ?? '').toUpperCase()]));
              const intCols = ['participants.id','participants.base_streak','participants.sort','participants.active','records.participant_id','telegram_users.telegram_id','telegram_users.can_view','telegram_users.can_edit','telegram_users.active','processed_updates.update_id','processed_updates.done'];
              const typesOk = need.every((c) => intCols.includes(c) ? typeOf.get(c)?.includes('INT') : /TEXT|CHAR|CLOB/.test(typeOf.get(c) ?? ''));
              // عمود زائد NOT NULL بلا افتراضي (ترحيل/استعادة جزئية) يكسر كل
              // إدراج وreadiness خضراء (مراجعة 02:56)؛ زائد بافتراضي/قابل
              // للفراغ ترحيل مشروع يعدّي.
              const normDflt = (v) => { // افتراضي دلالي لا حرفي: (0)/+0/'0' سليمة وDEFAULT NULL مانع (مراجعة 09:56)
                if (v === null || v === undefined) return v;
                let s = String(v).trim();
                while (/^\(.*\)$/.test(s)) s = s.slice(1, -1).trim();
                if (/^'[0-9]+'$/.test(s)) s = s.slice(1, -1);
                return s.replace(/^\+(?=[0-9])/, '').toUpperCase() === 'NULL' ? 'NULL' : s.replace(/^\+(?=[0-9])/, '');
              };
              const extraBlocking = (cols?.results ?? []).some((x) => !need.includes(`${x.t}.${x.name}`)
                && Number(x.notnull) === 1 && (normDflt(x.dflt_value) == null || normDflt(x.dflt_value) === 'NULL'));
              // افتراضي عمود حالة بقيمة نهائية (done DEFAULT 1 من استعادة)
              // يولّد كل حجز متممًا وreadiness خضراء (تدريب 09:26): دلالة
              // الافتراضيات جزء من جرد البنية لا وجود الأعمدة فقط.
              const dfltOf = new Map((cols?.results ?? []).map((x) => [`${x.t}.${x.name}`, x.dflt_value === undefined ? undefined : x.dflt_value === null ? null : normDflt(x.dflt_value)])); // undefined غياب الحقل من موك، وnull الحقيقي من pragma بلا افتراضي
              const wantDflt = { 'participants.base_streak': '0', 'participants.sort': '0', 'participants.active': '1', 'telegram_users.display_name': "''", 'telegram_users.role': "'viewer'", 'telegram_users.can_view': '1', 'telegram_users.can_edit': '0', 'telegram_users.active': '1', 'settings.value': "''", 'processed_updates.done': '0', 'processed_updates.seen_at': "datetime('now')", 'records.updated_at': "datetime('now')", 'reminder_log.sent_at': "datetime('now')" }; // seen_at بلا افتراضي: حجز NULL مسحه التنظيف فتنفيذ مزدوج (مراجعة 11:26)
              const defaultsOk = Object.entries(wantDflt).every(([c, v]) => dfltOf.get(c) === undefined || dfltOf.get(c) === v);
              // NOT NULL للأعمدة المعروفة ذات الدلالة لا الزائدة فقط (مراجعة 11:26)
              const notnullOf = new Map((cols?.results ?? []).map((x) => [`${x.t}.${x.name}`, x.notnull]));
              const wantNotNull = need.filter((c) => !['records.updated_by', 'processed_updates.claim_token'].includes(c));
              const notNullOk = wantNotNull.every((c) => notnullOf.get(c) === undefined || Number(notnullOf.get(c)) === 1 || c.endsWith('.id') || c === 'telegram_users.telegram_id' || c === 'processed_updates.update_id');
              ready = cols?.success !== false && need.every((c) => have.has(c)) && typesOk && !extraBlocking && defaultsOk && notNullOk
                && needPk.every((c) => pkHave.has(c)) && pkHave.size === needPk.length;
            }
            if (ready) {
              // فهرس UNIQUE زائد/trigger من استعادة معدّلة: readiness
              // خضراء وأول كتابة بنفس الحالة تنجح والثانية 503 (تدريب
              // 07:56 منفذ) — قيود الكتابة جزء من جرد البنية لا الأعمدة
              // بس. الفهارس الفريدة المقبولة أصلها pk فقط.
              const idx = await env.DB.prepare(
                "SELECT 'index' AS kind, name, [unique] AS uq, origin FROM pragma_index_list('participants') UNION ALL SELECT 'index', name, [unique], origin FROM pragma_index_list('records') UNION ALL SELECT 'index', name, [unique], origin FROM pragma_index_list('telegram_users') UNION ALL SELECT 'index', name, [unique], origin FROM pragma_index_list('settings') UNION ALL SELECT 'index', name, [unique], origin FROM pragma_index_list('reminder_log') UNION ALL SELECT 'index', name, [unique], origin FROM pragma_index_list('processed_updates') UNION ALL SELECT 'trigger', name, 0, '' FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('participants','records','telegram_users','settings','reminder_log','processed_updates')",
              ).all();
              if (idx?.success === false || !Array.isArray(idx?.results)
                || idx.results.some((x) => x.kind === 'trigger' || (Number(x.uq) === 1 && x.origin !== 'pk'))) ready = false;
            }
            if (ready) {
              // قيد CHECK زائد/أضيق من استعادة (active = 1) أبقى الصحة
              // خضراء وتعطيل مستخدم مستحيل لحد ضغط الزر (تدريب 10:26):
              // قيود CHECK لكل جدول جرد مطبّع مقابل المخطط الحالي،
              // والزائد أو الناقص أو المختلف أحمر. غياب sql كله من موك
              // اختبار لا يُحسب (كافتراضيات undefined أعلاه)؛ الحقيقي
              // من sqlite_master يحمل sql دائمًا.
              const ddl = await env.DB.prepare(
                "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('participants','records','telegram_users','settings','reminder_log','processed_updates')",
              ).all();
              const ddlRows = ddl?.results ?? [];
              if (ddl?.success === false || !Array.isArray(ddl?.results)) ready = false;
              else if (ddlRows.some((x) => typeof x.sql === 'string')) {
                const checksOf = (sql) => {
                  const out = [];
                  const re = /check\s*\(/gi;
                  let m;
                  while ((m = re.exec(sql))) {
                    let i = m.index + m[0].length; let depth = 1; let inStr = false;
                    const start = i;
                    while (i < sql.length && depth > 0) {
                      const c = sql[i];
                      if (inStr) { if (c === "'") { if (sql[i + 1] === "'") i += 1; else inStr = false; } }
                      else if (c === "'") inStr = true;
                      else if (c === '(') depth += 1;
                      else if (c === ')') depth -= 1;
                      i += 1;
                    }
                    // مكافئ دلاليًا (معرّف مقتبس/أقواس زائدة/ترتيب IN/مقارنة
                    // معكوسة) كان أحمر كاذبًا دائمًا (مراجعة 10:56): تطبيع
                    // محدود للصيغ المكافئة لا توسيع لقبول الأضيق.
                    let expr = sql.slice(start, i - 1).replace(/\s+/g, '').toLowerCase()
                      .replace(/"([a-z_][a-z0-9_]*)"/g, '$1').replace(/`([a-z_][a-z0-9_]*)`/g, '$1')
                      .replace(/\[([a-z_][a-z0-9_]*)\]/g, '$1');
                    while (/^\(.*\)$/.test(expr)) {
                      let depth = 0; let wraps = true;
                      for (let j = 0; j < expr.length; j += 1) {
                        if (expr[j] === '(') depth += 1;
                        else if (expr[j] === ')') { depth -= 1; if (depth === 0 && j < expr.length - 1) { wraps = false; break; } }
                      }
                      if (!wraps) break;
                      expr = expr.slice(1, -1);
                    }
                    expr = expr.replace(/([a-z_][a-z0-9_]*)in\(([^()]*)\)/g,
                      (m, col, list) => `${col}in(${list.split(',').sort().join(',')})`);
                    expr = expr.replace(/^(\d+)(<=|<)([a-z_][a-z0-9_]*)$/,
                      (m, n, op, col) => `${col}${op === '<=' ? '>=' : '>'}${n}`);
                    out.push(expr);
                  }
                  return out.sort();
                };
                const wantChecks = {
                  participants: ['activein(0,1)', 'base_streak>=0', 'id>0'],
                  records: ["dateglob'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'anddate(date)isnotnullanddate(date)=date", "statusin('absent','present')"],
                  telegram_users: ['activein(0,1)', 'can_editin(0,1)', 'can_viewin(0,1)', "rolein('admin','owner','viewer')", 'telegram_id>0'],
                  settings: [],
                  reminder_log: ["dateglob'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'anddate(date)isnotnullanddate(date)=date", "slotin('evening','morning')"], // تاريخ سجل التذكير بلا CHECK كرر الإرسال (تدريب 12:56)
                  processed_updates: ['donein(0,1)'],
                };
                const stripSqlComments = (sql) => typeof sql === 'string' ? sql.replace(/'([^']|'')*'/g, (m) => m).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ') : sql; // CHECK/*x*/( وCOLLATE/*x*/NOCASE تجاوزا الحارس (مراجعة 10:26)
                const byName = new Map(ddlRows.map((x) => [x.name, stripSqlComments(x.sql)]));
                // معدِّلات دلالية ملزوقة بالتعريف (COLLATE NOCASE على مفتاح
                // إعدادات) وغياب FK/AUTOINCREMENT مرّت خضراء فوق مخطط
                // مختلف المعنى: دهس صامت ویتامى وإعادة استعمال معرّف
                // (تدريب+مراجعة 10:56). الشكل المتطابق لا يعني المعنى.
                // وجود كلمة FK/AUTOINCREMENT لا معناها: ON DELETE CASCADE
                // مسح تاريخ مشارك فوق خضراء، وFK على عمود غلط انهار أول
                // إدراج، وautoincrement كاسم عمود أعاد استعمال المعرّف
                // (تدريب+مراجعة 11:26): الفعل والموضع جزء من العقد.
                const recordsDdl = byName.get('records') ?? '';
                const ddlOk = [...byName.values()].every((sql) => typeof sql !== 'string'
                  || !/\bcollate\s+(?!binary\b)/i.test(sql))
                  && /\bid\s+integer\s+primary\s+key\s+autoincrement\b/i.test(byName.get('participants') ?? '')
                  && /\bparticipant_id\b[^,()]*\breferences\s+participants\s*\(\s*id\s*\)/i.test(recordsDdl)
                  && !/\bon\s+(?:delete|update)\s+(?:cascade|set\s+(?:null|default))/i.test(recordsDdl);
                ready = ddlOk && Object.entries(wantChecks).every(([t, want]) => typeof byName.get(t) === 'string'
                  && JSON.stringify(checksOf(byName.get(t))) === JSON.stringify([...want].sort()));
              }
            }
            if (ready) {
              // FK في جدول غير records (telegram_users→participants
              // CASCADE) مرّ أخضر وحذف مشارك مسح صف admin (مراجعة
              // 12:26): جرد FK للجداول الستة، المتوقع واحد فقط.
              const fk = await env.DB.prepare(
                "SELECT 'participants' AS tbl, [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('participants') UNION ALL SELECT 'records', [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('records') UNION ALL SELECT 'telegram_users', [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('telegram_users') UNION ALL SELECT 'settings', [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('settings') UNION ALL SELECT 'reminder_log', [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('reminder_log') UNION ALL SELECT 'processed_updates', [table], [from], [to], on_delete, on_update FROM pragma_foreign_key_list('processed_updates')",
              ).all();
              const fkRows = (fk?.results ?? []).filter((x) => x && typeof x.tbl === 'string' && 'from' in x);
              if (fk?.success === false) ready = false;
              else if (fkRows.length && !(fkRows.length === 1 && fkRows[0].tbl === 'records'
                && fkRows[0].table === 'participants' && fkRows[0].from === 'participant_id' && fkRows[0].to === 'id'
                && !/cascade|set/i.test(`${fkRows[0].on_delete} ${fkRows[0].on_update}`))) ready = false;
            }
            if (ready) {
              // شاهد بذرة بلا مشاركين (استعادة جزئية) صحة خضراء فوق
              // لوحة فارغة وإعادة schema لا تشفي (تدريب 19:56 منفذ).
              const seedRes = await env.DB.prepare(
                "SELECT (SELECT COUNT(*) FROM participants) AS p, (SELECT COUNT(*) FROM participants WHERE active = 1 AND typeof(name) = 'text' AND trim(name) <> '') AS a, (SELECT COUNT(*) FROM settings WHERE key = 'participants_seeded') AS s",
              ).all();
              const seed = seedRes?.results?.[0];
              // فشل استعلام الشاهد نفسه أبقى readiness خضراء (مراجعة 06:56)
              if (seedRes?.success === false || !seed || (seed.s > 0 && seed.p === 0) || (seed.a !== undefined && seed.p > 0 && seed.a === 0)) ready = false; // كل المشاركين معطّلين: لوحة ميتة بصحة خضراء (مراجعة 12:26)
            }
          } catch { ready = false; }
          if (env.DB && typeof env.DB === 'object') {
            const map = readinessCache.get(env.DB) ?? new Map();
            map.delete(readyKey);
            map.set(readyKey, { ready, expires: Date.now() + (ready ? 60000 : 10000) });
            while (map.size > 4) map.delete(map.keys().next().value);
            readinessCache.set(env.DB, map);
          }
        }
        }
        const res = json(request, env, ready ? { ok: true, service: 'fajr-board' } : { ok: false, service: 'fajr-board', error: 'not-ready' }, ready ? 200 : 503);
        return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/api/board') {
        const res = await handleBoard(request, env, url);
        return request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
      }
      if (request.method === 'POST' && url.pathname === '/api/record') {
        return await handleRecord(request, env, url);
      }
      if (request.method === 'POST' && url.pathname === '/telegram/webhook') {
        return await handleWebhook(request, env, url);
      }
      const known = { '/': 'GET, HEAD', '/api/board': 'GET, HEAD', '/api/record': 'POST', '/telegram/webhook': 'POST' }[url.pathname];
      // HEAD على 405/404 حمل جسمًا في المعالج (مراجعة 00:26): تجريد
      // صريح كمساري / و/api/board لا اعتماد على runtime المنصة.
      const stripHead = (res) => request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;
      if (known) {
        const res = json(request, env, { error: 'الطريقة غير مدعومة على المسار ده.' }, 405);
        res.headers.set('allow', known);
        return stripHead(res);
      }
      return stripHead(json(request, env, { error: nearMissPath(url.pathname) }, 404));
    } catch (err) {
      console.error('fetch error:', err);
      const res500 = json(request, env, { error: 'حصل خطأ داخلي.' }, 500);
      // جسم على HEAD عند 500 وحده بعد تجريد 404/405 (مراجعة 00:56)
      return request.method === 'HEAD' ? new Response(null, { status: res500.status, headers: res500.headers }) : res500;
    }
  },

  // cron كل ساعة (wrangler.toml) — منطق اختيار الساعة والاكتمال وعدم التكرار
  // كله في reminders.js.
  async scheduled(event, env, ctx) {
    // هوية الـcron: إضافة cron صيانة مستقبلًا لا تشغّل التذكير (مراجعة 20:56)
    // تعبير مكافئ معدّل من لوحة Cloudflare كان يوقف التذكير وينجح
    // صامتًا في Past Events (تدريب 04:56 منفذ): المجهول يفشل بصوت.
    if (event?.cron !== '0 * * * *') throw new Error(`unknown cron: ${event?.cron}`);
    ctx.waitUntil(
      runReminders(env, new Date(), fetch, event?.scheduledTime ?? null)
        .then((result) => {
          console.log('reminders:', JSON.stringify(result));
          // إعادة فحص فاشلة/صفر مشاركين أثناء الإرسال أوقفا باقي المستلمين
          // وبقيت الخانة مستهلكة وcron أخضر (مراجعة 02:56 منفذة): أي توصيل
          // جزئي بلا اكتمال أثناء الإرسال أحمر، لا قائمة أعلام فقط.
          // فحص 18:56 بدليل Cloudflare: أول waitUntil يفشل يُسجَّل حالة
          // التشغيلة، وابتلاع الفشل يخلي Past Events تقول نجاح كاذب.
          if (result.recheckFailed || result.noParticipantsDuringDelivery || (result.sent && result.delivered < (result.recipients?.length ?? 0) - (result.revokedDuringDelivery ?? 0) && !result.completedDuringDelivery) || result.reason === 'no-delivery' || result.reason === 'no-recipients' || result.reason === 'all-revoked' || result.reason === 'no-participants' || result.reason === 'missed-morning' || result.reason === 'missed-evening' || result.reason === 'claim-failed' || result.reason === 'rate-limited' || result.reason === 'ambiguous-delivery' || result.failures?.length || result.releaseFailed || result.missedMorning || result.missedEvening || result.missedEveningCheckFailed) {
            throw new Error(`reminders failed: ${result.reason ?? 'partial-delivery'}`);
          }
        })
        .catch((err) => {
          console.error('reminders error:', err);
          throw err;
        }),
    );
  },
};
