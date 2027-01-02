// بوت Telegram الخاص بلوحة «مبادرة رجال الفجر» + طبقة قراءة/كتابة البيانات
// المشتركة مع الـ API (index.js بيستورد getBoardData/recordStatus من هنا عشان
// يفضل مصدر بيانات واحد D1 للموقع والبوت).
//
// الخصوصية: البوت خاص. المالك معروف من env.OWNER_TELEGRAM_ID، وأي شخص تاني
// لازم يكون مسجلًا في telegram_users ونشطًا، وإلا يترفض برسالة مهذبة.
// الأدوار: owner (كل حاجة + إدارة المستخدمين وإظهار/إخفاء العناصر)،
// admin (يسجّل لو can_edit)، viewer (يشوف بس لو can_view).
// الأسرار كلها من env فقط: BOT_TOKEN و OWNER_TELEGRAM_ID و BOARD_URL.

import { computeStreaks, dayCompleteness, normalizeStatus } from '../../shared/streaks.js';

export const TIME_ZONE = 'Africa/Cairo';

// أول يوم في المبادرة (الاتفاق: الجدول يبدأ 22/12). حد أدنى للتسجيل:
// غلطة سنة (1026 بدل 2026) كانت تسمّم السلاسل والجدول صامتًا (تدريب 15:26).
export const INITIATIVE_START = '2026-12-22';

// سقف مهلة flood-wait المحفوظة: retry_after شاذ من المزوّد لا يقفل
// التذكيرات سنين (مراجعة 18:26). 6 ساعات أطول من أي حظر معتاد وأقصر
// من دورة التذكير اليومية، وقيمة محفوظة أبعد من السقف فساد يُتجاهل.
export const TG_RETRY_CAP_SECONDS = 6 * 3600;

// مهلة نداء Telegram مثبّتة بقيمة مسمّاة قابلة للحقن في اختبار التأخير
// (بحث chaos 17:56): قيمة عارية 10000 بلا اختبار بطء كانت تتغير صامتًا.
export const TG_TIMEOUT_MS = 10000;

// trim في SQLite يزيل المسافة بس، بينما String.trim في JS يزيل كل البياض:
// 'absent\t' غائب في الواجهة ومجهول في SQL فلا يدخل تأكيد «الكل حاضر»
// و'owner\t' يفلت من حراس SQL (مراجعة 21:26 منفذة بـSQLite فعلي):
// مجموعة بياض صريحة واحدة لكل trim في SQL.
// قيمة BLOB من D1 تصل ArrayBuffer وString() تحوّلها '[object
// ArrayBuffer]' فتضيع الصلاحية/الإعداد/المهلة صامتًا (مراجعة 03:26):
// فك UTF-8 صارم واحد، والفشل null معلن لا نص مزوّر.
export const dbText = (v) => {
  if (typeof v === 'string') return v;
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(v); } catch { return null; }
  }
  return null;
};
export const roleOf = (r) => (dbText(r) ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').trim().toLowerCase() // دور بمحرف خفي تخفيض صامت (تدريب 10:26)
  .replace(/^[.!؟?،,؛;:…\-•]+|[.!؟?،,؛;:…\-•]+$/gu, ''); // منقّط
export const SQL_WS = 'char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)'; // مجموعة String.trim كاملة: ناقصها كان يفرّق SQL عن JS في U+2003 وأخواتها (مراجعة 21:56)

// صيغ القيم العامة المكافئة دلاليًا: سر يساوي أيًّا منها ليس سرًّا.
// قائمتان منفصلتان في index/bot انحرفتا وعدّت صيغ (مضيف بحروف كبيرة/
// نقطة أخيرة/مضيف+مسار/مخطط بديل/t.me) في مراجعة 19:26: مصدر واحد
// مشترك لكل الأسطح (مصادقة ويب، توزيع مشرف، ويبهوك، readiness).
// طيّ كل أرقام Nd (لا العربية فقط) مساعد واحد: رقم مالك بالديوناكري/
// البنغالية أفلت حارس السر العام وbase_streak/bool (مراجعة 01:26).
const ND_ZERO = [0x30,0x660,0x6F0,0x7C0,0x966,0x9E6,0xA66,0xAE6,0xB66,0xBE6,0xC66,0xCE6,0xD66,0xDE6,0xE50,0xED0,0xF20,0x1040,0x1090,0x17E0,0x1810,0x1946,0x19D0,0x1A80,0x1A90,0x1B50,0x1BB0,0x1C40,0x1C50,0xA620,0xA8D0,0xA900,0xA9D0,0xA9F0,0xAA50,0xABF0,0xFF10,0x104A0,0x10D30,0x10D40,0x11066,0x110F0,0x11136,0x111D0,0x112F0,0x11450,0x114D0,0x11650,0x116C0,0x116D0,0x116DA,0x11730,0x118E0,0x11950,0x11BF0,0x11C50,0x11D50,0x11DA0,0x11DE0,0x11F50,0x16130,0x16A60,0x16AC0,0x16B50,0x16D70,0x1CCF0,0x1D7CE,0x1D7D8,0x1D7E2,0x1D7EC,0x1D7F6,0x1E140,0x1E2F0,0x1E4F0,0x1E5F1,0x1E950,0x1FBF0]; // كل كتل Nd السبع والسبعين مولّدة من بيانات يونيكود: قائمة 37 فاتها 400/770 محرف (مراجعة 01:56)
export const foldNd = (s) => String(s).replace(/\p{Nd}/gu, (c) => { const cp = c.codePointAt(0); const z = ND_ZERO.find((b) => cp >= b && cp <= b + 9); return z === undefined ? c : String(cp - z); });

export function publicSecretForms(env) {
  const forms = new Set();
  const add = (v) => { if (v) { forms.add(v); forms.add(v.toLowerCase()); } };
  for (const k of ['BOARD_URL', 'ALLOWED_ORIGIN', 'BOT_USERNAME', 'OWNER_TELEGRAM_ID', 'API_BASE', 'DATABASE_ID']) { // مضيف الـworker وdatabase_id منشوران فسر يساويهما عام (مراجعة 21:26)
    const v = String(env?.[k] ?? '').trim();
    if (!v) continue;
    add(v); add(v.replace(/\/+$/, '')); add(v + '/');
    add(v.replace(/^@/, '')); add('@' + v.replace(/^@/, ''));
    try {
      const u = new URL(v);
      add(u.origin); add(u.hostname); add(u.host); add(u.hostname + '.');
      add(u.origin.replace(/^https:/, 'http:')); add(u.origin.replace(/^http:/, 'https:'));
      const path = u.pathname.replace(/\/+$/, '');
      // hostname+path+'/' أفلتت من الحارس وهي أخمن صيغة (مراجعة 20:26)
      if (path) { add(u.hostname + path); add(u.hostname + path + '/'); add(u.host + path); add(u.host + path + '/'); add(u.origin + path); add(u.origin + path + '/'); }
      // مقطع مسار/تسمية مضيف عارية (fajr-board/wewe00220033) منشورة
      // فسر يساويها عام رغم غيابها من الصيغ الكاملة (مراجعة 01:26)
      for (const seg of u.pathname.split('/').filter(Boolean)) { try { add(decodeURIComponent(seg)); } catch { add(seg); } }
      for (const label of u.hostname.split('.')) if (label.length >= 4) add(label);
      // رابط مستودع GitHub مشتق من رابط Pages المنشور سرٌّ عام لا يُحسب
      // (مراجعة 06:26): user.github.io/repo يعني github.com/user/repo.
      const gh = u.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
      const repo = u.pathname.split('/').filter(Boolean)[0];
      if (gh && repo) { for (const f of [`github.com/${gh[1]}/${repo}`, `https://github.com/${gh[1]}/${repo}`, `http://github.com/${gh[1]}/${repo}`, `${gh[1]}/${repo}`]) { add(f); add(f + '/'); } }
    } catch { /* ليست رابطًا */ }
    if (k === 'BOT_USERNAME') {
      const name = v.replace(/^@/, '');
      for (const h of ['t.me', 'telegram.me']) { add(`${h}/@${name}`); add(`https://${h}/@${name}`); add(`${h}/${name}`); add(`${h}/${name}/`); add(`https://${h}/${name}`); add(`https://${h}/${name}/`); add(`http://${h}/${name}`); add(`http://${h}/${name}/`); } // شرطة أخيرة أفلتت (مراجعة 20:26)
    }
  }
  return [...forms];
}

// تعداد الصيغ النصية يفلت منه كل مكافئ URL جديد (:443 الافتراضي، نقطة
// المضيف الأخيرة، percent في المسار — تدريب 21:26 منفذ): المقارنة على
// صيغة قانونية واحدة للطرفين، لا قائمة صيغ تتسع كل فحص.
const canonPublic = (v) => {
  // fullwidth في الرقم/المضيف أفلت المقارنة (مراجعة 22:26): NFKC أولًا.
  const s = foldNd(String(v ?? '').trim().toLowerCase().normalize('NFKC').replace(/[\uFE0F\u20E3]/g, '').replace(/\\/g, '/')); // keycap رقم المالك أفلت (مراجعة 16:26) // كل Nd لا العربية فقط (مراجعة 01:26)
  if (!s) return '';
  // UUID بأقواس أو بلا شرطات هو معرّف القاعدة المنشور نفسه (مراجعة 00:26)
  const uuid = s.replace(/^urn:uuid:/, '').replace(/^\{|\}$/g, '').replace(/-/g, ''); // urn:uuid: معرّف القاعدة نفسه (مراجعة 14:56)
  if (/^[0-9a-f]{32}$/.test(uuid) && (s.includes('-') || s.startsWith('{') || /^[0-9a-f]{32}$/.test(s))) return `uuid:${uuid}`;
  // صيغ عددية مكافئة لرقم عام: مجموعات/علمية/ست عشرية (مراجعة 00:26)
  if (/^\+?\d{1,3}(,\d{3})+$/.test(s)) return s.replace(/[,+]/g, '').replace(/^0+(?=\d)/, '');
  if (/^\+?\d{1,3}([-. ]\d{3})+$/.test(s) && /[-.]/.test(s)) return s.replace(/[+\-. ]/g, '').replace(/^0+(?=\d)/, ''); // رقم مالك بمجموعات شرطات/نقط أفلت (مراجعة 18:26)
  if (/^\+?\d{1,3}([ \u00a0]\d{3})+$/.test(s)) return s.replace(/[+ \u00a0]/g, '').replace(/^0+(?=\d)/, ''); // رقم مجمّع بمسافات أفلت (مراجعة 11:26)
  if (/^\+?\d[\d_\u066c]*\d$/.test(s) && /[_\u066c]/.test(s)) return s.replace(/[+_\u066c]/g, '').replace(/^0+(?=\d)/, ''); // فواصل _/٬ في رقم المالك أفلتت (مراجعة 14:56)
  if (/^(0x[0-9a-f]+|0b[01]+|0o[0-7]+|\+?\d+(\.\d+)?e\+?\d+)$/.test(s)) { // 0b/0o رقم المالك نفسه (مراجعة 14:56)
    const n = Number(s);
    if (Number.isSafeInteger(n) && n >= 0) return String(n);
  }
  // +123456 و123456.0 نفس رقم المالك العام (مراجعة 22:26)
  if (/^(\(\d\))+$/.test(s)) return s.replace(/[()]/g, '').replace(/^0+(?=\d)/, ''); // ⑴⑵ بعد NFKC أقواس أفلتت (مراجعة 16:26)
  if (/^\+?\d+(\.0+)?$/.test(s)) return s.replace(/^\+/, '').replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
  // //host وhttps:host وhttps:/host ونقطة مضيف قبل المسار صيغ مكافئة
  // أفلتت (مراجعة 22:26): تُستكمل لمخطط كامل قبل التحليل.
  // git@host:path وtg://resolve?domain=x صيغ عامة مكافئة أفلتت (مراجعة 19:56)
  const scp = s.match(/^[^\s\/@]+@([^\s\/:]+):(.+)$/);
  const normalized = scp ? `https://${scp[1]}/${scp[2]}`
    : s.startsWith('tg://resolve?') ? `https://t.me/${(() => { const d = (s.match(/[?&]domain=([%\w]+)/) ?? [])[1] ?? ''; try { return decodeURIComponent(d); } catch { return d; } })()}` // underscore مرمّزة percent في domain أفلتت (مراجعة 21:26)
    : s.startsWith('tg://user?') ? ((s.match(/[?&]id=(\d+)/) ?? [])[1] ?? s) : s; // tg://user?id=OWNER مكافئ عام أفلت (مراجعة 20:26)
  const completed = normalized.startsWith('//') ? `https:${normalized}`
    : /^[a-z][a-z0-9+.-]*:\/?(?=[a-z0-9-]+\.)/.test(normalized) && !/^[a-z][a-z0-9+.-]*:\/\//.test(normalized)
      ? normalized.replace(/^([a-z][a-z0-9+.-]*:)\/?/, '$1//') : normalized;
  // مضيف عارٍ بمنفذ (host:443) أفلت تجريد المنفذ الافتراضي (مراجعة 21:56)
  const urlLike = /^[a-z][a-z0-9+.-]*:\/\//.test(completed) ? completed
    : /^[^\s\/@]+(\.[^\s\/@.]+)+\.?(:\d+)?(\/|$)/.test(completed) ? `https://${completed}` : null; // مضيف عربي عارٍ قبل punycode أفلت (مراجعة 11:26)
  if (!urlLike) return normalized.replace(/^(@?[\w.-]+)[?#].*$/, '$1').replace(/\/+$/, ''); // @bot?start=x عارية أفلتت تجريد الاستعلام (تدريب 18:56)
  try {
    const u = new URL(urlLike);
    let host = u.hostname.replace(/\.$/, '').replace(/^www\.(t\.me|telegram\.me|telegram\.dog|github\.com)$/, '$1').replace(/^(?:telegram\.dog|telegram\.me)$/, 't.me'); // www.t.me أفلتت (مراجعة 14:56)
    if (host === 'api.github.com' && u.pathname.startsWith('/repos/')) host = 'github.com'; // api.github.com/repos/user/repo المستودع المنشور نفسه (مراجعة 14:56) // www.github مكافئ أفلت (تدريب 13:26) // مرآة t.me الرسمية أفلتت (مراجعة 11:26)
    const port = u.port && !((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) ? `:${u.port}` : '';
    let path = u.pathname.split('/').map((seg) => { try { return decodeURIComponent(seg); } catch { return seg; } }).join('/');
    path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    path = path.replace(/\/index\.html?$/, ''); // index.html على Pages نفس اللوحة (مراجعة 14:56)
    if (host === 'web.telegram.org') { const m = decodeURIComponent(u.hash || '').match(/@([\w]+)/); if (m) return `t.me/${m[1]}`; } // ويب تيليجرام نفس البوت العام (مراجعة 21:56)
    if (host === 'cdn.jsdelivr.net') { host = 'github.com'; path = path.replace(/^\/gh(?=\/)/, '').replace(/@[^/]+/, ''); } // مرآة jsdelivr للمستودع العام (مراجعة 21:56)
    if (host === 'sourcegraph.com') { host = 'github.com'; path = path.replace(/^\/github\.com(?=\/)/, ''); }
    if (host === 'vscode.dev') { host = 'github.com'; path = path.replace(/^\/github(?=\/)/, ''); }
    if (host === 'raw.githubusercontent.com' || host === 'codeload.github.com' || host === 'github.dev' || host === 'raw.githack.com' || host === 'uithub.com') host = 'github.com'; // مرايا عامة للمستودع (مراجعة 21:56) // محرر github.dev نفس المستودع العام (مراجعة 21:26) // أرشيف codeload المستودع العام نفسه (مراجعة 19:56) // خام المستودع المنشور نفسه (مراجعة 19:26)
    if (host === 'github.com') path = '/' + path.replace(/^\/repos(?=\/)/, '').split('/').filter(Boolean).slice(0, 2).join('/').replace(/\.git$/, ''); // مسار فرعي tree/blob/raw لا يغيّر المستودع العام (مراجعة 19:26) و/repos/ و.git مكافئان (14:56)
    if (host === 't.me') path = '/' + path.replace(/^\/s(?=\/)/, '').replace(/^\/@/, '/').split('/').filter(Boolean).slice(0, 1).join('/'); // t.me/name/123 نفس القناة العامة (مراجعة 20:26) // t.me/s/name معاينة (19:26)
    if (host.endsWith('.github.io')) path = '/' + path.split('/').filter(Boolean).slice(0, 1).join('/'); // Pages/repo/app.js نفس اللوحة العامة (مراجعة 20:26)
    // سر يساوي مضيف الـworker المنشور + مسار معروف (/api/board) عدّى
    // حارس السر العام وصادق كمشرف (تدريب 22:56): تجريد نقاط النهاية
    // المعروفة من أي مضيف قبل المقارنة بالمضيف العاري.
    path = path.replace(/\/(?:api\/(?:board|record|today|readiness|health)|telegram\/webhook)$/, '');
    return host + port + path;
  } catch { return s.replace(/\/+$/, ''); }
};
export function isPublicSecret(env, secret) {
  const s = String(secret ?? '').trim();
  if (!s) return false;
  const canon = canonPublic(s);
  return publicSecretForms(env).some((f) => f.toLowerCase() === s.toLowerCase() || canonPublic(f) === canon);
}

// ── التاريخ بتوقيت القاهرة ────────────────────────────────────────────────

/** أجزاء التاريخ/الساعة الحالية بتوقيت Africa/Cairo. */
export function cairoNowParts(now = new Date()) {
  // null/[]/true كانت تُكره لصفر فيخرج 1970 كتاريخ شرعي (تدريب 05:56)
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError('cairoNowParts: invalid date');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    era: 'short', // Intl يعيد سنة نسبية بلا era فحارس year<0 ميت و1BC خرجت 0001 (تدريب 14:26)
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  const year = get('year');
  // سنة 10000 كسرت صيغة YYYY-MM-DD والمقارنة المعجمية (تدريب 23:56)
  if (parts.find((p) => p.type === 'era')?.value === 'BC' || !Number.isInteger(year) || year < 1 || year > 9999) throw new RangeError(`cairo year out of range: ${year}`);
  const month = get('month');
  const day = get('day');
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`, // سنة <1000 بلا حشو كسرت صيغة YYYY-MM-DD (مراجعة 06:26)
    year,
    month,
    day,
    hour: get('hour') % 24,
    minute: get('minute'),
  };
}

export function isValidDateString(value) {
  // النوع قبل الصيغة: مصفوفة ['2026-12-29'] كانت تعدّي regex بالتحويل لنص
  // وبعدين ترمي TypeError عند split فتطلع 500 بدل 400 (مراجعة 04:26)
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y === 0) return false; // لا سنة 0000: cairoNowParts يرفض BC فالسطحان على نطاق واحد (تدريب 14:26)
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d); // Date.UTC يحوّل 0-99 لـ1900+ فيرفض سنوات صالحة الصيغة
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// تجريد التشكيل/التطويل داخل SQL بنفس مجموعة normalizeStatus
// (U+0640، U+064B–U+065F، U+0670): مساعد واحد لكل استعلام حالة،
// فاستعلام تأكيد «الكل حاضر» فاته التجريد وحده (مراجعة 07:26).
// طي كامل العرض حرفًا حرفًا في SQL: تعداد الصيغ الطرفية (ａｂｓｅｎｔ/
// ＡＢＳＥＮＴ) فاته المختلط Ａｂｓｅｎｔ فانقلب غياب بلا تأكيد (تدريب
// 00:56)؛ التطبيع دالة لا قائمة صيغ.
export const fullwidthFoldSql = (col) => {
  let expr = col;
  for (let i = 0; i < 26; i += 1) {
    expr = `replace(${expr}, char(${0xFF21 + i}), '${String.fromCharCode(97 + i)}')`;
    expr = `replace(${expr}, char(${0xFF41 + i}), '${String.fromCharCode(97 + i)}')`;
  }
  return expr;
};
// توأم SQL لـroleOf: fullwidth ومنقّط كـJS حتى لا تختلف الحقيقة (مراجعة 09:56)
export const roleSql = (col) => `lower(trim(${[0x00AD,0x061C,0x200B,0x200C,0x200D,0x200E,0x200F,0x202A,0x202B,0x202C,0x202D,0x202E,0x2060,0xFEFF].reduce((e,cp)=>`replace(${e}, char(${cp}), '')`, [97,100,101,105,109,110,111,114,118,119].reduce((e, c) => `replace(replace(${e}, char(${c + 65248}), '${String.fromCharCode(c)}'), char(${c + 65216}), '${String.fromCharCode(c)}')`, col))}, ${SQL_WS} || char(46,33,1548,44,59,1563,58,45,8226)))`; // Cf كـroleOf (تدريب 10:26) // حروف admin/owner/viewer بس: طيّ 26 حرفًا كبّر جملة CAS فوق حد D1 (09:56)
export const statusNormSql = (col) => {
  // كل Cf في BMP + U+061D/U+034F كـnormalizeStatus: غائب+U+061D/U+2064
  // سقط مجهولًا وانقلب بلا تأكيد (مراجعة 00:56)
  const cf = [0x00AD,0x0600,0x0601,0x0602,0x0603,0x0604,0x0605,0x061C,0x06DD,0x070F,0x0890,0x0891,0x08E2,0x180E,
    ...Array.from({ length: 5 }, (_, i) => 0x200B + i), // 200B–200F فقط: مدى 16 ابتلع شرطات –/— ترقيمًا ليس Cf فاختلف SQL يقينًا عن JS مجهولًا (مراجعة 11:56)
    ...Array.from({ length: 5 }, (_, i) => 0x202A + i),
    ...Array.from({ length: 5 }, (_, i) => 0x2060 + i),
    ...Array.from({ length: 10 }, (_, i) => 0x2066 + i),
    0xFEFF, 0xFFF9, 0xFFFA, 0xFFFB];
  const stripMarks = [...new Set([1600, ...Array.from({ length: 21 }, (_, i) => 1611 + i), 1648, 1565, 847, 65038, 65039, 8419, 127995, 127996, 127997, 127998, 127999, ...cf])] // keycap/لون بشرة كـJS (تدريب 15:56)
    .reduce((expr, cp) => `replace(${expr}, char(${cp}), '')`, col);
  // بياض داخلي مزدوج/تاب في مركّب («غير  حاضر») لم يطوِه SQL فانقلب
  // غياب معروض حاضرًا بلا تأكيد رغم preserveAbsent (تدريب 08:56):
  // كل بياض JS لمسافة ثم طيّ المتتالي، كـ\\s+ في normalizeStatus.
  const wsFold = [9,10,11,12,13,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279]
    .reduce((expr, cp) => `replace(${expr}, char(${cp}), ' ')`, fullwidthFoldSql(stripMarks));
  const unbracketed0 = [40,41,91,93,123,125,60,62,171,187,34,39,42,95,126,96] // *_~` تغليف Markdown كـJS (مراجعة 19:26)
    .reduce((e, cp) => `replace(${e}, char(${cp}), '')`, wsFold).replace(/^/, 'replace(replace(replace(replace(replace(replace(').replace(/$/, ", char(1548), ' '), char(44), ' '), char(1563), ' '), char(59), ' '), char(58), ' '), ' - ', ' ')"); // فواصل داخلية ،,؛;: وشرطة محاطة مسافة كـJS (01:56/03:56) // أقواس/اقتباس تُحذف كليًا كJS
  // الفواصل بعد طيّ البياض صنعت مسافات متعددة («غير ، حاضر» 3 مسافات)
  // فلا alias وخلية عالقة لا تُقلب ولا تُمسح (مراجعة 08:26): الطيّ بعدها.
  let unbracketed = unbracketed0;
  for (let i = 0; i < 16; i += 1) unbracketed = `replace(${unbracketed}, '  ', ' ')`; // 16 طيّة: 8 غطت 256 بياضًا بس فمركّب أطول اختلف SQL عن JS (مراجعة 09:56)
  // قص النقطة الطرفية حوّل «غائب...» غائبًا في SQL ومجهولًا في JS فعلق
  // CAS (مراجعة 23:26): نقطتان فأكثر/… شك لا يطابق أي alias.
  // موقّع ملزوق (-1) مجهول كـJS لا حاضر بعد تجريد الشرطة (مراجعة 23:56)
  // شك/موقّع مفصول بمحرف خفي («غائب.\u200B.»/«-\u200B1») فحصه على الخام
  // فاختلف SQL يقينًا عن JS مجهولًا، ومغلَّف «(-1)»/منقّط «-1.» فلتا
  // (مراجعة 00:56): الفحص على المجرَّد نفسه في طبقة subquery واحدة حتى
  // لا يتضخم التعبير بتكراره، وتركيب حشو×لاحقة («هو غائب اليوم»/
  // «غائب عن الفجر») كان طبقة واحدة فعلق CAS: تجريد تركيبي بطبقات
  // متداخلة كحلقة JS لا تعداد تركيبات في JSON المربوط (مراجعة 00:56).
  const trimSet = `${SQL_WS} || char(46,33,1548,44,59,1563,58,45,8226)`;
  // «نام بدري» ملتبسة حسمها تجريد الظرف يقينًا في SQL كـJS (مراجعة 09:56)
  const ambiguousSleep = `'نام','نايم','نامت','نايمة','نمت','نمنا','صحي','صحيت','صحينا','قام','قامت','قاموا','قمنا','قمت'`;
  let expr = `(SELECT CASE WHEN (s LIKE '% بدري' AND substr(s, 1, length(s) - 5) IN (${ambiguousSleep})) OR (s LIKE '% متأخر' AND substr(s, 1, length(s) - 6) IN (${ambiguousSleep})) THEN char(1) WHEN s LIKE '%..%' OR s LIKE '%…%' OR rtrim(ltrim(s, ${SQL_WS}), ${trimSet}) GLOB '-[0-9]' OR rtrim(ltrim(s, ${SQL_WS}), ${trimSet}) GLOB '-[٠-٩]' OR rtrim(ltrim(s, ${SQL_WS}), ${trimSet}) GLOB '-[۰-۹]' THEN char(1) ELSE lower(trim(s, ${trimSet})) END FROM (SELECT ${unbracketed} AS s))`;
  const fillers = ['النهارده ', 'النهاردة ', 'اليوم ', 'هو ', 'هي ', 'هم ', 'هن ', 'أنا ', 'انا ', 'إحنا ', 'احنا ', 'نحن ', 'كان ', 'كانت ', 'كانوا ', 'كنت ', 'كنا ', 'كنتم ', 'كنتن ', 'أكيد ', 'اكيد ', 'طبعا ', 'طبعًا ', 'فعلا ', 'فعلًا ', 'خلاص ', 'الحمد لله ', 'الحمدلله ', 'لله الحمد ', 'بفضل الله ', 'لسه '] /* لسه حشو مصري سقط مجهولًا فانقلب الغياب حاضرًا بلا تأكيد (مراجعة 08:26) */ /* كنت/أكيد/طبعًا حشو طبيعي سقط مجهولًا فانقلب الغياب حاضرًا (مراجعة 01:26) */;
  const suffixes = [' عن صلاة الفجر', ' عن الفجر', ' في المسجد', ' صلاة الفجر', ' في الجماعة', ' جماعة', ' للفجر', ' الفجر', ' عن الصبح', ' الصبح', ' النهارده', ' النهاردة', ' اليوم', ' أكيد', ' اكيد', ' طبعا', ' طبعًا', ' فعلا', ' فعلًا', ' خلاص', ' جدا', ' خالص', ' أوي', ' اوي', ' نهائيا', ' تماما', ' متأخر', ' بدري', ' الحمد لله', ' الحمدلله', ' لله الحمد', ' بفضل الله', ' لسه'] /* لسه لاحقة كالحشو (مراجعة 08:26) */; // لواحق توكيد/ظرف كـJS (مراجعة 02:26)
  for (let layer = 0; layer < 9; layer += 1) { // طبقات 3 قصّرت عن عمق JS 9 فاختلفت الحقيقة عند 4 لواحق (مراجعة 01:56)
    const fillerCase = fillers.map((f) => `WHEN s LIKE '${f}%' THEN substr(s, ${[...f].length + 1})`).join(' ');
    expr = `(SELECT CASE ${fillerCase} ELSE s END FROM (SELECT ${expr} AS s))`;
    const suffixCase = suffixes.map((f) => `WHEN s LIKE '%${f}' AND length(s) > ${[...f].length} THEN substr(s, 1, length(s) - ${[...f].length})`).join(' ');
    expr = `(SELECT CASE ${suffixCase} ELSE s END FROM (SELECT ${expr} AS s))`;
    expr = `(SELECT CASE WHEN s LIKE 'ال%' AND length(s) > 2 AND s NOT LIKE 'اليوم %' AND s NOT LIKE 'النهارده %' AND s NOT LIKE 'النهاردة %' AND s NOT LIKE 'الحمد لله %' AND s NOT LIKE 'الحمدلله %' THEN substr(s, 3) ELSE s END FROM (SELECT ${expr} AS s))`; // تجريد ال غير المشروط دمّر حشوًا بادئًا بها («هو اليوم غائب»→«يوم غائب») فعلق CAS وقائمة تأكيد الكل حاضر (مراجعة 07:56 منفذة)
  }
  return `(SELECT trim(s) FROM (SELECT ${expr} AS s))`; // مسافة الفاصلة الداخلية بقيت ذيلًا «غائب » فلا تطابق alias (مراجعة 01:56) // ترقيم طرفي كـnormalizeStatus، و؟/? علامات شك تبقى فلا تطابق يقينًا (تدريب 22:26)
};

// ── طبقة البيانات (D1) ────────────────────────────────────────────────────

const SETTING_DEFAULTS = {
  title: 'مبادرة رجال الفجر',
  showStreaks: true,
  showTable: true,
  showRecordCard: true,
};

// قراءة D1 بـsuccess:false كانت ترجع افتراضيات كأنها بيانات حقيقية
// (مراجعة 14:56 منفذة): الفشل الصريح يرمي، لا يتنكر في شكل فراغ.
export function assertD1Read(res, what) {
  if (!res || res.success === false || !Array.isArray(res.results)) {
    throw new Error(`D1 read failed: ${what}`);
  }
  // صف null/مصفوفة داخل النتائج عدّى بوابة الحاوية وقتل كل سطح
  // بـTypeError خام بلا تسمية (تدريب 06:56): شكل العنصر عند الحد نفسه.
  if (res.results.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw new Error(`D1 read failed: ${what}`);
  }
  return res.results;
}

// صيغ مشتقة ثابتة على مجموعة الأسرار كانت تُولَّد من جديد لكل حقل في
// كل جلب (4.25ms/استدعاء، 300 اسم = 1.3 ثانية — تدريب 14:56): تُحسب
// مرة وتُخزَّن بمفتاح السر نفسه في ذاكرة العملية.
const derivedFormsCache = new Map();
const derivedSecretForms = (k, v) => {
  const cacheKey = k + '\0' + v;
  const hit = derivedFormsCache.get(cacheKey);
  if (hit) return hit;
    const derived = v.length <= 4096;
    const bytes = derived ? new TextEncoder().encode(v) : new Uint8Array();
    const b64Of = (bs) => { let bin = ''; for (let i = 0; i < bs.length; i += 8192) bin += String.fromCharCode(...bs.subarray(i, i + 8192)); return btoa(bin); };
    const b64std = derived && v.length >= 4 ? b64Of(bytes) : '';
    const b64 = b64std ? [b64std, b64std.replace(/\+/g, '-').replace(/\//g, '_')] : [];
    const b64Forms = b64.flatMap((b) => [b, b.replace(/=+$/, '')]);
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    const reversed = derived ? [...v].reverse().join('') : '';
    const hexReversed = derived ? [...bytes].reverse().map((b) => b.toString(16).padStart(2, '0')).join('') : '';
    const hexOfReversed = derived && reversed ? [...new TextEncoder().encode(reversed)].map((b) => b.toString(16).padStart(2, '0')).join('') : '';
    const b64OfReversed = derived && reversed.length >= 4 ? b64Of(new TextEncoder().encode(reversed)) : '';
    const b64Reversed = b64Forms.map((b) => [...b].reverse().join(''));
    // base32/quoted-printable/UTF-16-base64 قياسية قابلة للفك مرّت خارج
    // عائلة الحجب (تدريب 14:26): صيغ مشتقة مولّدة من السر نفسه.
    const b32 = (() => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let val = 0; let s = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) s += A[(val << (5 - bits)) & 31]; return s; })();
    const qp = [...bytes].map((b) => '=' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
    const utf16 = (le) => { const bs = []; for (let i = 0; i < v.length; i += 1) { const c = v.charCodeAt(i); if (le) bs.push(c & 255, c >> 8); else bs.push(c >> 8, c & 255); } return derived && v.length >= 4 ? b64Of(new Uint8Array(bs)) : ''; };
    // ROT13/Atbash/base64 مزدوج قياسية قابلة للفك مرّت (مراجعة 18:56)
    const rot13 = v.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 65 : 97) + (c.charCodeAt(0) - (c <= 'Z' ? 65 : 97) + 13) % 26));
    const atbash = v.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 90 : 122) - (c.charCodeAt(0) - (c <= 'Z' ? 65 : 97))));
    const dblB64 = b64std ? b64Of(new TextEncoder().encode(b64std)) : '';
    // تركيب طبقتين b64(hex)/hex(b64) مرّ قابلًا للفك (تدريب 15:56)
    const b64OfHex = hex ? b64Of(new TextEncoder().encode(hex)) : '';
    const hexOfB64 = b64std ? [...new TextEncoder().encode(b64std)].map((b) => b.toString(16).padStart(2, '0')).join('') : '';
    const dblHex = hex ? [...new TextEncoder().encode(hex)].map((b) => b.toString(16).padStart(2, '0')).join('') : '';
    // Ascii85/base58 قياسيان قابلان للفك فلتا من عائلة الحجب (تدريب 03:56)
    const a85 = (() => { let s = ''; for (let i = 0; i < bytes.length; i += 4) { const g = bytes.subarray(i, i + 4); let n = 0; for (let j = 0; j < 4; j += 1) n = n * 256 + (g[j] ?? 0); let enc = ''; for (let j = 0; j < 5; j += 1) { enc = String.fromCharCode(33 + (n % 85)) + enc; n = Math.floor(n / 85); } s += enc.slice(0, g.length + 1); } return s; })();
    const b58 = (() => { const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'; let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; } let z = 0; while (z < bytes.length && bytes[z] === 0) z += 1; return '1'.repeat(z) + s; })();
    // كل إزاحات قيصر وبايتات عشرية/ثنائية وهروب ثماني قياسية قابلة للفك
    // فلتت خارج العائلة (مراجعة+تدريب 14:56، مهمة 791).
    const caesar = derived ? Array.from({ length: 25 }, (_, i) => i + 1).filter((n) => n !== 13)
      .map((n) => v.replace(/[a-z0-9]/gi, (c) => /[0-9]/.test(c) ? String((Number(c) + n) % 10) : String.fromCharCode((c <= 'Z' ? 65 : 97) + (c.charCodeAt(0) - (c <= 'Z' ? 65 : 97) + n) % 26))) : []; // ROT1 يزيح الأرقام كمان (مراجعة 14:56)
    const decBytes = [...bytes].join(',');
    const binBytes = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join(' ');
    const octEscapes = [...bytes].map((b) => '\\' + b.toString(8).padStart(3, '0')).join('');
    // ROT47 وbase32hex قياسيان قابلان للفك فلتا من العائلة (مراجعة 15:26)
    const rot47 = v.replace(/[!-~]/g, (c) => String.fromCharCode(33 + (c.charCodeAt(0) - 33 + 47) % 94));
    const b32hex = (() => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUV'; let bits = 0; let val = 0; let s = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) s += A[(val << (5 - bits)) & 31]; return s; })();
    // سر اتكتب ولوحة المفاتيح عربية فطلع عربيًا قابلًا للعكس حرفًا بحرف
    // وعدّى الحجب (تدريب 16:56): توليد أمامي بخريطة QWERTY↔عربي القياسية.
    const arLayout = v.replace(/[a-z]/gi, (c) => ({ q:'ض',w:'ص',e:'ث',r:'ق',t:'ف',y:'غ',u:'ع',i:'ه',o:'خ',p:'ح',a:'ش',s:'س',d:'ي',f:'ب',g:'ل',h:'ا',j:'ت',k:'ن',l:'م',z:'ئ',x:'ء',c:'ؤ',v:'ر',b:'لا',n:'ى',m:'ة' })[c.toLowerCase()] ?? c);
    // سر بمورس في حقل عرض عدّى الحجب كاملًا قابلًا للفك (تدريب 17:26):
    // صيغة مستقلة لا derivedForms لأن تجريد الترقيم يفرّغها فيطابق كل حقل.
    const MORSE = {a:'.-',b:'-...',c:'-.-.',d:'-..',e:'.',f:'..-.',g:'--.',h:'....',i:'..',j:'.---',k:'-.-',l:'.-..',m:'--',n:'-.',o:'---',p:'.--.',q:'--.-',r:'.-.',s:'...',t:'-',u:'..-',v:'...-',w:'.--',x:'-..-',y:'-.--',z:'--..',0:'-----',1:'.----',2:'..---',3:'...--',4:'....-',5:'.....',6:'-....',7:'--...',8:'---..',9:'----.'};
    const morse = derived && v.length >= 4 && [...v.toLowerCase()].every((c) => MORSE[c])
      ? [...v.toLowerCase()].map((c) => MORSE[c]).join(' ') : '';
    // ناتو صوتي وبايتات 0x قياسيان قابلان للفك مرّا (تدريب 17:56)
    const NATO = {a:'alfa',b:'bravo',c:'charlie',d:'delta',e:'echo',f:'foxtrot',g:'golf',h:'hotel',i:'india',j:'juliett',k:'kilo',l:'lima',m:'mike',n:'november',o:'oscar',p:'papa',q:'quebec',r:'romeo',s:'sierra',t:'tango',u:'uniform',v:'victor',w:'whiskey',x:'xray',y:'yankee',z:'zulu',0:'zero',1:'one',2:'two',3:'three',4:'four',5:'five',6:'six',7:'seven',8:'eight',9:'nine'};
    const natoChars = [...v.toLowerCase()].filter((c) => NATO[c]);
    const nato = derived && natoChars.length >= 4 && natoChars.length >= v.length - 2
      ? natoChars.map((c) => NATO[c]).join(' ') : '';
    const hex0x = [...bytes].map((b) => '0x' + b.toString(16).padStart(2, '0')).join(' ');
    // ROT13 فوق base64 وbase85 وبرايل قياسية قابلة للفك فلتت (مراجعة+تدريب 18:26)
    const rot13Of = (x) => x.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 65 : 97) + (c.charCodeAt(0) - (c <= 'Z' ? 65 : 97) + 13) % 26));
    const rot13B64 = b64std ? rot13Of(b64std) : '';
    const b64Rot13 = derived && rot13.length >= 4 ? b64Of(new TextEncoder().encode(rot13)) : '';
    const b85 = (() => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~'; let s = ''; for (let i = 0; i < bytes.length; i += 4) { const g = bytes.subarray(i, i + 4); let n = 0; for (let j = 0; j < 4; j += 1) n = n * 256 + (g[j] ?? 0); let enc = ''; for (let j = 0; j < 5; j += 1) { enc = A[n % 85] + enc; n = Math.floor(n / 85); } s += enc.slice(0, g.length + 1); } return s; })();
    const BRAILLE = {a:'⠁',b:'⠃',c:'⠉',d:'⠙',e:'⠑',f:'⠋',g:'⠛',h:'⠓',i:'⠊',j:'⠚',k:'⠅',l:'⠇',m:'⠍',n:'⠝',o:'⠕',p:'⠏',q:'⠟',r:'⠗',s:'⠎',t:'⠞',u:'⠥',v:'⠧',w:'⠺',x:'⠭',y:'⠽',z:'⠵'};
    const braille = derived && v.length >= 4 && /^[A-Za-z0-9]+$/.test(v)
      ? [...v].map((c, i) => /[A-Z]/.test(c) ? '⠠' + BRAILLE[c.toLowerCase()] : /[0-9]/.test(c) ? (/[0-9]/.test(v[i - 1] ?? '') ? '' : '⠼') + BRAILLE['abcdefghij'[Number(c) === 0 ? 9 : Number(c) - 1]] : BRAILLE[c]).join('') : ''; // علامة أرقام واحدة لأول السلسلة الرقمية كالبرايل القياسي
    // uuencode/xxencode قياسيان قابلان للفك فلتا من الحجب (مراجعة 18:56)
    const uuOf = (A) => { let s = ''; for (let i = 0; i < bytes.length; i += 3) { const g = bytes.subarray(i, i + 3); const n = ((g[0] ?? 0) << 16) | ((g[1] ?? 0) << 8) | (g[2] ?? 0); s += A[(n >> 18) & 63] + A[(n >> 12) & 63] + A[(n >> 6) & 63] + A[n & 63]; } return s; };
    const uu = uuOf(' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_');
    const xx = uuOf('+-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
    // crypt-base64 وDNA ثنائي البت وثنائي غير مبطّن وحروف مضعّفة قياسية
    // قابلة للفك فلتت من الحجب (مراجعة 19:26)
    const cryptB64 = (() => { const A = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'; let s = ''; for (let i = 0; i < bytes.length; i += 3) { const g = bytes.subarray(i, i + 3); let n = (g[0] ?? 0) | ((g[1] ?? 0) << 8) | ((g[2] ?? 0) << 16); const chars = g.length === 1 ? 2 : g.length === 2 ? 3 : 4; for (let j = 0; j < chars; j += 1) { s += A[n & 63]; n >>= 6; } } return s; })();
    const dna = [...bytes].map((b) => 'ACGT'[(b >> 6) & 3] + 'ACGT'[(b >> 4) & 3] + 'ACGT'[(b >> 2) & 3] + 'ACGT'[b & 3]).join('');
    const binUnpadded = [...bytes].map((b) => b.toString(2)).join(' ');
    const doubled = [...v].map((c) => c + c).join('');
    // base45/base62 ومعكوس base32 قياسية قابلة للفك فلتت (مراجعة 19:56)
    const b45 = (() => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'; let s = ''; for (let i = 0; i < bytes.length; i += 2) { const g = bytes.subarray(i, i + 2); let n = g.length === 2 ? (g[0] << 8) | g[1] : g[0]; const chars = g.length === 2 ? 3 : 2; for (let j = 0; j < chars; j += 1) { s += A[n % 45]; n = Math.floor(n / 45); } } return s; })();
    const b62 = (() => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'; let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = A[Number(n % 62n)] + s; n /= 62n; } let z = 0; while (z < bytes.length && bytes[z] === 0) z += 1; return '0'.repeat(z) + s; })();
    const b32Reversed = [...b32].reverse().join('');
    const octUnpadded = [...bytes].map((b) => '\\' + b.toString(8)).join(''); // أوكتال غير مبطّن فلت وإغلاق 14:56 غطى المبطّن فقط (تدريب 18:56)
    // Z85/base91 قياسيان قابلان للفك فلتا من الحجب (مراجعة 20:26)
    const z85 = (() => { const A = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#'; let s = ''; for (let i = 0; i < bytes.length; i += 4) { const g = bytes.subarray(i, i + 4); let n = 0; for (let j = 0; j < 4; j += 1) n = n * 256 + (g[j] ?? 0); let enc = ''; for (let j = 0; j < 5; j += 1) { enc = A[n % 85] + enc; n = Math.floor(n / 85); } s += enc.slice(0, g.length + 1); } return s; })();
    const b91 = (() => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,./:;<=>?@[]^_`{|}~"'; let b = 0; let n = 0; let s = ''; for (const x of bytes) { b |= x << n; n += 8; if (n > 13) { let v91 = b & 8191; if (v91 > 88) { b >>= 13; n -= 13; } else { v91 = b & 16383; b >>= 14; n -= 14; } s += A[v91 % 91] + A[Math.floor(v91 / 91)]; } } if (n) { s += A[b % 91]; if (n > 7 || b > 90) s += A[Math.floor(b / 91)]; } return s; })();
    // Crockford/z-base-32 وbase36/base10 الكلي قياسية قابلة للفك فلتت (مراجعة 21:56)
    const b32Of = (A) => { let bits = 0; let val = 0; let s = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) s += A[(val << (5 - bits)) & 31]; return s; };
    const crockford = b32Of('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    const zbase32 = b32Of('ybndrfg8ejkmcpqxot1uwisza345h769');
    const bigOf = (base, A) => { let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = A[Number(n % base)] + s; n /= base; } return s; };
    const b36 = bigOf(36n, '0123456789abcdefghijklmnopqrstuvwxyz');
    const b10 = bigOf(10n, '0123456789');
    // تبديل مواضع قابل للعكس حرفيًا (زوجي/تدوير/عكس مقاطع) عدّى الحجب
    // مفردًا ومجمّعًا (تدريب 23:26): صيغ مولّدة من السر نفسه.
    const chars = v.length <= 512 ? [...v] : []; // تدوير سر طويل O(n²) ذاكرة (23:26)
    const pairSwap = chars.map((c, i) => (i % 2 === 0 ? (chars[i + 1] ?? c) : chars[i - 1])).join('');
    const rotations = chars.map((_, i) => chars.slice(i).concat(chars.slice(0, i)).join(''));
    const chunkRev = [2, 3, 4].map((n) => { let s = ''; for (let i = 0; i < chars.length; i += n) s += chars.slice(i, i + n).reverse().join(''); return s; });
    // تبديل كتل (نصفين/أرباع) قابل للعكس فلت بينما التدوير والزوجي
    // محجوبان (مراجعة 02:26)، وإزاحة ASCII الكاملة +1 برّه قيصر
    // الحروف/الأرقام رغم أنها بنفس بساطة ROT13 (تدريب 02:26):
    // ROT94 بكل الإزاحات لسر قصير، مخزّنة مؤقتًا كالباقي.
    const blockSwap = chars.length >= 8 ? [2, 4].flatMap((parts) => {
      const size = Math.ceil(chars.length / parts);
      const blocks = Array.from({ length: parts }, (_, i) => chars.slice(i * size, (i + 1) * size).join(''));
      return [blocks.slice().reverse().join(''),
        blocks.map((_, i) => blocks[i % 2 === 0 ? i + 1 : i - 1] ?? '').join('')];
    }) : [];
    // فصل زوجي/فردي في حقل واحد قابل للعكس فلت بينما المجمّع محجوب
    // (مراجعة 02:56): صيغتان مولّدتان من السر نفسه كتبديل الأزواج.
    const deinterleave = chars.length >= 8 ? [
      chars.filter((_, i) => i % 2 === 0).join('') + chars.filter((_, i) => i % 2 === 1).join(''),
      chars.filter((_, i) => i % 2 === 1).join('') + chars.filter((_, i) => i % 2 === 0).join(''),
    ] : [];
    const rot94 = derived && v.length >= 4 && v.length <= 512
      ? Array.from({ length: 93 }, (_, i) => i + 1).filter((n) => n !== 47)
        .map((n) => v.replace(/[!-~]/g, (c) => String.fromCharCode(33 + (c.charCodeAt(0) - 33 + n) % 94))) : [];
    const derivedForms = derived && v.length >= 4
      ? [a85, b58, b32, b32.toLowerCase(), b32hex, b32hex.toLowerCase(), rot47, qp, qp.toLowerCase(), utf16(true), utf16(false),
         utf16(true).replace(/=+$/, ''), utf16(false).replace(/=+$/, ''),
         rot13, atbash, arLayout, nato, hex0x, rot13B64, rot13B64.replace(/=+$/, ''), b64Rot13, b64Rot13.replace(/=+$/, ''), b85, braille, uu, xx, octUnpadded, z85, b91, cryptB64, dna, dna.toLowerCase(), binUnpadded, doubled, b45, b62, crockford, crockford.toLowerCase(), zbase32, b36, b36.toUpperCase(), b10, b32Reversed, b32Reversed.toLowerCase(), pairSwap, ...deinterleave, ...rotations, ...chunkRev, ...blockSwap, ...rot94, dblB64, dblB64.replace(/=+$/, ''), b64OfHex, b64OfHex.replace(/=+$/, ''), hexOfB64, dblHex, ...caesar, decBytes, binBytes, octEscapes].filter((x) => x.length >= 8)
      : [];
    const out = { b64Forms, hex, reversed, hexReversed, hexOfReversed, b64OfReversed, b64Reversed, derivedForms, morse, braille };
    if (derivedFormsCache.size >= 8) derivedFormsCache.clear();
    derivedFormsCache.set(cacheKey, out);
    return out;
};

// سر ملصوق بالغلط في حقل عرض (عنوان/اسم بـSQL يدوي) كان يتبث لكل
// مشاهد ويفتح التسجيل (تدريب 05:26 منفذ): كل حقل عرض قناة خروج،
// والمطابق لقيمة سر بيئة معروف يُحجب عند حد القراءة ويُعلن في اللوج.
const NAMED_ENTITIES = { sol: '/', commat: '@', hyphen: '-', lowbar: '_', period: '.', colon: ':', semi: ';', equals: '=', plus: '+', percnt: '%', num: '#', dollar: '$', excl: '!', quest: '?', ast: '*', lpar: '(', rpar: ')', lsqb: '[', rsqb: ']', lcub: '{', rcub: '}', verbar: '|', bsol: '\\', quot: '"', apos: "'", lt: '<', gt: '>', amp: '&', grave: '`', hat: '^', tilde: '~', comma: ',' }; // كيانات مسماة لرموز ASCII داخل سر (مراجعة 21:26)
export const scrubSecrets = (env, text) => {
  // display_name BLOB صار «[object ArrayBuffer]» في كل شاشة (مراجعة
  // 17:56): غير النصي/الرقمي فراغ، وsafeName يحوّله «بدون اسم».
  if (typeof text !== 'string' && typeof text !== 'number' && typeof text !== 'bigint') return '';
  // اسم مليون حرف كان يحوّل كله قبل قصّ safeName فيكلّف ثواني كل جلب
  // (تدريب 08:26 منفذ): سقف قبل التحويلات، والسر بعد منطقة العرض لا
  // يُعرض أصلًا لأن الناتج نفسه مقصوص، وبياض بادئ طويل لا يخفي سرًا.
  let out = String(text ?? '').replace(/^\s+/, '').slice(0, 8192);
  // سر مقسوم ببياض/محرف صفري أو مرمّز percent أو رقمي النوع فلت من
  // المطابقة الحرفية واتبث قابلًا للتركيب (تدريب+مراجعة 05:56): الكشف
  // على الصيغة المطبّعة، وعند الإصابة يُحجب الحقل كله لا الجزء بس.
  // مجموعة تجريد ناقصة مرّرت U+2060/U+00AD/U+FE0F وعلامات تركيب
  // وfullwidth بلا NFKC (مراجعة 07:56 منفذة): نفس تطبيع nameKeyOf.
  // NFD قبل التجريد: NFKC أولًا يركّب A+U+0301 في حرف واحد فتختفي
  // العلامة ويتغير الحرف فلا تطابق (فحص 07:56).
  const squash = (s) => s.normalize('NFD')
    // تطويل U+0640 حرف Lm لا علامة فبقي فاصلًا يخفي السر المقسوم به
    // وحده بين كل الفواصل المجرّبة (تدريب 15:26): يُجرَّد كـnameKeyOf.
    .replace(/[\s\p{Default_Ignorable_Code_Point}\p{M}\u00AD\u0640]/gu, '')
    .normalize('NFKC');
  // ترميز percent مزدوج وكيانات HTML رقمية مرّت بفكّ واحد (مراجعة
  // 06:26 منفذة): فكّ متكرر بحدّ وكيانات عشرية/ست عشرية قبل المطابقة.
  // تركيب entity->percent (&#37;41...) عدّى لأن فك percent كان قبل
  // الكيانات بلا إعادة (مراجعة 08:26 منفذة): فكّ متناوب بحدّ للصيغتين
  // معًا لحد نقطة ثابتة.
  let decoded = out;
  for (let i = 0; i < 4; i += 1) {
    let next = decoded;
    // % شاردة واحدة كانت توقف فك percent كله فيمر السر المرمّز قابلًا
    // للفك (مراجعة 15:26): فك التسلسلات الصالحة فقط واترك الشاردة.
    next = next.replace(/%[0-9a-fA-F]{2}/g, (m) => {
      try { return decodeURIComponent(m); } catch { return m; }
    });
    next = next
      .replace(/&#(x[0-9a-fA-F]+|\d+);?/g, (m, code) => {
        const n = code[0] === 'x' ? parseInt(code.slice(1), 16) : Number(code);
        return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
      })
      .replace(/\\U([0-9a-fA-F]{8})/g, (m, code) => { const n = parseInt(code, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : m; }) // هروب بايثون \\U00000041 فلت (مراجعة 00:56)
      .replace(/\\u([0-9a-fA-F]{4})/g, (m, code) => String.fromCharCode(parseInt(code, 16)))
      .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (m, code) => {
        const n = parseInt(code, 16);
        return n <= 0x10ffff ? String.fromCodePoint(n) : m;
      })
      .replace(/\\x([0-9a-fA-F]{2})/g, (m, code) => String.fromCharCode(parseInt(code, 16)))
      .replace(/\\([0-7]{3})/g, (m, code) => String.fromCharCode(parseInt(code, 8))) // هروب ثماني \101 فلت (مهمة 791)
      .replace(/\bU\+([0-9a-fA-F]{4,6})\b/g, (m, code) => { const n = parseInt(code, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : m; }) // U+0041 فلت (مهمة 791)
      .replace(/\\([0-9a-fA-F]{1,6}) ?/g, (m, code) => { const n = parseInt(code, 16); return n >= 1 && n <= 0x10ffff ? String.fromCodePoint(n) : m; }) // هروب CSS \53 فلت (مراجعة 21:26)
      .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m); // كيانات مسماة &sol; وكبيرة &SOL; فلتتا بلا طي حالة (مراجعة 21:26+00:56)
    if (next === decoded) break;
    decoded = next;
  }
  const entityDecoded = decoded;
  // محارف وسم U+E0000+ASCII ترميز إخفاء: التجريد في squash محاها فمرّ
  // سر كامل غير مرئي في اسم (تدريب 13:56): فكّها صيغة مقارنة مستقلة.
  const tagDecoded = out.replace(/[\u{E0001}-\u{E007E}]/gu, (c) => String.fromCharCode(c.codePointAt(0) - 0xE0000));
  const forms = [out, squash(out), decoded, squash(decoded), entityDecoded, squash(entityDecoded), tagDecoded, squash(tagDecoded)];
  // تبديل حالة الأحرف وأرقام عربية مشرقية تحويل قابل للعكس فلت من الحجب
  // (تدريب 16:56): مقارنة بالمكافئ القانوني المطوي قبل عائلة الترميزات.
  // طي نظامين فقط فاتته الديوناكرية/البنغالية/التايلاندية فاتبث سر
  // قابل للفك (تدريب+مراجعة 01:56): foldNd الواحد لكل الأسطح.
  const foldSecret = (s) => foldSmallCaps(foldHomoglyphs(foldNd(String(s).normalize('NFKC').toLowerCase().replace(/[\u{1F1E6}-\u{1F1FF}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F1E6)).replace(/[\u{1F150}-\u{1F169}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F150)).replace(/[\u{1F170}-\u{1F189}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F170)) /* مربعة سالبة 🅰 فلتت كالدائرية قبلها (مراجعة 02:26) */))); // سالبة دائرية 🅐 لا تطويها NFKC فاتبث السر مقروءًا (تدريب 00:56) // هجاء مؤشرات إقليمية 🇦🇧 فلت (مراجعة 21:56) // small-caps مرّ بلا حجب (مراجعة 18:26) // توأم سيريلي/يوناني بصري مرّ بلا حجب (تدريب 17:56)
  const foldedForms = forms.map(foldSecret);
  for (const k of ['ADMIN_TOKEN','VIEW_TOKEN','WEBHOOK_SECRET','BOT_TOKEN']) {
    const raw = env?.[k];
    const v = (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'bigint')
      ? String(raw).trim() : '';
    // base64 السر وسر قصير يساوي الحقل كله مرّا (مراجعة 06:26): صيغ
    // base64 قياسية وurl-safe بلا حشو، ومساواة كاملة مهما قصُر السر.
    // Buffer غير موجود في Workers بلا nodejs_compat فحجب base64 كان
    // ميتًا في الإنتاج وحيًا في اختبارات Node بس (مراجعة 06:56 منفذة):
    // btoa على بايتات TextEncoder في البيئتين، ومعه hex والعكس وتقسيم
    // بفواصل ترقيم (نفس المراجعة) — كلها صيغ قابلة لإعادة التركيب.
    // سر بيئة ضخم ملصوق كان يوقع الحجب كله RangeError بنشر البايتات
    // وسائط (مراجعة 08:26 منفذة): btoa على دفعات، وصيغ مشتقة لسر
    // فوق سقف معلن تُتخطى وتبقى المطابقة الحرفية/المطبّعة.
    const { b64Forms, hex, reversed, hexReversed, hexOfReversed, b64OfReversed, b64Reversed, derivedForms, morse } = derivedSecretForms(k, v);
    const punctSquash = (s) => squash(s).replace(/[.\-_/\\|:;,]/g, '');
    // تركيب ترميز+فواصل (%41.%62...) فلت لأن تجريد الفواصل على الخام بس
    // لا على الصيغ المفكوكة (مراجعة 08:56): التجريد على كل صيغة.
    const punctForms = forms.map(punctSquash);
    // سر مفصول بإيموجي/•/★/~/* أو حرف عربي مرّ قابلًا للتركيب لأن قائمة
    // الفواصل معدودة (تدريب 22:26 منفذ): المطابقة على الجوهر الأبجدي
    // الرقمي وحده، أي فاصل مهما كان يسقط من الطرفين.
    const coreSquash = (x) => foldSecret(squash(x)).replace(/[^\p{L}\p{N}]/gu, '');
    const coreForms = forms.map(coreSquash);
    // فاصل حرف عربي (و) حرفٌ في الجوهر فيبقى: لو السر نفسه بلا عربي،
    // صيغة بلا حروف عربية تكشفه ولا تحجب اسمًا عربيًا سليمًا (تدريب 22:26)
    const coreNoArabic = coreForms.map((f) => f.replace(/\p{Script=Arabic}/gu, ''));
    // نصفا سر في حقلين اتبثا قابلين للتركيب (مراجعة 14:56): أي حقل
    // مقطع متصل طويل من سر يُحجب وحده.
    const seg = out.trim();
    // إبرة فارغة/قصيرة بعد الطي تطابق كل حقل (مراجعة 05:56): حد أدنى للإبرة نفسها
    if (v.length >= 4 && ((foldSecret(v).length >= 4 && foldedForms.some((f) => f.includes(foldSecret(v))))
      || (seg.length >= 12 && foldSecret(seg).length >= 4 && foldSecret(v).includes(foldSecret(seg))))) {
      console.error('display field contained env secret, redacted:', k);
      return '«محجوب»';
    }
    if ((seg.length >= 12 && v.includes(seg)) || (v && out.trim() === v)
      || (v.length >= 4 && (forms.some((f) => f.includes(v) || (squash(v).length >= 4 && f.includes(squash(v))) || (reversed && (f.includes(reversed) || (squash(reversed).length >= 4 && f.includes(squash(reversed)))))
          || b64Forms.some((b) => b.length >= 8 && f.includes(b))
          || (hex.length >= 8 && f.toLowerCase().includes(hex))
          || (hexReversed.length >= 8 && f.toLowerCase().includes(hexReversed))
          || (hexOfReversed.length >= 8 && f.toLowerCase().includes(hexOfReversed))
          || (b64OfReversed.length >= 8 && f.includes(b64OfReversed)))
        // سر منخفض التنوع تجريده فارغ/قصير فحجب كل الأسماء (مراجعة 05:56): إبرة >=8
        || (punctSquash(v).length >= 8 && punctForms.some((f) => f.includes(punctSquash(v))))
        || (coreSquash(v).length >= 4 && coreForms.some((f) => f.includes(coreSquash(v))))
        || (coreSquash(v).length >= 4 && !/\p{Script=Arabic}/u.test(v)
            && coreNoArabic.some((f) => f.includes(coreSquash(v))))
        // base64 مفصول بشرطات ومعكوس مرّا لأن تجريد الفواصل لم يطبق
        // عليهما (مراجعة 07:56): نفس التجريد على كل صيغة مشتقة.
        || b64Forms.some((b) => b.length >= 8 && punctSquash(b).length >= 8 && punctForms.some((f) => f.includes(punctSquash(b))))
        || b64Reversed.some((b) => b.length >= 8 && punctSquash(b).length >= 8 && punctForms.some((f) => f.includes(punctSquash(b))))
        || derivedForms.some((b) => (b.length >= 4 && forms.some((f) => f.includes(b) || f.toLowerCase().includes(b.toLowerCase())))
          || (punctSquash(b).length >= 8 && punctForms.some((f) => f.toLowerCase().includes(punctSquash(b).toLowerCase()))))
        // hex بفواصل نقطتين ومعكوس مفصول بشرطات فلتا (مراجعة 07:26):
        // نفس تجريد الفواصل على صيغتي hex والعكس لا الخام بس.
        || (hex.length >= 8 && punctForms.some((f) => f.toLowerCase().includes(hex)))
        // مشتقة مفصولة بفاصل غير ترقيمي (★/🌙) فلتت لأن الجوهر للخام بس
        // (مراجعة 04:56 منفذة): جوهر المشتقات يقارن بجوهر الحقل.
        || [...b64Forms, hex, hexReversed, hexOfReversed, b64OfReversed, ...b64Reversed, ...derivedForms]
          .some((b) => coreSquash(b).length >= 8 && (coreForms.some((f) => f.includes(coreSquash(b)))
            || coreNoArabic.some((f) => f.includes(coreSquash(b))))) // بوابة عربي-الخام منعت مشتقة سر عربي مفصولة بعربي (مراجعة 05:26)
        || (morse && forms.some((f) => { const mf = f.replace(/•/g, '.').replace(/[−–—]/g, '-').replace(/[\/_]/g, ' '); return mf.includes(morse) || squash(mf).includes(squash(morse)); })) // مورس بفاصل / أو _ أو •/− أفلت (مراجعة 18:26)
        || (reversed && punctSquash(reversed).length >= 8 && punctForms.some((f) => f.includes(punctSquash(reversed))))))) {
      console.error('display field contained env secret, redacted:', k);
      return '«محجوب»';
    }
    // سر مُداخل بحرف حشو بين كل حرفين عدّى الحجب وفكّه حرف-واترك-حرف
    // (تدريب 22:56): متتاليات خطوة 2 و3 من جوهر الحقل ضد جوهر السر.
    const coreV = coreSquash(v);
    if (coreV.length >= 8) {
      for (const f of coreForms) {
        for (const step of [2, 3, 4, 5, 6, 7] /* خطوة 6/7 فلتتا بسقف معلن (مراجعة 01:56) */) { // خطوة 4/5 فلتتا بسقف معلن (مراجعة 00:56)
          for (let off = 0; off < step; off += 1) {
            let subSeq = '';
            for (let i = off; i < f.length; i += step) subSeq += f[i];
            if (subSeq.includes(coreV)) {
              console.error('display field contained interleaved env secret, redacted:', k);
              return '«محجوب»';
            }
          }
        }
      }
    }
  }
  return out;
};

// سر مقسوم 11+11+11 على أسماء مشاركين مرّ كل مقطع تحت عتبة الحقل
// الواحد واتبث قابلًا للتركيب (تدريب 00:56): الفحص على الحمولة
// المجمّعة أيضًا، لا كل حقل وحده.
export const containsJoinedSecret = (env, fields) => {
  // فك percent/كيانات/هروب في المجمّع كالمفرد: «%41bCd…»+بقية السر مرّا
  // قابلين لإعادة البناء لأن core لم يفكّ (تدريب 23:56).
  const decodeJoined = (s) => { let d = String(s ?? ''); for (let i = 0; i < 4; i += 1) { const n = d.replace(/%[0-9a-fA-F]{2}/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } }).replace(/&#(x[0-9a-fA-F]+|\d+);?/g, (m, c) => { const v = c[0] === 'x' ? parseInt(c.slice(1), 16) : Number(c); return v >= 0 && v <= 0x10ffff ? String.fromCodePoint(v) : m; }).replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (m, c) => { const v = parseInt(c, 16); return v <= 0x10ffff ? String.fromCodePoint(v) : m; }).replace(/\\u([0-9a-fA-F]{4})/g, (m, c) => String.fromCharCode(parseInt(c, 16))).replace(/\\U([0-9a-fA-F]{8})/g, (m, c) => { const v = parseInt(c, 16); return v <= 0x10ffff ? String.fromCodePoint(v) : m; }).replace(/\\x([0-9a-fA-F]{2})/g, (m, c) => String.fromCharCode(parseInt(c, 16))).replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m); if (n === d) break; d = n; } return d; };
  const core = (s) => foldSmallCaps(foldHomoglyphs(foldNd(decodeJoined(s).normalize('NFKC').toLowerCase().replace(/[\u{1F1E6}-\u{1F1FF}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F1E6)).replace(/[\u{1F150}-\u{1F169}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F150)).replace(/[\u{1F170}-\u{1F189}]/gu, (c) => String.fromCharCode(97 + c.codePointAt(0) - 0x1F170)) /* مربعة سالبة 🅰 فلتت كالدائرية قبلها (مراجعة 02:26) */))).replace(/[^\p{L}\p{N}]/gu, ''); // مؤشرات/سالبة دائرية مجمّعة كالمفرد (تدريب 00:56) // small-caps مجمّع كالمفرد (مراجعة 18:26) // توأم بصري مجمّع كالمفرد (تدريب 17:56)
  const cores = fields.map(core).filter(Boolean);
  // مقسوم زوجي/فردي عدّى الفحص المجمّع (تدريب 22:56): فك تداخل
  // خطوة 2/3 لكل حقل يدخل الجوهر المجمّع كمان.
  for (const c of [...cores]) {
    for (const step of [2, 3, 4, 5, 6, 7] /* خطوة 6/7 فلتتا بسقف معلن (مراجعة 01:56) */) for (let off = 0; off < step; off += 1) { // خطوة 4/5 مجمّعة كالمفرد (مراجعة 00:56)
      let s = ''; for (let i = off; i < c.length; i += step) s += c[i];
      if (s.length >= 4) cores.push(s);
    }
  }
  // زوجي في حقل وفردي في آخر: إعادة تداخل كل زوج حقول بالترتيبين
  const baseCores = [...new Set(fields.map(core).filter(Boolean))]; // حقول مكررة ضخّمت الزوجي تربيعيًا (تدريب 06:26)
  for (const a of baseCores) for (const b of baseCores) {
    let s = '';
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) s += (a[i] ?? '') + (b[i] ?? '');
    if (s.length >= 8) cores.push(s);
  }
  // لا خروج مبكر عند فراغ الجوهر: برايل جوهره فارغ وحقوله تحمل السر (تدريب 18:26)
  for (const k of ['ADMIN_TOKEN','VIEW_TOKEN','WEBHOOK_SECRET','BOT_TOKEN']) {
    const raw = env?.[k];
    const v = (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'bigint') ? String(raw).trim() : '';
    const cv = core(v);
    if (cv.length < 12) continue;
    if (cv.length > 4096) { console.error('env secret absurdly long, joined check capped:', k); continue; } // سر 64k = 204ms لكل جلب (مراجعة 13:26)
    // بناء كل الأزواج تربيعي (2000 اسم = ثوانٍ في كل جلب) وفاته تبديل
    // ثلاثي B+A+C (تدريب+مراجعة 01:56): تقطيع DP على مواضع السر،
    // القطعة مقطع من حقل بحد أدنى 4 (حرف-بحرف من أسماء سليمة لا يحجب)،
    // وإعادة استعمال الحقل مسموحة لأن المشاهد ينسخ المقطع مرتين.
    // بلا سقف طول قطعة: سر عبثي 16k حرف = 4.3 ثانية في كل جلب لوحة
    // (مراجعة 08:26). قطعة أطول من أطول حقل لا تطابق أصلًا.
    // نصفا base64/hex على حقلين مرّا لأن الهدف كان الخام بس (تدريب 14:56)
    const derivedJoined = derivedSecretForms(k, v);
    if (derivedJoined.braille && fields.join('').replace(/\s/g, '').includes(derivedJoined.braille)) return true; // برايل مقسوم على حقلين (تدريب 18:26)
    // نصفا DNA/base32 على حقلين مرّا لأن الأهداف خام/b64/hex فقط
    // (مراجعة 19:56): جوهر كل صيغة مشتقة هدف مجمّع أيضًا.
    const targets = [cv, core(derivedJoined.b64Forms[0] ?? ''), core(derivedJoined.hex),
      ...derivedJoined.derivedForms.map(core)]
      .filter((t, idx, a) => t.length >= 12 && a.indexOf(t) === idx);
    for (const cv of targets) {
    const maxPiece = cores.reduce((m, c) => Math.max(m, c.length), 0); // نشر مصفوفة ضخمة رمى RangeError (تدريب 06:26)
    const reach = new Array(cv.length + 1).fill(false);
    reach[0] = true;
    for (let pos = 0; pos < cv.length; pos += 1) {
      if (!reach[pos]) continue;
      for (let end = pos + 4; end <= Math.min(cv.length, pos + maxPiece); end += 1) {
        if (end < cv.length && end - pos < 4) continue;
        const piece = cv.slice(pos, end);
        if (cores.some((c) => c.includes(piece))) reach[end] = true;
      }
      // قطعة أخيرة قصيرة بعد مقاطع طويلة: الباقي كله مقطع من حقل
      if (cv.length - pos < 4 && cores.some((c) => c.includes(cv.slice(pos)))) reach[cv.length] = true;
      // مقاطع 2-3 أحرف كحقول كاملة بالضبط فلتت تحت عتبة 4 وأعادت بناء
      // السر بترتيبها (تدريب 04:26): الحقل الكامل القصير قطعة، أما مقطع
      // 3 من اسم طويل فلا يحجب أسماء سليمة.
      for (const len of [2, 3]) {
        if (pos + len <= cv.length && cores.includes(cv.slice(pos, pos + len))) reach[pos + len] = true;
      }
    }
    if (reach[cv.length]) {
      console.error('display fields joined contained env secret, redacted:', k);
      return true;
    }
    }
  }
  return false;
};

// طيّ مفتاح إعدادات بمراحل CTE: تعبير replace متداخل واحد (52 كامل عرض
// + تجريد) رمى parser stack overflow على SQLite 3.45 فكل جلب لوحة يقع
// لو حد D1 قريب منه (مراجعة 02:26)؛ كل مرحلة 9 استبدالات بس.
const settingsKeyFoldCte = () => {
  const reps = [];
  for (let i = 0; i < 26; i += 1) {
    reps.push([0xFF21 + i, String.fromCharCode(97 + i)]);
    reps.push([0xFF41 + i, String.fromCharCode(97 + i)]);
  }
  // قائمة Cf كاملة تقريبًا: U+2061/U+202A/U+180E في مفتاح إعدادات لا
  // يُجلب ولا يُشخَّص فيُتجاهل قصد الإخفاء صامتًا (مراجعة 05:56)
  for (const cp of [0x00AD,0x034F,0x061C,0x115F,0x1160,0x17B4,0x17B5,0x180B,0x180C,0x180D,0x180E,0x180F,0x200B,0x200C,0x200D,0x200E,0x200F,0x202A,0x202B,0x202C,0x202D,0x202E,0x2060,0x2061,0x2062,0x2063,0x2064,0x2066,0x2067,0x2068,0x2069,0x206A,0x206B,0x206C,0x206D,0x206E,0x206F,0x3164,0xFE00,0xFE01,0xFE02,0xFE03,0xFE04,0xFE05,0xFE06,0xFE07,0xFE08,0xFE09,0xFE0A,0xFE0B,0xFE0C,0xFE0D,0xFE0E,0xFE0F,0xFEFF,0xFFA0,0xFFF0,0xFFF1,0xFFF2,0xFFF3,0xFFF4,0xFFF5,0xFFF6,0xFFF7,0xFFF8,0xFFF9,0xFFFA,0xFFFB,0x0600,0x0601,0x0602,0x0603,0x0604,0x0605,0x06DD,0x070F,0x0890,0x0891,0x08E2,0x2065,0x13430,0x13431,0x13432,0x13433,0x13434,0x13435,0x13436,0x13437,0x13438,0x1BCA0,0x1BCA1,0x1BCA2,0x1BCA3,0x1D173,0x1D174,0x1D175,0x1D176,0x1D177,0x1D178,0x1D179,0x1D17A,0xE0001]) reps.push([cp, '']);
  for (let cp = 0xE0020; cp <= 0xE007F; cp += 1) reps.push([cp, '']); // وسم U+E0061 في مفتاح إعدادات (مراجعة 05:56)
  reps.push([0xE0000, '']); for (let cp = 0xE0100; cp <= 0xE01EF; cp += 1) reps.push([cp, '']); // محددات تنويع/وسم U+E0100 في مفتاح إخفاء لا يُجلب ولا يُشخَّص (مراجعة 06:26)
  let cte = 's0 AS (SELECT key, value, key AS k FROM settings)';
  let stage = 0;
  for (let i = 0; i < reps.length; i += 9) {
    stage += 1;
    let expr = 'k';
    for (const [cp, to] of reps.slice(i, i + 9)) expr = `replace(${expr}, char(${cp}), '${to}')`;
    cte += `, s${stage} AS (SELECT key, value, ${expr} AS k FROM s${stage - 1})`;
  }
  return { cte, last: `s${stage}` };
};

export async function getSettings(env) {
  // قراءة كل الصفوف كانت تجلب مفاتيح ugen:* المتراكمة بلا حذف في كل جلب
  // لوحة (مراجعة 21:26 منفذة بـ504 صفوف): المفاتيح المعروفة بس.
  // مفتاح بمسافة أخيرة/حالة مختلفة ابتُلع قصد إخفائه (تدريب 18:56):
  // الترشيح نفسه متسامح والمفتاح يُطبَّع لقانوني قبل أي تشخيص.
  const fold = settingsKeyFoldCte();
  const results = assertD1Read(await env.DB.prepare(
    `WITH ${fold.cte} SELECT key, value FROM ${fold.last} WHERE lower(trim(k, ${SQL_WS} || '.')) IN ('title','showstreaks','showtable','showrecordcard','start_date','show_streaks','show-streaks','show streaks','show_table','show-table','show table','show_record_card','show-record-card','show record card','startdate','start-date','start date')` // كامل عرض/خفي/مركّب يُجلب للتشخيص أو التطبيق (00:56/01:26/02:26)
  ).all(), 'settings').map((r) => {
    const dk = dbText(r.key); // القيمة BLOB تبقى نوعًا فاسدًا معلنًا كسياسة 17:56، المفتاح وحده يُفك
    return { ...r,
      key: dk == null ? r.key : (({ title: 'title', showstreaks: 'showStreaks', showtable: 'showTable', showrecordcard: 'showRecordCard', start_date: 'start_date' })[dk.normalize('NFKC').replace(/[\u{E0000}\u{E0100}-\u{E01EF}]/gu, '').trim().toLowerCase()] ?? dk) }; // توأم JS لطي SQL لمحددات التنويع (مراجعة 06:26) // مفتاح BLOB لقصد إخفاء ضاع (مراجعة 03:26)
  });
  // صفوف settings مكررة (قاعدة بلا PK): آخر-يكسب رهينة ترتيب الصفوف
  // (مراجعة 10:56 منفذة): المتطابق يُطوى والمتعارض يسقط للافتراضي معلنًا.
  const raw = {}; const conflictKeys = new Set();
  // قيمة غير نصية (BLOB/رقم من قاعدة بلا affinity) كانت تسقط أو
  // تتحول String() صامتًا فالعنوان يرجع افتراضيًا وshow* ينطفئ بلا
  // تفسير (مراجعة 17:56): علم نوع فاسد صريح يصل المشرف/المالك.
  const typeInvalidKeys = new Set(); const nearMatchKeys = new Set();
  for (const r of results) {
    if (!['title','showStreaks','showTable','showRecordCard','start_date'].includes(r.key)) { const strippedKey = String(r.key).normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '').trim(); nearMatchKeys.add(({ title: 'title', showstreaks: 'showStreaks', showtable: 'showTable', showrecordcard: 'showRecordCard', start_date: 'start_date' })[strippedKey.toLowerCase().replace(/[\s_\-.]+/g, '') === 'startdate' ? 'start_date' : strippedKey.toLowerCase().replace(/[\s_\-.]+/g, '')] ?? strippedKey); console.error('settings near-match key ignored:', r.key); continue; } // show_streaks/startDate كانت لا تُجلب ولا تُشخَّص (مراجعة 14:56) // مفتاح بـU+2060/U+00AD/U+2061 اختفى أو شُخّص مشوّهًا (مراجعة 20:26 و05:56)
    if (typeof r.value !== 'string') {
      typeInvalidKeys.add(r.key);
      console.error('settings value non-text type:', r.key);
    }
    if (conflictKeys.has(r.key)) continue;
    if (r.key in raw && (typeof raw[r.key] !== typeof r.value || String(raw[r.key]) !== String(r.value))) { // 123 و'123' رهينة ترتيب بلا تعارض (مراجعة 04:56)
      conflictKeys.add(r.key); delete raw[r.key];
      console.error('settings duplicate conflict dropped:', r.key);
      continue;
    }
    raw[r.key] = r.value;
  }
  // تعارض صفوف مكررة لمفتاح إظهار سقط للافتراضي «إظهار» فانكشفت
  // السلاسل رغم صف يقول إخفاء (مراجعة 16:26): فشل مغلق كالقيمة المجهولة.
  // قيمة إظهار «١» من جدول عربي أخفت العنصر صامتًا و«ture» بلا أي علم
  // (تدريب 21:26 منفذ): طي أرقام عربية/مشرقية كـbase_streak، والمجهول
  // غير الفارغ علم تشخيص يصل المالك مع بقاء الفشل مغلقًا.
  const boolInvalidKeys = new Set();
  const bool = (key) => {
    if (conflictKeys.has(key)) return false;
    if (raw[key] === undefined) return SETTING_DEFAULTS[key];
    const v = foldNd(String(raw[key]).trim().normalize('NFKC').toLowerCase()); // Nd غير عربية وｔｒｕｅ أخفيا بتشخيص ناقص (مراجعة 01:26)
    if (['1', 'true', 'yes', 'on', 'نعم', 'صح', 'شغال', 'ظاهر', 'ظاهرة', 'إظهار', 'اظهار', 'مفعل', 'مفعّل', 'مفعلة', 'مفعّلة'].includes(v)) return true; // قيم إظهار طبيعية أخفت بتشخيص (مراجعة 01:26)
    if (['0', 'false', '', 'no', 'off', 'لا', 'مخفي', 'مخفية', 'إخفاء', 'اخفاء', 'معطل', 'معطلة', 'معطّلة'].includes(v)) return false;
    boolInvalidKeys.add(key);
    console.error('settings bool value unknown, hidden:', key);
    return false;
  };
  return {
    // عنوان بسطر جديد زوّر سطر اكتمال في /board (مراجعة 16:26 منفذة):
    // تعقيم عند حد القراءة فيُحمى كل مستهلك، ومسافات فقط = الافتراضي.
    title: typeof raw.title === 'string' && raw.title.trim() ? safeName(scrubSecrets(env, raw.title)) : SETTING_DEFAULTS.title,
    showStreaks: bool('showStreaks'),
    showTable: bool('showTable'),
    showRecordCard: bool('showRecordCard'),
    settingsBoolInvalidKeys: [...boolInvalidKeys],
    // تاريخ بداية التسجيل على اللوحة: إعداد يضبطه المالك، فارغ = كل السجلات.
    // قيمة غير تاريخ (سر ملصوق) كانت تخرج خامًا في رد اللوحة لكل
    // مشاهد (مراجعة 07:26 منفذة): تاريخ صالح فقط وإلا فارغ معلن.
    startDate: (() => {
      const sd = typeof raw.start_date === 'string' ? raw.start_date.trim() : '';
      if (sd && !isValidDateString(sd)) { console.error('settings start_date invalid, ignored'); return ''; }
      return sd;
    })(),
    // قيمة فاسدة ابتُلعت في اللوج بس فكل الأسطح سقطت للبداية الثابتة
    // والمالك لا يعرف (مراجعة 10:26): علم صريح يصل لشاشة المالك.
    // تعارض مكرر/blob ابتُلع بلا علم عكس الفاسد النصي (مراجعة 14:56)
    startDateInvalid: conflictKeys.has('start_date')
      || (raw.start_date !== undefined && typeof raw.start_date !== 'string')
      || (typeof raw.start_date === 'string' && raw.start_date.trim() !== ''
        && !isValidDateString(raw.start_date.trim())),
    // صالح الصيغة خارج النطاق (قبل البداية أو مستقبلي بخطأ سنة) ابتُلع
    // بلا تحذير والتذكيرات وقفت خضراء (تدريب 13:26): علم نطاق صريح.
    settingsConflictKeys: [...conflictKeys],
    settingsTypeInvalidKeys: [...typeInvalidKeys],
    settingsNearMatchKeys: [...nearMatchKeys],
    startDateOutOfRange: (() => {
      const sd = typeof raw.start_date === 'string' ? raw.start_date.trim() : '';
      return isValidDateString(sd) && (sd < INITIATIVE_START || sd > cairoNowParts().date) ? sd : '';
    })(),
  };
}

// طيّ المكرر المتطابق وعزل المتعارض لهوية واحدة: «الكل حاضر» كان
// يعدّ الصفوف لا الأشخاص بعد عزل العرض/الكتابة الفردية (مراجعة+تدريب
// 08:26 منفذان). الحقول المقارنة هي الموجودة في الصف فعلًا.
export const dedupeParticipants = (rows) => {
  const byId = new Map(); const conflicts = new Set();
  for (const p of rows) {
    if (!Number.isSafeInteger(p.id) || p.id <= 0) { console.error('participant invalid id dropped in dedupe:', typeof p.id); continue; } // إسقاط صامت بلا عدّاد (تدريب 01:26)
    const prev = byId.get(p.id);
    if (!prev) { byId.set(p.id, p); continue; }
    // دلالة BLOB واحدة في كل الأسطح (مراجعة 17:56): صف اسم غير نصي
    // جنب صف نصي لنفس id يُطوى للصالح لو باقي الحقول متطابقة، وBLOB
    // وحده (أو متعارض الحقول) معزول لا يُكتب له من أي سطح.
    const nameSame = !('name' in prev && 'name' in p)
      || (typeof prev.name === 'string' && typeof p.name === 'string'
        ? prev.name === p.name
        : typeof prev.name === 'string' || typeof p.name === 'string');
    const same = nameSame
      && ['base_streak', 'sort'].every((k) => !(k in prev && k in p) || String(prev[k]) === String(p[k]));
    if (!same) { conflicts.add(p.id); console.error('participant duplicate conflict dropped:', p.id); continue; }
    if (typeof prev.name !== 'string' && typeof p.name === 'string') byId.set(p.id, p); // الصالح يكسب الطيّ
  }
  return [...byId.values()].filter((p) => !conflicts.has(p.id)
    && (typeof p.name === 'string' || !('name' in p)));
};

/** بيانات اللوحة كاملة بصيغة الـ API (من غير serverDate؛ دي بيضيفها index.js). */
export async function getBoardData(env) {
  const [participantsRes, recordsRes, settings] = await Promise.all([
    env.DB.prepare(
      // active شاذ ('yes'/2) رشّحه WHERE قبل العزل فاختفى مشارك واكتمل
      // اليوم كذبًا (مراجعة 16:26): كل الصفوف وتصنيفها في JS.
      'SELECT id, name, base_streak, sort, active FROM participants ORDER BY sort IS NULL, sort, id',
    ).all(),
    env.DB.prepare(
      // هوية السجل من صف المشارك القانوني لا r.participant_id النصي
      // ('01' غائب اختفى من الويب فقلبه «الكل حاضر» بلا تأكيد، مراجعة
      // 16:26). ترشيح النشط/المعزول في JS بـvalidIds.
      // LEFT JOIN: سجل يتيم بلا صف مشارك كان يختفي بالـJOIN بلا عدّاد
      // فيبدو اليوم مكتملًا فوق شبح (مراجعة 17:56). الخام يفرّق الشبح
      // عن المعطّل (المعطّل له صف فيصل participant_id ويرشّح بـvalidIds).
      `SELECT r.date, p.id AS participant_id, r.participant_id AS raw_participant_id, r.status
         FROM records r LEFT JOIN participants p ON p.id = r.participant_id OR CAST(p.id AS TEXT) = CAST(r.participant_id AS TEXT)
        ORDER BY r.date`,
    ).all(),
    getSettings(env),
  ]);

  assertD1Read(participantsRes, 'participants');
  assertD1Read(recordsRes, 'records');
  // مشارك بمعرّف صفر/سالب (استيراد/استعادة) كان يمنع اكتمال اليوم
  // للأبد ولا يُسجَّل من أي باب (تدريب 20:26 منفذ): عزل عند حد القراءة
  // وإعلان في اللوج بدل تمريره لكل مستهلك مانعًا صامتًا.
  const invalidIds = new Set(); // صفّان بنفس المعرّف الفاسد هوية شبح واحدة لا اثنتان (مراجعة 14:26)
  const conflictParticipantIds = new Set();
  // تشخيص معزول {id,reason} للمالك/المشرف فقط (مراجعة 17:56): العدد
  // وحده بلا id/سبب خلّى الإصلاح تخمينًا. لا يخرج للمشاهد (index.js).
  const isolatedDiagnostics = []; const diagSeen = new Set(); let blobSeq = 0;
  const diagnose = (id, reason) => {
    // معرّف خام بسطر جديد/سر/BLOB خرج في تشخيص المالك (مراجعة 18:56):
    // رقمي آمن بس، وغيره وصف نوع ثابت بلا محتوى.
    const safeId = Number.isSafeInteger(id) ? id
      : (typeof id === 'string' && /^-?\d{1,15}$/.test(id.trim())) ? Number(id.trim())
      : (id && typeof id === 'object') ? 'blob-id' : 'non-numeric-id';
    // مفتاح الترشيح/إزالة التكرار هو الخام لا الآمن: '007' صار 7 فأسقطه
    // مرشّح العدد، وx1/y2 انطويا في وسم واحد فقلّ التشخيص عن العدد
    // المعلن (مراجعة 19:26). الخام داخلي ولا يخرج في الرد.
    const rawKey = (typeof id === 'string' || typeof id === 'number') ? String(id) : `blob#${blobSeq++}`;
    const k = `${rawKey}|${reason}`;
    if (!diagSeen.has(k)) { diagSeen.add(k); isolatedDiagnostics.push({ id: safeId, reason, rawKey }); }
  };
  // دلالة BLOB واحدة (مراجعة 17:56): معطّل لا يُعزل ولو اسمه BLOB،
  // وBLOB جنب نصي نشط لنفس id يُطوى للصالح بلا عدّ معزول، وBLOB وحده
  // نشطًا معزول. عزل الاسم قبل فحص active كان يعدّ المعطّل والمرئي.
  const textActiveRows = new Map();
  for (const p of participantsRes.results) {
    if (Number.isSafeInteger(p.id) && p.id > 0 && typeof p.name === 'string'
      && (p.active === 1 || p.active === undefined) && !textActiveRows.has(p.id)) {
      textActiveRows.set(p.id, p);
    }
  }
  const idValid = participantsRes.results.filter((p) => {
    if (Number.isSafeInteger(p.id) && p.id > 0) {
      if (p.active === 0) return false; // تعطيل مقصود لا عزل، مهما كان نوع الاسم
      if (p.active !== 1 && p.active !== undefined) {
        invalidIds.add(String(p.id));
        diagnose(p.id, 'invalid-active');
        console.error('board participant with invalid active dropped:', p.id);
        return false;
      }
      if (typeof p.name !== 'string') {
        const textRow = textActiveRows.get(p.id);
        if (textRow && String(textRow.base_streak) === String(p.base_streak)
          && String(textRow.sort) === String(p.sort)) {
          console.error('board participant non-text name row folded into text row:', p.id);
          return false; // طيّ للصالح: لا عدّ ولا عزل
        }
        if (textRow) {
          conflictParticipantIds.add(p.id);
          diagnose(p.id, 'duplicate-conflict');
          console.error('board participant non-text name row conflicts with text row:', p.id);
          return false;
        }
        invalidIds.add(String(p.id));
        diagnose(p.id, 'non-text-name');
        console.error('board participant with non-text name dropped:', p.id);
        return false;
      }
      return true;
    }
    invalidIds.add((typeof p.id === 'string' || typeof p.id === 'number') ? String(p.id) : `blob#${blobSeq++}`); // BLOBان انطويا في [object ArrayBuffer] فقلّ العدّ (مراجعة 19:56) // عدّاد معزول: إسقاطه وحده أعلن اكتمالًا كاذبًا ووقف التذكير (مراجعة 13:56)
    diagnose(p.id, 'invalid-id');
    console.error('board participant with invalid id dropped:', p.id);
    return false;
  });
  // صفّا مشارك بنفس المعرّف (قاعدة قديمة بلا PK): الواجهة ترفض اللوحة
  // كلها للتجريبي والبوت يعدّ الشخص مرتين بسلسلة آخر نسخة (تدريب
  // ومراجعة 07:26 منفذان). المتطابق يُطوى، والمتعارض يُعزل معلنًا
  // كخلية سجل متعارضة لا حقيقة من ترتيب القراءة.
  const byParticipantId = new Map();
  // صفّا هوية واحدة active=1 و0: الترشيح أخفى التعارض فظهر نشطًا
  // بلا عزل (مراجعة 16:26).
  {
    const actives = new Map();
    for (const p of participantsRes.results) {
      if (!Number.isSafeInteger(p.id) || p.id <= 0) continue;
      if (actives.has(p.id) && actives.get(p.id) !== p.active && p.active !== undefined) {
        conflictParticipantIds.add(p.id);
        diagnose(p.id, 'active-conflict');
      }
      actives.set(p.id, p.active);
    }
  }
  for (const p of idValid) {
    const prev = byParticipantId.get(p.id);
    if (!prev) { byParticipantId.set(p.id, p); continue; }
    if (String(prev.name) === String(p.name)
      && String(prev.base_streak) === String(p.base_streak)
      && String(prev.sort) === String(p.sort)) continue;
    conflictParticipantIds.add(p.id);
    diagnose(p.id, 'duplicate-conflict');
    console.error('board participant duplicate conflict dropped:', p.id);
  }
  // sort نصي رتّبه SQL معجميًا والويب أخّره كله فتباعد ترتيب البوت عن
  // الموقع لنفس الأشخاص (مراجعة 00:56): إعادة فرز بمفتاح حمولة الويب.
  // sort نصي ضخم صار Infinity فخرج null في JSON وتباعد ترتيب البوت عن
  // الويب بلا عدّاد (مراجعة 04:56 منفذة): سقف آمن للفرعين وغيره فاسد معلن.
  const sortNum = (v0) => { const v = dbText(v0) ?? v0; const n = typeof v === 'number' ? v
    : (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(foldNd(v.trim().normalize('NFKC')))) ? Number(foldNd(v.trim().normalize('NFKC'))) : null;
    return n !== null && Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null; }; // sort BLOB رقمي كالنصي (مراجعة 03:56)
  const sortKey = (p) => sortNum(p.sort) ?? (p.sort === -Infinity ? -Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER); // sort='٢' آخر القائمة بلا سبب (مراجعة 01:26)
  const validParticipants = [...byParticipantId.values()]
    .filter((p) => !conflictParticipantIds.has(p.id))
    .sort((a, b) => (sortKey(a) - sortKey(b)) || (a.id - b.id));
  const validIds = new Set(validParticipants.map((p) => p.id));
  const records = {};
  const conflictCells = new Set();
  // يتيم = سجل بلا صف مشارك أصلًا (شبح)، غير المعطّل/المعزول اللي له
  // صف ويرشّح بـvalidIds (مراجعة 17:56): عدّاد + لوج بالمعرّف الخام.
  const orphanIds = new Set(); let orphanRecordCount = 0; const orphanRecordDates = Object.create(null); let invalidRecordCount = 0; let unknownStatusCount = 0; let invalidParticipantFieldCount = 0;
  const seenRecordRows = new Set();
  for (const row of recordsRes.results) {
    // صف مشارك مكرر متطابق ضاعف كل سجل في JOIN فتضاعفت العدّادات
    // (مراجعة 04:56 منفذة): صفوف سجل متطابقة تمامًا تُطوى مرة واحدة.
    const rowKey = [row.date, row.participant_id, row.raw_participant_id, row.status]
      .map((v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v))
        ? `blob:${[...new Uint8Array(v instanceof ArrayBuffer ? v : v.buffer, v.byteOffset ?? 0, v.byteLength)].join(',')}`
        : `${typeof v}:${String(v)}`).join('|');
    if (Number.isSafeInteger(row.participant_id) && seenRecordRows.has(rowKey)) continue; // يتيم BLOB متماثل يبقى مميزًا (19:56)
    seenRecordRows.add(rowKey);
    if ('raw_participant_id' in row && (row.participant_id === null || row.participant_id === undefined)) {
      orphanRecordCount += 1; const orphanDate = dbText(row.date); if (orphanDate && isValidDateString(orphanDate)) orphanRecordDates[orphanDate] = (orphanRecordDates[orphanDate] ?? 0) + 1; // تاريخ يتيم خام (سر ملصوق) خرج للمشاهدين واللوج (مراجعة 11:26) // يتيم اليوم يمنع الاكتمال، القديم لا يحبسه للأبد (تدريب 08:26)
      const rawId = row.raw_participant_id;
      orphanIds.add(typeof rawId === 'string' || typeof rawId === 'number'
        ? `${typeof rawId}:${rawId}` : `blob#${orphanIds.size}:${rawId?.byteLength ?? '?'}`); // يتيم BLOB بنفس الطول انطوى فقلّ العدّ (مراجعة 19:56)
      console.error('board orphan record without participant dropped'); // الخام لا يُطبع (مراجعة 11:26)
      continue;
    }
    // حالة بصيغة شاذة ('Absent ') كانت حقيقة مزدوجة بين الأسطح وقلب
    // «الكل حاضر» الصامت (تدريب 14:56 منفذ): تطبيع عند حد القراءة،
    // والمجهول يسقط لناقص بدل ادعاء حالة.
    // حالة عربية (غائب/حاضر) كانت حقيقة مزدوجة: اللوحة تسقطها ناقصًا
    // و«الكل حاضر» يراها غائبًا (مراجعة 17:14 منفذة): normalizeStatus
    // نفسه عند حد القراءة، وقبول present/absent بعد التطبيع فقط.
    // تاريخ مستحيل تقويميًا (2026-12-99) عدّى قيد الشكل واختفى من كل
    // الأسطح بلا إشارة (تدريب 17:56 منفذ): يُسقط من الرد ويُعلن في
    // اللوج بدل تمريره فيختفي عند كل مستهلك صامتًا.
    const rowDate = dbText(row.date) ?? row.date; // تاريخ/حالة BLOB: العرض ناقص وSQL غائب (مراجعة 03:56)؛ مرجع ذاتي قنبلة TDZ على الفاسد نفسه (مراجعة+تدريب 04:26)
    const rowStatus = dbText(row.status) ?? row.status;
    if (!isValidDateString(rowDate)) {
      // تاريخ بساعة من استيراد جدول بيانات سقط في اللوج بس فالمالك
      // شاف «؟» بلا سبب (تدريب 19:26): عدّاد يصل سطح المالك كاليتيم.
      invalidRecordCount += 1;
      console.error('board record with invalid date dropped'); // الخام لا يُطبع (مراجعة 11:26)
      continue;
    }
    if (!Number.isSafeInteger(row.participant_id) || row.participant_id <= 0) continue;
    // سجلات مشارك معزول لتعارض هوية بقيت في الحمولة لكل مشاهد
    // (مراجعة 07:56): العزل يشمل سجلاته لا قائمته بس.
    if (!validIds.has(row.participant_id)) continue;
    const norm = normalizeStatus(rowStatus);
    if (norm === 'present' || norm === 'absent') {
      // صفّان مكرران بحالتين متعارضتين (قاعدة قديمة بلا PK): آخر واحد
      // كان يكسب صامتًا برهينة ترتيب القراءة (تدريب 06:56 منفذ). الخلية
      // المتعارضة ترجع ناقصًا معلنًا في اللوج، لا حقيقة مخترعة من الترتيب.
      const cell = `${rowDate}|${row.participant_id}`;
      const prev = records[rowDate]?.[row.participant_id];
      if (conflictCells.has(cell)) continue;
      if (prev && prev !== norm) {
        conflictCells.add(cell);
        delete records[rowDate][row.participant_id];
        console.error('board record duplicate conflict dropped:', rowDate, row.participant_id);
        continue;
      }
      (records[rowDate] ??= {})[row.participant_id] = norm;
    } else if (norm === null && rowStatus !== null && rowStatus !== undefined && String(rowStatus).trim() !== '') { // missing/future معروفتان دلاليًا فلا عدّاد مجهول يوجه لعلاج وهمي (مراجعة 21:26)
      // حالة مجهولة سقطت في الخادم قبل لوج الواجهة فاختفت بلا أثر
      // (مراجعة 12:56): إعلان بالتاريخ والمعرّف فقط، بلا قيمة خام.
      unknownStatusCount += 1; // لوج بس خفى قيمة فاسدة عن المالك (مراجعة 20:56)
      console.error('board record unknown status dropped:', rowDate, row.participant_id);
    }
  }

  const { startDate, startDateInvalid, startDateOutOfRange, settingsConflictKeys, settingsTypeInvalidKeys, settingsNearMatchKeys, settingsBoolInvalidKeys, ...publicSettings } = settings;
  // مرئي صالح لا يُعدّ معزولًا ولو له صف شاذ مطوي/مرافق (مراجعة 17:56)
  const isolatedIdSet = new Set([...conflictParticipantIds].map(String).concat([...invalidIds]));
  for (const p of validParticipants) isolatedIdSet.delete(String(p.id));
  const displayNames = validParticipants.map((p) => safeName(scrubSecrets(env, p.name)));
  const joinedSecret = containsJoinedSecret(env, [publicSettings.title, ...displayNames]);
  return {
    participants: validParticipants.map((p, i) => ({
      id: p.id,
      name: joinedSecret ? '«محجوب»' : displayNames[i], // سر مقسوم على الحقول (تدريب 00:56)
      // base_streak نصي بأرقام عربية (١٧) أو كسري من استيراد كان يصفّر
      // السلسلة صامتًا (تدريب 04:00 منفذ): تطبيع أرقام عربية عند حد
      // القراءة، وغير الصالح صفر معلن في اللوج لا تمرير خام.
      baseStreak: (() => {
        const baseRaw = dbText(p.base_streak) ?? p.base_streak; // BLOB '17' صفّر صامتًا (مراجعة 03:56)
        const raw = typeof baseRaw === 'string'
          ? foldNd(baseRaw.trim().normalize('NFKC').replace(/\u066B/g, '.')) : baseRaw; // Nd غير عربية صفّرت بصمت (مراجعة 01:26)
        // كسر نصي «17.5» كان يصفّر بينما الرقمي 17.5 يقصّ لـ17، وفارسي
        // «۱۷» يصفّر معلنًا (مراجعة 04:26): نفس القاعدة لكل صيغة.
        const n = typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
        if (Number.isSafeInteger(n) && n >= 0 && n <= 36600) return n;
        if (typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 36600) { console.error('board base_streak fractional truncated:', p.id); return Math.trunc(n); } // فوق سقف قرن فساد إدخال لا سلسلة (تدريب 02:26)
        if (p.base_streak !== 0 && p.base_streak != null) { invalidParticipantFieldCount += 1; console.error('board base_streak invalid, zeroed:', p.id); } // تشخيص يصل المالك لا لوج بس (مراجعة 03:56)
        return 0;
      })(),
      // sort نصي (سر ملصوق) كان يخرج خامًا في الرد (مراجعة 07:26):
      // رقم منتهٍ فقط وإلا صفر معلن.
      sort: (() => {
        const sn = sortNum(p.sort);
        if (sn !== null) return sn;
        // -Infinity أول SQL وأخير ويب (مراجعة 18:56): طرفاه يحفظان جهتهما
        if (p.sort === -Infinity) return -Number.MAX_SAFE_INTEGER;
        if (p.sort === Infinity) return Number.MAX_SAFE_INTEGER;
        // صفر وضع غير الصالح أولًا في الويب وSQL أخّره في البوت
        // (مراجعة 10:56 منفذة): حارس أخير يطابق ترتيب SQL.
        if (p.sort != null) { invalidParticipantFieldCount += 1; console.error('board participant sort invalid, sent last:', p.id); }
        return Number.MAX_SAFE_INTEGER;
      })(),
    })),
    records,
    isolatedParticipantIds: [...conflictParticipantIds].filter((id) => isolatedIdSet.has(String(id))),
    isolatedCount: isolatedIdSet.size, // شاذ+متعارض لنفس الشخص عُدّ مرتين (مراجعة 17:26)
    isolatedDiagnostics: isolatedDiagnostics
      .filter((d) => isolatedIdSet.has(d.rawKey) || d.id === 'non-numeric-id' || d.id === 'blob-id')
      .map(({ id, reason }) => ({ id, reason })),
    orphanParticipantCount: orphanIds.size,
    orphanRecordCount,
    orphanRecordDates,
    invalidRecordCount,
    unknownStatusCount,
    invalidParticipantFieldCount,
    settings: joinedSecret ? { ...publicSettings, title: '«محجوب»' } : publicSettings,
    startDate,
    startDateInvalid,
    startDateOutOfRange,
    settingsConflictKeys: settingsConflictKeys ?? [],
    settingsTypeInvalidKeys: settingsTypeInvalidKeys ?? [],
    settingsNearMatchKeys: settingsNearMatchKeys ?? [],
    settingsBoolInvalidKeys: settingsBoolInvalidKeys ?? [],
  };
}

// قوائم أسماء الحالة في SQL مولّدة مرة واحدة على مستوى الوحدة: قائمة
// تأكيد «الكل حاضر» اليدوية نقصت مركّبات (غائبة ✗) فلا تأكيد ولا force
// لها أبدًا (مراجعة 08:26). كل مستهلك يستعمل المولّدة نفسها.
const aliasSql = (words, symbols, extra, compounds = []) => {
  const forms = new Set();
  for (const w of words) for (let n = 1; n <= 8; n += 1) forms.add(Array(n).fill(w).join(' ')); // تكرار مطابق حتى 8 كـJS (تدريب 20:26)
  for (const s of symbols) forms.add(s);
  for (const w of words) for (const s of symbols) {
    forms.add(`${w} ${s}`); forms.add(`${s} ${w}`); forms.add(`${w}${s}`); forms.add(`${s}${w}`); // رمز ملزوق قبل الكلمة (❌غائب) JS يقبله وSQL لا فانقلب حاضرًا (مراجعة 09:56)
  }
  // رمز مضاعف وحده (❌❌/##) يعرفه JS بفك الرمز الطرفي ولا تعرفه SQL
  // فخلية عالقة لا تُكتب ولا تُمسح بـCAS (مراجعة 10:26): رمز×رمز مولّد.
  for (const a of symbols) for (const b of symbols) { forms.add(`${a}${b}`); forms.add(`${a} ${b}`); }
  // مركّب كلمة+رمز بذاته اسم مستعار في JS ففكّ رمز طرفي ثانٍ يعرفه
  // («غائب ❌❌»/«✅ حاضر ✅») بينما تعداد كلمة×رمز وحده لا يولّده فانقلب
  // غيابًا حاضرًا في سباق preserveAbsent وعلق CAS (تدريب+مراجعة 10:56):
  // المركّبات نفسها تُمدّ برمز ثانٍ من نفس الفئة بكل موضع ومسافة.
  // كلمة+رمز مضاعف لكل الرموز لا مركّبات ✅/❌ فقط («غائب ✗✗»/«✓ حاضر ✓»
  // عرفته JS بعد الإصلاح ولا تعرفه SQL فينقلب حاضرًا (مراجعة 12:26).
  for (const w of words) for (const s of symbols) {
    forms.add(`${w} ${s}${s}`); forms.add(`${w}${s}${s}`); forms.add(`${w} ${s} ${s}`);
    forms.add(`${s} ${w} ${s}`); forms.add(`${s}${w}${s}`); forms.add(`${s}${s} ${w}`); forms.add(`${s}${s}${w}`);
  }
  for (const c of compounds) for (let n = 1; n <= 8; n += 1) forms.add(Array(n).fill(c).join(' ')); // مركّب مكرر «غائب ❌ غائب ❌» JS يعرفه وSQL لا فانقلب حاضرًا (مراجعة 20:26)
  for (const c of compounds) for (const sym of symbols) {
    forms.add(`${c} ${sym}`); forms.add(`${c}${sym}`);
    forms.add(`${sym} ${c}`); forms.add(`${sym}${c}`);
  }
  // حشو ظرف/ضمير/تعريف كـJS (تدريب 23:26): صيغ عادية بلا رموز
  for (const w of words) {
    forms.add(`اليوم ${w}`); forms.add(`${w} اليوم`);
    forms.add(`النهارده ${w}`); forms.add(`${w} النهارده`); forms.add(`النهاردة ${w}`); forms.add(`${w} النهاردة`); // مصري كـJS (تدريب 23:56)
    forms.add(`هو ${w}`); forms.add(`هي ${w}`); forms.add(`هم ${w}`); forms.add(`هن ${w}`);
    if (/^[\u0600-\u06FF]/.test(w)) forms.add(`ال${w}`);
  }
  for (const f of extra) forms.add(f);
  // تكرار مركّب منتهٍ بلاحقة («حاضر الفجر حاضر الفجر») قصّت SQL لاحقته
  // الأخيرة فدمّرت صيغة التكرار المولّدة وانقلب الغياب حاضرًا (مراجعة
  // 09:26 بتنفيذ تفاضلي): إغلاق الصيغ تحت تجريد اللواحق نفسه كـSQL.
  {
    const suffixes = [' عن صلاة الفجر', ' عن الفجر', ' في المسجد', ' صلاة الفجر', ' في الجماعة', ' جماعة', ' للفجر', ' الفجر', ' عن الصبح', ' الصبح', ' النهارده', ' النهاردة', ' اليوم', ' أكيد', ' اكيد', ' طبعا', ' طبعًا', ' فعلا', ' فعلًا', ' خلاص', ' جدا', ' خالص', ' أوي', ' اوي', ' نهائيا', ' تماما', ' متأخر', ' بدري', ' الحمد لله', ' الحمدلله', ' لله الحمد', ' بفضل الله', ' لسه'];
    for (const f of [...forms]) {
      let cur = f;
      for (let layer = 0; layer < 9; layer += 1) {
        const hit = suffixes.find((x) => cur.endsWith(x) && cur.length > x.length);
        if (!hit) break;
        cur = cur.slice(0, -hit.length);
        forms.add(cur); // مفردة بعد التجريد (فاتهم من فاتهم الفجر) غابت عن القائمة فانقلب الغياب حاضرًا وعلق CAS (تدريب 09:56): الإغلاق كامل لا مركّب بس
      }
    }
  }
  // قائمة حرفية في نص الجملة بلغت 640–903KB وحد D1 الرسمي 100KB فأول
  // نشر كان هيكسر كل تسجيل (مراجعة 22:26 منفذة): JSON معامل مربوط
  // عبر json_each، ونص الجملة ثابت الحجم مهما كبرت العائلة.
  return JSON.stringify([...forms]);
};
const PRESENT_ALIASES_SQL = aliasSql(['present', 'حاضر', 'حاضرة', 'حضور', 'حضر', 'حضرت', 'حضرتا', 'حاضرا', 'حضورا', 'موجود', 'موجودة', 'موجودا', 'حاضرون', 'حاضرين', 'حاضرات', 'موجودون', 'موجودين', 'موجودات', 'حضروا', 'حاضران', 'حاضرتان', 'حاضرتين', 'موجودان', 'موجودتان', 'موجودتين', 'جه', 'جت', 'جاء', 'جاءت', 'حاضره', 'موجوده', 'yes', 'true', '1', '١', '۱', 'متواجد', 'متواجدة', 'حضر الفجر', 'y', 'on', '+1', 'مش غايب', 'مش غائب', 'مش غايبة', 'مش غائبة', 'ما غابش', 'غير غائب', 'غير غائبة', 'غير غايب', 'غير غايبة', 'مش متغيب', 'مش متغيبة', 'ما غابتش', 'متواجدون', 'حاضر الفجر', 'متواجده', 'متواجدات', 'متواجدين', 'متواجدان', 'حضرت الفجر', 'حاضرة الفجر', 'حضروا الفجر', 'ليس غائب', 'ليست غائبة', 'مش غايبين', 'غير غائبين', 'ما غابوش', 'لم يغب', 'لم يغيبوا', 'ما غاب', 'متواجدتان', 'متواجدتين', 'متواجدا', 'حضرن الفجر', 'حاضرات الفجر', 'لم تغب', 'ما غابت', 'مش غائبات', 'متواجد الفجر', 'صلى', 'صلت', 'صلوا', 'صلى الفجر', 'صلت الفجر', 'p', 'attended', 'prayed', 'صلى جماعة', 'صلت جماعة', 'حضر الصلاة', 'أدى الفجر', 'أدت الفجر', 'صلاها', 'مصلي', 'مصلية', 'صلوا جماعة', 'صلوا الفجر', 'حضروا الصلاة', 'أدوا الفجر', 'صلوها', 'مصليين', 'مصليات', 'قام للفجر', 'قامت للفجر', 'صلى في المسجد', 'صلت في المسجد', 'صلى الفجر جماعة', 'حضر صلاة الفجر', 'حضرت صلاة الفجر', 'حضرنا', 'حضرن', 'صلينا', 'أدى', 'أدت', 'صليت', 'قمت', 'صحيت', 'قمنا', 'صحينا', 'قام', 'قامت', 'قاموا', 'صحي', 'جيت', 'أدرك', 'أدركت', 'لحق', 'أدرك الفجر', 'أدركت الفجر', 'لحق الفجر', 'صلى معانا', 'حضر معانا', 'قام صلى', 'here', 'checked in', 'present at fajr', 'attended fajr', 'راح المسجد', 'راحت المسجد', 'نزل المسجد', 'نزلت المسجد', 'أدرك الجماعة', 'أدركت الجماعة' /* راح المسجد مجهولة بالأسطح (مراجعة 10:26) */], ['✅' /* حضرنا/حضرن/صلينا وأدى بعد تجريد الفجر غابت عن SQL فانقلبت بلا تسمية (مراجعة 01:56) */, '✓', '✔', '☑', '🟢', '🟩', '👍'], ['ｐｒｅｓｅｎｔ', 'ＰＲＥＳＥＮＴ', '𝐩𝐫𝐞𝐬𝐞𝐧𝐭', 'ⓟresent', 'ﺣﺎﺿﺮ'], ['حاضر ✅', 'حاضرة ✅', 'present ✅']);
const ABSENT_ALIASES_SQL = aliasSql(['absent', 'غائب', 'غايب', 'غائبة', 'غايبة', 'غياب', 'غائبا', 'غايبا', 'غيابا', 'غاب', 'غابت', 'متغيب', 'متغيبة', 'غير حاضر', 'غير حاضرة', 'مش حاضر', 'مش حاضرة', 'لم يحضر', 'لم تحضر', 'ما حضر', 'ما حضرش', 'ما حضرتش', 'محضرش', 'محضرتش', 'غير حاضرا', 'غيرحاضر', 'غيرحاضرة', 'غيرحاضرا', 'مشحاضر', 'مشحاضرة', 'لميحضر', 'مش حاضرا', 'مشحاضرا', 'متغيبا', 'لم يحضرا', 'لم تحضرا', 'ما حضرا', 'لميحضرا', 'غابتا', 'مش موجود', 'مش موجودة', 'مش موجودا', 'غير موجود', 'غير موجودة', 'غير موجودا', 'غيرموجود', 'غيرموجودة', 'غيرموجودا', 'مشموجود', 'مشموجودة', 'مشموجودا', 'ليس حاضر', 'ليست حاضرة', 'ليس موجود', 'ليست موجودة', 'غائبون', 'غائبين', 'غائبات', 'غايبون', 'غايبين', 'غايبات', 'متغيبون', 'متغيبين', 'متغيبات', 'غابوا', 'غير حاضرون', 'غير حاضرين', 'غير حاضرات', 'مش حاضرون', 'مش حاضرين', 'مش حاضرات', 'مش موجودون', 'مش موجودين', 'مش موجودات', 'غير موجودون', 'غير موجودين', 'غير موجودات', 'غائبان', 'غائبتان', 'غائبتين', 'متغيبان', 'متغيبتان', 'متغيبتين', 'لم يحضروا', 'لم يحضرن', 'ما حضروش', 'ما حضرنش', 'محضروش', 'محضرنش', 'مجاش', 'ماجاش', 'ما جاش', 'لسه مجاش', 'لسه ماجاش', 'لسه ما جاش', 'مجاتش', 'ما جاتش', 'لسه مجاتش', 'لسه ما جاتش', 'غائبه', 'غايبه', 'متغيبه', 'غير حاضره', 'مش حاضره', 'مش موجوده', 'غير موجوده', 'ليست حاضره', 'ليست موجوده', 'غيرحاضره', 'مشحاضره', 'غيرموجوده', 'مشموجوده', 'no', 'false', '0', '٠', '۰', 'ما حضرش الفجر', 'ليس حاضرا', 'مو حاضر', 'n', 'off', 'مش متواجد', 'غير متواجدة', 'غائب الفجر', 'فاته الفجر', 'نام عن الفجر', 'راحت عليه', 'غير متواجد', 'مش متواجدة', 'مش متواجده', 'فاتها الفجر', 'نامت عن الفجر', 'راحت عليها', 'غائبة الفجر', 'غايبة الفجر', 'ما حضرتش الفجر', 'مش حاضرة الفجر', 'غير حاضرة الفجر', 'فاتهم الفجر', 'ناموا عن الفجر', 'راحت عليهم', 'مش متواجدون', 'غير متواجدات', 'غائبون الفجر', 'غائبات الفجر', 'فاتهن الفجر', 'نامن عن الفجر', 'راحت عليهن', 'مش حاضر الفجر', 'غير حاضر الفجر', 'ما صلاش', 'مصلاش', 'ما صلتش', 'مصلتش', 'a', 'missed', 'overslept', 'ما قامش', 'ما قامتش', 'تأخر عن الفجر', 'تأخرت عن الفجر', 'ما صلوش', 'مصلوش', 'ما قاموش', 'تأخروا عن الفجر', 'نايم', 'نايمة', 'ما صلاش الفجر', 'مصلاش الفجر', 'ما صلتش الفجر', 'مصلتش الفجر', 'ما صلوش الفجر', 'ما قامش للفجر', 'غبنا', 'تأخر', 'تأخرت', 'نام', 'نامت', 'فاته', 'فاتها', 'لسه ما حضرش', 'لسه محضرش', 'لسه ما حضرتش', 'لسه محضرتش', 'فاتني', 'نمت', 'ما صحيتش', 'مصحيتش', 'ما قمتش', 'مقمتش', 'غبت', 'نمنا', 'فاتتني', 'راحت عليا', 'ما صليناش', 'مصليناش', 'ما حضرناش', 'محضرناش', 'ما جيتش', 'مجيتش', 'لم يأت', 'لم تأت', 'ما لحقش', 'ما لحقش الفجر', 'غاب عنا', 'no-show', 'noshow', 'missed fajr', 'ما راحش', 'ماراحش', 'ما راحتش', 'مراحتش', 'فاتته الجماعة', 'فاتتها الجماعة' /* ما راحش مجهولة (مراجعة 10:26) */], ['☒' /* غبنا/تأخر ونام/فاته بعد التجريد غابت عن SQL (مراجعة 01:56) */, '❌', '❎', '✗', '✕', '✖', '✘', '#', '🔴', '🟥', '👎'], ['ａｂｓｅｎｔ', 'ＡＢＳＥＮＴ', '𝐚𝐛𝐬𝐞𝐧𝐭', '𝗮𝗯𝘀𝗲𝗻𝘁', 'ⓐbsent', 'ﻏﺎﺋﺐ'], ['غائب ❌', 'غائبة ❌', 'absent ❌']);

/**
 * يسجّل حالة مشارك في يوم، أو يمسحها لو status = null (ترجع «؟/ناقص»).
 * يرجع false لو المشارك مش موجود/غير نشط.
 */
export async function recordStatus(env, { date, participantId, status, updatedBy, preserveAbsent = false, authTelegramId = null, expected = undefined }) {
  // «لسه جاي» ما يتسجلش من أي باب: الواجهة بتمنع، والخادم لازم يمنع كمان
  // (ملحوظة طفرات 13:26: API والبوت كانوا بيقبلوا تاريخًا مستقبليًا).
  if (!isValidDateString(date)) return false; // تاريخ بلاحقة كان يتكتب من أي باب مستقبلي (مراجعة 19:54)
  if (date > cairoNowParts().date && status !== null) return false; // مسح تصحيحي لمستقبلي مسموم مسموح كقبل البداية (مراجعة 01:26)
  // سجل شاذ قبل البداية كان لا يُمسح تصحيحيًا من أي سطح (مراجعة
  // 14:56): الكتابة قبل البداية مرفوضة، والمسح التصحيحي مسموح.
  if (date < INITIATIVE_START && status !== null) return 'before-start'; // تصنيف «مش موجود» وجّه لعلاج وهمي (مراجعة 05:26)
  // كتابة قبل start_date الفعّال كانت تُكتب وتختفي من الجدول والسلسلة
  // و«أقدم ناقص» ثم تظهر لو تحركت البداية (مراجعة 04:00 منفذة):
  // الرفض في طبقة الكتابة المشتركة، والمسح التصحيحي يفضل مسموحًا.
  if (status !== null) {
    // فشل قراءة الإعدادات كان يبتلع بـcatch فيعدّي كتابة قبل البداية —
    // بالضبط الكتابة المخفية اللي البوابة ضدها (مراجعة 04:26 منفذة):
    // الخطأ يطلع فشلًا مغلقًا والمتصلون يعالجونه. وبداية مستقبلية
    // تعني «لسه ما بدأش» فكتابة قبلها مخفية عند تفعيلها: تُرفض كمان.
    const sd = (await getSettings(env)).startDate;
    if (isValidDateString(sd) && sd >= INITIATIVE_START && date < sd) return 'before-start';
  }
  // الحالة عقد صارم في طبقة الكتابة المشتركة نفسها، مش في كل باب لوحده:
  // 'missing'/'future' حالات عرض لا تُكتب (طفرة 15:26 تسرّبت من API).
  if (!Number.isSafeInteger(participantId) || participantId <= 0) return false; // معرّف مقرَّب فوق 2^53 (تدريب 12:26)
  if (status !== null && status !== 'present' && status !== 'absent') return false;
  // expected شاذ ('missing'/رقم) فُسّر صامتًا كغائب في شرط CAS فقلب
  // خلية غائبة بلا اشتراط مقصود (تدريب 23:26 منفذ): عقد الطبقة
  // المشتركة مغلق كالحالة، لا «غير حاضر يعني غائب».
  if (expected !== undefined && expected !== null && expected !== 'present' && expected !== 'absent') return false;
  const participantRows = assertD1Read(await env.DB.prepare(
    'SELECT id, name, base_streak, sort, active FROM participants WHERE id = ?',
  )
    .bind(participantId)
    .all(), 'participant');
  // صفّا active=1/0 معزولان في العرض لكن ترشيح active=1 أخفى التعارض عن
  // الكتابة فاتكتب لمعزول غير مرئي (تدريب 16:56): العزل يسري كتابةً أيضًا.
  if (!participantRows.some((r) => r.active === 1 || r.active === undefined)) return false;
  if (participantRows.some((r) => r.active !== 1 && r.active !== undefined)) return false;
  // معرّف متعارض الهوية معزول من كل شاشة كان قابلًا للكتابة من API
  // وزر set (مراجعة 07:56): المتطابق يُطوى والمتعارض يُرفض كالعرض.
  // اسم BLOB وحده كان يُكتب له رغم عزله عرضًا، وBLOB+نصي اترفض
  // بمقارنة String (مراجعة 17:56): نفس دلالة العرض — لا نصي = لا
  // كتابة من أي سطح، والمطوي المتطابق الحقول يُكتب.
  const textRows = participantRows.filter((r) => typeof r.name === 'string');
  if (!textRows.length) return false;
  if (participantRows.some((r) => (typeof r.name === 'string' && r.name !== textRows[0].name)
    || String(r.base_streak) !== String(textRows[0].base_streak)
    || String(r.sort) !== String(textRows[0].sort))) return false;

  // إلغاء صلاحية مشرف أثناء «الكل حاضر» لم يوقف أي كتابة: لقطة بداية
  // التحديث حكمت الحلقة كلها (تدريب 22:56 منفذ). الشرط داخل SQL الكتابة
  // نفسها لا فحص منفصل يفتح سباقًا أصغر.
  // صف تاريخه/حالته BLOB يعرضه الفكّ لكن ON CONFLICT لا يصطدم به
  // (مساواة BLOB/TEXT كاذبة) فالكتابة خلقت توأمًا واختفت الخلية
  // بنجاح معلن (مراجعة 04:26): صف منطقي وحيد يُطبَّع نصيًا قبل
  // الكتابة، وتوأم نصي+BLOB تعارض صريح يمسحه المسح بـCAST.
  const cellRows = assertD1Read(await env.DB.prepare(
    'SELECT typeof(date) AS dt, typeof(status) AS st, typeof(participant_id) AS pt FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))',
  ).bind(date, participantId, participantId).all(), 'record-cell-types');
  if (cellRows.length > 1 && status !== null) return 'conflict';
  if (cellRows.length === 1 && (cellRows[0].dt === 'blob' || cellRows[0].st === 'blob' || cellRows[0].pt === 'blob')) {
    const norm = await env.DB.prepare(
      'UPDATE records SET date = CAST(date AS TEXT), status = CAST(status AS TEXT), participant_id = CAST(participant_id AS INTEGER) WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))',
    ).bind(date, participantId, participantId).run();
    if (!norm || norm.success === false || !norm.meta) return 'write-failed';
  }
  const authGuard = authTelegramId
    ? ` AND EXISTS (SELECT 1 FROM telegram_users WHERE telegram_id = ? AND active = 1 AND can_edit = 1 AND ${roleSql('role')} IN ('admin', 'owner') AND (SELECT COUNT(*) FROM telegram_users dup WHERE dup.telegram_id = telegram_users.telegram_id) = 1)`
    : '';
  const authBind = authTelegramId ? [authTelegramId] : [];
  // CAS للحالة المتوقعة داخل SQL الكتابة: تبويب قديم كان يدهس غيابًا
  // سجّله البوت بلا تعارض (تدريب 00:56 منفذ). undefined = باب قديم.
  // CAS يقارن بالمعنى لا الصيغة: صف «حاضر» يعرضه الموقع present فيبعت
  // expected=present، والمقارنة الحرفية قفلت الخلية للأبد (مراجعة 01:26
  // منفذة). قوائم الأسماء المستعارة نفسها في normalizeStatus، وexpected
  // null يعني «لا حاضر/غائب» فيشمل صف missing/غير معروف المعروض ناقصًا.
  // قوائم SQL مولّدة من نفس كلمات/رموز normalizeStatus لا مكتوبة يدويًا:
  // «غائبة ✗» يعرضها normalizeStatus غائبًا وغابت عن القائمة اليدوية
  // فقلبها سباق الكل حاضر حاضرًا صامتًا (تدريب 07:56). كل مركّب
  // كلمة×رمز بكل موضع يولّد هنا، وpreserveAbsent يستعمل القائمة نفسها.
  const PRESENT_ALIASES = PRESENT_ALIASES_SQL;
  const ABSENT_ALIASES = ABSENT_ALIASES_SQL;
  // غياب مشكَّل/مطوَّل («غَائِب»/«غــائب») يعرضه normalizeStatus غائبًا
  // لكن قوائم SQL الحرفية لا تراه: CAS يقلبه حاضرًا وpreserveAbsent
  // يخترق (تدريب 06:56 منفذ). تجريد التشكيل/التطويل داخل SQL نفسه
  // بنفس مجموعة normalizeStatus (U+0640، U+064B–U+065F، U+0670).
  const statusSql = statusNormSql;
  const expectedClause = expected === undefined ? ''
    : expected === null
      ? ` AND NOT EXISTS (SELECT 1 FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT)) AND ${statusSql('status')} IN (SELECT value FROM json_each(?) UNION SELECT value FROM json_each(?)))`
      : ` AND EXISTS (SELECT 1 FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT)) AND ${statusSql('status')} IN (SELECT value FROM json_each(?)))`;
  const expectedBind = expected === undefined ? []
    : expected === null ? [date, participantId, participantId, PRESENT_ALIASES, ABSENT_ALIASES]
      : [date, participantId, participantId, expected === 'present' ? PRESENT_ALIASES : ABSENT_ALIASES];
  let result;
  if (status === null) {
    result = await env.DB.prepare(`DELETE FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))
        AND EXISTS (SELECT 1 FROM participants WHERE id = ? AND active = 1)${authGuard}${expectedClause}`)
      .bind(date, participantId, participantId, participantId, ...authBind, ...expectedBind)
      .run();
  } else {
    result = await env.DB.prepare(
      `INSERT INTO records (date, participant_id, status, updated_by, updated_at)
       SELECT ?, ?, ?, ?, datetime('now')
        WHERE EXISTS (SELECT 1 FROM participants WHERE id = ? AND active = 1)${authGuard}${expectedClause}
       ON CONFLICT (date, participant_id) DO UPDATE SET
         status = excluded.status,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at${preserveAbsent ? ` WHERE coalesce(${statusSql('records.status')}, '') NOT IN (SELECT value FROM json_each(?))` : ''}`,
    )
      .bind(date, participantId, status, updatedBy ?? null, participantId, ...authBind, ...expectedBind, ...(preserveAbsent ? [ABSENT_ALIASES] : []))
      .run();
  }
  // غلاف D1 بـsuccess:false كان يُعلن نجاحًا بلا كتابة (مراجعة 06:26 بمحاكاة)
  // وفشل الكتابة كان يُصنّف «المشارك مش موجود» (مراجعة 09:56 منفذة):
  // نتيجة مميزة، والمستهلكون يقارنون === true لا الحقيقة العامة.
  // غياب نتيجة الكتابة أصلًا (undefined) كان يُعلن نجاحًا (مراجعة
  // 14:56 منفذة): النجاح يحتاج دليلًا إيجابيًا لا غياب فشل.
  if (!result || result.success === false || !result.meta) return 'write-failed'; // غياب meta نجاح بلا دليل كتابة (مراجعة 22:56)
  // changes نصية '0' صنعت نجاح كتابة وهميًا (مراجعة 03:26): عدد صحيح آمن فقط.
  if (!Number.isSafeInteger(result.meta.changes) || result.meta.changes < 0) return 'write-failed';
  // كتابة مشروطة لم تُنفذ لأن غيابًا وصل بعد فحص التأكيد (مراجعة 13:26
  // TOCTOU منفذة): نتيجة مميزة «اتخطى» لا فشل ولا قلب صامت.
  // صفر تغييرات مع حارس صلاحية: إلغاء المشرف أثناء «الكل حاضر» صُنّف
  // «غائب لم يُسمَّ/مش موجود» فوجّه المالك لعلاج وهمي (مراجعة 23:26
  // منفذة). إعادة قراءة الصلاحية تميّز الإلغاء من الغياب/التعطيل.
  if (result?.meta && result.meta.changes === 0 && status !== null && authTelegramId) {
    const auth = await env.DB.prepare(
      `SELECT telegram_id FROM telegram_users WHERE telegram_id = ? AND active = 1 AND can_edit = 1 AND ${roleSql('role')} IN ('admin', 'owner') AND (SELECT COUNT(*) FROM telegram_users dup WHERE dup.telegram_id = telegram_users.telegram_id) = 1`,
    ).bind(authTelegramId).first();
    if (!auth) return 'auth-revoked';
  }
  if (expected !== undefined && result?.meta && result.meta.changes === 0) {
    const curRows = assertD1Read(await env.DB.prepare('SELECT status FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))')
      .bind(date, participantId, participantId).all(), 'record-cell-after');
    const curNorms = [...new Set(curRows.map((r) => normalizeStatus(dbText(r.status) ?? r.status)).filter((n) => n === 'present' || n === 'absent'))];
    // صف مجهول أولًا أخفى معروفًا ثانيًا فأُعلن مسح كاذب (مراجعة 14:26):
    // الحقيقة من كل الصفوف لا أولها، وتعارض معروفين تعارض صريح.
    if (curNorms.length > 1) return 'conflict';
    const curNorm = curNorms[0] ?? null; // missing/غير معروف = ناقص كالعرض
    // إعادة نفس الطلب بعد التزامه وضياع رده رجعت 409 «اتغيرت من سطح
    // تاني» رغم أن الحالة المطلوبة حاصلة أصلًا (تدريب 10:26 منفذ):
    // المطلوب حاصل = نجاح idempotent لا تعارض.
    // صف مجهول باقٍ ومسح مطلوب: curNorm=null كالمطلوب فنجاح كاذب
    // والخلية باقية (مراجعة 21:56) — يقع لفحص البقاء تحت.
    if (curNorm === status && !(status === null && curRows.length)) return true;
    if (curNorm !== expected) return 'conflict';
    if (status !== null) return false;
  }
  if (preserveAbsent && result?.meta && result.meta.changes === 0) return 'skipped-absent';
  // صفر تغييرات بلا preserveAbsent: تعطيل بين الفحص والكتابة (مراجعة
  // 18:56) — الشرط داخل SQL فالكتابة لم تحدث، والتصنيف «مش موجود/معطّل».
  if (result?.meta && result.meta.changes === 0 && status !== null) return false;
  // مسح بـchanges=0 والسجل باقٍ (تعطيل بين الفحص والمسح) كان نجاحًا
  // كاذبًا والسجل يرجع عند إعادة التفعيل (مراجعة 19:26 منفذة): إعادة
  // قراءة الوجود تميّز «مفيش سجل» الآمن من مسح لم يحدث.
  if (status === null && result?.meta && result.meta.changes === 0) {
    const remaining = await env.DB.prepare(
      'SELECT status FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))',
    ).bind(date, participantId, participantId).first();
    if (remaining && authTelegramId) {
      const auth = await env.DB.prepare(
        `SELECT telegram_id FROM telegram_users WHERE telegram_id = ? AND active = 1 AND can_edit = 1 AND ${roleSql('role')} IN ('admin', 'owner') AND (SELECT COUNT(*) FROM telegram_users dup WHERE dup.telegram_id = telegram_users.telegram_id) = 1`,
      ).bind(authTelegramId).first();
      if (!auth) return 'auth-revoked';
    }
    if (remaining) return false;
  }
  return true;
}

/** يسجّل الكل حاضر في يوم. يرجع عدد المشاركين اللي اتسجلوا. */
export async function recordAllPresent(env, date, updatedBy, flipIds = []) {
  const results = assertD1Read(await env.DB.prepare(
    'SELECT id, name, base_streak, sort, active FROM participants ORDER BY sort IS NULL, sort, id', // كل الصفوف: تعارض active معزول يُسمّى لا يُكتب (تدريب 16:56)
  ).all(), 'participants');
  const activeConflictIds = new Set(results.filter((p) => p.active !== 1 && p.active !== undefined).map((p) => p.id));
  const validResults = dedupeParticipants(results.filter((p) => (p.active === 1 || p.active === undefined) && !activeConflictIds.has(p.id)));
  // معزول متعارض الهوية كان يختفي من النتيجة فيُعلن «الكل حاضر» ويومه
  // ناقص (مراجعة 08:56): يُعدّ ويُسمّى في الرد لا نجاح كامل.
  const isolated = [...new Set(results.filter((p) => p.active !== 0).map((p) => p.id))]
    .filter((id) => !validResults.some((p) => p.id === id)); // معطّل وحده (active=0 بلا نشط) ليس معزولًا ولو BLOB (17:56)
  const flip = new Set(flipIds);
  let recorded = 0;
  const skipped = [];
  const failed = [];
  for (const p of validResults) {
    // سباق «الكل حاضر» (تدريب 07:56 منفذ): غياب يُكتب أثناء الحلقة كان
    // يُقلب حاضرًا رغم إنه لم يُسمَّ في أي تأكيد. إعادة فحص الحالة قبل
    // كتابة كل مشارك: غائب غير موجود في لقطة التأكيد يُتخطى ويُسمّى.
    // قراءة ما قبل الكتابة برّه العزل كانت ترمي بعد كتابة جزئية فتلغي
    // تصنيف الكل وتدعو لإعادة ضغط كاملة (تدريب 11:56 منفذ): نفس عزل
    // فشل الكتابة لكل مشارك.
    let existing;
    try {
      existing = await env.DB.prepare(
        'SELECT status FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))',
      ).bind(date, p.id, p.id).first();
    } catch { failed.push({ ...p, reason: 'write-failed' }); continue; }
    if (normalizeStatus(dbText(existing?.status) ?? existing?.status) === 'absent' && !flip.has(p.id)) { skipped.push(p); continue; } // صيغة شاذة لا تُقلب صامتًا (تدريب 14:56)
    // نجاح معلن بلا كتابة كان بيحصل قبل بداية المبادرة: recordStatus
    // يرفض والعدد كان يرجع كاملًا (مراجعة 17:56 بمحاكاة صفر كتابة).
    // الشرط داخل SQL نفسه: غياب يصل بين إعادة الفحص والكتابة لا يُقلب
    // إلا لو صاحبه في لقطة التأكيد (مراجعة 13:26 TOCTOU منفذة).
    const authMatch = /^telegram:(\d+)$/.exec(String(updatedBy ?? ''));
    const authTelegramId = authMatch && authMatch[1] !== String(env.OWNER_TELEGRAM_ID ?? '').trim()
      ? Number(authMatch[1]) : null; // مالك البيئة بلا صف مستخدم بالضرورة
    // فشل قراءة إعدادات في المنتصف كان يرمي بعد كتابة جزئية بلا نتيجة
    // معلنة (مراجعة 05:26): كل مشارك يُصنّف ويكمل الباقي.
    let outcome;
    try { outcome = await recordStatus(env, { date, participantId: p.id, status: 'present', updatedBy, preserveAbsent: !flip.has(p.id), authTelegramId }); }
    catch { outcome = 'write-failed'; }
    if (outcome === true) recorded += 1;
    else if (outcome === 'skipped-absent') skipped.push(p);
    else failed.push({ ...p, reason: outcome }); // معطّل أثناء الحلقة شُخّص فشل كتابة (مراجعة 12:56)
  }
  // مشارك أُضيف أثناء الحلقة لم يُسجَّل ومع ذلك أُعلن «الكل حاضر»
  // (مراجعة 19:56 منفذة): إعادة قراءة بعد الحلقة تسمّي المتأخرين.
  const after = assertD1Read(await env.DB.prepare(
    'SELECT id, name, base_streak, sort, active FROM participants ORDER BY sort IS NULL, sort, id',
  ).all(), 'participants-after');
  const seen = new Set(validResults.map((x) => x.id));
  const afterConflictIds = new Set(after.filter((p) => p.active !== 1 && p.active !== undefined).map((p) => p.id));
  const lateAll = dedupeParticipants(after.filter((p) => (p.active === 1 || p.active === undefined) && !afterConflictIds.has(p.id))).filter((x) => !seen.has(x.id));
  // متأخر سجّله سطح آخر حاضرًا أُعلن «لسه ناقص» بلا قراءة حالته
  // (مراجعة 06:26 منفذة): المتأخر الناقص بس يُسمّى ناقصًا.
  const late = [];
  for (const x of lateAll) {
    const rows = await env.DB.prepare('SELECT status FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))')
      .bind(date, x.id, x.id).all().then((r) => r.results ?? []).catch(() => []);
    // أول صف بس أخفى تعارض present+absent فأُعلن اكتمال فوق خلية معزولة (مراجعة 05:26)
    if (!(rows.length && rows.every((st) => normalizeStatus(dbText(st?.status) ?? st?.status) === 'present'))) late.push(x);
  }
  // معزول ظهر أثناء الحلقة اختفى من isolated وlate معًا فأُعلن نجاح
  // كلي ثم حذّرت الشاشة التالية (مراجعة 13:26): إعادة حساب من after.
  const isolatedAfter = [...new Set(after.filter((p) => p.active !== 0).map((p) => p.id))]
    .filter((id) => !dedupeParticipants(after.filter((p) => (p.active === 1 || p.active === undefined) && !afterConflictIds.has(p.id))).some((p) => p.id === id));
  return { recorded, skipped, failed, total: validResults.length, late, isolated: [...new Set([...isolated, ...isolatedAfter])] };
}

// ── Telegram API ──────────────────────────────────────────────────────────

/** نداء Telegram Bot API. fetchFn قابل للحقن عشان الاختبارات. */
export async function tg(env, method, payload, fetchFn = fetch, timeoutMs = TG_TIMEOUT_MS) {
  // توكن مشوّه فيه ../ كان يحوّل sendMessage لـgetMe ويُحسب «وصل»
  // (مراجعة 01:26 منفذة): صيغة BotFather فقط، فشل مغلق قبل أي نداء.
  const botTok = String(env.BOT_TOKEN ?? '').trim();
  if (!/^[1-9]\d{0,15}:[A-Za-z0-9_-]+$/.test(botTok) || Number(botTok.split(':')[0]) > 4503599627370495) { // صفر بادئ/فوق 52 بت معرّف بوت مستحيل كـreadiness (مراجعتا 15:26 و07:26)
    throw new Error('BOT_TOKEN صيغته غلط — لازم يكون بصيغة رقم:سر من BotFather.');
  }
  // خطأ تسلسل الحمولة (BigInt) صُنّف غامضًا كأنه قد وصل فحبس حجز
  // التذكير (مراجعة 00:26): التسلسل قبل بدء الإرسال، فشله مؤكد.
  const body = JSON.stringify(payload);
  let res;
  try {
    res = await fetchFn(`https://api.telegram.org/bot${String(env.BOT_TOKEN ?? '').trim()}/${method}`, {
    // بلا مهلة تعليق أول مستقبِل يجمّد الحلقة والحجز يمنع التعويض
    // (تدريب 09:56 منفذ): التعليق فشل محسوب لا انتظار أبدي.
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error', // تحويل يعيد إرسال التوكن/الجسم لوجهة أخرى (بحث 02:26، مهمة 412)
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    });
  } catch (err) {
    // مهلة/انقطاع بعد بدء الإرسال: قد يكون Telegram قبل الرسالة وضاع
    // الرد، فالنتيجة غامضة كـ200 الفاسد (تدريب 23:56 منفذ: فك حجز
    // التذكير كرّره). الرفض الصريح وحده فشل مؤكد.
    if (err && typeof err === 'object') err.ambiguous = true;
    throw err;
  }
  // رد مشوّه الشكل/رمي متزامن من json() بعد خروج الطلب صُنّف فشلًا
  // مؤكدًا ففُك الحجز وتكرر التذكير (تدريب 06:56): أي فشل قراءة رد
  // بعد الإرسال غامض، والرفض الصريح وحده مؤكد.
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  const resOk = res?.ok === true;
  const resStatus = Number.isInteger(res?.status) ? res.status : 0;
  // مغلّف بأنواع مشوّهة (ok:"false" نصية) اتحسب توصيلًا ناجحًا واستهلك
  // حجز التذكير (تدريب 02:56 منفذ): العقد بالنوع لا بالحقيقة العامة.
  if (!resOk || data?.ok !== true) {
    // description غير نصية دخلت رسالة الخطأ [object Object] ففشلت
    // كشوفات chat not found (مراجعة 03:26): النوع قبل النص.
    const err = new Error(`Telegram ${method} failed: ${typeof data?.description === 'string' ? data.description : resStatus || 'malformed-response'}`);
    // 429 إشارة إيقاف عالمية بمهلة retry_after صريحة؛ رمي الوصف بس
    // ضيّعها وكملت الحلقة تفاقم الحظر (تدريب 17:14 منفذ).
    // Number() على 429.5/true/[] حوّلها 429.5/1/0 فضاعت إشارة flood
    // أو اختُرعت (مراجعة 03:26): عدد صحيح أو نص رقمي قانوني بس،
    // و"429" النصية لسه مقبولة (تدريب 02:56).
    const rawCode = typeof data?.error_code === 'number' && Number.isInteger(data.error_code)
      ? data.error_code
      : typeof data?.error_code === 'string' && /^\d+$/.test(data.error_code) ? Number(data.error_code) : NaN;
    // حالة HTTP حاسمة لـ429/403: جسم بجسم error_code مخالف (وسيط/WAF)
    // أخفى flood فكملت الحلقة ولم تُحفظ المهلة (مراجعة 14:56).
    err.errorCode = (resStatus === 429 || resStatus === 403) ? resStatus
      : rawCode > 0 ? rawCode : resStatus;
    // 200 بجسم غير مقروء: الرسالة قد تكون وصلت فعلًا، فالنتيجة غامضة
    // لا فشل مؤكد (تدريب 19:56 منفذ: فك الحجز كرّر التذكير).
    // الغموض من صراحة الرفض لا HTTP status: 5xx بعد قبول محتمل كان
    // فشلًا مؤكدًا فتكرر الإرسال، ورفض 4xx صريح بـ200 كان غامضًا فضاعت
    // إعادة المحاولة (مراجعة 23:26). 429 يبقى بمساره الخاص.
    const explicitReject = data?.ok === false && rawCode >= 400 && rawCode < 500;
    if (!explicitReject && (resStatus >= 500 || resOk || !resStatus)) err.ambiguous = true;
    // retry_after:true/[] قُبلا 1/0 فحُفظت مهلة مخترعة (مراجعة 03:26).
    const rawRetry = data?.parameters?.retry_after;
    const retryAfter = typeof rawRetry === 'number' && Number.isInteger(rawRetry)
      ? rawRetry
      : typeof rawRetry === 'string' && /^\d+$/.test(rawRetry) ? Number(rawRetry) : NaN;
    if (retryAfter >= 0) err.retryAfter = retryAfter;
    else {
      let hs = null; try { hs = res?.headers?.get?.('retry-after'); } catch { hs = null; } // هيدر اختياري رامٍ استبدل خطأ 429 وضيّع الحظر (تدريب 06:26)
      if (typeof hs === 'string' && /^\d+$/.test(hs.trim())) err.retryAfter = Number(hs.trim());
      // صيغة HTTP-date الثانية المشروعة لـRetry-After ضاعت مهلتها فلم
      // تُحفظ tg_retry_until وأُعيد الضرب داخل الحظر (تدريب 15:56).
      else if (typeof hs === 'string' && /GMT\s*$/i.test(hs.trim())) {
        const t = Date.parse(hs.trim());
        if (Number.isFinite(t)) err.retryAfter = Math.max(0, Math.ceil((t - Date.now()) / 1000));
      }
    }
    // 429 بلا retry_after صالح (غائب/كسري/سالب وبلا هيدر) ضيّع حالة
    // الحظر بين التشغيلات فضربت التشغيلة التالية فورًا (تدريب 22:56
    // منفذ): 429 نفسه حالة تُحفظ، وغياب مدتها افتراضي معلن لا إسقاط.
    if (err.errorCode === 429 && err.retryAfter === undefined) err.retryAfter = 60;
    // حظر flood-wait حالة بوت كاملة لا مسار واحد (مراجعة 18:26): 429 من
    // رد بوت لم يوقف التذكير و429 التذكير لم يوقف الردود، وقيمة شاذة
    // (315360000) قفلت التذكيرات لسنين. الحفظ مركزي هنا بسقف معلن،
    // وفشل الحفظ لا يخفي خطأ Telegram الأصلي.
    if (err.errorCode === 429 && env.DB && Number.isFinite(err.retryAfter) && err.retryAfter >= 0) {
      const capped = Math.min(err.retryAfter, TG_RETRY_CAP_SECONDS);
      try {
        const saved = await env.DB.prepare(
          // قيمة مخزنة فوق السقف فساد كان يمنع أي حفظ مسقوف جديد للأبد
          // لأن «الأكبر يكسب» يقارن به (مراجعة 19:26): الفاسد يُستبدل.
          "INSERT INTO settings (key, value) VALUES ('tg_retry_until', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(excluded.value AS INTEGER) > CAST(settings.value AS INTEGER) OR CAST(settings.value AS INTEGER) > ?",
        ).bind(String(Date.now() + capped * 1000), String(Date.now() + TG_RETRY_CAP_SECONDS * 1000)).run();
        if (saved?.success === false) console.error('tg retry_until save success:false');
      } catch (e) { console.error('tg retry_until save failed:', e); }
    }
    throw err;
  }
  // ok:true بلا result (undefined/null) اتحسب توصيلًا ناجحًا واستهلك
  // حجز التذكير (مراجعة 03:26، مهمة 380): مغلّف ناقص = نتيجة غامضة
  // قد تكون وصلت، فلا نجاح مؤكد ولا فك حجز.
  if (data.result === undefined || data.result === null) {
    const err = new Error(`Telegram ${method} ok without result`);
    err.ambiguous = true;
    throw err;
  }
  return data.result;
}

// معرّف البوت من بادئة التوكن لفحص مرسل نتيجة Telegram (تدريب 22:56)
function botIdFromToken(env) {
  const m = /^(\d+):/.exec(String(env?.BOT_TOKEN ?? '').trim()); // بياض طرفي عطّل فحص المرسل وحده والإرسال شغال (مراجعة 01:56)
  return m ? Number(m[1]) : null;
}

// عقد أزرار كامل: callback_data وحده قبل زر URL إضافيًا/مبدّلًا ونص زر
// مغيّرًا كتوصيل مطابق (مراجعة 23:56 منفذة). المقارنة نص+callback+url
// بالترتيب، وغياب reply_markup من النتيجة يبقى مقبولًا كالسابق.
function buttonsMismatch(expectedMarkup, gotMarkup) {
  // إعادة تجميع الصفوف وحقل web_app إضافي عدّيا «مساواة كاملة»
  // (مراجعة 00:26): حدود الصفوف وكل حقول الزر جزء من العقد.
  const norm = (mk) => (Array.isArray(mk?.inline_keyboard) ? mk.inline_keyboard : [])
    .map((row) => (Array.isArray(row) ? row : [row]).map((b) => JSON.stringify(
      Object.fromEntries(Object.entries(b ?? {}).sort(([a], [c]) => a < c ? -1 : 1)))));
  const exp = norm(expectedMarkup);
  if (!exp.flat().length || gotMarkup === undefined) return false;
  return JSON.stringify(norm(gotMarkup)) !== JSON.stringify(exp);
}

// رسالة تحمل زر قدرة (#admin=) قابلة لإعادة التوجيه بالتوكن لأي محادثة
// بلا فحص صلاحية (بحث 10:26): protect_content يمنع التوجيه/الحفظ داخل
// Telegram (لا لقطة شاشة ولا نسخ رابط)، ولرسائل القدرة فقط فالتذكير
// واللوحة تفضل قابلة للمشاركة العادية بين الأربعة.
const hasAdminCapability = (text, markup) => String(text ?? '').includes('#admin=') || JSON.stringify(markup ?? '').includes('#admin='); // قدرة في النص لا الزر فقط أفلتت protect_content (تدريب 16:26)

export async function sendMessage(env, chatId, text, replyMarkup, fetchFn, threadId) {
  const protect = hasAdminCapability(text, replyMarkup) ? { protect_content: true } : {};
  const checkResult = (result, expectedThread = threadId) => {
    // ok:true ونتيجة ليست رسالة (true/نص/رقم) أو رسالة لchat آخر
    // اتحسبت توصيلًا واستهلكت حجز التذكير (تدريب 06:56 منفذ): عقد
    // نتيجة لكل طريقة، والمخالف غامض لا نجاح مؤكد.
    // كائن فارغ/بلا chat/message_id كان توصيلًا مؤكدًا يستهلك حجز
    // التذكير (مراجعة 07:26 منفذة): الهوية شرط حضور لا غياب خطأ.
    const bad = !result || typeof result !== 'object' || Array.isArray(result)
      || Number(result.chat?.id) !== Number(chatId)
      // نتيجة بموضوع غير المطلوب نجاح في مكان لا يراه المستخدم
      // (تدريب 20:56 منفذ): هوية التوجيه جزء من عقد النتيجة.
      || (Number.isInteger(expectedThread) && result.message_thread_id !== expectedThread)
      || !Number.isSafeInteger(result.message_id) || result.message_id <= 0
      // نص/أزرار مختلفة عن المرسل اتحسبت توصيلًا (مراجعة 14:56)
      || result.text !== text // غياب النص نفسه (caption فقط) عدّى توصيلًا مؤكدًا واستهلك حجز التذكير (تدريب 07:56): الحضور والمطابقة شرط لا غياب الاختلاف
      // احتواء جزئي قبل زرًا إداريًا إضافيًا لم يُرسل (تدريب 23:26 منفذ):
      // عقد الأزرار مساواة كاملة عددًا وترتيبًا لا «المتوقع موجود».
      || buttonsMismatch(replyMarkup, result.reply_markup)
      // نتيجة معادة من بوت آخر وبتاريخ 2020 قُبلت توصيلًا الآن (تدريب
      // 22:56 منفذ): هوية النتيجة مَن+متى+أين+ماذا، والحاضر منها يُفحص.
      // غياب from/date قُبل توصيلًا مؤكدًا: الحارس فحص اختلاف الهوية لا
      // حضورها، وإصلاح text لم يمتد لباقي حقول العقد (تدريب 08:26)
      || !result.from || typeof result.from !== 'object'
      || (botIdFromToken(env) !== null
        && (Number(result.from?.id) !== botIdFromToken(env) || result.from?.is_bot !== true))
      || !Number.isSafeInteger(result.date);
    // انحراف تاريخ وحده (>5 دقائق) قلب توصيلًا مؤكد الهوية لغموض صامت
    // بلا تمييز عن إعادة قديمة (تدريب 09:26): يبقى غامضًا حمايةً من
    // الإعادة، لكنه مسمّى dateSkew في الخطأ والإشعار.
    const dateSkew = !bad && Math.abs(result.date - Math.floor(Date.now() / 1000)) > 300;
    if (bad || dateSkew) {
      const err = new Error(dateSkew
        ? 'Telegram sendMessage result date skew (identity ok, date off by >300s)'
        : 'Telegram sendMessage result contract mismatch');
      if (dateSkew) err.dateSkew = true;
      err.ambiguous = true;
      throw err;
    }
    return result;
  };
  try {
    return checkResult(await tg(
    env,
    'sendMessage',
    {
      chat_id: chatId,
      text,
      // رابط يفلت لأي نص (اسم/عنوان) كان Telegram يجلبه لمعاينة من طرف
      // ثالث داخل محادثة خاصة (بحث 05:56): المعاينة مطفأة عند حد الإرسال.
      link_preview_options: { is_disabled: true },
      ...protect,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      // رد بلا message_thread_id يهبط في General والمستخدم في موضوعه
      // (تدريب 05:56 منفذ): عنوان الرد جزء من سياق الطلب.
        ...(Number.isInteger(threadId) ? { message_thread_id: threadId } : {}),
      },
      fetchFn,
    ));
  } catch (e) {
    // موضوع اتحذف قبل الرد: التأكيد ورسالة الخطأ ماتا معًا في نفس
    // العنوان الميت فتم منح admin بلا أي إبلاغ (تدريب 20:26 منفذ).
    // إعادة إرسال واحدة بلا message_thread_id لأخطاء العنوانة فقط.
    if (!Number.isInteger(threadId) || !/(message thread not found|TOPIC_CLOSED|TOPIC_DELETED)/i.test(String(e?.message ?? ''))) throw e;
    return checkResult(await tg(env, 'sendMessage', {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
      ...protect,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }, fetchFn), null); // بديل بلا موضوع عمدًا فلا يُشترط موضوع في نتيجته
  }
}

const inline = (rows) => ({ inline_keyboard: rows });
const btn = (text, callbackData) => ({ text, callback_data: callbackData });

// BOARD_URL من سر بيئة قد يخالف قيمة الريبو المحروسة: رابط شايل توكن
// المشرف يتحقق فشلًا مغلقًا — غياب ALLOWED_ORIGIN يعني لا رابط أصلًا،
// والمسار مثبّت على /fajr-board/ فمشروع شقيق على نفس الأصل لا يستلم
// التوكن، وuserinfo/query/fragment مرفوضة فلا يتسرب ما نُسخ داخل
// الرابط للمشاهدين (تدريب ومراجعة 00:56 منفذة).
// ALLOWED_ORIGIN قيمة واحدة يستهلكها CORS وزر البوت: تطبيع واحد عند
// الكل فشرطة أخيرة تشتغل في الطرفين ومسار/استعلام يُرفض في الطرفين،
// بدل مستهلك متسامح يخفي كسر مستهلك صارم (تدريب ومراجعة 01:26 منفذة).
// الخام كما كتبه المالك لا المخرج القانوني: new URL يحذف Tab/Newline ويفك
// % في المضيف ويطوي dot-segments فيتغير المضيف/المسار صامتًا وreadiness
// خضراء فوق إعداد فاسد (تدريب 14:26).
const rawUrlIdentityOk = (raw, paths) => {
  if (/[\t\r\n]/.test(raw)) return false;
  const m = raw.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)/i);
  if (!m || m[1].includes('%')) return false;
  // IPv4 بصيغة بديلة (2130706433/0x7f000001/0177.0.0.1) طبّعها new URL
  // لـ127.0.0.1 فعدّت كل فحوص المضيف وhttp المحلي (تدريب 08:56):
  // الخام غير القانوني يُرفض، والقانوني الرباعي وحده يمر.
  const host = m[1].split('@').pop().replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();
  if (/^0x[0-9a-f]+$/.test(host)) return false;
  if (/^[0-9.]+$/.test(host) && !/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host)) return false;
  if (host.split('.').some((p) => /^0x[0-9a-f]+$/.test(p))) return false;
  return paths.includes(m[2]);
};
export function allowedOrigin(env) {
  const raw = String(env.ALLOWED_ORIGIN ?? '').trim();
  if (!raw || !rawUrlIdentityOk(raw, ['', '/'])) return null;
  try {
    const url = new URL(raw);
    // نقطة أخيرة في المضيف (example.com.) قيمة لصق معقولة كانت تكسر
    // مطابقة Origin المتصفح صامتًا وزر اللوحة يخفي الكسر (مراجعة 13:26).
    // القصّ قبل حساب local: localhost. رُفضت لأن local حُسبت قبل القصّ
    // فبقي المضيف بلا نقطة وسقط في فحص DNS (مراجعة 15:26).
    if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1);
    if (url.hostname.endsWith('.')) return null; // نقطتان أخيرتان: البوت قبله والأصل كسر CORS (مراجعة 19:56)
    // http على 127.0.0.1 كان مرفوضًا وftp://localhost مقبولًا (مراجعة
    // 05:56 منفذة): مخططات صريحة، http للمحلي فقط بكل صيغه.
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname); // hostname يعيد [::1] بالأقواس (مراجعة 06:26 منفذة)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    // منفذ 0 ومضيف بنقطة بادئة/شرطة سفلية/بلا نقطة عدّوا صامتًا فالصحة
    // خضراء فوق رابط ميت (تدريب 07:26): new URL يثبت التحليل لا القانونية.
    if (url.port === '0') return null;
    const host = url.hostname;
    if (!local && !/^\[[0-9a-f:]+\]$/.test(host)
      && (!host.includes('.') || host.split('.').some((label) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)))) return null;
    // label أطول من 63 ومضيف أطول من 253 عدّيا فزر لوحة أخضر على مضيف
    // لا يُحلّ (تدريب 13:56): قانونية DNS بعد التطبيع لا التحليل وحده.
    if (!local && !host.startsWith('[')
      && (host.length > 253 || host.split('.').some((label) => label.length > 63))) return null;
    return url.origin;
  } catch { return null; }
}

export function safeBoardUrl(env) {
  const rawBoard = String(env.BOARD_URL ?? '').trim(); // بياض طرفي كسر الزر بلا تشخيص بياض (مراجعة 05:26)
  if (!rawBoard || !rawUrlIdentityOk(rawBoard, ['/fajr-board/', '/fajr-board'])) return null;
  try {
    const url = new URL(rawBoard);
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/fajr-board/' && url.pathname !== '/fajr-board') return null;
    if (url.hostname.endsWith('.')) url.hostname = url.hostname.slice(0, -1);
    if (url.hostname.endsWith('.')) return null;
    const allowed = allowedOrigin(env);
    if (!allowed || url.origin !== allowed) return null;
    url.pathname = '/fajr-board/';
    return url.href;
  } catch { return null; }
}

function boardUrlButton(env) {
  const url = safeBoardUrl(env);
  return url ? [{ text: '🌐 فتح اللوحة', url }] : null;
}

// ── المستخدمون والصلاحيات ─────────────────────────────────────────────────

/**
 * يرجع مستخدم البوت وصلاحياته، أو null لو مش مسجل/معطّل.
 * المالك من env دايمًا owner بكامل الصلاحيات حتى لو مالوش صف في الجدول.
 */
export async function getBotUser(env, telegramId) {
  // هوية نصية بصفر بادئ ("012345") أكرهها Number لمالك كامل برابط مشرف
  // (تدريب 13:56): النوع جزء من إثبات الهوية، فشل مغلق كـupdate_id.
  if (!Number.isSafeInteger(telegramId) || telegramId <= 0 || telegramId > 4503599627370495) return null; // صف DB فوق سقف 52 بت مشرف مستحيل وتذكير يفشل دائمًا (مراجعة 07:26)
  // رقم البوت نفسه في OWNER_TELEGRAM_ID بالغلط كان يبقى مالكًا ويقفل
  // المالك الحقيقي (مراجعة 19:54): البوت مش شخص أبدًا.
  const botId = Number(String(env.BOT_TOKEN ?? '').split(':')[0]);
  if (botId > 0 && Number(telegramId) === botId) return null;
  // OWNER_TELEGRAM_ID بصيغة علمية من لصق جدول بيانات (1.23E+9) حوّله
  // Number لرقم غريب فمنحه المالك ورابط المشرف (تدريب 12:56 منفذ):
  // صيغة قانونية واحدة أرقام ASCII فقط، وغيرها لا مالك.
  const ownerRaw = String(env.OWNER_TELEGRAM_ID ?? '').trim();
  const ownerId = /^[1-9]\d{0,15}$/.test(ownerRaw) && Number(ownerRaw) <= 4503599627370495 ? Number(ownerRaw) : NaN; // معرّف Telegram حتى 52 بت = 16 خانة (مراجعة 06:26) // صفر بادئ (موبايل) لا يمنح غريبًا المالك (تدريب 13:56)
  if (Number.isSafeInteger(ownerId) && ownerId > 0 && Number(telegramId) === ownerId) {
    return {
      telegram_id: ownerId,
      display_name: 'المالك',
      role: 'owner',
      can_view: 1,
      can_edit: 1,
      active: 1,
      isEnvOwner: true,
    };
  }
  const row = await env.DB.prepare(
    'SELECT telegram_id, display_name, role, can_view, can_edit, active, (SELECT COUNT(*) FROM telegram_users dup WHERE dup.telegram_id = telegram_users.telegram_id) AS dup_count FROM telegram_users WHERE telegram_id = ?' // صفا هوية متعارضان صلاحية رهينة الترتيب (تدريب 10:26),
  )
    .bind(Number(telegramId))
    .first();
  // أعلام صلاحية بقيم غير قانونية ('false' نصية/2) كانت truthy فتعطيل
  // يدوي في D1 يبان ناجحًا والمستخدم يسجّل (مراجعة 18:26 منفذة):
  // العلم 1 الرقمي فقط، وغيره مقفول — فشل مغلق كـSQL التذكير.
  if (!row || row.active !== 1 || typeof row.telegram_id !== 'number' || (row.dup_count !== undefined && row.dup_count !== 1)) return null; // هوية مكررة معزولة عند حد القراءة (تدريب 10:26) // معرّف نصي النوع هوية معزولة لا تُكرَه (مراجعة 21:26)
  // دور Admin بمسافة/حروف كبيرة أسقط الصلاحية وعرض undefined (مراجعة
  // 17:14 منفذة): تطبيع الدور عند حد القراءة لكل مستهلك.
  const dbRole = roleOf(row.role);
  // نقل الملكية في env لم يُسقط مالكًا قديمًا في القاعدة فبقيت له إدارة
  // المستخدمين وزر توكن المشرف (تدريب 19:56 منفذ): env هو مصدر السلطة،
  // وصف owner مختلف عنه يُعامل admin لحد ما يُراجع يدويًا.
  const staleOwner = dbRole === 'owner'; // وصولنا هنا يعني env لا تساويه (مختلفة أو فاسدة/غائبة): فساد مصدر السلطة كان يُحيي صف مالك كاملًا (تدريب 21:56)
  return { ...row, role: staleOwner ? 'admin' : dbRole, staleOwnerRow: staleOwner,
    can_view: row.can_view === 1 ? 1 : 0, can_edit: row.can_edit === 1 ? 1 : 0,
    active: 1, isEnvOwner: false };
}

const canView = (user) => user.role === 'owner' || user.can_view === 1;
const canEdit = (user) =>
  user.role === 'owner' || (user.role === 'admin' && user.can_edit === 1);
const isOwner = (user) => user.role === 'owner';

const ROLE_AR = Object.assign(Object.create(null), { owner: 'مالك', admin: 'مشرف (admin)', viewer: 'مشاهد (viewer)' }); // دور constructor عرض دالة موروثة (مراجعة 11:26)
const STATUS_AR = Object.assign(Object.create(null), { present: 'حاضر ✓', absent: 'غائب #' });
// اسم مشارك بسطر جديد زوّر سطور لوحة كاملة واسم 5000 حرف كسر الإرسال
// برسالة «جرّب تاني» الحتمية (تدريب 14:56 منفذ): تعقيم عند العرض —
// سطر واحد وسقف طول — مهما كان مصدر الاسم في القاعدة.
export const safeName = (name) => {
  if (typeof name !== 'string' && typeof name !== 'number' && typeof name !== 'bigint') return 'بدون اسم'; // BLOB لا يُحوَّل String (17:56)
  // قصّ خام 4096 قبل أي مسح/تقطيع: اسم مليون حرف كلّف نصف ثانية في
  // كل قراءة رغم سقف المخرج (تدريب 02:56 منفذ).
  // قصّ UTF-16 كان يقطع إيموجي لنصف surrogate وحيد في رسالة Telegram
  // (مراجعة 15:26): القص بحدود code points وتنظيف الوحيد الوارد.
  // قصّ 4096 قبل trim محا اسمًا يبدأ ببياض طويل رغم وجوده (مراجعة
  // 03:26): تخطي البياض البادئ أولًا ثم القص من أول حرف حقيقي.
  const rawName = String(name ?? '');
  const leadSkip = rawName.search(/[^\s\p{Default_Ignorable_Code_Point}\u0000-\u001F\u007F-\u009F\u2800\u3164\uFFA0\u115F\u1160\uFFFC]/u); // FE0F/034F وحشوات هانغول/برايل أكلت ميزانية القص (مراجعة 12:56)
  const flat = (leadSkip > 0 ? rawName.slice(leadSkip, leadSkip + 4096) : rawName.slice(0, 4096)).replace(/[\u0000-\u001F\u007F\u0085\u2028\u2029\u202A-\u202E\u2066-\u2069\u061C]/g, ' ')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u{E0000}-\u{E007F}]/gu, '') // محارف وسم تحمل سرًا غير مرئي (تدريب 13:56)
    .replace(/\s+/g, ' ').trim();
  // Ⓐⓗⓜⓔⓓ مرئية لكن بلا حرف/رقم فصارت «بدون اسم» (تدريب 15:56):
  // طيّ NFKC بديلًا عند غياب المرئي فقط، لا يغيّر عرض اسم سليم.
  const flatVisible = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(flat) ? flat : flat.normalize('NFKC');
  // اسم محارف تنسيق فقط (ZWSP/واصلة ناعمة/وسم) كان يظهر صفًا فارغًا
  // محسوبًا في الاكتمال بلا إشارة (مراجعة 17:56 منفذة): لا حرف/رقم/
  // إيموجي مرئي = «بدون اسم»، مع بقاء ZWNJ/ZWJ داخل اسم حقيقي.
  // اسم @victim أو رابط أو /أمر يفعّله Telegram تلقائيًا في النص الخام
  // (تدريب 01:26 منفذ): كسر الأنماط بـZWNJ غير مرئي عند العرض.
  const inert = flatVisible.replace(/@(?=[\w])/g, '@\u200c')
    .replace(/(^|\s)\/(?=[A-Za-z])/g, '$1/\u200c')
    .replace(/([\w])\.([\w])/g, '$1.\u200c$2')
    .replace(/\+(?=\d)/g, '+\u200c')
    // هاشتاج/كاش تاج في الاسم صار رابطًا نشطًا في Telegram (مراجعة
    // 11:56): كسر #/$ قبل حرف كلمة ك باقي الأنماط الخاملة.
    .replace(/#(?=[\p{L}_]|[\p{N}_]*[\p{L}])/gu, '#\u200c').replace(/\$(?=[A-Za-z_])/g, '$\u200c') // هاشتاج عربي نشط في Telegram كاللاتيني (مراجعة 12:26)
    // روابط المخططات (tg://resolve) فلتت من تعداد الأنماط النشطة
    // (تدريب 15:26): كسر صنف scheme:// كله لا أمثلة معروفة.
    .replace(/:\/\//g, ':\u200c//');
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(inert)) return 'بدون اسم';
  // قصّ code points كسر عناقيد إيموجي عند الحد فعرض شخصًا/علمًا آخر
  // (مراجعة 17:56 منفذة): القص بحدود grapheme مع بديل code points.
  const units = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(inert)].map((s) => s.segment)
    : [...inert];
  // سقف الغرافيم وحده لا يحدّ الطول: اسم «أ» + 5000 علامة تشكيل
  // غرافيم واحد بـ5001 وحدة كسر حد Telegram (مراجعة 20:26 منفذة).
  // سقف ثانٍ بوحدات UTF-16 بحدود غرافيم.
  let out = '';
  for (const unit of units.slice(0, units.length > 64 ? 63 : 64)) {
    if (out.length + unit.length > 255) { if (/[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(out)) return out + '…'; const head = [...unit].slice(0, 32).join(''); return /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(head) ? head + '…' : 'بدون اسم'; } // قنبلة تشكيل على أول حرف محَت الاسم كله «بدون اسم» (تدريب 08:56): رأس العنقود يبقى بهويته
    out += unit;
  }
  return units.length > 64 ? out.slice(0, 255) + '…' : out;
};

// مفتاح مقارنة الأسماء المعروضة: NFC/NFD والتطويل والتشكيل وياء/كاف
// فارسية متطابقة بصريًا فلا مميّز ويسجَّل للشخص الغلط (مراجعة 17:56
// منفذة). المفتاح للمقارنة فقط والعرض كما هو.
// توائم بصرية بلا مميّز (مراجعة+تدريب 20:56 منفذان): ZWNJ/ZWJ/واصلة
// ناعمة أخيرة، وفروق إملاء عربية (أ/ا، ة/ه، ى/ي، ؤ/و، ئ/ي)، وعرض
// كامل ومتشابهات سيريلية — المفتاح يطابق عين الإنسان لا النص.
const HOMOGLYPHS = { '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041A': 'K', '\u041C': 'M', '\u041D': 'H', '\u041E': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T', '\u0425': 'X', '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0397': 'H', '\u0399': 'I', '\u039A': 'K', '\u039C': 'M', '\u039D': 'N', '\u039F': 'O', '\u03A1': 'P', '\u03A4': 'T', '\u03A7': 'X', '\u03B1': 'a', '\u03BF': 'o', '\u0555': 'O', '\u13AA': 'A', '\u13B3': 'W', '\u13F4': 'Y', '\uAB7A': 'a', '\uAB83': 'w', '\uABC4': 'y', '\u03C1': 'p', '\u0455': 's', '\u0456': 'i', '\u04BB': 'h', '\u0458': 'j', '\u03BA': 'k', '\u03C4': 't', '\u0585': 'o', '\u0578': 'n', '\u0561': 'a', '\u0565': 'e', '\u0570': 'h', '\u0396': 'Z', '\u03B6': 'z', '\u039B': 'L', '\u03BB': 'l', '\u03A8': 'Y', '\u03C8': 'y', '\u0405': 'S', '\u0454': 'e', '\u0456': 'i', '\u0131': 'i', '\u0142': 'l', '\u00F8': 'o', '\u0111': 'd', '\u03BD': 'v', '\u03C5': 'u', '\u03C7': 'x', '\u03C9': 'w' } // ı/ł/ø/đ وν/υ/χ/ω (مراجعة 10:26); // Ζ/ζ توأم Z بلا مميّز (تدريب 17:56) // صغيرة سيريلية/يونانية (02:26) وأرمينية ո/ա/ե/հ (مراجعة 10:26)
const foldHomoglyphs = (s) => String(s).replace(/[\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0430\u0435\u043E\u0440\u0441\u0445\u0391\u0392\u0395\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A7\u03B1\u03BF\u0555\u13AA\u13B3\u13F4\uAB7A\uAB83\uABC4\u03C1\u0455\u0456\u04BB\u0458\u03BA\u03C4\u0585\u0578\u0561\u0565\u0570\u0396\u03B6\u039B\u03BB\u03A8\u03C8\u0405\u0454\u0131\u0142\u00F8\u0111\u03BD\u03C5\u03C7\u03C9]/g, (c) => HOMOGLYPHS[c].toLowerCase());
const SMALL_CAPS = { '\u1D00':'a','\u0299':'b','\u1D04':'c','\u1D05':'d','\u1D07':'e','\uA730':'f','\u0262':'g','\u029C':'h','\u026A':'i','\u1D0A':'j','\u1D0B':'k','\u029F':'l','\u1D0D':'m','\u0274':'n','\u1D0F':'o','\u1D18':'p','\uA7AF':'q','\u0280':'r','\uA731':'s','\u1D1B':'t','\u1D1C':'u','\u1D20':'v','\u1D21':'w','\u028F':'y','\u1D22':'z','\u0251':'a','\u0261':'g' }; // عائلة small-caps وɑ توائم بلا مميّز (تدريب 03:56)
const foldSmallCaps = (s) => String(s).replace(/[\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\uA7AF\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22\u0251\u0261]/g, (c) => SMALL_CAPS[c]); // طي small-caps للحجب كالأسماء (مراجعة 18:26)
const normalizeNameKey = (s) => foldNd(String(s).normalize('NFKC'))
  .replace(/[\u1D00\u0299\u1D04\u1D05\u1D07\uA730\u0262\u029C\u026A\u1D0A\u1D0B\u029F\u1D0D\u0274\u1D0F\u1D18\uA7AF\u0280\uA731\u1D1B\u1D1C\u1D20\u1D21\u028F\u1D22\u0251\u0261]/g, (c) => SMALL_CAPS[c]) // توأم أحمد१/أحمد1 بلا مميّز (تدريب 01:56)
  .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\u061D\u0640\u0674\u06D6-\u06ED\u2800\u3164\uFFA0\u115F\u1160\uFFFC\u{1F3FB}-\u{1F3FF}]/gu, '') // لون بشرة الاسم توأم بلا مميّز (تدريب 17:56) // علامات قرآنية وحشوات هانغول/برايل آخر الاسم توأم بلا مميّز (تدريب 14:26، مراجعة 12:56)
  .replace(/[\u06CC\u06D2\u06C7\u06D3]/g, '\u064A').replace(/[\u06A9\u06AA]/g, '\u0643').replace(/[\u06C0\u06C3]/g, '\u0647').replace(/[\u2C80\u2C81]/g, 'a') // ڪ/ے/ۀ/ⲁ (09:56) وٷ/ۓ همزة مموّجة (تدريب 10:26)
  .replace(/[\u0672\u0673]/g, '\u0627') // ٲ/ٳ همزة علوية بلا تفكيك NFKC توأم آ/إ بلا مميّز (تدريب 10:26)
  .replace(/[\u06C1\u06BE\u06D5]/g, '\u0647') // ھ/ہ/ە توائم ه بلا مميّز (تدريب 17:26)
  .replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.codePointAt(0) - (c.codePointAt(0) >= 0x06F0 ? 0x06F0 : 0x0660))) // أرقام عربية في الاسم كاللاتينية (تدريب 17:26)
  .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627').replace(/\u0629/g, '\u0647')
  .replace(/\u0649/g, '\u064A').replace(/\u0624/g, '\u0648').replace(/\u0626/g, '\u064A')
  .replace(/[\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0430\u0435\u043E\u0440\u0441\u0445\u0391\u0392\u0395\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A7\u03B1\u03BF\u0555\u13AA\u13B3\u13F4\uAB7A\uAB83\uABC4\u03C1\u0455\u0456\u04BB\u0458\u03BA\u03C4\u0585\u0578\u0561\u0565\u0570\u0396\u03B6\u039B\u03BB\u03A8\u03C8\u0405\u0454\u0131\u0142\u00F8\u0111\u03BD\u03C5\u03C7\u03C9]/g, (c) => HOMOGLYPHS[c])
  .toLowerCase()
  .replace(/[\p{M}\p{Cf}]/gu, '') // İ تخفض لـi+U+0307 بعد التجريد الأول فتوأمها يفلت (تدريب 05:56)
  .replace(/vv/g, 'w').replace(/cl/g, 'd').replace(/rn/g, 'm').replace(/0/g, 'o').replace(/5/g, 's').replace(/[1l]/g, 'i') // مركّبات vv/cl و5/S توائم (تدريب 20:26) // ملتبسات ASCII اليومية 0/O وrn/m و1/l/I توائم بلا مميّز (تدريب 05:26)
  .replace(/[\s.!؟?،,؛;:…\-•]+$/u, ''); // ترقيم أخير «أحمد.» توأم بلا مميّز (تدريب 21:56)
export const nameKeyOf = (name) => normalizeNameKey(safeName(name));
// مفتاح التسمية النهائية بلا قصّ safeName: قصّ 64 حرفًا أخفى مميّز (#id)
// نفسه فظلّت التسميات «مكررة» وتضخمت بإلحاق متكرر (فحص 22:26).
const labelKeyOf = (label) => normalizeNameKey(label);

// اسمان متطابقان لا يُميَّزان في شاشة التسجيل (مراجعة 16:26 منفذة):
// مميّز ثابت بالمعرّف عند التكرار فقط، في النص والأزرار معًا.
// تسميات معروضة فريدة كنقطة ثابتة (تدريب+مراجعة 18:26): التمييز كان
// يفحص المدخلات بس، فاسم حرفي «أحمد (#1)» لشخص ثالث صارع المميَّز
// الأول، واسم ينتهي بـ(#رقم غيره) زوّر مميّزًا. الفحص على المخرجات
// النهائية ويتكرر لحد التفرّد، وعدّاد Map لا كائن عادي (16:56).
// كشف المميّز المزوّر على صيغة مطبّعة كالمقارنة: تجريد غير المرئي وطي
// كل أرقام Nd (لا العربية/كاملة العرض فقط) فلا يفلت مزوّر وحيد بصريًا.
const foldForgedLabel = (s) => foldNd(String(s).normalize('NFKC')
  .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{M}\u061D]/gu, '')).replace(/[lI|]/g, '1').trim(); // مميّز مزوّر بحرف ملتبس (#l/#I/روماني) فلت (تدريب 20:26)
export const displayLabels = (items) => {
  // تصادم 1 و'1' بعد String(id) محا مشاركًا وكرّر اسم غيره في
  // التذكير (تدريب 01:26): تصادم المفتاح رفض معلن لا انطواء صامت.
  // لقطة هوية/اسم مرة واحدة: getter متغير محا مشاركًا وكرر المميز
  // 8 مرات (تدريب 03:26).
  const snapshot = items.map((it) => ({ id: String(it.id), name: it.name })); // الصيغة القانونية مرة واحدة: toString متغير محا مشاركًا (تدريب 06:26)
  const seenKeys = new Set();
  for (const it of snapshot) {
    const k = String(it.id);
    if (seenKeys.has(k)) throw new TypeError(`displayLabels: duplicate id key ${k}`);
    seenKeys.add(k);
  }
  const labels = snapshot.map((it) => ({ id: it.id, label: safeName(it.name) }));
  for (let round = 0; round < 4; round += 1) {
    const counts = new Map();
    for (const l of labels) counts.set(labelKeyOf(l.label), (counts.get(labelKeyOf(l.label)) ?? 0) + 1);
    let changed = false;
    for (const l of labels) {
      // مميّز مزوّر بأرقام عربية/مشرقية/كاملة العرض فلت من \d ASCII
      // فبدا مميَّزًا بمعرّف غيره (تدريب 15:56): طيّ الأرقام قبل الفحص.
      const forged = foldForgedLabel(l.label).match(/[\(\[\{]\s*#\s*(\d+)\s*[\)\]\}][\s.!؟?،,؛;:…#\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}‍️]*$/u); // لاحقة إيموجي بعد القوس أفلتت المزوّر (تدريب 22:26) // محرف خفي أخير/رقم نظام آخر/مسافة داخل القوس أفلتت (تدريب 21:26)
      if (counts.get(labelKeyOf(l.label)) > 1 || (forged && forged[1] !== String(l.id))) {
        if (!l.label.endsWith(`(#${l.id})`)) { l.label = `${l.label} (#${l.id})`; changed = true; }
      }
    }
    if (!changed) break;
  }
  // سقف 4 جولات اختُرق بسلسلة أسماء مصنوعة كلٌّ منها مفتاحه يساوي تسمية
  // سابقه بعد جولة تمييز، فخرجت تسميتان متطابقتان بصريًا (مراجعة 22:26
  // منفذة بـ6 أسماء): بعد الجولات، أي تكرار باقٍ يُلحق بمعرّفه قسرًا حتى
  // التفرّد — على المكررين فقط، وبحد بعدد العناصر.
  for (let extra = 0; extra <= labels.length + 4; extra += 1) {
    const counts = new Map();
    for (const l of labels) counts.set(labelKeyOf(l.label), (counts.get(labelKeyOf(l.label)) ?? 0) + 1);
    const dup = labels.filter((l) => counts.get(labelKeyOf(l.label)) > 1);
    if (!dup.length) break;
    for (const l of dup) l.label = `${l.label} (#${l.id})`;
  }
  const out = new Map(labels.map((l) => [String(l.id), l.label]));
  if (out.size !== labels.length) throw new TypeError('displayLabels: id key collision after snapshot');
  return out;
};
const displayNames = (participants) => displayLabels(participants);

// شبه-أمر: شرطة قيادية بعد محارف غير مرئية أو كيان bot_command.
// الرفض الصريح للمعدّل/المحوّل للأمري بس؛ غير الأمري صمت (تدريب 16:56:
// تعديل موقع حي وخبر محوّل أخذا رفض أمر وقائمة فيها زر التوكن).
const looksLikeCommand = (msg) => {
  const raw = String(msg?.text ?? msg?.caption ?? '')
    .replace(/^[\u061C\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+/, '').trim();
  const entities = [...(Array.isArray(msg?.entities) ? msg.entities : []),
    ...(Array.isArray(msg?.caption_entities) ? msg.caption_entities : [])];
  return /^[/\uFF0F]/.test(raw) || entities.some((e) => e?.type === 'bot_command');
};

// نص قائمة بميزانية حد Telegram 4096: 90 مشاركًا كسروا /board صامتًا
// (تدريب 16:26 منفذ) — قصّ معلن بعدد المحذوف لا موت صامت، والتصفيح
// الكامل مهمة 619.
export const fitTelegramText = (head, itemLines, tail, cutNote = 'اللوحة كاملة على الموقع') => {
  // نص مكان مصفوفة اتفكك حروفًا سطرًا سطرًا (تدريب 00:26): عقد أنواع
  // لكل الدوال النقية لا حيث ظهر الدرس أول مرة بس.
  if (![head, itemLines, tail].every(Array.isArray)) throw new TypeError('fitTelegramText: head/itemLines/tail لازم مصفوفات');
  // عنصر رقمي سمّم المجمّع بـNaN فتعطّل القص وتجاوز حد Telegram
  // بخمس مرات بلا خطأ (تدريب 01:26): عقد العناصر كعقد الحاويات.
  if (![...head, ...itemLines, ...tail].every((l) => typeof l === 'string')) throw new TypeError('fitTelegramText: كل سطر لازم نص');
  const budget = 4000;
  const headLines = [...head];
  // الذيل وحده (20 اسمًا عند سقف safeName) كسر 4096 رغم قص البنود
  // كلها (تدريب 23:56 منفذ): الميزانية على المخرج الكلي، والذيل
  // يُقص بعلامة معلنة لا بعدد ثابت.
  const tailLines = [...tail];
  // إعادة join الكل في كل لفة قصّ جعلت الكلفة تربيعية: رأس 2000 سطر
  // 237ms و20000 لم يخلص (تدريب 03:26). طول جارٍ يُحدَّث بالفرق.
  let total = [...headLines, ...tailLines].reduce((a, l) => a + l.length, 0)
    + Math.max(0, headLines.length + tailLines.length - 1);
  // قص UTF-16 قطع عنقود ZWJ/علم/keycap فغيّر الهوية بصريًا (تدريب
  // 05:26 منفذ): القطع عند آخر حد grapheme داخل الحد لا slice خام.
  const graphemeCut = (s, max) => {
    if (s.length <= max) return s;
    let out = '';
    const units = typeof Intl !== 'undefined' && Intl.Segmenter
      ? [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment)
      : [...s];
    for (const u of units) { if (out.length + u.length > max) break; out += u; }
    return out;
  };
  const trimSegment = (seg) => {
    while (total > budget - 120 && seg.length) {
      const last = seg[seg.length - 1];
      const over = total - (budget - 120);
      // قص بوحدات UTF-16 كان يقطع إيموجي لنصف surrogate وحيد فيرفض
      // Telegram النص (مراجعة 00:26): إسقاط high surrogate أخير قبل العلامة.
      let cut = last.length > over + 1 ? graphemeCut(last, last.length - over - 1) : '';
      if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
      const replaced = cut ? `${cut}…` : '…';
      seg[seg.length - 1] = replaced;
      total += replaced.length - last.length;
      // ذيل/رأس متعدد الأسطر: آخر سطر صار … وبقي أسبق ضخم فوق الحد
      // (مراجعة 10:56): احذفه وكمل للذي قبله لا break.
      if (replaced === '…') {
        const linesBefore = headLines.length + tailLines.length;
        seg.pop();
        total -= 1 + (linesBefore > 1 ? 1 : 0);
      }
    }
  };
  trimSegment(tailLines);
  // الرأس وحده فوق الميزانية كسر حد Telegram رغم قص البنود والذيل
  // (تدريب 21:56): ثابت المخرج يشمل كل مقطع بلا استثناء.
  trimSegment(headLines);
  const lines = [...headLines];
  let used = total; // الطول الجاري نفسه لا إعادة تجميع (تدريب 03:26)
  let shown = 0;
  for (const line of itemLines) {
    // علامة القصّ أُلحقت بعد الحلقة خارج الميزانية فبقي الهامش ضمنيًا
    // 19 حرفًا (تدريب 11:56 منفذ): احجز طولها ما دام فيه بنود بعد.
    const reserve = shown < itemLines.length ? 96 + String(cutNote ?? '').length : 0; // shown=0 بلا حجز كسر الحد بملاحظة طويلة (تدريب 02:56) // ملاحظة قص طويلة كسرت حد 4096 (مراجعة 02:26)
    if (used + line.length + 1 > budget - reserve) break;
    lines.push(line); used += line.length + 1; shown++;
  }
  if (shown < itemLines.length) {
    // ملاحظة قص أطول من الباقي كسرت 4096 رغم الحجز حين الرأس وحده ضخم
    // (تدريب 02:56): سطر العلامة نفسه يُقص بعلامة لثابت المخرج الكلي.
    let note = `… و${itemLines.length - shown} تانيين مش معروضين هنا لحد طول رسالة Telegram — ${cutNote}.`; // إحالة الموقع لقائمة مستخدمين ليست عليه كذب سياق (مراجعة 23:26)
    const room = budget - [...lines, ...tailLines].join('\n').length - 1;
    if (note.length > room) { note = room > 1 ? graphemeCut(note, room - 1) : ''; if (/[\uD800-\uDBFF]$/.test(note)) note = note.slice(0, -1); note = note ? `${note}…` : '…'; }
    lines.push(note);
  }
  return [...lines, ...tailLines].join('\n')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'); // surrogate وحيد مرّ بلا قص فرفضه Telegram (تدريب 09:56)
};

// ── شاشات البوت ───────────────────────────────────────────────────────────

// زر الرابط يوزّع ADMIN نفسه: مساواته لسر أعلى/منشور/عام كانت تسلّم
// BOT_TOKEN أو WEBHOOK_SECRET لمشرف رغم إغلاق API (مراجعة 17:26)،
// واختفاؤه بلا تفسير لغير المالك بدا عطل صلاحية (مراجعة 17:56).
const adminDistributable = (env) => {
  const adminTok = String(env.ADMIN_TOKEN ?? '').trim();
  if (!adminTok || !/^[\x21-\x7E]+$/.test(adminTok)) return false; // توكن بمسافة/غير ASCII زر مشرف ميت لا يقبله الموقع (مراجعة 08:26)
  if (['BOT_TOKEN', 'WEBHOOK_SECRET', 'VIEW_TOKEN'].some((k) => String(env[k] ?? '').trim() === adminTok)) return false;
  // صيغة مكافئة لقيمة عامة وُزّعت كمشرف (مراجعتا 18:56 و19:26):
  // نفس مصدر صيغ مصادقة الويب فلا ينحرف سطح عن سطح.
  return !isPublicSecret(env, adminTok);
};

function mainMenu(env, user) {
  const rows = [];
  if (canView(user)) rows.push([btn('📋 عرض اللوحة والسلاسل', 'board')]);
  if (canEdit(user)) rows.push([btn('✍️ تسجيل النهاردة', 'rec:today')]);
  if (isOwner(user)) {
    rows.push([btn('👥 إدارة المستخدمين', 'users')]);
    rows.push([btn('👁️ إظهار/إخفاء عناصر اللوحة', 'vis')]);
  }
  const urlRow = boardUrlButton(env);
  if (urlRow && canView(user)) rows.push(urlRow);
  const adminBoardUrl = safeBoardUrl(env);
  if (adminBoardUrl && adminDistributable(env) && canEdit(user) && canView(user)) { // مشرف تسجيل بلا مشاهدة أخذ توكنًا يفتح اللوحة كاملة (مراجعة 02:56، مهمتا 16/649) // توكن بياض فقط صنع زر #admin= فارغًا (مراجعة 12:56)
    rows.push([{ text: '🔐 فتح الموقع كمشرف (للتسجيل)', url: adminBoardUrl + '#admin=' + encodeURIComponent(String(env.ADMIN_TOKEN).trim()) }]);
  }
  // صلاحية اتمنحت بعد رسم القائمة ما كانتش تبان إلا بـ/start جديد يخمّنه
  // المستخدم (مراجعة 21:56): زر تحديث يعيد قراءة الصلاحيات من نفس الشاشة
  rows.push([btn('🔄 تحديث القائمة', 'menu')]);
  return inline(rows);
}

// مستخدم نشط بلا أي صلاحية كانت قائمته فارغة والنص يقول «اختار من
// القائمة» فيظن البوت مكسورًا (مراجعة 04:56): السبب يظهر صريحًا.
// تحذير صحة إعدادات المالك سطح واحد لكل مداخل القائمة: زر تحديث
// القائمة كان يخفي تحذير BOARD_URL وغياب ADMIN_TOKEN بلا تحذير أصلًا
// (مراجعة 09:56 منفذة).
function ownerHealthWarning(env, user) {
  // مشرف اختفى عنه زرارا اللوحة عند كسر BOARD_URL بلا تفسير فبدا
  // كعطل صلاحية (مراجعة 14:56 منفذة): سبب عام بلا تفاصيل إعداد.
  if (!isOwner(user)) {
    if (env.BOARD_URL && !safeBoardUrl(env) && (canView(user) || canEdit(user))) {
      return '\n\n⚠️ زرار فتح الموقع مخفي حاليًا بسبب كسر في إعداد الرابط — التسجيل من البوت شغال، وكلّم المالك يصلح الإعداد.';
    }
    // زر رابط المشرف اختفى صامتًا عن مشرف تسجيل بلا مشاهدة أو عند
    // غياب ADMIN_TOKEN فبدا عطل صلاحية (مراجعة 03:26): سبب عام بلا
    // تفاصيل إعداد لغير المالك.
    if (canEdit(user) && !canView(user)) {
      return '\n\n⚠️ زرار فتح الموقع كمشرف مخفي لأن صلاحية المشاهدة مقفولة لحسابك — التسجيل من البوت شغال، وكلّم المالك لو ده مش مقصود.';
    }
    if (canEdit(user) && canView(user) && safeBoardUrl(env) && !String(env.ADMIN_TOKEN ?? '').trim()) {
      return '\n\n⚠️ زرار فتح الموقع كمشرف مخفي حاليًا بسبب إعداد ناقص عند المالك — التسجيل من البوت شغال.';
    }
    // ADMIN مساوٍ لسر/قيمة عامة: الزر مخفي حمايةً وبلا أي كشف لقيمة أو
    // اسم سر لغير المالك (مراجعة 17:56) — سبب عام وطريق بديل شغال.
    if (canEdit(user) && canView(user) && safeBoardUrl(env) && !adminDistributable(env)) {
      return '\n\n⚠️ زرار فتح الموقع كمشرف مخفي حاليًا بسبب إعداد عند المالك محتاج إصلاح — التسجيل من البوت شغال، وكلّم المالك يصلح الإعداد.';
    }
    return '';
  }
  const parts = [];
  if (env.BOARD_URL && !safeBoardUrl(env)) parts.push('BOARD_URL مضبوط لكنه مرفوض (المسار أو الأصل مش مطابق للمتوقع) فزرارا فتح اللوحة والمشرف مخفيين — راجع إعداد BOARD_URL وALLOWED_ORIGIN');
  if (!String(env.ADMIN_TOKEN ?? '').trim()) parts.push('ADMIN_TOKEN غير مضبوط (أو بياض فقط) فزرار فتح الموقع كمشرف مخفي');
  // تساوي التوكنين أو صيغة لا يقبلها رابط الويب بلا تحذير صحة
  // (مراجعة 15:26): الزر يظهر والكتابة تُرفض أو الرابط يموت.
  const adminTok = String(env.ADMIN_TOKEN ?? '').trim();
  if (adminTok && adminTok === String(env.VIEW_TOKEN ?? '').trim()) parts.push('ADMIN_TOKEN يساوي VIEW_TOKEN فكل كتابة من الموقع مرفوضة — بدّل واحدًا منهما فورًا');
  // تساوي أي سرين عبر الأسطح كان بلا تحذير إلا ADMIN=VIEW: VIEW منشور
  // في config.js فمساواته WEBHOOK_SECRET تفتح تزوير ويبهوك باسم المالك
  // (مراجعة 15:56).
  const secretNames = ['ADMIN_TOKEN', 'VIEW_TOKEN', 'WEBHOOK_SECRET', 'BOT_TOKEN'];
  for (let i = 0; i < secretNames.length; i += 1) {
    for (let j = i + 1; j < secretNames.length; j += 1) {
      if (secretNames[i] === 'ADMIN_TOKEN' && secretNames[j] === 'VIEW_TOKEN') continue;
      const a = String(env[secretNames[i]] ?? '').trim();
      const b = String(env[secretNames[j]] ?? '').trim();
      if (a && a === b) parts.push(`${secretNames[i]} يساوي ${secretNames[j]} فتسريب أحدهما يكشف الآخر — بدّل واحدًا منهما فورًا`);
    }
  }
  // غياب إعداد كامل كان صامتًا في سطح المالك فبدا عطل صلاحية/رابط
  // (مراجعة 15:56).
  if (!String(env.VIEW_TOKEN ?? '').trim()) parts.push('VIEW_TOKEN غير مضبوط فالمشاهدون ينزّلون للوضع التجريبي');
  if (!String(env.BOARD_URL ?? '').trim()) parts.push('BOARD_URL غير مضبوط فزرارا فتح اللوحة والمشرف مخفيين');
  if (!String(env.ALLOWED_ORIGIN ?? '').trim()) parts.push('ALLOWED_ORIGIN غير مضبوط فالموقع لا يقدر يكلم الـAPI من المتصفح');
  // BOT_USERNAME فارغ: كل أمر موجّه /start@bot يُرفض بلا إشارة في أي
  // سطح (مراجعة 21:56) — تحذير مالك صريح لا صمت.
  if (!/^(?!.*__)[A-Za-z][A-Za-z0-9_]{1,28}bot$/i.test(String(env.BOT_USERNAME ?? '').trim().replace(/^@/, ''))) parts.push('BOT_USERNAME غير مضبوط أو صيغته غلط فالأوامر الموجهة للبوت (/start@...) تُرفض — اضبطه في [vars]');
  if (adminTok && /[^\x21-\x7E]/.test(adminTok)) parts.push('ADMIN_TOKEN فيه مسافات/محارف غير ASCII فرابط المشرف قد لا يقبله الموقع — بدّله بسر ASCII بلا مسافات');
  // سر قصير سهل الكتابة قُبل وعُرض في رابط المشرف بلا إشارة والتخمين
  // بلا سقف (تدريب 10:56 منفذ بـ4821): تحذير صحة لا رفض يقفل المالك.
  for (const k of ['ADMIN_TOKEN', 'VIEW_TOKEN', 'WEBHOOK_SECRET']) {
    const v = String(env[k] ?? '').trim();
    if (v && v.length < 32) parts.push(`${k} قصير (${v.length} حرفًا) وسهل التخمين — بدّله بسر عشوائي 32 حرفًا فأكثر`);
  }
  // سر يساوي قيمة عامة منشورة (BOARD_URL) طوله يعدي وكل مشاهد يعرفه
  // فيسجّل كمشرف/يزوّر ويبهوك بلا تحذير (تدريب 16:26).
  for (const k of secretNames) {
    const v = String(env[k] ?? '').trim();
    // المقارنة الحرفية بقيم env عمت عن الصيغ المكافئة فاختفى الزر بلا
    // تحذير (مراجعة 21:26): نفس فحص الحظر القانوني، واسم السر فقط.
    if (v && isPublicSecret(env, v)) parts.push(`${k} يساوي قيمة عامة معروفة أو صيغة مكافئة لها — بدّله بسر عشوائي فورًا`);
  }
  return parts.length ? `\n\n⚠️ تنبيه للمالك: ${parts.join('؛ ')}.` : '';
}

function menuText(env, user, greeting) {
  return !canView(user) && !canEdit(user) && !isOwner(user)
    ? 'صلاحياتك في البوت موقوفة حاليًا — كلّم المالك لو ده مش مقصود، وبعد ما يفعّلها دوس «تحديث القائمة».'
    : greeting;
}

async function boardText(env, user) {
  const { participants, records, settings, startDate, startDateInvalid, startDateOutOfRange, isolatedParticipantIds = [], isolatedCount = isolatedParticipantIds.length, isolatedDiagnostics = [], orphanParticipantCount = 0, orphanRecordCount = 0, orphanRecordDates = {}, invalidRecordCount = 0, unknownStatusCount = 0, invalidParticipantFieldCount = 0, settingsTypeInvalidKeys = [], settingsConflictKeys = [], settingsNearMatchKeys = [], settingsBoolInvalidKeys = [] } = await getBoardData(env);
  const today = cairoNowParts().date;
  // السلاسل تتحسب من تاريخ البداية (لو المالك ضبطه، وإلا من أول يوم مسجل)
  // لحد النهاردة، وكل يوم في النص من غير تسجيل يتحسب ؟ مؤقت.
  // من غير تاريخ بداية ومن غير أي سجلات ما نخترعش بداية: السلسلة = الأساسية.
  const recordedDates = Object.keys(records).filter((d) => d >= INITIATIVE_START && d <= today).sort(); // سجل قبل البداية كان يضخّم سلسلة البوت فوق الأساس (مراجعة 06:26)
  const rangeStart =
    // تاريخ إعداد فاسد (1026) ضخّم السلسلة لـ365 ألفًا (تدريب 01:56):
    // نفس عقد تواريخ التسجيل عند القراءة. والفاسد/الغائب كان يسقط هنا
    // لأول سجل بينما الموقع يسقط للبداية الثابتة، فبوت 18 وموقع 1 مؤقتة
    // لنفس البيانات (مراجعة 22:26 منفذة): احتياطي واحد للسطحين.
    isValidDateString(startDate) && startDate >= INITIATIVE_START && startDate <= today
      ? startDate : (recordedDates.length ? INITIATIVE_START : undefined);
  const dates = [];
  if (rangeStart) {
    const cursor = new Date(`${rangeStart}T00:00:00Z`);
    const end = new Date(`${today}T00:00:00Z`);
    while (cursor <= end) {
      dates.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }
  const streaks = computeStreaks(participants, records, dates);
  const { complete } = dayCompleteness(participants, records[today]);
  const dayComplete = complete && !isolatedCount && !(orphanRecordDates?.[today] ?? 0); // معزول/يتيم اليوم لا يُعلن اليوم مكتملًا بدونهما (مراجعة 10:56، تدريب 08:26)

  const showStreaks = settings.showStreaks || isOwner(user);
  const names = displayNames(participants);
  const itemLines = [];
  for (const p of participants) {
    const todayStatus = normalizeStatus(records[today]?.[p.id]);
    const todayLabel =
      todayStatus === 'present'
        ? STATUS_AR.present
        : todayStatus === 'absent'
          ? STATUS_AR.absent
          : 'لسه ما اتسجلش ؟';
    let line = `• ${names.get(String(p.id))}: ${todayLabel}`;
    if (showStreaks) {
      const s = streaks[String(p.id)];
      line += ` — السلسلة: ${s.streak}${s.provisional ? ' (مؤقتة، فيها أيام ؟)' : ''}`;
    }
    itemLines.push(line);
  }
  const tail = ['', !participants.length ? '⚠️ مفيش مشاركين نشطين أصلًا — الاكتمال مش محسوب.' : dayComplete ? '✅ تسجيل النهاردة كامل.' : '⏳ تسجيل النهاردة لسه مش كامل.'];
  if (isolatedCount) tail.push(`⚠️ ${isolatedCount} مشارك معزول لتعارض هوية في القاعدة — اليوم مش مكتمل لحد ما يتصلح.`);
  if (isOwner(user) && settingsBoolInvalidKeys.length) tail.push(`⚠️ قيم إظهار غير معروفة (${settingsBoolInvalidKeys.join('، ')}) فالعنصر مخفي لحد ما تتصلح القيمة في القاعدة.`);
  if (isOwner(user) && settingsConflictKeys.length) tail.push(`⚠️ إعدادات متعارضة الصفوف (${settingsConflictKeys.join('، ')}) فشغالة بالافتراضي/مقفولة لحد ما تتصلح الصفوف المكررة.`); // تعارض title/start_date بلا سطح بوت (مراجعة 19:56)
  if (isOwner(user) && settingsNearMatchKeys.length) tail.push(`⚠️ مفاتيح إعدادات شبه مطابقة بمحارف غير مرئية (${settingsNearMatchKeys.join('، ')}) متجاهلة — راجعها في القاعدة.`);
  // تشخيص {id,reason} للمالك/المشرف بس لا المشاهد (مراجعة 17:56)
  if (isolatedDiagnostics.length && (isOwner(user) || canEdit(user))) {
    const reasonAr = { 'non-text-name': 'اسم غير نصي', 'invalid-active': 'active شاذ', 'invalid-id': 'معرّف فاسد', 'active-conflict': 'تعارض active', 'duplicate-conflict': 'صفوف متعارضة' };
    tail.push(`🔎 تشخيص المعزولين: ${isolatedDiagnostics.slice(0, 10).map((d) => `#${d.id} (${reasonAr[d.reason] ?? d.reason})`).join('، ')}${isolatedDiagnostics.length > 10 ? ` … و${isolatedDiagnostics.length - 10} تانيين` : ''}.`);
  }
  if (invalidRecordCount && (isOwner(user) || canEdit(user))) {
    tail.push(`⚠️ ${invalidRecordCount} سجل بتاريخ غير صالح (زي تاريخ بساعة من استيراد) مش محسوب في اللوحة — صلّح صيغة التاريخ في القاعدة.`);
  }
  if (invalidParticipantFieldCount && (isOwner(user) || canEdit(user))) {
    tail.push(`⚠️ ${invalidParticipantFieldCount} حقل مشارك فاسد (سلسلة أساسية/ترتيب) اتصفّر أو اتأخر — صلّحه في القاعدة.`);
  }
  if (unknownStatusCount && (isOwner(user) || canEdit(user))) {
    tail.push(`⚠️ ${unknownStatusCount} سجل بحالة غير معروفة مش محسوب في اللوحة — صلّح قيمة الحالة في القاعدة.`);
  }
  if (orphanRecordCount && (isOwner(user) || canEdit(user))) {
    tail.push(`⚠️ ${orphanRecordCount} سجل يتيم بلا صف مشارك (${orphanParticipantCount} معرّف شبح) — مش محسوب في اللوحة ومحتاج إصلاح يدوي.`);
  }
  if (settingsTypeInvalidKeys.length && isOwner(user)) {
    tail.push(`⚠️ إعدادات بقيم غير نصية (${settingsTypeInvalidKeys.join('، ')}) فالعنوان/الإظهار شغالين بالافتراضي أو مقفولين — صلّح نوع القيمة في القاعدة.`);
  }
  if (!settings.showStreaks && isOwner(user)) {
    tail.push('ℹ️ السلاسل مخفية عن المشاهدين حاليًا (إنت شايفها لأنك المالك).');
  }
  if (startDateInvalid && isOwner(user)) {
    tail.push('⚠️ إعداد start_date في القاعدة مش تاريخ صالح فمتجاهل، والبداية شغالة بالثابتة 22/12 — صلّحه يدويًا لو قصدك بداية تانية.');
  }
  if (startDateOutOfRange && isOwner(user)) {
    tail.push(`⚠️ إعداد start_date مضبوط على ${startDateOutOfRange} وده برّه النطاق (قبل 22/12 أو في المستقبل) — راجعه، يمكن غلطة سنة واقفة بالتذكيرات.`);
  }
  return fitTelegramText([`🕌 ${settings.title}`, `📅 النهاردة: ${today}`, ''], itemLines, tail);
}

// بصمة لقطة الغائبين لزر تأكيد «الكل حاضر»: حمل المعرّفات نصيًا كان
// يتجاوز حد callback_data (64 بايت) عند 15 غائبًا فيموت التأكيد برسالة
// «جرّب تاني» الحتمية الفشل (تدريب 08:56 منفذ). البصمة ثابتة الطول
// والمطابقة مساواة مجموعات عبر البصمة؛ الأزرار القديمة بالمعرّفات
// لسه مقبولة في مسار القراءة.
async function snapshotTag(ids) {
  const data = new TextEncoder().encode([...ids].sort((a, b) => a - b).join('-'));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

// بصمة اسم قصيرة لتأكيد الحذف: الاسم المعروض أساس القرار فلا بد داخل
// الربط، وإلا زر قديم يحذف تجسيدًا جديدًا باسم آخر (تدريب 15:26).
async function nameTag(name) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(name ?? '')));
  // 4 بايتات تصادمت بعد ~11 ألف اسم ببحث عيد ميلاد فزر حذف قديم قد
  // يحذف تجسيدًا باسم مصادم (تدريب 03:26 منفذ): 8 بايتات، وزر udel2
  // بمعرّف 15 خانة يفضل داخل حد callback الـ64 بايت (61).
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function recordScreen(env, date, page = 0) {
  const { participants, records, startDate, isolatedParticipantIds = [], isolatedCount = isolatedParticipantIds.length, orphanRecordDates = {} } = await getBoardData(env);
  const names = displayNames(participants);
  const itemLines = [];
  const rows = [];
  // 101 مشاركًا = 305 أزرار وقصّ Telegram الصامت عند 300 يخفي آخر
  // مشارك وزرَّي التنقل (تدريب 18:56 منفذ): تصفيح 20 كشاشة المستخدمين.
  const PAGE = 20;
  const pages = Math.max(1, Math.ceil(participants.length / PAGE));
  const cur = Math.min(Math.max(0, page), pages - 1);
  if (pages > 1) itemLines.push(`صفحة ${cur + 1} من ${pages} (${participants.length} مشارك)`);
  for (const p of participants.slice(cur * PAGE, cur * PAGE + PAGE)) {
    const status = normalizeStatus(records[date]?.[p.id]);
    const label =
      status === 'present' ? STATUS_AR.present : status === 'absent' ? STATUS_AR.absent : '؟';
    itemLines.push(`• ${names.get(String(p.id))}: ${label}`);
    // زر قديم قلب غيابًا أحدث صامتًا (تدريب 21:26 منفذ): الزر يحمل الحالة
    // اللي شافها وقت الرسم (p/a/n) والضغط عند اختلافها يعيد العرض بلا كتابة.
    const expected = status === 'present' ? 'p' : status === 'absent' ? 'a' : 'n';
    if (date < INITIATIVE_START || date > cairoNowParts().date || (isValidDateString(startDate) && startDate >= INITIATIVE_START && date < startDate)) { // أزرار محكوم عليها بالرفض قبل start_date (مراجعة 05:26)؛ والمستقبل مسح تصحيحي بس (مراجعة 10:26)
      // مسح تصحيحي قبل البداية مسموح خادميًا وغير قابل للوصول من أي سطح
      // (مراجعة 21:26): شاشة مسح فقط، لا حاضر/غائب قبل البداية.
      rows.push([btn(`${names.get(String(p.id))}: مسح ؟`, `set:${date}:${p.id}:none:${cur}:${expected}`)]);
    } else {
      rows.push([
        btn(`${names.get(String(p.id))}: حاضر ✓`, `set:${date}:${p.id}:present:${cur}:${expected}`),
        btn('غائب #', `set:${date}:${p.id}:absent:${cur}:${expected}`),
        btn('مسح ؟', `set:${date}:${p.id}:none:${cur}:${expected}`),
      ]);
    }
  }
  const { complete, missingIds } = dayCompleteness(participants, records[date]);
  const missingNames = participants.filter((p) => missingIds.includes(p.id)).map((p) => names.get(String(p.id)));
  const missingText = missingNames.length > 20
    ? `${missingNames.slice(0, 20).join('، ')} … و${missingNames.length - 20} تانيين`
    : missingNames.join('، ');
  // شاشة التسجيل أعلنت اكتمالًا فوق معزول هوية مخفي (مراجعة 11:26)
  const orphanToday = orphanRecordDates?.[date] ?? 0; // شاشة التسجيل أعلنت اكتمالًا فوق يتيم نفس اليوم رغم حسم 08:26 في التذكير (مراجعة 08:56)
  const tail = ['', !participants.length ? '⚠️ مفيش مشاركين نشطين أصلًا.' : isolatedCount ? `⚠️ ${isolatedCount} مشارك معزول لتعارض هوية — اليوم مش مكتمل لحد ما يتصلح.` : orphanToday ? `⚠️ اليوم فيه ${orphanToday} سجل يتيم بلا مشارك — مش مكتمل لحد ما يتصلح.` : complete ? '✅ اليوم ده اكتمل.' : `⏳ باقي ${missingNames.length}: ${missingText}`];
  if (pages > 1) {
    const nav = [];
    if (cur > 0) nav.push(btn('⬅️ السابق', `rec:${date}:${cur - 1}`));
    if (cur < pages - 1) nav.push(btn('التالي ➡️', `rec:${date}:${cur + 1}`));
    rows.push(nav);
  }
  if (date >= INITIATIVE_START && date <= cairoNowParts().date && !(isValidDateString(startDate) && startDate >= INITIATIVE_START && date < startDate)) rows.push([btn('✅ الكل حاضر', `all:${date}`)]); // قبل start_date كل كتاباته مرفوضة (مراجعة 05:56)
  rows.push([btn('⬅️ القائمة الرئيسية', 'menu')]);
  return { text: fitTelegramText([`✍️ تسجيل يوم ${date}`, 'اختار حالة كل واحد:'], itemLines, tail), replyMarkup: inline(rows) };
}

// جيل كتابات إدارة المستخدم في settings (لا عمود جديد يحتاج ترحيل):
// يزيد مع adduser وكل زر كتابة وحذف، فزر من شاشة أقدم يترفض بصوت.
// كل صفوف مفتاح الجيل: قاعدة بلا PK فيها ugen/visgen مكرر (متطابق أو
// متعارض) كان .first() يخفيه وclaim يحدّث الصفين changes=2 فيُرفض
// الزر برسالة «قديم» مضللة والجيل يتحرق (تدريب/مراجعة 17:56).
// التكرار فساد معلن (null) بلا كتابة ولا حرق، لحد إصلاح يدوي.
async function settingGenRows(env, key) {
  const res = await env.DB.prepare('SELECT key, value FROM settings WHERE key = ?')
    .bind(key).all();
  const rows = assertD1Read(res, 'setting-gen');
  // ترشيح بالمفتاح في JS كمان: لا نثق إن كل سطح طبّق WHERE فعلًا
  return rows.filter((r) => r.key === undefined || r.key === key);
}
async function settingGen(env, key) {
  const rows = await settingGenRows(env, key);
  if (rows.length > 1) {
    console.error('setting gen duplicate rows, corrupt:', key, rows.length);
    return null;
  }
  const row = rows[0];
  if (!row) return 0;
  // قيمة فاسدة كانت ترجع صفرًا فتُحيي أقدم الأزرار (مراجعة 18:56):
  // الفاسد «غير معروف» يُرفض، لا صفر.
  // «007» غير قانونية كانت تقفل الأزرار للأبد برسالة «اتغيّر» المضللة
  // لأن CAS يقارن بـ«7» (مراجعة 20:26 منفذة): غير القانونية فاسدة.
  const genValue = dbText(row.value); // جيل BLOB '7' قفل الإدارة للأبد (مراجعة 03:56)
  return genValue !== null && /^\d+$/.test(genValue) && Number.isSafeInteger(Number(genValue))
    && String(Number(genValue)) === genValue
    ? Number(genValue) : null;
}
// حجز الجيل ذرّيًا قبل الكتابة (تدريب 19:26 منفذ بحاجز): فحص ثم كتابة
// عبر await سمح لضغطتين بنفس الجيل أن تنفّذا معًا. CAS في SQL نفسه:
// الخاسر changes=0 فيُرفض كقديم، والجيل الفاسد/القريب من حد الأمان لا
// يُصفَّر إلى 1 فيُحيي أقدم زر (مراجعة 19:26 منفذة).
async function claimSettingGen(env, key, expected) {
  if (expected === null || expected >= Number.MAX_SAFE_INTEGER - 1) return false;
  // تكرار الصفوف يُفحص قبل أي كتابة: تحديث الصفين حرق جيل بلا تنفيذ
  // ورسالة قِدَم كاذبة (17:56). null = فساد/فشل قاعدة لا قِدَم زر،
  // والشاشة المعروضة بعده تسمّي الفساد صراحة.
  let existing;
  try { existing = await settingGenRows(env, key); } catch { return null; }
  if (existing.length > 1) {
    console.error('setting gen duplicate rows, claim refused:', key, existing.length);
    return null;
  }
  let saved = expected === 0
    ? await env.DB.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ).bind(key, '1').run()
    : await env.DB.prepare(
      'UPDATE settings SET value = ? WHERE key = ? AND CAST(value AS TEXT) = ? AND (SELECT COUNT(*) FROM settings WHERE key = ?) = 1',
    ).bind(String(expected + 1), key, String(expected), key).run();
  if (!saved || saved.success === false) return null; // فشل قاعدة لا قِدَم زر
  if (expected === 0 && saved.meta && saved.meta.changes === 0) {
    // صف موجود بقيمة «0» (يدوي/استعادة) كان يقفل الأزرار للأبد لأن
    // INSERT OR IGNORE يفشل دائمًا (مراجعة 20:26 منفذة): CAS ثانٍ على
    // «0» نفسها — والجيل الأعلى من صفر لا يطابق فيبقى الزر القديم مرفوضًا.
    saved = await env.DB.prepare(
      'UPDATE settings SET value = ? WHERE key = ? AND CAST(value AS TEXT) = ? AND (SELECT COUNT(*) FROM settings WHERE key = ?) = 1' // جيل BLOB '0' قفل الأزرار للأبد بمقارنة حرفية (مراجعة 04:26),
    ).bind('1', key, '0', key).run();
    if (!saved || saved.success === false) return null;
  }
  return saved.meta?.changes === 1; // غياب meta كان حجز جيل ناجحًا بلا دليل فدهس زر قديم قرارًا أحدث (مراجعة 22:56)
}
async function bumpSettingGen(env, key) {
  const current = await settingGen(env, key);
  if (current === null) return false;
  return claimSettingGen(env, key, current);
}
const userGen = (env, telegramId) => settingGen(env, `ugen:${telegramId}`);
const bumpUserGen = (env, telegramId) => bumpSettingGen(env, `ugen:${telegramId}`);

async function usersScreen(env, page = 0, focusId = null) {
  const results = assertD1Read(await env.DB.prepare(
    'SELECT telegram_id, display_name, role, can_view, can_edit, active FROM telegram_users ORDER BY role, display_name, telegram_id',
  ).all(), 'telegram_users'); // success:false كان يعرض شاشة فارغة كاذبة (تدريب 15:26)
  const lines = ['👥 إدارة المستخدمين', '',
    // مالك البيئة بلا صف كان غائبًا من سطح الإدارة نفسه فلا يُتحقق رقمه
    // المضبوط من البوت (مراجعة 07:26).
    `• مالك البيئة (OWNER_TELEGRAM_ID) — ${/^[1-9]\d{0,15}$/.test(String(env.OWNER_TELEGRAM_ID ?? '').trim()) && Number(String(env.OWNER_TELEGRAM_ID).trim()) <= 4503599627370495 ? String(env.OWNER_TELEGRAM_ID).trim() : 'غير مضبوط أو صيغته غلط ⚠️'}`]; // قيمة خام بسطر جديد زوّرت سطر مالك (مراجعة 15:26)
  const rows = [];
  if (!results.length) lines.push('مفيش مستخدمين مسجلين لسه غيرك.');
  // شاشة بلا صفحات ماتت نهائيًا بعد ~41 مستخدمًا (حد Telegram 4096،
  // تدريب 13:56): 20 في الصفحة وأزرار تنقّل، وآخر مستخدم قابل للوصول.
  const PAGE = 20;
  const pages = Math.max(1, Math.ceil(results.length / PAGE));
  // المضاف الجديد كان يختفي من شاشة نجاحه لو ترتيبه في صفحة تانية
  // (مراجعة 14:26 منفذة): صفحة التركيز تُحسب من نفس ترتيب الاستعلام.
  if (focusId != null) {
    const idx = results.findIndex((u) => String(u.telegram_id) === String(focusId));
    if (idx >= 0) page = Math.floor(idx / PAGE);
  }
  const cur = Math.min(Math.max(0, page), pages - 1);
  if (pages > 1) lines.push(`صفحة ${cur + 1} من ${pages} (${results.length} مستخدم)`);
  // زرّا مستخدمين بنفس الاسم متطابقان بلا مميّز (مراجعة 17:14 منفذة)
  // ودور شاذ الصيغة عرض undefined: مميّز عند التكرار ودور مطبَّع/خام معقّم.
  // صفوف مكررة المعرّف (قاعدة قديمة بلا PK) رمت displayLabels فقتلت
  // شاشة الإدارة كلها (مراجعة 16:26): تسميات من أول ظهور والمكرر معزول معلن.
  const idCounts = new Map();
  for (const u of results) idCounts.set(String(u.telegram_id), (idCounts.get(String(u.telegram_id)) ?? 0) + 1);
  const seenIds = new Set();
  const userLabels = displayLabels(results.filter((u) => !seenIds.has(String(u.telegram_id)) && seenIds.add(String(u.telegram_id))).map((u) => ({ id: u.telegram_id, name: scrubSecrets(env, u.display_name || u.telegram_id) }))); // display_name خارج الحجب سلّم توكنًا لصاحبه (مراجعة 06:26)
  const roleLabel = (role) => ROLE_AR[roleOf(role)] ?? `${safeName(scrubSecrets(env, dbText(role) ?? role))} ⚠️ دور غير معروف`; // دور ملصوق فيه سر خرج بلا حجب (مراجعة 19:56) // القائمة عرضته خامًا بلا علامة (مراجعة 03:26)
  const envOwnerId = /^[1-9]\d{0,15}$/.test(String(env.OWNER_TELEGRAM_ID ?? '').trim()) && Number(String(env.OWNER_TELEGRAM_ID).trim()) <= 4503599627370495
    ? Number(String(env.OWNER_TELEGRAM_ID).trim()) : NaN;
  for (const u of results.slice(cur * PAGE, cur * PAGE + PAGE)) {
    lines.push(
      // مالك قاعدة قديم ظهر «مالك» بلا أي إشارة أنه يُعامل admin وبلا
      // مسار إلغاء (تدريب 22:26 منفذ): التسمية تسمّي حالته الفعلية.
      `• ${userLabels.get(String(u.telegram_id))} — ${roleOf(u.role) === 'owner' && Number(u.telegram_id) !== envOwnerId ? 'مالك قديم ⚠️ (يُعامل admin)' : roleLabel(u.role)}${u.active === 1 ? '' : ' (معطّل)'} — ${typeof u.telegram_id === 'number' && Number.isSafeInteger(u.telegram_id) ? u.telegram_id : 'غير رقمي'}`, // معرّف نصي خام بسطر زوّر سطر مالك وتجاوز الحجب (مراجعة 21:56)
    );
    // معرّف نصي النوع: التذكير كان يوصله والبوت يرفضه والإدارة لا تجده
    // (مراجعة 21:26): معزول معلن بلا زر إدارة ميت.
    // معرّف رقمي فوق 2^53 يُقرأ مقرّبًا لشخص آخر فزر إدارته يدير غيره
    // (مراجعة 23:26): الآمن الموجب بس له زر، وغيره معزول معلن.
    if (idCounts.get(String(u.telegram_id)) > 1) lines.push('  ⚠️ الصف اللي فوق معرّفه مكرر في القاعدة فمعزول بلا زر إدارة — صلّح التكرار في القاعدة.');
    else if (typeof u.telegram_id === 'number' && Number.isSafeInteger(u.telegram_id) && u.telegram_id > 0) rows.push([btn(`⚙️ ${userLabels.get(String(u.telegram_id))}`, `user:${u.telegram_id}`)]);
    else lines.push('  ⚠️ الصف اللي فوق معرّفه غير رقمي النوع أو غير آمن فمعزول: لا تذكير ولا دخول ولا إدارة — صلّح نوعه في القاعدة.');
  }
  lines.push(
    '',
    'لإضافة مستخدم ابعت:',
    '/adduser رقم_التليجرام الاسم admin',
    'أو من غير الدور يبقى viewer:',
    '/adduser رقم_التليجرام الاسم',
  );
  if (pages > 1) {
    const nav = [];
    if (cur > 0) nav.push(btn('⬅️ السابق', `users:${cur - 1}`));
    if (cur < pages - 1) nav.push(btn('التالي ➡️', `users:${cur + 1}`));
    rows.push(nav);
  }
  rows.push([btn('⬅️ القائمة الرئيسية', 'menu')]);
  // 20 اسمًا عند سقف safeName كسروا حد Telegram 4096 فماتت شاشة
  // الإدارة نفسها (مراجعة 04:00 منفذة): قصّ معلن بالمساعد المشترك.
  return { text: fitTelegramText(lines.slice(0, 3), lines.slice(3, -5), lines.slice(-5), 'باقي أسماء الصفحة في الأزرار تحت'), replyMarkup: inline(rows) };
}

async function userDetailScreen(env, telegramId) {
  const rawU = await env.DB.prepare(
    'SELECT telegram_id, display_name, role, can_view, can_edit, active FROM telegram_users WHERE telegram_id = ?',
  )
    .bind(telegramId)
    .first();
  if (!rawU || typeof rawU.telegram_id !== 'number' || !Number.isSafeInteger(rawU.telegram_id) || rawU.telegram_id <= 0) return { text: 'المستخدم ده مش موجود أو معرّفه غير رقمي النوع أو غير آمن فمعزول — صلّح نوعه في القاعدة.', replyMarkup: inline([[btn('⬅️ المستخدمين', 'users')]]) };
  const u = { ...rawU, role: roleOf(rawU.role),
    can_view: rawU.can_view === 1 ? 1 : 0, can_edit: rawU.can_edit === 1 ? 1 : 0,
    active: rawU.active === 1 ? 1 : 0 }; // أعلام غير قانونية مقفولة (مراجعة 18:26)
  // جيل حالة المستخدم في أزرار الكتابة (تدريب 18:26): زر ترقية قديم
  // بعد حذف وإعادة إضافة مشاهدًا رقّى admin صامتًا؛ القيمة المستهدفة
  // تحمي إعادة التسليم لا قِدَم القصد، والجيل يتبدل مع كل كتابة إدارية.
  let gen = await userGen(env, telegramId);
  if (gen === 0) {
    // شاشة المستخدم كانت تُصدر أزرار ugen بجیل صفر عند غياب الصف فحذف
    // الصف أحيا أقدم زر ترقية فوق قرارات أحدث، وشاهد القبر طُبّق على
    // visgen وحده (تدريب 11:26): تهيئة زمنية كالإظهار بالضبط.
    const rows0 = await settingGenRows(env, `ugen:${telegramId}`).catch(() => null);
    if (rows0 && rows0.length === 0) {
      const seed = Math.floor(Date.now() / 1000);
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
        .bind(`ugen:${telegramId}`, String(seed)).run().catch(() => null);
      if (ins && ins.success !== false && ins.meta?.changes === 1) gen = seed;
      else gen = await userGen(env, telegramId);
    }
  }

  const envOwnerId = /^[1-9]\d{0,15}$/.test(String(env.OWNER_TELEGRAM_ID ?? '').trim()) && Number(String(env.OWNER_TELEGRAM_ID).trim()) <= 4503599627370495
    ? Number(String(env.OWNER_TELEGRAM_ID).trim()) : NaN;
  const staleOwner = u.role === 'owner' && Number(u.telegram_id) !== envOwnerId;
  const text = [
    `👤 ${safeName(scrubSecrets(env, u.display_name))}`,
    `الرقم: ${u.telegram_id}`,
    `الدور: ${staleOwner ? 'مالك قديم ⚠️ — يُعامل admin لحد ما تخفّضه من الزرار تحت' : (ROLE_AR[u.role] ?? `${safeName(scrubSecrets(env, u.role))} ⚠️ دور غير معروف — أزرار الدور مقفولة، صلّحه بـ/adduser أو الحذف وإعادة الإضافة`)}`,
    `يقدر يشوف: ${u.can_view ? 'أيوه' : 'لأ'}`,
    // دور خام owner قال «أيوه» وcan_edit=0 فعليًا لا (مراجعة 22:56) — تعليق كود لا نص رسالة (مراجعة 00:26)
    `يقدر يسجّل: ${canEdit(staleOwner ? { ...u, role: 'admin' } : u) ? 'أيوه' : 'لأ'}${u.role === 'viewer' && u.can_edit ? ' (can_edit مضبوطة بس المشاهد ما يسجّلش)' : ''}`,
    `الحالة: ${u.active ? 'نشط' : 'معطّل'}`,
  ].join('\n');

  const rows = [];
  if (gen === null) {
    // جيل فاسد: لا أزرار كتابة أصلًا بدل زر برقم مخترع (مراجعة 18:56)
    rows.push([btn('⬅️ المستخدمين', 'users')]);
    return { text: `${text}\n⚠️ جيل أزرار المستخدم ده فاسد في الإعدادات، فأزرار التغيير مقفولة لحد ما يتصلح يدويًا.`, replyMarkup: inline(rows) };
  }
  if (u.role === 'admin' || u.role === 'viewer') { // دور مجهول: زر ترقية كان حلقة ميتة برسالة «اتغيّر» كاذبة (مراجعة 02:56)
    rows.push([
      btn(
        u.role === 'admin' ? '⬇️ تخفيض لـ viewer' : '⬆️ ترقية لـ admin',
        `urole:${u.telegram_id}:${u.role === 'admin' ? 'viewer' : 'admin'}:${gen}`,
      ),
    ]);
  }
  // صف owner كان يتعطّل ويُحذف من الأزرار رغم حمايته في باقي الأسطح
  // (تدريب 17:26 منفذ): لا أزرار كتابة للمالك أصلًا.
  if (u.role === 'owner' && !staleOwner) { rows.push([btn('⬅️ المستخدمين', 'users')]); return { text, replyMarkup: inline(rows) }; }
  if (staleOwner) {
    // نقل الملكية في env أبقى للقديم التسجيل ورابط توكن المشرف وبلا أي
    // مسار إلغاء داخل البوت (تدريب 22:26 منفذ): تخفيض صريح بجيل، وبعده
    // تشتغل أزرار admin العادية (تعطيل/حذف/أعلام).
    rows.push([btn('⬇️ تخفيض المالك القديم لـ admin', `ustale:${u.telegram_id}:${gen}`)]);
    rows.push([btn('⬅️ المستخدمين', 'users')]);
    return { text, replyMarkup: inline(rows) };
  }
  const permRow = [btn(`👁️ المشاهدة: ${u.can_view ? 'شغالة' : 'مقفولة'}`, `uview:${u.telegram_id}:${u.can_view ? '0' : '1'}:${gen}`)];
  // زر تسجيل لمشاهد كان يقلب علمًا كامنًا ويعرض صلاحية وهمية (تدريب 19:54)
  if (u.role === 'admin') permRow.push(btn(`✍️ التسجيل: ${u.can_edit ? 'شغال' : 'مقفول'}`, `uedit:${u.telegram_id}:${u.can_edit ? '0' : '1'}:${gen}`));
  rows.push(permRow);
  rows.push([
    btn(u.active ? '🚫 تعطيل' : '✅ تفعيل', `uactive:${u.telegram_id}:${u.active ? '0' : '1'}:${gen}`),
    btn('🗑️ حذف', `udel:${u.telegram_id}`),
  ]);
  rows.push([btn('⬅️ المستخدمين', 'users')]);
  return { text, replyMarkup: inline(rows) };
}

const VISIBILITY_ITEMS = [
  ['showStreaks', 'السلاسل'],
  ['showTable', 'الجدول'],
  ['showRecordCard', 'بطاقة التسجيل'],
];

async function visibilityScreen(env, initGen = true) {
  const settings = await getSettings(env);
  // أزرار vis كانت بلا جيل فزر قديم بعد دورة إخفاء/إظهار دهس القرار
  // الأحدث (مراجعة وتدريب 19:26 منفذان): جيل واحد لكل الشاشة.
  let gen = await settingGen(env, 'visgen');
  if (gen === 0 && initGen) {
    // صف visgen محذوف/مستعادة جزئية أعاد الجيل لصفر فزر أول شاشة قديم
    // نفّذ قصدًا منسيًّا فوق قرار أحدث (تدريب 19:26 منفذ): الشاشة
    // تهيّئ صفًّا بجيل زمني فلا تُصدر أزرار صفر أبدًا، وحذف الصف بعدها
    // يجعل أي زر قديم (صفر أو زمني) يفشل CAS لا ينفّذ.
    const rows0 = await settingGenRows(env, 'visgen').catch(() => null);
    if (rows0 && rows0.length === 0) {
      const seed = Math.floor(Date.now() / 1000);
      const ins = await env.DB.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
        .bind('visgen', String(seed)).run().catch(() => null);
      if (ins && ins.success !== false && ins.meta?.changes === 1) gen = seed;
      else gen = await settingGen(env, 'visgen');
    }
  }
  if (gen === null) {
    return {
      text: '👁️ إظهار/إخفاء عناصر اللوحة في الموقع:\n⚠️ جيل أزرار الإظهار فاسد في الإعدادات، فأزرار التغيير مقفولة لحد ما يتصلح يدويًا.',
      replyMarkup: inline([[btn('⬅️ القائمة الرئيسية', 'menu')]]),
    };
  }
  const rows = VISIBILITY_ITEMS.map(([key, label]) => [
    btn(`${label}: ${settings[key] ? 'ظاهرة 👁️' : 'مخفية 🙈'}`, `vis:${key}:${settings[key] ? '0' : '1'}:${gen}`),
  ]);
  rows.push([btn('⬅️ القائمة الرئيسية', 'menu')]);
  // settingsConflictKeys كان حقلًا ميتًا بلا مستهلك فالمالك يدور في حلقة
  // إخفاء بلا تفسير (مراجعة 16:56): يُسمّى هنا في شاشة الإظهار نفسها.
  const showConflictKeys = (settings.settingsConflictKeys ?? []).filter((k) => k.startsWith('show'));
  const boolInvalidNote = (settings.settingsBoolInvalidKeys ?? []).length ? `\n⚠️ قيم إظهار غير معروفة (${settings.settingsBoolInvalidKeys.join('، ')}) فمخفية لحد ما تتصلح القيمة.` : '';
  const conflictNote = showConflictKeys.length
    ? `\n⚠️ إعدادات إظهار متعارضة الصفوف (${showConflictKeys.join('، ')}) فمخفية فشلًا مغلقًا لحد ما تتصلح الصفوف المكررة في قاعدة البيانات.`
    : '';
  const typeNote = (settings.settingsTypeInvalidKeys ?? []).length
    ? `\n⚠️ إعدادات بقيم غير نصية (${settings.settingsTypeInvalidKeys.join('، ')}) فشغالة بالافتراضي/مقفولة لحد ما يتصلح نوع القيمة في قاعدة البيانات.`
    : '';
  return {
    text: '👁️ إظهار/إخفاء عناصر اللوحة في الموقع:\nدوس على العنصر عشان تبدّل حالته.' + conflictNote + boolInvalidNote + typeNote,
    replyMarkup: inline(rows),
  };
}

// ── معالجة التحديثات ──────────────────────────────────────────────────────

const REFUSAL_TEXT =
  'أهلًا بيك 🌙\nالبوت ده خاص بمبادرة رجال الفجر ومش مفتوح للعامة.\nلو إنت من المجموعة، كلّم المالك يضيفك برقم التليجرام بتاعك، وبعد ما يضيفك ابعت /start من جديد.';

async function reply(env, ctx, text, replyMarkup, fetchFn) {
  // في ضغطة زر نعدّل نفس الرسالة، ولو فشل التعديل (مثلًا الرسالة اتمسحت) نبعت جديدة.
  // تعديل رسالة غير محمية لقائمة فيها زر توكن يُبقيها قابلة للتوجيه
  // (protect_content بارامتر إرسال لا تحرير، بحث 10:26): قائمة القدرة
  // تُرسل جديدة محمية دائمًا ولا تُحرَّر في مكانها.
  if (ctx.messageId && !hasAdminCapability(text, replyMarkup)) {
    try {
      const edited = await tg(
        env,
        'editMessageText',
        {
          chat_id: ctx.chatId,
          message_id: ctx.messageId,
          text,
          link_preview_options: { is_disabled: true },
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
        fetchFn,
      );
      // ok:true بنتيجة مشوّهة (false/رسالة لchat آخر) اتحسبت نجاحًا ففضلت
      // شاشة قديمة حية فوق كتابة ملتزمة بلا بديل (تدريب 11:26 منفذ):
      // عقد هوية editMessageText كعقد sendMessage، والمخالف يشغّل البديل.
      if (!edited || typeof edited !== 'object' || Array.isArray(edited)
        || Number(edited.chat?.id) !== Number(ctx.chatId)
        || Number(edited.message_id) !== Number(ctx.messageId)
        // هوية صحيحة بنص/أزرار قديمة اتحسبت تعديلًا ناجحًا (مراجعة 15:26)
        || edited.text !== text // غياب النص عدّى تعديلًا ناجحًا فبقيت شاشة قديمة (تدريب 08:56): حضور كالإرسال
        || (replyMarkup && edited.reply_markup === undefined) // أزرار مرسلة بلا أزرار في النتيجة كغياب النص
        || buttonsMismatch(replyMarkup, edited.reply_markup) // زر إضافي/مبدّل في نتيجة التعديل كالإرسال
        || !edited.from || typeof edited.from !== 'object' // هوية فقط بلا مرسل عدّت (تدريب 08:56)
        || (botIdFromToken(env) !== null
          && (Number(edited.from?.id) !== botIdFromToken(env) || edited.from?.is_bot !== true))) {
        throw new Error('Telegram editMessageText result contract mismatch');
      }
      return;
    } catch (err) {
      if (String(err.message).includes('message is not modified')) return;
      // بديل فوري بعد 429 يفاقم flood-wait المعلن (مراجعة 18:56)
      if (err?.errorCode === 429) return;
    }
  }
  await sendMessage(env, ctx.chatId, text, replyMarkup, fetchFn, ctx.threadId);
}

// مهلة flood-wait المعروفة كانت توقف التذكير بس، وكتابات البوت تلتزم
// بلا تأكيد لأن إجابتها 429 (مراجعة 10:26): قراءة المهلة قبل أي كتابة
// بوت، وقيمة فوق السقف فساد يُتجاهل كمسار التذكير.
async function floodWaitActive(env) {
  try {
    // صفوف مكررة بلا PK قُرئت بترتيب الصفوف فمهلة سارية ثانية ضاعت
    // (مراجعة 11:26): أكبر قيمة صالحة ضمن السقف من كل الصفوف.
    const rows = assertD1Read(await env.DB.prepare("SELECT value FROM settings WHERE key = 'tg_retry_until'").all(), 'tg-retry-until');
    // صف مسموم بعد سنة عطّل مهلة صالحة لأن max قبل الترشيح رفض الكل
    // لتجاوز السقف (مراجعة 11:56 منفذة): رشّح ضمن السقف قبل max كالتذكير.
    const vals = rows.map((r) => Number(dbText(r?.value) ?? NaN)) // مهلة BLOB تجوهلت فأُرسل داخل الحظر (مراجعة 03:26)
      .filter((v) => Number.isFinite(v) && v <= Date.now() + TG_RETRY_CAP_SECONDS * 1000);
    const until = vals.length ? Math.max(...vals) : NaN;
    return Number.isFinite(until) && until > Date.now()
      && until <= Date.now() + TG_RETRY_CAP_SECONDS * 1000 ? 'active' : 'inactive';
  } catch { return 'unknown'; } // فشل قراءة المهلة كان يفتح الكتابة (مراجعة 15:26)
}

async function parseAddUser(env, text) {
  // سقف طول قبل أي مطابقة: سلسلة regex على نص مستخدم بلا سقف سطح
  // تعقيد أسي يكفيه عشرات الحروف قريبة المطابقة (بحث 06:56، OWASP).
  if (String(text).length > 256) return 'too-long';
  // /adduser 123456789 الاسم بالكامل admin|viewer   (الدور اختياري، الافتراضي viewer)
  // أمر موجه لبوت آخر (/adduser@OtherBot) كان يتنفذ هنا ويمنح admin
  // (تدريب 19:54): البوت خاص، فأي لاحقة @ مرفوضة في أمر منح الصلاحية.
  // لاحقة @ باسم البوت نفسه صيغة Telegram قياسية (مراجعة 22:56): تُقبل
  // لو طابقت BOT_USERNAME المعلن، وغيره أو غياب الإعلان رفض كالسابق.
  const suffix = text.match(/^\/adduser@(\w+)/i);
  // BOT_USERNAME بصيغة @name الطبيعية أو بمسافات كان يكسر أمرًا موجهًا
  // للبوت نفسه (مراجعة 00:56): تطبيع قبل المقارنة.
  const botUsername = String(env.BOT_USERNAME ?? '').trim().replace(/^@/, '').toLowerCase();
  if (suffix && suffix[1].toLowerCase() !== botUsername) return 'wrong-bot';
  // محارف غير مرئية في أي موضع (لاحقة بعد الدور خصوصًا) كانت تُسقط
  // admin إلى viewer وتلوّث الاسم (تدريب 22:56): تطبيع النص كله.
  let body = text.replace(/^\/adduser(@\w+)?\s*/i, '')
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '').trim(); // ZWNJ/ZWJ محارف تركيب مشروعة في الاسم لا تُحذف صامتًا (تدريب 03:56)
  // معرّف منسوخ بأرقام كاملة العرض/رياضية/محاطة/مفتاحية كان يفشل برسالة
  // عامة أو مضللة (تدريب 13:26 منفذ): تطبيع التوكن الأول فقط لو صار
  // أرقامًا صرفة بعد فك المفتاحية وNFKC، وبقية الحراس كما هي.
  body = body.replace(/^\S+/, (tok) => {
    const flat = tok.replace(/([0-9#*])\uFE0F?\u20E3/g, '$1').normalize('NFKC');
    return /^[+0-9\u0660-\u0669\u06F0-\u06F9]+$/.test(flat) ? flat : tok;
  });
  // محارف تنسيق بره مجموعة التطبيع (ALM/واصلة ناعمة/علامة تباين) ملاصقة
  // لكلمة دور كانت تُسقط admin إلى viewer وتلوث الاسم (مراجعة 23:26):
  // توضيح ولا كتابة، أأمن من تطبيع صامت قد يمس اسمًا مشروعًا.
  // فواصل أسطر Unicode ومحارف عزل اتجاه ووسم كانت تُخزن وتُسقط
  // admin إلى viewer (مراجعة 14:56 منفذة): نفس رفض محارف التنسيق.
  if (/[\u061C\u00AD\u034F\u206A-\u206F\u180E\u0085\u2028\u2029\u2066-\u2069]/.test(body)) return 'format-chars';
  if (/[\u{E0000}-\u{E007F}]/u.test(body)) return 'format-chars';
  // VS16 بعد إيموجي (❤️) تركيب مشروع كان يُرفض برسالة «اكتبه يدويًا» المستحيلة،
  // وبعد كلمة دور يُسقطها viewer صامتًا (تدريب 03:56): يُقبل بعد رمز مصوّر فقط.
  if ([...body].some((ch, i, a) => ch === '\uFE0F' && !/\p{Extended_Pictographic}/u.test(a[i - 1] ?? ''))) return 'format-chars';
  // اسم بسطر جديد زوّر سطر «مالك» مستقلًا في قائمة المستخدمين (تدريب
  // 00:26 منفذ): أي محرف تحكم/سطر في الأمر رفض بلا كتابة.
  // لصق من جدول بيانات بفواصل Tab كان يُرفض بتشخيص «محارف غير مرئية»
  // مضلل (تدريب 05:56 منفذ): Tab فاصل حقول مشروع يُطبَّع لمسافة قبل
  // الحارس، والسطر الجديد يفضل مرفوضًا.
  body = body.replace(/\t/g, ' ');
  if (/[\u0000-\u001F\u007F]/.test(body)) return 'format-chars';
  // معرّف بأرقام عربية مشرقية/فارسية كان يفشل برسالة صيغة عامة مضللة
  // (تدريب 23:26): تطبيع خانات المعرّف الأول فقط إلى ASCII، والقيمة نفسها.
  body = body.replace(/^[+0-9\u0660-\u0669\u06F0-\u06F9]+/, (tok) => tok
    .replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x660)
    .replace(/[\u06F0-\u06F9]/g, (d) => d.charCodeAt(0) - 0x6f0));
  // موبايل بصيغة +20/0020 الدولية كان يسقط في رسالة الصيغة العامة
  // (تدريب 23:26): رفض هاتف صريح زي بقية صيغ الهاتف.
  // اسم مستخدم Telegram (@ahmed) صيغة طبيعية عند المالك سقطت في رسالة
  // الصيغة العامة (تدريب 09:26 منفذ): تشخيص مسمّى، فالاسم لا يتحول لرقم.
  if (/^@\S/.test(body)) return 'username';
  if (/^\+/.test(body) || /^0020(10|11|12|15)\d{8}\b/.test(body)) return 'phone-plus';
  // معرّف Telegram حتى 52 بت (16 خانة بسقف 4503599627370495)؛ فوقه Number
  // يقرّب صامتًا لشخص آخر (تدريب 19:26، مراجعة 06:26).
  const match = body.match(/^(\d{5,16})\s+(.+)$/s);
  if (!match || Number(match[1]) > 4503599627370495) return null;
  // رقم موبايل مصري (01...) بدل معرّف Telegram كان يسقط صفره بالتحويل
  // الرقمي ويمنح صاحب معرّف مصادف admin وتوكن المشرف (تدريب 22:26):
  // معرّف Telegram لا يبدأ بصفر أبدًا فالصفر البادئ رفض صريح.
  if (match[1].startsWith('0')) return 'leading-zero';
  // نفس الموبايل بكود الدولة العاري 20... عدّى كمعرّف ومنح admin كامنًا
  // لصاحب معرّف مصادف (تدريب 22:56): صيغ الهاتف كلها رفض صريح.
  if (/^20(10|11|12|15)\d{8}$/.test(match[1])) return 'phone-intl';
  // رقم مكتوب بمجموعات (12345 67890) كان يمنح صاحب المجموعة الأولى
  // admin والباقي يدخل الاسم (مراجعة 22:56): اسم يبدأ برقم رفض.
  // مجموعة ثانية مغلّفة بعلامة ((67890)/"67890"/+67890) كانت تُبتلع في
  // الاسم وتمنح صاحب المجموعة الأولى admin (مراجعة 00:26 منفذة).
  // بس اسم فرانكو يبدأ برقم وفيه حروف (3laa) اسم مشروع لا مجموعة رقم
  // (تدريب 04:56 منفذ): الرفض للتوكن الرقمي الصرف بس.
  const firstTok = match[2].trim().split(/\s+/)[0]
    .replace(/^[\s"'«»“”‘’()\[\]{}<>+\-._#*]+|[\s"'«»“”‘’()\[\]{}<>+\-._#*]+$/g, '');
  // فواصل ترقيم داخل المجموعة (678,901 / 678-901) كانت تُبتلع في
  // الاسم وتمنح صاحب المجموعة الأولى admin (مراجعة 05:26 منفذة).
  // فاصلة عربية/فاصل آلاف عربي/أرقام كاملة العرض كانت تُبتلع في الاسم
  // وتمنح صاحب المجموعة الأولى admin (مراجعة 05:56 منفذة): أي نظام
  // أرقام Nd وفواصل عربية ولاتينية.
  // فواصل بره القائمة (+ = — • إيموجي) كانت تُبتلع وتمنح المجموعة الأولى admin
  // (مراجعة 21:26 منفذة): أي فاصل غير حرفي بين مجموعتي أرقام مجموعة معرّف.
  if (/^\p{Nd}+(?:[^\p{L}\p{Nd}]+\p{Nd}+)*$/u.test(firstTok)) return 'grouped-id';
  // مجموعة معرّف ملزوقة باسم (67890أحمد) كانت تُبتلع وتمنح admin، ودور
  // ملزوق بلا فاصل (أحمدadmin/مشرفأحمد) كان يُبتلع viewer (مراجعة 21:56):
  // توضيح ولا كتابة، وفرانكو برقم واحد (3laa) يفضل مقبولًا.
  if (/^\p{Nd}{4,}\p{L}/u.test(firstTok)) return 'grouped-id';
  // دور ملزوق بـZWNJ/ZWJ (أحمد\u200Cadmin) أفلت من كشف الملزوق فمُنح
  // viewer وتلوّث الاسم (تدريب 22:26 منفذ): الكشف على هيكل بلا محارف
  // تركيب، لا على النص الخام.
  if (match[2].trim().split(/\s+/).map((w) => w.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, ''))
    .some((w) => /^(?:admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)\p{L}|\p{L}(?:admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/iu.test(w)
    && !/^(?:admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/i.test(w))) return 'role-ambiguous';
  const telegramId = Number(match[1]);
  // رقم البوت نفسه (بادئة BOT_TOKEN) لو اتضاف بالغلط يدخل التذكيرات
  // للأبد وهو مستحيل يرد (تدريب 16:56)
  const botId = Number(String(env.BOT_TOKEN ?? '').split(':')[0]);
  if (botId > 0 && telegramId === botId) return 'bot-self';
  // إضافة المالك نفسه صف كامن يقنّعه env ويبقى admin بعد نقل الملكية
  // بلا تحذير (مراجعة 13:26): رفض صريح.
  if (telegramId === Number(String(env.OWNER_TELEGRAM_ID ?? '').trim())) return 'owner-env';
  let rest = match[2].trim();
  let role = 'viewer';
  // الدور بالعربي «مشرف/مشاهد» كان يُبتلع في الاسم ويُمنح viewer صامتًا
  // (تدريب 22:26): كلمات دور لغة المستخدم تُقبل صراحة لا تُبتلع.
  const roleMatch = rest.match(/\s+(admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/i); // المؤنث/أدمن كان يُبتلع في الاسم (مراجعة 22:56)
  if (roleMatch) {
    role = { admin: 'admin', 'مشرف': 'admin', 'مشرفة': 'admin', 'أدمن': 'admin' }[roleMatch[1].toLowerCase()] ?? 'viewer';
    rest = rest.slice(0, roleMatch.index).trim();
  } else if (/^(admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/i.test(rest)
    || /(?:^|\s)\(?(admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)(?:ًا)?[.!؟،)]*$/i.test(rest)
    || (() => {
      // دور بترقيم/اقتباس/تطويل/تشكيل آخر (admin, / «مشرف» / مشرفٌ /
      // ادمن / المشرف) كان يُبتلع في الاسم ويُمنح viewer صامتًا
      // (مراجعة 23:56): تطبيع آخر كلمة ومقارنتها بقائمة الدور.
      const last = rest.split(/\s+/).at(-1)
        .replace(/^[\s"'«»“”‘’()\[\]{}<>#*@✅|:/_\-]+|[\s"'«»“”‘’()\[\]{}<>.,;:!?؟،؛#*_/\\…-]+$/g, '')
        .replace(/[\p{Extended_Pictographic}\uFE0F]+$/u, '')
        .replace(/^(?:أحمد|سليم|كارما)?[/_\-](?=(?:admin|viewer|مشرف|مشاهد|ادمن))/i, '')
        .replace(/[\u0640\u064B-\u0652\u0670]/g, '')
        // صيغ Unicode قريبة (admin+ZWNJ/ZWJ/VS15، علامة تركيب،
        // fullwidth، Cyrillic а، ADMİN) كانت تُبتلع في الاسم وتمنح
        // viewer صامتًا (مراجعة 06:56 منفذة): هيكل مقارنة NFKC بلا
        // روابط/علامات تركيب وبخريطة متشابهات صغيرة.
        .normalize('NFKC').normalize('NFD')
        .replace(/[\u200C\u200D\uFE0E\uFE0F\p{M}]/gu, '')
        .replace(/[аеоАЕО]/g, (c) => ({ 'а': 'a', 'е': 'e', 'о': 'o', 'А': 'A', 'Е': 'E', 'О': 'O' }[c]))
        .replace(/İ/g, 'i')
        .replace(/[آأإ]/g, 'ا').toLowerCase();
      const tail = last.split(/[^\p{L}\p{N}]+/u).filter(Boolean).at(-1) ?? ''; // دور ملتصق بأي فاصل (أحمد.مشرف/مشرف+) كان يُبتلع viewer صامتًا (مراجعة 21:26)
      return ['admin', 'admins', 'viewer', 'owner', 'administrator', 'moderator', 'editor', 'مديرة', 'مسئول', 'مسؤولة', 'محررة', 'مالكة', 'رئيسة', 'مسجلة', 'editors', 'moderators', 'owners', 'مسؤول', 'المسؤول', 'مسوول', 'المسوول', 'مدير', 'المدير', 'محرر', 'مالك', 'المالك', 'مشرف', 'مشرفة', 'مشاهد', 'مشاهدة', 'ادمن', 'المشرف', 'المشرفة', 'المشاهد', 'المشاهدة', 'الادمن', 'المشرفين', 'المشاهدين', 'مشرفا', 'مشاهدا', 'مشرفه', 'مشاهده', 'المشرفه', 'المشاهده', 'مسؤولين', 'مسؤولون', 'مديرين', 'مديرون', 'محررين', 'محررون', 'مالكين', 'مالكون', 'مشرفون', 'مشاهدون', 'supervisor', 'supervisors', 'manager', 'managers', 'مساعد', 'مساعدة', 'مساعدين', 'مساعدات', 'helper', 'helpers', 'assistant', 'assistants', 'guest', 'guests', 'ضيف', 'ضيوف', 'عضو', 'اعضاء'].includes(last) // مرادفات دور ابتُلعت في الاسم ومنحت viewer (مراجعة 09:56) // جمع/مرادف دور ابتُلع في الاسم ومنح viewer (مراجعة 14:56)
        || ['admin', 'admins', 'viewer', 'owner', 'administrator', 'moderator', 'editor', 'مديرة', 'مسئول', 'مسؤولة', 'محررة', 'مالكة', 'رئيسة', 'مسجلة', 'editors', 'moderators', 'owners', 'مسؤول', 'مسوول', 'مدير', 'محرر', 'مالك', 'مشرف', 'مشرفة', 'مشاهد', 'مشاهدة', 'ادمن', 'مسؤولين', 'مسؤولون', 'مديرين', 'مديرون', 'محررين', 'محررون', 'مالكين', 'مالكون', 'مشرفون', 'مشاهدون', 'supervisor', 'supervisors', 'manager', 'managers', 'مساعد', 'مساعدة', 'مساعدين', 'مساعدات', 'helper', 'helpers', 'assistant', 'assistants', 'guest', 'guests', 'ضيف', 'ضيوف', 'عضو', 'اعضاء'].includes(tail) // مرادفات دور كـlast (مراجعة 09:56)
        || ['مشرف عام', 'مشرفة عامة', 'مشاهد فقط', 'مشاهدة فقط'].includes(rest.split(/\s+/).slice(-2).map((w) => w.replace(/^[\s"'«»“”‘’()\[\]{}<>#*@✅|:/_\-]+|[\s"'«»“”‘’()\[\]{}<>.,;:!?؟،؛#*_/\\…-]+$/g, '').replace(/[\u0640\u064B-\u0652\u0670]/g, '').normalize('NFKC').toLowerCase()).join(' ')); // مركّب دور من كلمتين ابتُلع في الاسم (مراجعة 09:56)
    })()) {
    // دور وحده بلا اسم، أو ملتصق بترقيم/أقواس/تنوين (admin. / (admin) /
    // مشرفًا) كان يُبتلع في الاسم ويُمنح viewer رغم قصد admin واضح
    // (تدريب ومراجعة 23:26): توضيح ولا كتابة بدل منح خاطئ صامت.
    return 'role-ambiguous';
  }
  // كلمة دور في غير آخر الأمر (أحمد admin شكرًا / admin أحمد) كانت
  // تُبتلع في الاسم ويُمنح viewer رغم قصد admin واضح (مراجعة 01:26):
  // توضيح ولا كتابة. الاسم «مشاهد» مع دور أخير صريح يفضل شغالًا.
  // دوران متجاوران في آخر الأمر (أحمد admin viewer) ابتلع أولهما في
  // الاسم ومنح الثاني صامتًا (تدريب 10:26 منفذ): كلمة دور ملاصقة
  // للدور الأخير التباس، واسم يبدأ بدور (مشرف موقوف التسجيل) أو اسم
  // «مشاهد» وحده مع دور صريح يفضلان شغالين.
  if (!roleMatch && rest.split(/\s+/).length > 1
    && rest.split(/\s+/).some((w) => /^(admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/i.test(w))) {
    return 'role-ambiguous';
  }
  if (roleMatch && rest.split(/\s+/).length > 1
    && /^(admin|viewer|مشرف|مشرفة|مشاهد|مشاهدة|أدمن)$/i.test(rest.split(/\s+/).at(-1))) {
    return 'role-ambiguous';
  }
  // اسم علامات ترقيم فقط (--- admin) كان يُقبل ويمنح admin (مراجعة 01:26)
  if (!/[\p{L}\p{N}]/u.test(rest)) return 'name-no-letters'; // اسم إيموجي فقط شُخّص دورًا ملتبسًا (مراجعة 12:56)
  // حد الاسم بوحدات UTF-16 رفض اسمًا 33 grapheme بتشكيل ورسالته كاذبة
  // عدديًا (مراجعة 05:26): العدّ grapheme كـsafeName.
  const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter('ar', { granularity: 'grapheme' }).segment(rest)].length : [...rest].length;
  if (graphemes > 64) return 'name-too-long';
  if (!rest) return null; // اسم أطول يصنع رسائل فوق حد Telegram 4096 فيعطّل شاشة المستخدمين
  // صف owner في القاعدة كان يُخفَّض لـviewer بـ/adduser رغم حماية زر
  // تغيير الدور (مراجعة 00:56): كل أسطح الكتابة نفس الحماية.
  const existing = await env.DB.prepare(
    'SELECT role, can_view, can_edit, active FROM telegram_users WHERE telegram_id = ?',
  ).bind(telegramId).first();
  const existingRole = roleOf(existing?.role); // دور شاذ الصيغة (مراجعة 17:26)
  if (existingRole === 'owner') return 'owner-exists';
  // إعادة /adduser بلا دور بعد فشل تأكيد كانت تخفض مشرفًا لمشاهد صامتًا
  // (مراجعة 02:26): غياب الدور يعني «ما تغيّرش دور قائم»، والتخفيض
  // الصريح بكلمة viewer بس.
  if (!roleMatch && existingRole === 'admin') role = 'admin';
  // إعادة /adduser بلا دور كانت ترجّع can_edit=1 لمشرف أُوقف تسجيله
  // عمدًا بزر uedit (مراجعة 04:56): غياب الدور يحفظ علم التسجيل كمان.
  // وإعادة إضافة مشرف قائم بدور admin صريح لتغيير الاسم كانت تعيد
  // تفعيل تسجيل موقوف عمدًا بلا إعلان (مراجعة 09:56 منفذة).
  const canEdit = role !== 'admin' ? 0
    : (existingRole === 'admin' ? (existing.can_edit === 1 ? 1 : 0) : 1);
  const upsert = await env.DB.prepare(
    `INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active)
     VALUES (?, ?, ?, 1, ?, 1)
     ON CONFLICT (telegram_id) DO UPDATE SET
       display_name = excluded.display_name,
       role = excluded.role,
       can_edit = excluded.can_edit
     WHERE ${roleSql('CAST(telegram_users.role AS TEXT)')} != 'owner'`,
  )
    .bind(telegramId, rest, role, canEdit)
    .run();
  // success:false من D1 كان يُعلن «اتضاف ✅» والقائمة بعده فاضية
  // (مراجعة 08:26 بتنفيذ): نجاح الكتابة يُثبت لا يُفترض.
  if (!upsert || upsert.success === false || !Number.isSafeInteger(upsert.meta?.changes) || upsert.meta.changes < 1) return 'write-failed'; // changes '2'/true نجاح معلن (مراجعة 03:56) // غياب النتيجة/دليل التغيير ليس نجاحًا (مراجعة 14:56 و15:26)
  // إعادة إضافة مشرف مشاهدته مقفولة نجحت ظاهريًا بلا إعلان القيد
  // المحفوظ (تدريب 17:56 منفذ): كل قيد محفوظ يُسمّى في رسالة النجاح.
  const genBumped = await bumpUserGen(env, telegramId); // أزرار شاشات قبل الإضافة تبطل (تدريب 18:26) وفشلها يُعلن (18:56)
  return { telegramId, name: rest, role,
    stillDisabled: existing ? existing.active !== 1 : false,
    stillNoView: existing ? existing.can_view !== 1 : false,
    // إعادة إضافة admin وتسجيله مقفول نجحت بلا إعلان القيد (مراجعة
    // 18:26): كل قيد محفوظ يُسمّى، لا أخواته بس.
    stillNoEdit: role === 'admin' && canEdit === 0, genBumpFailed: !genBumped };
}


// حجز ذري برقم التحديث كمجموعة لا أكبر قيمة (قاعدة 45): true لو اتحجز
// أو مفيش رقم، false لو إعادة تسليم. التنظيف الدوري خفيف مع الحجز.
async function claimUpdate(env, updateId) {
  if (!Number.isInteger(updateId)) return { ok: true, seenAt: null };
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT NOT NULL DEFAULT (datetime(\'now\')), done INTEGER NOT NULL DEFAULT 0)',
  ).run();
  // قواعد قائمة بلا عمود done: إضافته كسولة، ووجوده أصلًا خطأ متوقع.
  await env.DB.prepare(
    'ALTER TABLE processed_updates ADD COLUMN done INTEGER NOT NULL DEFAULT 0',
  ).run().catch(() => {});
  await env.DB.prepare(
    'ALTER TABLE processed_updates ADD COLUMN claim_token TEXT',
  ).run().catch(() => {});
  // التنظيف بعد الحجز والاحتفاظ 30 يومًا كانا يبتلعان أول أمر بعد خمول
  // أسبوع لو Telegram أعاد تدوير update_id على رقم محجوز، برد نجاح كاذب
  // (تدريب 05:56 منفذ): تنظيف قبل الحجز واحتفاظ 48 ساعة (أطول من نافذة
  // إعادة تسليم Telegram البالغة 24 ساعة بهامش، لا بأضعاف).
  // ختم الإتمام +2 يوم مع تنظيف -2 يوم جعل الاحتفاظ الفعلي ~4 أيام
  // لا 48 ساعة (مراجعة 17:56 بالحساب): المتمم (done=1، seen_at =
  // لحظة انتهاء الاحتفاظ) يُحذف عند بلوغها، والجارٍ البائت بعد يومين.
  // حجز seen_at مستقبلي/فاسد كان عالقًا للأبد رغم إعلان إصلاحه في
  // فحص 04:00 — الإصلاح ما وصلش الكود أصلًا (مراجعة 04:26 بتنفيذ
  // SQLite فعلي): جارٍ مستقبلي/فاسد يُسترد، ومتمم فاسد أو مستقبلي
  // أبعد من الاحتفاظ المقصود (+2 يوم) يُمسح، والمتمم الشرعي يبقى.
  await env.DB.prepare(
    "DELETE FROM processed_updates WHERE datetime(seen_at) IS NULL OR (done = 1 AND (datetime(seen_at) < datetime('now') OR datetime(seen_at) > datetime('now', '+3 days'))) OR (done = 0 AND (datetime(seen_at) < datetime('now', '-2 days') OR datetime(seen_at) > datetime('now', '+10 minutes')))",
  ).run().catch((err) => console.error('bot claim cleanup failed:', err)); // فشل تنظيف صامت يراكم صفوفًا تبتلع معرّفًا معاد تدويره (مراجعة 13:26)
  // حجز بلا إتمام: موت التنفيذ بعد الحجز وقبل الأثر كان يبتلع الأمر
  // نهائيًا وإعادة التسليم تُرفض بصمت (تدريب 06:56 منفذ). الاسترداد
  // بعد 21 دقيقة لا 5: نافذة قبول /adduser (15 دقيقة + 5 انحراف مستقبلي)
  // كانت تتداخل مع الاسترداد فإعادة تسليم بينهما أعادت منح admin فوق
  // تخفيض أحدث (تدريب 02:56 منفذ)؛ بعد 21 الأمر منتهي العمر أصلًا.
  await env.DB.prepare(
    "DELETE FROM processed_updates WHERE update_id = ? AND (done IS NULL OR done NOT IN (0, 1) OR datetime(seen_at) IS NULL OR (done = 0 AND datetime(seen_at) > datetime('now', '+10 minutes')) OR (done = 1 AND datetime(seen_at) > datetime('now', '+3 days')) OR (datetime(seen_at) < datetime('now', '-21 minutes') AND datetime(seen_at) > datetime('now', '-2 days')))",
  ).bind(updateId).run().catch(() => {});
  // هوية الحجز seen_at بدقة ثانية: فكٌّ ناجح ضاع ردّه ثم إعادة محاولته
  // مسحت حجز مالك أحدث في نفس الثانية (تدريب 23:26 منفذ بـSQLite):
  // nonce عشوائي لكل حجز هو هوية الملكية لا الطابع الزمني.
  const claimToken = crypto.randomUUID();
  const claim = await env.DB.prepare(
    'INSERT OR IGNORE INTO processed_updates (update_id, claim_token) VALUES (?, ?)',
  ).bind(updateId, claimToken).run();
  // غياب meta.changes كان يفشل مفتوحًا فيتنفذ الأمر وربما مرتين عند
  // إعادة التسليم (مراجعة 04:56): الحجز لا يُصدَّق إلا بـchanges=1.
  // غياب meta أو changes شاذة فشل حجز صريح لا «مكرر» ولا تنفيذ (22:26)
  if (claim.success === false || !claim.meta || ![0, 1].includes(claim.meta.changes)) return false;
  if (claim.meta?.changes === 1) {
    // هوية الحجز seen_at: فكّ مالك قديم بعد استرداد بائت مسح ختم
    // تنفيذ أحدث فأعيد التنفيذ ثالثًا (تدريب 19:56 منفذ).
    const mine = await env.DB.prepare('SELECT seen_at, claim_token FROM processed_updates WHERE update_id = ?').bind(updateId).first().catch(() => null);
    return { ok: true, seenAt: mine?.seen_at ?? null, claimToken: mine?.claim_token ?? claimToken };
  }
  // مكرر متزامن رد «اتنفذ قبل كده ✅» على تنفيذ لسه جارٍ وسيفشل بلا أي
  // كتابة (تدريب 22:26 منفذ): «جارٍ» غير «تم»، وعمود done هو الفاصل.
  const row = await env.DB.prepare(
    "SELECT done, (julianday('now') - julianday(seen_at)) * 1440 AS age_min FROM processed_updates WHERE update_id = ?",
  ).bind(updateId).first().catch(() => null);
  if (row?.done === 1) return 'done';
  // إقرار 200 لحجز ميت قبل استرداده (21 دقيقة) أوقف إعادة تسليم
  // Telegram فضاع الأمر نهائيًا (تدريب 17:26 منفذ): الجارٍ البائت
  // (>دقيقتين) يُصنّف منفصلًا فيرد الويبهوك 500 ويرجع المزوّد بعد
  // الاسترداد، والطازج وحده «لسه بيتنفذ».
  return typeof row?.age_min === 'number' && row.age_min > 2 ? 'in-progress-stale' : 'in-progress';
}

async function releaseUpdateClaim(env, updateId, seenAt = null, claimToken = null) {
  if (!Number.isInteger(updateId)) return false;
  // فشل فك الحجز كان يحوّل إعادة التسليم لـ«مكرر» والأمر يضيع (مراجعة
  // 13:26 منفذة): محاولة ثانية وإعلان الفشل في اللوج والنتيجة.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const released = claimToken
        ? await env.DB.prepare('DELETE FROM processed_updates WHERE update_id = ? AND claim_token = ? AND done = 0').bind(updateId, claimToken).run()
        : seenAt
        ? await env.DB.prepare('DELETE FROM processed_updates WHERE update_id = ? AND seen_at = ? AND done = 0').bind(updateId, seenAt).run()
        : await env.DB.prepare('DELETE FROM processed_updates WHERE update_id = ? AND done = 0').bind(updateId).run(); // لا مسح لختم done أحدث أبدًا (تدريب 19:56)
      if (released?.success === false) throw new Error('D1 release success:false'); // مراجعة 13:56
      return true;
    } catch (err) {
      if (attempt === 1) console.error('bot claim release failed:', err);
    }
  }
  return false;
}

/**
 * نقطة دخول webhook البوت. update بصيغة Telegram، ويرجع ملخصًا صغيرًا
 * (مفيد للسجلات والاختبارات) بدل ما يرمي أخطاء على الـ webhook.
 */
export async function handleUpdate(update, env, fetchFn = fetch) {
  const result = await handleUpdateInner(update, env, fetchFn);
  // ختم إتمام الحجز +2 يوم: ختم +1 كان يدخل نافذة الاسترداد بعد
  // 24 ساعة و5 دقائق فيعيد تنفيذ أمر متمم (مراجعة 09:56 منفذة).
  // seen_at مستقبلي يفرّق «تم» عن «جارٍ مات في
  // المنتصف» فيسترد الثاني بعد مهلة ولا يُعاد تنفيذ الأول (تدريب 06:56).
  // خطأ بعد أثر ملتزم كان يرجع handled:false فلا يُختم الحجز، وبعد
  // 5 دقائق إعادة تسليم تحذفه كـ«جارٍ مات» وتعيد تنفيذ الأمر فوق تصحيح
  // أحدث (مراجعة 10:56): الملتزم يُختم كالمتمم، وفشل الختم نفسه يُعلن.
  // إعادة تسليم متزامنة كانت تختم حجزًا لسه جارٍ كأنه تم، فلو مات
  // المنفذ الأول ضاع الأمر نهائيًا (مراجعة 11:26 منفذة): المكرر لا يختم.
  if ((result?.handled || result?.committed) && result?.reason !== 'duplicate-update' && result?.reason !== 'duplicate-in-progress' && result?.reason !== 'duplicate-in-progress-stale' && Number.isSafeInteger(update?.update_id) && update.update_id > 0) {
    // فشل الختم كان يُبتلع فيُعاد تنفيذ أمر متمم بعد الاسترداد (مراجعة
    // 13:26 منفذة): محاولة ثانية وعلم صريح في النتيجة عند الفشل النهائي.
    let stamped = false;
    for (let attempt = 0; attempt < 2 && !stamped; attempt += 1) {
      try {
        // صف الحجز اختفى بين التنفيذ والختم (تنظيف متزامن) فـUPDATE
        // مسّ صفرًا واعتُبر نجاحًا فأعيد تنفيذ الأمر (تدريب 07:56 منفذ):
        // الختم upsert يعيد إنشاء دليله ويشترط changes=1.
        const stamp = await env.DB.prepare(
          "INSERT INTO processed_updates (update_id, seen_at, done) VALUES (?, datetime('now', '+2 days'), 1) ON CONFLICT (update_id) DO UPDATE SET seen_at = excluded.seen_at, done = 1",
        ).bind(update.update_id).run();
        if (stamp?.success === false || stamp?.meta?.changes !== 1) throw new Error('D1 stamp no effect');
        stamped = true;
      } catch (err) {
        if (attempt === 1) console.error('bot claim stamp failed:', err);
      }
    }
    if (!stamped) result.stampFailed = true;
  }
  return result;
}

async function handleUpdateInner(update, env, fetchFn = fetch) {
  // رسائل Business/Secretary تصل بأنواع تحديث أخرى وكانت تُبتلع بسبب
  // عام no-sender (تدريب 13:26 منفذ): لا تنفيذ أبدًا منها (هوية from
  // عميل والمحادثة محادثة المالك) وسبب مميز يظهر في السجل.
  if (update?.business_message || update?.edited_business_message
    || update?.deleted_business_messages || update?.business_connection) {
    return { handled: false, reason: 'business-update-ignored' };
  }
  // تعديل رسالة أمر كان يُبتلع بصمت + 200 فيظن المالك أن تصحيحه اتنفذ
  // (تدريب 23:56): رد صريح للمستخدم المسجل في محادثة خاصة، ولا تنفيذ.
  if (update?.edited_message) {
    const em = update.edited_message;
    if (!looksLikeCommand(em)) return { handled: true, reason: 'edited-noncommand' };
    if (em.chat?.type === 'private' && Number.isSafeInteger(em.from?.id) && em.from.id > 0 && em.chat.id === em.from.id && !em.from.is_bot) {
      // خطأ D1 لحظي كان يُعامل كغريب غير مسجل فيُبتلع التعديل بلا رد
      // (مراجعة 08:26): الخطأ يرد صراحة، والصمت للغريب المقصود بس.
      let editor = null;
      try { editor = await getBotUser(env, em.from.id); }
      catch {
        // فشل إشعار التعديل نفسه خُتم «تم» فلا إشارة ولا إعادة (مراجعة
        // 06:56): كمسار الرد الرئيسي، الفشل يرجع 500 لإعادة التسليم.
        const notified = await sendMessage(env, em.chat.id, 'حصل خطأ وأنا بتحقق من حسابك، فتعديل الرسالة ما اتنفذش — ابعت الأمر من جديد كرسالة جديدة.', undefined, fetchFn,
          Number.isInteger(em.message_thread_id) ? em.message_thread_id : undefined).then(() => true).catch(() => false);
        return notified ? { handled: true, reason: 'edited-lookup-error' }
          : { handled: false, reason: 'edited-reply-failed' };
      }
      if (editor) {
        // التعديل كان بره حجز منع التكرار فإعادة تسليمه تكرر الرد
        // (مراجعة 04:26 منفذة): نفس حجز باقي التحديثات قبل الرد.
        let editedClaimed;
        try { editedClaimed = await claimUpdate(env, update.update_id); }
        catch {
          // صمت هنا كان يخفي أن التعديل لم يُنفذ أصلًا (مراجعة 07:56):
          // رسالة خطأ صريحة كالمسار الرئيسي، وبلا تنفيذ أي أمر.
          await sendMessage(env, em.chat.id, 'حصل خطأ، جرّب تاني.', undefined, fetchFn,
            Number.isInteger(em.message_thread_id) ? em.message_thread_id : undefined).catch(() => {});
          return { handled: false, reason: 'edited-claim-error' };
        }
        if (editedClaimed === false) {
          // حجز بلا meta كان صامتًا ويُختم «تم» فيضيع الرد نهائيًا
          // (مراجعة 01:56 منفذة): رسالة صريحة وبلا ختم كفرع الرمي.
          await sendMessage(env, em.chat.id, 'حصل خطأ، جرّب تاني.', undefined, fetchFn,
            Number.isInteger(em.message_thread_id) ? em.message_thread_id : undefined).catch(() => {});
          return { handled: false, reason: 'edited-claim-error' };
        }
        if (!editedClaimed?.ok) {
          return { handled: true, reason: editedClaimed === 'in-progress' ? 'duplicate-in-progress' : editedClaimed === 'in-progress-stale' ? 'duplicate-in-progress-stale' : 'duplicate-update' };
        }
        const sent = await sendMessage(env, em.chat.id, 'تعديل الرسالة ما بيتنفذش هنا — ابعت الأمر من جديد كرسالة جديدة عشان يتنفذ.', undefined, fetchFn, Number.isInteger(em.message_thread_id) ? em.message_thread_id : undefined)
          .then(() => true).catch(() => false);
        if (!sent) {
          await releaseUpdateClaim(env, update.update_id, editedClaimed.seenAt, editedClaimed.claimToken);
          // فشل الرد كان يُختم كأنه تم فيمنع إعادة المحاولة (مراجعة 13:56)
          return { handled: false, reason: 'edited-reply-failed' };
        }
      }
    }
    return { handled: true, reason: 'edited-message' };
  }
  // أنواع غير معروفة (my_chat_member/inline_query/reaction) ابتُلعت
  // بسبب no-sender المضلل وبلا لوج (تدريب 14:56): تُسمّى وتُسجَّل.
  if (!update?.message && !update?.callback_query) {
    const kind = Object.keys(update ?? {}).find((k) => k !== 'update_id') ?? 'empty';
    console.error('bot unsupported update type ignored:', kind);
    return { handled: false, reason: `unsupported-update:${kind}` };
  }
  const callback = update?.callback_query;
  // مرسل بوت لا يُعامل كشخص مسجل مهما طابق رقمه (مراجعة 23:56)
  if (callback?.from?.is_bot || update?.message?.from?.is_bot) {
    return { handled: false, reason: 'bot-sender' };
  }
  const message = callback?.message ?? update?.message;
  const fromId = callback?.from?.id ?? update?.message?.from?.id;
  const chatId = message?.chat?.id;
  if (!fromId || !chatId) {
    // زر inline بلا رسالة (inline_message_id) كان صمتًا كاملًا بمؤشر
    // تحميل معلّق وسبب مضلل (تدريب 11:56 منفذ): إجابة فارغة توقف
    // المؤشر بلا أي محتوى، والسبب يسمّي الغائب فعلًا.
    if (callback?.id) await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id }, fetchFn).catch(() => {});
    return { handled: false, reason: callback && fromId && !message ? 'callback-no-message' : 'no-sender' };
  }
  if (!Number.isSafeInteger(fromId) || fromId <= 0 || !Number.isSafeInteger(chatId) || chatId === 0) return { handled: false, reason: 'bad-sender-id' }; // هوية مشوّهة النوع لا تُكرَه؛ chatId الجماعة سالب شرعي (تدريب 13:56)
  // البوت خاص: قائمة المشرف فيها رابط #admin= بالتوكن، فأي محادثة جماعية
  // جمهورها أوسع من المرسل وتسريبها لكل الأعضاء (تدريب 10:56).
  // غياب type نفسه رفض: السماح لازم يثبت إنه خاص، مش غياب دليل الجماعية
  // (تدريب 14:26: رابط المشرف خرج لمحادثة بلا type). callback بلا رسالة
  // أصلًا ما يوصلش هنا لأن chatId فاضي فوق.
  // «خاصة» ليست «خاصة بي»: زر محوَّل في محادثة المالك مع طرف ثالث
  // (chat.id للطرف وfrom.id للمالك) سرّب رابط #admin= بالتوكن لذلك
  // الطرف (تدريب 18:56 منفذ، مهمة 400). وجهة الرد جزء من الهوية.
  if (message.chat.type !== 'private' || chatId !== fromId) {
    // زر قديم في مجموعة: رد فارغ يوقف مؤشر التحميل من غير أي محتوى
    // أو أسرار، فالصمت يبان قرارًا لا تعليقًا (مراجعة 11:56)
    if (callback) {
      await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id }, fetchFn).catch(() => {});
    }
    return { handled: true, reason: message.chat.type !== 'private' ? 'group-chat' : 'foreign-private-chat' };
  }

  // إعادة تسليم Telegram لتحديث لم يصله تأكيده كانت تعيد تنفيذ أمر
  // منح صلاحية بعد تخفيضها فترجع admin بلا قرار جديد (تدريب 02:26
  // منفذ): حجز ذري برقم التحديث كمجموعة لا أكبر قيمة (قاعدة 45)،
  // ويُفك عند الخطأ فإعادة التسليم بعد عطل تعيد المحاولة لا تضيع.
  // update_id مشوّه (نصي/كسري/غائب) كان يلغي حجز منع التكرار فيعيد
  // منح admin عند إعادة التسليم (تدريب 18:56 منفذ): فشل مغلق بلا تنفيذ.
  if (update?.update_id !== undefined && (!Number.isSafeInteger(update.update_id) || update.update_id <= 0)) {
    if (callback) await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id }, fetchFn).catch(() => {});
    return { handled: false, reason: 'bad-update-id' };
  }
  let claimedUpdateId = null; let claimedSeenAt = null; let claimedToken = null;
  if (Number.isSafeInteger(update?.update_id) && update.update_id > 0) {
    let claimed;
    try { claimed = await claimUpdate(env, update.update_id); }
    catch (err) {
      // حجز يرمي خارج try كان يبتلع الأمر بـ200 صامتًا (مراجعة 07:26):
      // خطأ صريح للمستخدم، وبلا حجز فإعادة إرساله تنفذ.
      console.error('bot claimUpdate error:', err);
      if (callback) await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id, text: 'حصل خطأ، جرّب تاني.' }, fetchFn).catch(() => {});
      else await sendMessage(env, chatId, 'حصل خطأ، جرّب تاني.', undefined, fetchFn,
        Number.isInteger(message.message_thread_id) ? message.message_thread_id : undefined).catch(() => {});
      return { handled: false, reason: 'claim-error' };
    }
    if (!claimed?.ok) {
      // فشل الحجز للرسالة النصية كان صمتًا كاملًا والويبهوك 200 فلا
      // إعادة تسليم (مراجعة 10:26): نفس رسالة فرع رمي الحجز.
      if (!callback && claimed === false) {
        await sendMessage(env, chatId, 'حصل خطأ، جرّب تاني.', undefined, fetchFn,
          Number.isInteger(message.message_thread_id) ? message.message_thread_id : undefined).catch(() => {});
      }
      if (callback) {
        await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id,
          text: claimed === false ? 'حصل خطأ، جرّب تاني.'
            : claimed === 'in-progress' ? 'الطلب ده لسه بيتنفذ — استنى لحظة وافتح القائمة للتأكد.'
            : claimed === 'in-progress-stale' ? 'الطلب ده معلّق وهيتعاد تلقائيًا — استنى لحظة.' : 'اتنفذ قبل كده ✅' }, fetchFn).catch(() => {});
      }
      return { handled: claimed === false ? false : true,
        reason: claimed === false ? 'claim-failed'
          : claimed === 'in-progress' ? 'duplicate-in-progress' : claimed === 'in-progress-stale' ? 'duplicate-in-progress-stale' : 'duplicate-update' };
    }
    claimedUpdateId = update.update_id; claimedSeenAt = claimed.seenAt; claimedToken = claimed.claimToken;
  }

  // فك الحجز عند أي خطأ كان يعيد تنفيذ أمر كتب فعلًا ثم فشل بعده،
  // فيدهس تصحيحًا أحدث عند إعادة التسليم (مراجعة 04:26 منفذة): الحجز
  // يُفك فقط لو الخطأ وقع قبل أول أثر ملتزم (كتابة DB أو رسالة محتوى).
  let committedEffect = false;
  const rawDb = env.DB;
  const wrapStatement = (stmt, sql) => ({
    bind: (...args) => wrapStatement(stmt.bind(...args), sql),
    run: async (...args) => {
      let result;
      try { result = await stmt.run(...args); } catch (err) {
        // كتابة وصلت ثم رمى الرد (timeout بعد الالتزام) عوملت كأنها لم
        // تحدث ففُك الحجز وأعادت إعادة التسليم منح admin بعد تخفيضه
        // (تدريب 17:14 منفذ): رمي كتابة = أثر غامض ملتزم، لا فك حجز.
        if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && !sql.includes('processed_updates') && !sql.includes('tg_retry_until')) committedEffect = true;
        throw err;
      }
      if (result?.success !== false && (!result?.meta || result.meta.changes > 0)
        && /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && !sql.includes('processed_updates') && !sql.includes('tg_retry_until')) {
        committedEffect = true;
      }
      return result;
    },
    all: (...args) => stmt.all(...args),
    first: (...args) => stmt.first(...args),
  });
  env = { ...env, DB: { prepare: (sql) => wrapStatement(rawDb.prepare(sql), sql) } };
  const rawFetch = fetchFn;
  fetchFn = async (url, init) => {
    const res = await rawFetch(url, init);
    if (res?.ok && /\/(sendMessage|editMessageText)(\?|$)/.test(String(url))) {
      // HTTP 200 بـok:false رفض Telegram لا أثر ملتزم: تعليم الالتزام
      // بـres.ok وحده حبس الحجز فلا إعادة محاولة (مراجعة 06:26 بمحاكاة)
      try {
        const data = await res.clone().json();
        if (data?.ok === true) committedEffect = true;
      } catch { committedEffect = true; } // جسم غير قابل للقراءة: غامض، لا نعيد التنفيذ
    }
    return res;
  };

  const threadId = Number.isInteger(message.message_thread_id) ? message.message_thread_id : undefined;
  const ctx = { chatId, messageId: callback ? message.message_id : null, threadId };
  // Telegram يقبل إجابة callback واحدة: إجابة فارغة قبل الفعل كانت تحرق
  // قناة إبلاغ الخطأ فلا يصل المستخدم شيء (تدريب 07:26 منفذ).
  let callbackAnswered = false;
  const answerCallback = async (text) => {
    if (!callback) return true;
    callbackAnswered = true;
    try {
      // قص code points لا UTF-16 يقطع surrogate (مراجعة 17:56)
      const answered = await tg(env, 'answerCallbackQuery', { callback_query_id: callback.id, text: text ? [...String(text)].slice(0, 200).join('') : text }, fetchFn);
      // result:false صريح نفّذ الكتابة كأنه نجاح (مراجعة 14:56): وقوف
      if (answered === false) return false;
      return true;
    } catch (err) {
      // 429 في إجابة الزر كان يُبتلع ويكمل الفعل تعديلًا/إرسالًا فيفاقم
      // flood-wait (مراجعة 21:26 منفذة): false = وقوف بلا أي إرسال تانٍ.
      if (err?.errorCode === 429) return false;
      // إجابة زر منتهية (query too old) ابتلعت سبب الرفض كله (تدريب
      // 09:26 منفذ): التنبيه المؤقت وحده قناة وحيدة، فالبديل رسالة دائمة.
      if (text) await sendMessage(env, chatId, text, undefined, fetchFn, threadId).catch(() => {});
      return true; // غير 429 (إجابة منتهية) كان يرجع undefined فيُفسَّر وقوفًا وتضيع الشاشة (مراجعة 21:56)
    }
  };

  // قراءة المستخدم ورد الرفض داخل try: فشل D1 أو إرسال الرفض كان يخرج
  // بلا answerCallback ولا رسالة خطأ (مراجعة 22:56).
  // رسالة خدمة من غير مسجّل (دعوة مالك write_access_allowed لمدعو جديد)
  // كانت تاخد رد رفض قبل فحص الخدمة المتأخر (بحث 14:56): صمت الخدمة
  // قبل قراءة المستخدم، لا ربط ولا رفض قبل قرار الربط في مهمة 757.
  const earlyServiceKind = !callback && ['new_chat_members', 'left_chat_member', 'pinned_message',
    'new_chat_title', 'new_chat_photo', 'delete_chat_photo', 'group_chat_created',
    'supergroup_chat_created', 'channel_chat_created', 'migrate_to_chat_id',
    'migrate_from_chat_id', 'message_auto_delete_timer_changed', 'forum_topic_created',
    'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened',
    'video_chat_started', 'video_chat_ended', 'video_chat_participants_invited',
    'write_access_allowed', 'proximity_alert_triggered', 'boost_added',
    'video_chat_scheduled', 'chat_background_set', 'checklist_tasks_added',
    'checklist_tasks_done', 'giveaway_created', 'giveaway_completed',
    'giveaway_winners', 'paid_message_price_changed', 'web_app_data'] // أنواع خدمة أحدث أخذت قائمة/رفضًا بدل الصمت (مراجعة 22:26)
    .find((kind) => message?.[kind]);
  if (earlyServiceKind && !String(message?.text ?? '')) {
    // حذف تلقائي مفعّل يبتلع التذكيرات وشاشات التسجيل صامتًا (تدريب 21:26):
    // رسالة خدمة تغيّر دلالات الاحتفاظ تغيير حالة لا ضجيج — تحذير للمسجل فقط.
    if (earlyServiceKind === 'message_auto_delete_timer_changed'
      && Number(message.message_auto_delete_timer_changed?.message_auto_delete_time) > 0) {
      // فشل قراءة الهوية عومل كغير مسجل فخُتم التحديث وضاع التحذير
      // الوحيد، وفشل إرساله خرج استثناءً وابتلعه 200 (تدريب 07:26):
      // الفشلان مصنفان عابرين فيرد الويبهوك 500 لإعادة التسليم.
      let svcUser = null;
      try { svcUser = await getBotUser(env, fromId); }
      catch { return { handled: false, reason: 'auto-delete-warn-failed' }; }
      if (svcUser) {
        try {
          await sendMessage(env, chatId, '⚠️ الحذف التلقائي اتفعّل في المحادثة دي — التذكيرات وشاشات التسجيل ورسالة رابط المشرف هتتمسح بعد المهلة. لو مش قصدك، اقفله من إعدادات المحادثة.', mainMenu(env, svcUser), fetchFn, threadId);
        } catch { return { handled: false, reason: 'auto-delete-warn-failed' }; }
        return { handled: true, reason: 'auto-delete-warned' };
      }
    }
    return { handled: true, reason: 'service-message' };
  }
  let user;
  try {
    user = await getBotUser(env, fromId);
    if (!user) {
      await answerCallback('البوت خاص، مش مسجل عندنا.');
      if (!callback) await sendMessage(env, chatId, REFUSAL_TEXT, undefined, fetchFn, threadId);
      return { handled: true, reason: 'refused' };
    }

    if (callback) {
      const data = String(callback.data ?? '');
      const [action, ...args] = data.split(':');

      // قطع زائدة في أفعال قرائية/إفصاحية كانت تُبتلع وتنفّذ (menu:extra
      // يعرض رابط المشرف) عكس set/vis الصارمة (مراجعة 06:56 منفذة).
      const arity = { menu: 0, board: 0, user: 1, udel: 1, udel2: 6 }; // rec/users: صفحة اختيارية تُفحص عند الاستعمال
      // in موروثة: constructor دخل فرع arity ونجا بصدفة نوع (تدريب 07:26)
      if (Object.hasOwn(arity, action) && args.length !== arity[action]) {
        await answerCallback('طلب غير صالح.');
        return { handled: true, reason: 'bad-request' };
      }
      // كتابة بوت أثناء flood-wait معروف تلتزم بلا تأكيد (مراجعة
      // 10:26): أفعال الكتابة تقف قبل التنفيذ، والقراءة تكمل.
      const floodState = ['set', 'all', 'vis', 'ustale', 'urole', 'uview', 'uedit', 'uactive', 'udel2'].includes(action)
        ? await floodWaitActive(env) : 'inactive';
      if (floodState !== 'inactive') {
        // إشعار الحظر نفسه نداء Telegram أثناء حظر مؤكد (مراجعة 20:26):
        // عند active لا نداء أصلًا، والإشعار عند unknown فقط.
        if (floodState === 'unknown') await answerCallback('مش قادر أتأكد من حالة البوت في قاعدة البيانات — ما اتنفذش حاجة، جرّب بعد شوية.');
        return { handled: true, reason: floodState === 'unknown' ? 'write-failed' : 'rate-limited' };
      }
      if (action === 'menu') {
        if (!(await answerCallback())) return { handled: true, reason: 'rate-limited' };
        await reply(env, ctx, menuText(env, user, '🕌 مبادرة رجال الفجر\nاختار من القائمة:') + ownerHealthWarning(env, user), mainMenu(env, user), fetchFn);
      } else if (action === 'board') {
        if (!canView(user)) {
          await answerCallback('مش مسموح لك تشوف اللوحة.');
          return { handled: true, reason: 'no-view' };
        }
        if (!(await answerCallback())) return { handled: true, reason: 'rate-limited' };
        const rows = [];
        if (canEdit(user)) rows.push([btn('✍️ تسجيل النهاردة', 'rec:today')]);
        const urlRow = boardUrlButton(env);
        if (urlRow) rows.push(urlRow);
        rows.push([btn('⬅️ القائمة الرئيسية', 'menu')]);
        await reply(env, ctx, await boardText(env, user), inline(rows), fetchFn);
      } else if (action === 'rec') {
        if (!canEdit(user)) {
          await answerCallback('مش مسموح لك تسجّل.');
          return { handled: true, reason: 'no-edit' };
        }
        if (args.length > 2 || (args[1] !== undefined && !/^\d{1,6}$/.test(args[1]))) {
          await answerCallback('طلب غير صالح.');
          return { handled: true, reason: 'bad-request' };
        }
        const date = args[0] === 'today' ? cairoNowParts().date : args[0];
        // شاشة تسجيل ليوم مستقبلي تعد بأزرار ترفض عند الضغط (مراجعة 14:26)
        // وقبل البداية شاشة مسح تصحيحي فقط (مراجعة 21:26)، والمستقبل
        // زيها مسح تصحيحي فقط فالسجل المسموم له مخرج من البوت (10:26).
        if (!isValidDateString(date)) {
          await answerCallback('تاريخ غير صالح.');
          return { handled: true, reason: 'bad-date' };
        }
        // إقفال المشاهدة كان يسرّب حالات أي يوم قديم من شاشة التسجيل
        // (تدريب 21:26 منفذ): can_edit بلا can_view لتسجيل النهاردة بس.
        if (!canView(user) && date !== cairoNowParts().date) {
          await answerCallback('مش مسموح لك تشوف اللوحة.');
          return { handled: true, reason: 'no-view' };
        }
        if (!(await answerCallback())) return { handled: true, reason: 'rate-limited' };
        const screen = await recordScreen(env, date, args[1] ? Number(args[1]) : 0);
        await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
      } else if (action === 'set') {
        if (!canEdit(user)) {
          await answerCallback('مش مسموح لك تسجّل.');
          return { handled: true, reason: 'no-edit' };
        }
        const [date, pid, rawStatus, pageArg, expectedArg] = args;
        // قائمة بيضاء صريحة: normalizeStatus يعرف missing/future كمان، ودول
        // حالات عرض مش تسجيل؛ تمريرهم كان بيصطدم بقيد CHECK في قاعدة البيانات.
        const status = rawStatus === 'none' ? null : rawStatus;
        if (
          (args.length < 3 || args.length > 5) || (pageArg !== undefined && !/^\d{1,6}$/.test(pageArg)) || // قطعة زائدة تُبتلع (تدريب 06:26)؛ الرابعة صفحة التسجيل (مراجعة 19:56)
          (expectedArg !== undefined && !/^[pan]$/.test(expectedArg)) || // الخامسة الحالة المتوقعة وقت الرسم (تدريب 21:26)
          !isValidDateString(date) ||
          (date > cairoNowParts().date && rawStatus !== 'none') || // مسح مستقبلي مسموم مسموح (مراجعة 01:26)
          (date < INITIATIVE_START && rawStatus !== 'none') || // مسح تصحيحي قبل البداية فقط (مراجعة 15:26)
          !/^\d+$/.test(pid ?? '') || // 0x2 و2.0 كانتا تكتبان مشارك 2
          !Number.isSafeInteger(Number(pid)) || Number(pid) <= 0 || // pid أربعين خانة وصل الاستعلام قبل رفض الكتابة (مراجعة 05:56)
          !['present', 'absent', 'none'].includes(rawStatus)
        ) {
          await answerCallback('طلب غير صالح.');
          return { handled: true, reason: 'bad-request' };
        }
        if (!canView(user) && date !== cairoNowParts().date) {
          await answerCallback('مش مسموح لك تشوف اللوحة.');
          return { handled: true, reason: 'no-view' };
        }
        // الحالة الحالية تُقرأ مرة: للمتوقعة وللمسح الفارغ معًا.
        const existingRows = assertD1Read(await env.DB.prepare(
          'SELECT status FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))',
        ).bind(date, Number(pid), Number(pid)).all(), 'record-cell');
        const existing = existingRows[0];
        // خلية مكررة متعارضة (present+absent بلا PK) علقت في حلقة
        // stale-set-button بلا مخرج (مراجعة 11:26): مسح تصحيحي يمسح
        // الكل مع إعلان، وكتابة حالة تسمّي التعارض بدل «اتغيّرت».
        const cellNorms = [...new Set(existingRows.map((r) => normalizeStatus(dbText(r.status) ?? r.status) ?? (String(r.status ?? '').trim() ? 'unknown' : null)).filter(Boolean))]; // مجهول+معروف علق الزر ومسح كاذب (مراجعة 14:26)
        if (cellNorms.length > 1 && status !== null) {
          if (!(await answerCallback('⚠️ الخلية دي فيها تسجيلين متعارضين في القاعدة — امسحها الأول بزر «مسح ؟» وبعدين سجّل من جديد.'))) return { handled: true, reason: 'rate-limited' };
          const screenX = await recordScreen(env, date, pageArg ? Number(pageArg) : 0);
          await reply(env, ctx, screenX.text, screenX.replyMarkup, fetchFn);
          return { handled: true, reason: 'conflicting-cell' };
        }
        const currentNorm = existing ? normalizeStatus(dbText(existing.status) ?? existing.status) : null;
        const currentCode = currentNorm === 'present' ? 'p' : currentNorm === 'absent' ? 'a' : 'n';
        // زر قديم فوق قيمة أحدث: لا كتابة، وإعادة عرض بالحالة الحالية
        // مسمّاة (تدريب 21:26). وصيغة بلا متوقعة أصلًا (قبل إضافتها)
        // دهست تصحيحًا أحدث صامتًا لأنها «شرعية يومًا» (تدريب 19:26):
        // بلا دليل حداثة تُقبل فقط بلا دهس (فارغة/نفس القيمة).
        if (!(cellNorms.length > 1 && status === null)
          && ((expectedArg !== undefined && expectedArg !== currentCode)
            || (expectedArg === undefined && currentNorm !== null))
          && status !== currentNorm) {
          if (!(await answerCallback(`اتغيّرت من وقت ما فتحت الشاشة — دلوقتي ${currentNorm === 'present' ? 'حاضر ✓' : currentNorm === 'absent' ? 'غائب #' : 'ناقص ؟'}، راجع واضغط من جديد.`))) return { handled: true, reason: 'rate-limited' }; // 429 لا إرسال ثانٍ (21:56)
          const screenC = await recordScreen(env, date, pageArg ? Number(pageArg) : 0);
          await reply(env, ctx, screenC.text, screenC.replyMarkup, fetchFn);
          return { handled: true, reason: 'stale-set-button' };
        }
        // مسح يوم ناقص أصلًا كان يعلن «اتسجل» بلا أي تغيير (مراجعة 21:56)
        if (status === null) {
          if (!existing) {
            if (!(await answerCallback('هو أصلًا ناقص ؟ — مفيش حاجة تتمسح.'))) return { handled: true, reason: 'rate-limited' };
            const screen0 = await recordScreen(env, date, pageArg ? Number(pageArg) : 0);
            await reply(env, ctx, screen0.text, screen0.replyMarkup, fetchFn);
            return { handled: true, action };
          }
        }
        // زر set الفردي كان يكتب بعد إلغاء صلاحية المشرف لأن حارس SQL
        // الحي وصل «الكل حاضر» بس (مراجعة 23:26 منفذة): نفس الشرط هنا.
        // فحص المتوقعة قراءةً فقط دهسه تصحيح متزامن بين القراءة والكتابة
        // (تدريب 01:26 منفذ): المتوقعة تسافر داخل SQL الكتابة نفسها.
        const ok = await recordStatus(env, {
          date,
          participantId: Number(pid),
          status,
          updatedBy: `telegram:${fromId}`,
          authTelegramId: user.isEnvOwner ? null : fromId,
          ...(expectedArg !== undefined && !(cellNorms.length > 1 && status === null) ? { expected: currentNorm === 'present' || currentNorm === 'absent' ? currentNorm : null } : {}),
        });
        if (ok === 'conflict') {
          if (!(await answerCallback('اتغيّرت من سطح تاني — راجع الحالة الحالية واضغط من جديد.'))) return { handled: true, reason: 'rate-limited' };
          const screenK = await recordScreen(env, date, pageArg ? Number(pageArg) : 0);
          await reply(env, ctx, screenK.text, screenK.replyMarkup, fetchFn);
          return { handled: true, reason: 'stale-set-button' };
        }
        if (!(await answerCallback(ok === true ? (date === cairoNowParts().date ? 'اتسجل ✅' : `اتسجل ✅ ليوم ${date} — مش النهاردة`) : ok === 'auth-revoked' ? '⚠️ صلاحيتك اتغيّرت — ما اتسجلش.' : ok === 'write-failed' ? '⚠️ الكتابة فشلت — جرّب تاني.' : ok === 'before-start' ? '⚠️ التاريخ قبل بداية التسجيل المضبوطة — ما اتسجلش.' : 'المشارك مش موجود.'))) {
          return { handled: true, reason: 'rate-limited' };
        }
        const screen = await recordScreen(env, date, pageArg ? Number(pageArg) : 0);
        await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
      } else if (action === 'all') {
        if (!canEdit(user)) {
          await answerCallback('مش مسموح لك تسجّل.');
          return { handled: true, reason: 'no-edit' };
        }
        const date = args[0];
        if (!canView(user) && date !== cairoNowParts().date) {
          await answerCallback('مش مسموح لك تشوف اللوحة.');
          return { handled: true, reason: 'no-view' };
        }
        if (args.length > 3 || (args.length >= 2 && args[1] !== 'force')
          || (args.length === 3 && !/^(\d+(-\d+)*|[0-9a-f]{16})$/.test(args[2]))
          || !isValidDateString(date) || date > cairoNowParts().date || date < INITIATIVE_START) {
          await answerCallback('تاريخ غير صالح.');
          return { handled: true, reason: 'bad-date' };
        }
        {
          const sd = (await getSettings(env)).startDate;
          if (isValidDateString(sd) && sd >= INITIATIVE_START && date < sd) {
            await answerCallback('⚠️ التاريخ قبل بداية التسجيل المضبوطة — ما اتسجلش.');
            return { handled: true, reason: 'before-start' };
          }
        }
        // زر «الكل حاضر» في تذكير قديم كان يدهس غيابًا مسجلًا صامتًا
        // (تدريب 02:26 منفذ): ملء الناقص غير قلب المسجل، والتأكيد
        // يسمّي مَن سيُقلب قبل أي كتابة.
        let snapshot = null;
        let confirmedIds = [];
        let snapshotMatches = false;
        {
          const absentRowsRaw = assertD1Read(await env.DB.prepare(
            `SELECT p.id, p.name, p.base_streak, p.sort FROM records r JOIN participants p ON p.id = r.participant_id
              WHERE CAST(r.date AS TEXT) = ? AND ${statusNormSql('r.status')} IN (SELECT value FROM json_each(?)) AND p.active = 1 AND NOT EXISTS (SELECT 1 FROM participants p2 WHERE p2.id = p.id AND (p2.active IS NULL OR p2.active != 1)) ORDER BY p.sort IS NULL, p.sort, p.id`, // مشكَّل/مطوَّل غائب في التأكيد كالعرض (مراجعة 07:26) // معزول تعارض active وُعد بالقلب ثم لم يُقلب (مراجعة 17:26)
          ).bind(date, ABSENT_ALIASES_SQL).all(), 'absent-rows'); // فشل قراءة كان يخفي غائبين من التأكيد (تدريب 15:26)
          const absentRows = dedupeParticipants(absentRowsRaw); // JOIN يضاعف، ومتعارض الهوية يُعزل كالكتابة لا يُسمّى في تأكيد لن ينفذ عليه (مراجعة 08:56)
          // تأكيد بلقطة قديمة كان يقلب غائبًا جديدًا لم يُسمَّ في التأكيد
          // (تدريب 07:26 منفذ): زر force يحمل معرّفات اللقطة، وأي اختلاف
          // عن الغائبين الحاليين يعيد التأكيد بالأسماء الجديدة.
          snapshot = args[2] && /^\d/.test(args[2]) && !/^[0-9a-f]{16}$/.test(args[2])
            ? args[2].split('-').map(Number) : null;
          const currentIds = absentRows.map((r) => r.id);
          const tagMatches = args[2] && /^[0-9a-f]{16}$/.test(args[2])
            ? (await snapshotTag(currentIds)) === args[2] : false;
          // لقطة مكررة [2,2] كانت تطابق غائبين [2,3] فيُقلب غير المسمّى
          // (مراجعة 07:56 بتنفيذ): مساواة مجموعات بتفرد صريح.
          if (tagMatches) confirmedIds = currentIds;
          snapshotMatches = tagMatches || (snapshot && snapshot.length === currentIds.length
            && new Set(snapshot).size === snapshot.length
            && snapshot.every((id) => currentIds.includes(id)));
          if (absentRows.length && (args[1] !== 'force' || !snapshotMatches)) {
            if (!(await answerCallback('فيه غياب مسجل — أكّد الأول.'))) return { handled: true, reason: 'rate-limited' };
            await reply(env, ctx,
              // قائمة غائبين بلا سقف كسرت حد 4096 فمات التأكيد (مراجعة
              // 17:14 منفذة): قصّ معلن بعدد الباقي والبصمة تحمل الكل.
              // اسم مزوّر «أحمد (#1)» بره نظام التمييز ضلّل التأكيد
              // (مراجعة 18:56): تسميات على كل النشطين لا الغائبين بس.
              `⚠️ يوم ${date} فيه غياب مسجل (${absentRows.length}): ${await (async () => { const all = assertD1Read(await env.DB.prepare('SELECT id, name, base_streak, sort FROM participants WHERE active = 1 ORDER BY sort IS NULL, sort, id').all(), 'participants'); const labels = displayLabels(dedupeParticipants(all).map((p) => ({ ...p, name: scrubSecrets(env, p.name) }))); return (() => { const names = absentRows.map((r) => labels.get(String(r.id)) ?? safeName(scrubSecrets(env, r.name))); const out = []; let used = 0; for (const n of names.slice(0, 20)) { if (used + n.length > 2500) break; out.push(n); used += n.length + 2; } return out.join('، ') + (out.length < names.length ? ` … و${names.length - out.length} تانيين` : ''); })(); })()}.\n«الكل حاضر» هيقلبهم حاضر. متأكد؟`,
              inline([
                [btn('✅ أيوه، الكل حاضر', `all:${date}:force:${await snapshotTag(currentIds)}`)],
                [btn('⬅️ القائمة الرئيسية', 'menu')],
              ]), fetchFn);
            return { handled: true, reason: 'confirm-all' };
          }
        }
        const { recorded: count, skipped, failed, late = [], isolated = [] } = await recordAllPresent(
          // لقطة غير مطابقة وغائبين صفر لحظة الفحص: تمرير معرّفاتها قلب
          // غائبًا ظهر أثناء الحلقة لم يُسمَّ في تأكيد (مراجعة 01:56 منفذة)
          env, date, `telegram:${fromId}`, snapshotMatches ? (snapshot ?? confirmedIds) : []);
        // فشل كتابة واحد كان يُعلن «الكل حاضر (2)» لثلاثة (مراجعة 09:56)
        // نص إجابة callback فوق حد Telegram (200) رُفض فأُرسل مكررًا رسالةً
        // (مراجعة 12:56 منفذة 367 حرفًا): الإجابة بالعدد والسبب فقط،
        // والأسماء في شاشة التسجيل اللي بعدها.
        const writeFailed = failed.filter((p) => p.reason === 'write-failed').length;
        const authRevoked = failed.filter((p) => p.reason === 'auth-revoked').length;
        const beforeStart = failed.filter((p) => p.reason === 'before-start').length;
        const notFound = failed.length - writeFailed - authRevoked - beforeStart;
        // أجزاء النتيجة كانت تسقط بالأولوية (فشل يخفي متخطّى ومتأخر)
        // فيظن المشرف الباقي تمامًا (مراجعة 04:00 منفذة): تركيب الكل.
        // الأجزاء الخمسة معًا بعدّادات ثنائية كانت 201 حرفًا فذيلها
        // يتقص صامتًا عند سقف إجابة callback 200 (مراجعة 04:26):
        // صيغ مختصرة يبقى مجموعها الأسوأ تحت السقف بعلاماته.
        const allParts = [
          ...(authRevoked ? ['صلاحيتك اتغيّرت'] : []),
          ...(writeFailed ? [`فشلت كتابة ${writeFailed} — جرّب تاني`] : []),
          ...(beforeStart ? ['قبل بداية التسجيل'] : []),
          ...(notFound ? [`${notFound} مش موجود/معطّل`] : []),
          ...(skipped.length ? [`فضل غائب بلا تأكيد (${skipped.length})`] : []),
          ...(late.length ? [`اتضاف ${late.length} ولسه ناقص`] : []),
          ...(isolated.length ? [`${isolated.length} معزول هوية`] : []),
        ];
        // زر all قديم من تذكير أمس إجابته بلا تاريخ فيظن المشرف النهاردة
        // اتسجل، عكس set اللي يسمّي «مش النهاردة» (تدريب 11:56 منفذ)
        const allDateNote = date === cairoNowParts().date ? '' : ` ليوم ${date} — مش النهاردة`;
        const allAnswered = await answerCallback(allParts.length
          ? `${failed.length ? '⚠️' : '✅'} اتسجل حاضر (${count})${allDateNote} — ${allParts.join('، و')}.`
          : count ? `اتسجل الكل حاضر (${count})${allDateNote} ✅` : '⚠️ مفيش مشاركين نشطين — ما اتسجلش حد.');
        if (!allAnswered) return { handled: true, reason: 'rate-limited' };
        const screen = await recordScreen(env, date);
        await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
      } else if (['users', 'user', 'urole', 'uview', 'uedit', 'uactive', 'udel', 'udel2', 'ustale', 'vis'].includes(action)) {
        if (!isOwner(user)) {
          await answerCallback('دي صلاحية المالك بس.');
          return { handled: true, reason: 'owner-only' };
        }
        if (!(await answerCallback())) return { handled: true, reason: 'rate-limited' }; // 429 فرع المالك كان يكتب صلاحية ويرسل ثانيًا (تدريب+مراجعة 21:56)
        if (action === 'users') {
          if (args.length > 1 || (args[0] !== undefined && !/^\d{1,6}$/.test(args[0]))) {
            await reply(env, ctx, '⚠️ طلب غير صالح — ما اتغيّرش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
            return { handled: true, reason: 'bad-request' };
          }
          const screen = await usersScreen(env, args[0] ? Number(args[0]) : 0);
          await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
        } else if (action === 'vis' && !args[0]) {
          const screen = await visibilityScreen(env);
          await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
        } else if (action === 'vis') {
          const key = args[0];
          if (!VISIBILITY_ITEMS.some(([k]) => k === key)) {
            // زر قديم بمفتاح أعيدت تسميته كان يصمت تمامًا (مراجعة 08:56
            // بتنفيذ): شاشة حالية مع سبب صريح بدل لا شيء.
            const screen0 = await visibilityScreen(env, false); // طلب مرفوض لا يكتب حتى تهيئة جيل
            await reply(env, ctx, `⚠️ الزر ده لإعداد قديم ما عادش موجود، فما اتغيّرش حاجة.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
            return { handled: true, reason: 'bad-setting' };
          }
          // قيمة مستهدفة صريحة لا قلب أعمى: إعادة تسليم نفس التحديث
          // كانت تقلب مرتين فتلغي ضغطة المالك (تدريب 23:56). زر قديم
          // بلا قيمة مستهدفة يترفض ويتعرض له الشاشة الحالية من جديد.
          if (!['0', '1'].includes(args[1]) || args.length !== 3 || !/^\d+$/.test(args[2] ?? '')) {
            const screen0 = await visibilityScreen(env);
            await reply(env, ctx, screen0.text, screen0.replyMarkup, fetchFn);
            return { handled: true, reason: 'bad-setting' };
          }
          // زر صفر بلا صف visgen: إما قبل تهيئة الشاشة أو بعد حذف الصف
          // فهو قصد قديم لا أول استعمال شرعي (تدريب 19:26): يُرفض
          // كقديم وتُعرض شاشة مهيّأة بدل تنفيذه.
          if (Number(args[2]) === 0) {
            const existing = await settingGenRows(env, 'visgen').catch(() => null);
            if (existing && existing.length === 0) {
              const screen0 = await visibilityScreen(env);
              await reply(env, ctx, `⚠️ الزر ده من شاشة قديمة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'stale-vis-button' };
            }
          }
          const visClaim = await claimSettingGen(env, 'visgen', Number(args[2]));
          if (visClaim !== true) {
            const screen0 = await visibilityScreen(env);
            await reply(env, ctx, visClaim === null
              ? `⚠️ الإعداد ما اتكتبش في قاعدة البيانات فما اتغيّرش — جرّب تاني.\n\n${screen0.text}`
              : `⚠️ الإظهار اتغيّر من وقت ما فتحت الشاشة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
            return { handled: true, reason: visClaim === null ? 'write-failed' : 'stale-vis-button' };
          }
          const visWrite = await env.DB.prepare(
            `INSERT INTO settings (key, value) VALUES (?, ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
          )
            .bind(key, args[1])
            .run();
          // صف variant ('showTable ' بقيمة معاكسة) بقي بعد كتابة القانوني
          // فصار تعارضًا دائمًا يقفل الإظهار (مراجعة 19:26): الكتابة
          // تنظّف صيغ مفتاحها في نفس العملية.
          const visWriteOk = visWrite && visWrite.success !== false && Number.isSafeInteger(visWrite.meta?.changes) && visWrite.meta.changes >= 1; // تنظيف قبل إثبات كتابة غيّر الإظهار ورسالة «ما اتغيّرش» (مراجعة 03:56)
          const visClean = visWriteOk
            ? await env.DB.prepare(
              // صيغ المفتاح كلها (مسافة/خفي/كامل عرض) تُنظَّف بنفس طيّ
              // الجلب فلا تعارض أبدي بعد إصلاح المالك (19:26/22:56/02:26).
              // حذف أضيق من جلب التشخيص ترك show_table/showTable. وتحذيرًا
              // أبديًا بعد تبديل ناجح (مراجعة 23:26): نفس صيغ الجلب للمفتاح.
              `DELETE FROM settings WHERE key != ? AND key IN (WITH ${settingsKeyFoldCte().cte} SELECT key FROM ${settingsKeyFoldCte().last} WHERE replace(replace(replace(lower(trim(k, ${SQL_WS} || '.')), '_', ''), '-', ''), ' ', '') = lower(?))`,
            ).bind(key, key).run().catch(() => null)
            : null;
          const screen = await visibilityScreen(env);
          // success:false كان يعيد عرض الشاشة القديمة بلا أي إشارة فشل
          // (مراجعة 08:56 بتنفيذ): الفشل يظهر بنفس وضوح النجاح.
          // فشل تنظيف الصيغ أُعلن «ما اتكتبش» رغم نجاح الكتابة (مراجعة
          // 20:26): رسالة الكتابة ورسالة التنظيف منفصلتان كالحقيقة.
          const visCleanOk = visClean && visClean.success !== false;
          await reply(env, ctx, !visWriteOk
            ? `⚠️ الإعداد ما اتكتبش في قاعدة البيانات فما اتغيّرش — جرّب تاني.\n\n${screen.text}`
            : !visCleanOk
              ? `⚠️ الإعداد اتكتب، بس تنظيف صيغ المفتاح القديمة فشل — راجع الحالة تحت وجرّب تاني لو لزم.\n\n${screen.text}`
              : screen.text, screen.replyMarkup, fetchFn);
        } else {
          // Number() متسامح: udel2:1e9 كان يحذف معرّف المليار (تدريب
          // 11:26 منفذ). صيغة قانونية واحدة كـset، ورفض بصفر كتابات.
          if (!/^\d+$/.test(args[0] ?? '')) {
            await reply(env, ctx, '⚠️ طلب غير صالح — ما اتغيّرش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn); // شاشة خطأ بلا زر تنقّل حبست المالك (مراجعة 12:56)
            return { handled: true, reason: 'bad-request' };
          }
          const targetId = Number(args[0]);
          // هدف فوق 2^53 يُقرّب لشخص آخر فالإدارة تعمل على غير المقصود
          // (مراجعة 23:26): رفض قبل أي قراءة/حجز جيل/كتابة.
          if (!Number.isSafeInteger(targetId) || targetId <= 0) {
            await reply(env, ctx, '⚠️ طلب غير صالح — ما اتغيّرش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
            return { handled: true, reason: 'bad-request' };
          }
          if (action === 'ustale') {
            // تخفيض مالك قديم: بجيل الشاشة، وبشرط ألا يكون مالك env نفسه
            // في SQL نفسه فلا زر قديم يخفّض المالك الحقيقي (تدريب 22:26).
            if (args.length !== 2 || !/^\d+$/.test(args[1] ?? '')) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, screen0.text, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'bad-target' };
            }
            // ustale لهدف وهمي كان يخلق صف ugen شاهدًا (مراجعة 02:26):
            // فحص الوجود قبل حجز الجيل كأفعال الإدارة الأربعة.
            const staleExists = await env.DB.prepare(
              'SELECT telegram_id FROM telegram_users WHERE telegram_id = ?',
            ).bind(targetId).first();
            if (!staleExists) {
              await reply(env, ctx, 'المستخدم ده مش موجود أصلًا — ما اتغيّرش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
              return { handled: true, reason: 'no-such-user' };
            }
            if (Number(args[1]) === 0 && (await settingGenRows(env, `ugen:${targetId}`).catch(() => null))?.length === 0) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, `⚠️ الزر ده من شاشة قديمة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'stale-user-button' };
            } // زر صفر بلا صف ugen قصد قديم لا أول استعمال (تدريب 11:26)
            const staleClaim = await claimSettingGen(env, `ugen:${targetId}`, Number(args[1]));
            if (staleClaim !== true) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, staleClaim === null
                ? `⚠️ التغيير ما اتكتبش في قاعدة البيانات فما اتغيّرش — جرّب تاني.\n\n${screen0.text}`
                : `⚠️ المستخدم اتغيّر من وقت ما فتحت الشاشة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: staleClaim === null ? 'write-failed' : 'stale-user-button' };
            }
            const envOwnerRaw = String(env.OWNER_TELEGRAM_ID ?? '').trim();
            const envOwnerId = /^[1-9]\d{0,15}$/.test(envOwnerRaw) && Number(envOwnerRaw) <= 4503599627370495 ? Number(envOwnerRaw) : -1;
            const demote = await env.DB.prepare(
              `UPDATE telegram_users SET role = 'admin' WHERE telegram_id = ? AND telegram_id != ? AND ${roleSql('role')} = 'owner'`,
            ).bind(targetId, envOwnerId).run();
            const screen = await userDetailScreen(env, targetId);
            if (!demote || demote.success === false || demote.meta?.changes !== 1) {
              await reply(env, ctx, `⚠️ التخفيض ما اتكتبش فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
              return { handled: true, reason: 'write-failed' };
            }
            await reply(env, ctx, `اتخفّض لـ admin ✅ — دلوقتي تقدر تعطّله أو تحذفه من شاشته.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
            return { handled: true, action };
          }
          // قيمة مستهدفة صريحة لكل أزرار القلب لا vis وحدها: إعادة
          // تسليم uactive كانت تعيد تفعيل المعطَّل صامتًا (تدريب 01:56).
          // زر قديم بلا قيمة يترفض وتتعرض الشاشة الحالية.
          const targeted = { urole: ['admin', 'viewer'], uview: ['0', '1'], uedit: ['0', '1'], uactive: ['0', '1'] };
          if (targeted[action] && (args.length !== 3 || !targeted[action].includes(args[1]) || !/^\d+$/.test(args[2] ?? ''))) {
            const screen0 = await userDetailScreen(env, targetId);
            await reply(env, ctx, screen0.text, screen0.replyMarkup, fetchFn);
            return { handled: true, reason: 'bad-target' };
          }
          if (['urole', 'uview', 'uedit', 'uactive'].includes(action)) {
            // زر لهدف محذوف كان يخلق صف ugen شاهدًا بلا هدف (مراجعة
            // 01:56): الوجود قبل حجز الجيل، فلا صفوف لمعرّفات وهمية.
            const targetExists = await env.DB.prepare(
              'SELECT telegram_id, role FROM telegram_users WHERE telegram_id = ?',
            ).bind(targetId).first();
            if (!targetExists) {
              await reply(env, ctx, 'المستخدم ده مش موجود أصلًا — ما اتغيّرش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
              return { handled: true, reason: 'no-such-user' };
            }
            // زر urole قديم على دور مجهول حجز الجيل (أبطل أزرار أحدث)
            // ثم رد «اتغيّر» كاذبًا (مراجعة 03:26): الرفض قبل حجز الجيل
            // وبتشخيص الدور نفسه.
            if (action === 'urole' && !['admin', 'viewer'].includes(roleOf(targetExists.role))) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, `⚠️ دور المستخدم ده غير معروف فزر تغيير الدور ما ينفعش عليه — صلّحه بـ/adduser أو الحذف وإعادة الإضافة.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'unknown-role' };
            }
            // زر من شاشة أقدم من آخر قرار إداري (حذف/إعادة إضافة/تغيير)
            // كان يدهس القرار الأحدث صامتًا (تدريب 18:26 منفذ).
            if (Number(args[2]) === 0 && (await settingGenRows(env, `ugen:${targetId}`).catch(() => null))?.length === 0) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, `⚠️ الزر ده من شاشة قديمة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'stale-user-button' };
            } // زر صفر بلا صف ugen قصد قديم لا أول استعمال (تدريب 11:26)
            const userClaim = await claimSettingGen(env, `ugen:${targetId}`, Number(args[2]));
            if (userClaim !== true) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, userClaim === null
                ? `⚠️ التغيير ما اتكتبش في قاعدة البيانات فما اتغيّرش — جرّب تاني.\n\n${screen0.text}`
                : `⚠️ المستخدم اتغيّر من وقت ما فتحت الشاشة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: userClaim === null ? 'write-failed' : 'stale-user-button' };
            }
            // كتابات إدارة المستخدمين كانت تتجاهل success:false فيُعلن
            // النجاح والشاشة كما هي (تدريب+مراجعة 17:26 منفذان)، وحراس
            // الدور حرفية فمالك «Owner » يُخفَّض وزر «Admin » ميت.
            // الجيل الداخلي لا يرى كتابة خارج البوت (D1 يدويًا): زر قديم
            // دهس ترقية «بلا تسجيل» ففعّل can_edit (تدريب 01:56 منفذ).
            // الحالة المتوقعة هي عكس المستهدفة وتُفحص داخل SQL الكتابة.
            const sql = {
              urole: `UPDATE telegram_users SET role = ?, can_edit = ?
                WHERE telegram_id = ? AND ${roleSql('role')} = ?`,
              uview: `UPDATE telegram_users SET can_view = ? WHERE telegram_id = ? AND ${roleSql('role')} != 'owner' AND (can_view IS 1) = ?`,
              uedit: `UPDATE telegram_users SET can_edit = ? WHERE telegram_id = ? AND ${roleSql('role')} = 'admin' AND (can_edit IS 1) = ?`,
              uactive: `UPDATE telegram_users SET active = ? WHERE telegram_id = ? AND ${roleSql('role')} != 'owner' AND (active IS 1) = ?`,
            }[action];
            const binds = action === 'urole'
              ? [args[1], args[1] === 'admin' ? 1 : 0, targetId, args[1] === 'admin' ? 'viewer' : 'admin']
              : [Number(args[1]), targetId, Number(args[1]) === 1 ? 0 : 1];
            const write = await env.DB.prepare(sql).bind(...binds).run();
            const genOk = true; // الجيل اتحجز ذرّيًا قبل الكتابة فالأزرار القديمة بطلت فعلًا
            const screen = await userDetailScreen(env, targetId);
            if (!write || write.success === false) {
              await reply(env, ctx, `⚠️ التغيير ما اتكتبش في قاعدة البيانات فما اتغيّرش — جرّب تاني.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
              return { handled: true, reason: 'write-failed' };
            }
            if (!write.meta || typeof write.meta.changes !== 'number') {
              // غياب meta غامض لا قديم مؤكد: الكتابة قد تكون التزمت
              // فإعلان «ما اتغيّرش» يكذب فوق شاشة تقول العكس (مراجعة 02:26).
              await reply(env, ctx, `⚠️ مش متأكد التغيير اتكتب ولا لا — راجع الحالة الحالية في الشاشة قبل ما تكرر.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
              return { handled: true, reason: 'write-ambiguous' };
            }
            if (write.meta.changes !== 1) {
              // صفر تغييرات = الحالة اتغيّرت من سطح/كتابة خارجية بعد رسم
              // الشاشة؛ إعلان نجاح هنا كذب (تدريب 01:56).
              await reply(env, ctx, `⚠️ المستخدم اتغيّر من وقت ما فتحت الشاشة فما اتغيّرش حاجة — راجع الحالة الحالية.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
              return { handled: true, reason: 'stale-user-button' };
            }
            await reply(env, ctx, genOk ? screen.text : `⚠️ التغيير اتكتب بس إبطال الأزرار القديمة فشل — ما تستخدمش أزرار شاشات قديمة.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
            return { handled: true, action };
          } else if (action === 'udel') {
            // تأكيد مجهول بلا بصمة كان يحذف تجسيدًا جديدًا بنفس الرقم
            // ودور مختلف بضغطة قديمة (تدريب 12:26): تسمية + بصمة حالة.
            const target = await env.DB.prepare(
              'SELECT telegram_id, display_name, role, can_view, can_edit, active FROM telegram_users WHERE telegram_id = ?',
            ).bind(targetId).first();
            if (!target) {
              await reply(env, ctx, 'المستخدم ده مش موجود أصلًا — ما اتحذفش حاجة.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
              return { handled: true, reason: 'no-such-user' };
            }
            const targetRole = roleOf(target.role);
            if (targetRole === 'owner') {
              await reply(env, ctx, '⚠️ ده مالك — ما بيتحذفش من هنا.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
              return { handled: true, reason: 'owner-protected' };
            }
            await reply(
              env,
              ctx,
              `متأكد إنك عاوز تحذف «${safeName(scrubSecrets(env, target.display_name))}» (${target.telegram_id}، ${ROLE_AR[targetRole] ?? safeName(scrubSecrets(env, targetRole))}) نهائيًا؟\n(التعطيل أأمن لو ممكن يرجع.)`,
              inline([
                [btn('🗑️ أيوه، احذف', `udel2:${targetId}:${await nameTag(targetRole)}:${target.can_view === 1 ? 1 : 0}:${target.can_edit === 1 ? 1 : 0}:${target.active === 1 ? 1 : 0}:${await nameTag(target.display_name)}`)],
                [btn('⬅️ رجوع', `user:${targetId}`)],
              ]),
              fetchFn,
            );
            return { handled: true, action };
          } else if (action === 'udel2') {
            const target = await env.DB.prepare(
              'SELECT telegram_id, display_name, role, can_view, can_edit, active FROM telegram_users WHERE telegram_id = ?',
            ).bind(targetId).first();
            const targetRole2 = roleOf(target?.role);
            const fingerprint = target
              ? [await nameTag(targetRole2), target.can_view === 1 ? '1' : '0', target.can_edit === 1 ? '1' : '0', target.active === 1 ? '1' : '0', await nameTag(target.display_name)]
              : null;
            if (!target || args.slice(1).join(':') !== fingerprint.join(':')) {
              const screen0 = await userDetailScreen(env, targetId);
              await reply(env, ctx, `⚠️ المستخدم اتغيّر من وقت التأكيد فما اتحذفش — راجع وأكّد من جديد.\n\n${screen0.text}`, screen0.replyMarkup, fetchFn);
              return { handled: true, reason: 'stale-delete' };
            }
            if (targetRole2 === 'owner') {
              await reply(env, ctx, '⚠️ ده مالك — ما بيتحذفش من هنا.', inline([[btn('⬅️ المستخدمين', 'users')]]), fetchFn);
              return { handled: true, reason: 'owner-protected' };
            }
            // البصمة فُحصت بقراءة والحذف كان بلا شرطها فتجسيد جديد وصل
            // بينهما حُذف بإعلان نجاح (تدريب+مراجعة 06:26 منفذان): الحالة
            // الخام المتوقعة داخل DELETE نفسه، وصفر تغييرات = اتغيّر.
            const del = await env.DB.prepare(
              `DELETE FROM telegram_users WHERE telegram_id = ? AND ${roleSql('role')} != 'owner'
                 AND display_name IS ? AND role IS ? AND can_view IS ? AND can_edit IS ? AND active IS ?`,
            ).bind(targetId, target.display_name ?? null, target.role ?? null,
              target.can_view ?? null, target.can_edit ?? null, target.active ?? null).run();
            const deleted = del && del.success !== false && del.meta?.changes === 1;
            const genOk = deleted ? await bumpUserGen(env, targetId) : true;
            const screen = await usersScreen(env);
            if (!deleted) { // changes=0 أُعلن «اتحذف» والمستخدم باقٍ (مراجعة 05:56)
              const stillThere = await env.DB.prepare('SELECT telegram_id FROM telegram_users WHERE telegram_id = ?')
                .bind(targetId).first().catch(() => null);
              await reply(env, ctx, stillThere && del?.success !== false
                ? `⚠️ المستخدم اتغيّر لحظة الحذف فما اتحذفش — راجع وأكّد من جديد.\n\n${screen.text}`
                : `⚠️ الحذف ما اتكتبش في قاعدة البيانات فالمستخدم لسه موجود — جرّب تاني.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
              return { handled: true, reason: stillThere && del?.success !== false ? 'stale-delete' : 'write-failed' };
            }
            await reply(env, ctx, genOk ? `اتحذف ✅\n\n${screen.text}` : `اتحذف ✅ بس إبطال الأزرار القديمة فشل — ما تستخدمش أزرار شاشات قديمة.\n\n${screen.text}`, screen.replyMarkup, fetchFn);
            return { handled: true, action };
          }
          const screen = await userDetailScreen(env, targetId);
          await reply(env, ctx, screen.text, screen.replyMarkup, fetchFn);
        }
      } else {
        await answerCallback('زر غير معروف.');
        return { handled: true, reason: 'unknown-callback' };
      }
      return { handled: true, action };
    }

    // أمر محوّل من غريب نُفّذ كأنه مكتوب بإيد المالك فمنح admin
    // (تدريب 13:56 منفذ): مصدر النص جزء من إثبات القصد، لا المرسل وحده.
    const fwd = update.message;
    if (fwd?.forward_origin || fwd?.forward_from || fwd?.forward_sender_name || fwd?.forward_date
      // أمر مؤلَّف من Inline Bot (via_bot) منح admin فعليًا رغم حارس
      // التحويل: المرسل الظاهر المالك والنص من طرف ثالث (تدريب+مراجعة
      // 14:26 منفذان، مهمة 194). sender_chat/author_signature نفس الفئة.
      || fwd?.via_bot || fwd?.sender_chat || fwd?.author_signature || fwd?.is_automatic_forward) {
      // محتوى محوّل غير أمري صمت: لا رفض أمر ولا قائمة بزر التوكن
      // يستدعيها محتوى طرف ثالث (تدريب 16:56 منفذ). ورد الرفض نفسه
      // بلا قائمة أسرار.
      if (!looksLikeCommand(fwd)) return { handled: true, reason: 'forwarded-noncommand' };
      await sendMessage(env, chatId, 'الرسالة المحوّلة ما بتتنفذش هنا — لو عاوز تنفّذ أمر اكتبه بنفسك كرسالة جديدة.', undefined, fetchFn, threadId);
      return { handled: true, reason: 'forwarded-message' };
    }

    // أمر في وصف صورة/ملف (caption) كان يُبتلع في القائمة العامة فيظن
    // المالك إنه اتنفذ (تدريب 08:56 منفذ): رد صريح ولا تنفيذ — تنفيذ
    // caption أخطر لأن صورة محوّلة قد تحمل أمرًا جاهزًا.
    // شبه أمر في caption (RLM قبل الشرطة/شرطة كاملة العرض) رجع للقائمة
    // العامة، وcaption_entities غير المصفوفة أسكتت الرد (مراجعة 09:26):
    // كشف الرفض بنفس تطبيع النص، ونوع الكيانات يُفحص قبل .some.
    const caption = String(update.message?.caption ?? '')
      .replace(/^[\u061C\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+/, '').trim();
    const captionEntities = Array.isArray(update.message?.caption_entities)
      ? update.message.caption_entities : [];
    if (/^[/\uFF0F]/.test(caption)
      || captionEntities.some((e) => e?.type === 'bot_command')) {
      await sendMessage(env, chatId, 'الأمر المكتوب في وصف صورة أو ملف ما بيتنفذش هنا — ابعت الأمر كنص لوحده عشان يتنفذ.', undefined, fetchFn, threadId); // رد رفض بلا قائمة توكن (تدريب 16:56)
      return { handled: true, reason: 'caption-command' };
    }

    // رسائل نصية / أوامر
    // علامة اتجاه/محرف غير مرئي منسوخ قبل الأمر (RLM من نص عربي) كانت
    // تُسكت التنفيذ ويرد البوت بالقائمة كأن شيئًا لم يحدث (تدريب 22:26).
    const text = String(update.message?.text ?? '')
      .replace(/^[\u061C\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+/, '').trim()
      // محرف غير مرئي داخل اسم الأمر نفسه (/add\u200Buser) كان يُسكته
      // (مراجعة 22:56): تنظيف رمز الأمر الأول فقط لا الاسم كله.
      .replace(/^\S+/, (tok) => tok.replace(/[\u061C\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, ''));
    // رسالة غير نصية (فويس/صورة/ملصق/موقع) كانت ترجع القائمة العامة
    // نفس رد الكلام غير المفهوم بلا إشارة إنها لم تُفهم ولم تُسجل
    // (تدريب 10:56 منفذ): رد صريح يسمي النوع ولا تنفيذ.
    const nonTextKind = ['voice', 'audio', 'photo', 'document', 'sticker',
      'location', 'contact', 'video', 'video_note', 'animation',
      // أنواع أحدث (checklist/poll/dice...) كانت ترجع القائمة العامة بلا
      // «ما اتسجلش» فتُقرأ قبولًا (تدريب 14:26 منفذ، مهمة 271).
      'checklist', 'poll', 'dice', 'game', 'story', 'paid_media',
      'users_shared', 'user_shared', 'chat_shared', 'invoice', 'successful_payment']
      .find((kind) => update.message?.[kind]);
    if (!text && nonTextKind) {
      await sendMessage(env, chatId, 'أنا ما بفهمش الصوت والصور والملصقات — ما اتسجلش حاجة. سجّل من الزراير أو ابعت /today كنص.', mainMenu(env, user), fetchFn, threadId);
      return { handled: true, reason: 'non-text-message' };
    }
    // رسالة خدمة (تثبيت/انضمام/...) كانت تطلق القائمة كاملة بزر رابط
    // المشرف (مراجعة 14:26، مهمة 271): صمت صريح لا رد.
    const serviceKind = ['new_chat_members', 'left_chat_member', 'pinned_message',
      'new_chat_title', 'new_chat_photo', 'delete_chat_photo', 'group_chat_created',
      'supergroup_chat_created', 'channel_chat_created', 'migrate_to_chat_id',
      'migrate_from_chat_id', 'message_auto_delete_timer_changed', 'forum_topic_created',
      'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened',
      'video_chat_started', 'video_chat_ended', 'video_chat_participants_invited',
      'write_access_allowed', 'proximity_alert_triggered', 'boost_added',
    'video_chat_scheduled', 'chat_background_set', 'checklist_tasks_added',
    'checklist_tasks_done', 'giveaway_created', 'giveaway_completed',
    'giveaway_winners', 'paid_message_price_changed', 'web_app_data'] // أنواع خدمة أحدث أخذت قائمة/رفضًا بدل الصمت (مراجعة 22:26)
      .find((kind) => update.message?.[kind]);
    if (!text && serviceKind) return { handled: true, reason: 'service-message' };
    // نوع محتوى مستقبلي (gift/unique_gift) سقط للقائمة العامة بزر
    // توكن المشرف بلا «ما اتسجلش» (تدريب 15:26): المجهول غير النصي
    // افتراضيه الرفض الصريح، والقوائم لتسمية السبب بس.
    if (!text) {
      await sendMessage(env, chatId, 'أنا ما بفهمش النوع ده من الرسائل — ما اتسجلش حاجة. سجّل من الزراير أو ابعت /today كنص.', mainMenu(env, user), fetchFn, threadId);
      return { handled: true, reason: 'non-text-message' };
    }
    // حارس المخاطَب كان على /adduser بس وباقي الأوامر تنفذ بلاحقة بوت
    // آخر و/start@OtherBot يبعت قائمة رابط المشرف (تدريب 18:26 منفذ):
    // الفحص مركزي قبل التفرع لكل الأوامر المعروفة.
    const addressed = text.match(/^\/(?:start|menu|board|today|users|adduser)@(\w+)/i);
    if (addressed && addressed[1].toLowerCase()
      !== String(env.BOT_USERNAME ?? '').trim().replace(/^@/, '').toLowerCase()) {
      await sendMessage(env, chatId, 'الأمر ده موجه لبوت تاني (@...) — ما اتنفذش هنا. ابعته من غير لاحقة لو قصدك البوت ده.', undefined, fetchFn, threadId);
      return { handled: true, reason: 'wrong-bot' };
    }
    if (/^\/start(@\w+)?\b/i.test(text) || /^\/menu(@\w+)?\b/i.test(text)) {
      // BOARD_URL مضبوط ومرفوض (إعادة تسمية/دومين مخصص) كان يُسقط زراري
      // اللوحة والمشرف صامتًا والموقع شغال (تدريب+مراجعة 08:26): الفشل
      // المغلق الأمني له إشارة صحة صريحة للمالك.
      const boardUrlWarning = ownerHealthWarning(env, user);
      await sendMessage(
        env,
        chatId,
        menuText(env, user, `أهلًا ${safeName(scrubSecrets(env, user.display_name))} 🌙\n🕌 مبادرة رجال الفجر — اختار من القائمة:`) + boardUrlWarning,
        mainMenu(env, user),
        fetchFn,
        threadId,
      );
    } else if (/^\/board(@\w+)?\s*$/i.test(text)) {
      if (!canView(user)) {
        await sendMessage(env, chatId, 'مش مسموح لك تشوف اللوحة.', undefined, fetchFn, threadId);
      } else {
        await sendMessage(env, chatId, await boardText(env, user), mainMenu(env, user), fetchFn, threadId);
      }
    } else if (/^\/today(@\w+)?\s*$/i.test(text)) {
      if (!canEdit(user)) {
        await sendMessage(env, chatId, 'مش مسموح لك تسجّل.', undefined, fetchFn, threadId);
      } else if (Number.isFinite(Number(update.message?.date)) && Number(update.message?.date) > 0
        && (Math.floor(Date.now() / 1000) - Number(update.message.date) > 900
          || Math.floor(Date.now() / 1000) - Number(update.message.date) < -300)) {
        // /today قديم التوقيت فتح شاشة يوم التنفيذ لا يوم القصد (تدريب 19:56)
        await sendMessage(env, chatId, 'أمر /today ده قديم التوقيت فما اتنفذش عشان ما تسجّلش على يوم غير قصدك — ابعته تاني دلوقتي لو عاوز تسجّل النهاردة.', undefined, fetchFn, threadId);
        return { handled: true, reason: 'stale-command' };
      } else {
        const screen = await recordScreen(env, cairoNowParts().date);
        await sendMessage(env, chatId, screen.text, screen.replyMarkup, fetchFn, threadId);
      }
    } else if (/^\/adduser(@\w+)?\b/i.test(text)) {
      if (!isOwner(user)) {
        await sendMessage(env, chatId, 'إضافة المستخدمين صلاحية المالك بس.', undefined, fetchFn, threadId);
        return { handled: true, reason: 'owner-only' };
      }
      // أمر صلاحية قديم التوقيت وصل متأخرًا نفّذ فوق تخفيض أحدث منه
      // (تدريب 23:56 منفذ): قصد المنح يُقاس بوقت كتابته لا وصوله.
      // غياب date أو تشوّهه كان يعفي الأمر من فحص العمر كله فينفّذ
      // منحًا قديمًا فوق تخفيض أحدث (تدريب 03:26 منفذ): غياب دليل
      // الوقت رفض لا إعفاء، كنمط update_id المشوّه.
      const msgDate = Number(update.message?.date);
      if (!Number.isFinite(msgDate) || msgDate <= 0) {
        await sendMessage(env, chatId, 'توقيت أمر إضافة المستخدمين مش واضح فما اتنفذش عشان ما يدهسش قرار صلاحية أحدث — ابعته تاني دلوقتي لو لسه قصدك.', undefined, fetchFn, threadId);
        return { handled: true, reason: 'bad-command-date' };
      }
      const ageSec = Math.floor(Date.now() / 1000) - msgDate;
      if (ageSec > 900 || ageSec < -300) {
        await sendMessage(env, chatId, 'أمر إضافة المستخدمين ده قديم التوقيت فما اتنفذش عشان ما يدهسش قرار صلاحية أحدث — ابعته تاني دلوقتي لو لسه قصدك.', undefined, fetchFn, threadId);
        return { handled: true, reason: 'stale-command' };
      }
      // منح صلاحية أثناء flood-wait معروف يلتزم بلا تأكيد نجاح
      // (مراجعة 10:26): وقوف قبل الكتابة وإعادة الإرسال بعد المهلة.
      const addFlood = await floodWaitActive(env);
      if (addFlood !== 'inactive') {
        if (addFlood === 'unknown') await sendMessage(env, chatId, 'مش قادر أتأكد من حالة البوت في قاعدة البيانات — أمر الإضافة ما اتنفذش، ابعته تاني بعد شوية.', undefined, fetchFn, threadId).catch(() => {}); // حظر مؤكد: لا نداء Telegram أصلًا (مراجعة 20:26)
        return { handled: true, reason: addFlood === 'unknown' ? 'write-failed' : 'rate-limited' };
      }
      const added = await parseAddUser(env, text);
      if (added === 'too-long') {
        await sendMessage(env, chatId, 'الأمر طويل زيادة عن اللازم فما اتنفذش. الصيغة: /adduser رقم_التليجرام الاسم admin', undefined, fetchFn, threadId);
      } else if (added === 'wrong-bot') {
        await sendMessage(env, chatId, 'الأمر ده موجه لبوت تاني (@...) — ما اتنفذش هنا. ابعته من غير لاحقة لو قصدك البوت ده.', undefined, fetchFn, threadId);
      } else if (added === 'leading-zero') {
        await sendMessage(env, chatId, 'الرقم ده بيبدأ بصفر فده شكله رقم موبايل، مش رقم Telegram — رقم Telegram ما بيبدأش بصفر. هات رقم الشخص من حسابه (يبعتهولك أو يبعت /start هنا بعد ما تضيفه برقمه الصح).', undefined, fetchFn, threadId);
      } else if (added === 'phone-intl') {
        await sendMessage(env, chatId, 'الرقم ده شكله رقم موبايل بكود الدولة (20...)، مش رقم Telegram — ما اتنفذش. هات رقم Telegram بتاع الشخص نفسه.', undefined, fetchFn, threadId);
      } else if (added === 'grouped-id') {
        await sendMessage(env, chatId, 'الاسم بيبدأ برقم، فشكل رقم Telegram مكتوب بمجموعات ومسافات — ما اتنفذش عشان ما نمنحش شخصًا غلط. ابعت الرقم كتلة واحدة من غير مسافات.', undefined, fetchFn, threadId);
      } else if (added === 'phone-plus') {
        await sendMessage(env, chatId, 'الرقم ده شكله رقم موبايل بصيغة دولية (+20...)، مش رقم Telegram — ما اتنفذش. هات رقم Telegram بتاع الشخص نفسه.', undefined, fetchFn, threadId);
      } else if (added === 'format-chars') {
        await sendMessage(env, chatId, 'الأمر فيه محارف تنسيق غير مرئية حوالين الدور أو الاسم فما اتنفذش عشان ما يمنحش دور غلط. اكتبه يدويًا من غير نسخ: /adduser رقم_التليجرام الاسم admin', undefined, fetchFn, threadId);
      } else if (added === 'role-ambiguous') {
        await sendMessage(env, chatId, 'الدور مكتوب بصيغة ملتبسة (لوحده أو ملزوق في ترقيم/أقواس) فما اتنفذش عشان ما يمنحش دور أقل من قصدك. الصيغة: /adduser رقم_التليجرام الاسم admin', undefined, fetchFn, threadId);
      } else if (added === 'name-no-letters') {
        await sendMessage(env, chatId, 'الاسم لازم فيه حرف أو رقم على الأقل — الإيموجي/الترقيم لوحده ما ينفعش اسمًا. الصيغة: /adduser رقم_التليجرام الاسم admin', undefined, fetchFn, threadId);
      } else if (added === 'name-too-long') {
        await sendMessage(env, chatId, 'الاسم أطول من 64 حرفًا فما اتنفذش — قصّره لـ64 حرفًا أو أقل وابعت تاني.', undefined, fetchFn, threadId);
      } else if (added === 'owner-exists') {
        await sendMessage(env, chatId, 'الشخص ده مسجل مالك (owner) في قاعدة البيانات — /adduser ما بيغيّرش دور مالك. لو ده مش مقصود راجع صفّه يدويًا الأول.', undefined, fetchFn, threadId);
      } else if (added === 'write-failed') {
        await sendMessage(env, chatId, 'الإضافة ما اتكتبتش في قاعدة البيانات فما اتنفذتش — جرّب تاني، ولو اتكررت راجع حالة D1.', undefined, fetchFn, threadId);
      } else if (added === 'owner-env') {
        await sendMessage(env, chatId, 'ده رقمك إنت كمالك من الإعدادات — إضافتك صفًا في القاعدة هتفضل صلاحية كامنة بعد نقل الملكية، فما اتنفذتش.', undefined, fetchFn, threadId);
      } else if (added === 'bot-self') {
        await sendMessage(env, chatId, 'ده رقم البوت نفسه، مش رقم شخص — ابعت رقم الشخص اللي عاوز تضيفه.', undefined, fetchFn, threadId);
      } else if (added === 'username') {
        await sendMessage(env, chatId, 'اسم المستخدم (@...) ما بيتحولش لرقم Telegram وما ينفعش للإضافة — ابعت الرقم نفسه: الشخص يبعت /start للبوت أو يجيب رقمه من بوت معرفة الرقم، وبعدين /adduser الرقم الاسم admin', undefined, fetchFn, threadId);
      } else if (!added) {
        await sendMessage(
          env,
          chatId,
          'الصيغة: /adduser رقم_التليجرام الاسم admin\n(الدور اختياري: admin أو viewer، والافتراضي viewer)',
          undefined,
          fetchFn,
          threadId,
        );
      } else {
        const screen = await usersScreen(env, 0, added.telegramId);
        await sendMessage(
          env,
          chatId,
          `اتضاف ${safeName(scrubSecrets(env, added.name))} بدور ${ROLE_AR[added.role]} ✅${added.stillDisabled ? ' (لسه معطّل — فعّله من شاشته لو قصدك)' : ''}${added.stillNoView ? ' (المشاهدة لسه مقفولة — فعّلها من شاشته لو قصدك)' : ''}${added.stillNoEdit ? ' (التسجيل لسه مقفول — فعّله من شاشته لو قصدك)' : ''}${added.genBumpFailed ? ' (إبطال أزرار الشاشات القديمة فشل — ما تستخدمش أزرار قديمة)' : ''}\n⚠️ لازم يبعت /start للبوت الأول، وإلا التذكيرات مش هتوصله.\n\n${screen.text}`,
          screen.replyMarkup,
          fetchFn,
          threadId,
        );
      }
    } else if (/^\/users(@\w+)?\s*$/i.test(text)) {
      if (!isOwner(user)) {
        await sendMessage(env, chatId, 'إدارة المستخدمين صلاحية المالك بس.', undefined, fetchFn, threadId);
      } else {
        const screen = await usersScreen(env);
        await sendMessage(env, chatId, screen.text, screen.replyMarkup, fetchFn, threadId);
      }
    } else if (/^\/(board|today|users)(@\w+)?\s+\S/i.test(text)) {
      // أمر معروف بوسائط زائدة كان يبتلع في القائمة العامة (مراجعة 01:56)
      await sendMessage(env, chatId, 'الأمر ده من غير وسائط — ابعته لوحده.', mainMenu(env, user), fetchFn, threadId);
    } else if (/^／/.test(text) || /^\/(start|menu|board|today|users|adduser)(@\w+)?[.!؟?،,؛;:]\s*$/i.test(text)
      || /\/(start|menu|board|today|users|adduser)\b/i.test(text)) {
      // أمر منسوخ بصيغة شبه أمر (شرطة كاملة العرض/نقطة أخيرة/مضمّن في
      // جملة) كان يقع في القائمة العامة فيظن المالك إنه اتنفذ (تدريب
      // 08:26 منفذ): لا تنفيذ لمضمّن أبدًا، ورد صريح بسبب عدم التنفيذ.
      await sendMessage(env, chatId, 'النص ده شكله أمر لكنه ما اتنفذش — الأوامر لازم تتبعت لوحدها بصيغتها بالظبط (زي /today أو /adduser ...) من غير نسخ جوه جملة أو علامات ترقيم بعدها.', mainMenu(env, user), fetchFn, threadId);
    } else if (/^\/\S/.test(text)) { // /تسجيل و/123 سقطا للقائمة بلا «ما اتنفذش» (مراجعة 05:56)
      // أمر مجهول رجع القائمة العامة بلا قول إنه ما اتنفذش (مراجعة
      // 18:26 منفذة): تنبيه صريح قبل القائمة.
      await sendMessage(env, chatId, 'الأمر ده غير معروف وما اتنفذش — الأوامر المعروفة في القائمة تحت.', mainMenu(env, user), fetchFn, threadId);
    } else {
      // نص حر شبه إعلان حضور («أنا صليت الفجر النهاردة») رجع القائمة بلا
      // «ما اتسجلش» فقرأها المستخدم إقرارًا ضمنيًا (تدريب 03:26 منفذ).
      await sendMessage(env, chatId, menuText(env, user, 'النص ده ما اتسجلش وما اتنفذش — التسجيل من أزرار القائمة تحت:'), mainMenu(env, user), fetchFn, threadId);
    }
    return { handled: true, action: 'message' };
  } catch (err) {
    // فك حجز التحديث عند خطأ قبل أي أثر ملتزم: إعادة تسليم Telegram
    // تعيد المحاولة بدل ضياع الأمر صامتًا (توازن قاعدة 45 مع مهمة ضياع
    // التحديث)؛ بعد أثر ملتزم الحجز يفضل فلا يُعاد تنفيذ أمر قديم فوق
    // تصحيح أحدث (مراجعة 04:26).
    if (claimedUpdateId !== null && !committedEffect) {
      await releaseUpdateClaim(env, claimedUpdateId, claimedSeenAt, claimedToken);
    }
    console.error('bot handleUpdate error:', err);
    if (callback && callbackAnswered && err?.errorCode !== 429) { // إرسال ثانٍ بعد 429 يفاقم الحظر (مراجعة 21:26)
      // نجاح ملتزم ثم فشل رسم الشاشة كان يبعت «جرّب تاني» فيدعو لإعادة
      // كتابة فوق نجاح (مراجعة 07:56): الرسالة تفرّق بين الأثر والعرض.
      // committedEffect يشمل رمي كتابة وحجز جيل قبل العملية نفسها
      // (مراجعة 20:56 منفذة): ادعاء «اتنفذت» كذب في الحالتين، فالصيغة
      // الغامضة زي مسار النص: راجع الحالة قبل إعادة الضغط.
      await sendMessage(env, chatId, committedEffect
        ? '⚠️ حصل خطأ بعد ما العملية بدأت تتنفذ — ممكن تكون اتنفذت فعلًا. راجع الحالة من القائمة قبل ما تعيد الضغط.'
        : 'حصل خطأ، جرّب تاني.', undefined, fetchFn, threadId).catch(() => {});
    } else if (callback && !callbackAnswered && err?.errorCode !== 429) { // إجابة ثانية بعد 429/إجابة مرسلة تفاقم الحظر (مراجعة 06:26)
      await answerCallback('حصل خطأ، جرّب تاني.');
    } else {
      // خطأ أمر نصي كان يُبتلع بلا أي رد (تدريب 17:14): رسالة صريحة،
      // والغامض الملتزم يقول ما تعيدش الأمر بنفس الصيغة قبل المراجعة.
      // رسالة خطأ ثانية أثناء flood-wait تفاقم الحظر (مراجعة 18:26):
      // 429 نفسه إشارة الوقوف، والمهلة اتحفظت مركزيًا في tg().
      if (err?.errorCode !== 429) {
        await sendMessage(env, chatId, committedEffect
          ? '⚠️ حصل خطأ بعد ما العملية بدأت تتنفذ — ممكن تكون اتنفذت فعلًا. راجع الحالة من القائمة قبل ما تعيد الأمر.'
          : 'حصل خطأ، جرّب تاني.', undefined, fetchFn, threadId).catch(() => {});
      }
    }
    return { handled: false, committed: committedEffect, reason: 'error', error: String(err?.message ?? err) };
  }
}
