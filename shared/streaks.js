// حساب السلاسل (streaks) — منطق نقي بلا أي اعتماد على قاعدة بيانات أو شبكة،
// عشان يشتغل زي ما هو في الموقع وفي الـ Worker ويتختبر بـ node:test.
//
// قواعد الحساب:
// - حاضر (✓ / present): السلسلة تزيد 1.
// - غائب (# / absent): السلسلة تتصفّر، وأي «مؤقت» قبلها بيتلغي.
// - ؟ / فجوة (missing أو مفيش تسجيل لليوم): تتحسب ✓ مؤقتًا — السلسلة تزيد 1
//   لكن النتيجة تتعلم provisional لحد ما المالك يسجّل اليوم فعلًا، لأن اليوم
//   ده لو طلع غياب الرقم الحقيقي هيبقى أقل. الغياب اللي بعده بيصفّر ويلغي المؤقت.
// - لسه جاي (future / upcoming): يوم لسه ما جاش، لا يزيد ولا ينقص ولا يعلّم مؤقت.

export const STATUS = Object.freeze({
  PRESENT: 'present',
  ABSENT: 'absent',
  MISSING: 'missing',
  FUTURE: 'future',
});

const STATUS_ALIASES = new Map([
  ['present', STATUS.PRESENT],
  ['حاضر', STATUS.PRESENT],
  ['حاضرة', STATUS.PRESENT], // مؤنث كارما سقط ناقصًا فضخّم السلسلة (تدريب 14:56)
  ['حضور', STATUS.PRESENT], ['حاضرا', STATUS.PRESENT], ['حضورا', STATUS.PRESENT], // تنوين بعد تجريده ينتج هذه الصيغة فلا بد في القائمة (مراجعة 09:26)
  ['حضر', STATUS.PRESENT], ['حضرت', STATUS.PRESENT], ['حضرتا', STATUS.PRESENT], // مثنى منوّن بعد التجريد سقط مجهولًا (مراجعة 11:56) // أفعال لا أسماء فقط (تدريب 08:26)
  ['✓', STATUS.PRESENT],
  ['✔', STATUS.PRESENT],
  ['☑', STATUS.PRESENT], // ☑/❎ نظائر ✅/❌ سقطتا مجهولتين (مراجعة 10:26)
  ['✅', STATUS.PRESENT], // إيموجي لوحة مفاتيح الهاتف أطبيع صيغة يدوية (تدريب 00:26)
  ['absent', STATUS.ABSENT],
  ['غائب', STATUS.ABSENT],
  ['غايب', STATUS.ABSENT], // إملاء مصري بلا همزة سقط ناقصًا فضخّم السلسلة (تدريب 12:26)
  ['غائبة', STATUS.ABSENT],
  ['غايبة', STATUS.ABSENT],
  ['غياب', STATUS.ABSENT], ['غائبا', STATUS.ABSENT], ['غايبا', STATUS.ABSENT], ['غيابا', STATUS.ABSENT], // كحاضرا (مراجعة 09:26)
  ['غاب', STATUS.ABSENT], ['غابت', STATUS.ABSENT], ['متغيب', STATUS.ABSENT], ['متغيبة', STATUS.ABSENT],
  // نفي صريح «غير حاضر» سقط مجهولًا فكمّلت السلسلة فوق غياب أكيد (تدريب 08:26)
  ['غير حاضر', STATUS.ABSENT], ['غير حاضرة', STATUS.ABSENT], ['مش حاضر', STATUS.ABSENT],
  ['مش حاضرة', STATUS.ABSENT], ['لم يحضر', STATUS.ABSENT], ['لم تحضر', STATUS.ABSENT],
  ['ما حضر', STATUS.ABSENT], ['ما حضرش', STATUS.ABSENT], ['ما حضرتش', STATUS.ABSENT],
  ['محضرش', STATUS.ABSENT], ['محضرتش', STATUS.ABSENT], ['غير حاضرا', STATUS.ABSENT], // ملزوقة بلا مسافة وتنوين بعد تجريده (مراجعة 08:56)
  ['غيرحاضر', STATUS.ABSENT], ['غيرحاضرة', STATUS.ABSENT], ['غيرحاضرا', STATUS.ABSENT], ['مشحاضر', STATUS.ABSENT], ['مشحاضرة', STATUS.ABSENT], ['لميحضر', STATUS.ABSENT], // نفي ملزوق بلا مسافة كمحضرش (مراجعة 10:26)
  ['موجود', STATUS.PRESENT], ['موجودة', STATUS.PRESENT], ['موجودا', STATUS.PRESENT], ['مش موجود', STATUS.ABSENT], ['مش موجودة', STATUS.ABSENT], ['مش موجودا', STATUS.ABSENT], ['غير موجود', STATUS.ABSENT], ['غير موجودة', STATUS.ABSENT], ['غير موجودا', STATUS.ABSENT], ['غيرموجود', STATUS.ABSENT], ['غيرموجودة', STATUS.ABSENT], ['غيرموجودا', STATUS.ABSENT], ['مشموجود', STATUS.ABSENT], ['مشموجودة', STATUS.ABSENT], ['مشموجودا', STATUS.ABSENT], ['ليس حاضر', STATUS.ABSENT], ['ليست حاضرة', STATUS.ABSENT], ['ليس موجود', STATUS.ABSENT], ['ليست موجودة', STATUS.ABSENT], // نفي موجود بكل أدواته سقط مجهولًا وانقلب حاضرًا (تدريب+مراجعة 13:56)
  ['مش حاضرا', STATUS.ABSENT], ['مشحاضرا', STATUS.ABSENT], ['متغيبا', STATUS.ABSENT], ['لم يحضرا', STATUS.ABSENT], ['لم تحضرا', STATUS.ABSENT], ['ما حضرا', STATUS.ABSENT], ['لميحضرا', STATUS.ABSENT], ['غابتا', STATUS.ABSENT], // تنوين مركّب/مثنى بعد التجريد سقط مجهولًا فانقلب حاضرًا في الكل حاضر (مراجعة 11:56)
  ['#', STATUS.ABSENT],
  ['✗', STATUS.ABSENT],
  ['✕', STATUS.ABSENT],
  ['✖', STATUS.ABSENT], // بعد تجريد FE0F يبقى U+2716 وحده (تدريب 13:56)
  ['✘', STATUS.ABSENT],
  ['❌', STATUS.ABSENT], // كـ✅ (تدريب 00:26)
  ['❎', STATUS.ABSENT], // كـ☑ (مراجعة 10:26)
  ['missing', STATUS.MISSING],
  ['ناقص', STATUS.MISSING],
  ['ناقصة', STATUS.MISSING], // مؤنث كارما كحاضرة/غائبة سقط مجهولًا فنقصت السلسلة (مراجعة 12:26)
  ['؟', STATUS.MISSING], ['؟؟', STATUS.MISSING],
  ['?', STATUS.MISSING], ['??', STATUS.MISSING],
  ['future', STATUS.FUTURE],
  ['upcoming', STATUS.FUTURE],
  ['لسه جاي', STATUS.FUTURE], ['لسه جاية', STATUS.FUTURE], // مؤنث لسه جاي (مراجعة 12:26)
  ['حاضرون', STATUS.PRESENT], ['حاضرين', STATUS.PRESENT], ['حاضرات', STATUS.PRESENT], ['موجودون', STATUS.PRESENT], ['موجودين', STATUS.PRESENT], ['موجودات', STATUS.PRESENT], ['حضروا', STATUS.PRESENT], ['حاضران', STATUS.PRESENT], ['حاضرتان', STATUS.PRESENT], ['حاضرتين', STATUS.PRESENT], ['موجودان', STATUS.PRESENT], ['موجودتان', STATUS.PRESENT], ['موجودتين', STATUS.PRESENT], // مثنى مؤنث/مذكر سقط مجهولًا (مراجعة 14:56)
  // جمع الحالة سقط مجهولًا فانقلب «غائبون» حاضرًا بلا تأكيد (مراجعة 14:26)
  ['غائبون', STATUS.ABSENT], ['غائبين', STATUS.ABSENT], ['غائبات', STATUS.ABSENT], ['غايبون', STATUS.ABSENT], ['غايبين', STATUS.ABSENT], ['غايبات', STATUS.ABSENT], ['متغيبون', STATUS.ABSENT], ['متغيبين', STATUS.ABSENT], ['متغيبات', STATUS.ABSENT], ['غابوا', STATUS.ABSENT], ['غير حاضرون', STATUS.ABSENT], ['غير حاضرين', STATUS.ABSENT], ['غير حاضرات', STATUS.ABSENT], ['مش حاضرون', STATUS.ABSENT], ['مش حاضرين', STATUS.ABSENT], ['مش حاضرات', STATUS.ABSENT], ['مش موجودون', STATUS.ABSENT], ['مش موجودين', STATUS.ABSENT], ['مش موجودات', STATUS.ABSENT], ['غير موجودون', STATUS.ABSENT], ['غير موجودين', STATUS.ABSENT], ['غير موجودات', STATUS.ABSENT], ['غائبان', STATUS.ABSENT], ['غائبتان', STATUS.ABSENT], ['غائبتين', STATUS.ABSENT], ['متغيبان', STATUS.ABSENT], ['متغيبتان', STATUS.ABSENT], ['متغيبتين', STATUS.ABSENT], ['لم يحضروا', STATUS.ABSENT], ['لم يحضرن', STATUS.ABSENT], ['ما حضروش', STATUS.ABSENT], ['ما حضرنش', STATUS.ABSENT], ['محضروش', STATUS.ABSENT], ['محضرنش', STATUS.ABSENT], // مثنى مؤنث ونفي جمع انقلبا حاضرًا في الكل حاضر (مراجعة 14:56)
  ['ناقصا', STATUS.MISSING], ['ناقصون', STATUS.MISSING], ['ناقصين', STATUS.MISSING], ['ناقصات', STATUS.MISSING], ['ناقصان', STATUS.MISSING], ['ناقصتان', STATUS.MISSING], ['ناقصتين', STATUS.MISSING], ['لسه جايين', STATUS.FUTURE], ['لسه جايتان', STATUS.FUTURE], ['لسه جايتين', STATUS.FUTURE], // تنوين ناقصًا سقط مجهولًا فنقصت السلسلة (مراجعة 15:56)
  ['جه', STATUS.PRESENT], ['جت', STATUS.PRESENT], ['جاء', STATUS.PRESENT], ['جاءت', STATUS.PRESENT], // دارجة المجيء سقطت مجهولة فلا سلسلة ولا اكتمال (تدريب 16:56)
  ['مجاش', STATUS.ABSENT], ['ماجاش', STATUS.ABSENT], ['ما جاش', STATUS.ABSENT], ['لسه مجاش', STATUS.ABSENT], ['لسه ماجاش', STATUS.ABSENT], /* ماجاش بمد الألف سقطت مجهولة (مراجعة 02:26) */ ['لسه ما جاش', STATUS.ABSENT], ['مجاتش', STATUS.ABSENT], ['ما جاتش', STATUS.ABSENT], ['لسه مجاتش', STATUS.ABSENT], ['لسه ما جاتش', STATUS.ABSENT],
  ['حاضره', STATUS.PRESENT], ['موجوده', STATUS.PRESENT], ['غائبه', STATUS.ABSENT], ['غايبه', STATUS.ABSENT], ['متغيبه', STATUS.ABSENT], ['غير حاضره', STATUS.ABSENT], ['مش حاضره', STATUS.ABSENT], ['مش موجوده', STATUS.ABSENT], ['غير موجوده', STATUS.ABSENT], ['ليست حاضره', STATUS.ABSENT], ['ليست موجوده', STATUS.ABSENT], ['غيرحاضره', STATUS.ABSENT], ['مشحاضره', STATUS.ABSENT], ['غيرموجوده', STATUS.ABSENT], ['مشموجوده', STATUS.ABSENT], ['ناقصه', STATUS.MISSING], ['لسه جايه', STATUS.FUTURE], // هاء بدل تاء مربوطة إملاء مصري شائع سقط مجهولًا (مراجعة 16:56)
  ['حاضر ✅', STATUS.PRESENT], ['حاضرة ✅', STATUS.PRESENT], ['present ✅', STATUS.PRESENT], // مركّب اسم+إيموجي من استيراد جدول سقط مجهولًا (تدريب 06:26)
  ['غائب ❌', STATUS.ABSENT], ['غائبة ❌', STATUS.ABSENT], ['absent ❌', STATUS.ABSENT],
  ['🟢', STATUS.PRESENT], ['🟩', STATUS.PRESENT], ['🔴', STATUS.ABSENT], ['🟥', STATUS.ABSENT], // دوائر/مربعات ملوّنة من استيراد جدول سقطت مجهولة فلا تصفير ولا احتساب (تدريب 17:26)
  ['👍', STATUS.PRESENT], ['👎', STATUS.ABSENT], ['🟡', STATUS.MISSING], ['🟨', STATUS.MISSING], ['☐', STATUS.MISSING], ['☒', STATUS.ABSENT], // ☒/☐ مركّبًا سقطا هنا وعرفتهما الويب/SQL (مراجعة 22:26) // إبهام الهاتف وأصفر الناقص سقطا مجهولين فلا تصفير ولا تشخيص سليم (تدريب+مراجعة 17:56)
  ['yes', STATUS.PRESENT], ['no', STATUS.ABSENT], ['true', STATUS.PRESENT], ['false', STATUS.ABSENT], ['1', STATUS.PRESENT], ['0', STATUS.ABSENT], ['١', STATUS.PRESENT], ['٠', STATUS.ABSENT], ['۱', STATUS.PRESENT], ['۰', STATUS.ABSENT], // فارسية ۱/۰ مجهولة رغم عربية ١/٠ (مراجعة 23:56) // بوليان جدول بيانات سقط مجهولًا فالتذكير يرنّ فوق يوم مسجل (تدريب 17:56)
  ['متواجد', STATUS.PRESENT], ['متواجدة', STATUS.PRESENT], ['حضر الفجر', STATUS.PRESENT], ['حضرنا', STATUS.PRESENT], ['حضرن', STATUS.PRESENT], ['صلينا الفجر', STATUS.PRESENT], ['صلينا', STATUS.PRESENT], ['صليت', STATUS.PRESENT], ['قمت', STATUS.PRESENT], ['صحيت', STATUS.PRESENT], ['فاتني', STATUS.ABSENT], ['نمت', STATUS.ABSENT], ['ما صحيتش', STATUS.ABSENT], ['مصحيتش', STATUS.ABSENT], ['ما قمتش', STATUS.ABSENT], ['مقمتش', STATUS.ABSENT], /* صلينا وحدها SQL تعرفها وJS لا، ومتكلم مفرد غائب كله (مراجعة 02:56) */ ['غبنا', STATUS.ABSENT], ['تأخر', STATUS.ABSENT], ['تأخرت', STATUS.ABSENT], ['y', STATUS.PRESENT], ['on', STATUS.PRESENT], ['+1', STATUS.PRESENT], // مرادفات حضور واضحة سقطت مجهولة فلا سلسلة ولا اكتمال (مراجعة 18:26)
  ['مش غايب', STATUS.PRESENT], ['مش غائب', STATUS.PRESENT], ['مش غايبة', STATUS.PRESENT], ['مش غائبة', STATUS.PRESENT], ['ما غابش', STATUS.PRESENT], ['غير غائب', STATUS.PRESENT], ['غير غائبة', STATUS.PRESENT], // نفي الغياب وجه مقابل لنفي الحاضر سقط مجهولًا فالتذكير رنّ فوق يوم مسجل (تدريب 18:26)
  ['ما حضرش الفجر', STATUS.ABSENT], ['ليس حاضرا', STATUS.ABSENT], ['مو حاضر', STATUS.ABSENT], ['n', STATUS.ABSENT], ['off', STATUS.ABSENT], // غياب مجهول ينقلب حاضرًا مؤقتًا ويضخّم السلسلة (مراجعة 18:26)
  ['غير غايب', STATUS.PRESENT], ['غير غايبة', STATUS.PRESENT], ['مش متغيب', STATUS.PRESENT], ['مش متغيبة', STATUS.PRESENT], ['ما غابتش', STATUS.PRESENT], ['متواجدون', STATUS.PRESENT], ['حاضر الفجر', STATUS.PRESENT], // عائلة نفي الغياب ناقصة الإملاء المصري والمؤنث والجمع (مراجعة 18:56)
  ['مش متواجد', STATUS.ABSENT], ['غير متواجدة', STATUS.ABSENT], ['غائب الفجر', STATUS.ABSENT], ['فاته الفجر', STATUS.ABSENT], ['نام عن الفجر', STATUS.ABSENT], ['راحت عليه', STATUS.ABSENT], // غياب دارج سببي لا يصفّر السلسلة (تدريب 18:56)
  ['متواجده', STATUS.PRESENT], ['متواجدات', STATUS.PRESENT], ['متواجدين', STATUS.PRESENT], ['متواجدان', STATUS.PRESENT], ['حضرت الفجر', STATUS.PRESENT], ['حاضرة الفجر', STATUS.PRESENT], ['حضروا الفجر', STATUS.PRESENT], ['ليس غائب', STATUS.PRESENT], ['ليست غائبة', STATUS.PRESENT], ['مش غايبين', STATUS.PRESENT], ['غير غائبين', STATUS.PRESENT], ['ما غابوش', STATUS.PRESENT], ['لم يغب', STATUS.PRESENT], ['لم يغيبوا', STATUS.PRESENT], ['ما غاب', STATUS.PRESENT], // متواجد مؤنث/جمع ومركّب فجر مؤنث ونفي غياب فصيح سقطت مجهولة (مراجعة 19:26)
  ['غير متواجد', STATUS.ABSENT], ['مش متواجدة', STATUS.ABSENT], ['مش متواجده', STATUS.ABSENT], ['فاتها الفجر', STATUS.ABSENT], ['نامت عن الفجر', STATUS.ABSENT], ['راحت عليها', STATUS.ABSENT], ['غائبة الفجر', STATUS.ABSENT], ['غايبة الفجر', STATUS.ABSENT], ['ما حضرتش الفجر', STATUS.ABSENT], ['مش حاضرة الفجر', STATUS.ABSENT], ['غير حاضرة الفجر', STATUS.ABSENT], ['فاتهم الفجر', STATUS.ABSENT], ['ناموا عن الفجر', STATUS.ABSENT], ['راحت عليهم', STATUS.ABSENT], // غياب سببي مؤنث/جمع لكارما سقط مجهولًا فلا تصفير (مراجعة 19:26)
  ['غير مسجل', STATUS.MISSING], ['لم يسجل', STATUS.MISSING], ['⏳', STATUS.MISSING], ['جاي', STATUS.FUTURE], ['جاية', STATUS.FUTURE], ['جايه', STATUS.FUTURE], // ناقص/لسه جاي بصيغ مختصرة سقطا مجهولين (مراجعة 18:26)
  ['متواجدتان', STATUS.PRESENT], ['متواجدتين', STATUS.PRESENT], ['متواجدا', STATUS.PRESENT], ['حضرن الفجر', STATUS.PRESENT], ['حاضرات الفجر', STATUS.PRESENT], ['لم تغب', STATUS.PRESENT], ['ما غابت', STATUS.PRESENT], ['مش غائبات', STATUS.PRESENT], ['متواجد الفجر', STATUS.PRESENT], // مثنى متواجد ومركّب فجر جمع مؤنث ونفي غياب مؤنث سقطت مجهولة (مراجعة 19:56)
  ['مش متواجدون', STATUS.ABSENT], ['غير متواجدات', STATUS.ABSENT], ['غائبون الفجر', STATUS.ABSENT], ['غائبات الفجر', STATUS.ABSENT], ['فاتهن الفجر', STATUS.ABSENT], ['نامن عن الفجر', STATUS.ABSENT], ['راحت عليهن', STATUS.ABSENT], ['مش حاضر الفجر', STATUS.ABSENT], ['غير حاضر الفجر', STATUS.ABSENT], // غياب سببي جمع مؤنث ونفي متواجد جمع سقط مجهولًا فلا تصفير (مراجعة 19:56)
  ['غير مسجلة', STATUS.MISSING], ['لم تسجل', STATUS.MISSING], // مؤنث غير مسجل سقط مجهولًا (مراجعة 19:56)
  ['صلى', STATUS.PRESENT], ['صلت', STATUS.PRESENT], ['صلوا', STATUS.PRESENT], ['صلى الفجر', STATUS.PRESENT], ['صلت الفجر', STATUS.PRESENT], ['ما صلاش', STATUS.ABSENT], ['مصلاش', STATUS.ABSENT], ['ما صلتش', STATUS.ABSENT], ['مصلتش', STATUS.ABSENT], ['☒', STATUS.ABSENT], ['☐', STATUS.MISSING], ['p', STATUS.PRESENT], ['a', STATUS.ABSENT], ['attended', STATUS.PRESENT], ['prayed', STATUS.PRESENT], ['missed', STATUS.ABSENT], ['overslept', STATUS.ABSENT], // مفردات صلاة/جداول حضور طبيعية سقطت مجهولة فانقلب «ما صلاش» حاضرًا بلا تأكيد (مراجعة 20:26)
  ['صلى جماعة', STATUS.PRESENT], ['صلت جماعة', STATUS.PRESENT], ['حضر الصلاة', STATUS.PRESENT], ['أدى الفجر', STATUS.PRESENT], ['أدت الفجر', STATUS.PRESENT], ['صلاها', STATUS.PRESENT], ['مصلي', STATUS.PRESENT], ['مصلية', STATUS.PRESENT], // صيغ حضور طبيعية سقطت مجهولة (مراجعة 21:26)
  ['ما قامش', STATUS.ABSENT], ['ما قامتش', STATUS.ABSENT], ['تأخر عن الفجر', STATUS.ABSENT], ['تأخرت عن الفجر', STATUS.ABSENT], // «ما قامش» غياب دارج انقلب حاضرًا مؤقتًا (مراجعة 21:26)
  ['صلوا جماعة', STATUS.PRESENT], ['صلوا الفجر', STATUS.PRESENT], ['حضروا الصلاة', STATUS.PRESENT], ['أدوا الفجر', STATUS.PRESENT], ['صلوها', STATUS.PRESENT], ['مصليين', STATUS.PRESENT], ['مصليات', STATUS.PRESENT], ['قام للفجر', STATUS.PRESENT], ['قامت للفجر', STATUS.PRESENT], ['صلى في المسجد', STATUS.PRESENT], ['صلت في المسجد', STATUS.PRESENT], ['صلى الفجر جماعة', STATUS.PRESENT], ['حضر صلاة الفجر', STATUS.PRESENT], ['حضرت صلاة الفجر', STATUS.PRESENT], // جمع صلاة/لاحقة الفجر سقطا مجهولين فلا اكتمال (تدريب+مراجعة 21:56)
  ['ما صلوش', STATUS.ABSENT], ['مصلوش', STATUS.ABSENT], ['ما قاموش', STATUS.ABSENT], ['تأخروا عن الفجر', STATUS.ABSENT], ['نايم', STATUS.ABSENT], ['نايمة', STATUS.ABSENT], ['ما صلاش الفجر', STATUS.ABSENT], ['مصلاش الفجر', STATUS.ABSENT], ['ما صلتش الفجر', STATUS.ABSENT], ['مصلتش الفجر', STATUS.ABSENT], ['ما صلوش الفجر', STATUS.ABSENT], ['ما قامش للفجر', STATUS.ABSENT], // غياب جمع/لاحقة الفجر انقلب حاضرًا مؤقتًا بلا تأكيد (تدريب+مراجعة 21:56)
  ['نام', STATUS.ABSENT], ['نامت', STATUS.ABSENT], ['فاته', STATUS.ABSENT], ['فاتها', STATUS.ABSENT], ['أدى', STATUS.PRESENT], ['أدت', STATUS.PRESENT], ['قمنا', STATUS.PRESENT], ['صحينا', STATUS.PRESENT], ['قام', STATUS.PRESENT], ['قامت', STATUS.PRESENT], ['قاموا', STATUS.PRESENT], ['صحي', STATUS.PRESENT], ['جيت', STATUS.PRESENT], ['غبت', STATUS.ABSENT], ['نمنا', STATUS.ABSENT], ['فاتتني', STATUS.ABSENT], ['راحت عليا', STATUS.ABSENT], ['ما صليناش', STATUS.ABSENT], ['مصليناش', STATUS.ABSENT], ['ما حضرناش', STATUS.ABSENT], ['محضرناش', STATUS.ABSENT], ['ما جيتش', STATUS.ABSENT], ['مجيتش', STATUS.ABSENT], // تصريف متكلم/جمع مجاور لصلينا سقط مجهولًا (مراجعة 03:26)
 ['لسه ما حضرش', STATUS.ABSENT], ['لسه محضرش', STATUS.ABSENT], ['لسه ما حضرتش', STATUS.ABSENT], ['لسه محضرتش', STATUS.ABSENT], // تجريد «عن صلاة الفجر» دمّر نام/فاته/أدى فانقلب الغياب حاضرًا، ولسه محضرش سقطت (مراجعة 01:56)
  ['أدرك', STATUS.PRESENT], ['أدركت', STATUS.PRESENT], ['لحق', STATUS.PRESENT], ['أدرك الفجر', STATUS.PRESENT], ['أدركت الفجر', STATUS.PRESENT], ['لحق الفجر', STATUS.PRESENT], ['صلى معانا', STATUS.PRESENT], ['حضر معانا', STATUS.PRESENT], ['قام صلى', STATUS.PRESENT], ['here', STATUS.PRESENT], ['checked in', STATUS.PRESENT], ['present at fajr', STATUS.PRESENT], ['attended fajr', STATUS.PRESENT], ['لم يأت', STATUS.ABSENT], ['لم تأت', STATUS.ABSENT], ['ما لحقش', STATUS.ABSENT], ['ما لحقش الفجر', STATUS.ABSENT], ['غاب عنا', STATUS.ABSENT], ['no-show', STATUS.ABSENT], ['noshow', STATUS.ABSENT], ['missed fajr', STATUS.ABSENT], ['راح المسجد', STATUS.PRESENT], ['راحت المسجد', STATUS.PRESENT], ['نزل المسجد', STATUS.PRESENT], ['نزلت المسجد', STATUS.PRESENT], ['أدرك الجماعة', STATUS.PRESENT], ['أدركت الجماعة', STATUS.PRESENT], ['ما راحش', STATUS.ABSENT], ['ماراحش', STATUS.ABSENT], ['ما راحتش', STATUS.ABSENT], ['مراحتش', STATUS.ABSENT], ['فاتته الجماعة', STATUS.ABSENT], ['فاتتها الجماعة', STATUS.ABSENT], // راح/ما راحش المسجد مجهولة (مراجعة 10:26)
]);

/**
 * يحوّل أي صيغة حالة للصيغة الموحدة، ويرجع null لو القيمة فاضية/غير معروفة.
 * الفاضي هنا معناه «فجوة» (مفيش تسجيل) وبيتعامل معاه الحساب كـ ؟ مؤقت.
 */
export function normalizeStatus(value) {
  // نصوص فقط: قيمة ملفوفة (['present']) كانت تعدّي كحالة صريحة (مراجعة 14:26)
  if (typeof value !== 'string') return null;
  // كاملة العرض ｐｒｅｓｅｎｔ سقطت مجهولة (مراجعة 00:26): NFKC أولًا
  const key = value.normalize('NFKC').toLowerCase().replace(/[\u0640\u064B-\u065F\u0670\u061D\u034F\p{Cf}\uFE0E\uFE0F\u20E3\u{1F3FB}-\u{1F3FF}]/gu, '').replace(/[،,؛;:]/g, ' ').replace(/\s-\s/g, ' ') /* فواصل ؛ : وشرطة محاطة ببياض كسرت «غائب؛ أكيد» (مراجعة 03:56) */.replace(/\s+/g, ' ').trim() /* فاصلة داخلية «غائب، أكيد» كسرت التجريد (مراجعة 01:56) */ // طي بياض داخلي: «لسه  جاي»/تاب سقطت مجهولة (تدريب 02:56) // قصّ بعد التجريد: علامة+مسافة+حالة اختلفت JS عن SQL (تدريب 14:26) // +محارف عرض صفرية: ✔️/غائب+ZWNJ سقطا ناقصًا (تدريب 13:56); // تشكيل/تطويل «غَائِب» سقط ناقصًا واتقلب حاضرًا بلا تأكيد (تدريب 05:56)
  // ترقيم طرفي ملصق من إدخال يدوي/استيراد («غائب.»/«حاضر!») قلب غيابًا
  // حقيقيًا مجهولًا مضخّمًا (تدريب 06:26): يُجرَّد الطرفان كـSQL توأمه.
  if (STATUS_ALIASES.has(key)) return STATUS_ALIASES.get(key); // ؟/? alias نفسه لا يُجرَّد
  // علامة شك ملزوقة بالحالة («حاضر؟»/«غائب...») قُرئت يقينًا فصفّرت
  // سلسلة/أعلنت اكتمالًا (تدريب 22:26): الشك مجهول لا حالة مؤكدة.
  if (/[؟?…]|\.{2,}/.test(key)) return null;
  // عدد موقّع ملزوق («-1»/«-0») جُرّدت شرطته كترقيم فانقلب حاضرًا/غائبًا
  // (مراجعة 23:56): الموقّع مجهول ما عدا +1 alias، و«- غائب» قائمة تبقى.
  if (/^[-+][0-9٠-٩۰-۹]$/.test(key) && key !== '+1') return null;
  // موقّع مغلَّف/منقّط («(-1)»/«-1.») قصّ الترقيم البادئ أكل شرطته فانقلب
  // حاضرًا (مراجعة 00:56): فحصه بعد فك الأقواس وقص الذيل فقط، قبل bare.
  const signedProbe = key.replace(/[()[\]{}<>«»\x22\x27*_~`]/g, '').replace(/[\s.!؟?،,؛;:…\-•]+$/gu, '');
  if (/^[-+][0-9٠-٩۰-۹]$/.test(signedProbe) && signedProbe !== '+1') return null;
  const bare = key.replace(/[()[\]{}<>«»\x22\x27*_~`]/g, '').replace(/^[\s.!؟?،,؛;:…\-•]+|[\s.!؟?،,؛;:…\-•]+$/gu, ''); // تغليف Markdown/قائمة (**حاضر**/- غائب) سقط مجهولًا (مراجعة 19:26) // حالة مقوّسة/مقتبسة (غائب)/«حاضر»/(حاضر) ✅ مجهولة (تدريب 10:26): الأقواس تُحذف كليًا كSQL
  if (!bare) return null;
  const direct = STATUS_ALIASES.get(bare);
  if (direct) return direct;
  // «نام بدري» ملتبسة (نام مبكرًا فغالبًا قام) حسمها تجريد بدري/متأخر
  // غيابًا يقينًا يصفّر السلسلة، و«صحي/قام متأخر» حضورًا (مراجعة 09:56):
  // أفعال النوم/الصحيان مع ظرف الوقت مجهولة لا يقين.
  if (/^(نام|نايم|نامت|نايمة|نمت|نمنا|صحي|صحيت|صحينا|قام|قامت|قاموا|قمنا|قمت) (بدري|متأخر)$/.test(bare)) return null;
  // مركّب كلمة+رمز بكل الإملاءات («غايب ❌»/«حضور ✅»/«حاضر✓»/«✅ حاضر»)
  // سقط مجهولًا فانقلب غياب مصري حاضرًا بلا تسمية (مراجعة 07:26): رمز
  // طرفي واحد يُفكّ ويُشترط تطابق معناه مع الكلمة، والمتعارض مجهول.
  // كلمة مكررة حرفيًا («غائب غائب» لصق يدوي) سقطت مجهولة فلا حماية
  // غياب ولا تصفير سلسلة (تدريب 12:26): التكرار المطابق وحده يُطوى،
  // والمتعارض («حاضر غائب») يبقى مجهولًا.
  // نفي متعدد الكلمات مكرر («غير حاضر غير حاضر») قطع عند أول مسافة
  // فبقي مجهولًا هنا وغائبًا في SQL فخلية عالقة لا تُصحَّح (مراجعة
  // 15:26): نقطة المنتصف لا أول مسافة، والنصفان متطابقان تمامًا.
  // تكرار ثلاثي مطابق («حاضر حاضر حاضر») سقط مجهولًا والمزدوج يُطوى (مراجعة 19:26)
  for (let n = 2; n <= 8; n += 1) { // أي تكرار مطابق حتى 8 كـSQL، لا سقف 3 (تدريب 20:26)
    const unit = (bare.length - (n - 1)) / n;
    if (Number.isInteger(unit) && unit > 0 && Array.from({length:n},(_,i)=>bare.slice(i*(unit+1),i*(unit+1)+unit)).every((x)=>x===bare.slice(0,unit)) && Array.from({length:n-1},(_,i)=>bare[(i+1)*unit+i]===' ').every(Boolean)) {
      // رمز ثلاثي بمسافات («❌ ❌ ❌») أحياه طيّ التكرار رغم سقف
      // الرمزين فاختلف JS عن SQL وعلق CAS (تدريب 09:56): التكرار
      // الرمزي فوق اثنين مجهول، والكلمات حتى 8 كما هي.
      const rep = (n >= 3 && /^[✅✓✔☑🟢🟩👍🟡🟨☐☒❌❎✗✕✖✘#🔴🟥👎]+$/u.test(bare.slice(0, unit))) ? undefined : STATUS_ALIASES.get(bare.slice(0, unit));
      if (rep) return rep;
    }
  }
  for (const [sym, cls] of [['✅', STATUS.PRESENT], ['✓', STATUS.PRESENT], ['✔', STATUS.PRESENT], ['☑', STATUS.PRESENT], ['🟢', STATUS.PRESENT], ['🟩', STATUS.PRESENT], ['👍', STATUS.PRESENT], ['🟡', STATUS.MISSING], ['🟨', STATUS.MISSING], ['☐', STATUS.MISSING], ['☒', STATUS.ABSENT],
    ['❌', STATUS.ABSENT], ['❎', STATUS.ABSENT], ['✗', STATUS.ABSENT], ['✕', STATUS.ABSENT], ['✖', STATUS.ABSENT], ['✘', STATUS.ABSENT], ['#', STATUS.ABSENT], ['🔴', STATUS.ABSENT], ['🟥', STATUS.ABSENT], ['👎', STATUS.ABSENT]]) {
    // رمز مضاعف غير إيموجي («غائب ✗✗»/«✓ حاضر ✓») سقط مجهولًا بينما
    // ❌❌ معروف (مراجعة 12:26): فكّ حتى رمزين طرفيين من نفس الفئة.
    let word = bare; let stripped = 0;
    while (stripped < 2 && word) {
      if (word.startsWith(sym)) word = word.slice(sym.length).trim();
      else if (word.endsWith(sym)) word = word.slice(0, -sym.length).trim();
      else break;
      stripped += 1;
    }
    if (stripped && !word) return cls; // رمز مضاعف وحده ❌❌
    // رمز مختلط بترتيب يبدأ بغير الطرفي («✓ حاضر ✅»/«# غائب ❌») كان
    // يرجع null عند أول رمز فلا يصل للثاني بينما SQL يعرفه (مراجعة
    // 12:56): أكمل باقي الرموز، وسقف رمزين إجمالًا فالثلاثي مجهول
    // كـSQL («❌❌❌»/«حاضر ✅ ✅ ✅» كانا يُقبلان هنا فقط).
    if (stripped && word && STATUS_ALIASES.get(word) === cls
      && stripped + [...word].filter((c) => '✅✓✔☑🟢🟩👍🟡🟨☐☒❌❎✗✕✖✘#🔴🟥👎'.includes(c)).length <= 2) return cls;
  }
  // حالة مركّبة بمكوّنين معروفين («غائب عن الفجر»/«صلى الفجر في
  // المسجد»/«لم يغب عن الفجر») سقطت مجهولة فانقلب الغياب حاضرًا بلا
  // تأكيد (تدريب 22:56): تجريد لاحقات معروفة تكراريًا ثم إعادة بحث،
  // والمتعارض («حاضر غائب عن الفجر») يبقى مجهولًا.
  let stripped = bare;
  for (let i = 0; i < 9; i += 1) { // عمق 4 اختلف عن طبقات SQL فحقيقة مزدوجة (مراجعة 01:26) وطفرة i<1 تسربت
    // حشو ظرف/ضمير/تعريف («غائب اليوم»/«اليوم غائب»/«هو غائب»/«الغائب»)
    // سقط مجهولًا فلا تصفير ولا اكتمال (تدريب 23:26): يُجرَّد كاللواحق،
    // والمتعارض («حاضر غائب اليوم») يبقى مجهولًا لأن الباقي لا يطابق.
    const filler = ['النهارده ' /* مصري سقط مجهولًا (تدريب 23:56) */, 'النهاردة ', 'اليوم ', 'هو ', 'هي ', 'هم ', 'هن ', 'أنا ', 'انا ', 'إحنا ', 'احنا ', 'نحن ', 'كان ', 'كانت ', 'كانوا ', 'كنت ', 'كنا ', 'كنتم ', 'كنتن ', 'أكيد ', 'اكيد ', 'طبعا ', 'طبعًا ', 'فعلا ', 'فعلًا ', 'خلاص ', 'الحمد لله ', 'الحمدلله ', 'لله الحمد ', 'بفضل الله ', 'لسه '] /* لسه حشو مصري سقط مجهولًا فانقلب الغياب حاضرًا بلا تأكيد (مراجعة 08:26) */ /* الحمد لله بادئة سقطت مجهولة (مراجعة 03:26) */ /* فعلا/خلاص حشو طبيعي سقط مجهولًا (مراجعة 01:56) */ /* كنت/أكيد/طبعًا حشو طبيعي سقط مجهولًا فانقلب الغياب حاضرًا (مراجعة 01:26) */ /* ضمير متكلم وكان سقطا مجهولين فلا تصفير (تدريب 00:56) */.find((s) => stripped.startsWith(s));
    const suffix = [' عن صلاة الفجر', ' عن الفجر', ' في المسجد', ' صلاة الفجر', ' في الجماعة', ' جماعة', ' للفجر', ' الفجر', ' عن الصبح', ' الصبح', ' النهارده', ' النهاردة', ' اليوم', ' أكيد', ' اكيد', ' طبعا', ' طبعًا', ' فعلا', ' فعلًا', ' خلاص', ' جدا', ' خالص', ' أوي', ' اوي', ' نهائيا', ' تماما', ' متأخر', ' بدري', ' الحمد لله', ' الحمدلله', ' لله الحمد', ' بفضل الله', ' لسه'] /* لسه لاحقة كالحشو (مراجعة 08:26) */ // لواحق توكيد/ظرف طبيعية سقطت مجهولة (مراجعة 02:26)
      .find((s) => stripped.endsWith(s) && stripped.length > s.length);
    // طبقة SQL تجرّد حشوًا ولاحقة و«ال» معًا في الدورة الواحدة فخلط 5+5
    // عرفتها SQL وجهلتها JS فخلية عالقة (مراجعة 02:26): نفس الثلاثة هنا.
    let moved = false;
    if (filler) { stripped = stripped.slice(filler.length).trim(); moved = true; }
    const suffix2 = [' عن صلاة الفجر', ' عن الفجر', ' في المسجد', ' صلاة الفجر', ' في الجماعة', ' جماعة', ' للفجر', ' الفجر', ' عن الصبح', ' الصبح', ' النهارده', ' النهاردة', ' اليوم', ' أكيد', ' اكيد', ' طبعا', ' طبعًا', ' فعلا', ' فعلًا', ' خلاص', ' جدا', ' خالص', ' أوي', ' اوي', ' نهائيا', ' تماما', ' متأخر', ' بدري', ' الحمد لله', ' الحمدلله', ' لله الحمد', ' بفضل الله', ' لسه'] /* لسه لاحقة كالحشو (مراجعة 08:26) */
      .find((s) => stripped.endsWith(s) && stripped.length > s.length);
    if (suffix2) { stripped = stripped.slice(0, -suffix2.length).trim(); moved = true; }
    if (stripped.startsWith('ال') && (STATUS_ALIASES.has(stripped.slice(2)) || stripped.slice(2).startsWith('ال') || ['النهارده ','النهاردة ','اليوم ','هو ','هي ','هم ','هن ','أنا ','انا ','إحنا ','احنا ','نحن ','كان ','كانت ','كانوا ','كنت ','كنا ','كنتم ','كنتن ','أكيد ','اكيد ','طبعا ','طبعًا ','فعلا ','فعلًا ','خلاص ','الحمد لله ','الحمدلله ','لله الحمد ','بفضل الله ', 'لسه '] /* لسه حشو مصري سقط مجهولًا فانقلب الغياب حاضرًا بلا تأكيد (مراجعة 08:26) */.some((f) => stripped.slice(2).startsWith(f)))) { stripped = stripped.slice(2); moved = true; } // ال+حشو: SQL عرفتها وJS جهلتها فخلية عالقة (مراجعة 05:26)
    if (!moved) break;
    const hit = STATUS_ALIASES.get(stripped);
    if (hit) return hit;
  }
  return null;
}

/**
 * يحسب سلسلة مشارك واحد.
 *
 * @param {number} baseStreak السلسلة الأساسية قبل أول يوم في statuses
 *   (مثلًا سليم 17 قبل يوم 27، فلو يوم 27 حاضر تبقى 18).
 * @param {Array<string|null|undefined>} statuses الحالات بترتيب زمني تصاعدي،
 *   من أول يوم مطلوب حسابه لحد آخر يوم (عادة النهاردة). العنصر الفاضي = فجوة.
 * @returns {{streak:number, provisional:boolean, provisionalDays:number}}
 *   provisionalDays = عدد أيام الـ ؟/الفجوة اللي اتحسبت ✓ مؤقتًا
 *   من بعد آخر غياب (أو من البداية لو مفيش غياب).
 */
export function computeStreak(baseStreak, statuses) {
  // نص مكان مصفوفة اتفكك حروفًا «أيام مجهولة» وسلسلة واثقة (تدريب 23:56)
  if (statuses != null && !Array.isArray(statuses)) throw new TypeError('statuses لازم مصفوفة');
  let streak = Number.isFinite(baseStreak) ? Math.trunc(baseStreak) : 0;
  // أساس فوق سقف قرن (خطأ أصفار/2^53) سلسلة واثقة عبثية لا تتحرك بالحاضر (تدريب 02:26)
  if (streak < 0 || streak > 36600) streak = 0;
  let provisionalDays = 0;

  for (const raw of statuses ?? []) {
    const status = normalizeStatus(raw);
    if (status === STATUS.FUTURE) continue;
    if (status === STATUS.ABSENT) {
      streak = 0;
      provisionalDays = 0;
    } else if (status === STATUS.PRESENT) {
      streak += 1;
    } else if (raw !== null && raw !== undefined && status === null && (typeof raw !== 'string' || raw.replace(/[\p{Cf}\u061D\u034F\uFE0E\uFE0F]/gu, '').trim() !== '')) { // خفي-فقط فجوة كالمسافة لا مجهول (مراجعة 02:26)؛ عنصر بلا toString رمى خامًا (مراجعة 04:56)
      // قيمة غير معروفة غير فارغة (غلطة/فساد مصدر) مش فجوة: ما تضخّمش
      // السلسلة كحاضر مؤقت، وتتعلم مؤقتة لحد ما تتصلح (مراجعة 13:26).
      provisionalDays += 1;
    } else {
      // missing أو فجوة (null): ✓ مؤقت
      streak += 1;
      provisionalDays += 1;
    }
  }

  return { streak, provisional: provisionalDays > 0, provisionalDays };
}

/**
 * يحسب سلاسل كل المشاركين من خريطة سجلات بصيغة الـ API:
 * records = { 'YYYY-MM-DD': { participantId: status } }
 *
 * @param {Array<{id:(string|number), name?:string, baseStreak?:number}>} participants
 * @param {Object<string, Object<string,string>>} records
 * @param {string[]} [dates] التواريخ المطلوب حسابها بترتيب تصاعدي.
 *   لو اتسابت، بتتاخد كل تواريخ records مرتبة. ملحوظة: تمرير قائمة تواريخ
 *   صريحة هو اللي بيخلي «الفجوة» (يوم من غير أي تسجيل) تتحسب ؟ مؤقت؛
 *   من غيرها اليوم اللي مش موجود في records أصلًا مش هيتحسب.
 * @returns {Object<string,{id:(string|number),name:(string|undefined),
 *   baseStreak:number,streak:number,provisional:boolean,provisionalDays:number}>}
 *   خريطة بمفتاح id المشارك (كنص).
 */
export function computeStreaks(participants, records, dates) {
  // Map مكان كائن السجلات أخفى الغياب كله: سلسلة مؤكدة مضخّمة (تدريب 23:56)
  if (participants != null && !Array.isArray(participants)) throw new TypeError('participants لازم مصفوفة');
  if (records != null && (typeof records !== 'object' || Array.isArray(records) || records instanceof Map || records instanceof Set)) throw new TypeError('records لازم كائن عادي');
  if (dates != null && !Array.isArray(dates)) throw new TypeError('dates لازم مصفوفة');
  // دمج مصدرين بيوم مشترك ضخّم السلسلة ومفتاح فاسد حاضر زادها
  // (تدريب 11:56 منفذ): الدالة تفرّد وتتحقق بنفسها لا بانضباط المستدعي.
  const isDateKey = (d) => {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = Date.parse(d + 'T00:00:00Z');
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
  };
  // تاريخ صريح فاسد من مستدعي (مسافة زائدة) سقط صامتًا فاختفى يوم
  // الغياب وخرجت سلسلة واثقة (تدريب 03:26): وسيط عقد صريح يُرفض
  // برمي مسمّى، ومفاتيح سجلات خارجية تُفلتر كما هي.
  if (dates) for (const d of dates) if (!isDateKey(d)) throw new RangeError(`computeStreaks: تاريخ صريح فاسد ${JSON.stringify(d)}`);
  const sparseDates = [...new Set(dates ? [...dates] : Object.keys(records ?? {}))]
    .filter(isDateKey).sort();
  // فجوة تواريخ متباعدة بالمفاتيح الافتراضية اختفت بلا provisional
  // (تدريب 20:26 منفذ: حاضر 22 وحاضر 31 بلا بينهما = سلسلة مؤكدة):
  // الافتراضي يملأ كل يوم بين أول وآخر مفتاح فيُحسب الناقص مؤقتًا،
  // والقائمة الصريحة تبقى عقد المستدعي كما هي (اختبار الكبيسة).
  // مدى فوق سقف القرن رجع متناثرًا صامتًا فسلسلة قرن صارت مؤكدة من
  // يومين (تدريب 04:56 منفذ): الفجوة تُحسب حسابيًا بلا ملء ولا تغيير دلالة.
  let overCap = false;
  const orderedDates = (() => {
    if (dates || sparseDates.length < 2) return sparseDates;
    const start = Date.parse(sparseDates[0] + 'T00:00:00Z');
    const end = Date.parse(sparseDates[sparseDates.length - 1] + 'T00:00:00Z');
    const span = Math.round((end - start) / 86400000);
    if (!(span >= 0) || span > 36600) { overCap = span > 36600; return sparseDates; }
    return Array.from({ length: span + 1 }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
  })();
  // يوم متداخل بشكل فاسد (نص/مصفوفة/Map) ابتلع الغياب فجوة مضخّمة
  // (تدريب+مراجعة 06:26): عقد اليوم كعقد الحاوية، رفض صريح لا ابتلاع.
  for (const date of orderedDates) { const day = records?.[date]; if (day != null && (typeof day !== 'object' || Array.isArray(day) || day instanceof Map || day instanceof Set)) throw new TypeError(`computeStreaks: يوم ${date} لازم كائن عادي`); }
  const result = Object.create(null); // معرّف __proto__ كان يختفي ويغيّر البروتوتايب (مراجعة 06:26)
  for (const participant of participants ?? []) {
    // هوية getter متغيرة قُرئت 5 مرات فتفكك الكيان صامتًا (تدريب
    // 03:26): لقطة واحدة عند الحد وكل الاستعمالات منها.
    const pid = participant?.id; const pname = participant?.name;
    if (pid === null || pid === undefined || pid === '') throw new TypeError('computeStreaks: مشارك بلا معرّف'); // null رمى خامًا (مراجعة 04:56)
    // هوية غير قانونية (1e21/NaN/true/'01') انقسمت أو ضاع سجلها صامتًا
    // عند التمفتيح بنص (تدريب 13:56): عدد آمن أو نص رقمي قانوني فقط.
    if (!((typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0)
      || (typeof pid === 'string' && /^[1-9]\d*$/.test(pid) && Number.isSafeInteger(Number(pid))))) {
      throw new TypeError(`computeStreaks: معرّف غير قانوني ${JSON.stringify(pid)}`);
    }
    const baseStreak = participant.baseStreak ?? 0;
    // تصادم 1/'1' بعد التحويل لنص ابتلع مشاركًا صامتًا (تدريب 02:56)
    if (Object.hasOwn(result, String(pid))) throw new Error(`computeStreaks: duplicate id key ${String(pid)}`);
    // معرّف toString/constructor قرأ خاصية موروثة فالفجوة صارت مجهولة
    // ونقصت السلسلة (تدريب 03:56): ملكية صريحة في كل مستهلك مفتاح.
    const statuses = orderedDates.map((date) => {
      const day = records?.[date];
      if (!day || typeof day !== 'object') return undefined;
      return Object.hasOwn(day, pid) ? day[pid]
        : Object.hasOwn(day, String(pid)) ? day[String(pid)] : undefined;
    });
    const computed = overCap ? (() => {
      let streak = Number.isFinite(baseStreak) ? Math.trunc(baseStreak) : 0;
      if (streak < 0 || streak > 36600) streak = 0;
      let provisionalDays = 0; let prev = null;
      orderedDates.forEach((date, i) => {
        const t = Date.parse(date + 'T00:00:00Z');
        if (prev !== null) { const gap = Math.round((t - prev) / 86400000) - 1; if (gap > 0) { streak += gap; provisionalDays += gap; } }
        prev = t;
        const status = normalizeStatus(statuses[i]);
        if (status === STATUS.ABSENT) { streak = 0; provisionalDays = 0; }
        else if (status === STATUS.PRESENT) streak += 1;
        else if (status !== STATUS.FUTURE) {
          if (statuses[i] !== null && statuses[i] !== undefined && status === null
            && (typeof statuses[i] !== 'string' || statuses[i].replace(/[\p{Cf}\u061D\u034F\uFE0E\uFE0F]/gu, '').trim() !== '')) provisionalDays += 1; // خفي-فقط فجوة في over-cap كالمسار العادي (مراجعة 05:26)
          else { streak += 1; provisionalDays += 1; }
        }
      });
      return { streak, provisional: provisionalDays > 0, provisionalDays };
    })() : computeStreak(baseStreak, statuses);
    result[String(pid)] = { id: pid, name: pname, baseStreak, ...computed };
  }
  return result;
}

/**
 * هل تسجيل يوم معين كامل؟ كامل يعني كل مشارك له حاضر/غائب مسجل فعلًا
 * (؟ أو فجوة = مش كامل). بيستخدمه منطق التذكير عشان يقف لما اليوم يكتمل.
 *
 * @param {Array<{id:(string|number)}>} participants
 * @param {Object<string,string>|undefined} dayRecords سجلات اليوم: {pid: status}
 * @returns {{complete:boolean, missingIds:Array<string|number>}}
 */
export function dayCompleteness(participants, dayRecords) {
  if (participants != null && !Array.isArray(participants)) throw new TypeError('participants لازم مصفوفة');
  if (dayRecords != null && (typeof dayRecords !== 'object' || Array.isArray(dayRecords) || dayRecords instanceof Map || dayRecords instanceof Set)) throw new TypeError('dayRecords لازم كائن عادي');
  const missingIds = []; const seenIds = new Set();
  for (const participant of participants ?? []) {
    const pid = participant?.id; // لقطة + ملكية صريحة كـcomputeStreaks (تدريب 03:56)
    if (pid === null || pid === undefined || pid === '') throw new TypeError('dayCompleteness: مشارك بلا معرّف'); // null رمى خامًا (مراجعة 04:56)
    if (!((typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0)
      || (typeof pid === 'string' && /^[1-9]\d*$/.test(pid) && Number.isSafeInteger(Number(pid))))) {
      throw new TypeError(`dayCompleteness: معرّف غير قانوني ${JSON.stringify(pid)}`); // تدريب 13:56
    }
    // هوية مكررة 1/'1' أعطت اكتمالًا كاذبًا يوقف التذكير بينما باقي
    // الأسطح ترفضها (تدريب 06:26): عقد واحد خصوصًا لدالة قرار الإيقاف.
    if (seenIds.has(String(pid))) throw new Error(`dayCompleteness: duplicate id key ${String(pid)}`); seenIds.add(String(pid));
    const status = normalizeStatus(
      dayRecords && Object.hasOwn(dayRecords, pid) ? dayRecords[pid]
        : dayRecords && Object.hasOwn(dayRecords, String(pid)) ? dayRecords[String(pid)] : undefined,
    );
    if (status !== STATUS.PRESENT && status !== STATUS.ABSENT) {
      missingIds.push(pid); // إعادة قراءة بعد اللقطة زوّرت معرّف ناقص (تدريب 04:26)
    }
  }
  return { complete: missingIds.length === 0, missingIds };
}
