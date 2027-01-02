import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  STATUS,
  computeStreak,
  computeStreaks,
  dayCompleteness,
  normalizeStatus,
} from '../../shared/streaks.js';

test('normalizeStatus يوحد الصيغ العربية والرموز', () => {
  assert.equal(normalizeStatus('present'), STATUS.PRESENT);
  // طفرة 08:56: حذف toLowerCase خلّى الصيغ الكبيرة «؟ مؤقت» بدل معناها
  assert.equal(normalizeStatus(' Present '), STATUS.PRESENT);
  assert.equal(normalizeStatus('ABSENT'), STATUS.ABSENT);
  assert.equal(normalizeStatus('Upcoming'), STATUS.FUTURE);
  assert.equal(normalizeStatus('حاضر'), STATUS.PRESENT);
  assert.equal(normalizeStatus('✓'), STATUS.PRESENT);
  // طفرة 17:56: حذف alias ✔ تسرب؛ الجدول الكامل صراحة لكل صيغة معروفة.
  for (const alias of ['present', 'حاضر', '✓', '✔']) assert.equal(normalizeStatus(alias), STATUS.PRESENT, alias);
  for (const alias of ['absent', 'غائب', '#', '✗', '✕']) assert.equal(normalizeStatus(alias), STATUS.ABSENT, alias);
  for (const alias of ['missing', 'ناقص', '؟', '?']) assert.equal(normalizeStatus(alias), STATUS.MISSING, alias);
  for (const alias of ['future', 'upcoming', 'لسه جاي']) assert.equal(normalizeStatus(alias), STATUS.FUTURE, alias);
  assert.equal(computeStreak(0, ['✔']).streak, 1);
  assert.equal(normalizeStatus('absent'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غائب'), STATUS.ABSENT);
  assert.equal(normalizeStatus('#'), STATUS.ABSENT);
  assert.equal(normalizeStatus('؟'), STATUS.MISSING);
  assert.equal(normalizeStatus('?'), STATUS.MISSING);
  assert.equal(normalizeStatus('لسه جاي'), STATUS.FUTURE);
  assert.equal(normalizeStatus(null), null);
  assert.equal(normalizeStatus(undefined), null);
  assert.equal(normalizeStatus(''), null);
  assert.equal(normalizeStatus('كلام مش حالة'), null);
});

test('يوم 27 حاضر يطلع 18/16/16 من الأساسي 17/15/15', () => {
  assert.deepEqual(computeStreak(17, ['present']), {
    streak: 18,
    provisional: false,
    provisionalDays: 0,
  });
  assert.equal(computeStreak(15, ['present']).streak, 16);
  assert.equal(computeStreak(15, ['✓']).streak, 16);
});

test('الغياب # يصفر السلسلة والحضور بعده يبدأ من 1', () => {
  assert.deepEqual(computeStreak(17, ['present', 'absent']), {
    streak: 0,
    provisional: false,
    provisionalDays: 0,
  });
  assert.equal(computeStreak(17, ['#', 'present', 'حاضر']).streak, 2);
});

test('؟ والفجوة يتحسبوا ✓ مؤقت', () => {
  // يوم ناقص في النص: الرقم يزيد لكنه مؤقت
  assert.deepEqual(computeStreak(17, ['present', 'missing']), {
    streak: 19,
    provisional: true,
    provisionalDays: 1,
  });
  // فجوة (مفيش تسجيل أصلًا) نفس الحكم
  assert.deepEqual(computeStreak(17, [undefined, null, 'present']), {
    streak: 20,
    provisional: true,
    provisionalDays: 2,
  });
});

test('المؤقت يفضل معلّم بعد حضور لاحق، والغياب يلغيه بالتصفير', () => {
  assert.deepEqual(computeStreak(10, ['missing', 'present']), {
    streak: 12,
    provisional: true,
    provisionalDays: 1,
  });
  assert.deepEqual(computeStreak(10, ['missing', 'present', 'absent', 'present']), {
    streak: 1,
    provisional: false,
    provisionalDays: 0,
  });
});

test('لسه جاي لا يزيد ولا ينقص ولا يعلّم مؤقت', () => {
  assert.deepEqual(computeStreak(5, ['present', 'future', 'لسه جاي']), {
    streak: 6,
    provisional: false,
    provisionalDays: 0,
  });
});

test('computeStreaks من خريطة سجلات الـ API مع فجوة ليوم كامل', () => {
  const participants = [
    { id: 1, name: 'سليم', baseStreak: 17 },
    { id: 2, name: 'أحمد', baseStreak: 15 },
    { id: 3, name: 'كارما', baseStreak: 15 },
  ];
  const records = {
    '2026-12-27': { 1: 'present', 2: 'present', 3: 'present' },
    // 28 مفيهوش أي تسجيل = فجوة للكل
    '2026-12-29': { 1: 'present', 2: 'absent', 3: 'present' },
  };
  const dates = ['2026-12-27', '2026-12-28', '2026-12-29'];
  const result = computeStreaks(participants, records, dates);

  assert.equal(result['1'].streak, 20); // 17 + حاضر + ؟ مؤقت + حاضر
  assert.equal(result['1'].provisional, true);
  assert.equal(result['2'].streak, 0); // الغياب صفّر كل اللي قبله بما فيه المؤقت
  assert.equal(result['2'].provisional, false);
  assert.equal(result['3'].streak, 18); // 15 + حاضر + ؟ مؤقت + حاضر
  assert.equal(result['3'].provisionalDays, 1);
});

test('computeStreaks من غير تواريخ صريحة يستخدم تواريخ السجلات مرتبة', () => {
  const result = computeStreaks(
    [{ id: 1, name: 'سليم', baseStreak: 17 }],
    { '2026-12-28': { 1: 'present' }, '2026-12-27': { 1: 'present' } },
  );
  assert.equal(result['1'].streak, 19);
  assert.equal(result['1'].provisional, false);
});

test('dayCompleteness: الكامل لازم حاضر/غائب للكل', () => {
  const participants = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.deepEqual(
    dayCompleteness(participants, { 1: 'present', 2: 'absent', 3: 'present' }),
    { complete: true, missingIds: [] },
  );
  assert.deepEqual(dayCompleteness(participants, { 1: 'present', 3: 'missing' }), {
    complete: false,
    missingIds: [2, 3],
  });
  // ناقص واحد بالضبط: طفرة <=1 وقعت من طبقة التذكير لا من هنا (13:26)
  assert.deepEqual(dayCompleteness(participants, { 1: 'present', 2: 'absent' }), {
    complete: false,
    missingIds: [3],
  });
  assert.deepEqual(dayCompleteness(participants, undefined), {
    complete: false,
    missingIds: [1, 2, 3],
  });
});

test('حارس الخطة: أساس سلسلة سالب يتقص لصفر مش يخصم من الحضور', () => {
  // طفرة 09:56: حذف قصّ الأساس السالب عدّى 105/105؛ قيد D1 يمنعه
  // في القاعدة لكن الدالة المشتركة لازم تحمي أي مصدر تاني.
  assert.equal(computeStreak(-3, ['present']).streak, 1);
  assert.equal(computeStreak(-3, []).streak, 0);
});

test('حارس الخطة: أساس سلسلة كسري يتقص مش يتقرب لفوق', () => {
  // طفرة 12:56: Math.trunc ← Math.round عدّت؛ 17.6 كانت هتبقى 18.
  assert.equal(computeStreak(17.6, []).streak, 17);
  assert.equal(computeStreak(17.6, ['present']).streak, 18);
});

test('حارس الخطة: مفاتيح سجلات معكوسة الترتيب آخرها غائب تصفّر السلسلة', () => {
  // حذف sort من orderedDates عدّى 206/206 لأن اختبار الترتيب كان
  // حاضر/حاضر فالترتيب مش فارق (طفرة 02:26).
  const records = {
    '2026-12-28': { 1: 'absent' },
    '2026-12-27': { 1: 'present' },
  };
  const participants = [{ id: 1, name: 'سليم', baseStreak: 17, sort: 1 }];
  const result = computeStreaks(participants, records);
  assert.equal(result['1'].streak, 0, 'ترتيب إدخال معكوس غيّر السلسلة');
});

test('حارس الخطة: أساس سلسلة غير منتهٍ يسقط لصفر لا سلسلة لانهائية', () => {
  // طفرة 05:26: Math.trunc(Infinity)||0 عدّت خضراء ورجعت streak Infinity.
  assert.equal(computeStreak(Infinity, ['present']).streak, 1);
  assert.equal(computeStreak(-Infinity, ['present']).streak, 1);
  assert.equal(computeStreak(NaN, ['present']).streak, 1);
});

test('حارس الخطة: عقد computeStreaks يرجع الاسم (23:56)', () => {
  const result = computeStreaks([{ id: 1, name: 'سليم', baseStreak: 0, sort: 1 }], {});
  assert.equal(result['1'].name, 'سليم', 'حقل name سقط من عقد computeStreaks');
});

test('حارس الخطة: غائب بألف خنجرية يصفّر السلسلة (09:26)', () => {
  // طفرة 09:26 تسربت: حذف U+0670 من تطبيع الحالة خلّى «غٰائب» قيمة
  // مجهولة لا تصفّر السلسلة ولا تكتمل بها اليوم.
  assert.equal(normalizeStatus('غٰائب'), STATUS.ABSENT);
  assert.equal(computeStreak(5, ['غٰائب']).streak, 0);
});

test('حارس الخطة: غايب المصري وتاريخ مرتدّ 30 فبراير (12:26)', () => {
  // تدريب 12:26: «غايب» بلا همزة سقطت ناقصًا فضخّمت السلسلة مؤقتًا.
  assert.equal(normalizeStatus('غايب'), STATUS.ABSENT);
  assert.equal(computeStreak(17, ['present', 'غايب']).streak, 0);
  // طفرة 12:26 تسربت: حذف مساواة الرجوع في isDateKey خلّى 2026-02-30
  // يتحلّل 2026-03-02 ويتحسب حاضرًا.
  const records = { '2026-02-30': { 1: 'present' }, '2026-03-01': { 1: 'present' } };
  const result = computeStreaks([{ id: 1, name: 'سليم', baseStreak: 0, sort: 1 }], records);
  assert.equal(result['1'].streak, 1, 'تاريخ مرتدّ اتحسب في السلسلة');
});

test('حارس الخطة: حالة بإيموجي/ZWNJ لا تسقط ناقصًا (13:56)', () => {
  // تدريب 13:56 منفذ: ✔️/✖️ بـFE0F و«غائب» بـZWNJ سقطت مجهولة فقلبها
  // «الكل حاضر» وضخّمت السلسلة.
  assert.equal(normalizeStatus('✔️'), STATUS.PRESENT);
  assert.equal(normalizeStatus('✖️'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غائب\u200C'), STATUS.ABSENT);
  assert.equal(computeStreak(5, ['present', 'غائب\u200C']).streak, 0, 'غياب ZWNJ ضخّم السلسلة');
});

test('حارس الخطة: علامة صفرية ومسافة وحالة بنفس ترتيب SQL (14:26)', () => {
  // تدريب 14:26: trim قبل التجريد ترك مسافة محبوسة فسقطت الحالة
  // مجهولة في JS ومعروفة في SQL على نفس الصف.
  assert.equal(normalizeStatus('\u200B غائب'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غائب \u200B'), STATUS.ABSENT);
  assert.equal(normalizeStatus('\uFE0F حاضر'), STATUS.PRESENT);
  assert.equal(computeStreak(5, ['\u200B غائب']).streak, 0, 'غياب بعلامة ومسافة ضخّم السلسلة');
});

test('حارس الخطة: حالة مؤنثة/مصدر لا تسقط ناقصًا (14:56)', () => {
  assert.equal(normalizeStatus('حاضرة'), STATUS.PRESENT);
  assert.equal(normalizeStatus('حضور'), STATUS.PRESENT);
  assert.equal(normalizeStatus('غائبة'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غايبة'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غياب'), STATUS.ABSENT);
  assert.equal(computeStreak(15, ['present', 'غائبة', 'present']).streak, 1, 'غياب مؤنث ضخّم السلسلة');
});

test('حارس الخطة 19:26: سنة كبيسة وحد سنة في السلسلة (تدريب منفذ)', () => {
  // تدريب 19:26: 29 فبراير وقلب السنة حدّان لم يُختبرا صراحة؛ صمدا.
  const rec = { '2028-02-28': { 1: 'present' }, '2028-02-29': { 1: 'present' },
    '2028-03-01': { 1: 'present' }, '2028-12-31': { 1: 'present' }, '2029-01-01': { 1: 'present' } };
  const out = computeStreaks([{ id: 1, name: 'سليم', baseStreak: 10 }], rec, Object.keys(rec));
  assert.equal(out['1'].streak, 15, 'كبيسة/حد سنة كسرا حساب السلسلة');
  assert.equal(out['1'].provisional, false);
});

test('حارس الخطة 20:26: فجوة تواريخ افتراضية مؤقتة لا مؤكدة (تدريب منفذ)', () => {
  const rec = { '2026-12-22': { 1: 'present' }, '2026-12-31': { 1: 'present' } };
  const out = computeStreaks([{ id: 1, name: 'سليم', baseStreak: 5 }], rec);
  assert.equal(out['1'].streak, 15, 'فجوة 8 أيام اختفت من السلسلة');
  assert.equal(out['1'].provisional, true, 'فجوة بلا provisional');
  assert.equal(out['1'].provisionalDays, 8);
});

test('حارس الخطة 23:56: أنواع حاويات غلط ترفض لا تضخّم سلسلة واثقة', () => {
  assert.throws(() => computeStreak(17, 'present'), /statuses لازم مصفوفة/);
  assert.throws(() => computeStreaks([{ id: 1, baseStreak: 17 }], new Map()), /records لازم كائن/);
  assert.throws(() => computeStreaks([{ id: 1 }], {}, '2026-12-22'), /dates لازم مصفوفة/);
  assert.throws(() => dayCompleteness('abc', {}), /participants لازم مصفوفة/);
  assert.throws(() => dayCompleteness([{ id: 1 }], new Map([[1, 'present']])), /dayRecords لازم كائن/);
  assert.equal(computeStreak(17, ['absent', 'present']).streak, 1, 'المسار السليم اتكسر بالحراس');
});

test('حارس الخطة 00:26: ✅/❌ وكاملة العرض حالات معروفة', () => {
  assert.equal(normalizeStatus('✅'), STATUS.PRESENT, '✅ سقطت ناقصًا');
  assert.equal(normalizeStatus('✅️'), STATUS.PRESENT, '✅ مع FE0F سقطت');
  assert.equal(normalizeStatus('❌'), STATUS.ABSENT, '❌ سقطت ناقصًا');
  assert.equal(normalizeStatus('ｐｒｅｓｅｎｔ'), STATUS.PRESENT, 'كاملة العرض سقطت مجهولة');
  assert.equal(normalizeStatus('ＰＲＥＳＥＮＴ'), STATUS.PRESENT);
  assert.equal(dayCompleteness([{ id: 1 }], { 1: '✅' }).complete, true, 'يوم ✅ لم يكتمل فالتذكير ينقّ');
});

test('حارس الخطة 00:56: حالة بمحارف Cf/U+061D/U+034F معروفة لا ناقصة', () => {
  assert.equal(normalizeStatus('غائب\u061D'), STATUS.ABSENT);
  assert.equal(normalizeStatus('غائب\u2064'), STATUS.ABSENT);
  assert.equal(normalizeStatus('present\u206A'), STATUS.PRESENT);
  assert.equal(normalizeStatus('حاضر\u034F'), STATUS.PRESENT);
  assert.equal(normalizeStatus('Ａｂｓｅｎｔ'), STATUS.ABSENT);
});

test('حارس الخطة 02:26: أساس فوق سقف قرن يصفّر وخفي-فقط فجوة كالمسافة', () => {
  assert.equal(computeStreak(2 ** 53, ['present', 'present']).streak, 2, 'أساس 2^53 سلسلة واثقة عبثية');
  assert.equal(computeStreak(36601, []).streak, 0);
  assert.equal(computeStreak(17.5, []).streak, 17, 'قص الكسر المقصود اتكسر');
  assert.deepEqual(computeStreak(0, ['\u200b']), computeStreak(0, [' ']), 'خفي-فقط مش فجوة كالمسافة');
});

test('حارس الخطة 02:56: تصادم معرّف وبياض داخلي ومجهولة لا تزيد (تدريب+طفرات)', () => {
  assert.throws(() => computeStreaks([{ id: 1, baseStreak: 10 }, { id: '1' }], {}), /duplicate id key 1/, 'تصادم 1/نص ابتلع مشاركًا');
  assert.equal(normalizeStatus('لسه  جاي'), STATUS.FUTURE, 'مسافة مزدوجة سقطت مجهولة');
  assert.equal(normalizeStatus('لسه\tجاي'), STATUS.FUTURE, 'تاب سقط مجهولًا');
  assert.deepEqual(computeStreak(5, ['لسه  جاي', 'present']), { streak: 6, provisional: false, provisionalDays: 0 });
  const unknown = computeStreak(5, ['حالة-غريبة']);
  assert.equal(unknown.streak, 5, 'مجهولة زادت السلسلة كحاضر مؤقت');
  assert.equal(unknown.provisional, true);
});

test('حارس الخطة 04:26: قيمة حد سقف القرن نفسها مقبولة (طفرة >= تسربت)', () => {
  assert.equal(computeStreak(36599, []).streak, 36599);
  assert.equal(computeStreak(36600, []).streak, 36600, 'حد 36600 نفسه صُفّر');
  assert.equal(computeStreak(36601, []).streak, 0);
});

test('حارس الخطة 04:56: مدى فوق سقف القرن فجوة معلنة وعنصر شاذ مؤقت', () => {
  const out = computeStreaks([{ id: 1 }], { '1900-01-01': { 1: 'present' }, '2026-01-01': { 1: 'present' } });
  assert.equal(out['1'].provisional, true, 'فجوة قرن اختفت عند تجاوز السقف');
  assert.ok(out['1'].provisionalDays > 36600);
  assert.deepEqual(computeStreak(0, [Object.create(null)]), { streak: 0, provisional: true, provisionalDays: 1 });
  assert.throws(() => computeStreaks([null], {}), TypeError);
  assert.throws(() => dayCompleteness([null], {}), TypeError);
});

test('حارس الخطة 05:26: خفي-فقط في over-cap فجوة كالمسار العادي', () => {
  const out = computeStreaks([{ id: 1 }], { '1900-01-01': { 1: 'present' }, '2050-01-01': { 1: '\u200b' } });
  assert.equal(out['1'].streak, 54788, 'خفي-فقط فوق السقف عومل مجهولًا فنقصت السلسلة');
  assert.equal(out['1'].provisionalDays, 54787);
});

test('حارس الخطة 08:26: نفي وأفعال عربية للحالة لا تضخّم السلسلة', () => {
  for (const v of ['غير حاضر', 'مش حاضر', 'لم يحضر', 'متغيب', 'غاب', 'ما حضرش']) {
    assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
  }
  for (const v of ['حضر', 'حضرت']) assert.equal(normalizeStatus(v), 'present', `${v} ليست حضورًا`);
  assert.deepEqual(computeStreak(10, ['present', 'غير حاضر', 'present']),
    { streak: 1, provisional: false, provisionalDays: 0 }, 'نفي الحضور كمّل فوق غياب أكيد');
});

test('حارس الخطة 08:56: نفي ملزوق وتنوين غياب مؤكد', () => {
  for (const v of ['محضرش', 'محضرتش', 'غير حاضرًا', 'غير  حاضر', 'مش\tحاضر']) {
    assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
  }
});

test('حارس الخطة 09:26: تنوين أساسي لا يسقط مجهولًا', () => {
  for (const v of ['حاضرًا', 'حاضرا', 'حضورًا', 'حضورا']) assert.equal(normalizeStatus(v), 'present', `${v} ليست حضورًا`);
  for (const v of ['غائبًا', 'غائبا', 'غايبًا', 'غيابًا', 'غيابا', 'غائبًا ❌']) assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
});

test('حارس الخطة 10:26: حالة مقوّسة ونفي ملزوق و☑/❎ ورمز مضاعف', () => {
  for (const v of ['(غائب)', '«غائب»', '[absent]', '"absent"', 'غيرحاضر', 'غيرحاضرة', 'مشحاضر', 'مشحاضرة', 'لميحضر', '❎', '❌❌', '##', '❎❎']) {
    assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
  }
  for (const v of ['«حاضر»', '(حاضر) ✅', '☑', '✅✅', '✓✓', '☑☑']) {
    assert.equal(normalizeStatus(v), 'present', `${v} ليست حضورًا`);
  }
  assert.deepEqual(computeStreak(5, ['present', '(غائب)']),
    { streak: 0, provisional: false, provisionalDays: 0 }, 'غياب مقوّس لم يصفّر السلسلة');
});

test('حارس الخطة 11:56: تنوين مركّب ومثنى لا يسقط مجهولًا', () => {
  // مراجعة 11:56 منفذة: «مش حاضرًا» بعد تجريد التنوين «مش حاضرا» غائبة
  // من القوائم فاختفت الخلية وانقلبت حاضرًا في «الكل حاضر» بلا تسمية.
  for (const v of ['مش حاضرًا', 'مش حاضرا', 'مشحاضرًا', 'متغيبًا', 'لم يحضرًا', 'لم تحضرًا', 'ما حضرًا', 'لميحضرًا', 'غابتا', 'مش حاضرًا ❌']) {
    assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
  }
  assert.equal(normalizeStatus('حضرتا'), 'present', 'حضرتا ليست حضورًا');
});

test('حارس الخطة 12:26: رمز مضاعف غير إيموجي ومؤنث ناقص وكلمة مكررة', () => {
  for (const v of ['غائب ✗✗', 'غائب ##', 'غائب غائب']) assert.equal(normalizeStatus(v), 'absent', `${v} ليست غيابًا`);
  for (const v of ['حاضر ✓✓', '✓ حاضر ✓', 'حاضر حاضر']) assert.equal(normalizeStatus(v), 'present', `${v} ليست حضورًا`);
  assert.equal(normalizeStatus('غائب ✅✅'), null, 'متعارض مضاعف اتعرف');
  assert.equal(normalizeStatus('حاضر غائب'), null, 'متعارض كلمتين اتعرف');
  assert.equal(normalizeStatus('ناقصة'), STATUS.MISSING, 'ناقصة مجهولة');
  assert.equal(normalizeStatus('لسه جاية'), STATUS.FUTURE, 'لسه جاية مجهولة');
  assert.equal(normalizeStatus('؟؟'), STATUS.MISSING, '؟؟ مجهولة');
  assert.deepEqual(computeStreak(0, ['ناقصة']), { streak: 1, provisional: true, provisionalDays: 1 }, 'ناقصة نقصت السلسلة');
});

test('حارس الخطة 13:56: نفي موجود كامل وهوية مشارك قانونية فقط', () => {
  for (const v of ['مش موجودا', 'غير موجود', 'غير موجودة', 'غير موجودا', 'غيرموجود', 'مشموجودا', 'ليس حاضر', 'ليست حاضرة', 'ليس موجود', 'ليست موجودة']) {
    assert.equal(normalizeStatus(v), STATUS.ABSENT, `${v} مجهولة`);
  }
  assert.equal(normalizeStatus('موجودا'), STATUS.PRESENT, 'موجودا مجهولة');
  assert.deepEqual(computeStreak(5, ['present', 'غير موجود', 'present']),
    { streak: 1, provisional: false, provisionalDays: 0 }, 'غير موجود ضخّمت السلسلة');
  for (const bad of [1e21, 9007199254740993, NaN, true, '01', 0, -1]) {
    assert.throws(() => computeStreaks([{ id: bad }], {}, []), /معرّف غير قانوني/, `id ${String(bad)} عدّى`);
    assert.throws(() => dayCompleteness([{ id: bad }], {}), /معرّف غير قانوني/, `id ${String(bad)} عدّى اكتمالًا`);
  }
});

test('حارس الخطة 14:56: مثنى مؤنث ونفي جمع الحالة لا يسقطان مجهولين', () => {
  for (const w of ['حاضرتين', 'حاضرتان', 'موجودتين', 'حاضران']) assert.equal(normalizeStatus(w), STATUS.PRESENT, w);
  for (const w of ['غائبتين', 'غائبتان', 'متغيبتين', 'لم يحضروا', 'لم يحضرن', 'ما حضروش', 'ما حضرنش', 'محضروش', 'محضرنش']) assert.equal(normalizeStatus(w), STATUS.ABSENT, w);
  assert.equal(normalizeStatus('ناقصات'), STATUS.MISSING);
  assert.equal(normalizeStatus('لسه جايتين'), STATUS.FUTURE);
});

test('حارس الخطة 15:26: نفي متعدد الكلمات مكرر يطوى من المنتصف كـSQL', () => {
  // «غير حاضر غير حاضر» كانت مجهولة هنا وغائبة في SQL فخلية عالقة
  // لا تُصحَّح من أي سطح (مراجعة 15:26): الطيّ بنقطة المنتصف.
  for (const w of ['غير حاضر غير حاضر', 'مش موجود مش موجود', 'لم يحضر لم يحضر', 'لسه جاي لسه جاي']) {
    assert.notEqual(normalizeStatus(w), null, w);
  }
  assert.equal(normalizeStatus('غير حاضر غير حاضر'), STATUS.ABSENT);
  assert.equal(normalizeStatus('لسه جاي لسه جاي'), STATUS.FUTURE);
  assert.equal(normalizeStatus('غير حاضر غير حاضرة'), null, 'نصفان مختلفان لا يطويان');
  assert.equal(normalizeStatus('حاضر غائب'), null, 'المتعارض يبقى مجهولًا');
});

test('حارس الخطة 15:56: ناقصًا المنونة ومعدِّلات الإيموجي لا تسقط مجهولة', () => {
  assert.equal(normalizeStatus('ناقصًا'), STATUS.MISSING);
  assert.equal(normalizeStatus('ناقصا'), STATUS.MISSING);
  assert.equal(computeStreak(5, ['ناقصًا']).streak, 6, 'ناقصًا كـناقص في السلسلة');
  assert.equal(normalizeStatus('✅\u{1F3FD}'), STATUS.PRESENT, 'لون بشرة بعد ✅');
  assert.equal(normalizeStatus('حاضر\u20E3'), STATUS.PRESENT, 'keycap بعد حاضر');
  assert.equal(normalizeStatus('غائب\u20E3'), STATUS.ABSENT, 'keycap بعد غائب لا يخفي الغياب');
});

test('حارس الخطة 16:56: دارجة المجيء وهاء التاء المربوطة لا تسقط مجهولة', () => {
  assert.equal(normalizeStatus('جه'), STATUS.PRESENT, 'جه سقطت مجهولة');
  assert.equal(normalizeStatus('جت'), STATUS.PRESENT, 'جت سقطت مجهولة');
  assert.equal(normalizeStatus('لسه مجاش'), STATUS.ABSENT, 'لسه مجاش لم تصفّر السلسلة');
  assert.equal(normalizeStatus('لسه مجاتش'), STATUS.ABSENT, 'لسه مجاتش سقطت مجهولة');
  assert.equal(computeStreak(10, ['لسه مجاش']).streak, 0, 'غياب دارج لم يصفّر');
  assert.equal(normalizeStatus('حاضره'), STATUS.PRESENT, 'حاضره بالهاء سقطت مجهولة');
  assert.equal(normalizeStatus('غائبه'), STATUS.ABSENT, 'غائبه بالهاء بلا حماية غياب');
  assert.equal(normalizeStatus('مش موجوده'), STATUS.ABSENT, 'مش موجوده بالهاء سقطت مجهولة');
  assert.equal(normalizeStatus('ناقصه'), STATUS.MISSING, 'ناقصه بالهاء سقطت مجهولة');
  assert.equal(normalizeStatus('لسه جايه'), STATUS.FUTURE, 'لسه جايه بالهاء سقطت مجهولة');
});

test('حارس الخطة 17:26: دوائر ومربعات ملوّنة لا تسقط مجهولة', () => {
  assert.equal(normalizeStatus('🟢'), STATUS.PRESENT, '🟢 سقطت مجهولة');
  assert.equal(normalizeStatus('🟩'), STATUS.PRESENT, '🟩 سقطت مجهولة');
  assert.equal(normalizeStatus('🔴'), STATUS.ABSENT, '🔴 بلا حماية غياب');
  assert.equal(normalizeStatus('🟥'), STATUS.ABSENT, '🟥 بلا حماية غياب');
  assert.equal(normalizeStatus('حاضر 🟢'), STATUS.PRESENT, 'مركّب حاضر 🟢 سقط مجهولًا');
  assert.equal(computeStreak(10, ['🔴']).streak, 0, '🔴 لم تصفّر السلسلة');
});

test('حارس الخطة 17:56: إبهام وبوليان وأصفر الناقص لا تسقط مجهولة', () => {
  assert.equal(normalizeStatus('👍'), STATUS.PRESENT, '👍 سقطت مجهولة');
  assert.equal(normalizeStatus('👎🏽'), STATUS.ABSENT, '👎 بلون بشرة بلا حماية غياب');
  assert.equal(normalizeStatus('🟡'), STATUS.MISSING, '🟡 سقطت مجهولة');
  assert.equal(normalizeStatus('🟨'), STATUS.MISSING, '🟨 سقطت مجهولة');
  assert.equal(normalizeStatus('yes'), STATUS.PRESENT, 'yes سقطت مجهولة');
  assert.equal(normalizeStatus('TRUE'), STATUS.PRESENT, 'TRUE سقطت مجهولة');
  assert.equal(normalizeStatus('1'), STATUS.PRESENT, '1 سقطت مجهولة');
  assert.equal(normalizeStatus('١'), STATUS.PRESENT, '١ سقطت مجهولة');
  assert.equal(normalizeStatus('no'), STATUS.ABSENT, 'no بلا حماية غياب');
  assert.equal(normalizeStatus('FALSE'), STATUS.ABSENT, 'FALSE بلا حماية غياب');
  assert.equal(normalizeStatus('0'), STATUS.ABSENT, '0 بلا حماية غياب');
  assert.equal(normalizeStatus('٠'), STATUS.ABSENT, '٠ بلا حماية غياب');
  assert.equal(computeStreak(10, ['👎']).streak, 0, '👎 لم تصفّر السلسلة');
});

test('حارس الخطة 18:26: نفي الغياب ومرادفات حضور/غياب لا تسقط مجهولة', () => {
  for (const s of ['مش غايب', 'مش غائب', 'مش غايبة', 'ما غابش', 'غير غائب', 'متواجد', 'متواجدة', 'حضر الفجر', 'y', 'on', '+1']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['ما حضرش الفجر', 'ليس حاضرا', 'مو حاضر', 'n', 'off']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' بلا حماية غياب');
  }
  assert.equal(normalizeStatus('غير مسجل'), STATUS.MISSING, 'غير مسجل سقطت مجهولة');
  assert.equal(normalizeStatus('لم يسجل'), STATUS.MISSING, 'لم يسجل سقطت مجهولة');
  assert.equal(normalizeStatus('⏳'), STATUS.MISSING, '⏳ سقطت مجهولة');
  assert.equal(normalizeStatus('جاي'), STATUS.FUTURE, 'جاي سقطت مجهولة');
  assert.equal(normalizeStatus('جاية'), STATUS.FUTURE, 'جاية سقطت مجهولة');
  assert.equal(computeStreak(10, ['ما حضرش الفجر']).streak, 0, 'غياب الفجر لم يصفّر السلسلة');
});

test('حارس الخطة 18:56: نفي غياب مصري وغياب سببي دارج لا يسقطان مجهولين', () => {
  for (const s of ['غير غايب', 'غير غايبة', 'مش متغيب', 'مش متغيبة', 'ما غابتش', 'متواجدون', 'حاضر الفجر']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['مش متواجد', 'غير متواجدة', 'غائب الفجر', 'فاته الفجر', 'نام عن الفجر', 'راحت عليه']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' بلا حماية غياب');
  }
  assert.equal(computeStreak(5, ['حاضر', 'فاته الفجر', 'حاضر']).streak, 1, 'فاته الفجر لم تصفّر السلسلة');
});

test('حارس الخطة 19:26: متواجد مؤنث/جمع وغياب سببي مؤنث وتغليف Markdown وتكرار ثلاثي', () => {
  for (const s of ['متواجده', 'متواجدات', 'متواجدين', 'متواجدان', 'حضرت الفجر', 'حاضرة الفجر', 'حضروا الفجر', 'ليس غائب', 'ليست غائبة', 'مش غايبين', 'غير غائبين', 'ما غابوش', 'لم يغب', 'لم يغيبوا', 'ما غاب']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['غير متواجد', 'مش متواجدة', 'مش متواجده', 'فاتها الفجر', 'نامت عن الفجر', 'راحت عليها', 'غائبة الفجر', 'غايبة الفجر', 'ما حضرتش الفجر', 'مش حاضرة الفجر', 'غير حاضرة الفجر', 'فاتهم الفجر', 'ناموا عن الفجر', 'راحت عليهم']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  assert.equal(normalizeStatus('**حاضر**'), STATUS.PRESENT, 'تغليف Markdown سقط مجهولًا');
  assert.equal(normalizeStatus('*غائب*'), STATUS.ABSENT, 'تغليف Markdown سقط مجهولًا');
  assert.equal(normalizeStatus('__حاضر__'), STATUS.PRESENT, 'تغليف Markdown سقط مجهولًا');
  assert.equal(normalizeStatus('~~غائب~~'), STATUS.ABSENT, 'تغليف Markdown سقط مجهولًا');
  assert.equal(normalizeStatus('`حاضر`'), STATUS.PRESENT, 'تغليف كود سقط مجهولًا');
  assert.equal(normalizeStatus('- حاضر'), STATUS.PRESENT, 'بادئة قائمة سقطت مجهولة');
  assert.equal(normalizeStatus('• غائب'), STATUS.ABSENT, 'بادئة قائمة سقطت مجهولة');
  assert.equal(normalizeStatus('حاضر -'), STATUS.PRESENT, 'لاحقة قائمة سقطت مجهولة');
  assert.equal(normalizeStatus('حاضر حاضر حاضر'), STATUS.PRESENT, 'تكرار ثلاثي سقط مجهولًا');
  assert.equal(normalizeStatus('غائب غائب غائب'), STATUS.ABSENT, 'تكرار ثلاثي سقط مجهولًا');
  assert.equal(normalizeStatus('حاضر غائب حاضر'), null, 'تكرار متعارض قُبل');
});

test('حارس الخطة 19:56: مثنى متواجد وغياب جمع مؤنث وناقص مؤنث لا تسقط مجهولة', () => {
  for (const s of ['متواجدتان', 'متواجدتين', 'متواجدا', 'حضرن الفجر', 'حاضرات الفجر', 'لم تغب', 'ما غابت', 'مش غائبات', 'متواجد الفجر']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['مش متواجدون', 'غير متواجدات', 'غائبون الفجر', 'غائبات الفجر', 'فاتهن الفجر', 'نامن عن الفجر', 'راحت عليهن', 'مش حاضر الفجر', 'غير حاضر الفجر']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  for (const s of ['غير مسجلة', 'لم تسجل']) {
    assert.equal(normalizeStatus(s), STATUS.MISSING, s + ' سقطت مجهولة');
  }
});

test('حارس الخطة 20:26: تكرار رباعي ومفردات صلاة/جداول لا تسقط مجهولة', () => {
  for (const s of ['غائب غائب غائب غائب', 'غير حاضر غير حاضر غير حاضر غير حاضر', 'ما صلاش', 'مصلتش', '☒', 'a', 'missed', 'overslept']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  for (const s of ['حاضر حاضر حاضر حاضر', 'صلى', 'صلت الفجر', 'p', 'attended', 'prayed']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('☐'), STATUS.MISSING, '☐ سقطت مجهولة');
  assert.equal(normalizeStatus('حاضر غائب حاضر غائب'), null, 'تكرار متعارض قُبل');
});

test('حارس الخطة 21:26: صلى جماعة وما قامش لا تسقطان مجهولتين', () => {
  for (const s of ['صلى جماعة', 'صلت جماعة', 'حضر الصلاة', 'أدى الفجر', 'أدت الفجر', 'صلاها', 'مصلي', 'مصلية']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['ما قامش', 'ما قامتش', 'تأخر عن الفجر', 'تأخرت عن الفجر']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' انقلبت حاضرًا مؤقتًا');
  }
});

test('حارس الخطة 21:56: جمع صلاة ولاحقة الفجر بالأسطح', () => {
  for (const w of ['صلوا جماعة', 'صلوا الفجر', 'حضروا الصلاة', 'أدوا الفجر', 'صلوها', 'مصليين', 'مصليات', 'قام للفجر', 'قامت للفجر', 'صلى في المسجد', 'صلت في المسجد', 'صلى الفجر جماعة', 'حضر صلاة الفجر']) {
    assert.equal(normalizeStatus(w), 'present', `حضور جمع/لاحقة سقط مجهولًا: ${w}`);
  }
  for (const w of ['ما صلوش', 'مصلوش', 'ما قاموش', 'تأخروا عن الفجر', 'نايم', 'نايمة', 'ما صلاش الفجر', 'مصلاش الفجر', 'ما صلتش الفجر', 'ما صلوش الفجر']) {
    assert.equal(normalizeStatus(w), 'absent', `غياب جمع/لاحقة انقلب حاضرًا: ${w}`);
  }
});

test('حارس الخطة 22:26: علامة شك ملزوقة مجهولة ومركّبات ☒/☐ معروفة', () => {
  for (const s of ['حاضر؟', 'غائب؟', 'حاضر...', 'غائب…', 'present?']) {
    assert.equal(normalizeStatus(s), null, s + ' قُرئت يقينًا');
  }
  assert.equal(normalizeStatus('؟'), STATUS.MISSING, '؟ وحدها ناقص');
  assert.equal(normalizeStatus('غائب ☒'), STATUS.ABSENT, 'غائب ☒ سقطت مجهولة');
  assert.equal(normalizeStatus('☒☒'), STATUS.ABSENT, '☒☒ سقطت مجهولة');
  assert.equal(normalizeStatus('ناقص ☐'), STATUS.MISSING, 'ناقص ☐ سقطت مجهولة');
  assert.equal(normalizeStatus('☐☐'), STATUS.MISSING, '☐☐ سقطت مجهولة');
});

test('حارس الخطة 22:56: حالة مركّبة بمكوّنين معروفين لا تسقط مجهولة', () => {
  assert.equal(normalizeStatus('غائب عن الفجر'), STATUS.ABSENT, 'غائب عن الفجر انقلب حاضرًا');
  assert.equal(normalizeStatus('صلى الفجر في المسجد'), STATUS.PRESENT, 'صلى الفجر في المسجد سقطت مجهولة');
  assert.equal(normalizeStatus('لم يغب عن الفجر'), STATUS.PRESENT, 'لم يغب عن الفجر سقطت مجهولة');
  assert.equal(normalizeStatus('مش حاضر في المسجد'), STATUS.ABSENT, 'مش حاضر في المسجد انقلب حاضرًا');
  assert.equal(normalizeStatus('حاضر غائب عن الفجر'), null, 'متعارض مركّب قُبل يقينًا');
});

test('حارس الخطة 23:26: حشو ظرف وضمير وتعريف حول الحالة معروف', () => {
  for (const s of ['غائب اليوم', 'اليوم غائب', 'هو غائب', 'هي غائبة', 'الغائب', 'هو غير حاضر']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  for (const s of ['حاضر اليوم', 'اليوم حاضر', 'الحاضر', 'اليوم مش غايب']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('حاضر غائب اليوم'), null, 'متعارض بحشو قُبل يقينًا');
});

test('حارس الخطة 23:26: فجوة يوم واحد في مسار over-cap تُحسب (طفرة M1)', () => {
  const r = computeStreaks([{ id: 1, name: 'سليم', baseStreak: 0 }],
    { '1900-01-01': { 1: 'present' }, '1900-01-03': { 1: 'present' }, '2001-01-01': { 1: 'present' } });
  assert.equal(r['1'].streak, 36891, 'فجوة يوم واحد سقطت من سلسلة over-cap');
  assert.equal(r['1'].provisionalDays, 36888, 'أيام مؤقتة over-cap ناقصة يومًا');
});

test('حارس الخطة 23:56: حشو مصري وموقّع ملزوق وفارسية', () => {
  for (const s of ['غايب النهارده', 'النهارده غايب', 'غائبة النهاردة']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  assert.equal(normalizeStatus('حاضر النهارده'), STATUS.PRESENT, 'حاضر النهارده سقطت');
  assert.equal(normalizeStatus('-1'), null, '-1 قُرئت حاضرًا');
  assert.equal(normalizeStatus('-0'), null, '-0 قُرئت غائبًا');
  assert.equal(normalizeStatus('- غائب'), STATUS.ABSENT, 'بند قائمة سقط');
  assert.equal(normalizeStatus('۱'), STATUS.PRESENT, '۱ مجهولة');
  assert.equal(normalizeStatus('۰'), STATUS.ABSENT, '۰ مجهولة');
  assert.equal(normalizeStatus('حاضر غائب النهارده'), null, 'متعارض بحشو مصري قُبل');
});

test('حارس الخطة 00:56: ضمير متكلم وكان وموقّع مغلَّف لا يسقطون', () => {
  for (const s of ['أنا غايب', 'إحنا غايبين', 'كان غايب', 'كانت غائبة']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فلا تصفير');
  }
  for (const s of ['انا حاضر', 'احنا حاضرين', 'أنا حاضرة', 'نحن حاضرون']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('(-1)'), null, '(-1) انقلبت حاضرًا');
  assert.equal(normalizeStatus('-1.'), null, '-1. انقلبت حاضرًا');
  assert.equal(normalizeStatus('(+1)'), STATUS.PRESENT, '(+1) سقطت');
  assert.equal(normalizeStatus('أنا حاضر غائب'), null, 'متعارض بضمير قُبل يقينًا');
});

test('حارس الخطة 01:26: كنت/أكيد/طبعًا وعن صلاة الفجر وعمق تركيب لا يسقطون', () => {
  for (const s of ['كنت غائب', 'كنا غائبين', 'كنتم غائبين', 'أنا كنت غائب', 'أكيد غائب', 'غائب أكيد', 'غائب عن صلاة الفجر', 'تأخر عن صلاة الفجر', 'غبنا']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
  for (const s of ['كنت حاضر', 'طبعا حاضر', 'حاضر طبعا', 'حضرنا', 'حضرن', 'صلينا الفجر']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('أنا كان هو غائب اليوم في المسجد'), STATUS.ABSENT, 'تركيب عميق اختلف عن SQL');
  assert.equal(normalizeStatus('حاضر غائب أكيد'), null, 'متعارض بأكيد قُبل يقينًا');
});

test('حارس الخطة 01:56: نام/فاته/أدى وفعلا وخلاص وفاصلة داخلية لا تسقط', () => {
  for (const s of ['نام عن صلاة الفجر', 'نامت عن صلاة الفجر', 'فاته صلاة الفجر', 'فاتها صلاة الفجر', 'فعلا غائب', 'غائب فعلًا', 'خلاص غائب', 'لسه ما حضرش', 'لسه محضرش', 'غائب، أكيد', 'أكيد، غائب']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
  for (const s of ['أدى صلاة الفجر', 'أدت صلاة الفجر', 'فعلا حاضر', 'حاضر خلاص']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('حاضر غائب فعلا'), null, 'متعارض بفعلا قُبل يقينًا');
});

test('حارس الخطة 02:26: ماجاش ولواحق توكيد وخلط حشو×لاحقة بعمق SQL', () => {
  for (const s of ['ماجاش', 'لسه ماجاش', 'غائب خالص', 'غائب نهائيا', 'هو هو هو هو هو غائب اليوم اليوم اليوم اليوم اليوم']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
  for (const s of ['حاضر جدا', 'حاضر أوي', 'حاضر تماما', 'حضر متأخر', 'جه متأخر', 'صلى متأخر', 'حاضر بدري']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  assert.equal(normalizeStatus('حاضر تقريبًا'), null, 'شك تقريبًا قُبل يقينًا');
});
test('حارس الخطة 03:56: فواصل حالة ؛ : وشرطة محاطة لا تسقط', () => {
  for (const s of ['غائب؛ أكيد', 'غائب: أكيد', 'غائب - أكيد', 'غائب; أكيد']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
  assert.equal(normalizeStatus('حاضر؛ غائب'), null, 'متعارض بفاصلة منقوطة قُبل يقينًا');
});

test('حارس الخطة 08:26: لسه حشو ولاحقة بلا كسر لسه جاي', () => {
  // مراجعة 08:26: «لسه غائب» سقطت مجهولة فانقلبت حاضرًا بلا تأكيد
  // رغم أن «لسه ما حضرش» و«لسه جاي» معروفتان.
  for (const s of ['لسه غائب', 'لسه نايم', 'لسه ما قامش', 'غائب لسه', 'نايم لسه']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, `${s} سقطت مجهولة`);
  }
  assert.equal(normalizeStatus('لسه حاضر'), STATUS.PRESENT);
  assert.equal(normalizeStatus('لسه جاي'), STATUS.FUTURE ?? 'future', 'لسه جاي انكسرت بالحشو');
  assert.equal(normalizeStatus('لسه ما حضرش'), STATUS.ABSENT);
});

test('حارس الخطة 09:56: الصبح لاحقة ونام بدري ملتبسة ورمز ثلاثي بمسافات فوق السقف', () => {
  for (const s of ['حضر الصبح', 'صلى الصبح', 'حاضر الصبح', 'أدرك الفجر', 'لحق الفجر', 'صلى معانا', 'حضر معانا', 'قام صلى', 'here', 'checked in', 'present at fajr', 'attended fajr']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['نام عن الصبح', 'غائب الصبح', 'ما صلاش الصبح', 'فاتها الصبح', 'لم يأت', 'لم تأت', 'ما لحقش الفجر', 'غاب عنا', 'no-show', 'noshow', 'missed fajr']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
  for (const s of ['نام بدري', 'نايم بدري', 'نام متأخر', 'صحي متأخر', 'قام متأخر', '❌ ❌ ❌', '✅ ✅ ✅']) {
    assert.equal(normalizeStatus(s), null, s + ' حُسمت يقينًا وهي ملتبسة/فوق السقف');
  }
  assert.equal(normalizeStatus('حاضر متأخر'), STATUS.PRESENT, 'حاضر متأخر انكسرت باستثناء النوم');
  assert.equal(normalizeStatus('غائب بدري'), STATUS.ABSENT, 'غائب بدري انكسرت باستثناء النوم');
  assert.equal(normalizeStatus('❌❌'), STATUS.ABSENT, 'رمز مضاعف انكسر بسقف الثلاثي');
  assert.equal(normalizeStatus('حاضر حاضر حاضر'), STATUS.PRESENT, 'تكرار كلمة ثلاثي انكسر بسقف الرمز');
});

test('حارس الخطة 10:26: راح/ما راحش المسجد صيغ معروفة', () => {
  for (const s of ['راح المسجد', 'راحت المسجد', 'نزل المسجد', 'نزلت المسجد', 'أدرك الجماعة', 'أدركت الجماعة']) {
    assert.equal(normalizeStatus(s), STATUS.PRESENT, s + ' سقطت مجهولة');
  }
  for (const s of ['ما راحش', 'ماراحش', 'ما راحتش', 'مراحتش', 'فاتته الجماعة', 'فاتتها الجماعة']) {
    assert.equal(normalizeStatus(s), STATUS.ABSENT, s + ' سقطت مجهولة فانقلبت حاضرًا');
  }
});
