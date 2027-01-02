/* fajr-ui v183
  مبادرة رجال الفجر — واجهة اللوحة (GitHub Pages)
  الباك إند: Cloudflare Worker/D1 API + بوت تيليجرام (بره الملف ده).

  الإعدادات: window.FAJR_CONFIG من config.js (مش موجود في الريبو)
    { apiBase: "https://…workers.dev", viewToken: "…" }
  لو config.js مش موجود/ناقص أو الـAPI فشل → وضع تجريبي محلي localStorage
  وبيتعلم بوضوح فوق الصفحة. التسجيل التجريبي ما بيروحش لأي خادم.

  عقد الـAPI:
    GET  {apiBase}/api/board?view=TOKEN
      → { participants:[{id,name,baseStreak,sort}],
          records:{ "YYYY-MM-DD": { participantId: "present"|"absent" } },
          settings:{ title, showStreaks, showTable, showRecordCard },
          serverDate: "YYYY-MM-DD" }
    POST {apiBase}/api/record
      Authorization: Bearer ADMIN_TOKEN
      body { date, participantId, status: "present"|"absent"|null }  (null = مسح)

  توكن المشرف: بيتحفظ على الجهاز (localStorage) لحد الخروج أو رفض 401، عمره ما بيتحط في config.
  المشاهد من غير أي أزرار تسجيل؛ التنقل بين الأيام متاح للكل.

  حساب السلسلة:
    - baseStreak = سلسلة كل مشارك قبل فترة العرض/قبل أول سجل معروف.
    - بنمشي لورا من أحدث حضور لحد النهاردة: الحضور المتتالي بيعد،
      ولو وصلنا لأول سجل معروف من غير قطع بنضيف baseStreak.
    - الغياب بيقطع السلسلة (النهاردة غائب = صفر).
    - الناقص ؟ عمره ما يتحول غياب: لو فيه يوم ناقص قبل الحضور
      (أو بين أحدث حضور والنهاردة غير النهاردة نفسه) السلسلة «✓ مؤقت»
      لحد ما اليوم الناقص يتسجل، ومش بنضيف baseStreak عبر فجوة.
    - النهاردة لسه ما اتسجلش: السلسلة واقفة عند آخر حضور مسجل، مش صفر.
*/
'use strict';

/* ================= أدوات عامة وتواريخ ================= */

const $ = (id) => document.getElementById(id);
const pad2 = (n) => String(n).padStart(2, '0');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidKey(key) {
  if (typeof key !== 'string' || !DATE_RE.test(key) || key.startsWith('0000-')) return false; // سنة صفر صالحة واجهةً ومرفوضة خادمًا ومشيت 740 ألف يوم (مراجعة 05:26)
  const d = parseKey(key);
  return toKey(d) === key;
}
/* بنتعامل مع التواريخ كـUTC عشان مفيش يوم يزحف بسبب المنطقة الزمنية */
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d); // Date.UTC يحوّل 99 لـ1999 (مراجعة 06:26)
  return date;
}
function toKey(date) {
  return String(date.getUTCFullYear()).padStart(4, '0') + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
}
function addDays(key, n) {
  const d = parseKey(key);
  d.setUTCDate(d.getUTCDate() + n);
  return toKey(d);
}
/* النهاردة بتوقيت جهاز المستخدم (في وضع الـAPI بنفضل serverDate) */
function todayLocalKey() {
  const now = new Date();
  return String(now.getFullYear()).padStart(4, '0') + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
}
// منسّق Intl لكل صف وكل استطلاع: 4000 إنشاء 465ms مقابل 7ms مخزّنًا
// (مراجعة 07:26): منسّقان على مستوى الوحدة.
const dateFormatters = {
  short: new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'UTC' }),
  long: new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
};
function formatDate(key, style) {
  return (style === 'short' ? dateFormatters.short : dateFormatters.long).format(parseKey(key));
}

function el(tag, className, text) {
  // قائمة سماح وسوم: وسم script كان يفلت من جرد مصارف DOM ويحوّل اسم
  // مشارك مخزّن لكود في متصفح المشرف (مراجعة 23:26).
  if (!['bdi', 'button', 'div', 'span', 'strong', 'td', 'th', 'tr'].includes(tag)) {
    throw new Error('وسم غير مسموح في el: ' + tag);
  }
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function badge(kind, text) {
  return el('span', 'badge badge-' + kind, text);
}

/* ================= الحالة ================= */

const DEMO_KEY = 'fajr-board-demo-v1';
const ADMIN_KEY = 'fajr-board-admin-token';
const DEMO_ADMIN_KEY = 'fajr-board-demo-admin-token'; // توكن أُدخل تحت وعد «مش هيتبعت لخادم» لا يعيش في مفتاح توكن الـAPI (تدريب+مراجعة 00:56)
const PERIOD_KEY = 'fajr-board-period-v1';
const INITIATIVE_START = '2026-12-22'; // نفس INITIATIVE_START في worker/src/bot.js
const SHOW_ALL_KEY = 'fajr-board-show-all-v1';

const state = {
  mode: 'loading',          // 'api' | 'demo'
  modeReason: '',           // ليه إحنا في الوضع ده (بيتعرض للمستخدم)
  apiBase: '',
  viewToken: '',
  participants: [],         // [{id,name,baseStreak,sort}]
  records: {},              // {'YYYY-MM-DD': {participantId:'present'|'absent'}}
  settings: { title: 'مبادرة رجال الفجر', showStreaks: true, showTable: true, showRecordCard: true },
  today: todayLocalKey(),   // serverDate في وضع الـAPI، تاريخ الجهاز في التجريبي
  selected: todayLocalKey(),
  showAll: (() => { try { return localStorage.getItem(SHOW_ALL_KEY) === '1'; } catch (e) { return false; } })(),
  period: loadPeriod(),     // فترة الجدول الافتراضية: قبل/بعد النهاردة
  busy: false,
  pendingRefresh: false,
  pendingRefreshManual: false,
  demoSeedDay: null, // مرساة بداية الوضع التجريبي الثابتة
  startDate: null, // مرساة start_date من الخادم (نفس مرساة البوت)
  startDateInvalid: false,
  startDateOutOfRange: null,
  refreshSeq: 0, // آخر رد وصولًا مش أحدث بيانات (تدريب 20:56)
  refreshInFlight: 0,
  lastServerDate: null, // serverDate أحادي الاتجاه داخل الجلسة (تدريب 12:56)
  staleServerDate: false,
  pollFailures: 0, // فشل استطلاع متكرر/عبر منتصف الليل كان صامتًا والبانر يدّعي الاتصال (تدريب 12:56)
  staleReason: '', // 'future' | 'old' — اتجاه الرفض يسمّى صح في الرسالة (تدريب 16:56)
  demoUnsaved: false, // تسجيل تجريبي في الذاكرة فقط لا يدهسه تحديث رجوع (مراجعة 12:56)
  demoQuarantineFailed: false, // حجر الخام الفاسد فشل (ممتلئ): الحفظ ممنوع فوقه لحد نجاح الحجر (تدريب 17:56)
  demoTombstones: new Map(), // خلايا مسحتها للتو بوقت المسح: شاهد بلا عمر دهس كتابة تبويب أحدث (تدريب 19:26)
  isolatedParticipantIds: [],
  isolatedCount: 0,
  isolatedDiagnostics: [],
  settingsConflictKeys: [], // تعارض صفوف إعدادات يصل المشرف لا حقل ميت (مراجعة 16:56)
  settingsTypeInvalidKeys: [], // قيم إعدادات غير نصية تصل المشرف بعلم صريح (مراجعة 17:56)
  settingsNearMatchKeys: [], settingsBoolInvalidKeys: [], orphanParticipantCount: 0, orphanRecordCount: 0, invalidRecordCount: 0, invalidParticipantFieldCount: 0, // تشخيصات مشرف كانت تسقط في التطبيع (مراجعة 19:56)
  recordsVersion: 0, // إبطال مذكرة knownStart/recordDates عند أي كتابة محلية
};

function loadPeriod() {
  try {
    const saved = JSON.parse(localStorage.getItem(PERIOD_KEY) || 'null');
    if (saved && Number.isFinite(saved.before) && Number.isFinite(saved.after)) {
      return { before: clamp(saved.before, 0, 730), after: clamp(saved.after, 0, 90) };
    }
  } catch (e) { /* localStorage مقفول: نكمل بالافتراضي */ }
  return { before: 14, after: 7 };
}
function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, Math.round(n))); }

function apiAdminToken() {
  try { return (localStorage.getItem(ADMIN_KEY) || sessionStorage.getItem(ADMIN_KEY)) || ''; } catch (e) { return ''; }
}
function adminToken() {
  if (state.mode === 'demo') {
    try { return localStorage.getItem(DEMO_ADMIN_KEY) || ''; } catch (e) { return ''; }
  }
  return apiAdminToken();
}
function isAdmin() { return adminToken() !== ''; }

// صيغ الجمع العربية ست (CLDR) وحدودها ترجع كل مائة: ثنائية مفرد/جمع
// كانت تعرض «2 يوم» و«5 يوم» في أهم رقم باللوحة (بحث 01:26).
// غياب Intl.PluralRules (WebView قديم) كان يقتل الملف قبل بدء التشغيل
// (مراجعة 15:26): بديل يدوي لفئات الجمع العربية عند غيابه.
const dayPlural = (() => { try { return new Intl.PluralRules('ar-EG'); } catch (e) { return null; } })();
function dayUnit(n) {
  const cat = dayPlural ? dayPlural.select(n)
    : (n === 2 ? 'two' : (n % 100 >= 3 && n % 100 <= 10 ? 'few' : 'other'));
  if (cat === 'two') return 'يومين';
  if (cat === 'few') return 'أيام';
  return 'يوم';
}

/* ================= تطبيع بيانات اللوحة ================= */

function normalizeBoard(data, demo = false) {
  if (!data || !Array.isArray(data.participants) || data.participants.length === 0) {
    throw new Error('الرد مش فيه مشاركين');
  }
  // معرّفات بصيغ مكافئة (01 و1.0 و+2) كانت أشخاصًا منفصلين في العرض
  // وشخصًا واحدًا عند الكتابة، وid كائن/بوليان صار نصًا وهميًا، ومعرّف
  // فوق الآمن قُرّب لشخص آخر (مراجعة 00:56 منفذة): هوية قانونية واحدة.
  const canonId = (raw) => {
    if (typeof raw !== 'string' && typeof raw !== 'number') return null;
    const text = String(raw).trim();
    // 0x10/0b101 مرّت نصًا ثم Number() عند الكتابة كتب مشاركًا آخر
    // ورد الخادم طابق فأُعلن نجاح (مراجعة 06:26 منفذة): صيغ قواعد
    // الأعداد ليست هوية، والنصي الصريح للتجريبي بس (salim).
    if (/^[+-]?0[xXbBoO]/.test(text)) return null;
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) {
      const n = Number(text);
      return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
    }
    // نصي صريح للتجريبي بس: رد API بمعرّف salim قُبل عرضًا ثم أُرسل
    // participantId:null فرفض عام بعد متفائل (مراجعة 07:26 منفذة).
    return demo ? (text || null) : null;
  };
  // مشارك بمعرّف/اسم غير صالح كان يُسقط صامتًا فيكتمل اليوم بدونه
  // (مراجعة 06:26 منفذة): الرد كله يُرفض بصوت عالٍ كالهوية المكررة.
  if (data.participants.some((p) => !p || canonId(p.id) === null
    || typeof p.name !== 'string' || !p.name.trim())) {
    throw new Error('الرد فيه مشارك غير صالح الهوية أو الاسم');
  }
  const participants = data.participants
    .map((p, i) => ({
      id: canonId(p.id),
      // اسم ببياض مزدوج/أخير ينهار بصريًا في HTML فيطابق جاره بلا مميّز
      // (تدريب 16:56 منفذ): التطبيع على الصيغة المعروضة نفسها.
      // سقف 64 grapheme واسم تنسيق-فقط = «بدون اسم» كالبوت (مراجعة
      // 17:56): اسم طويل مدّد الجدول وحوار التأكيد في الموقع وحده.
      name: (() => {
        // قصّ قبل trim محا اسمًا ببياض بادئ طويل (مراجعة 03:26).
        const rawName = String(p.name);
        const leadSkip = rawName.search(/[^\s\p{Default_Ignorable_Code_Point}\u0000-\u001F\u007F-\u009F\u2800\u3164\uFFA0\u115F\u1160\uFFFC]/u);
        // surrogate وحيد في اسم خام (worker قديم قبل النشر اليدوي)
        // كان يعدّي خط الواجهة فيخرج غير سليم الترميز (تدريب 04:26):
        // المستهلك الأخير ينظّف بنفسه لا يعتمد على طبقة الخادم وحدها.
        const flat = (leadSkip > 0 ? rawName.slice(leadSkip, leadSkip + 4096) : rawName.slice(0, 4096)).replace(/[\u0000-\u001F\u007F\u0085\u2028\u2029\u202A-\u202E\u2066-\u2069\u061C]/g, ' ').replace(/([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDFFF]/g, (m, pair) => pair ?? '').replace(/[\u{E0000}-\u{E007F}]/gu, '').replace(/\s+/g, ' ').trim(); // محارف وسم بسر غير مرئي (تدريب 13:56)
        const flatVisible = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(flat) ? flat : flat.normalize('NFKC'); // Ⓐⓗⓜⓔⓓ «بدون اسم» في الويب وAhmed في البوت (مراجعة 20:26)
        if (!/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(flatVisible)) return 'بدون اسم';
        const units = typeof Intl !== 'undefined' && Intl.Segmenter
          ? [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(flatVisible)].map((x) => x.segment)
          : [...flatVisible];
        // سقف غرافيم بلا سقف وحدات: عنقود تشكيل 5000 وحدة عدّى
        // (مراجعة 20:26 منفذة) — سقف ثانٍ بوحدات UTF-16.
        let out = '';
        for (const unit of units.slice(0, units.length > 64 ? 63 : 64)) {
          if (out.length + unit.length > 255) { if (/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(out)) return out + '…'; const head = [...unit].slice(0, 32).join(''); return /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(head) ? head + '…' : 'بدون اسم'; } // قنبلة تشكيل أول حرف محَت الاسم في الويب كالبوت (تدريب 08:56)
          out += unit;
        }
        return units.length > 64 ? out.slice(0, 255) + '…' : out;
      })(),
      baseStreak: typeof p.baseStreak === 'number' && Number.isFinite(p.baseStreak) && Math.trunc(p.baseStreak) <= 36600 ? Math.max(0, Math.trunc(p.baseStreak)) : 0, // سقف قرن كالبوت/shared: فوقه فساد لا سلسلة (مراجعة 02:56) // إكراه true/[17] لرقم كان يخترع سلسلة (مراجعة 05:26)
      sort: typeof p.sort === 'number' && Number.isFinite(p.sort) && Math.abs(p.sort) <= Number.MAX_SAFE_INTEGER ? p.sort : Number.MAX_SAFE_INTEGER - 100000 + i, // sort ضخم Infinity/JSON null باعد الويب عن البوت (مراجعة 04:56) // null/''/[] أُكرِهت صفرًا فتصدّرت (مراجعة 14:26)
    }))
    .sort((a, b) => (a.sort - b.sort) || (Number(a.id) - Number(b.id)) || a.name.localeCompare(b.name, 'ar'));
  if (participants.length === 0) throw new Error('الرد مش فيه مشاركين صالحين');
  // هوية مكررة بعد التطبيع (1 و"1") صنعت شخصًا شبحًا يرث حضور غيره
  // ويكمل اليوم كذبًا (تدريب 16:26 منفذ): الرد كله يُرفض بصوت عالٍ.
  if (new Set(participants.map((p) => p.id)).size !== participants.length) {
    throw new Error('الرد فيه مشارك مكرر الهوية');
  }
  // اسمان متطابقان لا يُميَّزان في الجدول/الأزرار (مراجعة 16:26):
  // مميّز ثابت بالمعرّف عند التكرار فقط.
  // عدّاد كائن عادي يقرأ constructor/__proto__ من البروتوتايب فلا يصل
  // العدّ لاتنين أبدًا (مراجعة+تدريب 16:56 منفذان): Map صريح.
  // اسم يختلف بـZWSP بس متطابق بصريًا (مراجعة 17:14 منفذة): مفتاح
  // المقارنة يجرّد محارف العرض الصفرية.
  // NFC/NFD وتطويل وتشكيل وياء/كاف فارسية تطابق بصري بلا مميّز
  // (مراجعة 17:56): نفس مفتاح البوت للمقارنة فقط.
  // نفس طيّات مفتاح البوت (مراجعة+تدريب 20:56): توائم بصرية عربية
  // وغير مرئية ومتشابهات سيريلية تأخذ مميّزًا في الواجهة كالبوت.
  const homoglyphs = { '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041A': 'K', '\u041C': 'M', '\u041D': 'H', '\u041E': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T', '\u0425': 'X', '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0397': 'H', '\u0399': 'I', '\u039A': 'K', '\u039C': 'M', '\u039D': 'N', '\u039F': 'O', '\u03A1': 'P', '\u03A4': 'T', '\u03A7': 'X', '\u03B1': 'a', '\u03BF': 'o', '\u0555': 'O', '\u13AA': 'A', '\u13B3': 'W', '\u13F4': 'Y', '\u03C1': 'p', '\u0455': 's', '\u0456': 'i', '\u04BB': 'h', '\u0458': 'j', '\u03BA': 'k', '\u03C4': 't', '\u0585': 'o', '\u0578': 'n', '\u0561': 'a', '\u0565': 'e', '\u0570': 'h', '\u0396': 'Z', '\u03B6': 'z', '\u039B': 'L', '\u03BB': 'l', '\u03A8': 'Y', '\u03C8': 'y', '\u0405': 'S', '\u0454': 'e', '\u0131': 'i', '\u0142': 'l', '\u00F8': 'o', '\u0111': 'd', '\u03BD': 'v', '\u03C5': 'u', '\u03C7': 'x', '\u03C9': 'w', // ı/ł/ø/đ وν/υ/χ/ω بلا مميّز (مراجعة 10:26)
 '\uAB7A': 'a', '\uAB83': 'w', '\uABC4': 'y' }; // Ζ/Cherokee وصلت البوت ولم تصل الويب (مراجعة 20:26) // صغيرة سيريلية/يونانية (02:26) وأرمينية (مراجعة 10:26)
  const SMALL_CAPS = { '\u1D00':'a','\u0299':'b','\u1D04':'c','\u1D05':'d','\u1D07':'e','\uA730':'f','\u0262':'g','\u029C':'h','\u026A':'i','\u1D0A':'j','\u1D0B':'k','\u029F':'l','\u1D0D':'m','\u0274':'n','\u1D0F':'o','\u1D18':'p','\uA7AF':'q','\u0280':'r','\uA731':'s','\u1D1B':'t','\u1D1C':'u','\u1D20':'v','\u1D21':'w','\u028F':'y','\u1D22':'z','\u0251':'a','\u0261':'g' }; // توائم small-caps/ɑ وصلت البوت 03:56 ولم تصل الويب (مراجعة 04:26)
  const nameKey = (n) => n.normalize('NFKC')
    .replace(/[\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\uA7AF\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22\u0251\u0261]/g, (c) => SMALL_CAPS[c])
    .replace(/[\u{1F3FB}-\u{1F3FF}\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\u061D\u0640\u0674\u06D6-\u06ED\u2800\u3164\uFFA0\u115F\u1160\uFFFC]/gu, '') // لون بشرة توأم في الويب وحده (مراجعة 09:26) // علامات قرآنية وحشوات هانغول/برايل آخر الاسم توأم بلا مميّز (تدريب 14:26، مراجعة 12:56)
    .replace(/[\u06CC\u06D2\u06C7\u06D3]/g, '\u064A').replace(/[\u06A9\u06AA]/g, '\u0643').replace(/[\u06C0\u06C3]/g, '\u0647').replace(/[\u2C80\u2C81]/g, 'a') // ڪ/ے/ۀ/ⲁ (09:56) وٷ/ۓ (تدريب 10:26)
    .replace(/[\u0672\u0673]/g, '\u0627') // ٲ/ٳ توأم آ/إ (تدريب 10:26)
    .replace(/[\u06C1\u06BE\u06D5]/g, '\u0647') // ھ/ہ/ە توائم ه (تدريب 17:26)
    .replace(/\p{Nd}/gu, (c) => { const cp = c.codePointAt(0); const z = ND_ZERO.find((b) => cp >= b && cp <= b + 9); return z === undefined ? c : String(cp - z); }) // كل Nd لا العربية فقط: توأم १/1 (تدريب 01:56)
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627').replace(/\u0629/g, '\u0647')
    .replace(/\u0649/g, '\u064A').replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A')
    .replace(/[\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0430\u0435\u043E\u0440\u0441\u0445\u0391\u0392\u0395\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A7\u03B1\u03BF\u0555\u13AA\u13B3\u13F4\u03C1\u0455\u0456\u04BB\u0458\u03BA\u03C4\u0585\u0578\u0561\u0565\u0570\u0396\u03B6\u039B\u03BB\u03A8\u03C8\u0405\u0454\uAB7A\uAB83\uABC4\u0131\u0142\u00F8\u0111\u03BD\u03C5\u03C7\u03C9]/g, (c) => homoglyphs[c]) // مفاتيح جدول بلا regex تطبيق: Ζ/Ѕ توأم بلا مميّز في الويب (تدريب 09:56)
    .toLowerCase()
    .replace(/\p{M}/gu, '') // İ تخفض لـi+U+0307 فتوأمها i̇ بلا مميّز في الواجهة وحدها (تدريب 08:26)
    .replace(/vv/g, 'w').replace(/cl/g, 'd').replace(/rn/g, 'm').replace(/0/g, 'o').replace(/5/g, 's').replace(/[1l]/g, 'i') // ملتبسات ASCII كالبوت (تدريب 05:26) وvv/cl/5 وصلت البوت ولم تصل الويب فأزرار بلا مميّز (مراجعة 07:56)
    .replace(/[\s.!؟?،,؛;:…\-•]+$/u, ''); // ترقيم أخير توأم كالبوت (تدريب 21:56)
  // نقطة ثابتة على المخرجات (تدريب+مراجعة 18:26): اسم حرفي «أحمد (#1)»
  // لثالث صارع المميَّز الأول، و(#رقم غيره) زوّر مميّزًا؛ إعادة فحص
  // التسميات النهائية لحد التفرّد.
  const ND_ZERO = [0x30,0x660,0x6F0,0x7C0,0x966,0x9E6,0xA66,0xAE6,0xB66,0xBE6,0xC66,0xCE6,0xD66,0xDE6,0xE50,0xED0,0xF20,0x1040,0x1090,0x17E0,0x1810,0x1946,0x19D0,0x1A80,0x1A90,0x1B50,0x1BB0,0x1C40,0x1C50,0xA620,0xA8D0,0xA900,0xA9D0,0xA9F0,0xAA50,0xABF0,0xFF10,0x104A0,0x10D30,0x10D40,0x11066,0x110F0,0x11136,0x111D0,0x112F0,0x11450,0x114D0,0x11650,0x116C0,0x116D0,0x116DA,0x11730,0x118E0,0x11950,0x11BF0,0x11C50,0x11D50,0x11DA0,0x11DE0,0x11F50,0x16130,0x16A60,0x16AC0,0x16B50,0x16D70,0x1CCF0,0x1D7CE,0x1D7D8,0x1D7E2,0x1D7EC,0x1D7F6,0x1E140,0x1E2F0,0x1E4F0,0x1E5F1,0x1E950,0x1FBF0]; // كل كتل Nd (مراجعة 01:56)
  const foldForged = (s) => String(s).normalize('NFKC')
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\u061D]/gu, '')
    .replace(/\p{Nd}/gu, (c) => { const cp = c.codePointAt(0); const z = ND_ZERO.find((b) => cp >= b && cp <= b + 9); return z === undefined ? c : String(cp - z); })
    .replace(/[lI|]/g, '1').trim(); // مميّز مزوّر بحرف ملتبس (#l) فلت (تدريب 20:26)
  for (let round = 0; round < 4; round += 1) {
    const nameCounts = new Map();
    for (const p of participants) nameCounts.set(nameKey(p.name), (nameCounts.get(nameKey(p.name)) ?? 0) + 1);
    let changed = false;
    for (const p of participants) {
      const forged = foldForged(p.name).match(/[\(\[\{]\s*#\s*(\d+)\s*[\)\]\}][\s.!؟?،,؛;:…#\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}‍️]*$/u); // لاحقة إيموجي/لون بشرة/# أفلتت المزوّر في الويب (مراجعة 12:26)
      if ((nameCounts.get(nameKey(p.name)) > 1 || (forged && forged[1] !== String(p.id)))
        && !p.name.endsWith(`(#${p.id})`)) { p.name = `${p.name} (#${p.id})`; changed = true; }
    }
    if (!changed) break;
  }
  // سقف 4 جولات اختُرق بسلسلة أسماء مصنوعة فخرجت تسميتان متطابقتان
  // بصريًا في الواجهة كالبوت (مراجعة 22:26 منفذة): إلحاق قسري بالمعرّف
  // للمكررين الباقين حتى التفرّد، بحد بعدد المشاركين.
  for (let extra = 0; extra <= participants.length + 4; extra += 1) {
    const counts = new Map();
    for (const p of participants) counts.set(nameKey(p.name), (counts.get(nameKey(p.name)) ?? 0) + 1);
    const dup = participants.filter((p) => counts.get(nameKey(p.name)) > 1);
    if (!dup.length) break;
    for (const p of dup) p.name = `${p.name} (#${p.id})`;
  }

  // records/يوم بصيغة مصفوفة: فهارسها صارت معرّفات واخترعت حضورًا
  // (مراجعة 06:26 منفذة). الشكل الغلط يُرفض، والغائب بس افتراضي.
  if (data.records !== undefined && (!data.records || typeof data.records !== 'object' || Array.isArray(data.records))) {
    throw new Error('الرد فيه سجلات بصيغة غلط');
  }
  if (data.settings !== undefined && (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings))) {
    throw new Error('الرد فيه إعدادات بصيغة غلط');
  }
  const records = {};
  // فحص العضوية خطيًا لكل خلية جعل التطبيع تربيعيًا (مراجعة 11:56
  // مقاسة: 365 ألف خلية 4.3 ثانية): مجموعة معرّفات مرة واحدة.
  const participantIds = new Set(participants.map((p) => p.id));
      // أسماء مستعارة عربية/رمزية كالبوت: «غائب» سقطت ناقصًا هنا
      // وغائبًا هناك لنفس البيانات (مراجعة 05:56)
      // جدول بلا بروتوتايب: حالة constructor/__proto__ ورثت قيمة truthy
      // فاكتمل اليوم كذبًا (تدريب 12:26 منفذ)، و«غايب» المصري غياب.
      const aliasTable = Object.assign(Object.create(null), { present: 'present', 'حاضر': 'present', 'حاضرة': 'present', 'حضور': 'present', 'حاضرا': 'present', 'حضورا': 'present', 'حضر': 'present', 'حضرت': 'present', 'حضرتا': 'present', '✓': 'present', '✔': 'present', '☑': 'present', '✅': 'present', '🟢': 'present', '🟩': 'present', '👍': 'present', '🟡': 'missing', '🟨': 'missing', yes: 'present', true: 'present', '1': 'present', '١': 'present', '۱': 'present',
        absent: 'absent', 'غائب': 'absent', 'غايب': 'absent', 'غائبة': 'absent', 'غايبة': 'absent', 'غياب': 'absent', 'غائبا': 'absent', 'غايبا': 'absent', 'غيابا': 'absent', 'غاب': 'absent', 'غابت': 'absent', 'متغيب': 'absent', 'متغيبة': 'absent', 'غير حاضر': 'absent', 'غير حاضرة': 'absent', 'مش حاضر': 'absent', 'مش حاضرة': 'absent', 'لم يحضر': 'absent', 'لم تحضر': 'absent', 'ما حضر': 'absent', 'ما حضرش': 'absent', 'ما حضرتش': 'absent', 'محضرش': 'absent', 'محضرتش': 'absent', 'غير حاضرا': 'absent', 'غيرحاضر': 'absent', 'غيرحاضرة': 'absent', 'غيرحاضرا': 'absent', 'مشحاضر': 'absent', 'مشحاضرة': 'absent', 'لميحضر': 'absent', 'مش حاضرا': 'absent', 'مشحاضرا': 'absent', 'متغيبا': 'absent', 'لم يحضرا': 'absent', 'لم تحضرا': 'absent', 'ما حضرا': 'absent', 'لميحضرا': 'absent', 'غابتا': 'absent', '#': 'absent', '✗': 'absent', '✕': 'absent', '✖': 'absent', '✘': 'absent', '❎': 'absent', '❌': 'absent', '🔴': 'absent', '🟥': 'absent', '👎': 'absent', no: 'absent', false: 'absent', '0': 'absent', '٠': 'absent', '۰': 'absent', 'موجود': 'present', 'موجودة': 'present', 'موجودا': 'present', 'مش موجود': 'absent', 'مش موجودة': 'absent', 'مش موجودا': 'absent', 'غير موجود': 'absent', 'غير موجودة': 'absent', 'غير موجودا': 'absent', 'غيرموجود': 'absent', 'غيرموجودة': 'absent', 'غيرموجودا': 'absent', 'مشموجود': 'absent', 'مشموجودة': 'absent', 'مشموجودا': 'absent', 'ليس حاضر': 'absent', 'ليست حاضرة': 'absent', 'ليس موجود': 'absent', 'ليست موجودة': 'absent', 'حاضر ✅': 'present', 'حاضرة ✅': 'present', 'present ✅': 'present', 'غائب ❌': 'absent', 'غائبة ❌': 'absent', 'absent ❌': 'absent', 'حاضرون': 'present', 'حاضرين': 'present', 'حاضرات': 'present', 'موجودون': 'present', 'موجودين': 'present', 'موجودات': 'present', 'حضروا': 'present', 'غائبون': 'absent', 'غائبين': 'absent', 'غائبات': 'absent', 'غايبون': 'absent', 'غايبين': 'absent', 'غايبات': 'absent', 'متغيبون': 'absent', 'متغيبين': 'absent', 'متغيبات': 'absent', 'غابوا': 'absent', 'غير حاضرون': 'absent', 'غير حاضرين': 'absent', 'غير حاضرات': 'absent', 'مش حاضرون': 'absent', 'مش حاضرين': 'absent', 'مش حاضرات': 'absent', 'مش موجودون': 'absent', 'مش موجودين': 'absent', 'مش موجودات': 'absent', 'غير موجودون': 'absent', 'غير موجودين': 'absent', 'غير موجودات': 'absent', 'ناقصا': 'missing', 'ناقصون': 'missing', 'ناقصين': 'missing', 'لسه جايين': 'future', 'حاضران': 'present', 'حاضرتان': 'present', 'حاضرتين': 'present', 'موجودان': 'present', 'موجودتان': 'present', 'موجودتين': 'present', 'غائبان': 'absent', 'غائبتان': 'absent', 'غائبتين': 'absent', 'متغيبان': 'absent', 'متغيبتان': 'absent', 'متغيبتين': 'absent', 'لم يحضروا': 'absent', 'لم يحضرن': 'absent', 'ما حضروش': 'absent', 'ما حضرنش': 'absent', 'محضروش': 'absent', 'محضرنش': 'absent', 'ناقصات': 'missing', 'ناقصان': 'missing', 'ناقصتان': 'missing', 'ناقصتين': 'missing', 'لسه جايتان': 'future', 'لسه جايتين': 'future', 'جه': 'present', 'جت': 'present', 'جاء': 'present', 'جاءت': 'present', 'مجاش': 'absent', 'ماجاش': 'absent', 'ما جاش': 'absent', 'لسه مجاش': 'absent', 'لسه ماجاش': 'absent', 'لسه ما جاش': 'absent', 'مجاتش': 'absent', 'ما جاتش': 'absent', 'لسه مجاتش': 'absent', 'لسه ما جاتش': 'absent', 'حاضره': 'present', 'موجوده': 'present', 'غائبه': 'absent', 'غايبه': 'absent', 'متغيبه': 'absent', 'غير حاضره': 'absent', 'مش حاضره': 'absent', 'مش موجوده': 'absent', 'غير موجوده': 'absent', 'ليست حاضره': 'absent', 'ليست موجوده': 'absent', 'غيرحاضره': 'absent', 'مشحاضره': 'absent', 'غيرموجوده': 'absent', 'مشموجوده': 'absent', 'ناقصه': 'missing', 'لسه جايه': 'future', 'متواجد': 'present', 'متواجدة': 'present', 'حضر الفجر': 'present', 'حضرنا': 'present', 'حضرن': 'present', 'صلينا الفجر': 'present', 'غبنا': 'absent', 'تأخر': 'absent', 'تأخرت': 'absent', y: 'present', on: 'present', '+1': 'present', 'مش غايب': 'present', 'مش غائب': 'present', 'مش غايبة': 'present', 'مش غائبة': 'present', 'ما غابش': 'present', 'غير غائب': 'present', 'غير غائبة': 'present', 'ما حضرش الفجر': 'absent', 'ليس حاضرا': 'absent', 'مو حاضر': 'absent', n: 'absent', off: 'absent', 'غير غايب': 'present', 'غير غايبة': 'present', 'مش متغيب': 'present', 'مش متغيبة': 'present', 'ما غابتش': 'present', 'متواجدون': 'present', 'حاضر الفجر': 'present', 'مش متواجد': 'absent', 'غير متواجدة': 'absent', 'غائب الفجر': 'absent', 'فاته الفجر': 'absent', 'نام عن الفجر': 'absent', 'راحت عليه': 'absent', 'غير مسجل': 'missing', 'لم يسجل': 'missing', '⏳': 'missing', 'جاي': 'future', 'جاية': 'future', 'جايه': 'future', 'متواجده': 'present', 'متواجدات': 'present', 'متواجدين': 'present', 'متواجدان': 'present', 'حضرت الفجر': 'present', 'حاضرة الفجر': 'present', 'حضروا الفجر': 'present', 'ليس غائب': 'present', 'ليست غائبة': 'present', 'مش غايبين': 'present', 'غير غائبين': 'present', 'ما غابوش': 'present', 'لم يغب': 'present', 'لم يغيبوا': 'present', 'ما غاب': 'present', 'غير متواجد': 'absent', 'مش متواجدة': 'absent', 'مش متواجده': 'absent', 'فاتها الفجر': 'absent', 'نامت عن الفجر': 'absent', 'راحت عليها': 'absent', 'غائبة الفجر': 'absent', 'غايبة الفجر': 'absent', 'ما حضرتش الفجر': 'absent', 'مش حاضرة الفجر': 'absent', 'غير حاضرة الفجر': 'absent', 'فاتهم الفجر': 'absent', 'ناموا عن الفجر': 'absent', 'راحت عليهم': 'absent', 'متواجدتان': 'present', 'متواجدتين': 'present', 'متواجدا': 'present', 'حضرن الفجر': 'present', 'حاضرات الفجر': 'present', 'لم تغب': 'present', 'ما غابت': 'present', 'مش غائبات': 'present', 'متواجد الفجر': 'present', 'مش متواجدون': 'absent', 'غير متواجدات': 'absent', 'غائبون الفجر': 'absent', 'غائبات الفجر': 'absent', 'فاتهن الفجر': 'absent', 'نامن عن الفجر': 'absent', 'راحت عليهن': 'absent', 'مش حاضر الفجر': 'absent', 'غير حاضر الفجر': 'absent', 'غير مسجلة': 'missing', 'لم تسجل': 'missing', 'صلى': 'present', 'صلت': 'present', 'صلوا': 'present', 'صلى الفجر': 'present', 'صلت الفجر': 'present', 'صلى جماعة': 'present', 'صلت جماعة': 'present', 'حضر الصلاة': 'present', 'أدى الفجر': 'present', 'أدت الفجر': 'present', 'صلاها': 'present', 'مصلي': 'present', 'مصلية': 'present', 'ما قامش': 'absent', 'ما قامتش': 'absent', 'تأخر عن الفجر': 'absent', 'تأخرت عن الفجر': 'absent', 'ما صلاش': 'absent', 'مصلاش': 'absent', 'ما صلتش': 'absent', 'مصلتش': 'absent', '☒': 'absent', '☐': 'missing', p: 'present', a: 'absent', attended: 'present', prayed: 'present', missed: 'absent', overslept: 'absent', 'صلوا جماعة': 'present', 'صلوا الفجر': 'present', 'حضروا الصلاة': 'present', 'أدوا الفجر': 'present', 'صلوها': 'present', 'مصليين': 'present', 'مصليات': 'present', 'قام للفجر': 'present', 'قامت للفجر': 'present', 'صلى في المسجد': 'present', 'صلت في المسجد': 'present', 'صلى الفجر جماعة': 'present', 'حضر صلاة الفجر': 'present', 'حضرت صلاة الفجر': 'present', 'ما صلوش': 'absent', 'مصلوش': 'absent', 'ما قاموش': 'absent', 'تأخروا عن الفجر': 'absent', 'نايم': 'absent', 'نايمة': 'absent', 'ما صلاش الفجر': 'absent', 'مصلاش الفجر': 'absent', 'ما صلتش الفجر': 'absent', 'مصلتش الفجر': 'absent', 'ما صلوش الفجر': 'absent', 'ما قامش للفجر': 'absent', 'نام': 'absent', 'نامت': 'absent', 'فاته': 'absent', 'فاتها': 'absent', 'أدى': 'present', 'أدت': 'present', 'لسه ما حضرش': 'absent', 'لسه محضرش': 'absent', 'لسه ما حضرتش': 'absent', 'لسه محضرتش': 'absent', 'صلينا': 'present', 'صليت': 'present', 'قمت': 'present', 'صحيت': 'present', 'فاتني': 'absent', 'نمت': 'absent', 'ما صحيتش': 'absent', 'مصحيتش': 'absent', 'ما قمتش': 'absent', 'مقمتش': 'absent', 'قمنا': 'present', 'صحينا': 'present', 'قام': 'present', 'قامت': 'present', 'قاموا': 'present', 'صحي': 'present', 'جيت': 'present', 'غبت': 'absent', 'نمنا': 'absent', 'فاتتني': 'absent', 'راحت عليا': 'absent', 'ما صليناش': 'absent', 'مصليناش': 'absent', 'ما حضرناش': 'absent', 'محضرناش': 'absent', 'ما جيتش': 'absent', 'مجيتش': 'absent', 'أدرك': 'present', 'أدركت': 'present', 'لحق': 'present', 'أدرك الفجر': 'present', 'أدركت الفجر': 'present', 'لحق الفجر': 'present', 'صلى معانا': 'present', 'حضر معانا': 'present', 'قام صلى': 'present', here: 'present', 'checked in': 'present', 'present at fajr': 'present', 'attended fajr': 'present', 'لم يأت': 'absent', 'لم تأت': 'absent', 'ما لحقش': 'absent', 'ما لحقش الفجر': 'absent', 'غاب عنا': 'absent', 'no-show': 'absent', noshow: 'absent', 'missed fajr': 'absent', 'راح المسجد': 'present', 'راحت المسجد': 'present', 'نزل المسجد': 'present', 'نزلت المسجد': 'present', 'أدرك الجماعة': 'present', 'أدركت الجماعة': 'present', 'ما راحش': 'absent', 'ماراحش': 'absent', 'ما راحتش': 'absent', 'مراحتش': 'absent', 'فاتته الجماعة': 'absent', 'فاتتها الجماعة': 'absent' }); // راح/ما راحش (مراجعة 10:26) // تصريف مجاور بالأسطح الثلاثة (مراجعة 03:26) // صلينا/متكلم مفرد بالأسطح الثلاثة (مراجعة 02:56) // عائلة 01:56 بالأسطح الثلاثة // جمع/لاحقة فجر 21:56 بالأسطح الثلاثة // مفردات 20:26 بالأسطح الثلاثة // عائلات 19:56 بالأسطح الثلاثة // نفس قائمة shared/streaks (مراجعة 15:26)
  if (data.records && typeof data.records === 'object') {
    for (const [date, day] of Object.entries(data.records)) {
      if (!isValidKey(date)) continue;
      if (!day || typeof day !== 'object' || Array.isArray(day)) throw new Error('الرد فيه يوم سجلات بصيغة غلط');
      const clean = Object.create(null); // pid __proto__ كان يسقط صامتًا (مراجعة 06:26)
      for (const [rawPid, status] of Object.entries(day)) {
        const pid = canonId(rawPid);
        // سجل لمعرّف غريب مدّد الجدول لنهاية الزمن وأخفى النهاردة
        // (مراجعة 00:56 منفذة): السجلات لأعضاء اللوحة فقط.
        if (!pid || !participantIds.has(pid)) continue;
        // حالة بصيغة شاذة ('Absent ') كانت تسقط هنا بينما البوت يطبّعها
        // غائبًا (تدريب 14:56 منفذ): تطبيع واحد عند حد القراءة.
        // نفس مجموعة shared/streaks بالضبط: نسخة الواجهة نقصت
        // LRM/RLM/WJ/SHY/ALM فسقط غياب حقيقي ناقصًا (تدريب 20:26 منفذ)
        const normRaw = typeof status === 'string'
          ? status.normalize('NFKC').toLowerCase().replace(/[\u0640\u064B-\u065F\u0670\u061D\u034F\p{Cf}\uFE0E\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]/gu, '').replace(/[،,؛;:]/g, ' ').replace(/\s-\s/g, ' ') /* فواصل حالة كـshared (مراجعة 03:56) */.replace(/\s+/g, ' ').trim() : ''; // فاصلة داخلية كـshared (مراجعة 01:56)
        const norm = normRaw.replace(/[()[\]{}<>«»\x22\x27*_~`]/g, '').replace(/^[\s.!؟?،,؛;:…\-•]+|[\s.!؟?،,؛;:…\-•]+$/gu, '') || normRaw; // Markdown/قائمة كـshared (مراجعة 19:26) // أقواس كليًا+ترقيم طرفي كـshared (06:26+10:26)
        const signedProbe = normRaw.replace(/[()[\]{}<>«»\x22\x27*_~`]/g, '').replace(/[\s.!؟?،,؛;:…\-•]+$/gu, '');
        const alias = /^[-+][0-9٠-٩۰-۹]$/.test(signedProbe) && signedProbe !== '+1' ? undefined // موقّع ملزوق/مغلَّف/منقّط كـshared (مراجعة 23:56+00:56)
          : (!aliasTable[normRaw] && /[؟?…]|\.{2,}/.test(normRaw)) ? undefined // علامة شك ملزوقة مجهولة كـshared (تدريب 22:26)
          : aliasTable[norm] ?? (() => { // مركّب كلمة+رمز بكل الإملاءات كـshared (مراجعة 07:26)
          if (/^(نام|نايم|نامت|نايمة|نمت|نمنا|صحي|صحيت|صحينا|قام|قامت|قاموا|قمنا|قمت) (بدري|متأخر)$/.test(norm)) return undefined; // نام بدري ملتبسة كـshared (مراجعة 09:56)
          for (let n = 2; n <= 8; n += 1) { const unit = (norm.length - (n - 1)) / n; if (Number.isInteger(unit) && unit > 0 && !(n >= 3 && /^[✅✓✔☑🟢🟩👍🟡🟨☐☒❌❎✗✕✖✘#🔴🟥👎]+$/u.test(norm.slice(0, unit))) && Array.from({length:n},(_,i)=>norm.slice(i*(unit+1),i*(unit+1)+unit)).every((x)=>x===norm.slice(0,unit)) && aliasTable[norm.slice(0, unit)]) return aliasTable[norm.slice(0, unit)]; } // رمز ثلاثي بمسافات فوق سقف الرمزين كـshared (تدريب 09:56) // تكرار حتى 8 كـshared/SQL (تدريب 20:26)
          for (const [sym, cls] of [['✅','present'],['✓','present'],['✔','present'],['☑','present'],['🟢','present'],['🟩','present'],['👍','present'],['🟡','missing'],['🟨','missing'],['☐','missing'],['☒','absent'],['❌','absent'],['❎','absent'],['✗','absent'],['✕','absent'],['✖','absent'],['✘','absent'],['#','absent'],['🔴','absent'],['🟥','absent'],['👎','absent']]) {
            let word = norm; let stripped = 0; // رمز مضاعف غير إيموجي كـshared (مراجعة 12:26)
            while (stripped < 2 && word) {
              if (word.startsWith(sym)) word = word.slice(sym.length).trim();
              else if (word.endsWith(sym)) word = word.slice(0, -sym.length).trim();
              else break;
              stripped += 1;
            }
            if (stripped && !word) return cls;
            // مختلط الترتيب وسقف رمزين كـshared/SQL (مراجعة 12:56)
            if (stripped && word && aliasTable[word] === cls
              && stripped + [...word].filter((c) => '✅✓✔☑🟢🟩👍🟡🟨☐☒❌❎✗✕✖✘#🔴🟥👎'.includes(c)).length <= 2) return cls;
          }
          // حشو ظرف/ضمير/تعريف كـshared (تدريب 23:26)
          let rest = norm;
          for (let i = 0; i < 9; i += 1) { // عمق تجريد كـshared/SQL (مراجعة 01:26)
            const filler = ['النهارده ', 'النهاردة ', 'اليوم ', 'هو ', 'هي ', 'هم ', 'هن ', 'أنا ', 'انا ', 'إحنا ', 'احنا ', 'نحن ', 'كان ', 'كانت ', 'كانوا ', 'كنت ', 'كنا ', 'كنتم ', 'كنتن ', 'أكيد ', 'اكيد ', 'طبعا ', 'طبعًا ', 'فعلا ', 'فعلًا ', 'خلاص ', 'الحمد لله ', 'الحمدلله ', 'لله الحمد ', 'بفضل الله ', 'لسه '] /* لسه حشو مصري سقط مجهولًا فانقلب الغياب حاضرًا بلا تأكيد (مراجعة 08:26) */ /* كنت/أكيد/طبعًا حشو طبيعي سقط مجهولًا فانقلب الغياب حاضرًا (مراجعة 01:26) */.find((s) => rest.startsWith(s));
            const suffixList = [' عن صلاة الفجر', ' عن الفجر', ' في المسجد', ' صلاة الفجر', ' في الجماعة', ' جماعة', ' للفجر', ' الفجر', ' عن الصبح', ' الصبح', ' النهارده', ' النهاردة', ' اليوم', ' أكيد', ' اكيد', ' طبعا', ' طبعًا', ' فعلا', ' فعلًا', ' خلاص', ' جدا', ' خالص', ' أوي', ' اوي', ' نهائيا', ' تماما', ' متأخر', ' بدري', ' الحمد لله', ' الحمدلله', ' لله الحمد', ' بفضل الله', ' لسه'] /* لسه لاحقة كالحشو (مراجعة 08:26) */; // لواحق توكيد/ظرف كـshared/SQL (مراجعة 02:26)
            let moved = false; // حشو+لاحقة+«ال» في الدورة كـSQL فخلط 5+5 لا يعلق (مراجعة 02:26)
            if (filler) { rest = rest.slice(filler.length).trim(); moved = true; }
            const suffix = suffixList.find((s) => rest.endsWith(s) && rest.length > s.length);
            if (suffix) { rest = rest.slice(0, -suffix.length).trim(); moved = true; }
            if (rest.startsWith('ال') && (aliasTable[rest.slice(2)] || rest.slice(2).startsWith('ال') || ['النهارده ','النهاردة ','اليوم ','هو ','هي ','هم ','هن ','أنا ','انا ','إحنا ','احنا ','نحن ','كان ','كانت ','كانوا ','كنت ','كنا ','كنتم ','كنتن ','أكيد ','اكيد ','طبعا ','طبعًا ','فعلا ','فعلًا ','خلاص ','الحمد لله ','الحمدلله ','لله الحمد ','بفضل الله ', 'لسه '] /* لسه حشو مصري سقط مجهولًا فانقلب الغياب حاضرًا بلا تأكيد (مراجعة 08:26) */.some((f) => rest.slice(2).startsWith(f)))) { rest = rest.slice(2); moved = true; } // ال+حشو كـshared/SQL (مراجعة 05:26)
            if (!moved) break;
            if (aliasTable[rest]) return aliasTable[rest];
          }
          return undefined;
        })();
        if (alias === 'missing' || alias === 'future') { /* صيغ موسّعة خُزّنت فبان اليوم مكتملًا وكسر CAS (مراجعة 16:26): تُسقط كالأساسية وكالخادم */
        } else if (alias) {
          // مفاتيح مكافئة بعد التطبيع («1» و«01») بحالتين متعارضتين:
          // آخر واحد كان يكسب صامتًا (تدريب 06:56 منفذ) بينما هوية
          // المشارك المكررة تُرفض بصوت عالٍ في نفس الدالة.
          if (clean[String(pid)] && clean[String(pid)] !== alias) {
            throw new Error('الرد فيه سجل مكرر الهوية بحالتين متعارضتين');
          }
          clean[String(pid)] = alias;
        // صيغ عربية/رمزية معروفة كـshared لا مجهولة (مراجعة 08:56)
        } else if ((norm && !['missing', 'future', 'ناقص', 'ناقصة', 'ناقصا', 'لسه جاي', 'لسه جاية', '؟', '؟؟', '?', '??', 'upcoming'].includes(norm)) || (status !== null && status !== undefined && status !== '' && typeof status !== 'string')) {
          // حالة مجهولة سقطت ناقصًا بلا أثر (تدريب 12:26)، وmissing/
          // future أسماء مشروعة أنذرت كاذبًا وغير النصية سكتت (مراجعة 12:56).
          console.error('board record unknown status dropped:', date, pid);
        }
      }
      if (Object.keys(clean).length > 0) records[date] = clean;
    }
  }

  const s = (data.settings && typeof data.settings === 'object') ? data.settings : {};
  const settings = {
    // عنوان بسطر جديد يزوّر سطور حالة في أي سطح نصي (مراجعة 16:26)
    // قصّ code points قطع عناقيد إيموجي ZWJ وعنوان تنسيق-فقط صار
    // فارغًا بينما البوت يعرض بديلًا (مراجعة 10:56 منفذة): قصّ
    // grapheme وبديل افتراضي عند فراغ ما بعد التنظيف.
    title: (() => {
      if (typeof s.title !== 'string' || !s.title.trim()) return 'مبادرة رجال الفجر';
      // عنوان بمليون حرف قُطّع grapheme كاملًا قبل قصّ 64 (مراجعة
      // 11:56 مقاسة): قصّ خام بعد البياض البادئ كالاسم قبل المعالجة.
      const leadSkip = s.title.search(/[^\s\p{Default_Ignorable_Code_Point}\u0000-\u001F\u007F-\u009F\u2800\u3164\uFFA0\u115F\u1160\uFFFC]/u);
      const rawTitle = leadSkip > 0 ? s.title.slice(leadSkip, leadSkip + 4096) : s.title.slice(0, 4096);
      const clean = rawTitle.replace(/[\u0000-\u001F\u007F\u0085\u2028\u2029\u202A-\u202E\u2066-\u2069\u061C]/g, ' ').replace(/([\uD800-\uDBFF][\uDC00-\uDFFF])|[\uD800-\uDFFF]/g, (m, pair) => pair ?? '').replace(/[\u{E0000}-\u{E007F}]/gu, '').replace(/\s+/g, ' ').trim(); // محارف وسم بسر غير مرئي (تدريب 13:56)
      // عنوان تنسيق-فقط (ZWSP) بقى غير مرئي بينما الاسم له بديل
      // (مراجعة 18:26 منفذة): لا حرف/رقم/إيموجي = افتراضي.
      if (!clean || !/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(clean)) return 'مبادرة رجال الفجر';
      const seg = typeof Intl !== 'undefined' && Intl.Segmenter
        ? [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(clean)].map((x) => x.segment)
        : [...clean];
      // سقف غرافيم وحده مرّر عنقود تشكيل 4001 وحدة للعنوان (مراجعة
      // 13:56): سقف وحدات UTF-16 ثانٍ كالاسم.
      let outTitle = '';
      for (const unit of seg.slice(0, seg.length > 64 ? 63 : 64)) {
        if (outTitle.length + unit.length > 255) return outTitle ? outTitle + '…' : 'مبادرة رجال الفجر';
        outTitle += unit;
      }
      return seg.length > 64 ? outTitle.slice(0, 255) + '…' : outTitle;
    })(),
    // قيمة إخفاء مشوّهة النوع (0/'false'/null) كانت تفتح العرض
    // (مراجعة 05:26): غائب افتراضي إظهار، وصريح الإظهار بس يظهر.
    showStreaks: s.showStreaks === undefined ? true : s.showStreaks === true || s.showStreaks === 1 || (typeof s.showStreaks === 'string' && ['1', 'true'].includes(s.showStreaks.trim().toLowerCase())),
    showTable: s.showTable === undefined ? true : s.showTable === true || s.showTable === 1 || (typeof s.showTable === 'string' && ['1', 'true'].includes(s.showTable.trim().toLowerCase())),
    showRecordCard: s.showRecordCard === undefined ? true : s.showRecordCard === true || s.showRecordCard === 1 || (typeof s.showRecordCard === 'string' && ['1', 'true'].includes(s.showRecordCard.trim().toLowerCase())),
  };

  return {
    participants,
    records,
    settings,
    serverDate: isValidKey(data.serverDate) ? data.serverDate : null,
    startDate: isValidKey(data.startDate) ? data.startDate : null,
    startDateInvalid: data.startDateInvalid === true,
    settingsConflictKeys: Array.isArray(data.settingsConflictKeys)
      ? [...new Set(data.settingsConflictKeys.filter((k) => ['title', 'showStreaks', 'showTable', 'showRecordCard', 'start_date'].includes(k)))] : [],
    settingsTypeInvalidKeys: Array.isArray(data.settingsTypeInvalidKeys)
      ? [...new Set(data.settingsTypeInvalidKeys.filter((k) => ['title', 'showStreaks', 'showTable', 'showRecordCard', 'start_date'].includes(k)))] : [],
    startDateOutOfRange: isValidKey(data.startDateOutOfRange) ? data.startDateOutOfRange : null,
    settingsNearMatchKeys: Array.isArray(data.settingsNearMatchKeys)
      ? [...new Set(data.settingsNearMatchKeys.filter((k) => ['title', 'showStreaks', 'showTable', 'showRecordCard', 'start_date'].includes(k)))] : [],
    settingsBoolInvalidKeys: Array.isArray(data.settingsBoolInvalidKeys)
      ? [...new Set(data.settingsBoolInvalidKeys.filter((k) => ['showStreaks', 'showTable', 'showRecordCard'].includes(k)))] : [],
    orphanParticipantCount: Number.isSafeInteger(data.orphanParticipantCount) && data.orphanParticipantCount >= 0 ? data.orphanParticipantCount : 0,
    orphanRecordCount: Number.isSafeInteger(data.orphanRecordCount) && data.orphanRecordCount >= 0 ? data.orphanRecordCount : 0,
    orphanRecordDates: (data.orphanRecordDates && typeof data.orphanRecordDates === 'object' && !Array.isArray(data.orphanRecordDates))
      ? Object.fromEntries(Object.entries(data.orphanRecordDates).filter(([d, n]) => isValidKey(d) && Number.isSafeInteger(n) && n > 0).slice(0, 4000)) : {}, // يتيم اليوم منع الاكتمال في البوت/التذكير وشارة الويب أعلنته مكتملًا (مراجعة 08:56)
    invalidRecordCount: Number.isSafeInteger(data.invalidRecordCount) && data.invalidRecordCount >= 0 ? data.invalidRecordCount : 0,
    unknownStatusCount: Number.isSafeInteger(data.unknownStatusCount) && data.unknownStatusCount >= 0 ? data.unknownStatusCount : 0,
    invalidParticipantFieldCount: Number.isSafeInteger(data.invalidParticipantFieldCount) && data.invalidParticipantFieldCount >= 0 ? data.invalidParticipantFieldCount : 0,
    adminTokenValid: data.adminTokenValid === true ? true : data.adminTokenValid === false ? false : null,
    viewTokenValid: data.viewTokenValid === true ? true : data.viewTokenValid === false ? false : null,
    // مرساة بذرة التجريبي كانت تسقط في التطبيع فمسح يوم البذرة يحرّك
    // البداية ويخفي الفجوة (مراجعة 08:26): تُحفظ وتُمرر.
    seedDay: isValidKey(data.seedDay) ? data.seedDay : null,
    // مقارنة نوع ميتة: p.id نصي بعد canonId والمقارنة ضد رقم فالمرئي
    // لم يُستبعد أبدًا، ومعزول نصي سقط كليًا (مراجعة 13:56): canon للكل.
    isolatedParticipantIds: Array.isArray(data.isolatedParticipantIds) ? [...new Set(data.isolatedParticipantIds.map((id) => canonId(id)).filter((id) => id && !participantIds.has(id)).map(Number))] : [], // Set جاهزة: some لكل معرّف جعل التطبيع تربيعيًا (تدريب 07:26)
    // تشخيص المعزول وصل API للمشرف وسقط في التطبيع فالويب بلا معرّف
    // ولا سبب (مراجعة 23:26): يمر منظفًا بحد معلن كالبوت.
    // قصّ التشخيصات عند 10 بلا إعلان الباقي أخفى معزولين عن المشرف
    // (مراجعة 23:56): العدد قبل القص يسافر مع القائمة كالبوت.
    isolatedDiagnostics: Array.isArray(data.isolatedDiagnostics)
      ? data.isolatedDiagnostics.filter((d) => d && (Number.isSafeInteger(d.id) || d.id === 'non-numeric-id' || d.id === 'blob-id') && typeof d.reason === 'string').slice(0, 10).map((d) => ({ id: d.id, reason: d.reason.slice(0, 80) })) : [],
    isolatedDiagnosticsTotal: Array.isArray(data.isolatedDiagnostics)
      ? data.isolatedDiagnostics.filter((d) => d && (Number.isSafeInteger(d.id) || d.id === 'non-numeric-id' || d.id === 'blob-id') && typeof d.reason === 'string').length : 0,
    isolatedCount: (() => { const ids = Array.isArray(data.isolatedParticipantIds) ? [...new Set(data.isolatedParticipantIds.map((id) => canonId(id)).filter((id) => id && !participantIds.has(id)))].length : 0; const n = data.isolatedCount; return Number.isSafeInteger(n) && n >= 0 ? Math.max(n, ids) : ids; })(), // عدّاد من طول القائمة الخام اخترع معزولًا شبحًا من مرئي/مكررات (تدريب 22:56)؛ المنظفة بس
  };
}

function applyBoard(board, keepSelected) {
  // رد أقدم التاريخ كانت بياناته تُطبق رغم رفض تاريخه فتخفي تسجيلات
  // أحدث (مراجعة 13:56 بـvm): الرد الأقدم يُرفض كله لا تاريخه فقط.
  // serverDate مستقبلي بعيد واحد سمّم الجلسة: كل رد صحيح بعده اترفض
  // كأقدم (مراجعة 16:26 بـvm). سقف معقولية يومين فوق تاريخ الجهاز
  // (فارق منطقة زمنية/منتصف ليل) والرد الشاذ يُرفض كله كالأقدم.
  // رد بلا serverDate صالح كان يُقبل و«النهاردة» تاريخ الجهاز صامتًا
  // (مراجعة 17:26 منفذة): الرد يُرفض كله ويُسمّى سببه.
  if (!board.serverDate) {
    state.staleServerDate = true;
    state.staleReason = 'missing';
    return false;
  }
  const capDate = new Date(); capDate.setDate(capDate.getDate() + 2);
  const capKey = capDate.getFullYear() + '-' + String(capDate.getMonth() + 1).padStart(2, '0')
    + '-' + String(capDate.getDate()).padStart(2, '0');
  if (board.serverDate && board.serverDate > capKey) {
    state.staleServerDate = true;
    state.staleReason = 'future';
    return false;
  }
  // حارس القدم النسبي بلا مرساة أول جلسة: رد قديم قبل 9 أيام قُبل
  // «النهاردة» ببانر متصل (تدريب 06:26 منفذ). نافذة متناظرة حول
  // ساعة الجهاز: أقدم من يومين يُرفض كالمستقبلي البعيد.
  const floorDate = new Date(); floorDate.setDate(floorDate.getDate() - 2);
  const floorKey = floorDate.getFullYear() + '-' + String(floorDate.getMonth() + 1).padStart(2, '0')
    + '-' + String(floorDate.getDate()).padStart(2, '0');
  if (board.serverDate && board.serverDate < floorKey) {
    state.staleServerDate = true;
    state.staleReason = 'old';
    return false;
  }
  if (board.serverDate && state.lastServerDate && board.serverDate < state.lastServerDate) {
    state.staleServerDate = true;
    state.staleReason = 'old';
    state.today = state.lastServerDate;
    if (!keepSelected || !isValidKey(state.selected)) state.selected = state.today;
    return false; // لم تُطبق: مستدعي الاسترداد لا يقارن ضد التفاؤلي (مراجعة 14:26)
  }
  state.participants = board.participants;
  state.isolatedParticipantIds = board.isolatedParticipantIds || [];
  state.isolatedCount = Math.max(board.isolatedCount || 0, state.isolatedParticipantIds.length);
  state.isolatedDiagnostics = board.isolatedDiagnostics || [];
  state.isolatedDiagnosticsTotal = board.isolatedDiagnosticsTotal || state.isolatedDiagnostics.length;
  state.records = board.records;
  state.recordsVersion += 1;
  state.settings = board.settings;
  state.demoSeedDay = board.seedDay || null;
  state.startDate = board.startDate || null;
  state.startDateInvalid = board.startDateInvalid === true;
  state.settingsConflictKeys = board.settingsConflictKeys || [];
  state.settingsTypeInvalidKeys = board.settingsTypeInvalidKeys || [];
  state.settingsNearMatchKeys = board.settingsNearMatchKeys || [];
  state.settingsBoolInvalidKeys = board.settingsBoolInvalidKeys || [];
  state.orphanParticipantCount = board.orphanParticipantCount || 0;
  state.orphanRecordCount = board.orphanRecordCount || 0;
  state.orphanRecordDates = board.orphanRecordDates || {};
  state.invalidRecordCount = board.invalidRecordCount || 0;
  state.unknownStatusCount = board.unknownStatusCount || 0;
  state.invalidParticipantFieldCount = board.invalidParticipantFieldCount || 0;
  state.startDateOutOfRange = board.startDateOutOfRange || null;
  if (board.serverDate) {
    // رد لوحة قديم (وسيط/كاش) رجّع «النهاردة» يومًا لورا صامتًا فالتسجيل
    // السريع كتب على امبارح وهو فاكره النهاردة (تدريب 12:56 منفذ):
    // serverDate لا يرجع داخل الجلسة، والرد الأقدم يُعلن ولا يُطبق تاريخه.
    if (state.lastServerDate && board.serverDate < state.lastServerDate) {
      state.staleServerDate = true;
      state.today = state.lastServerDate;
    } else {
      state.staleServerDate = false;
      state.staleReason = '';
      state.lastServerDate = board.serverDate;
      state.today = board.serverDate;
    }
  }
  if (!keepSelected || !isValidKey(state.selected)) state.selected = state.today;
  return true;
}

/* ================= الوضع التجريبي المحلي =================
   بيانات إعدادات أولية واضحة، بتواريخ نسبية حول النهاردة:
   «يوم 27» في الورقة = امبارح هنا، حاضر للكل، وbaseStreak قبله 17/15/15
   فالسلاسل تطلع 18/16/16. ده مش تاريخ بداية حقيقي ومش بيتدعي إنه كده. */

function demoSeed() {
  const today = todayLocalKey();
  const seedDay = addDays(today, -1); // مقابل «يوم 27» في الورقة
  return {
    demo: true,
    seededFor: today,
    seedDay,
    participants: [
      { id: 'salim', name: 'سليم', baseStreak: 17, sort: 1 },
      { id: 'ahmed', name: 'أحمد', baseStreak: 15, sort: 2 },
      { id: 'karma', name: 'كارما', baseStreak: 15, sort: 3 },
    ],
    records: {
      [seedDay]: { salim: 'present', ahmed: 'present', karma: 'present' },
    },
    settings: { title: 'مبادرة رجال الفجر', showStreaks: true, showTable: true, showRecordCard: true },
    serverDate: today,
  };
}

function quarantineDemoRaw() {
  try {
    const bad = localStorage.getItem(DEMO_KEY);
    if (!bad) { state.demoQuarantineFailed = false; return true; }
    // حجر قائم لا يُدهس، وفساد ثانٍ مختلف ضاع لأن حجرًا أقدم موجود
    // (مراجعة 20:26): حجر
    // ثانٍ للخام المختلف، ولو الاتنين مشغولين بمختلف فالفشل معلن
    // والخام محفوظ بدل دهسه بالبذرة.
    let qKey = null;
    for (const k of [DEMO_KEY + '-quarantine', DEMO_KEY + '-quarantine-2']) {
      const cur = localStorage.getItem(k);
      if (cur === bad) { state.demoQuarantineFailed = false; return true; }
      if (!cur) { qKey = k; break; }
    }
    if (!qKey) { state.demoQuarantineFailed = true; console.error('demo quarantine slots full, raw preserved'); return false; }
    localStorage.setItem(qKey, bad);
    const ok = localStorage.getItem(qKey) === bad;
    state.demoQuarantineFailed = !ok;
    if (ok) console.error('demo data corrupt, quarantined');
    else console.error('demo quarantine verify failed, raw preserved');
    return ok;
  } catch (e) {
    state.demoQuarantineFailed = true;
    console.error('demo quarantine failed, raw preserved');
    return false;
  }
}

function loadDemoData() {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const board = normalizeBoard(parsed, true); // بيتأكد إن الشكل سليم
      board.serverDate = todayLocalKey();   // النهاردة بيتحرك بالتاريخ دايمًا
      // ساعة جهاز متقدمة وقت الزرع ثم اتصححت: مرساة مستقبلية قفلت
      // التجريبي وادّعت الاكتمال (تدريب 10:26 منفذ). بذرة فاسدة تُزرع من جديد.
      if (board.seedDay && board.seedDay > board.serverDate) throw new Error('future seed');
      state.demoQuarantineFailed = false;
      return board;
    }
    state.demoQuarantineFailed = false;
  } catch (e) {
    // فساد جزئي دهس النسخة الوحيدة وبذر «حاضر للكل» صامتًا (تدريب
    // 12:56): الخام يُحجر تحت مفتاح نسخة قبل أي استبدال، ويُعلن.
    // الحجر نفسه فشل صامتًا عند الامتلاء فالبذرة حلّت محل الخام وأول
    // حفظ ناجح دهسه (تدريب 17:56): علم معلن ومنع حفظ لحد نجاح الحجر.
    quarantineDemoRaw();
  }
  const seed = demoSeed();
  saveDemoData(seed);
  return normalizeBoard(seed, true);
}

function saveDemoData(data) {
  // نجاح معلن كاذب (مراجعة 10:56): الحفظ كان يبتلع الخطأ والرسالة تقول
  // «اتسجل محليًا» حتى لو التخزين مقفول/ممتلئ فيضيع عند إغلاق الصفحة.
  // قراءة راجعة تثبت الحفظ فعلًا زي باقي أسطح التخزين في الملف.
  // خام فاسد لم يُحجر بعد: أي حفظ فوقه يدهس النسخة الوحيدة (17:56) —
  // إعادة محاولة الحجر أولًا، والفشل يمنع الكتابة ويبقي العلم معلنًا.
  if (state.demoQuarantineFailed && !quarantineDemoRaw()) return false;
  try {
    let records = state.records;
    if (!data) {
      // تبويبا تجريبي: حفظ اللقطة الكاملة دهس تسجيل التبويب الآخر
      // ونجاح معلن للاتنين (تدريب 07:26 منفذ). دمج خلايا المحفوظ
      // الغائبة عن لقطتنا قبل الكتابة، وحالتنا تكسب في الخلية نفسها.
      try {
        const stored = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
        if (stored?.records && typeof stored.records === 'object') {
          records = JSON.parse(JSON.stringify(state.records));
          for (const [day, cells] of Object.entries(stored.records)) {
            // __proto__ لوّث البروتوتايب (مراجعة 10:56): يوم صالح بس.
            if (!isValidKey(day) || !cells || typeof cells !== 'object') continue;
            records[day] ??= {};
            for (const [pid, status] of Object.entries(cells)) {
              // معرّفات بذرة التجريبي نصية (salim...) فشرط رقمي رمى خلايا
              // تبويب آخر صامتًا (مراجعة 11:26): معرّفات مشاركي الحالة بس.
              if (!state.participants.some((p) => String(p.id) === pid) || (status !== 'present' && status !== 'absent')) continue;
              // مسحي للتو غائب عن لقطتي كغياب كتابة تبويب آخر: بلا شاهد
              // قبر كان الدمج يحيي الممسوح ويعلن نجاحًا (مراجعة 07:56).
              const tombAt = state.demoTombstones.get(day + '|' + pid);
              // كتابة مخزنة أحدث من شاهد المسح تكسب: شاهد بائت بلا مقارنة
              // عمر دهس حاضر تبويب آخر عند إعادة محاولة الحفظ (تدريب 19:26)
              if (tombAt !== undefined && !(Number(stored.savedAt) > tombAt)) continue;
              if (!(pid in records[day])) records[day][pid] = status;
            }
          }
        }
      } catch (e) { /* محفوظ فاسد: لقطتنا وحدها */ }
    }
    const payload = JSON.stringify(data || {
      demo: true,
      savedAt: Date.now(), // عمر الكتابة يقارن بشواهد مسح التبويبات (تدريب 19:26)
      seedDay: state.demoSeedDay || undefined,
      participants: state.participants,
      records,
      settings: state.settings,
    });
    localStorage.setItem(DEMO_KEY, payload);
    const savedOk = localStorage.getItem(DEMO_KEY) === payload;
    if (savedOk) state.demoTombstones.clear(); // الشاهد يُستهلك بنجاح أي حفظ (بذرة/reset كمان) فلا يحذف كتابة لاحقة لتبويب آخر (مراجعة 08:26)
    // خلية التبويب الآخر اتدمجت في التخزين وفضلت غير معروضة هنا
    // وسلسلتها غلط (مراجعة 06:56): المدموج يبقى حالة الشاشة نفسها.
    if (savedOk && !data && records !== state.records) {
      state.records = records;
      state.recordsVersion += 1;
      if (state.mode === 'demo' && typeof renderAll === 'function') renderAll();
    }
    return savedOk;
  } catch (e) { return false; }
}

// تطبيق تجريبي واحد يعزل مرساة تاريخ الخادم في كل المسارات: مسارا
// storage طبّقا مباشرة فخُتمت المرساة بتاريخ جهاز مستقبلي ورفضت
// ردود API بعد تصحيح الساعة (مراجعة 03:26).
function applyDemoBoard() {
  const savedServerDate = state.lastServerDate;
  state.lastServerDate = null; // مرساة خادم أحدث من ساعة الجهاز رفضت البذرة (مراجعة 06:56)
  const ok = applyBoard(loadDemoData(), true);
  state.lastServerDate = savedServerDate;
  return ok;
}

function enterDemo(reason) {
  state.demoTombstones?.clear(); // شاهد جيل بيانات ميت لا يمسح كتابة بعد reset (مراجعة 08:26)
  state.mode = 'demo';
  state.modeReason = reason;
  state.today = todayLocalKey();
  // تاريخ جهاز التجريبي كان يلوّث lastServerDate فيُرفض رجوع الـAPI
  // الحقيقي ويُعلن نجاحه كذبًا (مراجعة 14:56 منفذة): التجريبي لا يكتب
  // في مرساة تاريخ الخادم أصلًا.
  const savedServerDate = state.lastServerDate;
  state.lastServerDate = null; // كـapplyDemoBoard: العزل قبل التطبيق لا بعده (06:56)
  applyBoard(loadDemoData(), false);
  state.lastServerDate = savedServerDate;
  state.staleServerDate = false;
  state.today = todayLocalKey();
  state.selected = state.today;
}

/* ================= الاتصال بالـAPI ================= */

async function fetchBoardData() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    // بناء الرابط بره try كان يرمي URIError على viewToken بـsurrogate
    // وحيد قبل بديل المشرف فينزّل اللوحة للتجريبي (مراجعة 09:56 منفذة).
    const url = state.apiBase + '/api/board' + (state.viewToken ? '?view=' + encodeURIComponent(state.viewToken) : ''); // بلا viewToken صالح مسار Bearer وحده (06:56)
    // جلب أساسي بلا Authorization حجب تشخيصات المشرف في جلسته
    // العادية (مراجعة 19:56): التوكن مع الجلب، وعلم viewTokenValid
    // من الخادم يمنع إخفاء رابط مشاهدة مكسور.
    const primaryHeaders = { Accept: 'application/json' };
    if (apiAdminToken()) primaryHeaders.Authorization = 'Bearer ' + apiAdminToken();
    const res = await fetch(url, { signal: controller.signal, headers: primaryHeaders, redirect: 'error' }); // تحويل لا يعيد إرسال التوكن (بحث 02:26)
    if (!res.ok) throw Object.assign(new Error('الخادم رد بـ ' + res.status), { status: res.status });
    const board = normalizeBoard(await res.json());
    return { board, reason: (board.viewTokenValid === false && apiAdminToken()
      ? '⚠ رابط المشاهدة مكسور (viewToken مرفوض) وإنت داخل بتوكن المشرف — المشاهدون شايفين التجريبي لحد ما config.js يتحدث. ' : '')
      // توكن مشرف غلط كان صامتًا لحد أول تسجيل (مراجعة 20:56): تحذير
      // صريح بلا مسح تلقائي، فقد يكون وسيط جرّد/بدّل الهيدر.
      + (board.adminTokenValid === false && apiAdminToken()
        ? '⚠ توكن المشرف المحفوظ مرفوض من الخادم — التسجيل مش هيشتغل لحد ما تدخّله صح، ولسه محفوظ على الجهاز. ' : '') };
  } catch (primaryError) {
    // بديل توكن المشرف كان يعمل عند 401/403 بس: خطأ شبكة أو 200 بجسم
    // فاسد/HTML من وسيط كان ينزّل المشرف للتجريبي رغم مسار Bearer نظيف
    // بلا ?view= قد ينجح (مراجعة 04:26). أي فشل أساسي يجرب البديل.
    if (!apiAdminToken() || !state.viewToken) throw primaryError; // بلا viewToken الأساسي Bearer وحده فالبديل نسخة مطابقة: طلب ومهلة مضاعفان (مراجعة 07:26)
    // مهلة مستقلة للبديل تشمل قراءة الجسم: مسح المؤقت عند الترويسات
    // كان يعلّق الصفحة لو الجسم وقف بعدها (تدريب/مراجعة 21:26)،
    // وسبب الوضع قيمة مرجعة لا أثر جانبي يفلت من حارس تسلسل التحديث.
    const fallback = new AbortController();
    const fallbackTimer = setTimeout(() => fallback.abort(), 12000);
    try {
      const res = await fetch(state.apiBase + '/api/board', {
        signal: fallback.signal,
        redirect: 'error',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + apiAdminToken() },
      });
      if (!res.ok) throw new Error('الخادم رد بـ ' + res.status);
      const board = normalizeBoard(await res.json());
      // 403 من وسيط/WAF شُخّص «viewToken مرفوض» فالمالك يدوّر توكنًا سليمًا
      // (مراجعة 12:56 منفذة): 401 وحده رفض توكن، و403 حظر شبكة محتمل.
      const reason = primaryError.status === 401
        ? '⚠ رابط المشاهدة مكسور (viewToken مرفوض) وإنت داخل بتوكن المشرف — المشاهدون شايفين التجريبي لحد ما config.js يتحدث. '
        : primaryError.status === 403
        ? '⚠ جلب اللوحة برابط المشاهدة اترفض (403) وإنت داخل بتوكن المشرف — ده غالبًا حظر شبكة/وسيط مش توكن غلط، والمشاهدون قد يشوفون التجريبي لحد ما الحظر يزول. '
        : '⚠ جلب اللوحة برابط المشاهدة فشل وإنت داخل بتوكن المشرف — المشاهدون قد يشوفون التجريبي لحد ما الشبكة أو config.js يتظبط. ';
      return { board, reason };
    } catch (e) {
      throw primaryError; // البديل فشل كمان: الخطأ الأساسي هو التشخيص
    } finally { clearTimeout(fallbackTimer); }
  } finally {
    clearTimeout(timer);
  }
}

async function postRecord(date, participantId, status, token = apiAdminToken(), expected = undefined) {
  // طلب كتابة معلّق بلا مهلة كان يقفل busy للأبد والواجهة عارضة حاضر
  // متفائلًا كأنه تم (تدريب 02:26 منفذ): مهلة زي الجلب، ونتيجتها
  // «غير مؤكد» يحسمها استرداد اللوحة في recordMany.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let res;
  try {
    res = await fetch(state.apiBase + '/api/record', {
    signal: controller.signal,
    redirect: 'error',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
    },
    body: JSON.stringify({ date, participantId: Number(participantId), status, ...(expected !== undefined ? { expected } : {}) }), // حالة متوقعة: تبويب قديم لا يدهس أحدث (تدريب 00:56)
    });
    if (!res.ok) {
      const err = new Error('الخادم رد بـ ' + res.status);
      err.status = res.status;
      err.code = (await res.clone().json().catch(() => null))?.code; // غائب/مرفوض (تدريب 13:26)
      throw err;
    }
    // أي 2xx كان حفظًا مؤكدًا بلا فحص جسم: وسيط يرد 200 HTML أو
    // 204 أعلن «اتحفظ» ثم اختفى التسجيل (مراجعة 23:56 منفذة).
    // العقد {ok:true,date,participantId,status} يُطابق المطلوب.
    const data = await res.json().catch(() => null);
    if (!data || data.ok !== true || data.date !== date
      || data.participantId !== Number(participantId) // معرّف مكره النوع (true/[1]/"01") قُبل تأكيدًا (مراجعة 10:56): الرقم الصارم بس
      || (data.status ?? null) !== (status ?? null)) {
      throw new Error('رد الخادم مش تأكيد حفظ مطابق');
    }
  } finally { clearTimeout(timer); }
}

/* ================= منطق السجل والسلاسل ================= */

function statusOn(date, participantId) {
  const day = state.records[date];
  // معرّف مثل toString/constructor كان يقرأ خاصية موروثة truthy فيُعلن
  // اليوم مكتملًا بلا تسجيل (مراجعة 22:56): ملكية صريحة فقط.
  return (day && Object.prototype.hasOwnProperty.call(day, participantId) && day[participantId]) || null;
}
let datesMemo = null;
function recordDates() {
  const key = state.recordsVersion + '|' + Object.keys(state.records).length;
  if (datesMemo && datesMemo.key === key && datesMemo.records === state.records) return datesMemo.dates;
  const dates = Object.keys(state.records).filter(isValidKey).sort();
  datesMemo = { key, records: state.records, dates };
  return dates;
}
function knownStart() {
  const dates = recordDates();
  // مرساة التجريبي ثابتة حتى لو اتمسح يوم البذرة كله: الفجوة تفضل ؟
  // والأساس ما يبقاش كاملًا بلا يومه (مراجعة 08:26).
  // بذرة تجريبي أقدم من ~10 سنوات (ساعة شاذة) جمّدت حلقة السلاسل عند
  // سقف 40000 قبل النهاردة فاختفت أرقامها (مراجعة 05:56): مرساة أقدم
  // من الحد تُهمل وتبدأ البداية من أول سجل فعلي بلا مسح بيانات.
  if (state.mode !== 'api' && state.demoSeedDay && state.demoSeedDay >= addDays(state.today, -3660)) return state.demoSeedDay;
  if (!dates.length) return null;
  // مسح أول يوم كله كان يحرّك بداية الجدول وبحث الناقص ومرساة baseStreak
  // لليوم اللي بعده صامتًا (مراجعة 19:26): بداية المبادرة ثابتة في وضع API،
  // والتجريبي تواريخه نسبية فبدايته أول سجل فيه.
  // وسجل قبل البداية (استيراد/تصحيح يدوي) كان يجرّ الجدول و«أقدم ناقص»
  // لأيام ممنوع تسجيلها فيعلق الاستدراك (مراجعة 22:26): البداية ثابتة
  // حدًّا في الاتجاهين في وضع API.
  // start_date مضبوط من المالك كان البوت بس يعرفه فسلاسل الموقع تبدأ
  // 22/12 و«أقدم ناقص» قبل بداية البوت بأيام (تدريب 21:26 منفذ):
  // نفس عقد البوت: صالح وبين البداية والنهاردة وإلا البداية الثابتة.
  if (state.mode === 'api') {
    return state.startDate && state.startDate >= INITIATIVE_START && state.startDate <= state.today
      ? state.startDate : INITIATIVE_START;
  }
  // احتياط التجريبي بلا بذرة صالحة: سجل سنة 1 جمّد مشي السلاسل آلاف
  // السنين كل رسم (مراجعة 06:26)؛ نفس أرضية البذرة على الاحتياط.
  const demoFloor = addDays(state.today, -3660);
  return dates[0] < demoFloor ? demoFloor : dates[0];
}
function isBeforeStart(date) {
  const start = knownStart();
  return start !== null && date < start;
}
function isMissingDay(date) {
  if (date > state.today || isBeforeStart(date)) return false;
  return (state.orphanRecordDates?.[date] ?? 0) > 0 || state.participants.some((p) => !statusOn(date, p.id)); // بحث الناقص تخطى يوم اليتيم كأنه مكتمل (مراجعة 08:56)
}
function isCompleteDay(date) {
  // صفر مشاركين اكتمال فراغي كاذب (تدريب 16:56: لوحة مرفوضة فارغة
  // أعلنت «مكتمل»): الاكتمال يحتاج مشاركًا واحدًا على الأقل.
  // معزول هوية اختفى من الحساب فأُعلن اليوم مكتملًا (مراجعة 10:56):
  return !(state.isolatedCount) && !(state.orphanRecordDates?.[date] ?? 0) && state.participants.length > 0 && state.participants.every((p) => statusOn(date, p.id)); // شارة «مكتمل» فوق يتيم نفس اليوم (مراجعة 08:56)
}
function searchLowerBound() {
  // صفر سجلات: ما نخترعش بداية قبل النهاردة، وإلا «أقدم ناقص»
  // يقفز 14 يومًا قبل المبادرة ويسجّل هناك (مراجعة 04:56)
  return knownStart() || state.today;
}
function findOldestMissing() {
  for (let d = searchLowerBound(); d <= state.today; d = addDays(d, 1)) {
    if (isMissingDay(d)) return d;
  }
  return null;
}
function findNextMissingAfter(date) {
  for (let d = addDays(date, 1); d <= state.today; d = addDays(d, 1)) {
    if (isMissingDay(d)) return d;
  }
  return null;
}

function computeStreak(p) {
  const today = state.today;
  const base = p.baseStreak || 0;
  const lower = knownStart() || today;

  if (statusOn(today, p.id) === 'absent') {
    return { count: 0, provisional: false, baseIncluded: 0, run: 0, note: 'غائب النهاردة #' };
  }

  /* أحدث حضور لحد النهاردة، ولو فيه غياب بعده السلسلة صفر */
  let latestPresent = null;
  let absentAfter = false;
  for (let d = today; d >= lower; d = addDays(d, -1)) {
    const s = statusOn(d, p.id);
    if (s === 'present') { latestPresent = d; break; }
    if (s === 'absent') { absentAfter = true; break; }
  }
  if (!latestPresent) {
    if (absentAfter) {
      return { count: 0, provisional: false, baseIncluded: 0, run: 0, note: 'آخر تسجيل غياب #' };
    }
    return {
      count: base, provisional: true, baseIncluded: base, run: 0,
      note: 'لسه مفيش حضور مسجل في الفترة دي — الرقم ده من قبل فترة العرض ولسه ما اتأكدش',
    };
  }

  /* عد الحضور المتتالي لورا من أحدث حضور */
  let run = 0;
  let gapBefore = false;
  let cursor = latestPresent;
  while (cursor >= lower) {
    const s = statusOn(cursor, p.id);
    if (s === 'present') { run += 1; cursor = addDays(cursor, -1); continue; }
    if (s !== 'absent') gapBefore = true; // يوم ناقص قبل الحضور
    break;
  }
  const reachedStart = knownStart() !== null && cursor < knownStart();
  const baseIncluded = reachedStart ? base : 0;

  /* فجوة ناقصة بين أحدث حضور والنهاردة (غير النهاردة نفسه اللي لسه بييجي) */
  let gapAfter = false;
  for (let d = addDays(latestPresent, 1); d < today; d = addDays(d, 1)) {
    if (!statusOn(d, p.id)) { gapAfter = true; break; }
  }

  const provisional = gapBefore || gapAfter;
  const parts = [];
  if (baseIncluded > 0 && run > 0) parts.push(baseIncluded + ' قبل فترة العرض + ' + run + ' مسجل');
  else if (run > 0) parts.push(run + ' ' + dayUnit(run) + ' حضور متتالي مسجل');
  if (gapBefore) parts.push('فيه يوم ناقص ؟ قبل الحضور — لو طلع غياب السلسلة هتتغير');
  if (gapAfter) parts.push('فيه يوم ناقص ؟ بعد آخر حضور — لو طلع غياب السلسلة هتتغير');
  else if (latestPresent < today && !statusOn(today, p.id)) parts.push('النهاردة لسه ما اتسجلش ؟');

  return { count: run + baseIncluded, provisional, baseIncluded, run, note: parts.join(' · ') };
}

/* ================= العرض ================= */

function showMessage(text, kind) {
  const box = $('message');
  box.textContent = text;
  box.className = 'message' + (kind ? ' ' + kind : '');
  box.hidden = !text;
}

function renderHeader() {
  $('boardTitle').textContent = state.settings.title;
  document.title = state.settings.title;

  const todayLine = $('todayLine');
  todayLine.textContent = '';
  todayLine.append('النهاردة ');
  todayLine.appendChild(badge('today', '☀ النهاردة'));
  todayLine.append(' ' + formatDate(state.today));

  const banner = $('modeBanner');
  banner.hidden = false;
  // المنطقة الحية ما تتعادش بنايتها كل دقيقة بنفس النص (مراجعة 14:56):
  // استبدال الأبناء قد يعيد إعلان الوضع لقارئ الشاشة من غير أي تغيير.
  const bannerSig = state.mode + '|' + (state.modeReason || '') + '|' + (state.settingsConflictKeys || []).join(',') + '|' + (state.settingsTypeInvalidKeys || []).join(',') + '|' + (state.settingsNearMatchKeys || []).join(',') + '|' + (state.settingsBoolInvalidKeys || []).join(',') + '|' + (state.orphanRecordCount || 0) + '|' + (state.orphanParticipantCount || 0) + '|' + (state.invalidRecordCount || 0) + '|' + (state.unknownStatusCount || 0) + '|' + (state.invalidParticipantFieldCount || 0) + '|' + (state.demoQuarantineFailed ? 'q' : '') + (state.pollFailures >= 2 || (state.pollFailures && state.mode === 'api' && todayLocalKey() !== state.today) ? '|stale' + state.pollFailures : '');
  if (banner.dataset.sig !== bannerSig) {
    banner.dataset.sig = bannerSig;
    banner.textContent = '';
  if (state.mode === 'demo') {
    banner.className = 'mode-banner demo';
    banner.appendChild(el('strong', '', 'وضع تجريبي محلي — دي مش البيانات الحقيقية'));
    banner.append(
      state.modeReason + ' ' +
      'المشاركون سليم وأحمد وكارما ببيانات مثال وتواريخ نسبية، ' +
      'والأرقام المعروضة بتتغير مع أي تعديل تجريبي هنا. ' +
      'التواريخ هنا نسبية حول النهاردة ومش تاريخ بداية حقيقي. ' +
      'أي تسجيل هنا بيتحفظ في متصفحك بس (localStorage) ومش بيروح لأي خادم.' +
      (state.demoQuarantineFailed ? ' ⚠ البيانات التجريبية المحفوظة فاسدة وما قدرناش نحجر نسخة منها (التخزين ممتلئ غالبًا)، فالحفظ موقوف فوقها عشان ما تدهسش — فضّي مساحة في المتصفح وحدّث الصفحة.' : '')
    );
  } else {
    const pollStale = state.pollFailures >= 2 || (state.pollFailures && todayLocalKey() !== state.today);
    banner.className = 'mode-banner api';
    banner.appendChild(el('strong', '', pollStale ? '⚠ الاتصال بالخادم واقف — دي آخر نسخة وصلت' : 'متصل بالخادم'));
    banner.append((state.modeReason || '') + (pollStale
      ? ' التحديث الدوري فشل ' + state.pollFailures + ' مرة فالمعروض قديم' + (todayLocalKey() !== state.today ? ' وتاريخ جهازك عدّى «النهاردة» المعروض — ما تسجّلش لحد ما الاتصال يرجع' : '') + '، وزرار «تحديث» بيحاول دلوقتي.'
      : 'البيانات جاية من الـAPI وبتتحدث لوحدها دوريًا (كل دقيقة، أو خمس دقائق مع توفير البيانات)، وزرار «تحديث» بيجيب أحدث نسخة دلوقتي.')
      + (state.settingsConflictKeys?.length ? ' ⚠ إعدادات متعارضة الصفوف (' + state.settingsConflictKeys.map((k) => k + (k.startsWith('show') ? ': مخفية' : k === 'title' ? ': العنوان الافتراضي' : ': بداية افتراضية')).join('، ') + ') لحد ما تتصلح في قاعدة البيانات.' : '')
      + (state.settingsTypeInvalidKeys?.length ? ' ⚠ إعدادات بقيم غير نصية (' + state.settingsTypeInvalidKeys.join('، ') + ') فشغالة بالافتراضي/مقفولة لحد ما يتصلح نوعها في قاعدة البيانات.' : '')
      + (state.settingsNearMatchKeys?.length ? ' ⚠ مفاتيح إعدادات شبه مطابقة بمحارف غير مرئية (' + state.settingsNearMatchKeys.join('، ') + ') متجاهلة.' : '')
      + (state.settingsBoolInvalidKeys?.length ? ' ⚠ قيم إظهار غير معروفة (' + state.settingsBoolInvalidKeys.join('، ') + ') فالعنصر مخفي لحد ما تتصلح القيمة.' : '')
      + (state.orphanRecordCount ? ' ⚠ ' + state.orphanRecordCount + ' سجل يتيم بلا مشارك (' + state.orphanParticipantCount + ' معرّف شبح) مش محسوب.' : '')
      + (state.invalidRecordCount ? ' ⚠ ' + state.invalidRecordCount + ' سجل بتاريخ غير صالح مش محسوب.' : '')
      + (state.unknownStatusCount ? ' ⚠ ' + state.unknownStatusCount + ' سجل بحالة غير معروفة مش محسوب.' : '')
      + (state.invalidParticipantFieldCount ? ' ⚠ ' + state.invalidParticipantFieldCount + ' حقل مشارك فاسد (سلسلة أساسية/ترتيب) اتصفّر أو اتأخر.' : '')); // «مخفية» لتعارض عنوان/بداية تشخيص مضلل (مراجعة 17:26)
  }
  }

  const admin = isAdmin();
  const adminState = $('adminState');
  adminState.textContent = admin
    ? 'وضع المشرف مفعّل — التسجيل متاح' + (state.mode === 'demo' ? ' (محلي تجريبي بس)' : '')
    : 'وضع المشاهدة — التسجيل للمشرف بس';
  adminState.classList.toggle('on', admin);
  $('adminBtn').textContent = admin ? 'خروج المشرف' : 'دخول المشرف';
  $('resetDemoBtn').hidden = state.mode !== 'demo';
}

function renderStreaks() {
  const section = $('streakSection');
  section.hidden = !state.settings.showStreaks;
  if (section.hidden) return;

  const list = $('streakList');
  list.textContent = '';
  for (const p of state.participants) {
    const streak = computeStreak(p);
    const row = el('div', 'streak-row');
    row.appendChild(el('bdi', 'streak-name', p.name));
    row.appendChild(el('span', 'streak-count', String(streak.count)));
    row.appendChild(el('span', 'streak-unit', streak.count === 0 ? 'يوم' : streak.count === 1 ? 'يوم' : streak.count === 2 ? 'يومين ورا بعض' : dayUnit(streak.count) + ' ورا بعض'));
    if (streak.provisional) row.appendChild(badge('provisional', '✓ مؤقت'));
    if (streak.note) row.appendChild(el('span', 'streak-detail', streak.note));
    list.appendChild(row);
  }
}

function dayBadges(date) {
  const wrap = el('span', '');
  if (date === state.today) wrap.appendChild(badge('today', '☀ النهاردة'));
  if (date === state.selected) wrap.appendChild(badge('standing', '◎ واقف هنا'));
  if (date > state.today) wrap.appendChild(badge('upcoming', 'لسه جاي'));
  else if (isBeforeStart(date)) wrap.appendChild(badge('before', 'قبل أول سجل معروف'));
  else if (isMissingDay(date)) wrap.appendChild(badge('missing', '⚠ ناقص ؟'));
  else if (isCompleteDay(date)) wrap.appendChild(badge('complete', 'مكتمل ✓'));
  // شارة المعزول مستقلة لا بديلة: أسبقية «ناقص» حجبتها في أيام سابقة
  // (مراجعة 12:56) فظن المشرف أن تسجيل المرئي يكمل اليوم.
  if (state.isolatedCount && date <= state.today && !isBeforeStart(date)) wrap.appendChild(badge('missing', '⚠ معزول هوية'));
  return wrap;
}

function renderRecord() {
  const section = $('recordSection');
  section.hidden = !state.settings.showRecordCard;
  if (section.hidden) return;

  const date = state.selected;
  const admin = isAdmin();
  const future = date > state.today;

  $('dateInput').min = state.mode === 'demo' ? (knownStart() || date) : INITIATIVE_START;
  $('dateInput').max = '9999-12-31';
  // إعادة رسم دورية كانت تدهس إدخالًا جارٍ لم يُحسم (مراجعة 16:56)
  if (document.activeElement !== $('dateInput')) $('dateInput').value = date;
  $('recordHeading').textContent = admin ? 'تسجيل يوم' : 'اليوم المختار';
  $('selectedDateLabel').textContent = formatDate(date);
  const badgesBox = $('selectedBadges');
  badgesBox.textContent = '';
  badgesBox.appendChild(dayBadges(date));

  const list = $('recordList');
  list.textContent = '';
  for (const p of state.participants) {
    const status = statusOn(date, p.id);
    const row = el('div', 'record-row');
    row.appendChild(el('bdi', 'record-name', p.name));
    // سجل مستقبلي شاذ كان يظهر حاضرًا/غائبًا لا «لسه جاي» (مراجعة 07:56)
    if (future) {
      row.appendChild(badge('upcoming', 'لسه جاي'));
      if (status) row.appendChild(badge('missing', '⚠ سجل مستقبلي'));
    }
    else if (status === 'present') row.appendChild(badge('present', 'حاضر ✓'));
    else if (status === 'absent') row.appendChild(badge('absent', 'غائب #'));
    else if (isBeforeStart(date)) row.appendChild(badge('before', 'قبل أول سجل معروف'));
    else row.appendChild(badge('missing', '⚠ ناقص ؟'));

    if (admin) {
      const actions = el('span', 'record-actions');
      const presentBtn = el('button', 'btn btn-present', 'حاضر ✓');
      presentBtn.type = 'button';
      presentBtn.dataset.focusKey = 'present:' + p.id;
      presentBtn.setAttribute('aria-pressed', String(status === 'present'));
      presentBtn.setAttribute('aria-label', 'حاضر ✓ — ' + p.name + ' — ' + formatDate(date)); // أزرار مكررة بلا اسم في قائمة قارئ الشاشة (مراجعة 17:26)
      presentBtn.disabled = future || state.busy || isBeforeStart(date); // قبل البداية الرفض حتمي والبوت مسح-فقط (مراجعة 10:56)
      presentBtn.addEventListener('click', () => recordMany([{ date, participantId: p.id, status: 'present' }]));

      const absentBtn = el('button', 'btn btn-absent', 'غائب #');
      absentBtn.type = 'button';
      absentBtn.dataset.focusKey = 'absent:' + p.id;
      absentBtn.setAttribute('aria-pressed', String(status === 'absent'));
      absentBtn.setAttribute('aria-label', 'غائب # — ' + p.name + ' — ' + formatDate(date));
      absentBtn.disabled = future || state.busy || isBeforeStart(date);
      absentBtn.addEventListener('click', () => recordMany([{ date, participantId: p.id, status: 'absent' }]));

      const clearBtn = el('button', 'btn btn-clear', 'مسح');
      clearBtn.type = 'button';
      clearBtn.dataset.focusKey = 'clear:' + p.id;
      clearBtn.setAttribute('aria-label', 'مسح — ' + p.name + ' — ' + formatDate(date));
      clearBtn.disabled = state.busy || !status; // مسح سجل مستقبلي تصحيحي مفعّل كالخادم والبوت (تدريب 09:56)
      clearBtn.addEventListener('click', () => recordMany([{ date, participantId: p.id, status: null }]));

      actions.append(presentBtn, absentBtn, clearBtn);
      row.appendChild(actions);
    }
    list.appendChild(row);
  }

  /* أزرار التسجيل للمشرف بس؛ التنقل للناقص متاح للمشاهد كمان */
  document.querySelectorAll('[data-admin-only]').forEach((btn) => {
    btn.hidden = !admin;
    btn.disabled = future || state.busy;
  });
  // مسح اليوم التجميعي للمستقبل كان معطّلًا رغم سماح الخادم والمسح
  // الفردي (مراجعة 10:26): التصحيح الجماعي مفعّل عند وجود سجل شاذ.
  if (admin && future && !state.busy) {
    $('clearDayBtn').disabled = state.participants.every((p) => !statusOn(state.selected, p.id));
  }
  // زرارا الكل حاضر/مسح اليوم كانا يبقيان مفعّلين بلا حاجة والضغط رسالة
  // فقط (مراجعة 22:26): تعطيل عند اكتمال اليوم/فراغه زي مسح الفردي.
  if (admin && !future && !state.busy) {
    $('allPresentBtn').disabled = isBeforeStart(state.selected) || state.participants.every((p) => statusOn(state.selected, p.id) === 'present');
    $('clearDayBtn').disabled = state.participants.every((p) => !statusOn(state.selected, p.id));
  }
  $('nextMissingBtn').disabled = state.busy;
  $('oldestMissingBtn').disabled = state.busy;
  // التنقل أثناء حفظ جارٍ كان بيخلي رسالة النجاح تنطبق ظاهريًا على يوم
  // غير اللي اتحفظ (مراجعة 04:56)
  for (const id of ['prevDayBtn', 'nextDayBtn', 'todayBtn', 'dateInput']) {
    $(id).disabled = state.busy;
  }

  const hint = $('recordHint');
  if (future) {
    hint.textContent = state.participants.some((p) => statusOn(date, p.id)) ? 'اليوم ده لسه جاي وفيه سجل مستقبلي شاذ — تقدر تمسحه مسحًا تصحيحيًا، والتسجيل بيفتح لما ييجي يومه.' : 'اليوم ده لسه جاي — التسجيل بيفتح لما ييجي يومه.';
  } else if (isBeforeStart(date)) {
    // يوم قبل بداية التسجيل المضبوطة: أزرار معطلة بلا تفسير (مراجعة 05:56)
    hint.textContent = 'اليوم ده قبل بداية التسجيل (' + formatDate(knownStart()) + ') — التسجيل مقفول هنا، والمسح تصحيحي بس لو فيه سجل شاذ.';
  } else if (!admin) {
    hint.textContent = 'إنت في وضع المشاهدة: تقدر تتنقل بين الأيام' + (state.settings.showTable ? ' وتشوف الجدول' : '') + '، والتسجيل من دخول المشرف فوق.';
  } else if (isMissingDay(date)) {
    hint.textContent = 'اليوم ده ناقص ؟ — سجل كل واحد حاضر أو غائب، أو دوس «الكل حاضر» لو الكل جه. الناقص مش بيتحول غياب لوحده.';
  } else if (isCompleteDay(date) && !isBeforeStart(date)) {
    hint.textContent = 'اليوم ده مكتمل ✓ — تقدر تعدل أي حالة أو تمسح اليوم كله وترجع تسجله.';
  } else {
    hint.textContent = '';
  }
  // المعزول غير مرئي في الأسطح السلبية: بطاقة بلا hint و«أقرب ناقص»
  // يعلن ✓ رغم عدم الاكتمال (مراجعة 11:56 منفذة): تسمية ثابتة هنا.
  if (state.startDateInvalid || state.startDateOutOfRange) { // تحذير start_date وصل الويب (مراجعة 15:26)
    hint.textContent = (hint.textContent ? hint.textContent + ' ' : '')
      + '⚠ إعداد بداية التسجيل (start_date) ' + (state.startDateInvalid ? 'مش تاريخ صالح ومتجاهل' : 'برّه النطاق: ' + state.startDateOutOfRange) + ' — راجعه، يمكن غلطة سنة.';
  }
  if (state.isolatedCount) { // حتى على يوم مستقبلي/بطاقة مخفية الشارة في الجدول (مراجعة 12:26)
    hint.textContent = (hint.textContent ? hint.textContent + ' ' : '')
      + '⚠ فيه ' + state.isolatedCount + ' مشارك معزول لتعارض هوية — اليوم مش مكتمل لحد ما يتصلح.'
      + (state.isolatedDiagnostics?.length ? ' (' + state.isolatedDiagnostics.map((d) => '#' + d.id + ' ' + d.reason).join('، ') + ((state.isolatedDiagnosticsTotal || 0) > state.isolatedDiagnostics.length ? '، و' + (state.isolatedDiagnosticsTotal - state.isolatedDiagnostics.length) + ' تانيين' : '') + ')' : '');
  }
}

function tableRange() {
  // «أيام قبل النهاردة» و«عرض الكل» كانا تحكّمين ميتين لا يغيّران المدى
  // (تدريب 22:56 منفذ بست تركيبات بنفس الناتج): الفترة تحكم البداية
  // ولا صفوف قبل أول يوم مسجل، و«الكل» من أول يوم.
  const ks = knownStart();
  const windowStart = addDays(state.today, -(Number.isFinite(state.period.before) ? state.period.before : 14));
  const start = ks ? (state.showAll || ks > windowStart ? ks : windowStart) : state.today;
  const defEnd = state.showAll ? state.today : addDays(state.today, state.period.after); // «الكل» ورث مستقبل فترة معطلة (مراجعة 19:56)
  const dates = recordDates();
  const rawEnd = dates.length && dates[dates.length - 1] > defEnd ? dates[dates.length - 1] : defEnd;
  // تاريخ خادم قبل البداية بأكثر من الفترة كان يعكس المدى (نهاية قبل
  // البداية) وجدول فارغ بلا تنبيه (مراجعة 23:26).
  const end = rawEnd < start ? start : rawEnd;
  return { start, end };
}

function renderTable() {
  const section = $('tableSection');
  section.hidden = !state.settings.showTable;
  if (section.hidden) return;

  if (document.activeElement !== $('periodBefore')) $('periodBefore').value = state.period.before;
  if (document.activeElement !== $('periodAfter')) $('periodAfter').value = state.period.after;
  $('periodBefore').disabled = state.showAll;
  $('periodAfter').disabled = state.showAll;
  const showAllBtn = $('showAllBtn');
  showAllBtn.textContent = state.showAll ? 'عرض الفترة الافتراضية' : 'عرض الكل';
  showAllBtn.setAttribute('aria-pressed', String(state.showAll));

  const { start, end } = tableRange();
  // سقف 2000 صف كان يقصّ صامتًا فبعد ~5.5 سنة صف النهاردة نفسه يختفي
  // وسطر المدى يدّعي العكس (تدريب 04:26 منفذ): القصّ يُعلن في نفس السطح.
  const totalDays = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  // القصّ من الأول كان يخفي النهاردة نفسه بعد ~5.5 سنة (مراجعة 20:56):
  // النافذة تنتهي عند آخر يوم معروض فالأحدث دايمًا ظاهر، والقصّ يُعلن.
  // سجل مستقبلي بعيد (9999) أزاح النافذة كلها فاختفى النهاردة (مراجعة
  // 06:26): النافذة لا تبدأ بعد النهاردة أبدًا.
  const displayStart = totalDays > 2000 ? (addDays(end, -1999) > state.today ? state.today : addDays(end, -1999)) : start;
  const truncated = totalDays > 2000
    ? (addDays(end, -1999) > state.today
      ? ' ⚠ فيه سجل مستقبلي بعيد — الجدول يعرض 2000 صف من النهاردة والسجل البعيد مش معروض هنا.'
      : ' ⚠ الجدول يعرض آخر 2000 صف بس — أول ' + (totalDays - 2000) + ' يوم مش معروضين هنا.') : '';
  $('rangeLine').textContent =
    'من ' + formatDate(start, 'short') + ' لحد ' + formatDate(end, 'short') +
    (state.showAll
      ? ' — كل السجل المعروف.'
      : end > addDays(state.today, state.period.after)
        ? ' — النهاية ممتدة لآخر سجل مستقبلي موجود، أبعد من النهاردة + ' + state.period.after + ' ' + dayUnit(state.period.after) + '.'
        : start > addDays(state.today, -(Number.isFinite(state.period.before) ? state.period.before : 14))
          ? ' — البداية مقصوصة عند أول يوم معروف، فمفيش صفوف قبلها رغم فترة النهاردة - ' + state.period.before + '.'
          : ' — النهاردة - ' + state.period.before + ' لحد النهاردة + ' + state.period.after + ' ' + dayUnit(state.period.after) + ' جاية.') +
    (state.settings.showRecordCard ? ' دوس على تاريخ أي صف عشان تختاره فوق.' : '') + truncated;

  const head = $('boardHead');
  head.textContent = '';
  const headRow = el('tr');
  for (const label of ['اليوم', 'حالة اليوم']) { const th = el('th', '', label); th.scope = 'col'; headRow.appendChild(th); } // رؤوس بلا scope قطعت ارتباط الخلية بعمودها (مراجعة 18:26)
  for (const p of state.participants) { const th = el('th'); th.scope = 'col'; th.appendChild(el('bdi', '', p.name)); headRow.appendChild(th); }
  head.appendChild(headRow);

  const body = $('boardBody');
  body.textContent = '';
  const streakCells = buildStreakCells(displayStart, end); // المعروض بس، والحساب يمشي من البداية المعروفة فالأرقام صح // مرور واحد بدل مشي لورا لكل خلية (تدريب 07:56)
  let rows = 0;
  for (let date = displayStart; date <= end && rows < 2000; date = addDays(date, 1), rows += 1) {
    const tr = el('tr');
    if (date === state.today) tr.className = 'row-today';
    if (date === state.selected) tr.className = (tr.className + ' row-selected').trim();

    const th = el('th');
    th.scope = 'row';
    const dateBtn = el('button', 'date-cell-btn');
    dateBtn.type = 'button';
    dateBtn.dataset.focusKey = 'date:' + date;
    dateBtn.append(formatDate(date, 'short'));
    dateBtn.appendChild(el('span', 'date-sub', date));
    dateBtn.setAttribute('aria-label', 'اختيار ' + formatDate(date) + (date === state.selected ? ' — واقف هنا' : '') + (date === state.today ? ' — النهاردة' : ''));
    if (date === state.selected) dateBtn.setAttribute('aria-current', 'date'); // المختار بصري فقط بلا حالة برمجية (مراجعة 17:26)
    dateBtn.disabled = state.busy;
    dateBtn.addEventListener('click', () => selectDate(date, true));
    th.appendChild(dateBtn);
    tr.appendChild(th);

    const statusCell = el('td', 'date-status');
    statusCell.appendChild(dayBadges(date));
    tr.appendChild(statusCell);

    for (const p of state.participants) {
      const status = statusOn(date, p.id);
      let cell;
      if (date > state.today) { cell = el('td', 'cell cell-upcoming', status ? 'لسه جاي ⚠' : 'لسه جاي'); if (status) cell.title = 'سجل مستقبلي شاذ'; }
      else if (status === 'present') { const n = streakCells.get(p.id)?.get(date) ?? null; cell = el('td', 'cell cell-present', n === null ? '✓' : String(n)); cell.title = 'حاضر'; cell.setAttribute('aria-label', n === null ? 'حاضر' : 'حاضر، سلسلة ' + n); } // رقم مجرد بلا كلمة حاضر لقارئ الشاشة (مراجعة 18:26)
      else if (status === 'absent') cell = el('td', 'cell cell-absent', 'غائب #');
      else if (isBeforeStart(date)) cell = el('td', 'cell cell-before', '—');
      else cell = el('td', 'cell cell-missing', 'ناقص ؟');
      tr.appendChild(cell);
    }
    body.appendChild(tr);
  }
}

function buildStreakCells(start, end) {
  // نفس دلالة streakAt بمرور أمامي واحد: run الحضور المتتالي حتى اليوم،
  // وكاسره قبل بدايته (غياب=رقم، ناقص=✓ بلا رقم، بداية معروفة=+الأساس).
  // المشي لورا لكل خلية كان تربيعيًا: 10 سنوات أرشيف = ~30 ثانية رسم
  // بالفترة القصوى و0.66 ثانية بالافتراضية (تدريب 07:56 منفذ).
  const ks = knownStart();
  const out = new Map();
  // سجل 9999-12-31 جمّد اللوحة: اليوم التالي 10000-01-01 أصغر معجميًا
  // فحلقة d<=end لا تقف (مراجعة 22:56): الخلايا لحد النهاردة بس،
  // والمستقبل «لسه جاي» بلا رقم، وسقف تكرار صريح ضد بداية عبثية.
  const effEnd = end > state.today ? state.today : end;
  for (const p of state.participants) {
    const cells = new Map();
    let run = 0; let runStart = null; let guard = 0;
    for (let d = ks && ks < start ? ks : start; d <= effEnd && guard < 40000; d = addDays(d, 1), guard += 1) {
      if (statusOn(d, p.id) === 'present' && (!ks || d >= ks)) {
        if (run === 0) runStart = d;
        run += 1;
        if (d >= start) {
          if (ks && runStart === ks) cells.set(d, run + (p.baseStreak || 0));
          else if (statusOn(addDays(runStart, -1), p.id) === 'absent') cells.set(d, run);
          else cells.set(d, null);
        }
      } else { run = 0; runStart = null; }
    }
    out.set(p.id, cells);
  }
  return out;
}

function streakAt(date, p) {
  let run = 0; let cursor = date;
  const ks = knownStart();
  // سجلات قبل البداية كانت تُعدّ ثم يُضاف الأساس فوقها فتخالف الخلية
  // بطاقة السلسلة (مراجعة 22:56): العدّ يقف عند البداية كـcomputeStreak.
  while (statusOn(cursor, p.id) === 'present' && (!ks || cursor >= ks)) { run += 1; cursor = addDays(cursor, -1); }
  if (ks && cursor < ks) return run + (p.baseStreak || 0);
  if (statusOn(cursor, p.id) === 'absent') return run;
  return null; // فجوة ناقصة: ✓ مؤقت من غير رقم نهائي
}

function renderAll() {
  // إعادة الرسم الدورية كانت تسرق تركيز الكيبورد كل دقيقة حتى بلا تغيير
  // بيانات (تدريب 08:56 منفذ): حفظ مفتاح العنصر المركّز واستعادته.
  const focusKey = document.activeElement?.dataset?.focusKey;
  renderHeader();
  renderStreaks();
  renderRecord();
  renderTable();
  if (focusKey) {
    const next = [...document.querySelectorAll('[data-focus-key]')].find((el) => el.dataset.focusKey === focusKey); // اقتباس في معرّف تجريبي كسر المحدد النصي كل تحديث (مراجعة 21:56)
    if (next && !next.disabled) next.focus({ preventScroll: true });
  }
}

/* ================= التسجيل ================= */

function selectDate(date, scrollToRecord) {
  // تنقّل عند حدّي 0000/9999 مات صامتًا (مراجعة 11:56 منفذة): رفض مسمّى.
  if (!isValidKey(date)) { showMessage('التاريخ ده برّه النطاق المسموح — التنقل وقف عند الحد.', 'error'); return; }
  state.selected = date;
  renderRecord();
  renderTable();
  if (scrollToRecord && state.settings.showRecordCard) {
    $('recordSection').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
}

function applyLocally(entries) {
  state.recordsVersion = (state.recordsVersion || 0) + 1;
  state.demoTombstones ??= new Map();
  for (const { date, participantId, status } of entries) {
    if (status === null) state.demoTombstones.set(date + '|' + participantId, Date.now());
    else state.demoTombstones.delete(date + '|' + participantId);
    if (status === null) {
      if (state.records[date]) {
        delete state.records[date][participantId];
        if (Object.keys(state.records[date]).length === 0) delete state.records[date];
      }
    } else {
      if (!state.records[date]) state.records[date] = Object.create(null); // __proto__ كان يبتلع التسجيل المتفائل (مراجعة 05:26)
      state.records[date][participantId] = status;
    }
  }
}

/*
  تسجيل واحد أو أكتر (حاضر/غائب/مسح، الكل حاضر، مسح اليوم).
  في وضع الـAPI بنطبق محليًا الأول عشان الإحساس يبقى فوري،
  ولو الخادم رفض بنرجع لنسخة الخادم الحقيقية ونقول اللي حصل.
*/
async function recordMany(entries, aggregateKind) {
  // خروج من تبويب آخر يمسح التوكن المشترك فالضغطة هنا كانت صامتة
  // تمامًا (مراجعة 11:26 منفذة): رسالة صريحة وإعادة رسم تخفي الأزرار.
  if (!isAdmin()) {
    showMessage('وضع المشرف مش مفعّل هنا (يمكن خرجت من تبويب تاني) — ما اتسجلش حاجة.', 'error');
    renderAll();
    return;
  }
  if (state.busy || entries.length === 0) return;
  if (entries.some((e) => e.date > state.today && e.status !== null)) { // مسح مستقبلي تصحيحي يعدّي (تدريب 09:56)
    showMessage('اليوم ده لسه جاي، التسجيل بيفتح لما ييجي يومه.', 'error');
    return;
  }
  // قبل بداية المبادرة كان الموقع والتجريبي بيكتبوا والخادم يرفض برسالة
  // عامة (مراجعة 17:56): الرفض هنا صريح قبل أي تطبيق محلي متفائل.
  // تسجيل تجريبي قبل مرساة البذرة كان يُحفظ ويُعلن نجاحه وهو خارج
  // الجدول والسلسلة للأبد (تدريب+مراجعة 08:56 منفذان): رفض صريح قبل
  // أي تطبيق متفائل، فلا نجاح معلن لبيانات مخفية.
  if (state.mode === 'demo' && state.demoSeedDay && entries.some((e) => e.date < state.demoSeedDay && e.status !== null)) { // مسح تصحيحي قبل البذرة يعدّي كالـAPI (مراجعة 08:56)
    showMessage('اليوم ده قبل بداية الوضع التجريبي (' + state.demoSeedDay + ')، مفيش تسجيل قبله.', 'error');
    return;
  }
  // مسح تصحيحي قبل البداية مسموح خادميًا وكان الموقع يمنعه كله فالسجل
  // الملوث لا يُمسح من أي سطح (مراجعة 21:26): المسح بس يعدّي.
  if (state.mode !== 'demo' && entries.some((e) => e.date < INITIATIVE_START && e.status !== null)) { // التجريبي تواريخه نسبية حول جهاز قد تسبق البداية الحقيقية (مراجعة 00:56)
    showMessage('اليوم ده قبل بداية المبادرة (22/12)، مفيش تسجيل قبله.', 'error');
    return;
  }
  // أزرار قبل start_date المضبوطة كانت محكومًا عليها برفض الخادم
  // (مراجعة 05:26): رفض صريح هنا قبل التطبيق المتفائل، والمسح يعدّي.
  if (state.mode === 'api' && state.startDate && state.startDate >= INITIATIVE_START
    && entries.some((e) => e.date < state.startDate && e.status !== null)) {
    showMessage('اليوم ده قبل بداية التسجيل المضبوطة (' + state.startDate + ')، مفيش تسجيل قبله.', 'error');
    return;
  }

  const snapshot = JSON.parse(JSON.stringify(state.records));
  for (const entry of entries) entry.expected = statusOn(entry.date, entry.participantId);
  applyLocally(entries);
  renderAll();

  if (state.mode === 'demo') {
    const demoSaved = saveDemoData();
    state.demoUnsaved = !demoSaved;
    showMessage(demoSaved
      ? 'اتسجل محليًا في الوضع التجريبي بس — ما راحش لأي خادم.'
      : 'اتسجل في ذاكرة الصفحة بس — التخزين المحلي مقفول أو ممتلئ، فهيضيع لو قفلت الصفحة، وما راحش لأي خادم.', demoSaved ? 'ok' : 'error');
    return;
  }

  // كتابة تبطل قراءة بدأت قبلها: تحديث جلب قبل الحفظ وردّه اتأخر كان
  // يدهس التسجيل الناجح ببيانات أقدم ورسالة «أحدث نسخة» (تدريب 04:26 منفذ).
  state.refreshSeq += 1;
  // تحديث جارٍ أبطله التسجيل ولا يُعاد جدولته فتغييرات خارجية تغيب
  // لحد الدورة التالية (مراجعة 13:56): جدوله بعد الحفظ.
  if (state.refreshInFlight > 0) state.pendingRefresh = true;
  state.busy = true;
  renderRecord();
  // خروج المشرف أثناء حفظ متعدد قطع بقية التسجيلات 401 بعد جزء ناجح
  // (مراجعة 09:26): هوية العملية تُلتقط مرة واحدة قبل الحلقة.
  const token = apiAdminToken();
  let savedCount = 0;
  const savedEntries = [];
  let conflicts = 0;
  const entryFailures = [];
  try {
    for (const entry of entries) {
      try {
        await postRecord(entry.date, entry.participantId, entry.status, token, entry.expected);
      } catch (entryErr) {
        // تعارض CAS لمشارك واحد كان يوقف باقي «الكل حاضر» رغم استقلالهم
        // (مراجعة 01:56 منفذة): 409 يكمل، وخطأ خاص بمشارك (400/404
        // تعطيل/حذف بعد التحميل) يكمل ويسمّى، وغيره يوقف (10:26).
        if (entryErr.status === 409) { conflicts += 1; continue; }
        if (entryErr.status === 400 || entryErr.status === 404) {
          entryFailures.push(state.participants.find((p) => p.id === entry.participantId)?.name ?? ('#' + entry.participantId));
          continue;
        }
        throw entryErr;
      }
      savedCount += 1;
      savedEntries.push(entry);
    }
    if (conflicts > 0 || entryFailures.length) {
      const conflictErr = new Error((conflicts ? 'تعارض مع تغيير من سطح تاني في ' + conflicts + ' من التسجيلات' : '')
        + (entryFailures.length ? (conflicts ? '، و' : '') + 'ما اتسجلش لـ' + entryFailures.join('، ') + ' (يمكن اتعطّل أو اتحذف)' : ''));
      conflictErr.status = 409;
      throw conflictErr;
    }
    const savedDates = [...new Set(entries.map((e) => e.date))].join('، ');
    // «الكل حاضر» بلقطة قديمة أعلن نجاحًا ويوم الخادم ناقص لأن مسح سطح
    // آخر لم يكن في entries أصلًا (تدريب 08:56 منفذ): ادعاء تجميعي
    // يُتحقق منه بإعادة قراءة وتسمية الباقي، كإصلاح البوت الشقيق.
    // مراجعة 09:26 منفذة: «الكل حاضر» بمدخلة واحدة و«مسح اليوم» كانا
    // خارج شرط >1 فنجاح تجميعي بلا إعادة فحص؛ النوع ييجي من الزر نفسه
    // فالتسجيل الفردي لا يدّعي اكتمالًا، والتحقق مهما قلّت المدخلات.
    if (aggregateKind === 'all-present' || aggregateKind === 'clear-day') {
      const unverified = 'اتسجل واتحفظ على الخادم ✓ (' + savedDates + ') — ما قدرناش نتحقق من نتيجة اليوم كله، حدّث الصفحة.';
      try {
        const fresh = await fetchBoardData();
        state.modeReason = fresh.reason; // تحقق تجميعي أبقى بانرًا قديمًا (مراجعة 16:56)
        if (applyBoard(fresh.board, true)) {
          const remaining = aggregateKind === 'all-present'
            ? state.participants.filter((p) => statusOn(entries[0].date, p.id) !== 'present')
            : state.participants.filter((p) => statusOn(entries[0].date, p.id));
          // معزول هوية خارج remaining فأُعلن نجاح كلي فوق يوم ناقص
          // (مراجعة 11:26): يُسمّى في النتيجة بدل الاكتمال الكاذب.
          if (aggregateKind === 'all-present' && state.isolatedCount) {
            showMessage('اتحفظ اللي سجلته، بس فيه ' + state.isolatedCount + ' مشارك معزول لتعارض هوية — اليوم مش مكتمل لحد ما يتصلح.', 'error');
          } else if (aggregateKind === 'clear-day' && state.isolatedCount && !remaining.length) {
            // مسح اليوم أعلن «اليوم كله» وسجل المعزول باقٍ (مراجعة 13:56)
            showMessage('اتمسح اللي مسحته، بس فيه ' + state.isolatedCount + ' مشارك معزول لتعارض هوية سجله قد يكون باقيًا — اليوم مش فاضي أكيد لحد ما يتصلح.', 'error');
          } else
          if (remaining.length) {
            showMessage(aggregateKind === 'all-present'
              ? 'اتحفظ اللي سجلته، بس اليوم لسه ناقص على الخادم: ' + remaining.map((p) => p.name).join('، ') + ' — كمّلهم.'
              : 'اتمسح اللي مسحته، بس لسه فيه تسجيل على الخادم في اليوم ده: ' + remaining.map((p) => p.name).join('، ') + ' — راجعه.', 'error');
          } else {
            showMessage(aggregateKind === 'all-present'
              ? 'اتسجل الكل حاضر واتحفظ على الخادم ✓ (' + savedDates + ')'
              : 'اتمسح تسجيل اليوم كله واتحفظ على الخادم ✓ (' + savedDates + ')', 'ok');
          }
        } else {
          showMessage(unverified, 'ok');
        }
      } catch (e) {
        showMessage(unverified, 'ok');
      }
    } else {
      showMessage('اتسجل واتحفظ على الخادم ✓ (' + savedDates + ')', 'ok');
    }
  } catch (err) {
    let genericError = null;
    if (err.status === 401 && err.code === 'auth-unconfigured') {
      // غياب ADMIN_TOKEN من إعداد الخادم مسح توكنًا صحيحًا كأنه مرفوض
      // (مراجعة 20:26): عطل إعداد خادم لا رفض قيمة، فالمحفوظ يبقى.
      showMessage('إعداد توكن المشرف ناقص على الخادم نفسه — توكنك لسه محفوظ، بلّغ المالك يراجع إعدادات الخادم.'
        + (savedCount > 0 ? ` ملحوظة: ${savedCount} من ${entries.length} اتحفظوا قبلها.` : ''), 'error');
    } else if (err.status === 401 && err.code === 'auth-missing') {
      // التوكن ما وصلش الخادم أصلًا (وسيط جرّد الهيدر): لا مسح لتوكن
      // قد يكون سليمًا ولا حلقة إعادة إدخال (تدريب 13:26).
      showMessage('طلب التسجيل وصل الخادم من غير توكن المشرف — غالبًا وسيط شبكة شاله في الطريق. التوكن لسه محفوظ، جرّب من شبكة تانية.'
        + (savedCount > 0 ? ` ملحوظة: ${savedCount} من ${entries.length} اتحفظوا قبلها.` : ''), 'error');
    } else if (err.status === 401) {
      // 401 وحده دليل رفض التوكن؛ 403 قد يكون حظر شبكة/WAF فلا نمسح
      // توكنًا قد يكون سليمًا (تدريب 12:26).
      // مسح مشروط بالمقارنة: دخول جديد بتوكن صحيح في تبويب آخر أثناء
      // الطلب كان يُمسح برد 401 على التوكن القديم (مراجعة 13:26 منفذة).
      try { if (localStorage.getItem(ADMIN_KEY) === token) localStorage.removeItem(ADMIN_KEY); } catch (e) { /* تجاهل */ }
      try { if (sessionStorage.getItem(ADMIN_KEY) === token) sessionStorage.removeItem(ADMIN_KEY); } catch (e) { /* تجاهل */ }
      if (state.modeReason.includes('بتوكن المشرف')) state.modeReason = '⚠ رابط المشاهدة مكسور (viewToken مرفوض) — المشاهدون شايفين التجريبي لحد ما config.js يتحدث. ';
      showMessage('الخادم رفض توكن المشرف (401) — خرجنا من وضع المشرف، ادخل بالتوكن الصح وحاول تاني.'
        + (savedCount > 0 ? ` ملحوظة: ${savedCount} من ${entries.length} اتحفظوا قبل الرفض.` : ''), 'error'); // نجاح جزئي قبل 401 كان لا يُسمّى (مراجعة 17:14)
    } else if (err.status === 403) {
      showMessage('الطلب اترفض (403) — ممكن حظر شبكة أو وسيط؛ توكن المشرف لسه محفوظ، جرّب تاني من شبكة تانية.'
        + (savedCount > 0 ? ` ملحوظة: ${savedCount} من ${entries.length} اتحفظوا قبل الرفض.` : ''), 'error');
    } else {
      genericError = err; // الحكم بعد الاسترداد: الرد قد ينقطع بعد كتابة الخادم
    }
    try {
      const recovered = await fetchBoardData();
      state.modeReason = recovered.reason;
      const applied = applyBoard(recovered.board, true);
      if (!applied) {
        // لوحة الاسترداد أقدم فرفضها applyBoard وبقي التفاؤلي معروضًا:
        // المقارنة ضده كانت تصنع تأكيد نجاح كاذبًا (مراجعة 14:26 منفذة).
        // نجاح جزئي مؤكد كان يختفي لو فشل الاسترداد (مراجعة 00:26):
        // اللقطة + المؤكد بس، فالرسالة واللوحة متطابقتان.
        state.records = JSON.parse(JSON.stringify(snapshot));
        applyLocally(savedEntries);
        if (genericError) {
          showMessage('مش متأكد التسجيل وصل الخادم ولا لا (' + genericError.message + ') ونسخة الخادم المستردة أقدم من المعروضة — رجعنا لما قبل المحاولة، حدّث الصفحة قبل ما تعيد التسجيل.', 'error');
        }
      } else if (genericError) {
        // رسالة «ما وصلش» كانت تناقض لوحة مستردة فيها التسجيل نفسه أو
        // جزء منه (مراجعة 02:26): قارن المطلوب بالمسترد وسمِّ النتيجة.
        const matched = entries.filter((e) => statusOn(e.date, e.participantId) === e.status).length;
        if (matched === entries.length) {
          showMessage(genericError.status === 409
            ? 'فيه تسجيل اتغيّر من سطح تاني بس النتيجة المطلوبة حاصلة على الخادم ✓ دي نسخته المؤكدة.'
            : 'الرد اتقطع في الطريق بس التسجيل وصل الخادم فعلًا ✓ دي نسخته المؤكدة.', 'ok');
        } else if (matched > 0) {
          // أسماء من فشل تسجيلهم ضاعت في رسالة الجزئي (مراجعة 23:26)
          showMessage(`وصل جزء من التسجيل بس (${matched} من ${entries.length}) — المعروض دلوقتي نسخة الخادم، كمّل الباقي (${genericError.message}).`, 'error');
        } else {
          showMessage('التسجيل ما وصلش للخادم (' + genericError.message + ') — رجعنا لآخر نسخة معروفة من الخادم.', 'error');
        }
      }
    } catch (e) {
      state.records = JSON.parse(JSON.stringify(snapshot));
      applyLocally(savedEntries); // المؤكد يفضل ظاهرًا (مراجعة 00:26)
      if (genericError) {
        showMessage('مش متأكد التسجيل وصل الخادم ولا لا (' + genericError.message + ') والخادم مش بيرد — حدّث الصفحة قبل ما تعيد التسجيل.', 'error');
      }
    }
  } finally {
    state.busy = false;
    renderAll();
    // وعد «التحديث هيحصل بعده» كان بلا قائمة انتظار (مراجعة 01:56)
    if (state.pendingRefresh) { const manual = state.pendingRefreshManual; state.pendingRefresh = false; state.pendingRefreshManual = false; refresh(manual); }
  }
}

/* ================= أحداث الواجهة ================= */

function wireEvents() {
  $('prevDayBtn').addEventListener('click', () => selectDate(addDays(state.selected, -1), false));
  $('nextDayBtn').addEventListener('click', () => selectDate(addDays(state.selected, 1), false));
  $('todayBtn').addEventListener('click', () => selectDate(state.today, false));
  // مسح حقل التاريخ يدويًا أطلق change فارغًا فرسالة «برّه النطاق»
  // المضللة وحقل فارغ مخالف لليوم المختار (مراجعة 12:26): استعادة صامتة.
  $('dateInput').addEventListener('change', (e) => {
    if (!e.target.value) { e.target.value = state.selected; return; }
    selectDate(e.target.value, false);
  });

  $('allPresentBtn').addEventListener('click', () => {
    const entries = state.participants
      .filter((p) => statusOn(state.selected, p.id) !== 'present')
      .map((p) => ({ date: state.selected, participantId: p.id, status: 'present' }));
    if (entries.length === 0) { showMessage('الكل حاضر أصلًا في اليوم ده ✓', 'ok'); return; }
    // قلب غائب مسجل لحاضر بضغطة واحدة بلا تأكيد عكس البوت (مراجعة
    // 17:26): تأكيد يسمّي مَن سيُقلب قبل الكتابة.
    const flipping = state.participants.filter((p) => statusOn(state.selected, p.id) === 'absent');
    if (flipping.length && !window.confirm('هيتقلب غائب مسجل لحاضر: ' + flipping.map((p) => p.name).join('، ') + '. أكمل؟')) {
      showMessage('ما اتسجلش حاجة — التأكيد اتلغى أو ما ظهرش أصلًا (متصفح داخلي بيكبت النوافذ؟ جرّب من المتصفح نفسه).', 'error'); return;
    }
    recordMany(entries, 'all-present');
  });

  $('clearDayBtn').addEventListener('click', () => {
    const entries = state.participants
      .filter((p) => statusOn(state.selected, p.id))
      .map((p) => ({ date: state.selected, participantId: p.id, status: null }));
    if (entries.length === 0) { showMessage('اليوم ده فاضي أصلًا، مفيش حاجة تتمسح.', ''); return; }
    const recorded = state.participants.filter((p) => statusOn(state.selected, p.id));
    if (!window.confirm('هيتمسح تسجيل اليوم كله (' + recorded.map((p) => p.name).join('، ') + '). أكمل؟')) {
      showMessage('ما اتمسحش حاجة — التأكيد اتلغى أو ما ظهرش أصلًا (متصفح داخلي بيكبت النوافذ؟ جرّب من المتصفح نفسه).', 'error'); return;
    }
    recordMany(entries, 'clear-day');
  });

  $('nextMissingBtn').addEventListener('click', () => {
    if (!state.participants.length) {
      showMessage('اللوحة فارغة أصلًا — مفيش مشاركين، فالاكتمال مش محسوب.', 'error');
      return;
    }
    const next = findNextMissingAfter(state.selected);
    if (next) {
      selectDate(next, true);
      showMessage('واقف هنا ◎ على أقرب يوم ناقص بعد اليوم اللي كنت عليه: ' + formatDate(next), '');
    } else if (state.selected >= state.today && findOldestMissing()) {
      // واقف على النهاردة/بكرة وفيه ناقص قبله: «مفيش ناقص» كانت
      // بتتقرأ اكتمالًا والسجل ناقص فعلًا (مراجعة 11:56)
      showMessage('فيه يوم ناقص لحد النهاردة قبل اليوم اللي واقف عليه — استخدم «البدء من أقدم ناقص».', 'error');
    } else if (state.isolatedCount) {
      showMessage('فيه ' + state.isolatedCount + ' مشارك معزول لتعارض هوية — الاكتمال مش محسوب لحد ما يتصلح.', 'error');
    } else {
      showMessage('مفيش يوم ناقص بعد اليوم ده لحد النهاردة ✓', 'ok');
    }
  });

  $('oldestMissingBtn').addEventListener('click', () => {
    // لوحة فارغة بعد رفض أول رد أعلنت «السجل مكتمل ✓» (مراجعة 22:26
    // منفذة): صفر مشاركين اكتمال فراغي لا نجاح، في كل زر تنقّل.
    if (!state.participants.length) {
      showMessage('اللوحة فارغة أصلًا — مفيش مشاركين، فالاكتمال مش محسوب.', 'error');
      return;
    }
    const oldest = findOldestMissing();
    if (oldest) {
      selectDate(oldest, true);
      showMessage('البدء من أقدم ناقص ؟: ' + formatDate(oldest) + ' — سجله وبعدين «اليوم اللي بعده (أقرب ناقص)» يكمل معاك.', '');
    } else if (state.isolatedCount) {
      showMessage('فيه ' + state.isolatedCount + ' مشارك معزول لتعارض هوية — الاكتمال مش محسوب لحد ما يتصلح.', 'error');
    } else {
      showMessage('مفيش أي يوم ناقص لحد النهاردة — السجل مكتمل ✓', 'ok');
    }
  });

  const onPeriodChange = () => {
    // مسح الحقل للكتابة من جديد كان بيحفظ صفرًا فورًا (مراجعة 11:56)
    const keep = (id, prev, max) => {
      // أرقام عربية مشرقية (١٤) تتطبع قبل التحويل بدل رفض صامت (مراجعة 14:56)
      const v = $(id).value.trim()
        .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660)
        .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0);
      // إدخال غير رقمي (14a/abc/1e2) يبقي القيمة السابقة ولا يتحول لصفر
      // محفوظ صامتًا (مراجعة 15:26)؛ الصفر الصريح وحده صفر.
      if (v === '' || !/^[0-9]+$/.test(v)) {
        showMessage('المدة لازم رقم صحيح — فضلت على ' + prev + ' يوم.', 'error');
        return prev;
      }
      if (Number(v) > max) {
        showMessage('أقصى مدة هنا ' + max + ' يوم — اتطبق الحد الأقصى.', 'error');
      }
      return clamp(Number(v), 0, max);
    };
    state.period = {
      before: keep('periodBefore', state.period.before, 730),
      after: keep('periodAfter', state.period.after, 90),
    };
    try { localStorage.setItem(PERIOD_KEY, JSON.stringify(state.period)); } catch (e) { showMessage('الاختيار اتطبق دلوقتي بس ما اتحفظش على الجهاز.', 'error'); }
    renderTable();
  };
  $('periodBefore').addEventListener('change', onPeriodChange);
  $('periodAfter').addEventListener('change', onPeriodChange);

  $('showAllBtn').addEventListener('click', () => {
    state.showAll = !state.showAll;
    try { localStorage.setItem(SHOW_ALL_KEY, state.showAll ? '1' : '0'); } catch (e) { showMessage('الاختيار اتطبق دلوقتي بس ما اتحفظش على الجهاز.', 'error'); }
    renderTable();
  });


  /* المظهر: غامق افتراضيًا، والاختيار بيتحفظ على الجهاز */
  const savedTheme = (() => { try { return localStorage.getItem('fajr-theme'); } catch (e) { return null; } })();
  document.documentElement.dataset.theme = savedTheme === 'light' ? 'light' : 'dark'; // قيمة غريبة كانت تعرض الفاتح ضد الاتفاق (مراجعة 20:56)
  const themeBtn = $('themeBtn');
  const paintThemeBtn = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.textContent = dark ? '☀ فاتح' : '🌙 غامق';
    themeBtn.setAttribute('aria-pressed', String(dark)); // النص يسمّي الهدف لا الحالة (مراجعة 04:56)
    // شريط حالة PWA يتبع الثيم: كان ثابتًا غامقًا حتى في الفاتح (مراجعة 04:26)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#14161a' : '#f6f1e7');
  };
  paintThemeBtn();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('fajr-theme', next); } catch (e) { showMessage('الاختيار اتطبق دلوقتي بس ما اتحفظش على الجهاز.', 'error'); }
    paintThemeBtn();
  });
  $('refreshBtn').addEventListener('click', () => refresh(true));
  // تبويب تجريبي آخر كتب: إعادة تحميل بدل حفظ لقطة قديمة تدهسه
  // (تدريب 07:26 منفذ).
  window.addEventListener('storage', (e) => {
    // مسح كلي من تبويب آخر ييجي key:null فكان يسقط صامتًا وتبقى قيم
    // قديمة تُحيا بأي حفظ (مراجعة 08:26): إعادة قراءة الكل.
    if (e.key === null) {
      document.documentElement.dataset.theme = 'dark'; paintThemeBtn();
      state.period = loadPeriod(); state.showAll = false;
      if (state.mode === 'demo' && !state.demoUnsaved && applyDemoBoard()) renderAll(); else renderAll(); // مسار storage لوث مرساة الخادم (مراجعة 03:26) // المسح الكلي يطفي واجهة المشرف كمان لا الجدول بس (مراجعة 15:56)
      return;
    }
    // تفضيلات تبويب آخر (ثيم/فترة/عرض الكل) كانت تُقرأ عند التحميل بس
    // فالتبويب المفتوح يدهسها بضغطة من حالته القديمة (تدريب 07:56 منفذ).
    if (e.key === 'fajr-theme') {
      document.documentElement.dataset.theme = e.newValue === 'light' ? 'light' : 'dark';
      paintThemeBtn();
      return;
    }
    // دخول/خروج مشرف في تبويب آخر كان لا يظهر هنا فتبقى حالة صلاحية
    // معروضة كاذبة في الاتجاهين (مراجعة 15:56).
    if (e.key === ADMIN_KEY || e.key === DEMO_ADMIN_KEY) { renderAll(); return; }
    if (e.key === PERIOD_KEY) { state.period = loadPeriod(); renderTable(); return; }
    if (e.key === SHOW_ALL_KEY) { state.showAll = e.newValue === '1'; renderTable(); return; }
    if (e.key === DEMO_KEY && state.mode === 'demo') {
      // غير المحفوظ كان يُدهس صامتًا وبلا إعادة رسم فالأزرار تبنى من
      // حالة لا يراها المستخدم (مراجعة 07:56): احفظ أولًا أو ابقَ معلنًا.
      if (state.demoUnsaved && !saveDemoData()) {
        showMessage('تبويب تاني غيّر البيانات التجريبية، وعندك تسجيل هنا ما اتحفظش — فضلنا على نسختك عشان ما يضيعش.', 'error');
        return;
      }
      state.demoUnsaved = false;
      if (applyDemoBoard()) renderAll();
    }
  });

  $('resetDemoBtn').addEventListener('click', () => {
    // مسح فوري بلا تأكيد ضيّع التجريبي والحجر بنقرة غلط (مراجعة 20:56)
    if (!window.confirm('هيتمسح التسجيل التجريبي المحفوظ على الجهاز ونسخ الحجر ويرجع لأوله. أكمل؟')) {
      showMessage('إعادة تعيين التجريبي اتلغت، وبياناتك التجريبية زي ما هي.', 'error');
      return;
    }
    state.refreshSeq += 1; // رد رجوع API جارٍ كان يدهس إعادة تعيين أحدث (مراجعة 06:26)
    // نجاح إعادة التعيين يتحقق بقراءة راجعة: فشل المسح مع نجاح القراءة
    // كان يعرض «رجعنا لأولها» والبيانات القديمة لسه معروضة (مراجعة 21:26).
    let cleared = false;
    try { localStorage.removeItem(DEMO_KEY); localStorage.removeItem(DEMO_KEY + '-quarantine'); localStorage.removeItem(DEMO_KEY + '-quarantine-2'); cleared = localStorage.getItem(DEMO_KEY) === null && localStorage.getItem(DEMO_KEY + '-quarantine') === null && localStorage.getItem(DEMO_KEY + '-quarantine-2') === null; } catch (e) { /* يظهر تحت */ } // إعادة تعيين تركت الحجر فبقي المحذوف (مراجعة 19:56)
    enterDemo(state.modeReason);
    state.demoUnsaved = false; // علم تسجيل محذوف بإعادة التعيين كان يكذب التحديث التالي (مراجعة 15:26)
    renderAll();
    showMessage(cleared
      ? 'رجعنا البيانات التجريبية لأولها: سلاسل 18 و16 و16 بتواريخ نسبية حول النهاردة.'
      : 'ما قدرناش نمسح البيانات التجريبية القديمة من الجهاز، فالمعروض قد يكون القديم نفسه.',
    cleared ? 'ok' : 'error');
  });

  /* دخول/خروج المشرف */
  const dialog = $('adminDialog');
  let dialogMode = null;
  const adminDialogNote = () => state.mode === 'demo'
    ? 'إحنا في الوضع التجريبي المحلي: أي توكن هيفتح التسجيل المحلي بس ومش هيتبعت لأي خادم. التوكن بيتخزن على جهازك عشان ما تدخلوش كل مرة.'
    : 'حط توكن المشرف. التوكن بييجي من رابط البوت الخاص أو من المالك نفسه، مش كلمة مرور Telegram، والمشاهد مش محتاجه أصلًا. التوكن بيتخزن على جهازك عشان ما تدخلوش كل مرة، وبيتبعت للـAPI بتاع المشروع بس: مع جلب اللوحة لتشخيص صحته ومع طلبات التسجيل.';
  $('adminBtn').addEventListener('click', () => {
    // حوار أثناء التحميل الأول كان يعلن نجاحًا ثم يختفي في التجريبي
    // لاختلاف مفتاح التوكن (مراجعة 02:26): الدخول بعد حسم الوضع.
    if (state.mode === 'loading') { showMessage('استنى ثواني لحد ما اللوحة تتحمّل وبعدين ادخل كمشرف.', 'error'); return; }
    if (isAdmin()) {
      // حذف متسلسل في try واحد رمى أوله فبقي باقي التوكنات مع إعلان
      // خروج كاذب (مراجعة 18:26 منفذة): try مستقل لكل مخزن وقراءة
      // راجعة، والفشل الجزئي يُعلن فشلًا لا نجاحًا.
      let logoutOk = true;
      for (const [store, key] of [[localStorage, ADMIN_KEY], [sessionStorage, ADMIN_KEY], [localStorage, DEMO_ADMIN_KEY]]) {
        try { store.removeItem(key); if (store.getItem(key) !== null) logoutOk = false; }
        catch (e) { logoutOk = false; }
      }
      if (state.modeReason.includes('بتوكن المشرف')) state.modeReason = '⚠ رابط المشاهدة مكسور (viewToken مرفوض) — المشاهدون شايفين التجريبي لحد ما config.js يتحدث. ';
      renderAll();
      showMessage(logoutOk
        ? 'خرجت من وضع المشرف — رجعنا لوضع المشاهدة.'
        : 'الخروج ما كملش: توكن المشرف لسه محفوظ على الجهاز ده — امسح بيانات الموقع من المتصفح.', logoutOk ? '' : 'error');
      return;
    }
    dialogMode = state.mode;
    $('adminDialogError').hidden = true;
    $('adminDialogNote').textContent = adminDialogNote();
    $('adminTokenInput').value = '';
    resetTokenVisibility();
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    $('adminTokenInput').focus();
  });
  // إظهار اختياري للتوكن الطويل الملصوق (بحث 01:56، GOV.UK/NIST):
  // يبدّل النوع فقط ويعود مخفيًا عند الفتح والإغلاق والإرسال.
  const resetTokenVisibility = () => { $('adminTokenInput').type = 'password'; $('adminTokenToggle').textContent = 'إظهار التوكن'; };
  $('adminTokenToggle').addEventListener('click', () => {
    const input = $('adminTokenInput');
    input.type = input.type === 'password' ? 'text' : 'password';
    $('adminTokenToggle').textContent = input.type === 'password' ? 'إظهار التوكن' : 'إخفاء التوكن';
    input.focus();
  });
  $('adminCancelBtn').addEventListener('click', () => dialog.close());
  // قيمة حقل التوكن بقيت في DOM بعد الإلغاء/Esc (مراجعة 11:56):
  // الإفراغ عند الإغلاق يغطي نجاح/إلغاء/Esc معًا.
  dialog.addEventListener('close', () => { $('adminTokenInput').value = ''; resetTokenVisibility(); });
  $('adminForm').addEventListener('submit', (e) => {
    e.preventDefault();
    // الوضع اتغير والحوار مفتوح (تجريبي بقى API): الوعد اللي اتقرا عند
    // الفتح ما عادش ساري، فالنص يتحدث والتأكيد يتعاد قبل الحفظ (مراجعة 21:56)
    if (dialogMode !== state.mode) {
      dialogMode = state.mode;
      $('adminDialogNote').textContent = adminDialogNote();
      // رسالة الصفحة خلف الحوار المودال لا تُرى (مراجعة 10:26): الخطأ
      // داخل الحوار نفسه في كل فروعه.
      $('adminDialogError').textContent = 'الوضع اتغير أثناء فتح الحوار — اقرا النص الجديد ودوس دخول تاني للتأكيد.';
      $('adminDialogError').hidden = false;
      return;
    }
    resetTokenVisibility();
    const token = $('adminTokenInput').value.trim();
    // توكن ملفوف بسطر/مسافة داخلية كان يتحفظ ويفشل بصورة مضللة (مراجعة 15:56)
    // هيدر Authorization لازم ASCII: توكن عربي/إيموجي يتخزن ثم كل تسجيل
    // يقع قبل الخادم بلا 401 يمسحه (تدريب+مراجعة 16:56)
    if (!token || /[^\x21-\x7E]/.test(token)) { $('adminDialogError').textContent = 'التوكن لازم يكون حروفًا وأرقامًا إنجليزية ورموزًا بس، من غير مسافات أو عربي — انسخه من جديد.'; $('adminDialogError').hidden = false; return; }
    // فشل الحفظ كان يُبتلع والرسالة تعلن التفعيل كذبًا (مراجعة 17:26، قاعدة 31)
    const tokenKey = state.mode === 'demo' ? DEMO_ADMIN_KEY : ADMIN_KEY;
    // القراءة الراجعة برّه try كانت ترمي في بيئة تخزين محظور بلا رسالة
    // (مراجعة 16:56): الحفظ والقراءة في نفس المحاولة.
    let savedToken = null;
    try { localStorage.setItem(tokenKey, token); savedToken = localStorage.getItem(tokenKey); } catch (err) { /* يتحقق تحت */ }
    if (savedToken !== token) { $('adminDialogError').textContent = 'التوكن ما اتحفظش على الجهاز (التخزين محظور أو ممتلئ) — وضع المشرف مش مفعّل.'; $('adminDialogError').hidden = false; return; }
    dialog.close();
    renderAll();
    showMessage(
      state.mode === 'demo'
        ? 'وضع المشرف التجريبي مفعّل — التسجيل هيتحفظ محليًا بس.'
        : 'اتحفظ توكن المشرف — بنتأكد منه من الخادم دلوقتي.',
      'ok'
    );
    // نجاح أخضر بلا تحقق: توكن غلط ظهر بعد دقيقة استطلاع (مراجعة
    // 07:26): جلب فوري يجيب adminTokenValid فيظهر التحذير حالًا.
    if (state.mode !== 'demo') void refresh();
  });
}

/* ================= التحديث والبدء ================= */

async function refresh(manual) {
  if (state.mode === 'demo' && state.apiBase && (state.viewToken || apiAdminToken())) {
    const seq = ++state.refreshSeq;
    // فشل API لحظي عند الفتح كان بيعلّق الجلسة في التجريبي للأبد:
    // التحديث اليدوي والدوري لازم يجربا المصدر الحقيقي الأول (تدريب 11:56)
    try {
      const { board, reason } = await fetchBoardData();
      if (seq !== state.refreshSeq) return; // رد أقدم متأخر لا يدهس أحدث
      // حفظ التجريبي بعد applyBoard كان يكتب لقطة الخادم الحقيقية في
      // DEMO_KEY ويخفي التحذير (مراجعة+تدريب 00:26): الحفظ قبل التطبيق
      // فعلًا، والحالة لسه تجريبية وقت القرار والتنفيذ.
      let demoUnsavedWarning = '';
      if (state.demoUnsaved) {
        if (saveDemoData()) state.demoUnsaved = false;
        else { demoUnsavedWarning = ' تنبيه: كان فيه تسجيل تجريبي في الذاكرة بس ما اتحفظش محليًا واختفى برجوع البيانات الحقيقية.'; } // العلم يفضل لحد نجاح applyBoard فلا يضيع لو رُفضت اللوحة (مراجعة 09:56)
      }
      // إعلان الرجوع قبل فحص تطبيق اللوحة كان نجاحًا كاذبًا لو رُفضت
      // كقديمة (مراجعة 14:56): الوضع والرسالة بعد التطبيق الفعلي بس.
      if (!applyBoard(board, true)) {
        renderAll();
        // سبب الرفض كان يُسمّى «أقدم» دائمًا ولو مستقبلي/غائب فيوجّه
        // لعلاج وهمي (مراجعة 06:26 منفذة): التسمية من staleReason.
        showMessage(state.staleReason === 'future'
          ? 'تاريخ الخادم أبعد من ساعة جهازك بيومين — غالبًا ساعة الجهاز متأخرة، فما طبّقناش الرد ولسه في التجريبي.'
          : state.staleReason === 'missing'
            ? 'رد الخادم بلا تاريخ خادم صالح، فما طبّقناهوش ولسه في التجريبي.'
            : 'الخادم رد ببيانات أقدم من آخر تاريخ معروف، فما طبّقناهاش ولسه في التجريبي.', 'error');
        return;
      }
      if (demoUnsavedWarning) state.demoUnsaved = false; // الاستهلاك بعد التطبيق الفعلي بس
      const demoAdminDropped = isAdmin() && !apiAdminToken(); // مشرف التجريبي كان يسقط صامتًا عند رجوع API (تدريب 21:56)
      state.modeReason = reason;
      state.mode = 'api';
      renderAll();
      showMessage('رجع الاتصال بالخادم ✓ دي البيانات الحقيقية دلوقتي.' + demoUnsavedWarning + (demoAdminDropped ? ' وضع المشرف التجريبي انتهى — ادخل بتوكن المشرف الحقيقي للتسجيل.' : ''), 'ok');
      return;
    } catch (err) { /* لسه واقع: نكمل تجريبي تحت */ }
  }
  if (state.mode === 'demo') {
    // تسجيل تجريبي ما اتحفظش (تخزين ممتلئ) كان يختفي عند تحديث الرجوع
    // والرسالة القديمة باقية كأنه موجود (مراجعة 12:56 منفذة): إعادة
    // محاولة الحفظ أولًا، ولو لسه فاشل الحالة في الذاكرة لا تُدهس.
    if (state.demoUnsaved) {
      if (saveDemoData()) { state.demoUnsaved = false; }
      else {
        if (manual) showMessage('لسه فيه تسجيل تجريبي في ذاكرة الصفحة بس ما اتحفظش — ما حدّثناش البيانات عشان ما يضيعش. فضّي مساحة تخزين وحاول تاني.', 'error');
        return;
      }
    }
    const wasToday = state.today;
    state.today = todayLocalKey();
    // تحديث تجريبي واحد كان يلوّث مرساة تاريخ الخادم بتاريخ جهاز متقدم
    // فيُرفض رجوع API (تدريب 00:26): نفس عزل enterDemo لكل مستدعٍ.
    const savedServerDate = state.lastServerDate;
    state.lastServerDate = null;
    applyBoard(loadDemoData(), true);
    state.lastServerDate = savedServerDate;
    state.staleServerDate = false;
    if (state.selected === wasToday && state.today !== wasToday) state.selected = state.today;
    renderAll();
    if (manual) showMessage('اتحدثت البيانات التجريبية المحلية.', 'ok');
    return;
  }
  if (state.mode !== 'api') return;
  if (state.busy) {
    // حجز رقم التسلسل قبل الخروج كان يبطل جلبًا جاريًا صامتًا (تدريب 21:26)
    state.pendingRefresh = true;
    state.pendingRefreshManual = state.pendingRefreshManual || manual;
    if (manual) showMessage('فيه حفظ جارٍ دلوقتي — التحديث هيحصل بعده تلقائيًا.', '');
    return;
  }
  const seq = ++state.refreshSeq;
  state.refreshInFlight += 1;
  try {
    const wasToday = state.today;
    const { board, reason } = await fetchBoardData();
    if (seq !== state.refreshSeq) return;
    state.modeReason = reason;
    state.pollFailures = 0;
    applyBoard(board, true);
    if (state.selected === wasToday && state.today !== wasToday) state.selected = state.today;
    renderAll();
    if (state.staleServerDate) showMessage(state.staleReason === 'future'
      ? 'وصل رد لوحة بتاريخ مستقبلي بعيد عن تاريخ جهازك — رفضناه كله وفضلنا على آخر نسخة، راجع ساعة الجهاز.'
      : state.staleReason === 'missing'
        ? 'وصل رد لوحة من غير تاريخ خادم صالح — رفضناه كله وفضلنا على آخر نسخة، راجع الشبكة/الوسيط.'
        : 'وصل رد لوحة بتاريخ أقدم من آخر تاريخ شفناه — رفضناه كله وفضلنا على النهاردة الحالي، راجع الشبكة/الوسيط.', 'error');
    else if (manual) showMessage('اتجابت أحدث نسخة من الخادم ✓', 'ok');
  } catch (err) {
    if (seq !== state.refreshSeq) return; // فشل قديم لا يدهس نجاح أحدث (مراجعة 22:56)
    /* تحديث فاشل في النص: بنفضل على آخر بيانات حقيقية بدل ما نقلب تجريبي فجأة */
    state.pollFailures += 1; // صمت الاستطلاع عبر منتصف الليل علّق «النهاردة» امبارح (تدريب 12:56)
    if (manual) showMessage('التحديث فشل (' + err.message + ') — لسه عارضين آخر نسخة وصلت من الخادم.', 'error');
    else if (state.pollFailures >= 2 || todayLocalKey() !== state.today) {
      if (state.pollFailures === 2 || todayLocalKey() !== state.today) renderAll(); else renderHeader(); // عدد الفشل في البانر يتجمد عند 2 (مراجعة 13:26)
      showMessage('الاتصال بالخادم واقف (' + err.message + ') — المعروض آخر نسخة وصلت' + (todayLocalKey() !== state.today ? ' وتاريخ جهازك عدّى «النهاردة» المعروض، ما تسجّلش لحد ما يرجع' : '') + '.', 'error');
    }
  } finally {
    state.refreshInFlight -= 1;
  }
}

// فاصل الاستطلاع: دقيقة افتراضيًا، وخمس مع Save-Data أو 2g؛ غياب
// الواجهة (Safari/Firefox) يبقي السلوك الحالي حرفيًا (بحث 22:26).
function pollIntervalMs(connection) {
  if (connection && (connection.saveData === true
      || connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g')) return 300000;
  return 60000;
}

async function init() {
  let adminLinkError = '';
  /* دخول المشرف من رابط البوت الخاص: #admin=TOKEN يتحفظ في الجلسة ويتمسح من الرابط */
  try {
    const m = location.hash.match(/(?:^#|[#&;])admin=([^&#;\s]+)/); // ; و# فواصل لا جزء من توكن مرمّز (مراجعة 22:26)
    if (m) {
      // البوت بيرمّز التوكن encodeURIComponent: توكن base64 فيه +/= كان
      // بيتقطع عند أول حرف بره [A-Za-z0-9_-] ويتخزن ناقصًا (تدريب 04:56)
      let token = m[1];
      try { token = decodeURIComponent(token); } catch (e) { /* توكن خام قديم */ }
      // تنظيف الرابط قبل الحفظ: تخزين يرمي كان يسيب التوكن في العنوان
      // والسجل والمشرف غير مفعّل صامتًا (مراجعة 01:56).
      const clean = new URL(location.href);
      // نفس تنظيف فرع view وحده: VIEW و;view كانتا تفضلان في العنوان
      // والسجل عند اجتماعهما مع رابط مشرف (مراجعة 02:26).
      clean.search = clean.search.replace(/;(?:view|admin)(?:=[^&]*)?/gi, ''); // الخام أولًا: حذف searchParams يرمّز ;admin= داخل قيمة أخرى فلا يطابقها التنظيف بعده (مراجعة 09:56)
      for (const key of [...clean.searchParams.keys()]) {
        if (key.toLowerCase() === 'view' || key.toLowerCase() === 'admin') clean.searchParams.delete(key);
      }
      clean.hash = '';
      // رفض replaceState (iframe مقيد) كان يبتلع التوكن كله صامتًا
      // ويتركه في العنوان (مراجعة 08:26): التنظيف أفضل جهد، والحفظ
      // والتنبيه يكملان رغم فشله.
      try { history.replaceState(null, '', clean.pathname + clean.search); }
      catch (e) { adminLinkError = 'ما قدرناش نمسح توكن المشرف من عنوان الصفحة — امسح جزء #admin= من الرابط يدويًا وما تشاركش الرابط ده.'; }
      if (/^[\x21-\x7E]+$/.test(token)) {
        // رابط قديم بتوكن ملغي دهس توكنًا مدوَّرًا صالحًا مخزّنًا بلا
        // تحقق فقفل المشرف برّه (تدريب 20:26 منفذ): اعتماد وارد لا
        // يستبدل قائمًا مختلفًا صامتًا — الخروج الصريح أولًا.
        const stored = apiAdminToken();
        if (stored && stored !== token) {
          adminLinkError = (adminLinkError ? adminLinkError + ' ' : '') + '⚠ رابط المشرف ده فيه توكن مختلف عن المحفوظ في المتصفح فما استبدلناش المحفوظ — لو قصدك تدوير التوكن اخرج من وضع المشرف الأول وبعدين افتح الرابط تاني.';
        } else {
          try { localStorage.setItem(ADMIN_KEY, token); }
          catch (e) { adminLinkError = (adminLinkError ? adminLinkError + ' ' : '') + 'ما قدرناش نحفظ توكن المشرف في المتصفح (التخزين ممتلئ أو محظور) فما اتفعّلش — حرّر مساحة أو اسمح بالتخزين واطلب رابطًا جديدًا.'; }
        }
      } else adminLinkError = (adminLinkError ? adminLinkError + ' ' : '') + 'رابط المشرف فيه توكن بصيغة مرفوضة (مسافة أو عربي) فما اتفعّلش — اطلب رابطًا جديدًا أو غيّر التوكن.'; // رفض صامت كان يمسح الرابط بلا سبب (مراجعة 17:26)
    } else if (/[?;&][^?;&=]*admin[^?;&=]*(?:=|&|;|$)/i.test(location.search) || /(?:^#|[#&;])[^#&;=]*admin[^#&;=]*(?:=|&|;|$)/i.test(location.hash) /* adminx/xadmin حملا توكنًا بلا تنظيف ولا تحذير (تدريب 01:26) */
      || /(?:^#|[?;&=])(?:%61dmin|a%64min|ad%6din|adm%69n|admi%6e)(?:=|%3d|&|;|$)/i.test(location.search + location.hash) || /(?:^#|[#&;=])admin%3d/i.test(location.hash)) { // مفتاح مرمّز percent في أول الـfragment أو بـ%3d بقى في العنوان بلا تنظيف (مراجعة 11:26)
      // توكن مشرف في ?admin= (تحويل مشاركة/نسخ خاطئ) كان يبقى في العنوان
      // والسجل بلا استهلاك ولا تحذير، وقد سافر لخادم الاستضافة بخلاف
      // #admin= (تدريب 14:26 منفذ): نظّف ولا تستهلك وحذّر بالتدوير.
      const clean = new URL(location.href);
      clean.search = clean.search.replace(/;[^;&=]*admin[^;&=]*(?:=[^&]*)?/gi, '').replace(/;view(?:=[^&]*)?/gi, ''); // الخام أولًا قبل إعادة تسلسل searchParams (مراجعة 09:56)
      for (const key of [...clean.searchParams.keys()]) {
        if (key.toLowerCase().includes('admin') || key.toLowerCase() === 'view') clean.searchParams.delete(key);
      }
      // صيغ #ADMIN= و#foo=admin= و#view= المرافق كانت تفضل في العنوان
      // (مراجعة 15:26): تنظيف كل مقطع يحمل admin/view بلا استهلاك.
      clean.hash = clean.hash.replace(/(^#|[#&;])[^#&;]*(?:admin|view|%61dmin|a%64min|ad%6din|adm%69n|admi%6e|%76iew|v%69ew|vi%65w|vie%77)(?:=|%3d)[^&;]*/gi, (m, p) => (p === '#' ? '#' : ''))
        .replace(/^#&+/, '#').replace(/^#$/, ''); // مفتاح مرمّز بأي موضع كان يفلت (مراجعة 22:26)
      let cleaned = true;
      try { history.replaceState(null, '', clean.pathname + clean.search + clean.hash); }
      catch (e) { cleaned = false; }
      // ادعاء المسح عند فشل replaceState كذب يبقي التوكن في العنوان
      // والسجل (مراجعة 23:26): الرسالة شرطية بنجاح التنظيف فعلًا.
      adminLinkError = '⚠ توكن المشرف وصل في رابط بصيغة غير قياسية (?admin= أو #ADMIN=) فما اتفعّلش و' + (cleaned ? 'مسحناه من العنوان' : 'ما قدرناش نمسحه من العنوان — امسحه يدويًا وما تشاركش الرابط ده') + ' — صيغة Query قد تتسجل عند الاستضافة، فلو التوكن حقيقي ومشارك دوّره، واستخدم رابط #admin= من البوت.';
    } else if (/[?;&]view(?:=|&|;|$)/i.test(location.search) || /(?:^#|[#&;=])view(?:=|%3d|&|;|$)/i.test(location.hash) || /(?:^#|[#&;=])(?:%76iew|v%69ew|vi%65w|vie%77)(?:=|%3d|&|;|$)/i.test(location.hash)) { // view مرمّزة في أول الـfragment بلا تنظيف (مراجعة 11:26)
      // ?view=TOKEN بلا رابط مشرف كان يفضل في العنوان والسجل رغم إن
      // الواجهة لا تستهلكه أصلًا (مراجعة 20:26)، وصيغ VIEW/view بلا قيمة
      // أو بعد ; كانت تفلت (مراجعة 20:56).
      const clean = new URL(location.href);
      clean.search = clean.search.replace(/;(?:admin|view)(?:=[^&]*)?/gi, ''); // الخام أولًا، و;admin= المضمّن يتنظف كمان (مراجعة 09:56)
      for (const key of [...clean.searchParams.keys()]) {
        if (key.toLowerCase() === 'view') clean.searchParams.delete(key);
      }
      // #view=TOKEN في الـfragment كان يفضل في العنوان والسجل (مراجعة 22:26)
      // #foo=view=TOKEN كان يفلت لأن view بعد = (مراجعة 22:56)
      clean.hash = clean.hash.replace(/(^#|[#&;])[^#&;]*(?:view|%76iew|v%69ew|vi%65w|vie%77)(?:=|%3d)[^&;]*/gi, (m, p) => (p === '#' ? '#' : ''))
        .replace(/^#&+/, '#').replace(/^#$/, '');
      try { history.replaceState(null, '', clean.pathname + clean.search + clean.hash); }
      catch (e) { adminLinkError = 'ما قدرناش نمسح رابط المشاهدة من عنوان الصفحة — امسحه من الرابط يدويًا وما تشاركش الرابط ده.'; }
    }
  } catch (e) { /* تجاهل */ }
  wireEvents();
  registerServiceWorker();

  const config = (typeof window !== 'undefined' && window.FAJR_CONFIG) || null;
  const rawApiBase = config && typeof config.apiBase === 'string' ? config.apiBase.replace(/\/+$/, '') : '';
  // fragment/query/userinfo في apiBase كان يكسر لصق المسار صامتًا ويبدو
  // عطل API (مراجعة 20:56): تحقق صريح برسالة تسمي الإعداد.
  let apiBase = rawApiBase;
  let apiBaseError = '';
  if (rawApiBase) {
    try {
      const u = new URL(rawApiBase);
      // ?/# فارغة search/hash فاضيين في URL وتكسر لصق المسار (مراجعة 20:56)
      if (/\\/.test(rawApiBase)) apiBaseError = 'إعداد apiBase غلط: فيه شرطة خلفية — استخدم / في config.js.'; // شرطة خلفية عدّت URL وكسرت لصق المسار (مراجعة 18:56)
      else if (/\s/.test(rawApiBase)) apiBaseError = 'إعداد apiBase غلط: فيه مسافة — شيلها من config.js.'; // مسافة أخيرة عدّت URL وكسرت لصق المسار (مراجعة 06:26)
      else if (u.search || u.hash || /[?#]/.test(rawApiBase) || u.username || u.password) apiBaseError = 'إعداد apiBase غلط: فيه query أو fragment أو بيانات دخول — شيلهم من config.js.';
      else if (u.pathname !== '/') apiBaseError = 'إعداد apiBase غلط: فيه مسار بعد اسم المضيف والـworker يقبل الجذر فقط — شيل المسار من config.js.';
      else if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'))) apiBaseError = 'إعداد apiBase غلط: لازم https (أو http على localhost للتطوير).'; // ftp/ws على localhost كانا يعدّيان (مراجعة 18:56)
    } catch (e) { apiBaseError = 'إعداد apiBase غلط: مش رابط صالح في config.js.'; }
    if (apiBaseError) apiBase = '';
  }
  const viewToken = config && typeof config.viewToken === 'string' ? config.viewToken : '';
  // viewToken ببياض/surrogate في config محلي كان يبان عطل API عام
  // (مراجعة 20:26 منفذة): نفس تسمية إعداد apiBase قبل أي جلب.
  const viewTokenError = viewToken && (/\s/.test(viewToken)
    || (typeof viewToken.isWellFormed === 'function' && !viewToken.isWellFormed()))
    ? 'إعداد viewToken غلط: فيه مسافة أو حرف تالف — صحّحه في config.js.' : '';

  if (!apiBase || !viewToken || viewTokenError) {
    // apiBase صالح رُمي مع viewToken فاسد فلا رجوع أبدًا رغم توكن
    // مشرف محفوظ (مراجعة 06:56): الصالح يُحفظ والفاسد وحده يسقط.
    if (apiBase) { state.apiBase = apiBase; state.viewToken = viewTokenError ? '' : viewToken; }
    enterDemo(apiBaseError || viewTokenError || (config
      ? 'ملف config.js موجود بس ناقص apiBase أو viewToken، فشغالين تجريبي.'
      : 'ملف config.js مش موجود، فشغالين تجريبي.'));
    renderAll();
  } else {
    state.apiBase = apiBase;
    state.viewToken = viewToken;
    try {
      const { board, reason } = await fetchBoardData();
      state.modeReason = reason;
      state.mode = 'api';
      // رفض أول تحميل كان يُبتلع: لوحة فارغة تدّعي «متصل بالخادم»
      // (مراجعة+تدريب 16:56 منفذان): الرفض يُعلن باتجاهه والبانر يسمّيه.
      if (!applyBoard(board, false)) {
        state.modeReason = state.staleReason === 'future'
          ? '⚠ رد الخادم اترفض لأن تاريخه مستقبلي بعيد عن تاريخ جهازك (راجع ساعة الجهاز) — اللوحة فاضية لحد ما يتظبط. '
          : state.staleReason === 'missing'
            ? '⚠ رد الخادم اترفض لأنه من غير تاريخ خادم صالح — اللوحة فاضية لحد ما يوصل رد سليم. '
            : '⚠ رد الخادم اترفض لأنه أقدم من آخر تاريخ معروف — اللوحة فاضية لحد ما يوصل رد أحدث. ';
      }
      renderAll();
      if (state.staleServerDate) showMessage(state.modeReason.trim(), 'error');
    } catch (err) {
      enterDemo('تعذر الاتصال بالـAPI (' + err.message + ')، فشغالين تجريبي لحد ما يرجع.');
      renderAll();
      showMessage('الـAPI ما ردش — إنت شايف الوضع التجريبي المحلي دلوقتي، مش بيانات الخادم.', 'error');
    }
  }

  if (adminLinkError) showMessage(adminLinkError, 'error');
  /* النهاردة بيتنقل بالتاريخ، وبيانات الخادم بتتحدث كل دقيقة — وإشارة
     توفير بيانات صريحة أو شبكة 2g تبطّئ الاستطلاع لخمس دقائق احترامًا
     لتفضيل المستخدم، واليدوي فوري دايمًا (بحث 22:26، مهمة 50) */
  const schedulePoll = () => {
    setTimeout(() => {
      if (document.visibilityState !== 'visible') { schedulePoll(); return; }
      if (state.mode === 'api') refresh(false);
      else if (state.apiBase || todayLocalKey() !== state.today) refresh(false);
      schedulePoll();
    }, pollIntervalMs(typeof navigator !== 'undefined' ? navigator.connection : undefined));
  };
  schedulePoll();
  if (typeof navigator !== 'undefined' && navigator.connection
      && typeof navigator.connection.addEventListener === 'function') {
    navigator.connection.addEventListener('change', () => { /* الفاصل الجاي يقرأ الإشارة الجديدة */ });
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1' && location.hostname !== '[::1]') return;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }) // فحص تحديث SW من كاش HTTP أخّر الإصلاح (تدريب 14:56)
    .catch(() => {
    /* من غير Service Worker اللوحة شغالة عادي، بس من غير كاش أوفلاين */
  });
}

// استعادة bfcache: لقطة ذاكرة قديمة بأزرار مشرف وبيانات مجمّدة ترجع
// بزر الرجوع بعد خروج من تبويب تاني (بحث 04:56): إعادة رسم من حالة
// التخزين الحالية + تحديث فوري، لا انتظار مؤقّت الدقيقة.
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  renderAll();
  refresh(false);
});
// رجوع عادي من تبويب/تطبيق نايم عبر منتصف الليل ما كانش بيحدّث،
// فتسجيل سريع يكتب على امبارح (تدريب 11:56 منفذ): الرجوع حدث تحديث.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh(false);
});
window.addEventListener('focus', () => refresh(false));
window.addEventListener('online', () => refresh(false));
document.addEventListener('DOMContentLoaded', init);
