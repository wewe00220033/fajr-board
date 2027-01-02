import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// اختبارات عقد/توصيف لبنود AGREEMENT.md: هدفها إن أي تعديل يكسر بندًا
// متفقًا عليه يقع هنا قبل النشر، مش إنها تستبدل التجربة الحية على الموقع.
const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

const agreement = read('AGREEMENT.md');
const coverage = JSON.parse(read('test/agreement-coverage.json'));
const tasks = JSON.parse(read('سجل-الشغل/tasks.json'));
const indexHtml = read('index.html');
const appJs = read('app.js');
const stylesCss = read('styles.css');
const serviceWorker = read('sw.js');
const botJs = read('worker/src/bot.js');
const pagesWorkflow = read('.github/workflows/pages.yml');
const workerPackage = JSON.parse(read('worker/package.json'));
const setupMd = read('SETUP.md');
const readmeMd = read('README.md');
// اكتشاف ديناميكي: ملف اختبار جديد فيه skip كان بيشتغل في CI والحارس أعمى عنه
// لأن القائمة كانت مكتوبة يدويًا (مراجعة 00:26).
const allTestSources = ['test', 'worker/test']
  .flatMap((dir) =>
    readdirSync(new URL(`${dir}/`, root))
      .filter((name) => name.endsWith('.test.mjs'))
      .sort()
      .map((name) => read(`${dir}/${name}`)),
  )
  .join('\n');
// جرد الحارس أوسع من نمط المشغّل: ملف *.spec أو متداخل كان بيختفي من
// CI ومن الحارس معًا بنفس العمى (تدريب ذاتي 04:56).
function walkTestFiles(dir) {
  return readdirSync(new URL(`${dir}/`, root), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walkTestFiles(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
  );
}
const strayTestFiles = walkTestFiles('.')
  .filter((f) => !f.startsWith('./.git/') && !f.includes('/node_modules/') && !f.startsWith('./_site/')) // ملف اختبار في shared/ أفلت من الحارس وCI معًا (مراجعة 09:26)
  .map((f) => f.replace(/^\.\//, ''))
  .filter((f) => /\.(test|spec)\.[cm]?[jt]s$/.test(f))
  .filter((f) => !/^(test|worker\/test)\/[^/.][^/]*\.test\.mjs$/.test(f)); // ملف مخفي .x.test.mjs يُعدّ ولا يُنفَّذ في CI (مراجعة 00:26)
const schemaSql = read('worker/schema.sql');
const gitignore = read('.gitignore');
const workerIndex = read('worker/src/index.js');
const wranglerToml = read('worker/wrangler.toml');

function section(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing section start: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `missing section end: ${endMarker}`);
  return source.slice(start, end);
}

function cssVariable(name) {
  const match = stylesCss.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(match, `missing CSS variable --${name}`);
  return match[1].toLowerCase();
}

function luminance(hex) {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(first, second) {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

test('حارس الخطة: كل بند اتفاق مربوط بدليل أو فجوة مفتوحة', () => {
  const agreementItems = [...agreement.matchAll(/^- \[[ x]\] (.+)$/gm)].map((match) => match[1].trim());
  // حذف بند من الاتفاق والخريطة معًا كان بيعدّي لأن المقارنة اتساق داخلي
  // بس (طفرة M1 وتدريب ذاتي 00:56): الجرد رتيب لا ينقص صامتًا، وأي حذف
  // مقصود يمر بتعديل الحد ده صراحة مع سبب وقرار.
  assert.ok(agreementItems.length >= 8, `بنود الاتفاق نقصت: ${agreementItems.length} < 8`);
  assert.deepEqual(
    coverage.items.map((item) => item.agreement),
    agreementItems,
    'AGREEMENT.md وخريطة التغطية اختلفوا: حدّث test/agreement-coverage.json في نفس التعديل',
  );

  const openStates = new Set(['مفتوح', 'شغال', 'متأجل']);
  for (const item of coverage.items) {
    assert.ok(Array.isArray(item.evidence) && item.evidence.length > 0, `بند بلا دليل: ${item.agreement}`);
    for (const evidence of item.evidence) {
      if (evidence.kind === 'automated') {
        const at = allTestSources.indexOf(`test('${evidence.test}'`);
        assert.notEqual(at, -1, `الدليل الآلي غير موجود فعليًا: ${evidence.test}`);
        // وجود الاسم مش دليل: جسم الاختبار (لحد الاختبار اللي بعده) لازم فيه assert
        // فعلي، وإلا تفريغ الاختبار يعدّي البوابة وهي خضراء (تسرب اتثبت بطفرة).
        const next = allTestSources.indexOf("\ntest('", at + 1);
        const body = allTestSources.slice(at, next === -1 ? undefined : next);
        assert.match(body, /assert\./, `اختبار الدليل أجوف بلا assert: ${evidence.test}`);
      } else if (evidence.kind === 'live') {
        assert.ok(evidence.procedure?.trim(), `إجراء حي فارغ لبند: ${item.agreement}`);
      } else if (evidence.kind === 'gap') {
        const task = tasks.tasks.find((candidate) => candidate.id === evidence.taskId);
        assert.ok(task, `فجوة مربوطة بمهمة غير موجودة: ${evidence.taskId}`);
        assert.ok(openStates.has(task.state), `الفجوة لسه مفتوحة لكن المهمة ${task.id} حالتها ${task.state}`);
        assert.ok(evidence.description?.trim(), `فجوة بلا وصف لبند: ${item.agreement}`);
      } else {
        assert.fail(`نوع دليل غير معروف (${evidence.kind}) لبند: ${item.agreement}`);
      }
    }
  }
});

test('الاتفاق: الغامق افتراضي واختيار الثيم بيتحفظ', () => {
  // قلب dir لـltr كان بيعدّي: الواجهة العربية كلها تنقلب والاختبارات خضراء (طفرة 02:26)
  assert.match(indexHtml, /<html lang="ar" dir="rtl" data-theme="dark">/);
  assert.match(indexHtml, /id="themeBtn"/);
  assert.match(appJs, /localStorage\.getItem\('fajr-theme'\)/);
  assert.match(appJs, /localStorage\.setItem\('fajr-theme', next\)/);
  assert.match(appJs, /dataset\.theme === 'dark' \? 'light' : 'dark'/);
});

test('الاتفاق: ألوان الحالات ثابتة ومتباينة ومربوطة بالشارات والخلايا', () => {
  const expected = {
    present: ['#137333', '#ffffff'],
    absent: ['#8f1d1d', '#ffffff'],
    missing: ['#f5c518', '#1a1a1a'],
    standing: ['#1e40af', '#ffffff'],
    today: ['#be185d', '#ffffff'],
    upcoming: ['#374151', '#ffffff'],
  };

  for (const [state, [background, foreground]] of Object.entries(expected)) {
    assert.equal(cssVariable(`${state}-bg`), background, `${state} background changed`);
    assert.equal(cssVariable(`${state}-fg`), foreground, `${state} foreground changed`);
    assert.ok(
      contrastRatio(background, foreground) >= 4.5,
      `${state} contrast ${contrastRatio(background, foreground).toFixed(2)} is below 4.5`,
    );
    assert.match(
      stylesCss,
      new RegExp(`\\.badge-${state}\\s*\\{[^}]*background: var\\(--${state}-bg\\);[^}]*color: var\\(--${state}-fg\\);`),
      `badge-${state} is not wired to its state colors`,
    );
  }

  for (const state of ['present', 'absent', 'missing', 'upcoming']) {
    assert.match(
      stylesCss,
      new RegExp(`td\\.cell-${state}\\s*\\{[^}]*background: var\\(--${state}-bg\\);[^}]*color: var\\(--${state}-fg\\);`),
      `cell-${state} is not wired to its state colors`,
    );
  }

  assert.match(appJs, /badge\('standing', '◎ واقف هنا'\)/);
  assert.match(appJs, /badge\('today', '☀ النهاردة'\)/);
  assert.match(appJs, /badge\('missing', '⚠ ناقص ؟'\)/);
  assert.match(appJs, /'cell cell-present', n === null \? '✓' : String\(n\)/);
  assert.match(appJs, /'cell cell-absent', 'غائب #'/);
  assert.match(appJs, /'cell cell-upcoming', status \? 'لسه جاي ⚠' : 'لسه جاي'/);
});

test('الاتفاق: الجدول يبدأ من أول يوم مسجل', () => {
  const knownStart = section(appJs, 'function knownStart()', 'function isBeforeStart');
  assert.match(knownStart, /recordDates\(\)/);
  assert.match(knownStart, /dates\[0\]/);
  assert.match(appJs, /Object\.keys\(state\.records\)\.filter\(isValidKey\)\.sort\(\)/);

  const tableRange = section(appJs, 'function tableRange()', 'function renderTable()');
  assert.match(tableRange, /const ks = knownStart\(\);/);
  assert.match(tableRange, /state\.showAll \|\| ks > windowStart/);
  assert.doesNotMatch(tableRange, /addDays\(start,\s*-/);

  const renderTable = section(appJs, 'function renderTable()', 'function streakAt');
  assert.match(renderTable, /for \(let date = displayStart; date <= end/); // النافذة تنتهي عند الأحدث (مراجعة 20:56)
});

test('الاتفاق: أزرار التسجيل والمسح موجودة للمشرف في الموقع والبوت', () => {
  assert.match(indexHtml, /id="allPresentBtn" data-admin-only/);
  assert.match(indexHtml, /id="clearDayBtn" data-admin-only/);
  assert.match(appJs, /status: 'present'/);
  assert.match(appJs, /status: 'absent'/);
  assert.match(appJs, /status: null/);
  assert.match(appJs, /document\.querySelectorAll\('\[data-admin-only\]'\)/);

  assert.match(botJs, /حاضر ✓`, `set:\$\{date\}:\$\{p\.id\}:present:\$\{cur\}:\$\{expected\}`/);
  assert.match(botJs, /غائب #', `set:\$\{date\}:\$\{p\.id\}:absent:\$\{cur\}:\$\{expected\}`/);
  assert.match(botJs, /مسح ؟', `set:\$\{date\}:\$\{p\.id\}:none:\$\{cur\}:\$\{expected\}`/);
  assert.match(botJs, /DELETE FROM records WHERE CAST\(date AS TEXT\) = \? AND \(participant_id = \? OR CAST\(participant_id AS TEXT\) = CAST\(\? AS TEXT\)\)/); // تاريخ BLOB يُمسح (مراجعة 03:56)
  assert.ok((botJs.match(/if \(!canEdit\(user\)\)/g) ?? []).length >= 4, 'bot edit actions must stay permission-gated');
});

test('الاتفاق: الناقص يفضل ؟ ومش غياب', () => {
  const isMissingDay = section(appJs, 'function isMissingDay(date)', 'function isCompleteDay');
  assert.match(isMissingDay, /state\.participants\.some\(\(p\) => !statusOn\(date, p\.id\)\)/);
  assert.match(appJs, /'cell cell-missing', 'ناقص ؟'/);
  assert.match(appJs, /الناقص مش بيتحول غياب لوحده/);
  assert.match(indexHtml, /badge-missing">ناقص ؟<\/span> لسه ما اتسجلش، ومش غياب/);
});

test('الاتفاق: الكل حاضر واليوم اللي بعده وأقدم ناقص موجودين ومربوطين', () => {
  for (const id of ['allPresentBtn', 'nextMissingBtn', 'oldestMissingBtn']) {
    assert.match(indexHtml, new RegExp(`id="${id}"`), `${id} missing from index.html`);
    assert.match(appJs, new RegExp(`\\$\\('${id}'\\)\\.addEventListener\\('click'`), `${id} has no click handler`);
  }
  assert.match(appJs, /findNextMissingAfter\(state\.selected\)/);
  assert.match(appJs, /const oldest = findOldestMissing\(\);/);
  assert.match(appJs, /\.map\(\(p\) => \(\{ date: state\.selected, participantId: p\.id, status: 'present' \}\)\)/);
  // قلب اتجاه prev/next كان بيعدّي: وجود الزرار وربطه مش دليل اتجاهه (طفرة M2)
  assert.match(appJs, /\$\('prevDayBtn'\)\.addEventListener\('click', \(\) => selectDate\(addDays\(state\.selected, -1\)/);
  assert.match(appJs, /\$\('nextDayBtn'\)\.addEventListener\('click', \(\) => selectDate\(addDays\(state\.selected, 1\)/);
  assert.match(appJs, /\$\('todayBtn'\)\.addEventListener\('click', \(\) => selectDate\(state\.today/);
});

test('حارس الخطة: نسخة كاش الواجهة وروابط الأصول متطابقة', () => {
  const stylesVersion = indexHtml.match(/styles\.css\?v=(\d+)/)?.[1];
  const appVersion = indexHtml.match(/app\.js\?v=(\d+)/)?.[1];
  const cacheVersion = serviceWorker.match(/const CACHE = 'fajr-board-v(\d+)';/)?.[1];
  assert.ok(stylesVersion && appVersion && cacheVersion, 'frontend cache version markers are missing');
  assert.equal(appVersion, stylesVersion);
  assert.equal(cacheVersion, stylesVersion);
});

test('حارس الخطة: النشر مربوط باختبارات الاتفاق والـworker', () => {
  assert.match(pagesWorkflow, /name: Agreement contract tests/);
  // سطر run مثبت لآخره: لاحقة || true كانت بتلغي البوابة وتعدّي كبادئة (طفرة M1)
  assert.match(pagesWorkflow, /run: node --test "test\/\*\.test\.mjs"\s*$/m);
  assert.doesNotMatch(pagesWorkflow, /\|\|\s*true|;\s*true/);
  assert.match(pagesWorkflow, /name: Worker tests \(streaks \+ reminders\)/);
  assert.match(pagesWorkflow, /working-directory: worker/);
  assert.match(pagesWorkflow, /deploy:\n    needs: \[test, test-tz\]/);
  // سطر واحد continue-on-error يلغي البوابة رغم needs: test
  assert.doesNotMatch(pagesWorkflow, /continue-on-error/);
  // وif: false على خطوة اختبارات يلغيها بنفس الهدوء (تسرب مراجعة 23:56)
  assert.doesNotMatch(pagesWorkflow, /if:\s*false/);
  // غياب أسرار الإعداد ما ينشرش وضعًا تجريبيًا فوق الموقع الحي
  assert.match(pagesWorkflow, /refusing to deploy demo mode/);
  assert.match(pagesWorkflow, /test -f _site\/config\.js/);
  // نشر يدوي من فرع تجريبي ما ينشرش فوق الحي، وصلاحيات النشر في job النشر بس
  assert.match(pagesWorkflow, /if: github\.ref == 'refs\/heads\/main'/);
  const testJob = section(pagesWorkflow, '  test:', '  test-tz:');
  assert.doesNotMatch(testJob, /pages: write|id-token: write/);
  // تعطيل البوابة من باب الـtrigger: paths-ignore شاملة تخلي الـworkflow
  // ما يشتغلش أصلًا وكل نصوص البوابة سليمة (طفرة M5)
  assert.doesNotMatch(pagesWorkflow, /paths-ignore|branches-ignore|^\s+paths:/m);
  assert.match(pagesWorkflow, /on:\n  push:\n    branches: \[main\]\n  pull_request:\n  workflow_dispatch:/);
  // مجموعة تزامن واحدة لكل المراجع: تشغيل فرع تجريبي ممكن يبتلع نشر main
  // المعلّق (مراجعة 00:56)؛ المجموعة لكل مرجع على حدة.
  assert.match(pagesWorkflow, /group: pages-\$\{\{ github\.ref \}\}/);
  // قلب cancel-in-progress لـtrue كان بيعدّي: دفع جديد يلغي نشرًا جاريًا
  // في منتصفه فيفضل الحي على نسخة قديمة (طفرة 02:26)
  assert.match(pagesWorkflow, /cancel-in-progress: false/);
});

test('حارس الخطة: توصيل التذكير والمصادقة مربوطين فعليًا مش دوال بس', () => {
  // شكل cron مضبوط بالحرف: أي cron سنوي/نادر يلغي التذكير اليومي ويعدّي regex عام
  assert.match(wranglerToml, /crons = \["0 \* \* \* \*"\]/, 'cron التذكير لازم يفضل كل ساعة');
  assert.match(workerIndex, /async scheduled\(event, env, ctx\)/);
  assert.match(workerIndex, /runReminders\(env,/, 'scheduled مش بينادي runReminders');
  assert.match(workerIndex, /safeEqual\(viewToken, envSecret\(env\.VIEW_TOKEN\)\)/);
  assert.match(workerIndex, /safeEqual\(bearerToken\(request\), envSecret\(env\.ADMIN_TOKEN\)\)/);
  // خطأ مضيف في ALLOWED_ORIGIN يكسر CORS فالواجهة تقع في التجريبي بصمت (طفرة M4)
  assert.match(wranglerToml, /ALLOWED_ORIGIN = "https:\/\/wewe00220033\.github\.io"/);
  assert.match(wranglerToml, /BOARD_URL = "https:\/\/wewe00220033\.github\.io\/fajr-board\/"/);
  // بذرة قاعدة جديدة: تغيير base_streak كان بيعدّي لأن لا اختبار يقرأ schema (طفرة M3)
  const schema = read('worker/schema.sql');
  assert.match(schema, /\(1, 'سليم',\s+17, 1, 1\)/);
  assert.match(schema, /\(2, 'أحمد',\s+15, 2, 1\)/);
  assert.match(schema, /\(3, 'كارما', 15, 3, 1\)/);
  assert.match(schema, /\('showTable',\s+'1'\)/);
  // حذف PRIMARY KEY كان بيعدّي: ON CONFLICT في البوت يرمي في قاعدة
  // جديدة/مستعادة فكل تسجيل يفشل (طفرة 02:26)؛ القيود اللي الكود
  // معتمد عليها مثبّتة زي البذرة
  assert.match(schema, /PRIMARY KEY \(date, participant_id\)/);
  assert.match(schema, /PRIMARY KEY \(date, slot\)/);
  assert.match(schema, /CHECK \(status IN \('present', 'absent'\)\)/);
});

test('حارس الخطة: نشر الـworker اليدوي مربوط بالاختبارات قبل wrangler', () => {
  // بوابة Pages في CI ما بتحميش نشر الـworker اليدوي؛ لازم أمر النشر نفسه
  // يشغّل الاختبارات الأول ويقف عند أي فشل قبل ما يوصل لـwrangler.
  assert.equal(
    workerPackage.scripts.deploy,
    'node --test "test/*.test.mjs" && node --test "../test/*.test.mjs" && wrangler deploy',
  );
  assert.match(setupMd, /npm run deploy/);
  assert.doesNotMatch(setupMd, /^\s*wrangler deploy\s*$/m);
});

test('حارس الخطة: مفيش اختبار متخطي وعدد الاختبارات ما ينقصش', () => {
  // جسم مليان assert بس متخطي بيعدّي أخضر (طفرة تدريب ذاتي 23:56):
  // الخضراء من غير عدّ اللي اشتغل فعلًا مش دليل.
  // صيغ مكافئة (مسافات حول النقطة/وصول بالأقواس) كانت تفلت من النمط
  // النصي وتسكت اختبارًا أخضر (مراجعة 02:26 منفذة).
  const skipPattern = new RegExp('(?:test|it|describe|suite)\\s*(?:\\.\\s*(?:skip|todo|only)|\\[\\s*[\u0022\u0027\u0060](?:skip|todo|only)[\u0022\u0027\u0060]\\s*\\])\\s*\\(');
  assert.doesNotMatch(allTestSources, skipPattern, 'تخطي اختبار قرار صريح بمهمة مفتوحة مش تعديل صامت');
  const sp = 'sk' + 'ip';
  assert.match(`test . ${sp}('x')`, skipPattern, 'نمط التخطي ما بيمسكش المسافات');
  assert.match(`test['${sp}']('x')`, skipPattern, 'نمط التخطي ما بيمسكش الوصول بالأقواس');
  // التخطي بخيارات الاختبار بيخرج بصفر والتعريف محسوب في الحد الأدنى
  // (مراجعة 00:56 بتحقق فعلي)؛ النص ده نفسه لازم ما يطابقش النمط.
  const skipOption = new RegExp('\\{\\s*\\[?\\s*[\\u0022\\u0027\\u0060]?(skip|todo)[\\u0022\\u0027\\u0060]?\\s*\\]?\\s*:\\s*(?!(?:false|undefined)\\b)[^\\s},]'); // قيمة truthy غير true (1/!0) أفلتت وأسكتت اختبارًا بصفر (مراجعة 11:26)
  assert.doesNotMatch(allTestSources, skipOption, 'تخطي بخيارات الاختبار ممنوع زي test.skip بالظبط');
  assert.match(`{['${sp}']: true}`, skipOption, 'نمط خيار التخطي ما بيمسكش المفتاح المحسوب');
  assert.match(`{${sp}: 'reason'}`, skipOption, 'نمط خيار التخطي ما بيمسكش القيمة النصية');
  assert.match(`{${sp}: 1}`, skipOption, 'نمط خيار التخطي ما بيمسكش 1');
  assert.match(`{${sp}: !0}`, skipOption, 'نمط خيار التخطي ما بيمسكش !0');
  assert.doesNotMatch(`{${sp}: false}`, skipOption, 'false الصريحة اتحسبت تخطيًا');
  // only يُسكت بقية ملفه وعدّ التعريفات ثابت (مراجعة 14:26)
  const onlyPattern = new RegExp('(?:test|describe|it)' + '\\s*\\.\\s*only\\s*\\(');
  assert.doesNotMatch(allTestSources, onlyPattern, 'only ممنوع: بيخفي بقية اختبارات ملفه');
  const onlyOption = new RegExp('\\{\\s*only' + '\\s*:\\s*(?!(?:false|undefined)\\b)[^\\s},]'); // only بقيمة truthy (مراجعة 11:26)
  assert.doesNotMatch(allTestSources, onlyOption, 'only بخيارات الاختبار ممنوع زي test.only');
  // نقل اختبار داخل تعليق كتلي أبقى عدّ grep ثابتًا والمنفّذ ناقصًا
  // (مراجعة 11:26): لا تعليق كتلي في أول سطر بمصادر الاختبار، ولا
  // ذكر تأكيد داخل تعليق سطري يرضي أرضية التأكيدات النصية.
  assert.doesNotMatch(allTestSources, /^\s*\/\*/m, 'تعليق كتلي في مصدر اختبار قد يخفي اختبارًا عن المنفّذ ويرضي العدّ');
  assert.doesNotMatch(allTestSources, /^\s*\/\/.*assert\./m, 'ذكر تأكيد في تعليق يرضي أرضية التأكيدات بلا تنفيذ');
  const count = (allTestSources.match(/(^|\n)test\(['"`]/g) ?? []).length;
  assert.deepEqual(strayTestFiles, [], `ملفات اختبار بره نمط التنفيذ: ${strayTestFiles}`);
  // الحد مثبّت متقاطعًا في pages.yml: تخفيضه هنا وحده كان يعدّي أخضر
  // ويحذف لحد 45 اختبارًا بصمت (طفرة 05:56 تسربت).
  const floor = Number(pagesWorkflow.match(/FAJR_MIN_TESTS: "(\d+)"/)?.[1]);
  assert.equal(floor, 682, 'حد الاختبارات في pages.yml اختلف عن حد ملف الاختبار');
  assert.ok(count >= floor, `عدد الاختبارات نقص: ${count} < ${floor}`);
  // backtick داخل نمط grep في run كان يكسر shell في CI فالنشر واقف من
  // v39 رغم خضرة المحلي (اكتُشف 13:26 بفحص حي): لا backtick في workflows.
  assert.ok(!pagesWorkflow.includes('`'), 'backtick في pages.yml يكسر خطوة العدّ في CI');
});

test('حارس الخطة: عناصر الواجهة موجودة وعقد API بين الطرفين متطابق', () => {
  // حذف زرار واحد (nextDayBtn) كان بيعدّي ويرمي TypeError يوقف ربط كل الأحداث
  const ids = [...new Set([...appJs.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.match(indexHtml, new RegExp(`id="${id}"`), `app.js بينده $('${id}') ومش موجود في index.html`);
  }
  // تغيير مسار في طرف واحد كان بيعدّي والطرفين خضر (طفرة /api/records)
  const clientPaths = [...new Set([...appJs.matchAll(/state\.apiBase \+ '(\/api\/[^'?]+)/g)].map((m) => m[1]))];
  const serverPaths = new Set([...workerIndex.matchAll(/url\.pathname === '([^']+)'/g)].map((m) => m[1]));
  assert.ok(clientPaths.length >= 2, 'مسارات API في الواجهة اختفت');
  for (const path of clientPaths) {
    assert.ok(serverPaths.has(path), `الواجهة بتنده ${path} والخادم ما يعرفوش`);
  }
  // شروط دلالية كانت بتتقلب وتعدّي لأن النصوص المثبتة فضلت موجودة (طفرات 23:56)
  assert.match(appJs, /\.filter\(\(p\) => statusOn\(state\.selected, p\.id\) !== 'present'\)/, 'فلتر الكل حاضر اتقلب');
  assert.match(appJs, /dataset\.theme = savedTheme === 'light' \? 'light' : 'dark'/, 'ثيم محفوظ غريب يكسر غامق افتراضيًا');
  assert.match(appJs, /else if \(status === 'absent'\) cell = el\('td', 'cell cell-absent', 'غائب #'\)/, 'فرع غائب في الجدول اتغيّر');
  assert.doesNotMatch(appJs, /!status && date/, 'الناقص بيتحول غائب في العرض');
});

test('حارس الخطة: عناصر head واستثناءات SW وقائمة أصول النشر مربوطة', () => {
  // حذف manifest كان بيعدّي لأن فحص العناصر بيغطي $('id') بس (طفرة M4)
  assert.match(indexHtml, /<link rel="manifest" href="manifest\.webmanifest">/);
  assert.match(indexHtml, /<link rel="icon" href="icons\/icon\.svg"/);
  assert.match(indexHtml, /<meta name="viewport"/);
  // حذف استثناء config.js كان بيخزّن التوكن في الكاش فتدويره ما يبانش (طفرة M5)
  assert.match(serviceWorker, /url\.origin !== self\.location\.origin/);
  assert.match(serviceWorker, /pathname\.endsWith\('\/config\.js'\)/);
  assert.match(serviceWorker, /pathname\.includes\('\/api\/'\)/);
  // أصل محلي جديد في index.html لازم يدخل قائمة نسخ النشر وكاش SW،
  // وإلا CI تنشر موقعًا مكسورًا والاختبارات خضراء (مراجعة 00:26).
  const localRefs = [...indexHtml.matchAll(/(?:href|src)="([^"#]+)"/g)]
    .map((m) => m[1].split('?')[0])
    .filter((ref) => !/^(https?:)?\/\//.test(ref) && ref !== 'config.js');
  assert.ok(localRefs.length >= 4);
  for (const ref of localRefs) {
    assert.ok(pagesWorkflow.includes(ref), `${ref} مش في قائمة نسخ النشر في pages.yml`);
    // ASSETS تحمل العنوان المرقم كاملًا (مراجعة 11:26) فالمطابقة هنا
    // على اسم الملف، والدقة الحرفية للعنوان في اختبار الأصول المسبقة.
    assert.ok(serviceWorker.includes(`'${ref}`), `${ref} مش في ASSETS بتاعة sw.js`);
  }
});

test('حارس الخطة: سجل المهام سليم بنيويًا وأسرار المحلي مستثناة من Git', () => {
  // عاملان متوازيان يخصصان نفس الرقم فيبقى الاستئناف غامضًا والاختبارات خضراء
  // (تدريب ذاتي 00:26): التفرد والحالات المعلنة شرط بنيوي في السجل نفسه.
  const ids = tasks.tasks.map((task) => task.id);
  assert.equal(new Set(ids).size, ids.length, 'أرقام مهام مكررة في tasks.json');
  for (const task of tasks.tasks) {
    assert.ok(Number.isInteger(task.id) && task.id > 0, `رقم مهمة غير صالح: ${task.id}`);
    assert.ok(task.title?.trim(), `مهمة ${task.id} بلا عنوان`);
    assert.ok(tasks.states.includes(task.state), `مهمة ${task.id} حالتها خارج القائمة: ${task.state}`);
  }
  // .secrets.local موجود فعليًا في الجذر وكان خارج قائمة الفحص، ونسخ
  // الأسرار الاحتياطية (.bak) لا تطابق أنماط الأصل (تدريب ذاتي 00:56)
  for (const pattern of ['.dev.vars', '.env', '.env.*', '.secrets.local', '.secrets*', '*.bak', '.wrangler/', '_site/', 'config.js']) {
    assert.ok(
      gitignore.split('\n').some((line) => line.trim() === pattern),
      `${pattern} مش مستثنى في .gitignore فيمكن يتلقط في commit بالغلط`,
    );
  }
});

test('حارس الخطة: ربط معالجات الواجهة وافتراضيات الفترة وصيغة التاريخ وهوية قاعدة الإنتاج', () => {
  // حذف سطر ربط زر التحديث كان بيعدّي: الزر موجود وشكله سليم بس ميت (طفرة 01:26)
  for (const id of ['prevDayBtn', 'nextDayBtn', 'todayBtn', 'dateInput', 'allPresentBtn',
    'clearDayBtn', 'nextMissingBtn', 'oldestMissingBtn', 'periodBefore', 'periodAfter',
    'showAllBtn', 'refreshBtn', 'resetDemoBtn', 'adminBtn', 'adminCancelBtn', 'adminForm']) {
    assert.match(appJs, new RegExp(`\\$\\('${id}'\\)\\.addEventListener\\(`), `معالج ${id} مش مربوط`);
  }
  assert.match(appJs, /themeBtn\.addEventListener\('click'/, 'معالج زر الثيم مش مربوط');
  // فترة التحديث 60000 لـ3600000 كانت بتعدّي: اللوحة تتحدث كل ساعة
  // وتنقّل النهاردة عند نص الليل يتأخر (طفرة 02:26)؛ الربط مفحوص
  // لكن قيمة المؤقّت لازم تتثبّت هي كمان
  assert.match(appJs, /return 60000;/, 'فترة التحديث الافتراضية اتغيّرت عن دقيقة');
  assert.match(appJs, /pollIntervalMs\(typeof navigator/, 'الاستطلاع مش مربوط بفاصل الإشارة');
  // تغيير افتراضي فترة الجدول {14,7} لـ{0,0} كان بيعدّي (طفرة 01:26)
  assert.match(appJs, /return \{ before: 14, after: 7 \};/, 'افتراضي فترة الجدول اتغيّر');
  assert.match(appJs, /clamp\(saved\.before, 0, 730\)/, 'حد فترة قبل اتغيّر');
  assert.match(appJs, /clamp\(saved\.after, 0, 90\)/, 'حد فترة بعد اتغيّر');
  // إضعاف صيغة التاريخ الصارمة كان بيعدّي في الطرفين (طفرة 01:26)
  assert.ok(appJs.includes(String.raw`const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;`), 'DATE_RE في الواجهة ضعفت');
  assert.ok(botJs.includes(String.raw`/^\d{4}-\d{2}-\d{2}$/.test(value`), 'regex التاريخ في الخادم ضعفت');
  // تبديل قاعدة الإنتاج بقاعدة جديدة مبذورة بنفس الأسماء كان بيعدّي صامتًا
  // والتاريخ كله يختفي والشكل مقنع (تدريب ذاتي 01:26): الهوية مثبّتة حرفيًا
  assert.match(wranglerToml, /database_id = "adf55a6d-a47f-4b5d-93bc-850f9d8c0c2f"/,
    'database_id اتغيّر: ده حدث مراجعة صريح مش تعديل سطر');
});

test('حارس الخطة: حارس المستقبل وتنضيف كاش SW وصلاحية نشر Pages وتفرد أسماء الاختبارات', () => {
  // قلب > لـ< في حارس المستقبل كان بيعدّي: تسجيل المستقبل يمر وتصحيح
  // الأيام الفاتت يتمنع (طفرة 01:56)
  assert.match(appJs, /entries\.some\(\(e\) => e\.date > state\.today && e\.status !== null\)/,
    'حارس تسجيل المستقبل في recordMany اتقلب أو اتشال');
  // قلب فلتر activate كان بيمسح الكاش الجديد ويحتفظ بالقديم (طفرة 01:56)
  assert.match(serviceWorker, /keys\.filter\(\(k\) => \/\^fajr-board-v\\d\+\$\/\.test\(k\) && Number\(k\.match/,
    'فلتر تنضيف كاشات SW اتقلب: هيمسح الحالي أو الأحدث ويحتفظ بالقديم');
  // الفحص القديم كان يمنع pages: write في job الاختبار بس؛ قلبها read في
  // job النشر كان بيعدّي والنشر يفشل بصلاحيات (طفرة 01:56)
  const deployJob = pagesWorkflow.slice(pagesWorkflow.indexOf('\n  deploy:'));
  assert.match(deployJob, /permissions:\s*\n\s+contents: read\s*\n\s+pages: write\s*\n\s+id-token: write/,
    'job النشر فقد pages: write أو id-token: write فالنشر هيفشل رغم خضرة الاختبارات (طفرة 03:26)');
  // تكرار اسم اختبار دليل في ملف أسبق يخفي تفريغ الأصل لأن البحث بأول
  // ظهور (تدريب ذاتي 01:56): هوية الدليل لازم تكون فريدة
  const names = [...allTestSources.matchAll(/^test\((['"`])([^'"`]+)\1/gm)].map((m) => m[2]); // علامات مزدوجة أفلتت الجرد (مراجعة 06:56)
  assert.ok(names.length >= 594, `عدد أسماء الاختبارات نقص: ${names.length}`);
  // حذف مسح #admin=TOKEN من الرابط كان بيعدّي: التوكن يفضل في شريط
  // العنوان والسجل قابلًا للتسرب بالمشاركة (طفرة 02:56)
  assert.match(appJs, /history\.replaceState\(null, '', clean\.pathname \+ clean\.search\)/,
    'مسح توكن المشرف من رابط الصفحة اتشال');
  assert.equal(new Set(names).size, names.length,
    `أسماء اختبارات مكررة: ${names.filter((n, i) => names.indexOf(n) !== i).join('، ')}`);
});

test('حارس الخطة: أقدم ناقص يرجع أول يوم ناقص مش أحدثه', () => {
  // عكس اتجاه حلقة findOldestMissing كان بيعدّي: الزرار يودّي لأحدث
  // ناقص عكس بند الاتفاق «البدء من أقدم ناقص» (طفرة 03:26). سلوكي
  // باستخراج الدالة وتشغيلها بـstubs، مش فحص نصي لاتجاه الحلقة.
  const fn = appJs.match(/function findOldestMissing\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'findOldestMissing مش موجودة في app.js');
  const missing = new Set(['2026-12-23', '2026-12-27']);
  const sandbox = {
    state: { today: '2026-12-28' },
    searchLowerBound: () => '2026-12-22',
    isMissingDay: (d) => missing.has(d),
    addDays: (key, n) => {
      const d = new Date(`${key}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${fn}; this.result = findOldestMissing();`, sandbox);
  assert.equal(sandbox.result, '2026-12-23', 'أقدم ناقص رجّع غير أول يوم ناقص');
});

test('حارس الخطة: تنقل SW شبكة-أولًا مش كاش-أولًا', async () => {
  // حذف request.mode === 'navigate' كان بيعدّي: التنقل يقع في فرع
  // الكاش-أولًا فالصفحة القديمة تتعرض بعد أي نشر جديد (طفرة 03:26).
  const handlers = {};
  const cached = { tag: 'cached-index', clone() { return this; } };
  const fresh = { tag: 'fresh-index', ok: true, clone() { return this; } };
  const sandbox = {
    URL,
    console,
    setTimeout,
    fetch: async () => fresh,
    caches: {
      open: async () => ({ put: async () => {}, addAll: async () => {} }),
      match: async () => cached,
      keys: async () => [],
      delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://wewe00220033.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    registration: { scope: 'https://wewe00220033.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  assert.equal(typeof handlers.fetch, 'function', 'معالج fetch في SW مش مربوط');
  let responded;
  handlers.fetch({
    request: { method: 'GET', mode: 'navigate', url: 'https://wewe00220033.github.io/fajr-board/' },
    respondWith: (p) => { responded = p; },
    waitUntil: () => {},
  });
  assert.equal((await responded)?.tag, 'fresh-index',
    'تنقل SW رجّع الكاش القديم بدل الشبكة فالنشر الجديد مش هيبان');
});

test('حارس الخطة: أصول الواجهة تتحلّل كاملة وخروج المشرف يمسح المخزنين', () => {
  // خطأ صياغة في آخر app.js كان بيعدّي 51/51 وينشر موقعًا واقفًا على
  // «جاري التحميل»: الفحوص نصية والدالة المستخرجة وحدها بتتنفذ
  // (مراجعة وتدريب ذاتي 03:56). التحليل الكامل بأداة الهدف قبل النشر.
  assert.doesNotThrow(() => new vm.Script(appJs), 'app.js فيه خطأ صياغة');
  assert.doesNotThrow(() => new vm.Script(serviceWorker), 'sw.js فيه خطأ صياغة');
  assert.doesNotThrow(() => JSON.parse(read('manifest.webmanifest')),
    'manifest.webmanifest مش JSON سليم فالتثبيت يكسر بصمت');
  // حذف مسح localStorage من فرع خروج المشرف كان بيعدّي لأن نفس السطر
  // موجود في فرع 401 فيخدع البحث العام: الفحص مقيد بمعالج adminBtn
  // وحده (طفرة 03:56)
  const adminHandler = section(appJs, "$('adminBtn').addEventListener", "$('adminCancelBtn')");
  assert.match(adminHandler, /\[localStorage, ADMIN_KEY\]/,
    'خروج المشرف ما بيمسحش التوكن من localStorage فما بيخرجش فعليًا');
  assert.match(adminHandler, /\[sessionStorage, ADMIN_KEY\]/,
    'خروج المشرف ما بيمسحش التوكن من sessionStorage');
});

test('حارس الخطة: theme-color يتبع الثيم المختار مش ثابت غامق', () => {
  // مراجعة 04:26: meta theme-color ثابت #111111 وتبديل الثيم ما بيحدّثوش،
  // فشريط حالة PWA يفضل غامقًا في الوضع الفاتح.
  const paint = section(appJs, 'const paintThemeBtn', 'paintThemeBtn();');
  assert.match(paint, /meta\[name="theme-color"\]/, 'رسم الثيم ما بيحدّثش theme-color');
  assert.match(paint, /#14161a/, 'لون الشريط الغامق مش من خلفية الثيم الغامق');
  assert.match(paint, /#f6f1e7/, 'لون الشريط الفاتح مش من خلفية الثيم الفاتح');
  assert.equal(cssVariable('paper'), '#f6f1e7');
});

test('حارس الخطة: مسار رفع Pages وقيم slot وترميز توكن رابط البوت', () => {
  // path: . بدل _site كان بينشر الريبو كله ويوقع الموقع تجريبيًا،
  // وslot='night' بدل evening كان بيخلي حجز التذكير المسائي يتجاهل
  // بصمت في قاعدة جديدة (طفرتا 04:56)
  assert.match(pagesWorkflow, /upload-pages-artifact@v3\s*\n\s+with:\s*\n\s+path: _site\s*$/m,
    'رفع Pages مش مقيد بمجلد _site المجهّز');
  assert.match(schemaSql, /CHECK \(slot IN \('morning', 'evening'\)\)/,
    'قيم slot في المخطط مش morning/evening بالحرف');
  // توكن base64 فيه +/= كان بيتقطع في رابط البوت ويتخزن ناقصًا (تدريب 04:56)
  assert.match(botJs, /'#admin=' \+ encodeURIComponent\(String\(env\.ADMIN_TOKEN\)\.trim\(\)\)/,
    'البوت بيلصق توكن المشرف خامًا في الرابط');
  assert.match(appJs, /decodeURIComponent\(token\)/, 'الواجهة ما بتفكش ترميز توكن الرابط');
  assert.doesNotMatch(appJs, /admin=\(\[A-Za-z0-9_-\]\+\)/,
    'regex التقاط التوكن ضيقة وتقطع حروف base64');
});

test('حارس الخطة: تعادل الترتيب بالمعرّف وصفر سجلات لا يخترع بداية وفجوة بعد الحضور', () => {
  // تعادل sort: الموقع كان بيكسره بالاسم والبوت بالمعرّف فالترتيب يختلف
  // بين السطحين؛ وصفر سجلات كان «أقدم ناقص» بيبدأ قبل 14 يومًا؛ ونص
  // الفجوة كان دائمًا «قبل الحضور» حتى لو بعدها (تدريب ومراجعة 04:56)
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const bound = appJs.match(/function searchLowerBound\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bound, 'searchLowerBound مش موجودة');
  const sandbox = { result: null, bound: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    const state = { today: '2026-12-29', period: { before: 14 } };
    const knownStart = () => null;
    const addDays = (d, n) => d + '+' + n;
    ${normalize}
    ${bound}
    this.result = normalizeBoard({ participants: [
      { id: 3, name: 'أحمد', sort: 0 }, { id: 1, name: 'كارما', sort: 0 },
      { id: 2, name: 'سليم', sort: 0 },
    ], records: {}, settings: {} }).participants.map((p) => p.id);
    this.bound = searchLowerBound();
    this.byName = normalizeBoard({ participants: [
      { id: 'b', name: 'كارما', sort: 0 }, { id: 'a', name: 'أحمد', sort: 0 },
    ], records: {}, settings: {} }, true).participants.map((p) => p.name);
  `, sandbox);
  assert.deepEqual([...sandbox.result], ['1', '2', '3'], 'تعادل sort ما اتكسرش بالمعرّف زي البوت');
  assert.equal(sandbox.bound, '2026-12-29', 'صفر سجلات اخترع بداية قبل النهاردة');
  // معرّفات نصية (تجريبي): كاسر التعادل بالاسم ما كانش بيتنفذ في أي
  // اختبار فعكسه تسرب أخضر (طفرة 11:56)
  assert.deepEqual([...sandbox.byName], ['أحمد', 'كارما'], 'تعادل sort بمعرّفات نصية ما اتكسرش بالاسم أبجديًا');
  assert.match(appJs, /gapAfter\) parts\.push\('فيه يوم ناقص \؟ بعد آخر حضور/,
    'نص فجوة ما بعد الحضور مش مفرّق عن قبلها');
  assert.match(appJs, /\['prevDayBtn', 'nextDayBtn', 'todayBtn', 'dateInput'\][\s\S]{0,120}disabled = state\.busy/,
    'التنقل بين الأيام مفتوح أثناء حفظ جارٍ');
});

test('حارس الخطة: تقريب clamp ووضع عرض manifest', () => {
  // Math.floor بدل round كان بيعدي: فترة عرض 2.6 تبقى 2 لا 3؛
  // وdisplay browser بدل standalone يكسر تثبيت PWA (طفرتا 05:26)
  const clampFn = appJs.match(/function clamp\(n, lo, hi\) \{[^}]*\}/)?.[0];
  assert.ok(clampFn, 'clamp مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  vm.runInContext(`${clampFn}; this.r = [clamp(2.6, 0, 90), clamp(2.4, 0, 90), clamp(999, 0, 90), clamp(-5, 0, 90)];`, sandbox);
  assert.deepEqual([...sandbox.r], [3, 2, 90, 0], 'تقريب أو حدود clamp اتغيرت');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone', 'وضع عرض PWA مش standalone');
});

test('حارس الخطة: سجل المهام رتيب ومرآة قواعد الحارس متعقبة وكاملة', () => {
  // حل تعارض دمج بالنسخة الأقدم حذف مهام 150-163 والاختبارات فضلت
  // خضراء: السلامة البنيوية للي باقي لا تثبت عدم الفقد (تدريب 05:56)
  const ids = tasks.tasks.map((task) => task.id);
  // الأرضيات = الفعلي كل فحص: تأخرها 12 مهمة خلّى حذف أحدث 12 يعدّي
  // أخضر (مراجعة 16:26 منفذة بحذف فعلي في نسخة مؤقتة).
  assert.ok(tasks.tasks.length >= 869, `عدد المهام نقص: ${tasks.tasks.length} < 869`);
  assert.ok(Math.max(...ids) >= 869, 'أعلى رقم مهمة نقص عن 869: السجل انكمش');
  // قواعد الحارس كانت بره الريبو بلا تتبع: غيابها الكامل CI أخضر
  // (تدريب 05:56)؛ المرآة المتعقبة حدّها الأدنى 82 قاعدة متسلسلة
  const mirror = read('سجل-الشغل/حارس-الخطة-مرآة.md');
  const rules = [...mirror.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.ok(rules.length >= 1152, `قواعد مرآة الحارس نقصت: ${rules.length} < 1130`); // أرضية متأخرة 95 قاعدة حذفت أحدثها أخضر (مراجعة 07:56)
  assert.deepEqual(rules, rules.map((_, i) => i + 1), 'أرقام قواعد الحارس مش متسلسلة من 1');
});

test('حارس الخطة: مؤشر تركيز مرئي وطرق CORS بالضبط ودليل الاتفاق مربوط عكسيًا', () => {
  // outline:none على :focus-visible وتوسيع Allow-Methods لـPUT/DELETE
  // وإسناد دليل بند لاختبار موجود غلط عدّوا 65/65 (طفرات 06:26)
  const focus = stylesCss.match(/:focus-visible[^{]*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(focus, /outline:\s*[1-9]\d*px solid/, 'مؤشر تركيز لوحة المفاتيح اختفى أو ضعف');
  assert.ok(workerIndex.includes("'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS'"),
    'قائمة طرق CORS اتوسعت بره GET/HEAD/POST/OPTIONS');
  // فحص عكسي: كل اختبار اسمه يبدأ بـ«الاتفاق:» لازم مربوط ببند في الخريطة،
  // وإلا إسناد دليل غلط يسيب الدليل الحقيقي يتيمًا والبوابة خضراء
  const referenced = new Set(coverage.items.flatMap((item) =>
    item.evidence.filter((e) => e.kind === 'automated').map((e) => e.test)));
  const agreementTests = [...allTestSources.matchAll(/test\((['"`])(الاتفاق:[^'"`]+)\1/g)].map((m) => m[2]); // يتيم بعلامات مزدوجة أفلت (06:56)
  assert.ok(agreementTests.length >= 6, 'اختبارات بنود الاتفاق نقصت');
  for (const name of agreementTests) {
    assert.ok(referenced.has(name), `اختبار اتفاق يتيم بلا بند في الخريطة: ${name}`);
  }
});

test('حارس الخطة: نسخة Node في CI مثبتة ومهلة جلب اللوحة مربوطة بالإشارة', () => {
  // تخفيض node-version لـ18 وحذف signal من fetchBoardData عدّوا 67/67
  // (طفرتا 06:56): بيئة البوابة ومهلة الإلغاء بلا تثبيت
  assert.match(pagesWorkflow, /node-version:\s*22\b/, 'نسخة Node في CI اتخفضت عن 22');
  const fetchSection = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  assert.match(fetchSection, /new AbortController\(\)/, 'مهلة جلب اللوحة بلا AbortController');
  assert.match(fetchSection, /signal:\s*controller\.signal/, 'إشارة الإلغاء مش مربوطة بطلب اللوحة فالمؤقت بلا أثر');
  assert.match(fetchSection, /clearTimeout\(timer\)/, 'مؤقت مهلة اللوحة ما بيتنضفش');
});

test('حارس الخطة: تفعيل SW يسيطر على الصفحات المفتوحة بـclients.claim', async () => {
  // استبدال clients.claim بـPromise.resolve عدّى 67/67 (طفرة 06:56):
  // الصفحات المفتوحة تفضل بره سيطرة النسخة الجديدة لحد إعادة تحميل
  const handlers = {};
  let claimed = 0;
  const sandbox = {
    URL, console, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: true, headers: { get: (h) => h === 'content-type' ? 'application/manifest+json' : null }, clone() { return this; } }),
    caches: {
      open: async () => ({ put: async () => {}, addAll: async () => {} }),
      match: async () => undefined,
      keys: async () => [],
      delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://wewe00220033.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => { claimed += 1; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  assert.equal(typeof handlers.activate, 'function', 'معالج activate في SW مش مربوط');
  let waited;
  handlers.activate({ waitUntil: (p) => { waited = p; } });
  await waited;
  assert.equal(claimed, 1, 'clients.claim ما اتندهتش في التفعيل فالنسخة الجديدة ما سيطرتش');
});

test('حارس الخطة: تثبيت SW يفعّل النسخة الجديدة فورًا بـskipWaiting بعد الكاش', async () => {
  // حذف skipWaiting عدّى 71/71: النسخة الجديدة تفضل منتظرة لحد ما كل
  // التبويبات تقفل فإصلاح منشور ما يوصلش لتبويب مفتوح (طفرة 07:26)
  const handlers = {};
  const calls = [];
  const sandbox = {
    URL, console, setTimeout, clearTimeout, AbortController,
    fetch: async (url) => ({ ok: true, clone() { return this; }, text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>',
      headers: { get: () => url.endsWith('.js') || url.includes('.js?') ? 'text/javascript'
        : url.includes('.css') ? 'text/css' : url.endsWith('.svg') ? 'image/svg+xml'
        : url.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html' } }),
    caches: {
      open: async () => ({ put: async (a) => { calls.push('put:' + a); }, add: async () => {}, addAll: async () => { calls.push('addAll'); } }),
      match: async () => undefined,
      keys: async () => [],
      delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://wewe00220033.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => { calls.push('skipWaiting'); },
    clients: { claim: async () => {} },
    registration: { scope: 'https://wewe00220033.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  assert.equal(typeof handlers.install, 'function', 'معالج install في SW مش مربوط');
  let waited;
  handlers.install({ waitUntil: (p) => { waited = p; } });
  await waited;
  assert.equal(calls[calls.length - 1], 'skipWaiting',
    'skipWaiting ما اتندهتش بعد تجهيز الكاش');
  assert.ok(calls.includes('put:app.js?v=183') && !calls.includes('addAll'),
    'التخزين المسبق رجع addAll بلا فحص نوع محتوى');
});

test('حارس الخطة: جلب اللوحة يرمّز توكن المشاهدة كاملًا في الرابط', async () => {
  // حذف encodeURIComponent عن viewToken عدّى 71/71: توكن فيه & أو #
  // أو مسافة يتقصّ فالمصادقة تفشل بلا سبب واضح (طفرة 07:26)
  const fetchFn = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  const sandbox = {
    AbortController, setTimeout, clearTimeout, seenUrl: null, result: null,
  };
  vm.createContext(sandbox);
  vm.runInContext(`
    const state = { apiBase: 'https://api.test', viewToken: 'a&b#c d' };
    const normalizeBoard = (data) => data;
    const apiAdminToken = () => '';
    const fetch = async (url) => {
      this.seenUrl = url;
      return { ok: true, json: async () => ({ ok: 1 }) };
    };
    ${fetchFn}
    this.result = fetchBoardData();
  `, sandbox);
  await sandbox.result;
  assert.equal(sandbox.seenUrl, 'https://api.test/api/board?view=a%26b%23c%20d',
    'توكن المشاهدة ما اترمّزش كاملًا في رابط جلب اللوحة');
});

test('حارس الخطة: لا مصارف DOM خطرة في الواجهة المنشورة', () => {
  // بحث 07:56: CSP طبقة ثانية؛ refactor لقالب innerHTML يحوّل اسمًا
  // مخزّنًا في D1 لـstored XSS في متصفح المشرف بلا أي بوابة توقّعه.
  assert.doesNotMatch(appJs, /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|document\.write|eval|createContextualFragment)\b|\bFunction\s*\(/,
    'مصرف DOM خطر ظهر في app.js؛ العرض بـtextContent/createElement فقط');
  // مؤقت بنص وتنقل من قيمة مخزنة مصرفان بنفس الأثر (مراجعة 14:26)
  assert.doesNotMatch(appJs, /\bset(?:Timeout|Interval)\s*\(\s*['"`]/,
    'مؤقت بنص في app.js: كود من نص');
  assert.doesNotMatch(appJs, /\blocation\s*\.\s*(?:href\s*=|assign\s*\(|replace\s*\()/,
    'تنقل location من قيمة في app.js');
  // مراجعة 22:26: setHTML وتعيين href/src/action بخصائص مصارف غير محروسة.
  assert.doesNotMatch(appJs, /\.setHTML\s*\(|setAttribute\(\s*['"](?:href|src|action|formaction)['"]|\.(?:href|src|action|formaction)\s*=(?!=)/,
    'مصرف DOM عبر setHTML أو تعيين href/src/action ظهر في app.js');
});

test('حارس الخطة: معرّفات عناصر index.html فريدة', () => {
  // مراجعة 07:56: getElementById يرجع أول تطابق، فتكرار id يربط
  // الأحداث بعنصر ويترك الثاني ميتًا والاختبارات خضراء.
  const ids = [...indexHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, `id مكرر في index.html: ${ids}`);
});

test('حارس الخطة: صلاحيات workflow العليا قراءة فقط حرفيًا', () => {
  // طفرة 07:56: contents: write على المستوى الأعلى عدّت؛ الاختبار
  // القديم كان يحرس بلوك وظيفة النشر فقط.
  assert.match(pagesWorkflow, /^permissions:\n {2}contents: read\n/m,
    'صلاحيات المستوى الأعلى في pages.yml اتوسعت عن contents: read');
  assert.doesNotMatch(pagesWorkflow, /contents: write/, 'contents: write ظهرت في pages.yml');
});

test('حارس الخطة: normalizeBoard يسقط حالة missing ولا يبقيها سجلًا', () => {
  // طفرة 07:56: قبول missing أبقاها قيمة صادقة فاليوم الناقص بان مكتملًا.
  const fn = section(appJs, 'function normalizeBoard(data, demo = false)', 'function applyBoard');
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = (k) => /^\\d{4}-\\d{2}-\\d{2}$/.test(k);
    ${fn}
    this.result = normalizeBoard({
      participants: [{ id: 1, name: 'سليم' }],
      records: { '2026-12-28': { 1: 'missing' }, '2026-12-29': { 1: 'present' } },
      settings: {}, serverDate: '2026-12-29',
    });
  `, sandbox);
  assert.deepEqual(Object.keys(sandbox.result.records), ['2026-12-29'],
    'حالة missing اتحفظت سجلًا بدل إسقاطها');
});

test('حارس الخطة: اليوم الحالي غير المسجل لا يُحسب فجوة بعد آخر حضور', () => {
  // طفرة 07:56: d <= today جعلت النهاردة فجوة ناقصة فالسلسلة مؤقتة.
  const fn = section(appJs, 'function computeStreak(p)', '/* ================= العرض');
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const state = { today: '2026-12-29', records: { '2026-12-28': { 1: 'present' } } };
    const statusOn = (d, id) => (state.records[d] && state.records[d][id]) || null;
    const knownStart = () => '2026-12-28';
    const dayUnit = () => 'يوم';
    const addDays = (key, n) => {
      const d = new Date(key + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    ${fn}
    this.result = computeStreak({ id: '1', baseStreak: 0 });
  `, sandbox);
  assert.equal(sandbox.result.provisional, false,
    'النهاردة غير المسجل اتحسب فجوة ناقصة بعد آخر حضور');
  assert.match(sandbox.result.note, /النهاردة لسه ما اتسجلش/);
});

test('حارس الخطة: streakAt بيضيف baseStreak عند أول سجل معروف', () => {
  // طفرة 08:26: حذف +baseStreak عدّى، فأرقام خلايا الجدول فقدت الأساس.
  const fn = section(appJs, 'function streakAt(date, p)', 'function renderAll');
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const records = { '2026-12-28': 'present', '2026-12-29': 'present' };
    const statusOn = (d) => records[d] || null;
    const knownStart = () => '2026-12-28';
    const addDays = (key, n) => {
      const d = new Date(key + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    ${fn}
    this.result = streakAt('2026-12-29', { id: 1, baseStreak: 17 });
  `, sandbox);
  assert.equal(sandbox.result, 19, 'streakAt ما ضافش baseStreak عند بداية الفترة');
});

test('حارس الخطة: جدول اللوحة قابل للتمرير الأفقي وSW شبكة-أولًا للأصول', () => {
  // طفرتا 08:26: overflow-x:hidden قصّ الجدول، وإخراج app.js/styles.css
  // من فرع الشبكة-أولًا قدّم نسخة قديمة بعد النشر، والاتنين عدّوا.
  assert.match(stylesCss, /\.table-wrap\s*\{[^}]*overflow-x:\s*(auto|scroll)/,
    '.table-wrap فقد التمرير الأفقي فالجدول ينقص على الموبايل');
  assert.match(serviceWorker,
    /request\.mode === 'navigate' \|\| pathname\.endsWith\('\/app\.js'\) \|\| pathname\.endsWith\('\/styles\.css'\)/,
    'app.js/styles.css خرجوا من فرع الشبكة-أولًا في SW');
});

test('حارس الخطة: مفيش predeploy/postdeploy حوالين بوابة نشر worker', () => {
  // مراجعة 08:26: npm يشغّل predeploy قبل deploy تلقائيًا، فالنشر قبل
  // الاختبارات ممكن رغم سلامة نص scripts.deploy.
  assert.equal(workerPackage.scripts.predeploy, undefined, 'predeploy يتجاوز بوابة النشر');
  assert.equal(workerPackage.scripts.postdeploy, undefined, 'postdeploy غير مراجع حوالين النشر');
});

test('حارس الخطة: أرقام tasks.json تسلسل كامل من غير ثقوب', () => {
  // مراجعة 08:26: حذف مهمة من الوسط وإضافة جديدة يبقي العدد والحد
  // الأقصى سليمين فتضيع مهمة بصمت.
  const ids = tasks.tasks.map((t) => t.id).sort((a, b) => a - b);
  assert.deepEqual(ids, Array.from({ length: ids.length }, (_, i) => i + 1),
    'فيه رقم مهمة ناقص أو مكرر في تسلسل tasks.json');
});

test('حارس الخطة: نفي .gitignore بقائمة سماح ضيقة بس', () => {
  // مراجعة 08:26: !config.js بعد نمط الاستثناء يعيد إدخال السر واختبار
  // وجود سطر الاستثناء يفضل أخضر.
  const negations = gitignore.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('!'));
  assert.deepEqual(negations, ['!.env.example', '!.dev.vars.example', '!config.example.js', '!worker/schema.sql', '!worker/migrations/*.sql'], `نفي غير مراجع في .gitignore: ${negations}`);
});

test('حارس الخطة: جرد workflows ملفان مراجعان بس', () => {
  // مراجعة 08:26: workflow ثانٍ بصلاحيات كتابة ما كانش هيظهر للحارس.
  const files = readdirSync(new URL('.github/workflows/', root)).sort();
  assert.deepEqual(files, ['codeql.yml', 'pages.yml'], `workflow غير مراجع ظهر: ${files}`);
});

test('حارس الخطة: متغيرات ألوان الحالات معرّفة مرة واحدة بس', () => {
  // مراجعة 08:26: إعادة تعريف لاحقة في cascade تقلب اللون واختبار أول
  // ظهور يفضل أخضر.
  for (const name of ['--present-bg', '--present-fg', '--absent-bg', '--absent-fg', '--missing-bg', '--missing-fg', '--standing-bg', '--standing-fg', '--today-bg', '--today-fg', '--upcoming-bg', '--upcoming-fg']) {
    const defs = stylesCss.match(new RegExp(`${name}\\s*:`, 'g')) ?? [];
    assert.equal(defs.length, 1, `${name} معرّف ${defs.length} مرة؛ تجاوز cascade ممكن`);
  }
});

test('حارس الخطة: SW ما يكاشش رد خطأ في فرع الكاش-أولًا', async () => {
  // طفرة 08:56: if (true) بدل response.ok خزّنت 404 لأصل واجهة
  // وقدّمته بعدين كأنه الأصل السليم، والاختبارات فضلت خضراء.
  const handlers = {};
  const puts = [];
  const sandbox = {
    URL, console, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: false, status: 404, clone() { return this; } }),
    caches: {
      open: async () => ({ put: async (...a) => { puts.push(a); }, addAll: async () => {} }),
      match: async () => undefined,
      keys: async () => [],
      delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://wewe00220033.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    registration: { scope: 'https://wewe00220033.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let responded;
  handlers.fetch({
    request: { method: 'GET', mode: 'cors', url: 'https://wewe00220033.github.io/fajr-board/manifest.webmanifest' },
    respondWith: (p) => { responded = p; },
  });
  await responded;
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(puts, [], 'SW كاش رد خطأ فهيقدّمه بعدين كأصل سليم');
});

test('حارس الخطة: عنوان workers.dev مفتوح وحقل توكن المشرف مخفي', () => {
  // طفرتا 08:56: workers_dev=false يقفل عنوان الـworker مع أول نشر
  // بلا custom domain، وtype=text يكشف التوكن أثناء الكتابة.
  assert.match(wranglerToml, /^workers_dev = true$/m,
    'workers_dev اتقفل فالنشر الجاي يموّت عنوان الـworker');
  assert.match(indexHtml, /<input type="password" id="adminTokenInput" autocomplete="off"/,
    'توكن المشرف بقى مكشوفًا أثناء الكتابة أو بإكمال تلقائي');
});

test('حارس الخطة: رفض 401 عند التسجيل يمسح توكن المشرف من المخزنين', () => {
  // طفرة 08:56: 401 بقت 404 في recordMany فتوكن بايظ فضل محفوظًا
  // ووضع المشرف شغال وكل تسجيل يفشل؛ فحص المسح القديم كان مقيدًا
  // بمعالج زر المشرف بس.
  const rec = section(appJs, 'async function recordMany', '/* ================= أحداث الواجهة');
  // تدريب 12:26: 403 حظر شبكة مسح توكنًا سليمًا؛ المسح لـ401 وحده.
  assert.match(rec, /if \(err\.status === 401\) \{/,
    'فرع رفض التوكن عند التسجيل اتغيّر');
  assert.doesNotMatch(rec, /401 \|\| err\.status === 403/,
    '403 رجع يمسح توكن المشرف');
  assert.match(rec, /else if \(err\.status === 403\)/,
    'فرع 403 المحايد غائب');
  // مراجعة 13:26: مسح غير مشروط مسح توكنًا أحدث من تبويب آخر
  assert.match(rec, /if \(localStorage\.getItem\(ADMIN_KEY\) === token\) localStorage\.removeItem\(ADMIN_KEY\)/,
    'مسح 401 غير مشروط بالتوكن الملتقط في localStorage');
  assert.match(rec, /if \(sessionStorage\.getItem\(ADMIN_KEY\) === token\) sessionStorage\.removeItem\(ADMIN_KEY\)/,
    'مسح 401 غير مشروط بالتوكن الملتقط في sessionStorage');
});


test('حارس الخطة: زرار عرض الكل بيبدّل الفترة فعلًا', () => {
  // طفرة 09:26: state.showAll = state.showAll خلّت الزرار ميتًا والكل أخضر.
  const handler = section(appJs, "$('showAllBtn').addEventListener", '/* المظهر');
  assert.match(handler, /state\.showAll = !state\.showAll/,
    'معالج عرض الكل ما بيبدّلش state.showAll');
  assert.match(handler, /renderTable\(\)/, 'تبديل عرض الكل بلا إعادة رسم الجدول');
});

test('حارس الخطة: كل أصول SW وملف sw.js نفسه في تجهيز _site', () => {
  // طفرة 09:26: حذف sw.js من سطر cp نشر موقعًا بلا Service Worker أخضر،
  // لأنه مش مرجع في index.html ففحص الأصول ما شافوش.
  const assetsBlock = section(serviceWorker, 'const ASSETS = [', '];')
    + section(serviceWorker, 'const OPTIONAL_ASSETS = [', '];');
  const assets = [...assetsBlock.matchAll(/'([^']+)'/g)].map((m) => m[1])
    .filter((a) => a !== './');
  assert.ok(assets.length >= 5, `أصول SW نقصت: ${assets}`);
  const cpLines = pagesWorkflow.split('\n').filter((l) => /\bcp\b.*_site/.test(l)).join('\n');
  for (const asset of [...assets, 'sw.js']) {
    // الاستعلام ?v= جزء عنوان الكاش لا اسم ملف النشر (مراجعة 11:26)
    const file = asset.split('?')[0];
    assert.ok(cpLines.includes(file), `${file} مش في تجهيز _site فالمنشور ناقصه`);
  }
});

test('حارس الخطة: فجوة خريطة الاتفاق مربوطة بالمهمة الصح دلاليًا', () => {
  // طفرة 09:26: تحويل فجوة بند التسجيل من مهمة 8 لمهمة 11 عدّى، لأن
  // الفحص كان وجود مهمة مفتوحة بس مش إنها المهمة اللي الوصف بيقولها.
  const gaps = coverage.items.flatMap((item) =>
    item.evidence.filter((e) => e.kind === 'gap'));
  assert.ok(gaps.length >= 1, 'فجوة بند التسجيل اختفت من الخريطة');
  for (const gap of gaps) {
    const task = tasks.tasks.find((t) => t.id === gap.taskId);
    assert.equal(gap.taskId, 8, `فجوة الاتفاق بتشاور لمهمة ${gap.taskId} مش 8`);
    assert.match(task.title, /تنقل البوت/, 'عنوان مهمة الفجوة لا يطابق وصفها');
    assert.match(gap.description, /يوم فات/, 'وصف الفجوة فقد موضوعه');
  }
});

test('حارس الخطة: افتراضيات صلاحيات telegram_users أقل صلاحية', () => {
  // طفرة 09:26: can_edit DEFAULT 1 منح التسجيل لأي إدخال يعتمد على
  // الافتراضي، والاختبارات فضلت خضراء.
  const users = section(schemaSql, 'CREATE TABLE IF NOT EXISTS telegram_users', ');');
  assert.match(users, /can_edit\s+INTEGER NOT NULL DEFAULT 0/,
    'افتراضي can_edit بقى يمنح التسجيل');
  assert.match(users, /can_view\s+INTEGER NOT NULL DEFAULT 1/);
  assert.match(users, /active\s+INTEGER NOT NULL DEFAULT 1/);
  assert.match(users, /role\s+TEXT\s+NOT NULL DEFAULT 'viewer'/,
    'افتراضي الدور بقى أعلى من مشاهد');
});

test('حارس الخطة: مخرجات اختبارات بصرية وتغطية مستثناة من Git', () => {
  // مراجعة 09:26: coverage/playwright-report/test-results ما كانتش
  // مستثناة، فلقطات فيها بيانات اللوحة ممكن تدخل بـgit add .
  const lines = gitignore.split('\n').map((l) => l.trim());
  for (const pattern of ['coverage/', 'playwright-report/', 'test-results/']) {
    assert.ok(lines.includes(pattern), `${pattern} مش مستثنى من Git`);
  }
});

test('حارس الخطة: README يطابق هيكل المشروع وأوامر الاختبار', () => {
  // مراجعة 09:26: شجرة README ما ذكرتش shared/test/AGREEMENT/سجل الشغل،
  // وقسم الاختبارات ما ذكرش اختبارات الاتفاق ولا أمرًا دقيقًا.
  for (const needle of ['shared/streaks.js', 'test/agreement.test.mjs',
    'AGREEMENT.md', 'سجل-الشغل/', 'node --test "test/*.test.mjs"']) {
    assert.ok(readmeMd.includes(needle), `README ما بيذكرش ${needle}`);
  }
});

test('حارس الخطة: تباين نص وضع المشرف مفعّل في الثيمين', () => {
  // مراجعة 09:26: .admin-state.on بلون --present-bg على ورقة الغامق
  // تباينه 3.04:1 في الوضع الافتراضي، ومؤشر فتح التسجيل صعب القراءة.
  const darkAdmin = stylesCss.match(
    /html\[data-theme="dark"\] \.admin-state\.on \{ color: (#[0-9a-f]{6}); \}/i);
  assert.ok(darkAdmin, 'لون admin-state.on في الغامق مش معرّف صراحة');
  const darkBlock = section(stylesCss, 'html[data-theme="dark"] {', '}');
  const darkPaper = darkBlock.match(/--paper: (#[0-9a-f]{6})/i)[1];
  assert.ok(contrastRatio(darkAdmin[1], darkPaper) >= 4.5,
    `تباين admin-state.on في الغامق ${contrastRatio(darkAdmin[1], darkPaper).toFixed(2)} < 4.5`);
  assert.ok(contrastRatio(cssVariable('present-bg'), cssVariable('paper')) >= 4.5,
    'تباين admin-state.on في الفاتح أقل من 4.5');
});

test('حارس الخطة: نطاق manifest محصور في مجلد اللوحة', () => {
  // طفرة 09:56: scope من "./" إلى "/" عدّى 105/105؛ نطاق PWA كان
  // هيطلع بره /fajr-board/ لأصل GitHub Pages كله.
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.scope, './', 'scope الـmanifest مش محصور في المجلد');
  assert.equal(manifest.start_url, './', 'start_url الـmanifest مش نسبي');
  assert.equal(manifest.id, './', 'id الـmanifest مش نسبي');
});

test('حارس الخطة: أرقام تواريخ الواجهة لاتينية صراحة', () => {
  // طفرة 10:26: حذف -u-nu-latn من ar-EG عدّى 109/109 والتواريخ كانت
  // هتطلع بأرقام عربية مشرقية مختلفة عن باقي اللوحة والبوت.
  assert.match(appJs, /Intl\.DateTimeFormat\('ar-EG-u-nu-latn'/,
    'صيغة أرقام التاريخ فقدت nu-latn');
});

test('حارس الخطة: خط جسم الواجهة لا ينكمش عن حد القراءة', () => {
  // طفرة 10:26: تصغير font-size الجسم من 17px لـ11px عدّى أخضر وقراءة
  // اللوحة على الموبايل كانت هتنهار من غير أي بند يوقّع البوابة.
  const body = section(stylesCss, 'body {', '}');
  const size = Number(body.match(/font-size:\s*(\d+(?:\.\d+)?)px/)?.[1]);
  assert.ok(size >= 16, `خط الجسم ${size}px أصغر من حد القراءة 16px`);
});

test('حارس الخطة: جذر اللوحة نفسه داخل كاش SW', () => {
  // طفرة 10:26: حذف './' من ASSETS عدّى لأن اختبار الأصول بيستبعدها
  // صراحة من فحص _site، فجذر اللوحة ما كانش هيتكاش للتثبيت/الأوفلاين.
  const assetsBlock = section(serviceWorker, 'const ASSETS = [', '];');
  const assets = [...assetsBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(assets.includes('./'), "'./' مش في ASSETS فجذر اللوحة بره الكاش");
});

test('حارس الخطة: إجراءات CI مثبّتة بإصدار لا فرع متحرك', () => {
  // طفرة 10:26: checkout@v4 بقى @main وعدّى 109/109؛ فرع متحرك يعني
  // كود بوابة النشر نفسه يتغير من غير commit عندنا (تثبيت SHA في مهمة 34).
  const uses = [...pagesWorkflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 5, `استخدامات actions نقصت: ${uses}`);
  for (const u of uses) {
    assert.match(u, /@v\d+(\.\d+)*$/, `إجراء CI غير مثبّت بإصدار: ${u}`);
  }
});

test('حارس الخطة: كاش SW مفتاحه هوية المورد وبديل التنقل لا يكتبه أصل', async () => {
  // تدريب 10:56: فرع الشبكة-أولًا كان يكتب رد app.js/styles.css تحت
  // 'index.html' فأول فتح أوفلاين يقدّم مصدر JS بدل اللوحة.
  const handlers = {};
  const puts = [];
  const store = new Map();
  const sandbox = {
    URL,
    console, setTimeout, clearTimeout, AbortController,
    fetch: async (req) => ({ tag: req.url, ok: true, clone() { return this; },
      text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>',
      headers: { get: () => req.url.includes('app.js') ? 'text/javascript' : 'text/html' } }),
    caches: {
      open: async () => ({
        put: async (key, res) => { puts.push(key); store.set(key?.url ?? key, res); },
        addAll: async () => {},
      }),
      match: async (key) => store.get(key?.url ?? key),
      keys: async () => [],
      delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://wewe00220033.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    registration: { scope: 'https://wewe00220033.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  const fire = async (request) => {
    let responded;
    handlers.fetch({ request, respondWith: (p) => { responded = p; }, waitUntil: () => {} });
    await responded;
    await new Promise((r) => setImmediate(r));
  };
  const base = 'https://wewe00220033.github.io/fajr-board/';
  await fire({ method: 'GET', mode: 'navigate', url: base });
  await fire({ method: 'GET', mode: 'no-cors', url: `${base}app.js?v=11` });
  assert.equal(store.get('index.html')?.tag, base,
    'بديل index.html الأوفلاين اتكتب فوقه أصل تاني');
  assert.ok(puts.some((k) => String(k?.url ?? k).includes('app.js?v=183')), // مفتاح هوية معروفة بلا query الطلب (03:56)
    'app.js ما اتكاش بمفتاحه هو');
});

test('حارس الخطة: فشل تسجيل وفشل إعادة جلب يرجّع لقطة ما قبل المحاولة', () => {
  // طفرة 10:56: حذف استعادة snapshot عدّى، والقيم التفاؤلية كانت تفضل
  // معروضة رغم رسالة «رجعنا لآخر نسخة معروفة».
  const body = section(appJs, 'async function recordMany', '\n}\n');
  assert.match(body, /catch \(e\) \{\s*state\.records = JSON\.parse\(JSON\.stringify\(snapshot\)\);/,
    'استعادة لقطة ما قبل المحاولة غائبة من مسار فشل إعادة الجلب');
});

test('حارس الخطة: أقرب ناقص بعد يوم ناقص يتجاوز اليوم نفسه', () => {
  // طفرة 11:26: بداية البحث addDays(date,0) عدّت، فزر «اليوم اللي بعده»
  // يرجع لنفس اليوم الناقص بدل الانتقال لما بعده.
  const fn = appJs.match(/function findNextMissingAfter\(date\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'findNextMissingAfter مش موجودة في app.js');
  const missing = new Set(['2026-12-23', '2026-12-24']);
  const sandbox = {
    state: { today: '2026-12-28' },
    isMissingDay: (d) => missing.has(d),
    addDays: (key, n) => {
      const d = new Date(`${key}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${fn}; this.result = findNextMissingAfter('2026-12-23');`, sandbox);
  assert.equal(sandbox.result, '2026-12-24', 'أقرب ناقص بعد يوم ناقص رجّع اليوم نفسه');
});

test('حارس الخطة: applyBoard بـkeepSelected يحفظ اليوم المختار', () => {
  // طفرة 11:26: تجاهل keepSelected عدّى، فكل تحديث/إعادة جلب يرجّع
  // الاختيار لليوم الحالي ويفقد المشرف اليوم اللي كان واقف عليه.
  const fn = section(appJs, 'function applyBoard(board, keepSelected)', '/* ================= الوضع التجريبي');
  // تواريخ ثابتة وقعت في مصفوفة TZ: جهاز Kiritimati في 1 يناير رأى
  // serverDate 29 ديسمبر قديمًا فوق السقف فرفض الرد (بحث 13:56 منفذ).
  const dayKey = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const serverDay = dayKey(0); const selectedDay = dayKey(-4);
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const state = { participants: [], records: {}, settings: {}, today: '${serverDay}', selected: '${selectedDay}' };
    const isValidKey = (k) => /^\\d{4}-\\d{2}-\\d{2}$/.test(k || '');
    ${fn}
    const board = { participants: [], records: {}, settings: {}, serverDate: '${serverDay}' };
    applyBoard(board, true);
    const kept = state.selected;
    applyBoard(board, false);
    this.result = [kept, state.selected];
  `, sandbox);
  assert.deepEqual([...sandbox.result], [selectedDay, serverDay],
    'keepSelected ما حفظش اليوم المختار أو غيابه ما رجّعش لليوم الحالي');
});

test('حارس الخطة: streakAt بعد غياب لا يضيف baseStreak', () => {
  // طفرة 11:26: إضافة الأساس عند فرع الغياب عدّت، فسلسلة مقطوعة بغياب
  // ترجع برقم الأساس القديم فوق الحضور الجديد.
  const fn = section(appJs, 'function streakAt(date, p)', 'function renderAll');
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const records = { '2026-12-27': 'absent', '2026-12-28': 'present', '2026-12-29': 'present' };
    const statusOn = (d) => records[d] || null;
    const knownStart = () => '2026-12-22';
    const addDays = (key, n) => {
      const d = new Date(key + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    ${fn}
    this.result = streakAt('2026-12-29', { id: 1, baseStreak: 17 });
  `, sandbox);
  assert.equal(sandbox.result, 2, 'streakAt ضاف baseStreak رغم غياب يقطع السلسلة');
});

test('حارس الخطة: أصول SW المسبقة تطابق عناوين الواجهة المرقمة بالضبط', () => {
  // مراجعة 11:26: ASSETS خزّنت app.js/styles.css بلا ?v= بينما الصفحة
  // تطلبهما مرقمين، فأول فتح أوفلاين بعد أول زيارة يفقد ملفيه.
  const assetsBlock = section(serviceWorker, 'const ASSETS = [', '];');
  const assets = [...assetsBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const versioned = [...indexHtml.matchAll(/(?:href|src)="((?:app\.js|styles\.css)\?v=\d+)"/g)].map((m) => m[1]);
  assert.equal(versioned.length, 2, 'روابط app.js/styles.css المرقمة اختفت من index.html');
  for (const url of versioned) {
    assert.ok(assets.includes(url), `${url} مش في ASSETS بنفس العنوان فأول أوفلاين يفقده`);
  }
});

test('حارس الخطة: اختيار عرض الكل يتحفظ ويسترجع زي الفترة والثيم', () => {
  // مراجعة 11:26: showAll في الذاكرة فقط بينما الفترة والثيم محفوظان،
  // فكل إعادة تحميل ترجع العرض للافتراضي بصمت.
  assert.match(appJs, /localStorage\.getItem\(SHOW_ALL_KEY\) === '1'/,
    'استرجاع عرض الكل المحفوظ غائب');
  assert.match(appJs, /localStorage\.setItem\(SHOW_ALL_KEY, state\.showAll \? '1' : '0'\)/,
    'حفظ اختيار عرض الكل عند القلب غائب');
});

test('حارس الخطة: طباعة الجدول لا تقسم الصف بين صفحتين', () => {
  // مراجعة 11:26 (مستنتجة): كتلة الطباعة بلا break-inside فصف الجدول
  // الطويل قد ينقسم بين صفحتين ويُقرأ كيومين.
  const printBlock = section(stylesCss, '@media print {', '\n}\n');
  assert.match(printBlock, /tr[^{]*\{[^}]*break-inside:\s*avoid/,
    'حماية كسر صفوف الطباعة غائبة');
});

test('حارس الخطة: أسماء المشاركين معزولة الاتجاه بـbdi في كل الأسطح', () => {
  // مراجعة 11:26 (مستنتجة): اسم لاتيني برقم داخل صفحة RTL قد يعيد
  // ترتيب ما حوله؛ العزل في السلاسل والتسجيل وعنوان العمود معًا.
  assert.match(appJs, /el\('bdi', 'streak-name', p\.name\)/, 'اسم السلسلة بلا عزل اتجاه');
  assert.match(appJs, /el\('bdi', 'record-name', p\.name\)/, 'اسم التسجيل بلا عزل اتجاه');
  assert.match(appJs, /th\.appendChild\(el\('bdi', '', p\.name\)\)/, 'اسم عمود الجدول بلا عزل اتجاه');
});

test('حارس الخطة: اتجاه شرط الرؤية والتجريبي يجرب الـAPI قبل الاستسلام', () => {
  // طفرة 11:56: قلب !== إلى === عدّت فالتحديث الدوري بقى للمخفية بس؛
  // وتدريب 11:56: التجريبي بعد فشل لحظي ما كانش بيجرب الـAPI تاني أبدًا.
  assert.match(appJs, /document\.visibilityState !== 'visible'/, 'شرط رؤية التحديث الدوري مقلوب أو غائب');
  const refreshFn = section(appJs, 'async function refresh(manual)', 'async function init()');
  assert.ok(refreshFn.indexOf('fetchBoardData()') < refreshFn.indexOf('loadDemoData()'),
    'التحديث في التجريبي لا يجرب المصدر الحقيقي أولًا');
  assert.match(refreshFn, /state\.mode = 'api'/, 'نجاح إعادة المحاولة لا يخرج من التجريبي');
  assert.match(appJs, /else if \(state\.apiBase \|\|/, 'المؤقت الدوري لا يعيد محاولة الـAPI في التجريبي');
});

test('حارس الخطة: بنود الاتفاق لا تُعلَّم منجزة في الريبو بلا دليل حي', () => {
  // طفرة 11:56: تعليم البنود الثمانية [x] عدّى؛ الإنجاز يثبت في سجل
  // الشغل بالدليل، والخانات تبقى فارغة حتى لا يبان الاتفاق منجزًا زورًا.
  assert.doesNotMatch(agreement, /^- \[x\]/m, 'بند اتفاق معلَّم منجزًا في الريبو');
});

test('حارس الخطة: cron التذكير مربوط بـwaitUntil واستدعاءات الإقلاع مثبتة', () => {
  // طفرة/مراجعة 11:56: حذف ctx.waitUntil عدّى، وحذف wireEvents() أو
  // ربط DOMContentLoaded كان سيعدي لأن التعريفات وحدها مثبتة.
  assert.match(workerIndex, /ctx\.waitUntil\(\s*runReminders\(env,/, 'التذكير غير مربوط بـwaitUntil');
  assert.match(appJs, /^\s*wireEvents\(\);/m, 'استدعاء wireEvents غائب');
  assert.match(appJs, /^\s*registerServiceWorker\(\);/m, 'استدعاء تسجيل SW غائب');
  assert.match(appJs, /document\.addEventListener\('DOMContentLoaded', init\)/, 'ربط init بالإقلاع غائب');
});

test('حارس الخطة: لا ملف اختبار شارد في أي مجلد بالريبو', () => {
  // مراجعة 11:56: جرد الشوارد كان محصورًا في مجلدي الاختبار، فملف
  // shared/streaks.test.mjs كان سيختفي من CI والحارس معًا.
  const skip = new Set(['node_modules', '.git']);
  const walk = (dir) => readdirSync(new URL(dir ? `${dir}/` : './', root), { withFileTypes: true })
    .filter((e) => !skip.has(e.name))
    .flatMap((e) => (e.isDirectory() ? walk(dir ? `${dir}/${e.name}` : e.name) : [dir ? `${dir}/${e.name}` : e.name]));
  const stray = walk('')
    .filter((f) => /\.(test|spec)\.[cm]?[jt]s$/.test(f))
    .filter((f) => !/^(test|worker\/test)\/[^/]+\.test\.mjs$/.test(f));
  assert.deepEqual(stray, [], `ملفات اختبار خارج مشغّل CI: ${stray.join(', ')}`);
});

test('حارس الخطة: أقرب ناقص من المستقبل وفترة فارغة وبانر الوضع المعلن', () => {
  // مراجعة 11:56: رسالة اكتمال كاذبة من يوم مستقبلي، ومسح حقل الفترة
  // يحفظ صفرًا، وبانر التجريبي بلا إعلان لقارئ الشاشة.
  assert.match(appJs, /state\.selected >= state\.today && findOldestMissing\(\)/,
    'حارس رسالة الاكتمال من يوم مستقبلي غائب');
  assert.match(appJs, /if \(v === '' \|\| !/, 'حقل فترة فارغ/غير رقمي لا يحتفظ بالقيمة السابقة');
  assert.match(indexHtml, /id="modeBanner" role="status" aria-live="polite"/,
    'بانر الوضع بلا منطقة حية');
});

test('حارس الخطة: افتراضيات normalizeBoard وSW عند خطأ HTTP ونهايات الأسطر', () => {
  // طفرة 12:56: showStreaks !== false ← === true عدّت؛ غياب الإعدادات
  // كان هيخفي السلاسل بدل الافتراضي «ظاهرة». تنفيذ فعلي للدالة المستخرجة.
  const start = appJs.indexOf('function normalizeBoard(data, demo = false)');
  const end = appJs.indexOf('function applyBoard', start);
  assert.ok(start >= 0 && end > start, 'normalizeBoard مش موجودة');
  const ctx = { isValidKey: (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) };
  vm.createContext(ctx);
  vm.runInContext(appJs.slice(start, end) + ';this.normalizeBoard = normalizeBoard;', ctx);
  const board = ctx.normalizeBoard({ participants: [{ id: 1, name: 'سليم' }] });
  assert.deepEqual(
    [board.settings.showStreaks, board.settings.showTable, board.settings.showRecordCard],
    [true, true, true], 'غياب الإعدادات أخفى أقسامًا افتراضيًا ظاهرة');
  // مراجعة 12:56 بمحاكاة: رد 500 كان يرجع بدل النسخة المخزنة السليمة.
  const sw = read('sw.js');
  assert.match(sw, /const rawCached = await safeCacheMatch\(isNavigate \? 'index\.html' : request, \{ ignoreSearch: true \}\);[\s\S]*?return \(isNavigate \? cached : exactCached\) \|\| response;/,
    'SW ما بيقعش على الكاش عند رد HTTP خطأ');
  // تدريب 12:56: checkout بـCRLF وقّع 4 اختبارات على محتوى سليم.
  assert.match(read('.gitattributes'), /\* text=auto eol=lf/,
    'نهايات الأسطر مش مثبّتة في الريبو');
});

test('حارس الخطة: aria-pressed لأزرار التسجيل وبيئة نشر Pages مثبّتة', () => {
  // طفرتا 13:26 تسربتا: قلب aria-pressed لزر حاضر، وتغيير اسم بيئة
  // النشر من github-pages لغيرها عدّيا خضراء.
  assert.match(appJs, /presentBtn\.setAttribute\('aria-pressed', String\(status === 'present'\)\)/,
    'aria-pressed زر حاضر مش مربوط بالحالة الحالية');
  assert.match(appJs, /absentBtn\.setAttribute\('aria-pressed', String\(status === 'absent'\)\)/,
    'aria-pressed زر غائب مش مربوط بالحالة الحالية');
  assert.match(pagesWorkflow, /environment:\s*\n\s*name: github-pages/,
    'بيئة نشر Pages مش مثبّتة على github-pages');
  // مراجعة 13:26: صف النهاردة المختار كان بيخسر شريطه البينك.
  assert.match(stylesCss, /tr\.row-today\.row-selected th \{ border-inline-start: 6px solid var\(--today-bg\); \}/,
    'شريط النهاردة بيضيع لما الصف مختار');
});

test('حارس الخطة: لا تصادم مسارات بحالة الأحرف ولا خروج شبكة من الاختبارات', () => {
  // تدريب 13:26: readme.md جنب README.md عدّى على Linux وبيخبط على
  // Windows، واختبار fetch حقيقي للإنترنت عدّى أخضر من بوابة النشر.
  const skip = new Set(['.git', 'node_modules']);
  const walk = (dir) => readdirSync(new URL(dir ? `${dir}/` : './', root), { withFileTypes: true })
    .filter((e) => !skip.has(e.name))
    .flatMap((e) => (e.isDirectory() ? walk(dir ? `${dir}/${e.name}` : e.name) : [dir ? `${dir}/${e.name}` : e.name]));
  const seen = new Map();
  const collisions = [];
  for (const f of walk('')) {
    const key = f.toLowerCase();
    if (seen.has(key)) collisions.push(`${seen.get(key)} <> ${f}`);
    seen.set(key, f);
  }
  assert.deepEqual(collisions, [], `مسارات متصادمة بحالة الأحرف: ${collisions.join(', ')}`);
  const egress = new RegExp('(?<![\\w.])fetch' + '\\s*\\(\\s*[\'"`]https?://(?!localhost|127\\.)');
  assert.doesNotMatch(allTestSources, egress,
    'اختبار بينده شبكة حقيقية: العزل فرض مش اتفاق');
  // backtick ووحدات شبكة Node كانت أبواب خلفية لنفس الخروج (مراجعة 14:26)
  const nodeNet = new RegExp('(?:https?|net|dns|tls)' + '\\.(?:get|request|connect|lookup)\\s*\\(');
  assert.doesNotMatch(allTestSources, nodeNet, 'اختبار بيفتح شبكة بوحدة Node');
});

test('حارس الخطة: بنية وظيفة اختبار CI وتهريب أسرار config وسقف صفوف الجدول', () => {
  // مراجعة 14:26: working-directory على خطوة الاتفاق أو ref: main في
  // checkout أو if تعبيري كانوا يعدّوا وCI تختبر غير المقصود أو لا تختبر.
  const testJob = section(pagesWorkflow, '  test:', '  test-tz:');
  assert.doesNotMatch(testJob, /^\s+if:/m, 'if داخل وظيفة الاختبار يعطّل خطواتها بصمت');
  assert.doesNotMatch(testJob, /^\s+ref:/m, 'checkout وظيفة الاختبار مثبت على مرجع غير كود التشغيلة');
  assert.equal((testJob.match(/working-directory:/g) ?? []).length, 1,
    'working-directory واحدة بس في وظيفة الاختبار (خطوة worker)');
  const agreementStep = section(testJob, 'name: Agreement contract tests', 'name: Worker tests');
  assert.doesNotMatch(agreementStep, /working-directory/,
    'خطوة اختبارات الاتفاق لازم تشتغل من جذر الريبو');
  // طفرة 14:26: حقن الأسرار خامًا في config.js عدّى؛ التهريب JSON مرتين بالضبط
  assert.equal((pagesWorkflow.match(/json\.dumps\(sys\.stdin\.read\(\)\)/g) ?? []).length, 2,
    'تهريب JSON لأسرار config.js نقص عن مرتين');
  // طفرة 14:26: قصّ سقف صفوف الجدول لـ60 عدّى؛ السقف ما ينزلش عن 2000
  const cap = Number(appJs.match(/rows < (\d+)/)?.[1]);
  assert.ok(cap >= 2000, `سقف صفوف الجدول ${cap} يقصّ السجل بصمت`);
  // مراجعة 14:26: تركيز الحالة المضغوطة وقاعدة شارة السلسلة الميتة
  assert.match(stylesCss, /\.btn\[aria-pressed="true"\]:focus-visible/,
    'حلقة تركيز الزر المضغوط اختفت');
  assert.doesNotMatch(stylesCss, /\.streak-detail \.badge|dark"\] select/,
    'قاعدة CSS ميتة رجعت');
});

test('حارس الخطة: لا تأكيد تافه وحد أدنى لعدد التأكيدات وشكل safeEqual ثابت الزمن', () => {
  // طفرتا 14:56: تفريغ تأكيد تافه وإضافة a!==b أول safeEqual
  // عدّوا 75/75+75/75؛ العدد ثابت والتوقيت لا تراه الاختبارات الوظيفية.
  const trivial = new RegExp('assert' + '\\.(ok\\(true\\)|equal\\(true,\\s*true\\)|notEqual\\(.*,\\s*(undefined|null)\\))'); // notEqual(x, undefined) تسربت في طفرات 23:56
  assert.doesNotMatch(allTestSources, trivial, 'تأكيد تافه يفرّغ اختبارًا والعدد ثابت');
  // طفرة 18:26 تسربت: equal(1,1) فرّغ اختبارًا والنمط ما شافوش.
  const trivialLiteral = new RegExp('assert' + '\\.(?:equal|strictEqual|deepEqual)\\(\\s*(\\d+|\'[^\']*\'|"[^"]*")\\s*,\\s*\\1\\s*\\)');
  assert.doesNotMatch(allTestSources, trivialLiteral, 'تأكيد حرفي متماثل يفرّغ اختبارًا');
  // طفرة 21:26 تسربت: تأكيد ok بمعرّف مكرر فرّغ اختبارًا والعدد ثابت،
  // وإضعاف مقارنة الحد بطرح رقم عدّى أخضر.
  const trivialIdent = new RegExp('assert' + '\\.ok\\(\\s*[A-Za-z_$][\\w$]*\\s*\\)');
  assert.doesNotMatch(allTestSources, trivialIdent, 'تأكيد بمعرّف مجرد يفرّغ اختبارًا');
  // طفرة 04:26 تسربت: تأكيد حسابي ثابت الطرفين فرّغ اختبارًا والعدد ثابت.
  const trivialConst = new RegExp('assert' + '\\.(?:equal|strictEqual|deepEqual)\\(\\s*[\\d\\s+\\-*/%().]+,\\s*[\\d\\s+\\-*/%().]+\\)');
  assert.doesNotMatch(allTestSources, trivialConst, 'تأكيد حسابي ثابت يفرّغ اختبارًا');
  const floorWeaken = new RegExp('floor' + '\\s*-\\s*\\d');
  assert.doesNotMatch(allTestSources, floorWeaken, 'إضعاف حد الاختبارات بطرح رقم');
  const floors = {
    'test/agreement.test.mjs': 1610,
    'worker/test/handlers.test.mjs': 1514,
    'worker/test/reminders.test.mjs': 358,
    'worker/test/streaks.test.mjs': 271,
  };
  for (const [file, floor] of Object.entries(floors)) {
    const count = (read(file).match(/assert[.]/g) ?? []).length;
    assert.ok(count >= floor, `تأكيدات ${file} نقصت: ${count} < ${floor}`);
  }
  const safeEqualBody = section(workerIndex, 'function safeEqual', '\n}\n');
  assert.doesNotMatch(safeEqualBody, /\ba\s*[!=]==\s*b\b/, 'رجوع مبكر في safeEqual يسرّب التوقيت');
  assert.match(safeEqualBody, /Math\.max\(a\.length, b\.length\)/, 'حلقة safeEqual لا تغطي الطول الأكبر');
  assert.match(safeEqualBody, /diff \|=/, 'تراكم diff اختفى من safeEqual');
});

test('حارس الخطة: لا أمر بناء wrangler ولا تعريف دالة مكرر ولا قدرة متصفح غير مجرودة', () => {
  // تدريب 14:56: [build] في wrangler.toml يتنفذ بعد البوابة وقبل الرفع،
  // وتعريف computeStreak ثانٍ يخلي الحارس يختبر الأول والمتصفح يشغّل الأخير.
  const wranglerToml = read('worker/wrangler.toml');
  assert.doesNotMatch(wranglerToml, /^\s*\[build\]/m, 'أمر بناء wrangler خطاف تنفيذ بعد البوابة');
  for (const file of ['app.js', 'shared/streaks.js', 'worker/src/index.js', 'worker/src/bot.js', 'worker/src/reminders.js']) {
    const names = [...read(file).matchAll(/^(?:export )?(?:async )?function (\w+)/gm)].map((m) => m[1]);
    assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], `تعريف دالة مكرر في ${file}`);
  }
  // بحث 14:56: جرد القدرات غير المستخدمة؛ إضافة قدرة جديدة تحدّث الجرد
  // وقرار Permissions-Policy معًا بدل دخولها صامتة.
  const capability = /getUserMedia|geolocation|navigator\.clipboard|requestFullscreen|PaymentRequest|navigator\.usb|navigator\.bluetooth|navigator\.serial|wakeLock|navigator\.share/;
  assert.doesNotMatch(appJs + indexHtml + serviceWorker, capability, 'قدرة متصفح قوية دخلت بلا تحديث جرد Permissions-Policy');
});

test('حارس الخطة: بانر بلا إعادة إعلان وأرقام عربية وإرشاد توكن واكتمال شاشة البوت', () => {
  // مراجعة 14:56: منطقة حية تُبنى كل دقيقة، وحقول فترة ترفض ١٤ صامتًا،
  // وحوار مشرف بلا مصدر توكن، وشاشة تسجيل بوت بلا سطر اكتمال.
  assert.match(appJs, /banner\.dataset\.sig !== bannerSig/, 'بانر الوضع يتعاد بناؤه كل تحديث');
  assert.match(appJs, /0x660/, 'تطبيع الأرقام العربية المشرقية اختفى من حقول الفترة');
  assert.match(indexHtml, /type="text" id="periodBefore" inputmode="numeric"/, 'حقل الفترة رجع number يصفّي العربية');
  assert.match(appJs, /مش كلمة مرور Telegram/, 'إرشاد مصدر توكن المشرف اختفى');
  assert.match(botJs, /اليوم ده اكتمل/, 'سطر اكتمال شاشة تسجيل البوت اختفى');
  assert.match(botJs, /dayCompleteness\(participants, records\[date\]\)/, 'اكتمال شاشة البوت لا يستخدم dayCompleteness');
});

test('حارس الخطة: صفر موارد خارجية ووصول جدول وفترة صارمة وحد تاريخ', () => {
  // بحث 15:26 (SRI): الواجهة صفر cross-origin؛ أي مورد خارجي جديد لازم
  // يعدّي بقرار وintegrity، لا يدخل صامتًا على صفحة شايلة توكن.
  assert.doesNotMatch(indexHtml + stylesCss, /(?:src|href)\s*=\s*"https?:|@import|url\(\s*['"]?https?:/,
    'مورد cross-origin دخل الواجهة بلا SRI/قرار');
  // مراجعة 15:26: محدد CSS ميت، وملاحظة حوار غير مربوطة، وجدول بلا
  // تمرير لوحة مفاتيح، وفترة غير رقمية تتحول لصفر محفوظ.
  assert.match(stylesCss, /\.period-controls input\[type="text"\]/, 'تنسيق حقلي الفترة ميت');
  assert.doesNotMatch(stylesCss, /\.period-controls input\[type="number"\]/, 'محدد number الميت رجع');
  assert.match(indexHtml, /id="adminTokenInput"[^>]*aria-describedby="adminDialogNote"/,
    'ملاحظة حوار التوكن غير مربوطة بالحقل');
  assert.match(indexHtml, /class="table-wrap" tabindex="0" role="region"/,
    'منطقة تمرير الجدول غير قابلة للوحة المفاتيح');
  assert.match(indexHtml, /id="dateInput" min="2026-12-22"/, 'حقل التاريخ بلا حد أدنى');
  assert.match(appJs, /!\/\^\[0-9\]\+\$\/\.test\(v\)/, 'إدخال فترة غير رقمي يتحول لصفر صامتًا');
});

test('حارس الخطة: نهاية جدول وسجلات غير نشط وتنقل لوحة وموارد بكل الصيغ', () => {
  // طفرات 15:56: قلب نهاية tableRange وسجلات مشارك غير نشط تسربا.
  assert.match(appJs, /dates\[dates\.length - 1\] > defEnd \? dates\[dates\.length - 1\] : defEnd/,
    'نهاية الجدول لا تمتد لآخر سجل بعد الفترة الافتراضية');
  assert.ok((botJs.match(/active = 1/g) ?? []).length >= 2, 'استعلام سجلات بلا قيد نشط');
  assert.doesNotMatch(botJs, /active IN \(0, ?1\)/, 'سجلات غير نشط ترجع في API');
  // تدريب 15:56: تنقل manifest كان يدهس بديل أوفلاين اللوحة.
  assert.match(serviceWorker, /request\.mode === 'navigate' &&\s*\(pathname === scopePath/,
    'أي تنقل يكتب فوق index.html');
  // مراجعة 15:56: موارد خارجية بصيغ اقتباس/srcset/داخلي كانت تعدي.
  const manifest = read('manifest.webmanifest');
  assert.doesNotMatch(indexHtml + stylesCss + manifest + serviceWorker,
    /(?:src|href|srcset|action|data)\s*=\s*['"]?https?:|@import|url\(\s*['"]?https?:|importScripts\s*\(|\son\w+\s*=/i,
    'مورد خارجي أو معالج داخلي بصيغة غير مفحوصة');
  assert.doesNotMatch(indexHtml, /<script(?![^>]*\bsrc=)/, 'سكربت داخلي في صفحة التوكن');
  // محدد حالة مكرر لاحقًا يتغلب على الأصلي واختبار أول ظهور أعمى عنه.
  for (const sel of ['.badge-present','.badge-absent','.badge-missing','.badge-standing','.badge-today','.badge-upcoming',
                     'td.cell-present','td.cell-absent','td.cell-missing','td.cell-upcoming','td.cell-before']) {
    const n = (stylesCss.match(new RegExp('^' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{', 'gm')) ?? []).length;
    assert.equal(n, 1, `محدد حالة ${sel} معرف ${n} مرة`);
  }
  // ملف مساعد باسم مستعار كان يسجل skip/only خارج الجرد.
  const helperSources = ['test', 'worker/test'].flatMap(walkTestFiles)
    .filter((f) => /\.[cm]?js$/.test(f)).map((f) => read(f)).join('\n');
  assert.doesNotMatch(helperSources, /import\s*\{[^}]*\btest\s+as\s+\w+/, 'استيراد test باسم مستعار يخفي skip/only');
  assert.doesNotMatch(helperSources, /\b\w+\.(skip|only|todo)\s*\(/, 'skip/only/todo في ملف مساعد');
  // حالات المهام مفردات مثبتة في الاختبار لا في البيانات وحدها.
  assert.deepEqual(tasks.states, ['مفتوح','شغال','متأجل','اتعمل-دلوقتي','محتاج-تأكيد-بعد-24-ساعة','مقفول'],
    'مفردات حالات المهام اتغيرت بلا قرار');
  // توكن ببياض داخلي وفشل حفظ اختيار صامت.
  assert.ok(appJs.includes(String.raw`/^[\x21-\x7E]+$/.test(token)`), 'توكن بمسافة داخلية يتحفظ');
  assert.ok((appJs.match(/ما اتحفظش على الجهاز/g) ?? []).length >= 3, 'فشل حفظ ثيم/فترة/عرض الكل صامت');
  // قواعد AGENTS نفسها محروسة، وconfig المولد يتحقق نحويًا قبل الرفع.
  const agents = read('AGENTS.md');
  for (const phrase of ['AGREEMENT.md','تعديل واحد ضيق','اختبارات الاتفاق وworker قبل وبعد','الموقع الحي','نسخة كاش'])
    assert.ok(agents.includes(phrase), `قاعدة AGENTS مفقودة: ${phrase}`);
  assert.match(pagesWorkflow, /node --check _site\/config\.js/, 'config.js المنشور بلا فحص صياغة');
  // خطافات npm: مفاتيح scripts مثبتة ولا .npmrc يبدل shell.
  assert.deepEqual(Object.keys(workerPackage.scripts).sort(),
    ['db:schema:local','db:schema:remote','deploy','dev','test'], 'مفتاح scripts جديد بلا مراجعة');
  // تهدئة اعتماديات (بحث 19:26): worker/.npmrc قائمة سماح حرفية بسطر
  // min-release-age=3 بس، وأي مفتاح تاني (script-shell/registry/توكن) ممنوع.
  assert.equal(existsSync(new URL('.npmrc', root)), false, '.npmrc في الجذر غير مراجع');
  assert.equal(read('worker/.npmrc'), 'min-release-age=3\n',
    'worker/.npmrc اتغير عن تهدئة الاعتماديات المراجعة');
  // تقليل الحركة في JS لا CSS: smooth الصريحة تتجاوز media query (بحث 16:26).
  assert.match(appJs, /prefers-reduced-motion: reduce/, 'تمرير سلس بلا احترام تقليل الحركة');
  assert.doesNotMatch(appJs, /behavior: 'smooth'/, 'smooth غير مربوطة بفحص تقليل الحركة');
  // توكن hash ببياض لا يُخزن فيعلق وضع المشرف (تدريب 16:26).
  assert.ok(appJs.includes(String.raw`/^[\x21-\x7E]+$/.test(token)) {`) && appJs.indexOf('history.replaceState') < appJs.indexOf('localStorage.setItem(ADMIN_KEY, token)'),
    'توكن رابط غير ASCII يُخزن فيعلق التسجيل بلا 401');
  assert.match(appJs, /\[\^\\x21-\\x7E\]/, 'حوار التوكن يقبل عربي/إيموجي يقع في هيدر Authorization');
  assert.match(appJs, /key\.toLowerCase\(\) === 'view'\) clean\.searchParams\.delete\(key\)/, '?view= يفضل في العنوان بعد رابط المشرف');
  assert.match(stylesCss, /\.admin-bar-actions \{[^}]*flex-wrap: wrap/, 'أزرار شريط المشرف لا تلف على الشاشات الضيقة');
  // تنقل مجلد فرعي لا يدهس هيكل اللوحة: هوية مسار النطاق بالضبط (تدريب 16:26).
  assert.match(serviceWorker, /pathname === scopePath/, 'تنقل أي مجلد يكتب فوق هيكل اللوحة');
  // ترتيب مشاركين الواجهة تصاعدي بـsort (طفرة 16:26 تسربت).
  assert.match(appJs, /\(a\.sort - b\.sort\)/, 'ترتيب المشاركين في الواجهة معكوس');
});

test('حارس الخطة: حقول جسم API وقيمة المهلة ومحتوى viewport وصلاحيات CI وحفظ التوكن', () => {
  // طفرات 17:26 تسربت: participant_id بدل participantId، مهلة 120000،
  // maximum-scale في viewport — الوجود كان محروسًا والقيمة لا.
  assert.match(appJs, /body: JSON\.stringify\(\{ date, participantId: Number\(participantId\), status, \.\.\.\(expected !== undefined \? \{ expected \} : \{\}\) \}\)/,
    'حقول جسم POST /api/record انحرفت عن عقد الـworker');
  assert.match(workerIndex, /participantId/, 'الـworker لا يقرأ participantId');
  assert.match(appJs, /setTimeout\(\(\) => controller\.abort\(\), 12000\)/, 'مهلة جلب اللوحة اتغيرت بلا قرار');
  assert.match(indexHtml, /<meta name="viewport" content="width=device-width, initial-scale=1">/,
    'محتوى viewport اتغير');
  assert.doesNotMatch(indexHtml, /maximum-scale|user-scalable=no/, 'منع تكبير الشاشة يكسر الوصولية');
  // بحث 17:26: صلاحيات GITHUB_TOKEN موجودة بلا حارس؛ حذفها يرجع لافتراضي الريبو.
  assert.match(pagesWorkflow, /^permissions:\n  contents: read$/m, 'كتلة صلاحيات CI العليا غائبة أو موسعة');
  assert.doesNotMatch(pagesWorkflow, /write-all|read-all/, 'صلاحيات CI شاملة');
  assert.equal((pagesWorkflow.match(/: write$/gm) ?? []).length, 2, 'نطاقات كتابة CI غير صفحات/id-token فقط');
  // مراجعة 17:26: نجاح كاذب عند فشل حفظ التوكن، ورفض صامت لتوكن الرابط، وسلسلة سالبة.
  assert.match(appJs, /savedToken = localStorage\.getItem\(tokenKey\); \} catch/, 'قراءة إثبات حفظ التوكن برّه try ترمي بلا رسالة');
  assert.match(appJs, /if \(savedToken !== token\)/, 'فشل حفظ توكن المشرف يُبتلع');
  assert.match(appJs, /adminLinkError = \(adminLinkError \? adminLinkError \+ ' ' : ''\) \+ 'رابط المشرف/, 'توكن رابط مرفوض بلا رسالة أو يدهس تحذيرًا سابقًا');
  assert.match(appJs, /typeof p\.baseStreak === 'number' && Number\.isFinite\(p\.baseStreak\) && Math\.trunc\(p\.baseStreak\) <= 36600 \? Math\.max\(0, Math\.trunc\(p\.baseStreak\)\) : 0/, 'baseStreak سالب/كسري/مكرَه يمر للعرض');
});

test('حارس الخطة: تنظيف كاش SW ببادئة المشروع بس وقائمة التثبيت المسبق كاملة', async () => {
  // تدريب 17:56 منفذ: activate حذف كاش مشروع آخر على نفس أصل github.io،
  // وطفرة addAll(ASSETS.slice(0,2)) تسربت 161/161.
  const handlers = {};
  const deleted = [];
  const precached = [];
  const optional = [];
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController,
    URL,
    fetch: async (url) => ({ ok: true, clone() { return this; },
      text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>',
      headers: { get: () => url.includes('.js') ? 'text/javascript'
        : url.includes('.css') ? 'text/css' : url.endsWith('.svg') ? 'image/svg+xml'
        : url.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html' } }),
    caches: {
      keys: async () => ['fajr-board-v31', 'fajr-board-v34', 'fajr-board-staging-v1', 'other-project-v3', 'workbox-precache-v1'],
      delete: async (k) => { deleted.push(k); return true; },
      open: async () => ({ match: async (a) => ({ clone() { return this; }, text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>', headers: { get: () => String(a).includes('.js') ? 'text/javascript' : String(a).includes('.css') ? 'text/css' : 'text/html' } }), put: async (a) => { (['manifest.webmanifest', 'icons/icon.svg', '404.html'].includes(a) ? optional : precached).push(a); } }),
      match: async () => undefined,
    },
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let installDone;
  handlers.install({ waitUntil: (p) => { installDone = p; } });
  await installDone;
  assert.deepEqual([...precached].sort(), ['./', 'app.js?v=183', 'index.html', 'styles.css?v=183'],
    'قائمة الأصول الحرجة ناقصة أو اتغيرت');
  assert.deepEqual([...optional].sort(), ['404.html', 'icons/icon.svg', 'manifest.webmanifest'],
    'الأصول غير الحرجة مش أفضل-جهد منفصلة عن الذرّية');
  let activateDone;
  handlers.activate({ waitUntil: (p) => { activateDone = p; } });
  await activateDone;
  assert.deepEqual(deleted, ['fajr-board-v31', 'fajr-board-v34'],
    'تنظيف الكاش حذف كاش بره بادئة المشروع أو ساب نسخة قديمة منا');
});

test('حارس الخطة: خطوتا اختبار CI بأمرهما وكاش Actions محظور وخروج شبكي الواجهة مجرود', () => {
  // مراجعة 17:56: run:true في خطوة worker مر لأن regex اكتفى بسطر واحد،
  // وبحث 17:56: كاش Actions غير موقّع ووظيفة النشر بصلاحيات Pages.
  assert.equal((pagesWorkflow.match(/run: node --test "test\/\*\.test\.mjs"/g) ?? []).length, 4,
    'أمرا اختبار CI مش الاتنين موجودين حرفيًا');
  assert.doesNotMatch(pagesWorkflow, /actions\/cache|^\s+cache:/m,
    'كاش Actions دخل مسار الاختبار/النشر');
  // مراجعة 17:56: جرد الخروج الشبكي ما شملش fetch في app.js.
  assert.equal((appJs.match(/\bfetch\(/g) ?? []).length, 3, 'طلب fetch جديد في الواجهة بره الجرد'); // الثالث رجوع توكن المشرف 19:54
  assert.doesNotMatch(appJs, /sendBeacon|WebSocket|XMLHttpRequest/,
    'قناة خروج شبكي جديدة في الواجهة بره الجرد');
  // مراجعة 22:26: الجرد كان أعمى عن قنوات خروج برمجية أخرى.
  assert.doesNotMatch(appJs, /\bimport\s*\(|\bnew\s+(?:Image|Worker|EventSource)\s*\(/,
    'قناة خروج برمجية (import/Image/Worker/EventSource) ظهرت بره الجرد');
  // مراجعة 17:56: لفّ مجموعة اختبارات بشرط ثابت يفرّغها والعدد النصي ثابت.
  const deadBranch = new RegExp('if\\s*\\(\\s*' + 'false' + '\\s*\\)');
  assert.doesNotMatch(allTestSources, deadBranch, 'تسجيل اختبارات مشروط بفرع ميت');
  // طفرة 17:56: إزاحة الأرقام الفارسية 0x6f0→0x660 تسربت.
  assert.match(appJs, /\[۰-۹\]\/g, \(d\) => d\.charCodeAt\(0\) - 0x6f0/,
    'تحويل الأرقام الفارسية انحرف عن إزاحته');
  assert.match(appJs, /\[٠-٩\]\/g, \(d\) => d\.charCodeAt\(0\) - 0x660/,
    'تحويل الأرقام العربية المشرقية انحرف عن إزاحته');
  // مراجعة 17:56: تسجيل قبل بداية المبادرة من الموقع/التجريبي.
  assert.match(appJs, /e\.date < INITIATIVE_START/, 'حارس ما قبل البداية غائب من recordMany');
});

test('حارس الخطة: حقول manifest وأكشنز CI ومفتاح كاش SW ووجهة postRecord وتخطي نصي', async () => {
  // طفرات 18:56 تسربت: orientation landscape، تخفيض configure-pages،
  // وcache.put('index.html') في فرع cache-first يدهس بديل الأوفلاين.
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.orientation, 'portrait', 'اتجاه PWA مش portrait');
  assert.equal(manifest.theme_color, '#14161a', 'theme_color الـmanifest انحرف');
  assert.equal(manifest.background_color, '#14161a', 'background_color الـmanifest انحرف');
  assert.deepEqual(
    [...pagesWorkflow.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]).sort(),
    ['actions/checkout@v4', 'actions/checkout@v4', 'actions/checkout@v4', 'actions/configure-pages@v5',
      'actions/deploy-pages@v4', 'actions/setup-node@v4', 'actions/setup-node@v4', 'actions/upload-pages-artifact@v3'],
    'جرد أكشنز CI بإصداراتها اتغير بلا قرار');
  assert.match(pagesWorkflow, /rm -rf _site\n\s+mkdir -p _site\/icons/,
    'تجهيز _site بلا تنظيف قبله فملف متعقب زائد يُنشر على نفس الأصل');
  // تدريب 18:56 منفذ: تخطي بسبب نصي عطّل اختبار دليل والبوابة خضراء.
  const skipAny = new RegExp('\\{\\s*\\[?\\s*[\\u0022\\u0027\\u0060]?(skip|todo)[\\u0022\\u0027\\u0060]?\\s*\\]?\\s*:');
  assert.doesNotMatch(allTestSources, skipAny, 'تخطي اختبار بأي صيغة قيمة ممنوع');
  // مراجعة 18:56: مصارف/قدرات بره جرد الحارس.
  assert.doesNotMatch(appJs, /\bsrcdoc\b|\bDOMParser\b|\blocation\s*=[^=]/,
    'مصرف DOM جديد بره الجرد');
  assert.doesNotMatch(appJs, /\bNotification\b|\bPushManager\b|navigator\.credentials/,
    'قدرة متصفح قوية جديدة بره الجرد');
  // مراجعة 18:56: وجهة postRecord (حاملة توكن المشرف) سلوكيًا لا نصيًا.
  const postFn = section(appJs, 'async function postRecord', '/* ================= منطق السجل');
  const sandbox = { seen: null, result: null, AbortController, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(`
    const state = { apiBase: 'https://api.test' };
    const apiAdminToken = () => 'tok';
    const fetch = async (url, opts) => { this.seen = { url, opts }; return { ok: true, json: async () => ({ ok: true, date: '2026-12-29', participantId: 2, status: 'present' }) }; };
    ${postFn}
    this.result = postRecord('2026-12-29', 2, 'present');
  `, sandbox);
  await sandbox.result;
  assert.equal(sandbox.seen.url, 'https://api.test/api/record', 'وجهة postRecord انحرفت');
  assert.equal(sandbox.seen.opts.headers.Authorization, 'Bearer tok', 'هيدر توكن postRecord انحرف');
  assert.ok(sandbox.seen.opts.signal, 'طلب التسجيل بلا مهلة إلغاء');
  // طفرة 18:26 تسربت: method PUT عدّى لأن الاختبار أكد URL والهيدر بس.
  assert.equal(sandbox.seen.opts.method, 'POST', 'طريقة postRecord مش POST');
  assert.equal(sandbox.seen.opts.headers['Content-Type'], 'application/json',
    'نوع محتوى postRecord انحرف');
  assert.deepEqual(JSON.parse(sandbox.seen.opts.body),
    { date: '2026-12-29', participantId: 2, status: 'present' }, 'جسم postRecord انحرف');
  // SW cache-first: جلب manifest ناجح يكتب بمفتاح الطلب نفسه لا index.html.
  const handlers = {};
  const puts = [];
  const swSandbox = {
    console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: true, headers: { get: (h) => h === 'content-type' ? 'application/manifest+json' : null }, clone() { return this; } }),
    caches: {
      match: async () => undefined,
      open: async () => ({ put: async (k) => { puts.push(k); } }),
      keys: async () => [], delete: async () => true,
    },
  };
  swSandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(swSandbox);
  vm.runInContext(serviceWorker, swSandbox);
  const request = { method: 'GET', mode: 'cors', url: 'https://example.github.io/fajr-board/manifest.webmanifest' };
  let responded;
  handlers.fetch({ request, respondWith: (p) => { responded = p; }, waitUntil: () => {} });
  await responded;
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(puts, ['manifest.webmanifest'], 'فرع cache-first كتب بمفتاح غير هويته المعروفة فدهس بديل الأوفلاين'); // مفتاح معروف بلا query (03:56)
});

test('حارس الخطة: مرساة بداية ثابتة وتباين صف النهاردة وشارة مكتمل في الثيمين', () => {
  // مسح أول يوم كله حرّك knownStart فاختفى اليوم من الجدول وبحث الناقص
  // واتحسب baseStreak من مرساة غلط (مراجعة 19:26). استخراج الدالة فعليًا:
  const fn = appJs.match(/function knownStart\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'knownStart مش موجودة');
  const run = (mode, dates) => vm.runInNewContext(
    `${fn}; knownStart()`,
    { state: { mode, today: '2027-01-02' }, INITIATIVE_START: '2026-12-22', recordDates: () => dates,
      addDays: (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10) },
  );
  assert.equal(run('api', ['2026-12-23', '2026-12-24']), '2026-12-22',
    'مسح 22/12 حرّك بداية الجدول');
  assert.equal(run('api', ['2026-12-22']), '2026-12-22');
  assert.equal(run('demo', ['2026-12-28']), '2026-12-28', 'التجريبي بدايته أول سجل نسبي');
  assert.equal(run('api', []), null, 'صفر سجلات اخترع بداية');
  // طفرة --today-row الغامق لبينك فاتح عدّت بتباين 1.03:1 (طفرة 19:26)،
  // وشارة مكتمل في الغامق كانت 3.04:1 (مراجعة 19:26، مهمة 69).
  const darkBlock = stylesCss.match(/html\[data-theme="dark"\] \{([^}]*)\}/)?.[1] ?? '';
  const darkVar = (name) => darkBlock.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
  assert.ok(contrastRatio(cssVariable('ink'), cssVariable('today-row')) >= 4.5,
    'تباين حبر صف النهاردة في الفاتح أقل من 4.5');
  assert.ok(contrastRatio(darkVar('ink'), darkVar('today-row')) >= 4.5,
    'تباين حبر صف النهاردة في الغامق أقل من 4.5');
  const badgeDark = stylesCss.match(
    /html\[data-theme="dark"\] \.badge-complete \{ color: (#[0-9a-f]{6})/i)?.[1];
  assert.ok(badgeDark, 'شارة مكتمل بلا تجاوز غامق');
  assert.ok(contrastRatio(badgeDark, darkVar('paper')) >= 4.5,
    'تباين شارة مكتمل في الغامق أقل من 4.5');
  assert.ok(contrastRatio(cssVariable('present-bg'), cssVariable('paper')) >= 4.5,
    'تباين شارة مكتمل في الفاتح أقل من 4.5');
});

test('حارس الخطة: مسح اليوم null وأدلة الخريطة بهويتها وختم السجل وفهرس التاريخ', () => {
  // طفرات 19:54 تسربت 4/6: مسح اليوم بقى absent، تبديل أدلة الخريطة،
  // ختم tasks.updated رجع للوراء، حذف فهرس records(date) — كلها خضراء.
  const clearHandler = section(appJs, "$('clearDayBtn').addEventListener", "$('nextMissingBtn').addEventListener");
  assert.match(clearHandler, /status: null/, 'مسح اليوم لا يبني status:null');
  assert.doesNotMatch(clearHandler, /'absent'/, 'مسح اليوم يتحول لغياب');
  // هوية الدليل: كل بند دليله الآلي لازم يحمل كلمة البند نفسه، فالتبديل يقع.
  const identity = [
    ['غامق افتراضيًا', 'الثيم'], ['واقف هنا أزرق', 'ألوان الحالات'],
    ['الجدول يبدأ', 'الجدول يبدأ'], ['يغيّر/يمسح', 'التسجيل والمسح'],
    ['الناقص يفضل', 'الناقص يفضل'], ['الكل حاضر', 'الكل حاضر'],
    ['تذكير البوت', 'التذكير'],
  ];
  for (const [itemKey, testKey] of identity) {
    const item = coverage.items.find((i) => i.agreement.includes(itemKey));
    assert.ok(item, `بند ${itemKey} غائب من الخريطة`);
    const names = item.evidence.filter((e) => e.kind === 'automated').map((e) => e.test);
    assert.ok(names.some((n) => n.includes(testKey)),
      `دليل بند «${itemKey}» لا يحمل هويته: ${names}`);
  }
  const progressMd = read('سجل-الشغل/progress.md');
  const progressStamp = progressMd.match(/آخر تحديث: (\d{4}-\d{2}-\d{2} \d{2}:\d{2})/)?.[1];
  assert.equal(tasks.updated, progressStamp, 'ختم tasks.json لا يساوي آخر تحديث في progress.md');
  assert.match(schemaSql, /CREATE INDEX IF NOT EXISTS idx_records_date ON records \(date\)/,
    'فهرس records(date) اتحذف');
  // مراجعة 19:54: معاينة محلية على كل الواجهات تخدم الأسرار، وحقول manifest
  // الأساسية غير مثبتة، وحد الصف المختار في الغامق 2.08:1.
  assert.match(readmeMd, /http\.server 8000 --bind 127\.0\.0\.1/, 'معاينة README بلا ربط محلي');
  assert.doesNotMatch(readmeMd, /http\.server 8000\s*$/m, 'أمر معاينة عارٍ يخدم جذر الريبو للشبكة');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'مبادرة رجال الفجر');
  assert.equal(manifest.short_name, 'رجال الفجر');
  assert.equal(manifest.lang, 'ar');
  assert.equal(manifest.dir, 'rtl');
  assert.ok(manifest.icons?.some((i) => i.src === 'icons/icon.svg'), 'أيقونة manifest غائبة');
  const darkBlock = stylesCss.match(/html\[data-theme="dark"\] \{([^}]*)\}/)?.[1] ?? '';
  const darkLine = darkBlock.match(/--standing-line:\s*(#[0-9a-f]{6})/i)?.[1];
  const darkPaper = darkBlock.match(/--paper:\s*(#[0-9a-f]{6})/i)?.[1];
  assert.ok(darkLine && contrastRatio(darkLine, darkPaper) >= 3,
    'حد الصف المختار في الغامق أقل من 3:1');
  assert.match(stylesCss, /tr\.row-selected th,\ntr\.row-selected td \{\n  border-top: 4px solid var\(--standing-line\)/,
    'حد الصف المختار لا يستخدم --standing-line');
  // تدريب 19:54: توكن مشاهدة قديم يقفل المالك رغم توكن مشرف صالح،
  // ومراجعة 19:54: قصّ/رفض مدة الفترة صامت.
  const fetchBoard = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  assert.match(fetchBoard, /catch \(primaryError\)[\s\S]*?!apiAdminToken\(\)/, 'جلب اللوحة بلا رجوع لتوكن المشرف عند فشل الأساسي');
  assert.match(fetchBoard, /Authorization: 'Bearer ' \+ apiAdminToken\(\)/, 'رجوع اللوحة لا يرسل توكن المشرف');
  const period = section(appJs, 'const onPeriodChange', "$('showAllBtn')");
  assert.match(period, /المدة لازم رقم صحيح/, 'رفض مدة غير رقمية صامت');
  assert.match(period, /أقصى مدة هنا/, 'قصّ مدة فوق الحد صامت');
});

test('حارس الخطة: هوية wrangler وبذرة الإعدادات ومفاتيح JSON المكررة', () => {
  // طفرات/تدريب 20:26: تخفيض compatibility_date وبذرة showStreaks=0
  // وname/binding/database_name غلط كلها عدّت والبوابة خضراء، ومفتاح
  // JSON مكرر في tasks.json ابتلعه JSON.parse صامتًا (قاعدة 79 على
  // الحارس نفسه). تغيير أي قيمة هنا قرار صريح يعدّل الاختبار معاه.
  assert.match(wranglerToml, /^name = "fajr-board"$/m, 'اسم الـworker اتغير');
  assert.match(wranglerToml, /^main = "src\/index\.js"$/m, 'مدخل الـworker اتغير');
  assert.match(wranglerToml, /^compatibility_date = "2025-06-01"$/m,
    'compatibility_date اتغيرت بلا قرار');
  assert.match(wranglerToml, /^binding = "DB"$/m, 'binding قاعدة D1 اتغير');
  assert.match(wranglerToml, /^database_name = "fajr-board"$/m,
    'اسم قاعدة D1 اتغير');
  for (const [key, value] of [
    ['title', 'مبادرة رجال الفجر'], ['showStreaks', '1'], ['showTable', '1'],
    ['showRecordCard', '1'], ['start_date', ''],
  ]) {
    assert.ok(schemaSql.includes(`('${key}',`) &&
      new RegExp(`\\('${key}',\\s*'${value}'\\)`).test(schemaSql),
      `بذرة إعداد ${key} مش ${value || 'فارغة'}`);
  }
  // مسح نصي: مفتاح مكرر داخل نفس الكائن في أي JSON يقرأه الحارس.
  const dupKeys = (text) => {
    const stack = [];
    const dups = [];
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"') {
        let j = i + 1;
        while (text[j] !== '"') { if (text[j] === '\\') j += 1; j += 1; }
        // فك ترميز رسمي: "upd\\u0061ted" هو updated دلاليًا وكان يفلت
        // من مقارنة الصورة الخام (تدريب 20:56).
        let raw;
        try { raw = JSON.parse(text.slice(i, j + 1)); } catch (e) { raw = text.slice(i + 1, j); }
        let k = j + 1;
        while (/\s/.test(text[k] ?? '')) k += 1;
        const top = stack.at(-1);
        if (text[k] === ':' && top?.type === 'obj') {
          if (top.keys.has(raw)) dups.push(raw);
          top.keys.add(raw);
        }
        i = j + 1;
      } else if (ch === '{') { stack.push({ type: 'obj', keys: new Set() }); i += 1; }
      else if (ch === '[') { stack.push({ type: 'arr' }); i += 1; }
      else if (ch === '}' || ch === ']') { stack.pop(); i += 1; }
      else i += 1;
    }
    return dups;
  };
  for (const path of ['سجل-الشغل/tasks.json', 'test/agreement-coverage.json',
    'worker/package.json', 'manifest.webmanifest']) {
    assert.deepEqual(dupKeys(read(path)), [], `مفاتيح مكررة في ${path}`);
  }
  assert.deepEqual(dupKeys('{"a":1,"a":2}'), ['a'], 'كاشف المفاتيح المكررة أعمى');
  assert.deepEqual(dupKeys('{"a":1,"\\u0061":2}'), ['a'], 'مفتاح مهرب Unicode يفلت من الكاشف');
});

test('حارس الخطة: بديل المشرف يحذر ومهلته مستقلة وSW يتجاهل الاستعلام وتركيز الجدول', () => {
  // مراجعة 20:26: نجاح بديل توكن المشرف أخفى كسر viewToken، ومهلة
  // واحدة ألغت البديل، وبديل SW الأوفلاين فشل عند اختلاف ?v=، ومنطقة
  // الجدول القابلة للتركيز بره قائمة :focus-visible، و?view= بقى في
  // العنوان بلا رابط مشرف.
  const fetchBoard = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  assert.match(fetchBoard, /رابط المشاهدة مكسور/, 'نجاح البديل لا يحذر من كسر رابط المشاهدة');
  assert.match(fetchBoard, /const fallback = new AbortController\(\)/,
    'محاولة البديل تتقاسم مهلة المحاولة الأولى');
  assert.match(appJs, /key\.toLowerCase\(\) === 'view'/,
    '?view= بصيغه لا يُنظف إلا مع رابط المشرف');
  // بحث كاش واحد قبل الشبكة يخدم خطأ HTTP والفشل والمهلة معًا (21:26)
  assert.equal((serviceWorker.match(/ignoreSearch: true/g) ?? []).length, 4, // الحالي + السابق + اكتمال حزمته (09:26)
    'بديل SW الأوفلاين لا يتجاهل ?v=');
  for (const selector of ['.btn:focus-visible', 'input:focus-visible',
    '.date-cell-btn:focus-visible', '.table-wrap:focus-visible']) {
    assert.ok(stylesCss.includes(selector), `مؤشر تركيز ${selector} غائب`);
  }
});

test('حارس الخطة: defer ورتيبة runs-on وتفرد بنود الاتفاق ومرساة البند الحي', () => {
  // طفرات/تدريب 20:56: async بدل defer يسبق DOMContentLoaded فلا init،
  // وصورة ubuntu-20.04 المتقاعدة توقف CI، وبند مكرر يحل محل بند الاختبار
  // الحي والعدد والاتساق الداخلي أخضران.
  const scripts = [...indexHtml.matchAll(/<script[^>]*src="([^"]+)"([^>]*)>/g)];
  assert.deepEqual(scripts.map((m) => m[1]), ['config.js', 'app.js?v=183']);
  for (const m of scripts) {
    assert.match(m[2], /\bdefer\b/, `سكربت بلا defer: ${m[1]}`);
    assert.doesNotMatch(m[2], /\basync\b/, `سكربت async يسبق DOMContentLoaded: ${m[1]}`);
  }
  const runsOn = [...pagesWorkflow.matchAll(/runs-on:\s*(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(runsOn, ['ubuntu-latest', 'ubuntu-latest', 'ubuntu-latest'], 'صورة CI خارج قائمة السماح الحية');
  const items = [...agreement.matchAll(/^- \[[ x]\] (.+)$/gm)].map((m) => m[1].trim());
  assert.equal(new Set(items).size, items.length, 'بند اتفاق مكرر يخفي بندًا ساقطًا');
  const live = coverage.items.flatMap((i) => i.evidence).filter((e) => e.kind === 'live');
  assert.ok(live.length >= 1, 'دليل الاختبار الحي اختفى من الخريطة');
  assert.match(live[0].procedure, /لقطة|استعادة/, 'إجراء البند الحي فقد اللقطة/الاستعادة');
});

test('حارس الخطة: تسلسل التحديث وapiBase وتنظيف view وصدق README', () => {
  // تدريب/مراجعة 20:56: رد تحديث قديم متأخر يدهس أحدث، وapiBase فيه
  // fragment يكسر المسار صامتًا، و?VIEW= يفلت من التنظيف، وREADME يدّعي
  // أوفلاين/اشتراك سلاسل غير موجودين.
  const refreshFn = section(appJs, 'async function refresh(manual)', 'async function init()');
  assert.match(refreshFn, /const seq = \+\+state\.refreshSeq/, 'التحديث بلا رقم تسلسل');
  assert.equal((refreshFn.match(/seq !== state\.refreshSeq/g) ?? []).length, 3,
    'فرع تحديث يطبق ردًا قديمًا متأخرًا');
  assert.match(appJs, /u\.search \|\| u\.hash \|\| \/\[\?#\]\/\.test\(rawApiBase\) \|\| u\.username/, 'apiBase بلا رفض query/fragment ولو فارغة');
  assert.match(appJs, /إعداد apiBase غلط/, 'خطأ apiBase لا يسمي الإعداد');
  assert.match(appJs, /key\.toLowerCase\(\) === 'view'/, 'تنظيف view حساس لحالة الأحرف');
  assert.match(appJs, /بتوكن المشرف/, 'تحذير بديل المشرف اختفى');
  assert.doesNotMatch(readmeMd, /آخر حالة معروفة/, 'README يدّعي أوفلاين بيانات غير موجود');
  assert.doesNotMatch(readmeMd, /المشترك بين الموقع والبوت/, 'README يدّعي اشتراك سلاسل غير موجود');
});

test('حارس الخطة: مهلة البديل تشمل الجسم والتسلسل عند الجلب ومفاتيح التخزين عقود', () => {
  // فحص 21:26: جسم بديل معلّق بعد الترويسات علّق الصفحة (تدريب+مراجعة)،
  // وحجز refreshSeq قبل خروج busy أبطل جلبًا جاريًا وmodeReason أثر جانبي
  // بره حارس التسلسل، وإعادة تسمية مفتاح تخزين تيتّم توكن المشرف صامتًا،
  // واتجاه تقليل الحركة وapiBase بمسار ونجاح إعادة تعيين التجريبي الكاذب
  // وعناوين مهام مكررة كلها كانت بره البوابة.
  const fetchBoard = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  assert.ok(fetchBoard.indexOf('await res.json()') < fetchBoard.indexOf('clearTimeout(fallbackTimer)'),
    'مؤقت البديل يتمسح قبل قراءة الجسم فالتعليق بعده بلا مهلة');
  assert.doesNotMatch(fetchBoard, /state\.modeReason\s*=/,
    'سبب الوضع أثر جانبي داخل الجلب يفلت من حارس التسلسل');
  const refreshFn = section(appJs, 'async function refresh(manual)', 'async function init()');
  assert.ok(refreshFn.indexOf('if (state.busy)') < refreshFn.lastIndexOf('++state.refreshSeq'),
    'رقم التسلسل يُحجز قبل فحص الانشغال فيبطل جلبًا جاريًا');
  assert.equal((refreshFn.match(/state\.modeReason = reason/g) ?? []).length, 2,
    'سبب الوضع لا يطبق بعد فحص التسلسل في الفرعين');
  for (const [name, value] of [
    ['DEMO_KEY', 'fajr-board-demo-v1'], ['ADMIN_KEY', 'fajr-board-admin-token'],
    ['PERIOD_KEY', 'fajr-board-period-v1'], ['SHOW_ALL_KEY', 'fajr-board-show-all-v1'],
  ]) {
    assert.ok(appJs.includes(`const ${name} = '${value}';`),
      `مفتاح تخزين ${name} اتغير بلا ترحيل صريح للقديم`);
  }
  assert.match(appJs, /matches \? 'auto' : 'smooth'/,
    'اتجاه تقليل الحركة مقلوب: المفعّل يحصل على تمرير سلس');
  assert.match(appJs, /u\.pathname !== '\/'/, 'apiBase بمسار يقبل ثم يفشل كعطل عام');
  assert.match(appJs, /cleared = localStorage\.getItem\(DEMO_KEY\) === null/,
    'نجاح إعادة تعيين التجريبي بلا قراءة راجعة');
  const titles = tasks.tasks.map((task) => task.title.trim());
  assert.equal(new Set(titles).size, titles.length, 'عنوان مهمة مكرر: فجوة مسجلة مرتين برقمين');
  assert.match(serviceWorker, /Promise\.race\(\[\s*network,/,
    'SW بلا مهلة شبكة عند وجود كاش فالتعليق يحبس التنقل');
  assert.match(readmeMd, /لا تُحفظ أوفلاين بعد \(مهمة 17\)/, 'README ينسب الأوفلاين لمهمة غلط');
  assert.match(readmeMd, /حسابه المستقل — مهمة 13/, 'README ينسب حساب السلسلة لمهمة غلط');
});

test('حارس الخطة: مهلة SW مثبّتة ونسخة الأصل الدقيقة وpreview_urls مقفولة وحوار المشرف يعيد التأكيد', () => {
  // فحص 21:56: رفع مهلة SW لـ30 ثانية تسرب صامتًا (طفرة)، ونسخة أصل
  // قديمة كانت تكسب سباق البطء فتختلط بنسخة HTML جديدة (مراجعة)، وروابط
  // نسخ Worker عامة على إنتاج افتراضيًا (بحث)، وحوار مشرف فتح في تجريبي
  // ثم صار API بوعد قديم، ونصوص تعد بجدول/بطاقة مخفيين.
  assert.match(serviceWorker, /setTimeout\(\(\) => resolve\(exactCached\), 3500\)/,
    'مهلة SW اتغيرت أو رجعت للنسخة غير الدقيقة');
  assert.match(serviceWorker, /const exactCached = !requestPrivate && rawExact && typeMatches\(request, rawExact\) \? rawExact : undefined;/,
    'بديل البطء لا يميز نسخة الأصل المطلوبة بالضبط');
  assert.match(serviceWorker, /\/\^fajr-board-v\\d\+\$\//,
    'تنظيف الكاش رجع لبادئة واسعة تمسح بيئة شقيقة');
  assert.match(wranglerToml, /^preview_urls = false$/m,
    'روابط نسخ Worker العامة على موارد الإنتاج رجعت افتراضيًا');
  assert.match(appJs, /if \(dialogMode !== state\.mode\)/,
    'حوار المشرف يحفظ بلا إعادة تأكيد لو الوضع اتغير وهو مفتوح');
  assert.match(appJs, /state\.settings\.showTable \? ' وتشوف الجدول'/,
    'تلميح المشاهد يعد بجدول قد يكون مخفيًا');
  assert.match(appJs, /state\.settings\.showRecordCard \? ' دوس على تاريخ/,
    'سطر المدى يعد ببطاقة تسجيل قد تكون مخفية');
});

test('حارس الخطة: بداية ثابتة في الاتجاهين و#view ينظف وسقف تعليق SW وبانر تجريبي صادق', () => {
  // مراجعة 22:26: سجل قبل 22/12 جرّ الجدول و«أقدم ناقص» لأيام ممنوعة،
  // و#view=TOKEN فضل في العنوان، وشبكة معلّقة بلا نسخة دقيقة حبست
  // الصفحة بلا مهلة، وبانر التجريبي ادّعى سلاسل ثابتة بعد تعديلها،
  // وزرارا الكل حاضر/مسح اليوم بقيا مفعّلين بلا حاجة.
  const fn = appJs.match(/function knownStart\(\) \{[\s\S]*?\n\}/)?.[0];
  const run = (mode, dates) => vm.runInNewContext(
    `${fn}; knownStart()`,
    { state: { mode }, INITIATIVE_START: '2026-12-22', recordDates: () => dates },
  );
  assert.equal(run('api', ['2026-12-01', '2026-12-22']), '2026-12-22',
    'سجل قبل البداية جرّ بداية الجدول للوراء');
  assert.match(appJs, /\(\?:view\|%76iew[^)]*\)\(\?:=\|%3d\)\[\^&;\]\*/, '#view= في الـfragment لا يُنظَّف');
  assert.match(serviceWorker, /setTimeout\(\(\) => hangGuard\.abort\(\), 12000\)/,
    'سقف تعليق شبكة SW عند غياب النسخة الدقيقة غائب أو اتغير');
  assert.doesNotMatch(appJs, /السلاسل 18 و16 و16/,
    'بانر التجريبي يدّعي سلاسل ثابتة بعد تعديل البيانات');
  assert.match(appJs, /\$\('allPresentBtn'\)\.disabled = isBeforeStart\(state\.selected\) \|\| state\.participants\.every/,
    'زر الكل حاضر لا يُعطَّل عند اكتمال اليوم');
  assert.match(appJs, /\$\('clearDayBtn'\)\.disabled = state\.participants\.every/,
    'زر مسح اليوم لا يُعطَّل عند فراغ اليوم');
});

test('حارس الخطة: بديل اللوحة بلا view مكسور وفشل قديم لا يدهس وstatusOn بملكية صريحة وstreakAt يقف عند البداية وبوابة محارف اتجاه المصدر', () => {
  // مراجعة 22:56: البديل أعاد إرسال ?view= المحجوب نفسه، وcatch التحديث
  // بلا حارس تسلسل، وstatusOn قرأ خاصية موروثة، وstreakAt عدّ ما قبل
  // البداية فوق الأساس، و#foo=view= أفلت من التنظيف.
  assert.match(appJs, /fetch\(state\.apiBase \+ '\/api\/board', \{/,
    'بديل توكن المشرف يعيد إرسال ?view= المكسور');
  assert.match(appJs, /if \(seq !== state\.refreshSeq\) return; \/\/ فشل قديم/,
    'فشل تحديث قديم يدهس رسالة نجاح أحدث');
  assert.match(appJs, /hasOwnProperty\.call\(day, participantId\)/,
    'statusOn يقرأ خاصية موروثة لمعرّف مثل toString');
  assert.match(appJs, /while \(statusOn\(cursor, p\.id\) === 'present' && \(!ks \|\| cursor >= ks\)\)/,
    'streakAt يعدّ سجلات ما قبل البداية فوق الأساس');
  assert.match(appJs, /\[\^#&;\]\*\(\?:view\|%76iew/, '#foo=view=TOKEN يفلت من تنظيف العنوان');
  // بحث 22:56 بدليل Unicode (UTS #55): محرف اتجاه حرفي في الكود المصدري
  // يجعل ما يراه المراجع غير ما ينفذه المفسّر (Trojan Source)؛ العزل
  // الشرعي يُكتب هروبًا مرئيًا. صفر حاليًا في الملفات المتعقبة.
  const bidi = /[\u202A-\u202E\u2066-\u2069\u2028\u2029]/;
  for (const [name, src] of [['app.js', appJs], ['sw.js', serviceWorker],
    ['index.html', indexHtml], ['styles.css', stylesCss],
    ['worker/src/bot.js', botJs], ['worker/src/index.js', workerIndex]]) {
    assert.ok(!bidi.test(src), `محرف اتجاه حرفي خفي في ${name}`);
  }
});

test('حارس الخطة: سمة مكررة ووسم el وكاش SW الأول وألوان حالة بلا تجاوز ومدى جدول غير معكوس', async () => {
  // مراجعة وطفرات 23:26: سمة src مكررة يقرأها المتصفح أولًا والحارس
  // آخرًا، وel('script') يفلت من جرد المصارف، وفرع كاش SW الأول بلا
  // دليل، ومحدد أعلى أولوية يقلب لون حالة، ومدى جدول ينعكس بتاريخ قديم.
  for (const tag of indexHtml.matchAll(/<([a-zA-Z][^>\s]*)([^>]*)>/g)) {
    const attrs = tag[2].replace(/"[^"]*"|'[^']*'/g, '""');
    const names = [...attrs.matchAll(/([a-zA-Z][a-zA-Z0-9-]*)\s*(?:=|\s|$)/g)]
      .map((m) => m[1].toLowerCase());
    assert.equal(new Set(names).size, names.length,
      `سمة مكررة في وسم ${tag[1]}: المتصفح يأخذ الأولى والحارس يرى الأخيرة`);
  }
  const elFn = appJs.match(/function el\(tag, className, text\) \{[\s\S]*?\n\}/)?.[0];
  const elRun = (tag) => vm.runInNewContext(`${elFn}; el(${JSON.stringify(tag)}, 'x', 'نص')`,
    { document: { createElement: (t) => ({ tag: t }) } });
  assert.equal(elRun('div').tag, 'div', 'el رفض وسمًا مشروعًا');
  assert.throws(() => elRun('script'), /غير مسموح/, 'el يقبل script فيحوّل اسمًا مخزّنًا لكود');
  const elTags = [...new Set([...appJs.matchAll(/\bel\('([a-z]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(elTags, ['bdi', 'button', 'div', 'span', 'strong', 'td', 'th', 'tr'],
    'وسم el جديد بره قائمة السماح');
  // كل محدد يذكر كلاس حالة لازم يكون المحدد المعتمد حرفيًا، و!important
  // الوحيد في قاعدة الطباعة، فلا تجاوز بأولوية أعلى يقلب لونًا متفقًا عليه.
  const allowedSel = new Set(['.badge-present', '.badge-absent', '.badge-missing',
    '.badge-standing', '.badge-today', '.badge-upcoming', '.badge-provisional',
    '.badge-complete', '.badge-before', 'html[data-theme="dark"] .badge-complete',
    'td.cell-present', 'td.cell-absent', 'td.cell-missing', 'td.cell-upcoming', 'td.cell-before']);
  for (const line of stylesCss.split('\n')) {
    if (!/\.(badge|cell)-/.test(line) || !line.includes('{')) continue;
    const sel = line.slice(0, line.indexOf('{')).trim();
    assert.ok(allowedSel.has(sel), `محدد حالة غير معتمد يتجاوز اللون المتفق عليه: ${sel}`);
  }
  assert.equal((stylesCss.match(/!important/g) ?? []).length, 1,
    '!important جديد قد يقلب لون حالة بره المحددات المعتمدة');
  // بوابة محارف الاتجاه على كل مصدر منفذ/مهيئ متعقب لا ستة ملفات فقط،
  // وبمجموعة أوسع (ALM وLRM/RLM ونطاق 206A-206F) — مراجعة 23:26.
  const bidiWide = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u206A-\u206F\u2028\u2029]/;
  for (const path of ['app.js', 'sw.js', 'index.html', 'styles.css', 'shared/streaks.js',
    'worker/src/bot.js', 'worker/src/index.js', 'worker/src/reminders.js',
    'worker/schema.sql', 'config.example.js', 'manifest.webmanifest',
    '.github/workflows/pages.yml']) {
    assert.ok(!bidiWide.test(read(path)), `محرف اتجاه حرفي خفي في ${path}`);
  }
  // مدى الجدول بتاريخ خادم قبل البداية لا ينعكس.
  const rangeFn = appJs.match(/function tableRange\(\) \{[\s\S]*?\n\}/)?.[0];
  const range = vm.runInNewContext(`${rangeFn}; tableRange()`, {
    state: { today: '2026-12-01', period: { after: 7 } },
    knownStart: () => '2026-12-22',
    addDays: (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); },
    recordDates: () => [],
  });
  assert.deepEqual({ ...range }, { start: '2026-12-22', end: '2026-12-22' },
    'مدى الجدول انعكس بتاريخ خادم قبل بداية المبادرة');
  // فرع الكاش-أولًا في SW: كاش موجود وشبكة معلقة يرجع الكاش فورًا
  // (طفرة return network تسربت 94/94+93/93 في فحص 23:26).
  const handlers = {};
  const cachedResp = { ok: true, body: 'cached-manifest', headers: { get: (h) => h === 'content-type' ? 'application/manifest+json' : null } };
  const sandbox = {
    console, URL, setTimeout, clearTimeout, AbortController,
    fetch: () => new Promise(() => {}), // شبكة معلقة لا فاشلة
    caches: {
      match: async () => ({ ok: true, body: 'old-cache' }),
      open: async () => ({ put: async () => {}, match: async () => cachedResp }),
      keys: async () => [], delete: async () => true,
    },
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let responded;
  handlers.fetch({
    request: { method: 'GET', mode: 'cors', url: 'https://example.github.io/fajr-board/manifest.webmanifest' },
    respondWith: (p) => { responded = p; },
  });
  const winner = await Promise.race([
    responded,
    new Promise((resolve) => setTimeout(() => resolve('hung'), 200)),
  ]);
  assert.equal(winner, cachedResp, 'فرع الكاش-أولًا في SW حبس الأصل على شبكة معلقة رغم وجود كاش');
});

test('حارس الخطة: أمر npm test المحلي كامل ورفض قراءة كاش SW لا يكسر الشبكة', async () => {
  // طفرة 00:26 تسربت: تضييق scripts.test لملف واحد خلّى npm test أخضر
  // بـ66/96. ومراجعة 00:26: رفض caches.match كسر التنقل رغم شبكة سليمة.
  assert.equal(workerPackage.scripts.test, 'node --test "test/*.test.mjs"',
    'scripts.test اتضيّق فالاختبار المحلي أخضر ناقص');
  const handlers = {};
  const sandbox = {
    console, URL, Promise, setTimeout, clearTimeout, AbortController, Request,
    caches: {
      match: async () => { throw new Error('Cache Storage unavailable'); },
      open: async () => ({ put: async () => {}, addAll: async () => {},
        match: async () => { throw new Error('Cache Storage unavailable'); } }),
      keys: async () => [], delete: async () => true,
    },
    fetch: async () => ({ ok: true, clone() { return this; } }),
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  for (const req of [
    { method: 'GET', mode: 'navigate', url: 'https://example.github.io/fajr-board/' },
    { method: 'GET', mode: 'cors', url: 'https://example.github.io/fajr-board/manifest.webmanifest' },
  ]) {
    let responded;
    handlers.fetch({ request: req, respondWith: (p) => { responded = p; } });
    const resp = await responded;
    assert.equal(resp?.ok, true, `رفض قراءة الكاش كسر ${req.mode} رغم شبكة سليمة`);
  }
});

test('حارس الخطة: توكن التجريبي معزول عن توكن API وبداية التجريبي نسبية', () => {
  // تدريب+مراجعة 00:56: توكن أُدخل تحت وعد «مش هيتبعت لخادم» اتبعت
  // فعليًا بعد رجوع الـAPI، وحارس بداية المبادرة رفض تسجيلًا تجريبيًا
  // بتاريخ جهاز أسبق من البداية الحقيقية.
  assert.match(appJs, /DEMO_ADMIN_KEY = 'fajr-board-demo-admin-token'/, 'مفتاح توكن تجريبي منفصل غائب');
  assert.match(appJs, /tokenKey = state\.mode === 'demo' \? DEMO_ADMIN_KEY : ADMIN_KEY/, 'حفظ التوكن لا يفرّق الوضع');
  // مسارا الشبكة: جلب بديل المشرف مباشرة، والتسجيل بهوية ملتقطة مرة
  // واحدة من apiAdminToken قبل حلقة الحفظ (مراجعة 09:26).
  assert.equal((appJs.match(/Authorization: 'Bearer ' \+ apiAdminToken\(\)/g) ?? []).length, 1,
    'مسار شبكة يرسل توكنًا غير توكن API');
  assert.equal((appJs.match(/Authorization: 'Bearer ' \+ token,/g) ?? []).length, 1,
    'مسار التسجيل لا يستعمل الهوية الملتقطة');
  assert.doesNotMatch(appJs, /Authorization: 'Bearer ' \+ adminToken\(\)/, 'توكن التجريبي قد يُرسل للخادم');
  assert.match(appJs, /state\.mode !== 'demo' && entries\.some\(\(e\) => e\.date < INITIATIVE_START && e\.status !== null\)/,
    'حارس بداية المبادرة يقيد التجريبي النسبي');
  assert.match(appJs, /dateInput'\)\.min = state\.mode === 'demo'/, 'حد حقل التاريخ لا يتبع الوضع');
});

test('حارس الخطة: ألوان أزرار الحالات واحتواء تمرير الجدول وتعطيل زر التاريخ ومعاينة منفصلة', () => {
  // مراجعة 00:56: ألوان .btn-* خارج حارس الاتفاق، وسحب الجدول قد
  // يسلّم لرجوع المتصفح، وزر تاريخ معطّل يبدو مفعّلًا، ومعاينة README
  // من جذر الريبو تعرّض .secrets.local لعملية محلية أخرى.
  for (const kind of ['present', 'absent', 'missing', 'standing', 'today']) {
    assert.match(stylesCss, new RegExp(`\\.btn-${kind} \\{ background: var\\(--${kind}-bg\\);`),
      `زر ${kind} غير مربوط بمتغير لونه`);
    assert.equal((stylesCss.match(new RegExp(`\\.btn-${kind}\\b`, 'g')) ?? []).length, 1,
      `محدد .btn-${kind} مكرر/متجاوز`);
  }
  assert.match(stylesCss, /\.table-wrap \{[^}]*overscroll-behavior-x: contain/, 'تمرير الجدول بلا احتواء');
  assert.match(stylesCss, /\.date-cell-btn:disabled \{[^}]*cursor: not-allowed/, 'زر التاريخ المعطّل بلا شكل');
  assert.match(readmeMd, /--directory \/tmp\/fajr-preview/, 'معاينة README لا تخدم مجلدًا منفصلًا');
  assert.doesNotMatch(readmeMd, /http\.server 8000 --bind 127\.0\.0\.1\s*(#|$)/m, 'معاينة من جذر الريبو رجعت');
});

test('حارس الخطة: اتجاه إخفاء الأقسام وتفرد متغيرات CSS وصيغ جمع اليوم', () => {
  // مراجعة 01:26: قلب ! في إخفاء الأقسام الثلاثة ونسخة --paper/--ink
  // لاحقة في آخر styles.css عدّيا خضر. بحث 01:26: جمع عربي بثنائية.
  for (const [section, setting] of [['streakSection', 'showStreaks'],
    ['recordSection', 'showRecordCard'], ['tableSection', 'showTable']]) {
    assert.match(appJs, new RegExp(`section\\.hidden = !state\\.settings\\.${setting};`),
      `اتجاه إخفاء ${section} انقلب`);
  }
  // الطباعة وسيط مستقل بمتغيرات فاتحة قسرية (مراجعة 15:56): التفرد على الشاشة.
  const defs = [...stylesCss.slice(0, stylesCss.indexOf('@media print')).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);
  const counts = {};
  for (const d of defs) counts[d] = (counts[d] ?? 0) + 1;
  // تعريف فاتح + غامق فقط: ثالث يعني تجاوز cascade لاحق يعمّي ثيمًا.
  assert.deepEqual(Object.entries(counts).filter(([, n]) => n > 2), [],
    'متغير CSS معرّف أكتر من مرتين (فاتح/غامق)');
  const fn = appJs.match(/const dayPlural[\s\S]*?function dayUnit\(n\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'dayUnit غائبة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  vm.runInContext(`${fn}; this.r = [0,1,2,3,10,11,99,100,102,103,111].map(dayUnit);`, sandbox);
  assert.deepEqual([...sandbox.r],
    ['يوم', 'يوم', 'يومين', 'أيام', 'أيام', 'يوم', 'يوم', 'يوم', 'يوم', 'أيام', 'يوم'],
    'حدود جمع اليوم انحرفت عن CLDR');
  // طفرة 10:26 تسربت: كسر حد البديل اليدوي (<= 11) عدّى لأن sandbox
  // فيه Intl فالفرع الاحتياطي عمره ما اشتغل في الاختبار.
  const bare = { r: null, Intl: undefined };
  vm.createContext(bare);
  vm.runInContext(`${fn}; this.r = [0,1,2,3,10,11,99,100,102,103,111].map(dayUnit);`, bare);
  assert.deepEqual([...bare.r],
    ['يوم', 'يوم', 'يومين', 'أيام', 'أيام', 'يوم', 'يوم', 'يوم', 'يوم', 'أيام', 'يوم'],
    'بديل جمع اليوم بلا Intl انحرف');
});

test('حارس الخطة: صفحة 404 عربية منشورة وتحديث معلّق بعد الحفظ', () => {
  // بحث/مراجعة 01:56: لا 404.html فالرابط الغلط يقع على GitHub العام،
  // ووعد تحديث بعد الحفظ بلا قائمة انتظار.
  const notFound = read('404.html');
  assert.match(notFound, /dir="rtl"/);
  assert.match(notFound, /href="\/fajr-board\/"/, 'رابط رجوع 404 مش مطلق المسار');
  assert.doesNotMatch(notFound, /<script|config\.js|app\.js/, '404 تحمل سكربت/توكن');
  assert.match(pagesWorkflow, /cp index\.html 404\.html/, '404 بره قائمة نسخ _site');
  assert.match(appJs, /pendingRefresh = true/, 'تحديث أثناء الحفظ بلا حجز');
  // النداء كان refreshBoard غير المعرفة والاختبار نفسه ثبّت النص الخاطئ
  // فالوعد انكسر صامتًا والبوابة خضراء (مراجعة 02:26).
  assert.match(appJs, /pendingRefreshManual/, 'علم التحديث اليدوي لا يُحفظ مع الحجز'); assert.match(appJs, /refresh\(manual\)/,
    'التحديث المعلّق ما بيتنفذش بعد الحفظ');
  assert.doesNotMatch(appJs, /refreshBoard/, 'دالة تحديث وهمية رجعت');
});

test('حارس الخطة: ربط أسرار CI بأسمائها وSW لا يعترض غير GET ودخول مشرف بعد التحميل', () => {
  // تبديل مصدري سرّي النشر عدّى 206/206 وينشر لوحة مكسورة خضراء،
  // وحذف حارس غير-GET من SW عدّى كمان (طفرتا 02:26).
  assert.match(pagesWorkflow, /^\s+FAJR_API_BASE: \$\{\{ secrets\.FAJR_API_BASE \}\}$/m,
    'FAJR_API_BASE مش مربوط بالسر اللي بنفس اسمه');
  assert.match(pagesWorkflow, /^\s+FAJR_VIEW_TOKEN: \$\{\{ secrets\.FAJR_VIEW_TOKEN \}\}$/m,
    'FAJR_VIEW_TOKEN مش مربوط بالسر اللي بنفس اسمه');
  const handlers = {};
  const swSandbox = {
    console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: true, clone() { return this; } }),
    caches: {
      match: async () => undefined,
      open: async () => ({ put: async () => {} }),
      keys: async () => [], delete: async () => true,
    },
  };
  swSandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(swSandbox);
  vm.runInContext(serviceWorker, swSandbox);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    let responded = false;
    handlers.fetch({
      request: { method, mode: 'cors', url: 'https://example.github.io/fajr-board/app.js?v=38' },
      respondWith: () => { responded = true; }, waitUntil: () => {},
    });
    assert.equal(responded, false, `SW اعترض طلب ${method}`);
  }
  assert.match(appJs, /state\.mode === 'loading'[\s\S]{0,200}ادخل كمشرف/,
    'دخول المشرف أثناء التحميل بلا حارس');
});

test('حارس الخطة: زيادة سلسلة الواجهة وجرد خطوات النشر وأقسام wrangler ومفتاح تخطٍ محسوب', () => {
  // طفرة 03:56: run += 2 في streakAt عدّت 101/101 — حساب سلسلة الموقع
  // بلا تثبيت لقيمة الزيادة في موضعيه.
  assert.equal((appJs.match(/run \+= 1;/g) ?? []).length, 3, // +buildStreakCells مرور واحد (07:56)
    'موضعا عدّ سلسلة الواجهة مش run += 1 بالظبط');
  assert.doesNotMatch(appJs, /run \+= (?!1;)/, 'زيادة سلسلة الواجهة اتغيرت عن 1');
  // مراجعة 03:56: خطوة run جديدة في وظيفة النشر أو وظيفة إضافية كانت
  // تعدّل المنشور والحارس يبحث عن نصوص معروفة بس — جرد أسماء الخطوات.
  const stepNames = [...pagesWorkflow.matchAll(/^\s*- name: (.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(stepNames, [
    'Agreement contract tests', 'Worker tests (streaks + reminders)', 'Minimum test count floor', 'Minimum agreement items floor', 'Minimum assertion floors', 'Minimum task count floor',
    'TZ actually applied (no silent UTC fallback)',
    'Checkout', 'Configure GitHub Pages', 'Stage frontend files only',
    'Upload site artifact', 'Deploy to GitHub Pages',
  ], `خطوات workflow النشر اتغيرت: ${stepNames}`);
  // مراجعة 03:56: قسم wrangler جديد (KV/route/env) كان يمر أخضر لأن
  // الاختبارات تثبّت سطورًا بعينها — جرد الأقسام كاملة.
  const wrangler = read('worker/wrangler.toml');
  const sections = [...wrangler.matchAll(/^\[+([^\]]+)\]+$/gm)].map((m) => m[1]);
  assert.deepEqual(sections, ['observability', 'observability.logs', 'd1_databases', 'triggers', 'vars'],
    `أقسام wrangler.toml اتغيرت: ${sections}`);
  // مراجعة 03:56: مفتاح محسوب ملزوق يعطّل اختبارًا والعدّ النصي ثابت.
  assert.doesNotMatch(allTestSources, /\[\s*['"](?:sk|on)['"]\s*\+|\+\s*['"](?:ip|ly)['"]\s*\]/,
    'مفتاح تخطي محسوب باللزق في ملفات الاختبار');
});

test('حارس الخطة: جرد خطوات بلا اسم ومفاتيح wrangler العلوية وقيم سكربتات npm', () => {
  // مراجعة 04:26 بمحاكاة: خطوة run بلا name ومفاتيح TOML علوية وقيم
  // dev/db:schema كانت بره الجرد فتعديلها يمر أخضر.
  const stepItems = [...pagesWorkflow.matchAll(/^\s*- (name|uses|run):/gm)].map((m) => m[1]);
  assert.equal(stepItems.length, 18, `عدد عناصر خطوات CI اتغير: ${stepItems.length}`);
  const unnamedUses = [...pagesWorkflow.matchAll(/^\s*- uses: (\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(unnamedUses, ['actions/checkout@v4', 'actions/setup-node@v4', 'actions/checkout@v4', 'actions/setup-node@v4'],
    'خطوة uses بلا اسم جديدة بره الجرد');
  const topLevel = wranglerToml.split(/^\[/m)[0];
  const topKeys = [...topLevel.matchAll(/^([a-z_]+) =/gm)].map((m) => m[1]);
  assert.deepEqual(topKeys, ['name', 'main', 'compatibility_date', 'compatibility_flags', 'workers_dev', 'preview_urls'],
    `مفاتيح wrangler العلوية اتغيرت: ${topKeys}`);
  assert.deepEqual(workerPackage.scripts, {
    'db:schema:local': 'wrangler d1 execute fajr-board --local --file=schema.sql',
    'db:schema:remote': 'wrangler d1 execute fajr-board --remote --file=schema.sql',
    deploy: 'node --test "test/*.test.mjs" && node --test "../test/*.test.mjs" && wrangler deploy',
    dev: 'wrangler dev',
    test: 'node --test "test/*.test.mjs"',
  }, 'قيمة سكربت npm اتغيرت بلا مراجعة');
});

test('حارس الخطة: بديل المشرف عند فشل شبكة/جسم فاسد وكتابة تبطل قراءة وقصّ معلن', async () => {
  // مراجعة/تدريب 04:26 منفذان: بديل 401/403 بس نزّل المشرف للتجريبي عند
  // خطأ شبكة، وتحديث بدأ قبل حفظ دهس التسجيل، وقصّ 2000 صف صامت، وسر
  // نشر بصيغة غلط عدّى بوابة الصياغة.
  const fetchFn = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  for (const primary of ['throw', 'badjson']) {
    const sandbox = { AbortController, setTimeout, clearTimeout, urls: [], result: null };
    vm.createContext(sandbox);
    vm.runInContext(`
      const state = { apiBase: 'https://api.test', viewToken: 'v' };
      const normalizeBoard = (data) => data;
      const apiAdminToken = () => 'admin-x';
      const fetch = async (url) => {
        this.urls.push(url);
        if (url.includes('?view=')) {
          ${primary === 'throw' ? "throw new Error('network down');" : "return { ok: true, json: async () => { throw new Error('html'); } };"}
        }
        return { ok: true, json: async () => ({ ok: 1 }) };
      };
      ${fetchFn}
      this.result = fetchBoardData();
    `, sandbox);
    const out = await sandbox.result;
    assert.equal(out.board.ok, 1, `بديل المشرف ما اشتغلش عند ${primary}`);
    assert.match(out.reason, /بتوكن المشرف/, 'نجاح البديل بلا تحذير');
    assert.ok(!sandbox.urls[1].includes('?view='), 'البديل أعاد ?view= المكسور');
  }
  const recordFn = section(appJs, 'async function recordMany', '/* ================= أحداث الواجهة');
  assert.ok(recordFn.indexOf('state.refreshSeq += 1') !== -1 &&
    recordFn.indexOf('state.refreshSeq += 1') < recordFn.indexOf('await postRecord'),
    'الكتابة لا تبطل قراءة بدأت قبلها');
  assert.match(appJs, /الجدول يعرض آخر 2000 صف بس/, 'قصّ الجدول صامت أو يخفي الأحدث');
  assert.match(appJs, /دوس دخول تاني/, 'رسالة الحوار تطلب زرًا غير موجود');
  assert.match(pagesWorkflow, /config\.js دلاليًا غلط/, 'config المولد بلا فحص دلالي قبل الرفع');
  assert.match(pagesWorkflow, /new URL\(apiBase\)/, 'فحص config الدلالي مش بمحلّل المستهلك');
});

test('حارس الخطة: استعادة bfcache تعيد الرسم والتحديث وسطر المدى صادق', () => {
  // بحث/مراجعة 04:56: لقطة bfcache بأزرار مشرف قديمة، وسطر مدى يصف
  // نهاية غير المعروضة عند سجل مستقبلي.
  assert.match(appJs, /addEventListener\('pageshow'/, 'لا معالج pageshow لاستعادة bfcache');
  assert.match(appJs, /e\.persisted\) return;[\s\S]{0,120}renderAll\(\);[\s\S]{0,60}refresh\(false\)/,
    'استعادة bfcache بلا إعادة رسم وتحديث فوري');
  assert.match(appJs, /النهاية ممتدة لآخر سجل مستقبلي/, 'سطر المدى يكذب عند امتداد النهاية');
  assert.match(pagesWorkflow, /JSEOF/, 'فحص config الدلالي مش Node بمحلّل المستهلك');
  assert.doesNotMatch(pagesWorkflow, /urlparse/, 'فحص config رجع لمحلّل أرحم من المتصفح');
});

test('حارس الخطة: فشل تذكير جزئي يرمي في scheduled لا نجاح صامت', () => {
  // طفرة M5 تسربت 04:56: حذف شرط failures خلّى الجزئي يبان ناجحًا.
  const sched = workerIndex.slice(workerIndex.indexOf('async scheduled'));
  assert.match(sched, /result\.failures\?\.length/, 'شرط فشل التذكير الجزئي غائب من scheduled');
  assert.match(sched, /unknown cron/, 'cron مجهول لا يرمي بصوت');
});

test('حارس الخطة: مرجع خطوة النشر وحقل التوكن وفحص config كالمستهلك', () => {
  // طفرة 05:26: id خطوة النشر اتغير ومرجع environment.url فضل قديمًا
  // أخضر؛ وحذف dir=ltr من حقل التوكن عدّى.
  const ref = pagesWorkflow.match(/steps\.([A-Za-z0-9_-]+)\.outputs\.page_url/);
  assert.ok(ref, 'مرجع page_url اختفى من pages.yml');
  assert.match(pagesWorkflow, new RegExp(`id: ${ref[1]}\\s*\\n\\s*uses: actions/deploy-pages@`),
    'معرّف خطوة deploy-pages لا يطابق مرجع environment.url');
  const tokenInput = indexHtml.match(/<input[^>]*id="adminTokenInput"[^>]*>/);
  assert.ok(tokenInput && /dir="ltr"/.test(tokenInput[0]),
    'حقل توكن المشرف بلا dir=ltr فيتعرض ملخبطًا في صفحة عربية');
  // مراجعة 05:26: فحص config بأول مطابقة regex عكس دلالة المتصفح
  // (آخر قيمة تكسب)، وسر واحد موجود كان يتجاهل صامتًا لصالح config قديم.
  assert.doesNotMatch(pagesWorkflow, /vm\.runInContext/,
    'فحص config رجع ينفّذ config ككود في job النشر (هروب sandbox)');
  assert.match(pagesWorkflow, /config بيانات لا كود/,
    'محلّل config الصارم اختفى من بوابة النشر');
  assert.doesNotMatch(pagesWorkflow, /const field = \(name\)/,
    'قارئ أول مطابقة regex رجع لفحص config');
  assert.match(pagesWorkflow, /one of FAJR_API_BASE\/FAJR_VIEW_TOKEN secrets is missing/,
    'غياب سر واحد من سرّي النشر لا يقف صراحة');
});

test('حارس الخطة: foreign_keys وuserinfo CI ويوم فارغ وخيارات تخطي غير أولى', () => {
  // طفرات 06:26 تسربت: قلب PRAGMA، حذف رفض userinfo من بوابة CI،
  // وحذف تنظيف اليوم الفارغ — كلها بلا اختبار يثبّتها.
  assert.match(schemaSql, /^PRAGMA foreign_keys = ON;$/m, 'foreign_keys اتقلبت أو اتشالت من المخطط');
  assert.match(pagesWorkflow, /!u\.username && !u\.password/, 'بوابة CI لا ترفض userinfo في apiBase');
  assert.match(pagesWorkflow, /!\/\\s\/\.test\(apiBase\)/, 'بوابة CI تقبل مسافة في apiBase تكسر لصق المسار');
  assert.match(appJs, /\[::1\]/, 'الواجهة لا تعرف IPv6 المحلي');
  const applyFn = section(appJs, 'function applyLocally', '/*\n  تسجيل واحد');
  const sandbox = { state: { records: { '2026-12-28': { 1: 'present' } } } };
  vm.createContext(sandbox);
  vm.runInContext(`${applyFn}\napplyLocally([{ date: '2026-12-28', participantId: 1, status: null }]);`, sandbox);
  assert.deepEqual(Object.keys(sandbox.state.records), [], 'يوم فارغ فضل في السجلات بعد مسح آخر سجل');
  // خيار تخطي/حصر ليس أول مفتاح كان يفلت من الأنماط (مراجعة 06:26 منفذة)
  const sp = 'sk' + 'ip'; const on = 'on' + 'ly';
  const notFirst = new RegExp('\\{[^}]*?,\\s*\\[?\\s*[\u0022\u0027`]?(?:' + sp + '|todo|' + on + ')[\u0022\u0027`]?\\s*\\]?\\s*:');
  assert.doesNotMatch(allTestSources, notFirst, 'خيار تخطي/حصر غير أول مفتاح في اختبار');
  assert.match(`{timeout: 1, ${sp}: true}`, notFirst, 'نمط غير الأول ما بيمسكش التخطي');
  assert.match(`{timeout: 1, ${on}: true}`, notFirst, 'نمط غير الأول ما بيمسكش الحصر');
  const reset = section(appJs, "$('resetDemoBtn')", '/* دخول/خروج المشرف */');
  assert.match(reset, /state\.refreshSeq \+= 1/, 'إعادة تعيين التجريبي لا تبطل رد رجوع API جارٍ');
});

test('حارس الخطة: أزرار التسجيل ترسل حالتها وحد المهام مثبّت متقاطعًا', () => {
  // زر «حاضر» يرسل absent عدّى 230/230 (طفرة 06:56 تسربت): الحارس كان
  // يثبّت aria-pressed لا الحالة المرسلة عند الضغط.
  assert.match(appJs, /presentBtn\.addEventListener\('click', \(\) => recordMany\(\[\{ date, participantId: p\.id, status: 'present' \}\]\)\)/,
    'زر حاضر لا يرسل present');
  assert.match(appJs, /absentBtn\.addEventListener\('click', \(\) => recordMany\(\[\{ date, participantId: p\.id, status: 'absent' \}\]\)\)/,
    'زر غائب لا يرسل absent');
  assert.match(appJs, /clearBtn\.addEventListener\('click', \(\) => recordMany\(\[\{ date, participantId: p\.id, status: null \}\]\)\)/,
    'زر مسح لا يرسل null');
  // تخفيض حد عدد المهام في ملف الاختبار وحده عدّى أخضر (طفرة 06:56):
  // الحد مثبّت في pages.yml ويطابق هنا.
  const taskFloor = Number(pagesWorkflow.match(/FAJR_MIN_TASKS: "(\d+)"/)?.[1]);
  assert.equal(taskFloor, 884, 'حد المهام في pages.yml اختلف عن حد ملف الاختبار');
  assert.ok(tasks.tasks.length >= taskFloor, 'عدد المهام تحت الحد المتقاطع');
});

test('حارس الخطة: config بيانات لا تنفيذ وخطأ أصل مرقّم يظهر في SW', () => {
  // تنفيذ config بـvm في job صاحب id-token هرب بـconstructor (مراجعة
  // 06:56 منفذة): لا تنفيذ أصلًا، ومحلّل بيانات صارم بمفتاحين فقط.
  assert.doesNotMatch(pagesWorkflow, /runInContext|require\('vm'\)/,
    'فحص config ينفّذ الملف ككود');
  assert.match(pagesWorkflow, /\['apiBase', 'viewToken'\]\.includes\(key\)/,
    'محلّل config لا يقصر المفاتيح على apiBase/viewToken');
  // أصل ?v= جديد رده 404 كان يتغطى بنسخة أقدم للأبد (تدريب 06:56):
  // بديل خطأ HTTP للنسخة الدقيقة أو التنقّل بس.
  assert.match(serviceWorker, /return \(isNavigate \? cached : exactCached\) \|\| response;/,
    'SW يغطي خطأ أصل مرقّم بنسخة أقدم صامتًا');
});

test('حارس الخطة: جسم اختبار فارغ وملف حالة إعادة تشغيل وقناة إفصاح', () => {
  // طفرة 07:26 تسربت: تفريغ جسم اختبار عدّى 237/237 لأن الحد بيعدّ
  // إعلانات test بس. كل مقطع اختبار لازم فيه assert فعلي.
  const segments = allTestSources.split(/^test\(/m).slice(1);
  assert.ok(segments.length >= 251, 'عدد مقاطع الاختبارات تحت الحد');
  for (const seg of segments) {
    // assert لاحق في helper بعد الاختبار كان يقنّع جسمًا فارغًا لأن
    // المقطع يمتد للاختبار التالي (مراجعة 07:56 بمحاكاة): الفحص يقف
    // عند أول تعريف علوي لاحق (function/const/let بلا إزاحة).
    const cut = seg.search(/\n(?:async function|function|const|let|var) /);
    const body = cut >= 0 ? seg.slice(0, cut) : seg;
    assert.ok(body.includes('assert.'), `اختبار بلا assert: ${seg.slice(0, 60)}`);
  }
  assert.doesNotMatch(allTestSources, /test\('[^']+',\s*(async\s*)?\(\)\s*=>\s*\{\s*\}\)/,
    'جسم اختبار فارغ صريح');
  // بحث 07:26: ملف حالة --test-rerun-failures يورّث نجاحًا بلا تنفيذ.
  const rerun = '--test-' + 'rerun-failures';
  assert.ok(!pagesWorkflow.includes(rerun), 'بوابة CI تستخدم ملف حالة إعادة تشغيل');
  assert.ok(!JSON.stringify(workerPackage.scripts).includes(rerun),
    'سكربتات worker تستخدم ملف حالة إعادة تشغيل');
  // بحث 07:26: قناة إفصاح خاصة معلنة، وsecurity.txt القياسي مش في إيدنا
  // من ريبو مشروع فرعي على Pages.
  const security = read('SECURITY.md');
  assert.match(security, /بشكل خاص فقط/, 'SECURITY.md لا يمنع الإبلاغ العام');
  assert.match(security, /ممنوع فتح issue عام/, 'SECURITY.md لا يحظر issue الثغرات العام');
  // تدريب/مراجعة 07:26: قيد صيغة تاريخ، سيطرة SW رغم رفض حذف،
  // releaseFailed أحمر، وهروب config كالمستهلك.
  assert.match(schemaSql, /date GLOB '\[0-9\]\[0-9\]\[0-9\]\[0-9\]-\[0-9\]\[0-9\]-\[0-9\]\[0-9\]'/,
    'مخطط records بلا قيد صيغة تاريخ مبطّن');
  assert.match(serviceWorker, /withTimeout\(caches\.delete\(k\), 5000, false\)\.catch\(\(\) => false\)/,
    'رفض حذف كاش قديم يمنع سيطرة SW');
  assert.match(workerIndex, /result\.releaseFailed/, 'فشل فك حجز التذكير لا يُحمر cron');
  assert.match(pagesWorkflow, /c === 'f' \? '\\f'/, 'محلّل config لا يفك هروب formfeed كالمتصفح');
  assert.match(pagesWorkflow, /c === 'x'/, 'محلّل config لا يفك هروب hex كالمتصفح');
});

test('حارس الخطة: هروب config غير المتصفح وسجل مستقبلي وقناع assert لاحق', () => {
  // مراجعة 07:56 بتنفيذ: \u{20} والهروب الثماني يقرأهما المتصفح غير
  // محلّل CI فتوكن ببياض عدّى أخضر — الرفض صريح في المحلّل نفسه.
  assert.match(pagesWorkflow, /if \(\(c === 'u' && text\[i \+ 1\] === '\{'\) \|\|/,
    'محلّل config يقبل هروب codepoint لا يفكه كالمتصفح');
  assert.match(pagesWorkflow, /c === '0' && text\[i \+ 1\] >= '0'/,
    'محلّل config يقبل هروبًا ثمانيًا لا يفكه كالمتصفح');
  // مراجعة 07:56: سجل مستقبلي شاذ يُعلن «لسه جاي» مع تحذير لا حاضرًا.
  assert.match(appJs, /badge\('missing', '⚠ سجل مستقبلي'\)/,
    'بطاقة اليوم تعرض سجلًا مستقبليًا كحاضر/غائب');
  assert.match(appJs, /cell\.title = 'سجل مستقبلي شاذ'/,
    'خلية الجدول تعرض سجلًا مستقبليًا برقم سلسلة');
  // مراجعة 07:56 بمحاكاة: حارس الاختبار الفارغ يقف عند أول تعريف
  // علوي لاحق فلا يقنّعه assert في helper بعد الاختبار.
  const selfSource = read('test/agreement.test.mjs');
  assert.match(selfSource, /const cut = seg\.search/,
    'حارس الاختبار الفارغ يمتد لما بعد جسم الاختبار');
});

test('حارس الخطة: مرساة تجريبي ثابتة وreplaceState لا يبتلع التوكن وكاش SW الحالي بس', () => {
  // مراجعة 08:26: مسح يوم البذرة حرّك بداية التجريبي وأخفى الفجوة،
  // ورفض replaceState ابتلع توكن المشرف صامتًا، وcaches.match عبر كل
  // الكاشات قدّم نسخة قديمة رفضت الحذف.
  assert.match(appJs, /seedDay: isValidKey\(data\.seedDay\) \? data\.seedDay : null/,
    'مرساة البذرة تسقط في التطبيع');
  assert.match(appJs, /if \(state\.mode !== 'api' && state\.demoSeedDay && state\.demoSeedDay >= addDays\(state\.today, -3660\)\) return state\.demoSeedDay;/,
    'بداية التجريبي تتحرك مع أول سجل');
  assert.match(appJs, /seedDay: state\.demoSeedDay \|\| undefined/,
    'حفظ التجريبي لا يمرر المرساة');
  assert.match(appJs, /try \{ history\.replaceState\(null, '', clean\.pathname \+ clean\.search\); \}/,
    'replaceState رابط المشرف بلا حماية تبتلع التوكن');
  assert.match(serviceWorker, /caches\.open\(CACHE\)\.then\(\(cache\) => cache\.match\(req, \{ \.\.\.opts, ignoreVary: true \}\)\)/,
    'قراءة SW ليست من كاش النسخة الحالية بس');
  assert.doesNotMatch(serviceWorker, /caches\.match\(/,
    'SW يقرأ عبر كل كاشات الأصل');
});

test('حارس الخطة: نهاية الجدول بعد النهاردة وتجريبي قبل البذرة وحراس CSS/اقتباس/YAML', async () => {
  // طفرة 08:56 تسربت: تجاهل period.after في نهاية الجدول عدّى أخضر
  // وسطر المدى يدّعي العكس. النهاية الفعلية لازم تتبع الإعداد.
  const rangeFn = appJs.match(/function tableRange\(\) \{[\s\S]*?\n\}/)?.[0];
  const addDaysStub = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const rangeOf = (after) => vm.runInNewContext(`${rangeFn}; tableRange()`, {
    state: { today: '2026-12-30', period: { after } },
    knownStart: () => '2026-12-22', addDays: addDaysStub, recordDates: () => [],
  });
  assert.equal(rangeOf(7).end, '2027-01-06', 'نهاية الجدول تتجاهل أيام بعد النهاردة');
  assert.equal(rangeOf(0).end, '2026-12-30', 'نهاية الجدول بصفر أيام بعد مش النهاردة');
  // تدريب+مراجعة 08:56: تسجيل تجريبي قبل مرساة البذرة حُفظ وأُعلن
  // نجاحه وهو خارج الجدول. الرفض قبل أي تطبيق متفائل.
  assert.match(appJs, /state\.mode === 'demo' && state\.demoSeedDay && entries\.some\(\(e\) => e\.date < state\.demoSeedDay && e\.status !== null\)/,
    'حارس تسجيل تجريبي قبل البذرة غائب');
  // مراجعة 08:56: محدد حالة متعدد الأسطر أو تصريح لاحق داخل الكتلة
  // تجاوز حارس الألوان السطري. تحليل كتل كاملة لا أسطر.
  const allowedSel = new Set(['.badge-present', '.badge-absent', '.badge-missing',
    '.badge-standing', '.badge-today', '.badge-upcoming', '.badge-provisional',
    '.badge-complete', '.badge-before', 'html[data-theme="dark"] .badge-complete',
    'td.cell-present', 'td.cell-absent', 'td.cell-missing', 'td.cell-upcoming', 'td.cell-before',
    '.date-cell-btn:focus-visible', '.table-wrap:focus-visible']);
  const cssNoComments = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!/\.(badge|cell)-/.test(sel)) continue;
      assert.ok(allowedSel.has(sel), `محدد حالة غير معتمد (كتلة كاملة): ${sel}`);
      for (const prop of ['background', 'color']) {
        const decls = m[2].match(new RegExp(`(?:^|;)\\s*${prop}\\s*:`, 'g')) ?? [];
        assert.ok(decls.length <= 1, `تصريح ${prop} مكرر داخل ${sel} يقلب اللون المتفق عليه`);
      }
    }
  }
  // مراجعة 08:56: سكربت باقتباس مفرد أفلت من جرد الأصول/defer.
  assert.doesNotMatch(indexHtml, /(?:href|src)='|(?:href|src)=[^"'\s>]/,
    'مرجع باقتباس مفرد أو بلا اقتباس يفلت من جرد الأصول');
  // مراجعة 08:56: خطوة YAML بشرطة منفردة أفلتت من جرد الخطوات.
  assert.doesNotMatch(pagesWorkflow, /^\s*-\s*$/m,
    'خطوة YAML بصيغة شرطة منفردة تفلت من جرد الخطوات');
});

test('حارس الخطة: قائمة وسوم el مثبّتة ومحددات حالة مهربة أو بالسمة مرفوضة وتوكن محفوظ معلن', () => {
  // طفرة 09:26 تسربت: توسيع قائمة el بـa عدّى أخضر لأن الاختبار فحص
  // الوسوم المستعملة وscript بس. القائمة نفسها مثبّتة سلوكيًا.
  const elFn = appJs.match(/function el\(tag, className, text\) \{[\s\S]*?\n\}/)?.[0];
  const elRun = (tag) => vm.runInNewContext(`${elFn}; el(${JSON.stringify(tag)}, 'x', 'نص')`,
    { document: { createElement: (t) => ({ tag: t }) } });
  for (const tag of ['a', 'img', 'iframe', 'form', 'input', 'script']) {
    assert.throws(() => elRun(tag), /غير مسموح/, `el يقبل وسمًا بره القائمة: ${tag}`);
  }
  // مراجعة 09:26: .badge\-present و[class~="badge-present"] قلبا لون
  // حاضر وCI أخضر. أي هروب أو محدد سمة يستهدف كلاس حالة مرفوض.
  const cssNoComments = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /\.(?:badge|cell)\\|\[class[~|^$*]?=/,
    'محدد حالة مهرب أو بالسمة يتجاوز حارس الألوان');
  // مراجعة 09:26: التوثيق وعد بـsessionStorage والتنفيذ localStorage.
  for (const [name, src] of [['app.js', appJs], ['index.html', indexHtml],
    ['config.example.js', read('config.example.js')]]) {
    assert.doesNotMatch(src, /sessionStorage بس|بيتمسح لما (التبويب|تقفل)/,
      `${name} يعد بمسح توكن المشرف عند إغلاق التبويب خلاف التنفيذ`);
  }
  // خروج المشرف أثناء حفظ متعدد: الهوية تُلتقط مرة قبل الحلقة.
  assert.match(appJs, /const token = apiAdminToken\(\);[\s\S]{0,400}postRecord\(entry\.date, entry\.participantId, entry\.status, token, entry\.expected\)/,
    'حفظ متعدد يقرأ التوكن عند كل طلب فيقطعه الخروج');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, manifest.theme_color,
    'خلفية بداية PWA لا تطابق الغامق الافتراضي');
});

test('حارس الخطة: صيغ ملفات الأسرار المحلية مستثناة وترميز viewToken داخل try', () => {
  // مراجعة 09:56: .dev.vars.local وconfig.local.js و.envrc كانت
  // غير مستثناة فيرفعها git add .، وبناء رابط اللوحة بره try رمى
  // URIError على surrogate وحيد قبل بديل المشرف.
  const ignore = read('.gitignore').split('\n').map((l) => l.trim());
  for (const pat of ['.dev.vars.*', '!.dev.vars.example', 'config.*.js', '!config.example.js', '.envrc']) {
    assert.ok(ignore.includes(pat), `نمط استثناء أسرار غائب من .gitignore: ${pat}`);
  }
  const fn = appJs.slice(appJs.indexOf('async function fetchBoardData'));
  assert.ok(fn.indexOf('try {') < fn.indexOf('encodeURIComponent(state.viewToken)'),
    'ترميز viewToken بره try فيرمي قبل بديل المشرف');
});

test('حارس الخطة: أسباب فشل scheduled مثبّتة وبذرة مستقبلية وحراس CSS/DOM أوسع', () => {
  // طفرة 10:26 تسربت: حذف no-participants من شرط رمي scheduled عدّى
  // لأن الاختبار ثبّت failures بس. قائمة الأسباب كاملة مثبّتة.
  const sched = workerIndex.slice(workerIndex.indexOf('async scheduled'));
  for (const reason of ['no-delivery', 'no-participants', 'missed-morning', 'missed-evening', 'claim-failed']) {
    assert.match(sched, new RegExp(`result\\.reason === '${reason}'`),
      `سبب فشل ${reason} سقط من scheduled`);
  }
  assert.match(sched, /result\.releaseFailed/, 'releaseFailed سقط من scheduled');
  // طفرة 18:26 تسربت: حذف missedMorning من شرط الرمي عدّى لأن القائمة
  // ثبّتت الأسباب النصية بس لا الشرطين المركّبين.
  assert.match(sched, /result\.missedMorning/, 'missedMorning سقط من scheduled');
  assert.match(sched, /result\.failures\?\.length/, 'failures سقطت من scheduled');
  // تدريب 10:26: بذرة تجريبي مستقبلية بعد تصحيح ساعة الجهاز.
  assert.match(appJs, /board\.seedDay > board\.serverDate/,
    'بذرة مستقبلية لا تُرفض عند التحميل');
  // مراجعة 10:26: background-color/opacity داخل كتلة حالة، وcreateElement
  // بره el و<style>/style= إضافية كانت بره الجرد.
  const cssNoComments = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/\.(badge|cell)-/.test(m[1])) continue;
    assert.doesNotMatch(m[2], /(?:^|;)\s*(?:background-color|background-image|opacity|filter|visibility)\s*:/,
      `تجاوز لون/ظهور داخل كتلة حالة: ${m[1].trim()}`);
  }
  assert.equal((appJs.match(/createElement/g) ?? []).length, 1,
    'createElement بره el() يفلت من قائمة الوسوم');
  assert.doesNotMatch(indexHtml, /<style[\s>]/, 'وسم style في index.html بره حارس الألوان');
  assert.equal((indexHtml.match(/\sstyle="/g) ?? []).length, 1,
    'style attribute إضافية في index.html بره الجرد');
});

test('حارس الخطة: نمط فحص assert في دليل الاتفاق مثبّت وحفظ التجريبي مثبت بقراءة راجعة', () => {
  // طفرة 10:56: إضعاف regex حارس الـassert نفسه (سطر 99) لـ/./ عدّى
  // أخضر فتفريغ أي دليل بعده يعدي؛ الإبرة مبنية ديناميكيًا عشان
  // الاختبار ما يلاقيش نفسه (فخ الإحالة الذاتية).
  const needle = 'assert.match(body, /' + 'assert' + '\\./';
  assert.ok(read('test/agreement.test.mjs').includes(needle),
    'نمط فحص assert في جسم اختبار الدليل ضعف أو اختفى');
  // مراجعة 10:56: حفظ تجريبي يبتلع الخطأ ورسالة نجاح غير مشروطة.
  assert.match(appJs, /const savedOk = localStorage\.getItem\(DEMO_KEY\) === payload/,
    'حفظ التجريبي بلا قراءة راجعة');
  assert.match(appJs, /const demoSaved = saveDemoData\(\)/,
    'رسالة التسجيل التجريبي غير مشروطة بنتيجة الحفظ');
  assert.match(appJs, /هيضيع لو قفلت الصفحة/,
    'فشل حفظ التجريبي لا يُعلن للمستخدم');
});

test('حارس الخطة: أصل غير حرج لا يجمّد SW وتنقّل مجهول أوفلاين له بديل وضغطة بلا مشرف ترد', () => {
  // تدريب+مراجعة 11:26: addAll ذرّي خلط أيقونة بالحرج، وتنقّل مجهول
  // أوفلاين رجع undefined، وضغطة تسجيل بعد خروج تبويب آخر صامتة.
  const sw = read('sw.js');
  assert.match(sw, /Promise\.allSettled\(OPTIONAL_ASSETS\.map/, 'الأصول غير الحرجة رجعت ذرّية مع الحرجة');
  assert.match(sw, /safeCacheMatch\('404\.html'\)/, 'بديل التنقّل المجهول أوفلاين غائب');
  assert.match(appJs, /وضع المشرف مش مفعّل هنا/, 'ضغطة تسجيل بلا توكن مشرف صامتة');
});

test('حارس الخطة: تباين معروف وبيئة CI وTOML منقط وif نشر وmeta وCSS عام وmanifest مغلق ورجوع نايم', () => {
  // طفرة 11:56 على الحارس نفسه: ثابت التباين +0.005 تسرب لأن لا قيم
  // معروفة تثبت contrastRatio؛ ومراجعة 11:56: NODE_OPTIONS يسكت
  // الاختبارات، وbuild.command منقط يتجاوز حارس [build]، وif تعبيري
  // يعطّل خطوة النشر، وmeta refresh يحوّل الصفحة، ومحددات CSS عامة
  // تدهس الحالات، وحقول manifest خارج الجرد؛ وتدريب 11:56: رجوع
  // تبويب نايم عبر منتصف الليل يكتب على امبارح.
  assert.equal(contrastRatio('#000000', '#ffffff'), 21, 'تباين أسود/أبيض مش 21');
  assert.ok(Math.abs(contrastRatio('#767676', '#ffffff') - 4.54) < 0.01, 'تباين مرجعي معروف اتغير');
  assert.doesNotMatch(pagesWorkflow, /NODE_OPTIONS/, 'NODE_OPTIONS في CI يقدر يسكت الاختبارات');
  const envKeys = [];
  const wfLines = pagesWorkflow.split('\n');
  wfLines.forEach((line, i) => {
    const envIndent = line.match(/^(\s*)env:\s*$/)?.[1].length;
    if (envIndent === undefined) return;
    for (let j = i + 1; j < wfLines.length; j++) {
      const m = wfLines[j].match(/^(\s*)([A-Za-z_]\w*):/);
      if (!m || m[1].length <= envIndent) break;
      envKeys.push(m[2]);
    }
  });
  assert.deepEqual(envKeys.sort(), ['FAJR_API_BASE', 'FAJR_MIN_AGREEMENT_ITEMS', 'FAJR_MIN_ASSERTS_AGREEMENT', 'FAJR_MIN_ASSERTS_HANDLERS', 'FAJR_MIN_ASSERTS_REMINDERS', 'FAJR_MIN_ASSERTS_STREAKS', 'FAJR_MIN_RULES', 'FAJR_MIN_TASKS', 'FAJR_MIN_TESTS', 'FAJR_VIEW_TOKEN', 'TZ'],
    'مفاتيح env في CI خارج الجرد المغلق');
  assert.match(pagesWorkflow, /viewToken\.isWellFormed\(\)/, 'بوابة config تقبل surrogate وحيد في viewToken');
  const topToml = wranglerToml.split(/^\[/m)[0];
  assert.doesNotMatch(topToml, /^[A-Za-z_][\w-]*(\.[\w-]+)+\s*=/m, 'مفتاح TOML منقط علوي يتجاوز الجرد');
  assert.doesNotMatch(wranglerToml, /^build\s*[.=]/m, 'أمر بناء wrangler بأي صيغة');
  const deployJob = pagesWorkflow.split(/^  deploy:/m)[1] ?? '';
  const ifs = [...deployJob.matchAll(/^\s+if:\s*(.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(ifs, ["github.ref == 'refs/heads/main'"], 'if إضافي في وظيفة/خطوات النشر يعطّل خطوة صامتًا');
  const metas = [...indexHtml.matchAll(/<meta\s+([^>]+)>/g)].map((m) => m[1]);
  assert.ok(metas.every((m) => !/http-equiv/i.test(m)), 'meta http-equiv (refresh) في الصفحة');
  assert.deepEqual(metas.map((m) => (m.match(/^(?:charset|name="([^"]+)")/)?.[1] ?? 'charset')).sort(),
    ['charset', 'description', 'referrer', 'robots', 'theme-color', 'viewport'], 'عناصر meta خارج الجرد المغلق');
  const rules = [...stylesCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const generic = rules.filter(([, sel, body]) =>
    /(^|,)\s*(\.badge|\[hidden\]|#boardBody\s+td)\s*$/.test(sel.trim().split(',').map((s) => s.trim()).join(','))
    || sel.split(',').some((s) => ['.badge', '[hidden]', '#boardBody td'].includes(s.trim()))
    ? /(?:^|;)\s*(background|background-color|color|display)\s*:/.test(body) : false);
  assert.equal(generic.length, 1, `قواعد CSS عامة تدهس الحالات/الإخفاء: ${generic.map((g) => g[1].trim())}`);
  assert.equal(generic[0][1].trim(), '.badge', 'القاعدة العامة الوحيدة المعتمدة هي أساس .badge');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.deepEqual(Object.keys(manifest).sort(),
    ['background_color', 'description', 'dir', 'display', 'icons', 'id', 'lang', 'name', 'orientation', 'scope', 'short_name', 'start_url', 'theme_color'],
    'حقول manifest خارج الجرد المغلق');
  assert.deepEqual(manifest.icons, [{ purpose: 'any', sizes: 'any', src: 'icons/icon.svg', type: 'image/svg+xml' }],
    'أيقونات manifest خارج الجرد المغلق');
  assert.match(appJs, /addEventListener\('visibilitychange'[\s\S]{0,160}refresh\(false\)/, 'رجوع التبويب النايم بلا تحديث');
  assert.match(appJs, /addEventListener\('focus', \(\) => refresh\(false\)\)/, 'رجوع التركيز بلا تحديث');
  assert.match(appJs, /addEventListener\('online', \(\) => refresh\(false\)\)/, 'رجوع الشبكة بلا تحديث');
});


test('حارس الخطة: theme-color يتبع الثيم ولا Sessions API قبل قرار', () => {
  // طفرة 12:26 تسربت: تبديل لوني theme-color بين الغامق والفاتح عدّى
  // أخضر؛ وبحث 12:26: withSession العارية تقرأ نسخة D1 قديمة صامتًا.
  assert.match(appJs, /dark \? '#14161a' : '#f6f1e7'/, 'theme-color مش مربوط بالثيم الصح');
  for (const [name, src] of [['bot', botJs], ['index', workerIndex]]) {
    assert.doesNotMatch(src, /withSession|first-unconstrained/,
      `Sessions API دخلت ${name} قبل قرار تفعيل مقاس`);
  }
});

test('حارس الخطة: رابط مشرف مثبّت البداية ومستلمو تذكير يطابقون canEdit', () => {
  // مراجعة 12:26: #xadmin= زرعت توكنًا، ومالك can_edit=0 يقدر يسجّل
  // ولا يصله تذكير.
  assert.match(appJs, /\(\?:\^#\|\[#&;\]\)admin=/, 'regex رابط المشرف غير مثبّتة');
  const reminders = read('worker/src/reminders.js');
  assert.match(reminders, /\$\{roleSql\('role'\)\} = 'owner' OR \(\$\{roleSql\('role'\)\} = 'admin' AND can_edit = 1 AND can_view = 1\)/,
    'مستلمو التذكير لا يطابقون canEdit');
});

test('حارس الخطة: serverDate أحادي و403 لا يُشخَّص توكنًا وcache.put ملتقط وتجريبي غير محفوظ لا يُدهس', () => {
  // تدريب+مراجعة 12:56 منفذان: رد قديم رجّع النهاردة، و403 وسيط شُخّص
  // viewToken، ورفض cache.put unhandled، وتسجيل تجريبي بالذاكرة اختفى
  // عند تحديث الرجوع.
  assert.match(appJs, /board\.serverDate < state\.lastServerDate/, 'serverDate يرجع للخلف داخل الجلسة');
  assert.match(appJs, /primaryError\.status === 401\s*\n\s*\? '⚠ رابط المشاهدة مكسور/, 'تشخيص viewToken مش مقصور على 401');
  assert.match(appJs, /primaryError\.status === 403[\s\S]{0,200}حظر شبكة\/وسيط/, '403 بلا تشخيص حظر شبكة');
  const sw = read('sw.js');
  assert.equal((sw.match(/cache\.put\(/g) ?? []).length, 4, 'مسار cache.put جديد بلا مراجعة'); // الرابع: نسخ اختياري من السابق (مراجعة 00:56)
  assert.ok((sw.match(/\.catch\(\(\) => \{\}\)/g) ?? []).length >= 2,
    'cache.put وقت التشغيل بلا catch في مسار ما');
  assert.match(appJs, /state\.demoUnsaved = !demoSaved/, 'علم تجريبي غير محفوظ غائب');
  assert.match(appJs, /if \(state\.demoUnsaved\) \{[\s\S]{0,300}saveDemoData\(\)/, 'تحديث التجريبي يدهس غير المحفوظ');
});

test('حارس الخطة: آثار نظام التشغيل والمحرر مستثناة وممنوعة في الشجرة', () => {
  // تدريب 13:26 منفذ: .DS_Store/Thumbs.db/swap دخلت staging بـgit add -A
  // والاختبارات خضراء؛ الاستثناء وحده لا يمسك إضافة قسرية.
  const ignore = read('.gitignore');
  for (const pattern of ['.DS_Store', 'Thumbs.db', 'Desktop.ini', '*.swp', '*.swo', '*~', '.#*']) {
    assert.ok(ignore.split('\n').includes(pattern), `نمط استثناء غائب: ${pattern}`);
  }
  const bad = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir ? new URL(`${dir}/`, root) : root, { withFileTypes: true })) {
      if (['.git', 'node_modules', '_site', '.wrangler'].includes(e.name)) continue;
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path);
      else if (['.DS_Store', 'Thumbs.db', 'Desktop.ini'].includes(e.name)
        || /\.(swp|swo)$/.test(e.name) || e.name.endsWith('~') || e.name.startsWith('.#')) bad.push(path);
    }
  };
  walk('');
  assert.deepEqual(bad, [], `آثار بيئة عمل في الشجرة: ${bad}`);
});

test('حارس الخطة: جرد مغلق لعبارات schema وحد قصّ الجدول ورفض اللوحة الأقدم كاملة', () => {
  // مراجعة 13:56: مشغل حذف مزروع في schema.sql عدّى 124 خضراء
  const schema = read('worker/schema.sql').replace(/--.*$/gm, '');
  const objects = [...schema.matchAll(/CREATE\s+(TABLE|INDEX|TRIGGER|VIEW)\s+IF NOT EXISTS\s+(\w+)/gi)]
    .map((m) => `${m[1].toUpperCase()}:${m[2]}`).sort();
  assert.deepEqual(objects, [
    'INDEX:idx_records_date', 'INDEX:idx_settings_folded_key', 'TABLE:participants', 'TABLE:processed_updates',
    'TABLE:records', 'TABLE:reminder_log', 'TABLE:settings', 'TABLE:telegram_users',
  ], 'كائن schema غير مجرود دخل صامتًا');
  const seeds = [...schema.matchAll(/INSERT(?: OR IGNORE)? INTO\s+(\w+)/gi)].map((m) => m[1]).sort();
  assert.deepEqual(seeds, ['participants', 'settings', 'settings']); // + شاهد بذر participants_seeded (11:26)
  // بذرة participants عند فراغ الجدول فقط فلا تُحيي محذوفًا (تدريب 19:26)
  assert.match(schema, /INSERT INTO participants[\s\S]*?WHERE NOT EXISTS \(SELECT 1 FROM participants\)/);
  assert.ok(!/\b(ALTER|DROP|DELETE|UPDATE)\b/i.test(schema), 'عبارة تعديل/حذف في schema');
  // طفرة 13:56: رفع حد قصّ الجدول 2000 لعشرة أضعاف عدّى أخضر
  assert.match(appJs, /totalDays > 2000/);
  assert.match(appJs, /rows < 2000/);
  // مراجعة 13:56: رد أقدم التاريخ تُرفض بياناته قبل أي استبدال
  const apply = appJs.slice(appJs.indexOf('function applyBoard'));
  assert.ok(apply.indexOf('board.serverDate < state.lastServerDate') < apply.indexOf('state.participants ='),
    'فحص قدم اللوحة بعد استبدال البيانات');
  assert.match(appJs, /refreshInFlight > 0\) state\.pendingRefresh = true/,
    'تحديث أبطله تسجيل لا يُعاد جدولته');
});

test('حارس الخطة: جرد عبارات schema مغلق واسترداد أقدم بلا تأكيد كاذب و?admin= يُنظَّف', () => {
  // مراجعة 14:26 منفذة: CREATE TRIGGER بلا IF NOT EXISTS وINSERT عادية
  // وREPLACE INTO مرت 125 خضراء؛ كل عبارة تُصنف بقائمة سماح مغلقة.
  const schema = read('worker/schema.sql').replace(/--.*$/gm, '');
  const statements = schema.split(';').map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    assert.match(stmt, /^(PRAGMA foreign_keys = ON|CREATE (TABLE|INDEX) IF NOT EXISTS \w+|INSERT OR IGNORE INTO settings\b|INSERT INTO participants[\s\S]*WHERE NOT EXISTS \(SELECT 1 FROM participants\)\s+AND NOT EXISTS \(SELECT 1 FROM settings WHERE lower\(trim\(key, char\([\d,]+\)\)\) = 'participants_seeded'\)$|INSERT OR IGNORE INTO settings \(key, value\)\s+SELECT 'participants_seeded')/,
      `عبارة schema خارج الجرد المغلق: ${stmt.slice(0, 60)}`);
  }
  // مراجعة 14:26: مقارنة الاسترداد ضد التفاؤلي بعد رفض لوحة أقدم صنعت
  // تأكيد نجاح كاذبًا؛ applyBoard يعلن التطبيق والمقارنة مشروطة به.
  assert.match(appJs, /const applied = applyBoard\(recovered\.board, true\)/);
  assert.match(appJs, /if \(!applied\) \{[\s\S]*?state\.records = JSON\.parse\(JSON\.stringify\(snapshot\)\);/);
  assert.match(appJs, /return false; \/\/ لم تُطبق/);
  // تدريب 14:26: ?admin= بقي في العنوان بلا تنظيف ولا تحذير
  assert.ok(appJs.includes('[^?;&=]*admin[^?;&=]*'), 'كشف adminx في query غائب');
  assert.match(appJs, /توكن المشرف وصل في رابط بصيغة غير قياسية/);
});

test('حارس الخطة: تسميات aria للتنقل ومهلة Telegram وshell CI مثبّتة وتاريخ التجريبي معزول', () => {
  // طفرات 14:56 تسربت: aria-label معكوسة، مهلة tg ‏900 ثانية، وshell
  // افتراضي pwsh يكسر سكريبتات البوابة — التلاتة مثبّتة دلاليًا دلوقتي.
  assert.match(indexHtml, /id="prevDayBtn" aria-label="اليوم اللي قبله"/, 'تسمية زر السابق مش مطابقة لاتجاهه');
  assert.match(indexHtml, /id="nextDayBtn" aria-label="اليوم اللي بعده/, 'تسمية زر التالي مش مطابقة لاتجاهه');
  const botJs = read('worker/src/bot.js');
  assert.match(botJs, /TG_TIMEOUT_MS = 10000/, 'مهلة نداء Telegram مش مثبّتة على 10 ثوانٍ');
  assert.match(botJs, /signal: AbortSignal\.timeout\(timeoutMs\)/, 'مهلة Telegram لا تصل إشارة النداء');
  assert.ok(!/^\s*defaults:/m.test(pagesWorkflow), 'defaults على مستوى workflow يبدّل shell البوابة صامتًا');
  // مراجعة 14:56 منفذة: تاريخ جهاز التجريبي لوّث مرساة الخادم فاترفض
  // رجوع الـAPI واتعلن نجاحه كذبًا؛ العزل والفحص قبل الإعلان مثبّتان.
  assert.match(appJs, /const savedServerDate = state\.lastServerDate;[\s\S]*?state\.lastServerDate = savedServerDate;/,
    'التجريبي بيكتب في مرساة تاريخ الخادم');
  assert.match(appJs, /if \(!applyBoard\(board, true\)\) \{[\s\S]*?لسه في التجريبي/,
    'رجوع API يُعلن قبل فحص تطبيق اللوحة');
  // مراجعة 14:56: تعليق Cache Storage أوقف التنقل قبل الشبكة، وأصل
  // اختياري معلّق منع تفعيل SW — مهلتان صريحتان.
  const swJs = read('sw.js');
  assert.match(serviceWorker, /const safeCacheMatch =[\s\S]*?1500, undefined/, 'قراءة الكاش بلا مهلة');
  assert.match(serviceWorker, /withTimeout\(precacheOne\(cache, a, optionalGeneration\), 5000/, 'أصل اختياري بلا مهلة يمنع التفعيل');
});

test('حارس الخطة: صيغ توكن غير قياسية وPluralRules غائب ومهلات SW وعلم تجريبي', () => {
  // مراجعة 15:26: #ADMIN= و#foo=admin= بقيا في العنوان، و?admin= أبقى
  // #view=، وغياب Intl.PluralRules قتل app.js، وتثبيت/تفعيل SW بلا
  // مهلة، وعلم demoUnsaved كذب بعد إعادة التعيين.
  assert.ok(appJs.includes('[^#&;=]*admin[^#&;=]*'), 'كشف xadmin في fragment غائب');

  assert.match(appJs, /clean\.hash = clean\.hash\.replace\(\/\(\^#\|\[#&;\]\)\[\^#&;\]\*\(\?:admin\|view\|%61dmin/,
    'تنظيف ?admin= يبقي #view= في العنوان');
  assert.match(appJs, /try \{ return new Intl\.PluralRules\('ar-EG'\); \} catch/,
    'إنشاء PluralRules بلا بديل يقتل التحميل');
  assert.match(appJs, /state\.demoUnsaved = false; \/\/ علم تسجيل محذوف/,
    'إعادة تعيين التجريبي لا تصفّر علم غير المحفوظ');
  const swJs = read('sw.js');
  assert.match(serviceWorker, /withTimeout\(Promise\.all\(ASSETS\.map\(\(a\) => precacheOne\(cache, a, generation\)\)\), 15000/, 'precache بلا مهلة أو بلا فحص نوع يعلّق/يسمّم التثبيت');
  assert.match(serviceWorker, /withTimeout\(caches\.keys\(\), 5000/, 'caches.keys بلا مهلة يعلّق التفعيل');
  assert.match(serviceWorker, /Promise\.resolve\(self\.skipWaiting\(\)\)\.catch/, 'رفض skipWaiting يفشل كاشًا سليمًا');
  const botJs = read('worker/src/bot.js');
  assert.match(botJs, /Intl\.Segmenter\('ar', \{ granularity: 'grapheme' \}\)/, 'قصّ الاسم بلا حدود grapheme يكسر عناقيد إيموجي');
});

test('حارس الخطة: عرض الحاوية وreferrer الـ404 ومهلة وظائف CI ومفاتيح config المقتبسة', () => {
  // طفرات 16:26 تسربت: تضييق .page، وunsafe-url في 404 يسرّب رابطًا
  // فيه توكن، وtimeout-minutes: 1 يقتل بوابة الاختبار نفسها.
  assert.match(stylesCss, /\.page \{[^}]*max-width: 880px/, 'عرض حاوية الصفحة اتغيّر عن 880px');
  assert.match(read('404.html'), /<meta name="referrer" content="no-referrer">/,
    'سياسة referrer في 404 اتوسعت');
  const timeouts = [...pagesWorkflow.matchAll(/timeout-minutes: (\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(timeouts, [15, 15, 15], 'مهلة وظيفة CI مش مثبّتة على 15 دقيقة للوظيفتين');
  // مراجعة 16:26 منفذة: محلّل config رفض مفاتيح JSON المقتبسة الصالحة
  assert.match(pagesWorkflow, /const quoted = text\[i\] === "'" \|\| text\[i\] === '"';/,
    'محلّل config لا يتتبع اقتباس المفتاح صراحة');
  assert.match(pagesWorkflow, /if \(!quoted\) i \+= key\.length;/,
    'محلّل config يقفز فوق نقطتي المفتاح المقتبس');
});

test('حارس الخطة: هوية مكررة بعد التطبيع ترفض اللوحة وserverDate مستقبلي لا يسمّم الجلسة ونوع محتوى SW', () => {
  // تدريب 16:26 منفذ: مشاركان 1 و"1" صنعا شبحًا يرث الحضور ويكمل
  // اليوم كذبًا؛ ومراجعة 16:26: serverDate ‏9999 قفل الجلسة.
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { dup: null, names: null, title: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    try {
      normalizeBoard({ participants: [{ id: 1, name: 'أ' }, { id: '1', name: 'ب' }, { id: 2, name: 'ج' }], records: {}, settings: {} });
      this.dup = 'accepted';
    } catch (e) { this.dup = 'rejected'; }
    this.names = normalizeBoard({ participants: [
      { id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد' }, { id: 3, name: 'سليم' },
    ], records: {}, settings: { title: 'مبادرة\\n✅ كامل' } }).participants.map((p) => p.name);
    this.title = normalizeBoard({ participants: [{ id: 1, name: 'أ' }], records: {},
      settings: { title: 'مبادرة\\n✅ كامل' } }).settings.title;
  `, sandbox);
  assert.equal(sandbox.dup, 'rejected', 'هوية مشارك مكررة بعد التطبيع اتقبلت');
  assert.deepEqual([...sandbox.names], ['أحمد (#1)', 'أحمد (#2)', 'سليم'],
    'اسمان متطابقان بلا مميّز في الواجهة');
  assert.ok(!sandbox.title.includes('\n'), 'عنوان بسطر جديد يزوّر سطر حالة');
  assert.match(appJs, /board\.serverDate > capKey/,
    'لا سقف معقولية أمامي لـserverDate');
  // تدريب 16:26 منفذ: صفحة صيانة HTML دهست app.js السليم في كاش SW
  assert.match(serviceWorker, /const typeMatches = \(request, response\) =>/,
    'SW يخزّن بلا فحص نوع محتوى');
  assert.match(serviceWorker, /response\.ok && !typeMatches\(request, response\)/,
    'محتوى غلط النوع يدهس النسخة السليمة');
  assert.match(serviceWorker, /storable\(request, response\)/,
    'مسار الكاش-أولًا يخزّن بلا فحص قابلية تخزين');
});

test('حارس الخطة: تكرار أسماء بالبياض وبروتوتايب يتميّز وصفر مشاركين مش اكتمال ورفض أول تحميل معلن', () => {
  // تدريب+مراجعة 16:56 منفذان: أزواج تختلف بالبياض فقط وconstructor×2
  // بلا مميّز، ولوحة فارغة مرفوضة أعلنت اكتمالًا فراغيًا.
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { names: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    this.names = normalizeBoard({ participants: [
      { id: 1, name: 'أحمد محمد' }, { id: 2, name: 'أحمد  محمد' },
      { id: 3, name: 'constructor' }, { id: 4, name: 'constructor' },
      { id: 5, name: 'سليم ' }, { id: 6, name: 'سليم' },
    ], records: {}, settings: {} }, true).participants.map((p) => p.name);
  `, sandbox);
  assert.deepEqual([...sandbox.names],
    ['أحمد محمد (#1)', 'أحمد محمد (#2)', 'constructor (#3)', 'constructor (#4)', 'سليم (#5)', 'سليم (#6)'],
    'تكرار بصري بالبياض/بروتوتايب بلا مميّز في الواجهة');
  assert.match(appJs, /state\.participants\.length > 0 && state\.participants\.every/,
    'صفر مشاركين يعدّي اكتمالًا فراغيًا');
  assert.match(appJs, /if \(!applyBoard\(board, false\)\) \{[\s\S]*?staleReason === 'future'/,
    'رفض أول تحميل يُبتلع أو بلا اتجاه');
  assert.match(appJs, /state\.staleReason = 'future';/, 'سبب الرفض المستقبلي مش مسجل');
  assert.match(appJs, /document\.activeElement !== \$\('periodBefore'\)/,
    'إعادة الرسم تدهس إدخال فترة جارٍ');
  assert.match(appJs, /document\.activeElement !== \$\('dateInput'\)/,
    'إعادة الرسم تدهس إدخال تاريخ جارٍ');
});

test('حارس الخطة: precache SW يفحص نوع المحتوى وغياب النوع يرفض JS', async () => {
  // مراجعة 16:56 منفذة: addAll بلا فحص نوع سمّم الكاش بصفحة صيانة،
  // وtypeMatches قبل غياب النوع قبولًا.
  assert.match(serviceWorker, /if \(!type\) return false;/,
    'غياب content-type قبول لملفات js/css');
  assert.doesNotMatch(serviceWorker, /cache\.addAll|cache\.add\(/,
    'رجوع تخزين مسبق بلا فحص نوع');
  const handlers = {};
  const puts = [];
  const sandbox = {
    URL, console, setTimeout, clearTimeout, AbortController,
    fetch: async (url) => new Response(
      'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>',
      { headers: { 'content-type': 'text/html' } }), // صيانة ترد على كل شيء
    caches: {
      open: async () => ({ put: async (a) => { puts.push(a); } }),
      match: async () => undefined, keys: async () => [], delete: async () => true,
    },
  };
  sandbox.self = {
    location: { origin: 'https://example.github.io' },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let waited;
  handlers.install({ waitUntil: (p) => { waited = p; } });
  await assert.rejects(waited, /precache type mismatch/,
    'تثبيت SW قبل صفحة صيانة مكان app.js');
  assert.ok(!puts.some((a) => String(a).includes('app.js')),
    'app.js المسموم اتخزن في precache');
});

test('حارس الخطة: نوع SW تام لا جزئي ورد محوّل مرفوض وحد بنود الاتفاق متقاطع', async () => {
  // مراجعة 17:14 منفذة: text/html; note=javascript مرّ كـJS، ورد محوّل
  // لأصل آخر اتخزن؛ وطفرة 17:14: تخفيض حد بنود الاتفاق >=8 تسرب.
  assert.match(serviceWorker, /type\.split\(';'\)\[0\]\.trim\(\)\.toLowerCase\(\)/,
    'نوع محتوى SW يُطابَق جزئيًا على الترويسة كلها');
  assert.match(serviceWorker, /response\.redirected && response\.url/,
    'SW يقبل ردًا محوّلًا لأصل آخر');
  const itemFloor = Number(pagesWorkflow.match(/FAJR_MIN_AGREEMENT_ITEMS: "(\d+)"/)?.[1]);
  assert.equal(itemFloor, 8, 'حد بنود الاتفاق في pages.yml اختلف عن حد ملف الاختبار');
  assert.match(appJs, /savedCount > 0 \? ` ملحوظة: \$\{savedCount\} من \$\{entries\.length\} اتحفظوا قبل الرفض\.`/,
    'نجاح جزئي قبل 401/403 لا يُسمّى');
  // اسم يختلف بـZWSP فقط متطابق بصريًا (مراجعة 17:14): مميّز في الواجهة
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  const sandbox = { names: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    this.names = normalizeBoard({ participants: [
      { id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد\u200B' },
    ], records: {}, settings: {} }, true).participants.map((p) => p.name);
  `, sandbox);
  assert.deepEqual([...sandbox.names], ['أحمد (#1)', 'أحمد\u200B (#2)'],
    'تكرار بصري بـZWSP بلا مميّز في الواجهة');
});

test('حارس الخطة: هروب config غير hex مرفوض واتجاه الاسم وserverDate الغائب وتأكيد القلب', () => {
  // مراجعة 17:26 منفذة: \uZZZZ عدّى محلّل CI والمتصفح رمى؛ اسم
  // بـU+202E أعاد ترتيب العرض؛ رد بلا serverDate قُبل بتاريخ الجهاز؛
  // وقلب الغائب/مسح اليوم بلا تأكيد عكس البوت.
  assert.match(pagesWorkflow, /\[0-9a-fA-F\]\{4\}/, 'محلّل config يقبل هروب unicode غير hex');
  assert.match(pagesWorkflow, /\[0-9a-fA-F\]\{2\}/, 'محلّل config يقبل هروب x غير hex');
  assert.match(appJs, /\\u202A-\\u202E/, 'تعقيم الاسم/العنوان يبقي محارف الاتجاه');
  assert.match(botJs, /\\u202A-\\u202E/, 'safeName البوت يبقي محارف الاتجاه');
  assert.match(appJs, /if \(!board\.serverDate\) \{[\s\S]*?staleReason = 'missing'/,
    'رد بلا serverDate يُقبل صامتًا');
  assert.match(appJs, /window\.confirm\('هيتقلب غائب مسجل لحاضر: '/, 'قلب غائب بلا تأكيد مسمّى');
  assert.match(appJs, /window\.confirm\('هيتمسح تسجيل اليوم كله \(/, 'مسح اليوم بلا تأكيد مسمّى');
});

test('حارس الخطة: مسار مرمّز لا يتجاوز حظر كاش config وإعدادات BotFather موثقة', () => {
  // مراجعة 17:56 منفذة: %63onfig.js اعتُرض واتكاش و%61pp.js دخل
  // cache-first؛ وإعدادات BotFather المنصّية غائبة من SETUP كله.
  assert.match(serviceWorker, /decodeURIComponent\(seg\)/, 'SW يفحص المسار الخام بلا فك ترميز');
  assert.match(serviceWorker, /catch \{ return; \}/, 'فشل فك ترميز المسار مش فشل مغلق');
  for (const cmd of ['/setjoingroups', '/setprivacy', '/setdescription', '/setabouttext', 'can_join_groups']) {
    assert.ok(setupMd.includes(cmd), `SETUP بلا ${cmd}`);
  }
  assert.match(appJs, /normalize\('NFKC'\)/, 'مفتاح تكرار الواجهة بلا NFKC'); // NFKC من 20:56 يطوي العرض الكامل فوق NFC
});


test('حارس الخطة: ثابت بداية المبادرة واحد في الواجهة والworker وتسميات نقطة ثابتة', () => {
  // طفرة 18:26 تسربت: INITIATIVE_START في app.js بقى 2026-12-23 وعدّى
  // لأن اختبارات knownStart حقنت الثابت stub فالقيمة الحقيقية ما اتقرتش.
  const appStart = appJs.match(/const INITIATIVE_START = '([^']+)'/)?.[1];
  const botStart = botJs.match(/export const INITIATIVE_START = '([^']+)'/)?.[1];
  assert.equal(appStart, '2026-12-22', 'بداية الواجهة انحرفت عن اتفاق 22/12');
  assert.equal(botStart, appStart, 'بداية worker تختلف عن الواجهة');
  // تدريب 18:26: ثالث اسمه حرفيًا «أحمد (#1)» صارع المميَّز الأول في
  // الواجهة كمان؛ التسميات النهائية لازم فريدة كلها.
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  const sandbox = { names: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    this.names = normalizeBoard({ participants: [
      { id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد' }, { id: 3, name: 'أحمد (#1)' },
      { id: 5, name: 'سارة (#2)' }, { id: 6, name: 'سارة' },
    ], records: {}, settings: {} }, true).participants.map((p) => p.name);
  `, sandbox);
  assert.equal(new Set(sandbox.names).size, 5, `تسميات واجهة متصارعة: ${sandbox.names}`);
  assert.ok(!sandbox.names.includes('سارة (#2)'), 'اسم مزوّر المميّز عدّى كما هو');
});

test('حارس الخطة: وجهة الرد هوية وتصفيح أزرار وجيل فاسد وبدائل 429 ومهلة أكبر (18:56)', () => {
  const botJs = read('worker/src/bot.js');
  const remJs = read('worker/src/reminders.js');
  const swJs = read('sw.js');
  assert.match(botJs, /message\.chat\.type !== 'private' \|\| chatId !== fromId/, 'محادثة خاصة غريبة تسرّب رابط المشرف');
  assert.match(botJs, /rec:\$\{date\}:\$\{cur - 1\}/, 'شاشة التسجيل بلا تصفيح أزرار');
  assert.match(botJs, /gen === null/, 'جيل فاسد يرجع صفرًا ويحيي أزرارًا قديمة');
  assert.match(botJs, /err\?\.errorCode === 429\) return false;/, 'بديل إجابة callback يرسل أثناء flood-wait');
  assert.match(botJs, /CAST\(excluded\.value AS INTEGER\) > CAST\(settings\.value AS INTEGER\)/, 'مهلة 429 أقصر تدهس أطول');
  assert.match(remJs, /displayLabels\(participants\)/, 'تذكير بتسميات خام مزوّرة');
  assert.match(serviceWorker, /generation !== precacheGeneration/, 'كتابة كاش متأخرة بعد مهلة التثبيت');
  assert.match(botJs, /WHERE EXISTS \(SELECT 1 FROM participants WHERE id = \? AND active = 1\)/, 'شرط نشاط المشارك بره SQL الكتابة');
  assert.match(appJs, /u\.protocol === 'http:' && \(u\.hostname === 'localhost'/, 'مخطط apiBase غير مقيد على localhost');
});

test('حارس الخطة: shell/repository في CI ومفاتيح vars وعدّ اختبارات بلا تعليقات (19:56)', () => {
  // مراجعة 19:56 منفذة: shell: "true {0}" يلغي خطوة الاختبار،
  // وrepository: يختبر كودًا غير كود التشغيلة، وسر في [vars] يعدّي،
  // واختبار معلّق كتليًا يفضل محسوبًا في الحد الأدنى النصي.
  assert.doesNotMatch(pagesWorkflow, /^\s+shell:/m, 'shell مخصص في CI يلغي بوابة الاختبارات');
  assert.doesNotMatch(pagesWorkflow, /^\s+(repository|sparse-checkout):|^\s+path:\s+(?!_site\s*$)/m,
    'checkout من مصدر غير كود التشغيلة');
  const wrangler = read('worker/wrangler.toml');
  const varsSection = wrangler.split('[vars]')[1]?.split(/\n\[/)[0] ?? '';
  const varKeys = [...varsSection.matchAll(/^([A-Z0-9_]+)\s*=/gm)].map((m) => m[1]).sort(); // DATABASE_ID بأرقام في الاسم كان غير مرئي للجرد (مراجعة 21:26)
  assert.deepEqual(varKeys, ['ALLOWED_ORIGIN', 'BOARD_URL', 'BOT_USERNAME', 'DATABASE_ID'],
    `مفاتيح [vars] غير مغلقة: ${varKeys} — سر مكتوب في الريبو؟`);
  assert.doesNotMatch(allTestSources, /\/\*\s*\n?test\(['"]/,
    'اختبار معلّق كتليًا محسوب في الحد الأدنى النصي');
});

test('حارس الخطة: النهاردة الناقص يفضل ناقصًا وAccept ورابط المشرف وviewToken محروسة (20:26)', async () => {
  // طفرة M1: date >= today في isMissingDay أخفت ناقص النهاردة وعدّت
  // 318/318 — اختبار سلوكي بالدوال المستخرجة نفسها.
  const missingFn = section(appJs, 'function isMissingDay(date)', 'function isCompleteDay');
  const oldestFn = section(appJs, 'function findOldestMissing()', 'function findNextMissingAfter');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`
    const state = { today: '2026-12-30', participants: [{ id: 1 }, { id: 2 }],
      records: { '2026-12-30': { 1: 'present' } } };
    const statusOn = (date, pid) => state.records[date]?.[pid] ?? null;
    const isBeforeStart = () => false;
    const searchLowerBound = () => '2026-12-30';
    const addDays = (d, n) => d;
    ${missingFn}
    ${oldestFn}
    this.todayMissing = isMissingDay('2026-12-30');
    this.oldest = findOldestMissing();
  `, sandbox);
  assert.equal(sandbox.todayMissing, true, 'النهاردة الناقص اختفى من «ناقص ؟»');
  assert.equal(sandbox.oldest, '2026-12-30', 'أقدم ناقص تخطّى النهاردة');
  // طفرة M4: حذف Accept من الجلب الأساسي عدّى — العقد مثبّت في المسارين.
  const fetchFn = section(appJs, 'async function fetchBoardData()', 'async function postRecord');
  assert.equal((fetchFn.match(/Accept: 'application\/json'/g) ?? []).length, 2,
    'ترويسة Accept غائبة من مسار جلب اللوحة الأساسي أو البديل');
  // تدريب: رابط مشرف قديم دهس توكنًا مدوَّرًا صالحًا بلا تحقق.
  assert.match(appJs, /const stored = apiAdminToken\(\);\s*\n\s*if \(stored && stored !== token\)/,
    'رابط المشرف يستبدل توكنًا محفوظًا مختلفًا صامتًا');
  // مراجعة: viewToken ببياض في config محلي بلا رسالة إعداد مسمّاة.
  assert.match(appJs, /viewTokenError = viewToken &&/, 'viewToken بلا تحقق صيغة عند القراءة');
  assert.match(appJs, /إعداد viewToken غلط/, 'خطأ viewToken غير مسمّى');
  // مراجعة: فهارس سجل الشغل ناقصة وملفات أرشيف بلا وسم.
  const logReadme = read('سجل-الشغل/README.md');
  for (const f of ['progress.md', 'tasks.json', 'استئناف.md', 'سجل-حي.md', 'ملفات.md', 'حارس-الخطة-مرآة.md']) {
    assert.ok(logReadme.includes(f), `فهرس سجل الشغل ناقص ${f}`);
  }
  assert.match(read('سجل-الشغل/مقفول.md'), /أرشيف/, 'مقفول.md أرشيف بلا وسم');
  assert.match(read('سجل-الشغل/سجل-حي.md'), /أرشيف/, 'سجل-حي.md أرشيف بلا وسم');
  assert.match(read('سجل-الشغل/ملفات.md'), /app\.js/, 'ملفات.md لا يذكر ملفات المشروع');
});

test('حارس الخطة: غامض الزر و?# فارغة ونوع SW في كل فرع (20:56)', () => {
  // مراجعة 20:56 منفذة: رسالة زر ادّعت التنفيذ بعد رمي كتابة، وapiBase
  // بـ?/# فارغة عدّت التحققين، وSW قدّم مخزّنًا مسموم النوع في فرعين.
  assert.doesNotMatch(botJs, /العملية اتنفذت ✅/, 'رسالة زر تدّعي تنفيذًا غامضًا');
  assert.match(botJs, /ممكن تكون اتنفذت فعلًا\. راجع الحالة من القائمة قبل ما تعيد الضغط/,
    'صيغة الغامض في مسار الزر غائبة');
  assert.match(appJs, /\/\[\?#\]\/\.test\(rawApiBase\)/, 'apiBase بـ?/# فارغة تعدّي الواجهة');
  assert.match(pagesWorkflow, /!\/\[\?#\\\\\]\/\.test\(apiBase\)/, 'apiBase بـ?/# أو شرطة خلفية تعدّي CI');
  assert.match(serviceWorker, /const cached = !requestPrivate && rawCached && typeMatches\(request, rawCached\) \? rawCached : undefined;/,
    'فرع cache-first بلا فحص نوع للمخزّن');
  assert.match(serviceWorker, /typeMatches\(htmlRequest, notFound\)/, 'بديل 404 الأوفلاين بلا فحص نوع');
  assert.match(serviceWorker, /typeMatches\(htmlRequest, home\)/, 'بديل اللوحة الأوفلاين بلا فحص نوع');
  // مفتاح أسماء الواجهة بنفس طيّات البوت (توائم بصرية 20:56).
  assert.match(appJs, /normalize\('NFKC'\)/, 'مفتاح أسماء الواجهة بلا NFKC');
  assert.match(appJs, /Default_Ignorable_Code_Point/, 'مفتاح أسماء الواجهة لا يجرّد غير المرئي');
});

test('حارس الخطة: مرساة start_date واحدة للبوت والواجهة وحد إجابة callback (21:26)', () => {
  // تدريب 21:26 منفذ: start_date=2026-12-29 فالبوت 19 والموقع 2 و«أقدم
  // ناقص» 22/12. استخراج knownStart فعليًا بنفس عقد البوت.
  const fn = appJs.match(/function knownStart\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fn, 'knownStart مش موجودة');
  const run = (startDate) => vm.runInNewContext(
    `${fn}; knownStart()`,
    { state: { mode: 'api', startDate, today: '2026-12-30' }, INITIATIVE_START: '2026-12-22', recordDates: () => ['2026-12-29'] },
  );
  assert.equal(run('2026-12-29'), '2026-12-29', 'الواجهة تجاهلت مرساة start_date');
  assert.equal(run('2026-12-21'), '2026-12-22', 'مرساة قبل البداية حرّكت الجدول');
  assert.equal(run('2027-01-01'), '2026-12-22', 'مرساة مستقبلية حرّكت الجدول');
  assert.equal(run(null), '2026-12-22');
  assert.match(workerIndex, /^\s*startDate,\s*$/m, 'الـAPI لا يمرر startDate للواجهة كمفتاح'); // start_date: startDate, عدّت من regex القديم (طفرة 01:56)
  // طفرة slice(0, 201) تسربت: حد إجابة callback عند Telegram هو 200
  assert.match(botJs, /slice\(0, 200\)/, 'قص إجابة callback عن حد 200 اختفى');
  assert.doesNotMatch(botJs, /slice\(0, 20[1-9]\)/, 'قص إجابة callback فوق حد Telegram');
});

test('حارس الخطة: سقوط مشرف التجريبي عند رجوع API معلن ونسخة واجهة متزامنة (21:56)', () => {
  assert.match(appJs, /demoAdminDropped = isAdmin\(\) && !apiAdminToken\(\)/, 'فحص سقوط مشرف التجريبي غائب');
  assert.match(appJs, /وضع المشرف التجريبي انتهى/, 'رسالة سقوط مشرف التجريبي غائبة');
  const v = indexHtml.match(/app\.js\?v=(\d+)/)?.[1];
  assert.ok(v && serviceWorker.includes(`fajr-board-v${v}`), 'نسخة كاش SW لا تطابق ?v=');
});


test('حارس الخطة: جيل اختيارية SW ومهلة cache-first ولوحة فارغة وتسميات قسرية (22:26)', () => {
  // مراجعة 22:26 منفذة في vm: كتابة اختيارية متأخرة بعد حسم التثبيت،
  // وفرع cache-first معلّق بلا سقف، ولوحة فارغة تعلن الاكتمال.
  assert.match(serviceWorker, /const optionalGeneration = precacheGeneration;/,
    'اختيارية SW بلا جيل خاص');
  assert.match(serviceWorker, /precacheOne\(cache, a, optionalGeneration\)[\s\S]*?precacheGeneration \+= 1;/,
    'جيل الاختيارية لا يُقلب بعد حسمها');
  assert.match(serviceWorker, /const hangGuard = new AbortController\(\);\s*\n\s*const hangTimer = setTimeout\(\(\) => hangGuard\.abort\(\), 12000\);\s*\n\s*const network = fetch\(request, \{ cache: 'reload', signal: hangGuard\.signal \}\)/,
    'فرع cache-first بلا مهلة تعليق');
  assert.match(appJs, /اللوحة فارغة أصلًا — مفيش مشاركين، فالاكتمال مش محسوب/,
    'لوحة فارغة بلا رسالة اكتمال فراغي');
  assert.equal((appJs.match(/اللوحة فارغة أصلًا/g) ?? []).length, 2,
    'رسالة اللوحة الفارغة في زر تنقّل واحد بس');
  assert.match(botJs, /for \(let extra = 0; extra <= labels\.length \+ 4/,
    'تسميات البوت بلا إلحاق قسري بعد سقف الجولات');
  assert.match(appJs, /for \(let extra = 0; extra <= participants\.length \+ 4/,
    'تسميات الواجهة بلا إلحاق قسري بعد سقف الجولات');
  assert.match(workerIndex, /result\.missedEvening/, 'scheduled لا يرمي بعلم فوات المساء');
});


test('حارس الخطة: SQL بلا placeholder حرفي وفترة الجدول حية وسلسلة مؤقتة أحادية الفجوة (22:56)', () => {
  // مراجعة+تدريب 22:56 منفذان: زر ustale أرسل ${SQL_WS} حرفية لـSQLite
  // فمات، وفترة الجدول تحكّم ميت، وطفرة provisional بـ&& تسربت.
  for (const path of ['worker/src/bot.js', 'worker/src/index.js', 'worker/src/reminders.js']) {
    assert.doesNotMatch(read(path), /\$\{'\$\{/, `placeholder حرفي غير مستبدل في ${path}`);
  }
  const rangeFn = appJs.match(/function tableRange\(\) \{[\s\S]*?\n\}/)?.[0];
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const range = (before, showAll) => vm.runInNewContext(`${rangeFn}; tableRange()`, {
    state: { today: '2027-03-01', period: { before, after: 7 }, showAll },
    knownStart: () => '2026-12-22', addDays, recordDates: () => [],
  });
  assert.equal(range(0, false).start, '2027-03-01', 'أيام قبل=0 لم تحرك بداية الجدول');
  assert.equal(range(14, false).start, '2027-02-15', 'أيام قبل=14 لم تحرك بداية الجدول');
  assert.equal(range(0, true).start, '2026-12-22', 'عرض الكل لم يرجع لأول يوم');
  const fn = section(appJs, 'function computeStreak(p)', '/* ================= العرض');
  const streak = (records, today) => {
    const sandbox = { result: null }; vm.createContext(sandbox);
    vm.runInContext(`
      const state = { today: ${JSON.stringify(today)}, records: ${JSON.stringify(records)} };
      const statusOn = (d, id) => (state.records[d] && state.records[d][id]) || null;
      const knownStart = () => '2026-12-22';
      const dayUnit = () => 'يوم';
      const addDays = (key, n) => { const d = new Date(key + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
      ${fn}
      this.result = computeStreak({ id: '1', baseStreak: 0 });
    `, sandbox);
    return sandbox.result;
  };
  // فجوة قبل فقط: 22 ناقص، 23+24 حاضر، النهاردة 24
  assert.equal(streak({ '2026-12-23': { 1: 'present' }, '2026-12-24': { 1: 'present' } },
    '2026-12-24').provisional, true, 'فجوة قبل وحدها لم تجعل السلسلة مؤقتة');
  // فجوة بعد فقط: حاضر 22، 23 ناقص، النهاردة 24 غير مسجل
  assert.equal(streak({ '2026-12-22': { 1: 'present' } },
    '2026-12-24').provisional, true, 'فجوة بعد وحدها لم تجعل السلسلة مؤقتة');
});


test('حارس الخطة: تباين مؤقت الغامق وحدود التأكيدات مثبّتة متقاطعة وطيّ غير المرئي (23:26)', () => {
  // طفرة M4 تسربت: قيمة --provisional-fg الداكنة غير مثبّتة وتباينها
  // هبط 10.39 إلى 3.04 أخضر. الزوجان (فاتح/غامق) بتباين AA.
  const screenCss = stylesCss.slice(0, stylesCss.indexOf('@media print'));
  const fgs = [...screenCss.matchAll(/--provisional-fg:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
  const bgs = [...screenCss.matchAll(/--provisional-bg:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
  assert.equal(fgs.length, 2, 'قيم provisional-fg ليست زوج ثيمين');
  assert.equal(bgs.length, 2, 'قيم provisional-bg ليست زوج ثيمين');
  assert.ok(contrastRatio(fgs[0], bgs[0]) >= 4.5, 'تباين مؤقت الفاتح تحت AA');
  assert.ok(contrastRatio(fgs[1], bgs[1]) >= 4.5, 'تباين مؤقت الغامق تحت AA');
  // طفرة M5 تسربت: حد التأكيدات في ملف الاختبار وحده خُفّض 100 أخضر.
  // الحدود مثبّتة متقاطعة في workflow كحد عدد الاختبارات.
  const workflow = pagesWorkflow;
  for (const [envName, file] of [
    ['FAJR_MIN_ASSERTS_AGREEMENT', 'test/agreement.test.mjs'],
    ['FAJR_MIN_ASSERTS_HANDLERS', 'worker/test/handlers.test.mjs'],
    ['FAJR_MIN_ASSERTS_REMINDERS', 'worker/test/reminders.test.mjs'],
    ['FAJR_MIN_ASSERTS_STREAKS', 'worker/test/streaks.test.mjs'],
  ]) {
    const envMatch = workflow.match(new RegExp(`${envName}:\\s*"(\\d+)"`));
    assert.ok(envMatch, `حد تأكيدات ${file} غير مثبّت في workflow`);
    const floorMatch = read('test/agreement.test.mjs').match(new RegExp(`'${file.replaceAll('/', '\\/')}':\\s*(\\d+)`));
    assert.ok(floorMatch, `حد تأكيدات ${file} غير موجود في ملف الاختبار`);
    assert.equal(Number(envMatch[1]), Number(floorMatch[1]),
      `حد تأكيدات ${file} مختلف بين workflow وملف الاختبار`);
  }
  // تدريب 23:26: طيّ مديات Default Ignorable في سطحي مفتاح الاسم.
  assert.match(appJs, /Default_Ignorable_Code_Point/, 'واجهة مفتاح الاسم لا تطوي غير المرئي');
  assert.match(botJs, /Default_Ignorable_Code_Point/, 'بوت مفتاح الاسم لا يطوي غير المرئي');
  assert.match(botJs, /authTelegramId: user\.isEnvOwner \? null : fromId/,
    'زر set الفردي بلا حارس صلاحية حي');
});

test('حارس الخطة: طباعة وإعلان وتباين يدوي وعقد حفظ وتوأم غير مرئي (23:56)', () => {
  assert.match(stylesCss, /@media print[\s\S]*?print-color-adjust: exact/,
    'ألوان الحالات قد تسقط من الطباعة');
  assert.match(indexHtml, /id="message"[^>]*aria-live="polite"/,
    'رسالة الحالة لا تُعلن لقارئ الشاشة');
  // أزواج يدوية خارج جرد المتغيرات: رسالة خطأ وبانر تجريبي بالثيمين
  assert.ok(contrastRatio('#111111', '#fdf0f0') >= 4.5, 'تباين خطأ الفاتح تحت AA');
  assert.ok(contrastRatio('#f2f0ea', '#3a1616') >= 4.5, 'تباين خطأ الغامق تحت AA');
  assert.ok(contrastRatio('#111111', '#fff8db') >= 4.5, 'تباين تجريبي الفاتح تحت AA');
  assert.ok(contrastRatio('#f2f0ea', '#33300f') >= 4.5, 'تباين تجريبي الغامق تحت AA');
  assert.match(stylesCss, /\.message\.error \{[^}]*background: #fdf0f0/,
    'خلفية خطأ الفاتح تغيرت بره جرد التباين');
  assert.match(stylesCss, /data-theme="dark"\] \.message\.error \{ background: #3a1616/,
    'خلفية خطأ الغامق تغيرت بره جرد التباين');
  // postRecord يطابق جسم تأكيد الحفظ لا أي 2xx
  assert.match(appJs, /data\.ok !== true/, 'postRecord يقبل أي 2xx حفظًا');
  assert.match(appJs, /demoUnsavedWarning/, 'تسجيل تجريبي غير محفوظ يضيع عند رجوع API');
  assert.match(appJs, /Default_Ignorable_Code_Point/, 'واجهة الاسم لا تطوي Default Ignorable');
  assert.match(botJs, /Default_Ignorable_Code_Point/, 'بوت الاسم لا يطوي Default Ignorable');
  assert.match(botJs, /err\.ambiguous = true/, 'مهلة Telegram لا تُصنف غامضة');
  assert.match(botJs, /stale-command/, 'أمر الصلاحية القديم بلا حارس حداثة');
});

test('حارس الخطة: حفظ تجريبي قبل التطبيق ونجاح جزئي ومرساة وحزمة SW (00:26)', () => {
  const refreshDemo = appJs.slice(appJs.indexOf('async function refresh'));
  assert.ok(refreshDemo.indexOf('saveDemoData()') < refreshDemo.indexOf('applyBoard(board, true)'),
    'حفظ التجريبي بعد تطبيق لوحة الخادم يكتب الحقيقي في DEMO_KEY');
  assert.equal((appJs.match(/applyLocally\(savedEntries\)/g) || []).length, 2,
    'نجاح جزئي مؤكد يختفي عند فشل الاسترداد في أحد الفرعين');
  assert.ok((appJs.match(/state\.lastServerDate = savedServerDate;/g) || []).length >= 2,
    'مستدعي تجريبي بلا عزل مرساة تاريخ الخادم');
  assert.match(appJs, /البداية مقصوصة عند أول يوم معروف/, 'شرح مدى الجدول يدّعي بداية غير المعروضة');
  assert.match(serviceWorker, /precache bundle version mismatch/, 'حزمة SW مختلطة النسخ تُخزّن أوفلاين');
  assert.doesNotMatch(botJs, /لأ'\} \/\/ دور خام/, 'تعليق تطوير داخل نص رسالة مستخدم');
});

test('حارس الخطة: هوية قانونية وسجلات غريبة مسقطة وCAS في الواجهة (00:56)', () => {
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    this.canon = normalizeBoard({ participants: [
      { id: '01', name: 'سليم', sort: 1 }, { id: '+2', name: 'أحمد', sort: 2 },
    ], records: { '9999-12-31': { 777: 'present' }, '2026-12-30': { '01': 'present', 777: 'absent' } }, settings: {} });
    // مشارك شبح كان يُسقط صامتًا فيكتمل اليوم بدونه (مراجعة 06:26):
    // الرد كله يُرفض الآن لا ترشيح صامت.
    this.ghosts = [{}, true, '9007199254740993', '0x10'].map((badId) => {
      try { normalizeBoard({ participants: [{ id: 1, name: 'سليم' }, { id: badId, name: 'شبح' }], records: {}, settings: {} }); return 'no-throw'; }
      catch (e) { return 'threw'; }
    });
    try {
      normalizeBoard({ participants: [{ id: '01', name: 'أ' }, { id: 1, name: 'ب' }], records: {}, settings: {} });
      this.dup = 'no-throw';
    } catch (e) { this.dup = 'threw'; }
  `, sandbox);
  assert.deepEqual([...sandbox.canon.participants.map((p) => p.id)], ['1', '2'], 'هوية غير قانونية عدّت');
  assert.deepEqual([...sandbox.ghosts], ['threw','threw','threw','threw'], 'مشارك شبح/0x10 لم يرفض الرد كله');
  assert.deepEqual(Object.keys(sandbox.canon.records), ['2026-12-30'], 'سجل غريب مدّد الجدول');
  assert.equal(sandbox.canon.records['2026-12-30']['1'], 'present', 'مفتاح سجل مكافئ لم يُطبَّع');
  assert.equal(sandbox.dup, 'threw', '01 و1 شخصان في العرض وشخص عند الكتابة');
  assert.match(appJs, /entry\.expected = statusOn\(entry\.date, entry\.participantId\)/, 'الواجهة لا تلتقط الحالة المتوقعة');
  assert.match(workerIndex, /ok === 'conflict'/, 'تعارض CAS بلا 409');
  assert.match(schemaSql, /CHECK \(done IN \(0, 1\)\)/, 'done بلا CHECK');
});

test('حارس الخطة: تعارض CAS فردي لا يوقف باقي التسجيل الجماعي (01:56)', async () => {
  // مراجعة 01:56 منفذة: 409 لمشارك أوقف «الكل حاضر» كله رغم استقلال
  // الباقين، واسترداد جزئي افترض الناجحين بادئة القائمة.
  const { readFileSync } = await import('node:fs');
  const appJs = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const rec = appJs.slice(appJs.indexOf('async function recordMany'));
  assert.match(rec, /if \(entryErr\.status === 409\) \{ conflicts \+= 1; continue; \}/,
    'تعارض 409 لا يكمل باقي التسجيلات');
  // مراجعة 10:26: خطأ خاص بمشارك 400/404 أوقف باقي المستقلين.
  assert.match(rec, /entryErr\.status === 400 \|\| entryErr\.status === 404/,
    'خطأ مشارك خاص يوقف باقي التسجيل الجماعي');
  assert.match(rec, /conflicts \+= 1;/, 'التعارضات لا تُعدّ ولا تُسمّى');
  assert.match(rec, /applyLocally\(savedEntries\);/,
    'الاسترداد يفترض الناجحين بادئة القائمة رغم تعارض أوسط');
  assert.doesNotMatch(rec, /entries\.slice\(0, savedCount\)/,
    'استرداد البادئة القديم باقٍ');
});

test('حارس الخطة: تأكيد تحصيل حاصل مرفوض وتوصيل جزئي أحمر وختم فاشل 500 (02:56)', () => {
  // طفرة M5 تسربت: تحويل تأكيد حقيقي لصيغة تحصيل حاصل عدّى لأن حد
  // التأكيدات يعدّ نصيًا. المسح على كل مصادر الاختبار، وصيغته مكتوبة
  // مهربة فلا يطابق نفسه.
  assert.doesNotMatch(allTestSources, /assert\.ok\(\s*(?:true|1|'[^']*'|"[^"]*")\s*[,)]/,
    'تأكيد تحصيل حاصل في اختبار ما');
  assert.doesNotMatch(allTestSources, /assert\.(?:equal|strictEqual)\(\s*([A-Za-z_$][\w$]*)\s*,\s*\1\s*[,)]/,
    'مقارنة متغير بنفسه في اختبار ما');
  // طفرة 10:26 تسربت: صيغة مقارنة ثابتين داخل تأكيد ok فلتت من الماسح
  // فتأكيد manifest.display الوحيد صار تحصيل حاصل أخضر.
  assert.doesNotMatch(allTestSources,
    /assert\.ok\(\s*(?:\d+(?:\.\d+)?|'[^']*'|"[^"]*"|true|false|null)\s*(?:===|!==|==|!=|<=|>=|<|>)\s*(?:\d+(?:\.\d+)?|'[^']*'|"[^"]*"|true|false|null)\s*[,)]/,
    'مقارنة ثابتين تحصيل حاصل في اختبار ما');
  // مراجعة 02:56: توصيل جزئي موقوف بإعادة فحص فاشلة ظهر cron أخضر.
  assert.match(workerIndex, /result\.recheckFailed \|\| result\.noParticipantsDuringDelivery/,
    'أعلام إيقاف التوصيل الجزئي خارج شرط رمي scheduled');
  assert.match(workerIndex, /result\.delivered < \(result\.recipients\?\.length \?\? 0\) - \(result\.revokedDuringDelivery \?\? 0\) && !result\.completedDuringDelivery/,
    'ثابت التوصيل الجزئي العام غائب من scheduled');
  assert.match(workerIndex, /result\?\.stampFailed\) return textResponse\('stamp failed', 500\)/,
    'فشل ختم الحجز يرجع 200 فيعيد منح صلاحية عند إعادة تسليم متأخرة');
});

test('حارس الخطة: عدّ أيام الجدول وصفر مستلمين ومسح مهلة مشروط وبصمة حذف 64 بت (03:26)', () => {
  // طفرة 03:26 تسربت: حذف +1 من عدّ أيام مدى الجدول أخّر إعلان
  // القصّ وغلّط عدد الأيام المخفية بلا اختبار يمسكه.
  assert.match(appJs, /const totalDays = Math\.round\(\(Date\.parse\(end\) - Date\.parse\(start\)\) \/ 86400000\) \+ 1;/,
    'صيغة عدّ أيام الجدول اتغيّرت');
  assert.match(appJs, /totalDays > 2000/, 'حد قصّ الجدول اتغيّر');
  assert.match(appJs, /\(totalDays - 2000\)/, 'عدد الأيام المخفية اتغيّر');
  // قصّ الاسم قبل trim محا بياضًا بادئًا طويلًا في السطحين.
  assert.match(appJs, /rawName\.search\(\/\[\^\\s\\p\{Default_Ignorable_Code_Point\}/, 'واجهة بلا تخطي بياض/تحكم بادئ قبل قص الاسم');
  assert.match(botJs, /rawName\.search\(\/\[\^\\s\\p\{Default_Ignorable_Code_Point\}/, 'بوت بلا تخطي بياض/تحكم بادئ قبل قص الاسم');
  // بصمة حذف 32 بت تصادمت ببحث عيد ميلاد (تدريب 03:26).
  assert.match(botJs, /async function nameTag\(name\) \{[\s\S]*?slice\(0, 8\)/,
    'بصمة تأكيد الحذف رجعت أقصر من 8 بايتات');
  // صفر مستلمين أحمر في scheduled بسببه المسمّى.
  assert.match(workerIndex, /result\.reason === 'no-recipients'/,
    'no-recipients خارج شرط رمي scheduled');
  // مسح مهلة 429 المسمومة مقيد بقيمتها المقروءة.
  assert.match(read('worker/src/reminders.js'),
    /DELETE FROM settings WHERE key = 'tg_retry_until' AND value = \?/,
    'مسح مهلة مسمومة غير مشروط بالقيمة');
});

test('حارس الخطة: إجابة الكل حاضر المركّبة تحت سقف 200 واسم الواجهة بلا surrogate وحيد (04:26)', () => {
  // مراجعة 04:26: الأجزاء الخمسة بعدّادات ثنائية كانت 201 حرفًا
  // فذيلها يتقص صامتًا. الأسوأ بعدّادات ست خانات لازم يفضل ≤200.
  const block = botJs.match(/const allParts = \[([\s\S]*?)\];/)?.[1] ?? '';
  const parts = [...block.matchAll(/'([^']*)'|`([^`]*)`/g)]
    .map((m) => (m[1] ?? m[2]).replace(/\$\{[^}]+\}/g, '999999'));
  assert.equal(parts.length, 7, 'أجزاء نتيجة الكل حاضر اتغيّر عددها');
  const worst = [...`⚠️ اتسجل حاضر (999999) — ${parts.join('، و')}.`].length;
  assert.ok(worst <= 200, `إجابة الكل حاضر الأسوأ ${worst} فوق سقف Telegram 200`);
  // تدريب 04:26: خط اسم الواجهة وحده كان يمرّر surrogate وحيدًا.
  const flatLine = appJs.split('\n').find((l) => l.includes('const flat =')) ?? '';
  const pairRegex = flatLine.match(/replace\((\/\(.*\/g), \(m, pair\)/)?.[1];
  assert.ok(pairRegex, 'حذف surrogate الوحيد غائب من خط اسم الواجهة');
  const cleaned = 'أحمد\uD800😀\uDC00'.replace(eval(pairRegex), (m, pair) => pair ?? '');
  assert.equal(cleaned, 'أحمد😀');
  assert.ok(cleaned.isWellFormed(), 'اسم الواجهة غير سليم الترميز');
});


test('حارس الخطة: إظهار فاشل مغلق وعلامة نسخة داخل الأصول و__proto__ متفائل (05:26)', () => {
  // مراجعة 05:26: showTable=0/'false' فتح الجدول، وعنوان surrogate
  // وحيد عدّى، وbaseStreak=true صار 1، وapplyLocally ابتلع __proto__.
  // تدريب 05:26: حزمة SW مختلطة خزّنت JS قديمًا بمفتاح الجديد.
  assert.match(appJs, /s\.showTable\.trim\(\)\.toLowerCase\(\)/,
    'إظهار الجدول رجع فاشلًا مفتوحًا');
  assert.match(appJs, /typeof p\.baseStreak === 'number'/, 'baseStreak رجع يُكرَه نوعيًا');
  assert.match(appJs, /state\.records\[date\] = Object\.create\(null\)/, 'يوم متفائل بكائن عادي يبتلع __proto__');
  const version = serviceWorker.match(/fajr-board-v(\d+)/)?.[1];
  assert.ok(version, 'نسخة SW غائبة');
  assert.ok(appJs.includes(`fajr-ui v${version}`), 'علامة نسخة app.js لا تطابق SW');
  assert.ok(stylesCss.includes(`fajr-ui v${version}`), 'علامة نسخة styles.css لا تطابق SW');
  assert.match(serviceWorker, /precache asset version marker mismatch/,
    'precache لا يفحص علامة النسخة داخل الأصل');
  assert.match(botJs, /scrubSecrets/, 'حجب سر حقل العرض غائب من البوت');
});

test('حارس الخطة: أسماء حالة عربية وإعدادات مطبّعة وحدّا مستقبل وحزمة مثبّتان (05:56)', () => {
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    this.out = normalizeBoard({ participants: [{ id: 1, name: 'سليم', sort: 1 }, { id: 2, name: 'أحمد', sort: 2 }],
      records: { '2026-12-30': { 1: 'غَائِب', 2: 'حاضــر' } },
      settings: { showStreaks: ' TRUE ', showTable: '1 ', showRecordCard: 'false' } });
  `, sandbox);
  assert.equal(sandbox.out.records['2026-12-30']['1'], 'absent', 'غياب مشكّل سقط ناقصًا في الواجهة');
  assert.equal(sandbox.out.records['2026-12-30']['2'], 'present', 'حضور مطوّل سقط في الواجهة');
  assert.equal(sandbox.out.settings.showStreaks, true, 'إظهار ببياض/حروف كبيرة أخفى السلاسل');
  assert.equal(sandbox.out.settings.showTable, true, 'إظهار ببياض أخفى الجدول');
  assert.equal(sandbox.out.settings.showRecordCard, false, 'إخفاء صريح اتفتح');
  assert.match(appJs, /capDate\.setDate\(capDate\.getDate\(\) \+ 2\)/, 'سقف serverDate المستقبلي اتغيّر عن يومين');
  assert.match(serviceWorker, /bundleVersionOk\(html, version\)/, 'حزمة precache بمرجع نسخة واحد تعدّي');
  assert.ok((serviceWorker.match(/runtimeVersionOk\(request, copy/g) || []).length >= 2,
    'كتابة كاش وقت التشغيل بلا فحص علامة نسخة في فرع');
});

test('حارس الخطة: سجلات مصفوفة وتاريخ خادم قديم أول جلسة وسبب رفض التجريبي (06:26)', () => {
  // مراجعة 06:26: records بصيغة مصفوفة اخترعت حضورًا من فهرس، ومشارك
  // بلا اسم أُسقط صامتًا. تدريب 06:26: serverDate قديم أول تحميل قُبل
  // «النهاردة». ورسالة رجوع التجريبي سمّت كل رفض «أقدم».
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = (k) => /^\\d{4}-\\d{2}-\\d{2}$/.test(k || '');
    ${normalize}
    const base = { participants: [{ id: 1, name: 'سليم' }], settings: {} };
    this.cases = [
      { ...base, records: { '2026-12-31': ['x', 'present'] } },
      { ...base, records: ['present'] },
      { participants: [{ id: 1, name: 'سليم' }, { id: 2, name: 0 }], records: {}, settings: {} },
      { ...base, records: {}, settings: [] },
    ].map((b) => { try { normalizeBoard(b); return 'no-throw'; } catch (e) { return 'threw'; } });
  `, sandbox);
  assert.deepEqual([...sandbox.cases], ['threw', 'threw', 'threw', 'threw'],
    'شكل سجلات/مشارك غلط لم يرفض الرد كله');
  assert.match(appJs, /floorDate\.setDate\(floorDate\.getDate\(\) - 2\)[\s\S]*?board\.serverDate < floorKey/,
    'لا حد أدنى متناظر لتاريخ الخادم القديم أول جلسة');
  assert.match(appJs, /staleReason === 'future'[\s\S]*?ساعة الجهاز متأخرة/,
    'رسالة رجوع التجريبي لا تسمّي سبب الرفض المستقبلي');
});

test('حارس الخطة: سجل مكرر الهوية بحالتين متعارضتين يُرفض في الواجهة وأسماء التأكيد محجوبة (06:56)', () => {
  const appJs = read('app.js');
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { out: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    try {
      normalizeBoard({ participants: [{ id: 1, name: 'سليم' }],
        records: { '2026-12-28': { '1': 'absent', '01': 'present' } } });
      out = 'accepted';
    } catch (e) { out = e.message; }
  `, sandbox);
  assert.match(sandbox.out, /مكرر الهوية/, 'سجل مكرر متعارض آخره كسب صامتًا في الواجهة');
  const botJs = read('worker/src/bot.js');
  assert.match(botJs, /displayLabels\(dedupeParticipants\(all\)\.map\(\(p\) => \(\{ \.\.\.p, name: scrubSecrets\(env, p\.name\) \}\)\)\)/,
    'أسماء تأكيد الكل حاضر خام بلا حجب أسرار');
  assert.match(botJs, /اتضاف \$\{safeName\(scrubSecrets\(env, added\.name\)\)\}/,
    'اسم adduser في رسالة النجاح خام بلا حجب');
});

test('حارس الخطة: معرّف نصي في رد API مرفوض وتبويبا التجريبي لا يدهسا بعض (07:26)', () => {
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { out: '' };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    try {
      normalizeBoard({ participants: [{ id: 'salim', name: 'سليم' }], records: {}, settings: {} });
      out = 'accepted';
    } catch (e) { out = e.message; }
    this.demoOk = normalizeBoard({ participants: [{ id: 'salim', name: 'سليم' }], records: {}, settings: {} }, true).participants[0].id;
  `, sandbox);
  assert.match(sandbox.out, /غير صالح الهوية/, 'معرّف نصي في رد API قُبل ثم يُرسل null');
  assert.equal(sandbox.demoOk, 'salim', 'معرّف التجريبي النصي اتكسر');
  assert.match(appJs, /stored\?\.records[\s\S]{0,900}demoTombstones\.get[\s\S]{0,500}Number\(stored\.savedAt\) > tombAt[\s\S]{0,200}if \(!\(pid in records\[day\]\)\) records\[day\]\[pid\] = status/,
    'حفظ التجريبي يدهس تسجيل تبويب آخر بلقطة كاملة');
  assert.match(appJs, /addEventListener\('storage'[\s\S]{0,900}state\.mode === 'demo'/,
    'لا مزامنة تبويبات تجريبي عند كتابة تبويب آخر');
});

test('حارس الخطة: مسح تجريبي لا يُحيا بالدمج وسلاسل الجدول مرور واحد وتفضيلات تبويب آخر وSW navigate (07:56)', () => {
  // مراجعة 07:56 منفذة: دمج التبويبين أحيا خلية مسحتها للتو ونجاح معلن.
  const saveFn = section(appJs, 'function saveDemoData(data)', 'function enterDemo');
  const applyFn = section(appJs, 'function applyLocally(entries)', 'async function recordMany');
  const sandbox = { out: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const DEMO_KEY = 'demo';
    const store = { demo: JSON.stringify({ records: { '2026-12-31': { salim: 'present', ahmed: 'present' } } }) };
    const localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
    const state = { records: { '2026-12-31': { salim: 'present', ahmed: 'present' } },
      participants: [], settings: {}, demoSeedDay: '2026-12-30', demoTombstones: new Map(), recordsVersion: 0 };
    ${applyFn}
    ${saveFn}
    applyLocally([{ date: '2026-12-31', participantId: 'salim', status: null }]);
    const ok = saveDemoData();
    this.out = { ok, stored: JSON.parse(store.demo).records, tombstones: state.demoTombstones.size };
  `, sandbox);
  assert.equal(sandbox.out.ok, true, 'حفظ المسح التجريبي فشل');
  assert.equal(JSON.stringify(sandbox.out.stored), JSON.stringify({ '2026-12-31': { ahmed: 'present' } }),
    'المسح التجريبي أُحيي بدمج التبويبين');
  assert.equal(sandbox.out.tombstones, 0, 'شاهد القبر لم يُستهلك بعد الحفظ');
  // تدريب 07:56 منفذ: خلايا السلسلة مرور أمامي واحد بنفس دلالة streakAt.
  const cellsFn = section(appJs, 'function buildStreakCells(start, end)', 'function streakAt');
  const sb2 = { out: null };
  vm.createContext(sb2);
  vm.runInContext(`
    const recs = { '2026-12-22': 'present', '2026-12-23': 'present', '2026-12-24': 'absent',
      '2026-12-25': 'present', '2026-12-27': 'present', '2026-12-28': 'present' };
    const state = { participants: [{ id: 1, baseStreak: 17 }] };
    const statusOn = (d) => recs[d] || null;
    const knownStart = () => '2026-12-22';
    const addDays = (key, n) => { const d = new Date(key + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    ${cellsFn}
    const cells = buildStreakCells('2026-12-22', '2026-12-28').get(1);
    this.out = [...cells.entries()];
  `, sb2);
  assert.equal(JSON.stringify(sb2.out), JSON.stringify([['2026-12-22', 18], ['2026-12-23', 19], ['2026-12-25', 1],
    ['2026-12-27', null], ['2026-12-28', null]]), 'دلالة خلايا السلسلة بالمرور الواحد اختلفت');
  assert.match(appJs, /buildStreakCells\(start,/, 'رسم الجدول رجع للمشي لورا لكل خلية');
  // تدريب 07:56 منفذ: تفضيلات تبويب آخر تصل التبويب المفتوح.
  for (const key of ["e.key === 'fajr-theme'", 'e.key === PERIOD_KEY', 'e.key === SHOW_ALL_KEY']) {
    assert.ok(appJs.includes(key), `حدث storage بلا معالج: ${key}`);
  }
  assert.match(appJs, /demoUnsaved && !saveDemoData\(\)[\s\S]{0,300}فضلنا على نسختك/,
    'حدث storage يدهس غير المحفوظ صامتًا');
  // مراجعة 07:56: بناء Request من navigate يرمي دائمًا.
  assert.match(serviceWorker, /request\.mode === 'navigate'\s*\n?\s*\? new Request\(request\.url/,
    'SW يبني Request من طلب navigate فيرمي TypeError');
});

test('حارس الخطة: نقطة تحول الموبايل وشاهد قبر بعد reset ومسح تخزين كلي (08:26)', () => {
  // طفرة 08:26 تسربت: تضييق 560 لـ360 أفقد موبايلات 390-430 قواعد التصغير.
  const media = stylesCss.match(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n\}/);
  assert.ok(media, 'كتلة شاشات صغيرة غائبة');
  assert.ok(Number(media[1]) >= 430, `نقطة التحول ${media[1]} لا تغطي موبايل شائعًا`);
  assert.match(media[2], /body \{ font-size: 16px; \}/, 'حجم خط الموبايل سقط من الكتلة');
  assert.match(media[2], /td\.cell \{ min-width: 4\.4em; padding: 7px 5px; \}/, 'خلية الجدول للموبايل سقطت');
  // مراجعة 08:26: شاهد قبر عاش بعد reset وحفظ بذرة فمسح كتابة تبويب آخر.
  assert.match(appJs, /if \(savedOk\) state\.demoTombstones\.clear\(\)/, 'حفظ بذرة لا يستهلك شاهد القبر');
  assert.match(appJs, /function enterDemo\(reason\) \{\s*\n\s*state\.demoTombstones\?\./, 'enterDemo لا يصفّر الشواهد');
  // مراجعة 08:26: localStorage.clear() من تبويب آخر key:null كان يسقط.
  assert.match(appJs, /e\.key === null[\s\S]{0,400}loadPeriod\(\)/, 'مسح تخزين كلي بلا معالج storage');
});

test('حارس الخطة: تركيز الكيبورد ينجو من إعادة الرسم ومسح تجريبي قبل البذرة وكل حاضر يُتحقق منه (08:56)', () => {
  assert.match(appJs, /dataset\.focusKey = 'present:' \+ p\.id/, 'زر حاضر بلا مفتاح تركيز ثابت');
  assert.match(appJs, /dataset\.focusKey = 'date:' \+ date/, 'زر تاريخ بلا مفتاح تركيز ثابت');
  assert.match(appJs, /const focusKey = document\.activeElement\?\.dataset\?\.focusKey;[\s\S]{0,400}next\.focus\(\{ preventScroll: true \}\)/,
    'إعادة الرسم لا تستعيد التركيز');
  assert.match(appJs, /e\.date < state\.demoSeedDay && e\.status !== null/,
    'مسح تجريبي تصحيحي قبل البذرة مرفوض');
  assert.match(appJs, /اليوم لسه ناقص على الخادم: ' \+ remaining\.map/,
    'كل حاضر الويب لا يعيد القراءة ولا يسمّي الباقي ناقصًا');
});

test('حارس الخطة: إعادة فحص تجميعية بلا شرط عدد وتركيز وحد ناقص وsafeEqual (09:26)', () => {
  // مراجعة 09:26 منفذة: كل حاضر بمدخلة واحدة ومسح اليوم أعلنا نجاحًا
  // بلا إعادة قراءة لأن الشرط كان entries.length > 1.
  assert.match(appJs, /recordMany\(entries, 'all-present'\)/, 'زر الكل حاضر لا يعلن نوعه التجميعي');
  assert.match(appJs, /recordMany\(entries, 'clear-day'\)/, 'زر مسح اليوم لا يعلن نوعه التجميعي');
  assert.doesNotMatch(appJs, /entries\.length > 1 && entries\.every/, 'شرط عدد المدخلات رجع يلغي إعادة الفحص');
  assert.match(appJs, /لسه فيه تسجيل على الخادم في اليوم ده: ' \+ remaining\.map/,
    'مسح اليوم لا يعيد القراءة ولا يسمّي الباقي');
  // مراجعة 09:26: مؤشر تركيز الغامق بـ--standing-bg كان 2.08:1؛
  // --standing-line مفتّح للغامق أصلًا (7.12:1) وفاتحه 7.75:1.
  assert.doesNotMatch(stylesCss, /outline: 3px solid var\(--standing-bg\)/,
    'مؤشر تركيز رجع للون الخلفية الغامق');
  const standingLines = [...stylesCss.slice(0, stylesCss.indexOf('@media print')).matchAll(/--standing-line:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
  assert.equal(standingLines.length, 2, 'قيم standing-line ليست زوج ثيمين');
  assert.ok(contrastRatio(standingLines[0], '#f6f1e7') >= 3, 'تباين تركيز الفاتح تحت 3:1');
  assert.ok(contrastRatio(standingLines[1], '#14161a') >= 3, 'تباين تركيز الغامق تحت 3:1');
  // طفرة 09:26 تسربت: حد .btn-missing صار بلون خلفيته (1.45:1 على الورق).
  const missingBorder = stylesCss.match(/\.btn-missing \{[^}]*border-color: (#[0-9a-f]{6})/i)?.[1];
  assert.ok(missingBorder, 'حد زر ناقص غائب');
  assert.ok(contrastRatio(missingBorder, '#f6f1e7') >= 3, 'تباين حد ناقص على ورق الفاتح تحت 3:1');
  // طفرة 09:26 تسربت: حذف فرق الطول من safeEqual قبل توكن بذيل NUL.
  const safeEqualBody = section(workerIndex, 'function safeEqual', '\n}\n');
  assert.match(safeEqualBody, /let diff = a\.length \^ b\.length;/,
    'فرق طول safeEqual سقط فتوكن بذيل زائد يُقبل');
});

test('حارس الخطة: مسح مستقبلي تصحيحي وتنظيف توكن خام وعلم تجريبي ونجاح مغلق (09:56)', () => {
  // تدريب 09:56: سجل مستقبلي مسموم لا يُمسح من الويب رغم سماح الخادم والبوت.
  assert.match(appJs, /e\.date > state\.today && e\.status !== null/,
    'مسح مستقبلي تصحيحي مرفوض في recordMany');
  assert.match(appJs, /clearBtn\.disabled = state\.busy \|\| !status;/,
    'زر مسح السجل المستقبلي معطّل');
  // مراجعة 09:56: ;admin= داخل قيمة بارامتر آخر كان يبقى مرمّزًا بعد
  // حذف searchParams فلا يطابقه regex التنظيف رغم رسالة «مسحناه».
  const strips = [...appJs.matchAll(/clean\.search = clean\.search\.replace\(\/;(?:\(\?:(?:admin\|view|view\|admin)\)|\[\^;&=\]\*admin)/g)];
  assert.equal(strips.length, 3, 'تنظيف query الخام ليس في الفروع الثلاثة');
  const clean = new URL('https://example.test/?foo=1;admin=SECRET&view=x&bar=2');
  clean.search = clean.search.replace(/;(?:admin|view)(?:=[^&]*)?/gi, '');
  for (const key of [...clean.searchParams.keys()]) {
    if (key.toLowerCase() === 'admin' || key.toLowerCase() === 'view') clean.searchParams.delete(key);
  }
  assert.equal(clean.search, '?foo=1&bar=2', 'توكن مضمّن بقي في العنوان بعد التنظيف');
  // مراجعة 09:56: علم demoUnsaved كان يسقط قبل فحص applyBoard فيضيع
  // التسجيل التجريبي صامتًا لو رُفضت لوحة الرجوع كقديمة.
  assert.doesNotMatch(appJs, /اختفى برجوع البيانات الحقيقية\.'; state\.demoUnsaved = false;/,
    'علم تجريبي غير محفوظ يسقط قبل نجاح التطبيق');
  assert.match(appJs, /if \(demoUnsavedWarning\) state\.demoUnsaved = false;/,
    'استهلاك تحذير التجريبي ليس بعد التطبيق الفعلي');
  // مراجعة 09:56: نتيجة كتابة غير معروفة من recordStatus كانت 200 نجاحًا.
  assert.match(workerIndex, /if \(ok !== true\) \{[\s\S]{0,200}503/,
    'نتيجة كتابة غير معروفة تُعلن نجاحًا');
});

test('حارس الخطة: امتلاء كاش SW لا يقتل التثبيت وخطأ الحوار داخله ومسح مستقبلي جماعي (10:26)', async () => {
  // تدريب 10:26 منفذ: QuotaExceededError في ثاني put رفض وعد التثبيت
  // فلا skipWaiting ولا نسخة جديدة، والفشل ابتُلع في الواجهة صامتًا.
  const handlers = {};
  let puts = 0; let skipped = false;
  const body = 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>';
  const sandbox = {
    console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async (url) => ({
      ok: true, url: String(url), redirected: false,
      headers: { get: (h) => h === 'content-type'
        ? (String(url).endsWith('.css') || String(url).includes('.css?') ? 'text/css' : String(url).includes('.js') ? 'text/javascript' : 'text/html') : null },
      clone() { return this; }, text: async () => body,
    }),
    caches: {
      open: async () => ({ put: async () => { puts += 1; if (puts > 1) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } } }),
      keys: async () => [], delete: async () => true, match: async () => undefined,
    },
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => { skipped = true; }, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let installPromise;
  handlers.install({ waitUntil: (p) => { installPromise = p; } });
  await installPromise;
  assert.equal(skipped, true, 'امتلاء الكاش منع تفعيل النسخة الجديدة');
  // مراجعة 10:26: أخطاء حوار المشرف ظهرت خلف المودال فلا تُرى.
  assert.match(indexHtml, /id="adminDialogError"[^>]*role="alert"/, 'عنصر خطأ الحوار غائب');
  assert.equal((appJs.match(/\$\('adminDialogError'\)\.textContent =/g) ?? []).length, 3,
    'فروع خطأ الحوار الثلاثة لا تكتب داخله');
  // مراجعة 10:26: مسح اليوم الجماعي للمستقبل معطّل رغم سماح الخادم.
  assert.match(appJs, /if \(admin && future && !state\.busy\) \{\s*\$\('clearDayBtn'\)\.disabled/,
    'مسح اليوم المستقبلي الجماعي معطّل');
});

test('حارس الخطة: كاش متدهور لا يمسح القديم وتلويث بروتوتايب واكتمال معزول وطباعة الجسم (10:56)', async () => {
  // طفرة 10:56 تسربت: line-height الجسم بلا تثبيت.
  const bodyBlock = stylesCss.match(/^body \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(bodyBlock, /font-size: 17px;/, 'حجم خط الجسم سقط');
  assert.match(bodyBlock, /line-height: 1\.55;/, 'ارتفاع سطر الجسم سقط فتدهورت قراءة العربي');
  // مراجعة 10:56: دمج تجريبي لوّث Object.prototype واكتمال بلا معزول.
  assert.match(appJs, /if \(!isValidKey\(day\) \|\| !cells/, 'دمج التجريبي يقبل يوم __proto__');
  assert.match(appJs, /state\.isolatedCount/, 'اكتمال الويب يتجاهل معزول الهوية');
  assert.match(appJs, /presentBtn\.disabled = future \|\| state\.busy \|\| isBeforeStart\(date\)/, 'زر حاضر قبل البداية مفعّل رغم الرفض الحتمي');
  assert.match(appJs, /Intl\.Segmenter\('ar', \{ granularity: 'grapheme' \}\)/, 'قص عنوان الويب رجع code points');
  // تدريب 10:56: سر قصير بلا تحذير وتأخير cron أضاع التذكير.
  assert.match(botJs, /v\.length < 32/, 'تحذير السر القصير غائب من قائمة المالك');
  assert.match(workerIndex, /event\?\.scheduledTime/, 'scheduledTime لا يصل runReminders');
  assert.match(read('worker/src/reminders.js'), /now\.getTime\(\) - schedMs <= 2 \* 3600e3/, 'سماح تأخير cron غير محدود/غائب');
  assert.match(read('worker/src/reminders.js'), /completeVisible && !isolatedCount/, 'تذكير يكتمل بلا معزول الهوية');
  // مراجعة 10:56 منفذة بـvm: تفعيل نسخة ناقصة مسح الكاش القديم الكامل.
  const handlers = {}; const deleted = [];
  const sandbox = {
    console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async () => ({ ok: true }),
    caches: {
      open: async () => ({ match: async (a) => (String(a).includes('app.js') ? undefined : {}), put: async () => {} }),
      keys: async () => ['fajr-board-v89', 'fajr-board-v95'],
      delete: async (k) => { deleted.push(k); return true; },
      match: async () => undefined,
    },
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let activatePromise;
  handlers.activate({ waitUntil: (p) => { activatePromise = p; } });
  await activatePromise;
  assert.deepEqual(deleted, [], 'تفعيل كاش ناقص مسح الكاش القديم الكامل');
});

test('حارس الخطة: كاش SW قائمة سماح وCSS معزول وبذرة بشاهد ودمج تجريبي نصي (11:26)', async () => {
  // طفرة 11:26 تسربت: توسيع أنواع CSS لـtext/html لأن اختبار الصيانة
  // رد HTML على الكل فرفض app.js الأول. هنا styles.css وحده HTML.
  const handlers = {}; const puts = [];
  const resp = (type, body) => ({ ok: true, headers: { get: (h) => h === 'content-type' ? type : null },
    clone() { return this; }, text: async () => body });
  const sandbox = { console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async (url) => String(url).includes('styles.css')
      ? resp('text/html', '<html>maintenance fajr-ui v183</html>') // علامة النسخة موجودة فالنوع وحده الحارس
      : String(url).includes('app.js') ? resp('text/javascript', 'fajr-ui v183')
      : resp('text/html', 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>'),
    caches: { open: async () => ({ match: async () => undefined, put: async (k) => { puts.push(String(k)); } }),
      keys: async () => [], delete: async () => true, match: async () => undefined } };
  sandbox.self = { addEventListener: (n, fn) => { handlers[n] = fn; }, skipWaiting: async () => {},
    clients: { claim: async () => {} }, location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' } };
  vm.createContext(sandbox); vm.runInContext(serviceWorker, sandbox);
  let installPromise; handlers.install({ waitUntil: (p) => { installPromise = p; } });
  await assert.rejects(installPromise, /precache/, 'CSS بصيانة HTML اتخزّن كأنه styles.css');
  // تدريب 11:26: أصل مجهول نفس الأصل لا يدخل cache-first أصلًا.
  let responded = false;
  handlers.fetch({ request: { method: 'GET', mode: 'cors',
    url: 'https://example.github.io/fajr-board/report.html',
    headers: { get: () => null } }, respondWith: () => { responded = true; } });
  assert.equal(responded, false, 'أصل مجهول دخل كاش SW بلا قائمة سماح');
  assert.match(serviceWorker, /no-store\|private/, 'فحص قابلية تخزين الرد غائب');
  // مراجعة/تدريب 11:26: دمج تجريبي بمعرّفات نصية وشاهد بذر دائم.
  assert.match(appJs, /state\.participants\.some\(\(p\) => String\(p\.id\) === pid\)/,
    'دمج التجريبي يرمي معرّفات البذرة النصية');
  assert.match(schemaSql, /participants_seeded/, 'بذرة schema بلا شاهد بذر دائم');
  assert.match(botJs, /editMessageText result contract mismatch/, 'عقد نتيجة editMessageText غائب');
  assert.match(botJs, /conflicting-cell/, 'خلية متعارضة بلا مخرج مسح تصحيحي');
});

test('حارس الخطة: قابلية تخزين SW بكل الفروع ومعزول الويب وسجلات محجوبة (11:56)', async () => {
  // مراجعة 11:56 منفذة بـvm: precache خزّن no-store رغم إصلاح فرع واحد.
  const handlers = {}; const puts = [];
  const resp = (type, body) => ({ ok: true, headers: { get: (h) => h === 'content-type' ? type : h === 'cache-control' ? 'no-store, private' : null },
    clone() { return this; }, text: async () => body });
  const sandbox = { console, URL, setTimeout, clearTimeout, AbortController,
    fetch: async (url) => String(url).includes('styles.css') ? resp('text/css', 'fajr-ui v183')
      : String(url).includes('app.js') ? resp('text/javascript', 'fajr-ui v183')
      : resp('text/html', 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>'),
    caches: { open: async () => ({ match: async () => undefined, put: async (k) => { puts.push(String(k)); } }),
      keys: async () => [], delete: async () => true, match: async () => undefined } };
  sandbox.self = { addEventListener: (n, fn) => { handlers[n] = fn; }, skipWaiting: async () => {},
    clients: { claim: async () => {} }, location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' } };
  vm.createContext(sandbox); vm.runInContext(serviceWorker, sandbox);
  let installPromise; handlers.install({ waitUntil: (pr) => { installPromise = pr; } });
  await assert.rejects(installPromise, /precache/, 'رد no-store اتخزّن في precache');
  assert.deepEqual(puts, [], 'رد no-store وصل cache.put');
  // معزول الويب مرئي في hint وزر أقرب ناقص، وتطبيع خطي، وحقل توكن يُفرغ.
  assert.match(appJs, /مشارك معزول لتعارض هوية — اليوم مش مكتمل/, 'معزول الويب بلا تسمية في البطاقة');
  assert.match(appJs, /participantIds\.has\(pid\)/, 'تطبيع السجلات رجع تربيعيًا');
  assert.match(appJs, /dialog\.addEventListener\('close'/, 'حقل توكن المشرف لا يُفرغ عند الإغلاق');
  assert.match(indexHtml, /id="dateInput"[^>]*max="9999-12-31"/, 'حقل التاريخ بلا سقف');
  // بحث 11:56: سجلات Workers مثبّتة وحجب query صريح لحماية ?view=.
  const toml = read('worker/wrangler.toml');
  assert.match(toml, /\[observability\]\s*\nredact_query_string = true/, 'حجب query في سجلات Workers غائب');
  assert.match(toml, /\[observability\.logs\]\s*\nenabled = true/, 'سجلات Workers غير مثبّتة');
  // مراجعة 11:56: هاشتاج الاسم خامل ومهلة flood ترشّح قبل max.
  assert.match(botJs, /#\(\?=\[\\p\{L\}_\]/, 'هاشتاج الاسم نشط في البوت');
  assert.match(botJs, /v <= Date\.now\(\) \+ TG_RETRY_CAP_SECONDS/, 'مهلة flood بلا ترشيح قبل max');
});

test('حارس الخطة: أسطح 12:26 — مصادقة SW ومعزول وجدول حالة بلا بروتوتايب', async () => {
  // طفرات 12:26 تسربت: فرع معزول زر أقرب ناقص، سقف flood بـ*1000،
  // head_sampling_rate، وجسم معالج إغلاق حوار التوكن.
  assert.match(appJs, /nextMissingBtn[\s\S]{0,900}state\.isolatedCount[\s\S]{0,300}الاكتمال مش محسوب/,
    'زر أقرب ناقص بلا فرع معزول');
  assert.match(botJs, /v <= Date\.now\(\) \+ TG_RETRY_CAP_SECONDS \* 1000/,
    'ترشيح مهلة flood بلا * 1000 في السقف');
  const toml = read('worker/wrangler.toml');
  assert.match(toml, /head_sampling_rate = 1\b/, 'عيّنة سجلات Workers مش 1 فالسجلات صامتة');
  assert.match(appJs, /dialog\.addEventListener\('close', \(\) => \{ \$\('adminTokenInput'\)\.value = ''; resetTokenVisibility\(\); \}\)/,
    'إغلاق حوار التوكن لا يفرّغ الحقل فعليًا');
  // مراجعة 12:26: شارة معزول في الجدول وحقل تاريخ فارغ يستعيد اليوم.
  assert.match(appJs, /⚠ معزول هوية/, 'يوم كل المرئيين مسجلون + معزول بلا شارة');
  assert.match(appJs, /if \(!e\.target\.value\) \{ e\.target\.value = state\.selected; return; \}/,
    'مسح حقل التاريخ يرمي رسالة نطاق مضللة');
  // تدريب 12:26: جدول حالة بلا بروتوتايب و«غايب» وحالة مجهولة معلنة.
  assert.match(appJs, /Object\.assign\(Object\.create\(null\)/, 'جدول أسماء الحالة بوراثة بروتوتايب');
  assert.match(appJs, /'غايب': 'absent'/, 'غايب المصري مش غياب في الواجهة');
  assert.match(appJs, /unknown status dropped/, 'حالة مجهولة تسقط صامتًا');
  // مراجعة 12:26 منفذة بـvm: طلب navigate بمصادقة وشبكة واقعة لا
  // يقدَّم من الكاش في الفرع الرئيسي، وprecache بلا كوكيز.
  assert.match(serviceWorker, /credentials: 'omit'/, 'precache يرسل كوكيز same-origin');
  const handlers = {};
  const cachedResp = { ok: true, headers: { get: (h) => h === 'content-type' ? 'text/html' : null },
    clone() { return this; }, text: async () => 'cached-board' };
  const sandbox = { console, URL, setTimeout, clearTimeout, AbortController, Request, Response,
    fetch: async () => { throw new Error('offline'); },
    caches: { open: async () => ({ match: async () => cachedResp, put: async () => {} }),
      keys: async () => [], delete: async () => true, match: async () => cachedResp } };
  sandbox.self = { addEventListener: (n, fn) => { handlers[n] = fn; }, skipWaiting: async () => {},
    clients: { claim: async () => {} }, location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' } };
  vm.createContext(sandbox); vm.runInContext(serviceWorker, sandbox);
  let responded;
  handlers.fetch({ request: { method: 'GET', mode: 'navigate',
      url: 'https://example.github.io/fajr-board/',
      headers: { get: (h) => h === 'authorization' ? 'Bearer x' : null } },
    respondWith: (p) => { responded = p; }, waitUntil: () => {} });
  assert.equal(await responded, undefined, 'طلب مصادقة اتقدّم من كاش SW الرئيسي');
});


test('حارس الخطة: أسطح 12:56 — معزول مستقل وحجر تجريبي وVary وتوائم', () => {
  // مراجعة 12:56: شارة المعزول بديلة حجبتها «ناقص»، وعدّ معزول مكرر/مرئي.
  assert.match(appJs, /if \(state\.isolatedCount && date <= state\.today[\s\S]{0,160}⚠ معزول هوية/,
    'شارة المعزول رجعت بديلة في سلسلة else-if');
  assert.match(appJs, /\[\.\.\.new Set\(data\.isolatedParticipantIds\.map/,
    'معزول مكرر/مرئي يمنع الاكتمال للأبد');
  // تدريب 12:56: فساد تجريبي جزئي دهس النسخة الوحيدة بلا حجر.
  assert.match(appJs, /DEMO_KEY \+ '-quarantine'/, 'بيانات تجريبي فاسدة تُدهس بلا حجر');
  // مراجعة 12:56: Cookie غير مقروء في SW فـVary إشارة التخصيص.
  assert.match(serviceWorker, /varyParts\.some\(\(p\) => p === 'cookie' \|\| p === 'authorization' \|\| p === '\*'\)/, 'رد مخصص بـVary يُخزَّن في SW');
  // تدريب 12:56: توائم يونانية/أرمنية/شيروكي بلا مميّز على السطحين.
  assert.match(appJs, /\\u0391.*\\u0555.*\\u13AA/, 'توائم غير سيريلية بلا مميّز في الواجهة');
  assert.match(botJs, /\\u0391.*\\u0555.*\\u13AA/, 'توائم غير سيريلية بلا مميّز في البوت');
  // مراجعة 12:56: بادئة FE0F/حشوة هانغول أكلت قصّ الاسم/العنوان.
  assert.match(appJs, /Default_Ignorable_Code_Point\}.*\\u3164/, 'مجموعة تخطي البادئة ناقصة في الواجهة');
  assert.match(botJs, /Default_Ignorable_Code_Point\}.*\\u3164/, 'مجموعة تخطي البادئة ناقصة في البوت');
  // مراجعة 12:56: تنظيف flood قبل الرجوع وعزل لكل قيمة، وتسمية يوم متأخر.
  const remindersJs = read('worker/src/reminders.js');
  assert.ok(remindersJs.indexOf('tg-retry-until-poison') < remindersJs.indexOf("reason: 'not-started'"),
    'تنظيف flood رجع خلف رجوع not-started');
  assert.match(botJs, /ABSENT_ALIASES_SQL = aliasSql\(\['absent', 'غائب', 'غايب', 'غائبة', 'غايبة', 'غياب', 'غائبا', 'غايبا', 'غيابا', 'غاب'/, 'قائمة غياب SQL المولّدة غائبة');
  assert.match(botJs, /board record unknown status dropped/, 'حالة مجهولة تسقط في الخادم صامتًا');
  assert.match(remindersJs, /actualParts\.date !== date/, 'تذكير متأخر عبر منتصف الليل يسمي أمس النهاردة');
});

test('حارس الخطة: أسطح 13:26 — غائب/مرفوض وتأكيد مكبوت ومعاينة كاملة', () => {
  // تدريب 13:26: وسيط جرّد Authorization فمُسح توكن سليم كأنه مرفوض.
  assert.match(appJs, /err\.code === 'auth-missing'[\s\S]{0,300}التوكن لسه محفوظ/,
    'غياب التوكن في الطريق يمسح المحفوظ');
  // تدريب 13:26: confirm مكبوت في متصفح داخلي = زر ميت صامت.
  assert.equal((appJs.match(/التأكيد اتلغى أو ما ظهرش أصلًا/g) ?? []).length, 2,
    'رجوع تأكيد بلا أثر مرئي في أحد المسارين');
  // مراجعة 13:26: معاينة README ناقصة 404 واسم الريبو شرط غير معلن.
  assert.match(read('README.md'), /cp index\.html 404\.html/, 'معاينة محلية بلا 404');
  assert.match(read('SETUP.md'), /اسمه `fajr-board` بالظبط/, 'شرط اسم الريبو غير معلن في الإعداد');
  // مراجعة 13:26: معزول أثناء «الكل حاضر» وصف مالك كامن وstart_date برّه النطاق.
  assert.match(botJs, /isolatedAfter/, 'معزول أثناء الحلقة يختفي من نتيجة الكل حاضر');
  assert.match(botJs, /'owner-env'/, 'إضافة المالك نفسه صف كامن بلا رفض');
  assert.match(botJs, /startDateOutOfRange/, 'start_date صالح برّه النطاق بلا علم');
  assert.match(read('worker/src/reminders.js'), /'all-revoked'/, 'إلغاء كل المستلمين رجع no-delivery بفشل فارغ');
});

test('حارس الخطة: أسطح 13:56 — حزمة SW ومعزول مرئي وعنوان وتباين ومصفوفة TZ', () => {
  // طفرة+مراجعة 13:56: مرجع واحد أو مرجعان لنفس الأصل قُبلا حزمة كاملة.
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const swSandbox = { r: null };
  vm.createContext(swSandbox);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<script src="config.js" defer></script><script src="app.js?v=96">', '96'),
    bundleVersionOk('<script src="config.js" defer></script><script src="app.js?v=96"><script src="config.js" defer></script><script src="app.js?v=96">', '96'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=96"><script src="config.js" defer></script><script src="app.js?v=96">', '96'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=95"><script src="config.js" defer></script><script src="app.js?v=96">', '96'),
  ];`, swSandbox);
  assert.deepEqual([...swSandbox.r], [false, false, true, false], 'حزمة SW ناقصة/مختلطة اتقبلت');
  assert.equal((serviceWorker.match(/bundleVersionOk\(html, version\)/g) ?? []).length, 2,
    'فحص الحزمة مش في التثبيت ووقت التشغيل معًا');
  // مراجعة 13:56: معزول مرئي لم يُستبعد (مقارنة نوع) ونصي سقط، وعنوان
  // عنقود تشكيل 4001 وحدة عدّى، وحالة ✔️ سقطت ناقصًا في الواجهة.
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    const board = normalizeBoard({ participants: [
      { id: 1, name: 'سليم', sort: 1 }, { id: 2, name: 'أحمد', sort: 2 },
    ], records: { '2026-12-28': { 1: '✔️', 2: 'غائب\\u200C' } },
    settings: { title: 'a' + '\\u0301'.repeat(4000) },
    isolatedParticipantIds: [1, '2', 3, 3], isolatedCount: 1 });
    this.r = { isolated: board.isolatedParticipantIds, count: board.isolatedCount,
      titleLen: board.settings.title.length, rec: board.records['2026-12-28'] };
  `, sandbox);
  assert.deepEqual([...sandbox.r.isolated], [3], 'معزول مرئي/نصي اتعامل غلط في الواجهة');
  assert.ok(sandbox.r.titleLen <= 256, `عنوان عنقود ضخم عدّى: ${sandbox.r.titleLen}`);
  assert.equal(sandbox.r.rec['1'], 'present', '✔️ سقطت ناقصًا في الواجهة');
  assert.equal(sandbox.r.rec['2'], 'absent', 'غائب ZWNJ سقطت ناقصًا في الواجهة');
  // مراجعة 13:56: خطأ حوار المشرف 2.04:1 في الغامق الافتراضي، ومسح
  // اليوم أعلن «اليوم كله» وسجل المعزول باقٍ.
  assert.match(stylesCss, /html\[data-theme="dark"\] \.dialog-error \{ color: #f87171; \}/,
    'خطأ الحوار بلا تجاوز غامق مقروء');
  assert.match(appJs, /aggregateKind === 'clear-day' && state\.isolatedCount/,
    'مسح اليوم يعلن الكل وسجل المعزول باقٍ');
  // بحث 13:56: مصفوفة TZ بإثبات تطبيقها، والنشر مربوط بها.
  assert.match(pagesWorkflow, /test-tz:[\s\S]*?matrix:\s*\n\s*tz: \[Africa\/Cairo, Pacific\/Kiritimati, Pacific\/Niue, America\/New_York\]/,
    'مصفوفة المناطق الزمنية ناقصة');
  assert.match(pagesWorkflow, /resolvedOptions\(\)\.timeZone !== process\.env\.TZ/,
    'TZ قد تسقط لـUTC بصمت أخضر كاذب');
  assert.match(pagesWorkflow, /deploy:\n    needs: \[test, test-tz\]/, 'النشر غير مربوط بمصفوفة TZ');
});

test('حارس الخطة: حدود 14:56 — fail-fast و[::1] في موضعها وكاش HTTP', () => {
  assert.match(pagesWorkflow, /fail-fast: false/, 'fail-fast true يخفي باقي مناطق TZ');
  assert.match(read('worker/src/reminders.js'), /isolatedCount \? \[`⚠️ وفيه/, 'تحذير معزول واحد اختفى من التذكير');
  const reg = appJs.slice(appJs.indexOf('function registerServiceWorker'));
  assert.match(reg.slice(0, 600), /\[::1\]/, '[::1] غائبة من بوابة تسجيل SW نفسها');
  assert.match(reg.slice(0, 600), /updateViaCache: 'none'/, 'فحص تحديث SW من كاش HTTP');
  assert.match(serviceWorker, /config\.js[\s\S]{0,300}cache: 'no-store'/, 'config.js بلا تجاوز كاش HTTP');
  assert.match(serviceWorker, /cache: 'reload'/, 'network-first بلا تجاوز كاش HTTP');
});

test('حارس الخطة: أسطح 15:26 — قراءة كاش سابق وأسماء مستعارة بالواجهة وتحذير start_date بالويب', () => {
  assert.match(serviceWorker, /previousCacheMatch[\s\S]*?fajr-board-v\\d\+/, 'لا مسار قراءة للكاش السابق');
  assert.match(serviceWorker, /\.catch\(async \(\) => \{[\s\S]{0,400}previousCacheMatch/, 'الكاش السابق لا يُقرأ عند فشل الشبكة');
  for (const alias of ['حاضرة', 'حضور', 'غائبة', 'غايبة', 'غياب']) {
    assert.ok(appJs.includes(`'${alias}':`), `اسم مستعار ${alias} غائب من الواجهة`);
  }
  assert.match(appJs, /startDateInvalid/, 'تحذير start_date لا يصل الواجهة');
  assert.match(read('worker/src/index.js'), /isAdmin \? \{ startDateInvalid/, 'تحذير start_date يتسرب للمشاهد أو غائب');
  assert.match(read('worker/src/reminders.js'), /Math\.max\(hour, actualHour\)/, 'فوات الصباح بساعة الجدولة وحدها');
});

test('حارس الخطة: أسطح 15:56 — صحة مالك كاملة وSETUP بعقد واحد وطباعة فاتحة ومزامنة مشرف', () => {
  const bot = read('worker/src/bot.js');
  assert.match(bot, /secretNames = \['ADMIN_TOKEN', 'VIEW_TOKEN', 'WEBHOOK_SECRET', 'BOT_TOKEN'\]/, 'مصفوفة تساوي الأسرار غائبة');
  for (const k of ['VIEW_TOKEN غير مضبوط', 'BOARD_URL غير مضبوط', 'ALLOWED_ORIGIN غير مضبوط']) {
    assert.ok(bot.includes(k), `تحذير غياب ${k} غائب من صحة المالك`);
  }
  const setup = read('SETUP.md');
  assert.ok(!setup.includes('db:apply:remote'), 'SETUP يسمي سكربت غير موجود');
  const pkg = JSON.parse(read('worker/package.json'));
  for (const m of setup.matchAll(/npm run ([\w:.-]+)/g)) {
    assert.ok(pkg.scripts[m[1]], `سكربت SETUP ${m[1]} غير موجود في package.json`);
  }
  assert.ok(setup.includes('BOT_USERNAME'), 'BOT_USERNAME غائب من SETUP');
  assert.ok(!setup.includes('wrangler secret put BOARD_URL'), 'BOARD_URL بمصدرين في SETUP');
  assert.match(setup, /VIEW_TOKEN[\s\S]{0,200}GitHub Actions/, 'تدوير VIEW بلا خطوة GitHub');
  const ignore = read('.gitignore').split('\n').map((l) => l.trim());
  for (const pat of ['.npmrc', '*.pem', '*.key', '*.p12', 'id_rsa*', 'credentials*.json']) {
    assert.ok(ignore.includes(pat), `نمط اعتماد ${pat} غائب من .gitignore`);
  }
  const css = read('styles.css');
  const print = css.slice(css.indexOf('@media print'));
  assert.match(print, /html\[data-theme="dark"\][\s\S]{0,400}--ink: #111111/, 'طباعة الغامق بلا متغيرات فاتحة');
  assert.match(appJs, /e\.key === ADMIN_KEY \|\| e\.key === DEMO_ADMIN_KEY/, 'storage لا يزامن توكن المشرف');
  assert.match(appJs, /\\p\{Nd\}/, 'طي أرقام المميّز المزوّر غائب من الواجهة');
});

test('حارس الخطة 16:56: كاش سابق أحدث أولًا وignoreVary عند التفعيل وتشخيص تعارض يصل وبانر محدّث', () => {
  const sw = read('sw.js');
  assert.ok(!sw.includes('slice(11)'), 'استخراج نسخة الكاش بـslice(11) يرجع v89 فيموت الفرز');
  assert.match(sw, /previousCacheMatch[\s\S]{0,400}match\(\/v\(\\d\+\)\$\/\)/, 'ترتيب الكاش السابق بلا استخراج رقم نسخة');
  assert.match(sw, /cache\.match\(a, \{ ignoreVary: true \}\)/, 'فحص اكتمال كاش التفعيل بلا ignoreVary');
  assert.match(appJs, /settingsConflictKeys/, 'تشخيص تعارض الإعدادات لا يصل الواجهة');
  assert.match(read('worker/src/bot.js'), /settings\.settingsConflictKeys/, 'تشخيص تعارض الإعدادات لا يصل شاشة البوت');
  assert.match(appJs, /state\.modeReason = fresh\.reason/, 'تحقق تجميعي لا يحدّث سبب البانر');
  assert.ok((appJs.match(/adminLinkError = \(adminLinkError \?/g) || []).length >= 3,
    'تحذير بقاء التوكن في العنوان يُدهس برسالة لاحقة');
  assert.match(read('worker/src/reminders.js'), /substr\(key, 1, 24\) = 'missed_evening_reported:'/,'تنظيف إقرار بـLIKE وشرطات wildcard');
  assert.ok(!read('SETUP.md').includes('من البوت (أو إعدادات اللوحة كمالك) اضبط'),
    'SETUP يدّعي واجهة ضبط تاريخ بداية غير موجودة');
});

test('حارس الخطة 17:26: بوابة قمعات منتهية الصلاحية وزر مشرف لا يوزّع سرًا أعلى', () => {
  // بحث 17:26: القمع بلا انتهاء أقصر طريق لخضراء كاذبة (FSE 2025:
  // 50.8% من القمعات عديمة الأثر وبعضها يخفي تحذيرات مستقبلية).
  // كل قمع: قاعدة مسمّاة + مهمة مفتوحة + انتهاء ≤90 يومًا، وسقف
  // إجمالي مسجل لا يزيد إلا بتعديله ظاهرًا في نفس diff.
  const SUPPRESSION_CAP = 0;
  const markers = ['nosem' + 'grep', 'eslint-' + 'disable', 'stylelint-' + 'disable',
    '@ts-' + 'ignore', '@ts-' + 'expect-error', 'biome-' + 'ignore', 'zizmor: ' + 'ignore',
    'continue-on-' + 'error', '|| ' + 'true'];
  const escapeHatches = ['--pass-on-unpruned-' + 'suppressions', 'reportUnmatchedIgnoredErrors' + ': false'];
  const files = ['app.js', 'sw.js', 'index.html', 'styles.css', 'manifest.webmanifest', '404.html',
    'config.example.js', 'worker/wrangler.toml', 'worker/package.json',
    ...readdirSync(new URL('worker/src/', root)).map((f) => `worker/src/${f}`),
    ...readdirSync(new URL('shared/', root)).map((f) => `shared/${f}`),
    ...readdirSync(new URL('.github/workflows/', root)).map((f) => `.github/workflows/${f}`)];
  const openTasks = new Set(tasks.tasks.filter((t) => t.state === 'مفتوح').map((t) => t.id));
  let found = 0;
  for (const f of files) {
    const src = read(f);
    for (const hatch of escapeHatches) assert.ok(!src.includes(hatch), `صمام هروب قمع في ${f}: ${hatch}`);
    src.split('\n').forEach((line, i) => {
      for (const m of markers) {
        if (!line.includes(m)) continue;
        found += 1;
        const task = line.match(/task:(\d+)/);
        const expires = line.match(/expires:(\d{4}-\d{2}-\d{2})/);
        assert.ok(task && openTasks.has(Number(task[1])), `قمع بلا مهمة مفتوحة ${f}:${i + 1}`);
        assert.ok(expires, `قمع بلا تاريخ انتهاء ${f}:${i + 1}`);
        const days = (Date.parse(expires[1]) - Date.now()) / 86400000;
        assert.ok(days >= -1 && days <= 90, `انتهاء قمع منتهٍ أو أبعد من 90 يومًا ${f}:${i + 1}`);
        assert.ok(line.length > m.length + 20, `قمع شامل بلا قاعدة/سبب ${f}:${i + 1}`);
      }
    });
  }
  assert.ok(found <= SUPPRESSION_CAP, `قمعات ${found} فوق السقف المسجل ${SUPPRESSION_CAP} — رفع السقف قرار ظاهر بمهمة وانتهاء`);
  const bot = read('worker/src/bot.js');
  assert.match(bot, /adminDistributable[\s\S]{0,300}BOT_TOKEN[\s\S]{0,200}WEBHOOK_SECRET/,
    'زر رابط المشرف يوزّع ADMIN بلا فحص مساواة سر أعلى');
  assert.match(bot, /NOT EXISTS \(SELECT 1 FROM participants p2 WHERE p2\.id = p\.id AND \(p2\.active IS NULL OR p2\.active != 1\)\)/,
    'تأكيد الكل حاضر يعدّ معزول active');
  assert.match(read('worker/src/index.js'), /duplicate-in-progress-stale[\s\S]{0,120}textResponse\('claim in progress', 500\)/,
    'حجز بائت بلا 500 يبقي إعادة التسليم حية');
  assert.match(appJs, /\\u06C1\\u06BE\\u06D5/, 'طي ھ غائب من مفتاح اسم الواجهة');
});

test('حارس الخطة 17:56: مهلات 12000 مثبّتة بمواضعها وكاش سابق أحدث أولًا وجسم معلّق يرجع للكاش', async () => {
  // طفرة M2: مهلة fetchBoardData غير مربوطة بموضع وثلاث نسخ 12000 في
  // الملف، فتغيير أي نسخة كان يعدّي بوجود الباقيتين. كل موضع باسمه.
  const fetchSection = appJs.slice(appJs.indexOf('async function fetchBoardData'),
    appJs.indexOf('async function postRecord'));
  assert.match(fetchSection, /const timer = setTimeout\(\(\) => controller\.abort\(\), 12000\);/,
    'مهلة جلب اللوحة الأساسية اتغيرت');
  assert.match(fetchSection, /const fallbackTimer = setTimeout\(\(\) => fallback\.abort\(\), 12000\);/,
    'مهلة بديل المشرف اتغيرت');
  assert.equal((fetchSection.match(/12000/g) ?? []).length, 2, 'عدد مهلات الجلب اختلف');
  const postSection = appJs.slice(appJs.indexOf('async function postRecord'),
    appJs.indexOf('async function postRecord') + 3000);
  assert.match(postSection, /const timer = setTimeout\(\(\) => controller\.abort\(\), 12000\);/,
    'مهلة التسجيل اتغيرت');
  assert.equal((appJs.match(/12000/g) ?? []).length, 3, 'نسخة 12000 زادت أو نقصت بلا قرار');

  // طفرة M3 + تدريب جسم معلّق: vm فعلي لا فحص نصي لاتجاه الفرز.
  const resp = (label, type = 'text/html') => ({
    ok: true, headers: { get: (h) => h === 'content-type' ? type : null },
    clone() { return this; }, text: async () => label,
  });
  const runSw = ({ cacheMap, keys, fetchFn }) => {
    const handlers = {};
    const sandbox = { console, URL, AbortController, Request, Response,
      setTimeout: (fn, ms, ...a) => setTimeout(fn, ms >= 1000 ? 20 : ms, ...a),
      clearTimeout, fetch: fetchFn,
      caches: {
        open: async (name) => ({ match: async () => cacheMap[name], put: async () => {} }),
        keys: async () => keys, delete: async () => true,
      } };
    sandbox.self = { addEventListener: (n, fn) => { handlers[n] = fn; },
      skipWaiting: async () => {}, clients: { claim: async () => {} },
      location: { origin: 'https://example.github.io' },
      registration: { scope: 'https://example.github.io/fajr-board/' } };
    vm.createContext(sandbox); vm.runInContext(serviceWorker, sandbox);
    let responded;
    handlers.fetch({ request: { method: 'GET', mode: 'navigate',
        url: 'https://example.github.io/fajr-board/', headers: { get: () => null } },
      respondWith: (p) => { responded = p; }, waitUntil: () => {} });
    return responded;
  };
  // كاشان سابقان بمحتوى مختلف والأقدم أولًا في keys: الأحدث يكسب.
  const prev = await runSw({
    cacheMap: { 'fajr-board-v183': undefined,
      'fajr-board-v101': resp('old-v101'), 'fajr-board-v103': resp('newer-v103') },
    keys: ['fajr-board-v101', 'fajr-board-v103'],
    fetchFn: async () => { throw new Error('offline'); },
  });
  assert.equal(await prev.text(), 'newer-v103', 'الكاش السابق الأقدم كسب على الأحدث');
  // ترويسات وصلت والجسم علّق رغم كاش حالي: الكاش يكسب لا تعليق أبدي.
  const hung = { ok: true, headers: { get: (h) => h === 'content-type' ? 'text/html' : null },
    clone() { return { text: () => new Promise(() => {}) }; },
    text: () => new Promise(() => {}) };
  const bodyResult = await runSw({
    cacheMap: { 'fajr-board-v183': resp('cached-board') },
    keys: ['fajr-board-v183'],
    fetchFn: async () => hung,
  });
  const bodyText = await Promise.race([bodyResult.text(),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 500))]);
  assert.equal(bodyText, 'cached-board', 'جسم معلّق بعد الترويسات حبس الصفحة رغم الكاش');
});

test('حارس الخطة 17:56: حجر تجريبي فاشل معلن ويمنع الحفظ فوق الخام الفاسد', () => {
  const grab = (name) => appJs.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
  for (const name of ['quarantineDemoRaw', 'loadDemoData', 'saveDemoData']) {
    assert.ok(grab(name), `${name} مش موجودة`);
  }
  const store = new Map([['fajr-board-demo-v1', '{corrupt-raw']]);
  let quarantineFull = true;
  const sandbox = {
    console, JSON,
    DEMO_KEY: 'fajr-board-demo-v1',
    state: { demoQuarantineFailed: false, demoTombstones: new Map(),
      participants: [{ id: 'salim', name: 'سليم' }], records: {},
      settings: { title: 'تجريبي' }, demoSeedDay: '2026-12-30' },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        if (quarantineFull && k.endsWith('-quarantine')) throw new Error('QuotaExceededError');
        store.set(k, v);
      },
      removeItem: (k) => store.delete(k),
    },
    todayLocalKey: () => '2026-12-31',
    isValidKey: () => true,
    demoSeed: () => ({ demo: true, seedDay: '2026-12-30', participants: [{ id: 'salim' }] }),
    normalizeBoard: (data) => data,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${grab('quarantineDemoRaw')}\n${grab('loadDemoData')}\n${grab('saveDemoData')}
    this.load = loadDemoData; this.save = saveDemoData;`, sandbox);
  sandbox.load();
  assert.equal(sandbox.state.demoQuarantineFailed, true, 'فشل الحجر ابتُلع صامتًا');
  assert.equal(store.get('fajr-board-demo-v1'), '{corrupt-raw', 'البذرة دهست الخام الفاسد قبل الحجر');
  assert.equal(sandbox.save(), false, 'حفظ فوق خام فاسد غير محجور نجح');
  assert.equal(store.get('fajr-board-demo-v1'), '{corrupt-raw', 'أول حفظ دهس الخام الفاسد');
  quarantineFull = false;
  assert.equal(sandbox.save(), true, 'الحفظ فضل ممنوعًا بعد نجاح الحجر');
  assert.equal(store.get('fajr-board-demo-v1-quarantine'), '{corrupt-raw', 'الخام ما اتحجرش قبل الاستبدال');
  assert.equal(sandbox.state.demoQuarantineFailed, false, 'علم فشل الحجر ما اتطفاش بعد نجاحه');
  assert.match(appJs, /demoQuarantineFailed \? ' ⚠ البيانات التجريبية المحفوظة فاسدة/,
    'تحذير الحجر الفاشل لا يصل بانر الواجهة');
  assert.match(appJs, /settingsTypeInvalidKeys/, 'علم نوع الإعدادات الفاسد لا يصل الواجهة');
});

test('حارس الخطة 18:26: aria كل الأزرار وVary نجمة وخروج صادق وعنوان مرئي', () => {
  // طفرة قلب aria-pressed لزر عرض الكل تسربت (طفرات 18:26): جرد كل
  // مواضع aria-pressed بقيمها المثبتة، فزر جديد خارج الجرد يوقّع.
  const pressed = [...appJs.matchAll(/(\w+)\.setAttribute\('aria-pressed', (.+)\);/g)]
    .map((m) => `${m[1]}=${m[2]}`).sort();
  assert.deepEqual(pressed, [
    "absentBtn=String(status === 'absent')",
    "presentBtn=String(status === 'present')",
    'showAllBtn=String(state.showAll)',
    'themeBtn=String(dark)',
  ], 'مواضع aria-pressed تغيرت بلا تثبيت قيمة كل زر');
  // Vary: * ورفض precache واكتمال activate وتنقّل غير اللوحة (مراجعة 18:26)
  assert.match(serviceWorker, /varyParts\.some\(\(p\) => p === 'cookie' \|\| p === 'authorization' \|\| p === '\*'\)/,
    'Vary نجمة رجع يفلت من رفض التخزين');
  assert.match(serviceWorker, /\.catch\(\(err\) => \{ precacheGeneration \+= 1; throw err; \}\)/,
    'رفض precache ما بيقلبش الجيل فكتابة متأخرة تعبّي نسخة فاشلة');
  assert.match(serviceWorker, /identity\.every\(Boolean\)/,
    'activate بيحذف السابق بوجود المفاتيح بلا سلامة محتوى');
  assert.match(serviceWorker, /const storablePath = isNavigate \|\| request\.mode !== 'navigate';/,
    'تنقّل غير اللوحة رجع يتخزّن في كاش اللوحة');
  // خروج المشرف وعنوان تنسيق-فقط (مراجعة 18:26)
  assert.match(appJs, /for \(const \[store, key\] of \[\[localStorage, ADMIN_KEY\], \[sessionStorage, ADMIN_KEY\], \[localStorage, DEMO_ADMIN_KEY\]\]\)/,
    'خروج المشرف رجع حذفًا متسلسلًا في try واحد');
  assert.match(appJs, /الخروج ما كملش: توكن المشرف لسه محفوظ/,
    'فشل خروج جزئي بلا إعلان صادق');
  assert.match(appJs, /!\/\[\\p\{L\}\\p\{N\}\\p\{Extended_Pictographic\}\\p\{Regional_Indicator\}\]\/u\.test\(clean\)/,
    'عنوان تنسيق-فقط رجع يبقى غير مرئي');
  // مهلة جسم وUTF-8 صارم في مصدر الـworker (تدريب 18:26)
  const indexJs = read('worker/src/index.js');
  assert.match(indexJs, /const BODY_READ_TIMEOUT_MS = 10000;/, 'مهلة قراءة الجسم اتغيرت بلا قرار');
  assert.match(indexJs, /new TextDecoder\('utf-8', \{ fatal: true \}\)/, 'فك UTF-8 رجع متسامحًا يخزّن فسادًا');
  assert.match(indexJs, /result\?\.reason === 'duplicate-in-progress' \|\| result\?\.reason === 'duplicate-in-progress-stale'/,
    'حجز جارٍ طازج رجع يُقرّ 200 فيضيع الأمر');
});

test('حارس الخطة 18:56: هوية كاش التفعيل وشرطة apiBase وإغلاق مهمة بدليل', () => {
  assert.match(serviceWorker, /bundleVersionOk\(text, version\)/, 'activate يحذف السابق بلا هوية HTML');
  assert.match(serviceWorker, /hasUiMark\(text, version\)/, 'علامة نسخة SW بلا حد رقمي (مراجعة 09:56)');
  assert.match(appJs, /فيه شرطة خلفية/, 'apiBase بشرطة خلفية يعدّي الواجهة');
  assert.match(pagesWorkflow, /!\/\[\?#\\\\\]\/\.test\(apiBase\)/, 'CI يقبل apiBase بشرطة خلفية');
  // قلب مهمة مفتوحة لمقفول بلا إصلاح عدّى أخضر (طفرة 18:56 تسربت):
  // الإغلاق بدليل مسجل وحد مفتوح متقاطع في CI.
  for (const t of tasks.tasks.filter((x) => x.state === 'مقفول')) {
    // دليل 'x' أو {} أو 0 عدّى String() (مراجعة 19:26): مرجع قابل
    // للفحص فقط — hash أو اسم اختبار موجود فعلًا في المصادر.
    const ev = t.evidence ?? t.closedIn;
    assert.ok(typeof ev === 'string' && (/^[0-9a-f]{7,40}$/.test(ev.trim())
      || allTestSources.includes(`test('${ev.trim()}'`)),
      `مهمة ${t.id} مقفولة بدليل غير قابل للفحص: ${JSON.stringify(ev)}`);
  }
  for (const t of tasks.tasks.filter((x) => x.state === 'متأجل')) {
    assert.ok(typeof t.why === 'string' && t.why.trim(), `مهمة ${t.id} متأجلة بلا سبب`);
  }
  assert.match(read('سجل-الشغل/مفتوح.md'), /أرشيف حتى فحص/, 'مفتوح.md قديم بلا وسم أرشيف');
  // أرضية «عدد المفتوح» عاقبت إغلاق مهام منفذة وكسرت النشر بعد 5
  // إغلاقات (مراجعة 22:56): العدد الكلي وحده أرضية، والإغلاق بدليل فوق.
  assert.doesNotMatch(pagesWorkflow, /FAJR_MIN_OPEN_TASKS/, 'أرضية المفتوح رجعت تعاقب الإغلاق');
});

test('حارس الخطة 19:56: Node مثبّت في موضعيه وتشخيصات المشرف تصل الويب والكل بلا مستقبل وحجر لا يُدهس', () => {
  // طفرة M4: تخفيض job الاختبار وحده لـ18 عدّى لأن التثبيت وجودي
  // والموضع الثاني بقي 22 (طفرات 19:56 تسربت).
  assert.equal((pagesWorkflow.match(/node-version:\s*22\b/g) ?? []).length, 2,
    'node-version 22 مش مثبّت في موضعي CI الاتنين');
  assert.doesNotMatch(pagesWorkflow, /node-version:\s*(?!22\b)\d+/, 'نسخة Node غير 22 في CI');
  // تشخيصات المشرف: جلب أساسي بـAuthorization + علم view + تطبيع (مراجعة 19:56)
  assert.match(appJs, /primaryHeaders\.Authorization = 'Bearer ' \+ apiAdminToken\(\)/,
    'جلب اللوحة الأساسي بلا توكن مشرف فالتشخيصات محجوبة في الجلسة العادية');
  assert.match(appJs, /board\.viewTokenValid === false/, 'رابط مشاهدة مكسور يختفي خلف جلب المشرف');
  assert.match(appJs, /orphanRecordCount: Number\.isSafeInteger/, 'عدّاد اليتامى يسقط في التطبيع');
  assert.match(appJs, /settingsNearMatchKeys: Array\.isArray/, 'مفاتيح شبه مطابقة تسقط في التطبيع');
  // «الكل» بلا صفوف مستقبلية من فترة معطلة + حجر/إعادة تعيين (مراجعة 19:56)
  assert.match(appJs, /const defEnd = state\.showAll \? state\.today : addDays\(state\.today, state\.period\.after\);/,
    'عرض الكل ورث مستقبل فترة معطلة');
  assert.match(appJs, /localStorage\.removeItem\(DEMO_KEY \+ '-quarantine'\)/,
    'إعادة تعيين التجريبي تركت نسخة الحجر');
  assert.match(appJs, /حجر قائم لا يُدهس/, 'حجر جديد يدهس حجرًا قائمًا');
});

test('حارس الخطة 20:26: تطبيع حالة الواجهة وحجر ثانٍ وauth-unconfigured وكاش أقدم فقط v109', () => {
  assert.match(appJs, /\\u061D\\u034F\\p\{Cf\}/, 'نسخة تطبيع الحالة في الواجهة ناقصة فئة Cf');
  assert.match(appJs, /DEMO_KEY \+ '-quarantine-2'/, 'فساد تجريبي ثانٍ مختلف بلا حجر');
  assert.match(appJs, /err\.code === 'auth-unconfigured'[\s\S]{0,300}لسه محفوظ/, 'غياب إعداد الخادم يمسح توكن المشرف');
  assert.match(serviceWorker, /previousCacheMatch[\s\S]{0,600}< Number\(CACHE\.match/, 'كاش أحدث فاشل يُقدَّم بديلًا مختلطًا');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 20:56: ثيم غريب وتأكيد إعادة تعيين وwaitUntil كاش وتوكن مشرف معلن وwrangler محلي v109', () => {
  assert.match(appJs, /savedTheme === 'light' \? 'light' : 'dark'/, 'ثيم محفوظ غريب يعرض الفاتح');
  assert.match(appJs, /resetDemoBtn[\s\S]{0,400}window\.confirm\('هيتمسح التسجيل التجريبي/, 'إعادة تعيين التجريبي بلا تأكيد');
  assert.match(serviceWorker, /event\.waitUntil\?\.\(network\.catch/, 'تحديث كاش cache-first عائم بلا waitUntil');
  assert.match(appJs, /board\.adminTokenValid === false/, 'توكن مشرف مرفوض صامت في الواجهة');
  assert.match(appJs, /unknownStatusCount: Number\.isSafeInteger/, 'عدّاد حالة مجهولة يسقط في التطبيع');
  assert.doesNotMatch(read('SETUP.md'), /npm install -g wrangler/, 'SETUP يثبّت wrangler عالميًا بلا نسخة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 21:26: أعمدة readiness من المخطط وDATABASE_ID مطابق ومميّز واجهة مطبّع v111', () => {
  // مراجعة 21:26: قائمة أعمدة readiness اليدوية نقصت خمسة أعمدة
  // مستخدمة فصحة خضراء فوق بوت مكسور — الجرد يقارن بالمخطط نفسه.
  const need = [...workerIndex.match(/const need = \[([^\]]+)\]/)[1].matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]);
  const schemaCols = [];
  for (const table of schemaSql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    for (const line of table[2].split('\n')) {
      const col = line.trim().match(/^([a-z_]+)\s+(INTEGER|TEXT)\b/);
      if (col) schemaCols.push(`${table[1]}.${col[1]}`);
    }
  }
  assert.deepEqual([...need].sort(), [...schemaCols].sort(), 'أعمدة readiness انحرفت عن schema.sql');
  const dbId = wranglerToml.match(/database_id = "([^"]+)"/)[1];
  const dbVar = wranglerToml.match(/^DATABASE_ID = "([^"]+)"/m)[1];
  assert.equal(dbVar, dbId, 'DATABASE_ID في [vars] انحرف عن database_id فحارس القيمة العامة أعمى');
  assert.match(appJs, /foldForged\(p\.name\)/, 'مميّز مزوّر الواجهة على النص الخام');
  assert.match(appJs, /settingsBoolInvalidKeys/, 'علم قيمة إظهار مجهولة يسقط في الواجهة');
  assert.match(botJs, /isPublicSecret\(env, v\)/, 'تحذير صحة المالك أعمى عن الصيغ المكافئة');
  assert.match(workerIndex, /API_BASE: env\.API_BASE \|\| url\.origin/, 'مضيف الـworker خارج حارس القيمة العامة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 21:56: عدّاد معزولين لا ينقص عن قائمته وتركيز بلا محدد نصي وكاش أحدث محفوظ v111', () => {
  assert.match(appJs, /Math\.max\(n, ids\)/, 'عدّاد معزولين متناقض أصغر من قائمته أعلن اكتمالًا');
  assert.match(appJs, /querySelectorAll\('\[data-focus-key\]'\)/, 'محدد تركيز نصي ينكسر باقتباس معرّف تجريبي');
  assert.match(serviceWorker, /Number\(k\.match\(\/v\(\\d\+\)\$\/\)\[1\]\) < Number\(CACHE\.match/, 'تفعيل SW يحذف كاش نسخة أحدث منه');
  assert.match(botJs, /غير رقمي/, 'معرّف نصي خام في شاشة المستخدمين');
  assert.match(workerIndex, /needPk/, 'readiness بلا فحص مفاتيح أساسية');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 22:26: استطلاع Save-Data وتأكيدات تحصيل حاصل ورابط مشرف مرمّز', () => {
  // إشارة توفير بيانات/2g تبطّئ الاستطلاع وغيابها يبقي الدقيقة (بحث 22:26)
  const fnText = appJs.match(/function pollIntervalMs\(connection\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(fnText, 'pollIntervalMs غائبة من app.js');
  const pollIntervalMs = new Function(`${fnText}; return pollIntervalMs;`)();
  assert.equal(pollIntervalMs(undefined), 60000, 'غياب الواجهة غيّر الفاصل');
  assert.equal(pollIntervalMs({ saveData: false, effectiveType: '4g' }), 60000, 'شبكة سريعة اتبطأت');
  assert.equal(pollIntervalMs({ saveData: true, effectiveType: '4g' }), 300000, 'Save-Data اتجاهلت');
  assert.equal(pollIntervalMs({ saveData: false, effectiveType: '2g' }), 300000, '2g اتجاهلت');
  assert.equal(pollIntervalMs({ effectiveType: 'slow-2g' }), 300000, 'slow-2g اتجاهلت');
  assert.match(appJs, /navigator\.connection\.addEventListener\('change'/, 'تغيّر الاتصال بلا مستمع');
  // تأكيد تحصيل حاصل (true || ...) عدّى حد التأكيدات نصيًا (طفرة 22:26 تسربت)
  const tautology = /assert\.(?:ok|equal|match)\(\s*true\s*\|\||\|\|\s*true\s*[,)]|assert\.ok\(\s*true\s*[,)]/;
  assert.doesNotMatch(allTestSources, tautology, 'تأكيد تحصيل حاصل في ملفات الاختبار');
  assert.match('assert.ok(' + 'true || x === 1)', tautology, 'نمط التحصيل الحاصل ما بيمسكش');
  // مفتاح admin مرمّز percent وفاصل ; في قيمة #admin= (مراجعة 22:26)
  assert.match(appJs, /%61dmin/, 'كشف مفتاح admin المرمّز غائب');
  assert.match(appJs, /admin=\(\[\^&#;\\s\]\+\)/, 'التقاط #admin= لا يقف عند ; و#');
  assert.match(appJs, /%76iew/, 'تنظيف view المرمّزة غائب');
  // نص الحوار يعد بأقل مما يحدث: التوكن يروح مع جلب اللوحة (مراجعة 22:26)
  assert.doesNotMatch(appJs, /مش بيتبعت غير للـAPI مع طلبات التسجيل/, 'وعد توكن ناقص رجع');
  assert.match(appJs, /مع جلب اللوحة لتشخيص صحته ومع طلبات التسجيل/, 'نص إرسال التوكن مش صريح');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 22:56: تقاطع أصناف CSS وSETUP بلا wrangler عارٍ وبانر صادق ومهام منفذة مقفولة', () => {
  // بحث 22:56 بطفرتين متسربتين: إعادة تسمية .streak-row في CSS وحدها
  // وbadge('provisional') في JS وحدها عدّتا 185/185. تقاطع باتجاهين
  // شامل البناء الديناميكي badge-/message، بلا اعتماد جديد.
  const cssClasses = new Set();
  for (const m of stylesCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{/g)) {
    if (m[1].trim().startsWith('@')) continue;
    for (const c of m[1].matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) cssClasses.add(c[1]);
  }
  assert.ok(cssClasses.size >= 60, 'مستخرج أصناف CSS أعمى');
  const tokens = new Set();
  for (const m of (appJs + '\n' + indexHtml).matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) {
    for (const t of (m[1] ?? m[2] ?? m[3]).split(/[^A-Za-z0-9_-]+/)) if (t) tokens.add(t);
  }
  for (const m of appJs.matchAll(/badge\('([a-z-]+)'/g)) tokens.add('badge-' + m[1]);
  assert.deepEqual([...cssClasses].filter((c) => !tokens.has(c)), [],
    'صنف CSS يتيم بلا مرجع في HTML/JS');
  const refs = new Set();
  for (const m of indexHtml.matchAll(/class="([^"]*)"/g)) m[1].split(/\s+/).forEach((c) => c && refs.add(c));
  for (const m of appJs.matchAll(/\bel\('[a-z0-9]+',\s*'([^']*)'/g)) m[1].split(/\s+/).forEach((c) => c && !c.endsWith('-') && refs.add(c));
  for (const m of appJs.matchAll(/classList\.(?:add|toggle|remove)\('([^']+)'/g)) refs.add(m[1]);
  for (const m of appJs.matchAll(/className\s*=\s*'([^']*)'/g)) m[1].split(/\s+/).forEach((c) => c && refs.add(c));
  for (const m of appJs.matchAll(/badge\('([a-z-]+)'/g)) { refs.add('badge'); refs.add('badge-' + m[1]); }
  refs.add('message');
  for (const m of appJs.matchAll(/,\s*'(ok|error)'\s*\)/g)) refs.add(m[1]);
  assert.ok(refs.size >= 60, 'مستخرج مراجع الأصناف أعمى');
  assert.deepEqual([...refs].filter((c) => !cssClasses.has(c)), [],
    'صنف مُسند في HTML/JS بلا قاعدة CSS');
  // SETUP: cd worker مرتين وwrangler عارٍ رغم قاعدة npx (مراجعة 22:56)
  assert.equal((setupMd.match(/^\s*cd worker\s*$/gm) ?? []).length, 1, 'cd worker مكررة في SETUP');
  assert.doesNotMatch(setupMd, /(?<!npx\s)wrangler (?:d1|secret|deploy|login)\b/,
    'أمر wrangler عارٍ في SETUP بلا npx');
  // بانر «كل دقيقة» كذب مع استطلاع Save-Data خمس دقائق (مراجعة 22:56)
  assert.doesNotMatch(appJs, /بتتحدث لوحدها كل دقيقة،/, 'وعد الدقيقة المطلق رجع للبانر');
  assert.match(appJs, /خمس دقائق مع توفير البيانات/, 'بانر التحديث مش صادق عن Save-Data');
  // مهام منفذة كانت مفتوحة بوصف قديم وأرضية المفتوح منعت إغلاقها
  // (مراجعة 22:56): دليل كل واحدة في الكود الحالي.
  assert.match(serviceWorker, /cache\.put\(isNavigate \? 'index\.html' : `\$\{pathname\.split\('\/'\)\.pop\(\)\}\?v=/,
    'مهمة 12: SW يكتب أصلًا فوق index.html');
  assert.match(workerIndex, /before-start/, 'مهمة 14: رفض قبل البداية غائب من الخادم');
  assert.match(appJs, /setTimeout\(\(\) => controller\.abort\(\), 12000\)/,
    'مهمة 31: مهلة طلب التسجيل غائبة');
  assert.match(serviceWorker, /if \(!response\.ok/, 'مهمة 33: SW قد يخزن رد خطأ');
  // عدّاد المعزولين من طول القائمة الخام اخترع شبحًا (تدريب 22:56):
  // مرئي في القائمة ومكررات لا يرفعان العدّاد، وعدّاد الخادم الأكبر يبقى.
  const normalize = appJs.match(/function normalizeBoard\(data, demo = false\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(normalize, 'normalizeBoard مش موجودة');
  const sandbox = { out: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = () => true;
    ${normalize}
    const base = { participants: [{ id: 1, name: 'سليم', sort: 1 }], records: {}, settings: {} };
    this.out = [
      normalizeBoard({ ...base, isolatedParticipantIds: [1], isolatedCount: 0 }).isolatedCount,
      normalizeBoard({ ...base, isolatedParticipantIds: [2, 2, 2], isolatedCount: 1 }).isolatedCount,
      normalizeBoard({ ...base, isolatedParticipantIds: [], isolatedCount: 3 }).isolatedCount,
    ];
  `, sandbox);
  assert.deepEqual([...sandbox.out], [0, 1, 3], 'عدّاد معزولين شبح من قائمة خام');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 23:26: بصمة بانر الأشباح وتذييل صادق ومسح توكن شرطي وتشخيص معزول v140', async () => {
  const { readFile } = await import('node:fs/promises');
  const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(app, /bannerSig[\s\S]{0,600}orphanParticipantCount/,
    'بصمة البانر بلا عدد معرّفات الأشباح فالرسالة تبقى قديمة');
  assert.match(html, /لو الـAPI ما ردش عند أول تحميل[\s\S]{0,200}آخر نسخة حقيقية/,
    'التذييل يدّعي تجريبيًا عند أي عطل API');
  assert.match(app, /cleaned \? 'مسحناه من العنوان' : 'ما قدرناش نمسحه من العنوان/,
    'ادعاء مسح توكن غير قياسي بلا شرط نجاح replaceState');
  assert.match(app, /isolatedDiagnostics: Array\.isArray\(data\.isolatedDiagnostics\)/,
    'تشخيص المعزول يسقط في تطبيع الويب');
  assert.match(app, /state\.isolatedDiagnostics = board\.isolatedDiagnostics/,
    'تشخيص المعزول لا يصل حالة الواجهة');
  assert.match(app, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 23:56: storable يرفض Authorization وقصّ تشخيصات معلن v140', () => {
  const storableSrc = serviceWorker.match(/const storable = \(request, response\) => \{[\s\S]*?\n\};/)?.[0];
  assert.ok(storableSrc, 'storable مش موجودة في sw.js');
  const sandbox = { out: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    ${storableSrc}
    const res = { headers: { get: () => null } };
    this.out = [
      storable({ headers: { get: (k) => k === 'authorization' ? 'Bearer x' : null } }, res),
      storable({ headers: { get: (k) => k === 'cookie' ? 'a=b' : null } }, res),
      storable({ headers: { get: () => null } }, res),
    ];
  `, sandbox);
  assert.deepEqual([...sandbox.out], [false, false, true], 'طلب مصادَق قابل للتخزين في SW');
  assert.match(appJs, /isolatedDiagnosticsTotal/, 'عدد تشخيصات المعزولين قبل القص لا يسافر للويب');
  assert.match(appJs, /تانيين/, 'قصّ تشخيصات الويب بلا إعلان الباقي');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 00:26: ملف اختبار مخفي شارد ونسخة v140', () => {
  // .hidden.test.mjs كان يُعدّ في الحد الأدنى ولا يُنفَّذ في CI
  const strayLine = read('test/agreement.test.mjs').split('\n')
    .find((l) => l.includes('.filter((f) => !/'));
  assert.ok(strayLine?.includes('[^/' + '.]'), 'جرد الشارد يقبل ملف اختبار مخفيًا لا ينفّذه CI');
  assert.deepEqual(strayTestFiles, [], 'ملفات اختبار شاردة موجودة فعلًا');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
  assert.match(appJs, /'✅': 'present'/, '✅ غائبة من أسماء الواجهة');
  assert.match(botJs, /aliasSql\(\['present'/, 'قوائم SQL رجعت يدوية بدل التوليد');
  assert.ok(botJs.includes('ｐｒｅｓｅｎｔ') && botJs.includes('NOT IN (SELECT value FROM json_each(?))'), 'كاملة العرض/preserveAbsent بره القائمة المولّدة');
});

test('حارس الخطة 00:56: اختياري SW فاشل معلن ويُنسخ من السابق قبل مسحه v140', () => {
  assert.match(serviceWorker, /optional precache failed:/, 'فشل أصل اختياري ابتُلع بلا لوج');
  assert.match(serviceWorker, /for \(const asset of OPTIONAL_ASSETS\)[\s\S]{0,900}cache\.put\(asset, hit\.clone\(\)\)/,
    'اختياري ناقص لا يُنسخ من كاش سابق قبل حذفه');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 01:26: حزمة SW بنيوية وعلامة نسخة في الرأس v140', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<!-- app.js?v=119 styles.css?v=119 -->', '119'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=119"><script src="config.js" defer></script><script src="app.js?v=119"></script>', '119'),
  ];`, sandbox);
  assert.deepEqual([...sandbox.r], [false, true], 'تعليق صيانة عدّى كحزمة SW سليمة');
  assert.match(serviceWorker, /hasUiMark\(text, version\)/, 'علامة نسخة SW بلا حد رقمي (مراجعة 09:56)');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 01:56: زر إظهار التوكن وغياب نوع SW مرفوض وND كامل v140', () => {
  assert.match(indexHtml, /id="adminTokenToggle" aria-controls="adminTokenInput"/, 'زر إظهار التوكن غائب');
  assert.match(indexHtml, /id="adminTokenInput"[^>]*spellcheck="false" autocapitalize="none"/, 'سمات منع تسرب التصحيح غائبة');
  assert.match(appJs, /resetTokenVisibility/, 'عودة الإخفاء عند الإغلاق/الإرسال غائبة');
  assert.match(serviceWorker, /if \(!type\) return false;/, 'غياب نوع المحتوى قبول لأصل اختياري');
  assert.match(serviceWorker, /typeMatches\(\{ url: new URL\(asset/, 'نسخ اختياري عند التفعيل بلا فحص نوع');
  const ndOf = (src) => src.match(/const ND_ZERO = \[([^\]]+)\]/)?.[1].split(',').length;
  assert.equal(ndOf(botJs), 77, 'كتل Nd في البوت ناقصة');
  assert.equal(ndOf(appJs), 77, 'كتل Nd في الواجهة ناقصة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 02:26: redirect error مربوط بعلمه وصفر سلسلة بلا ورا بعض وطي إعدادات CTE v140', () => {
  assert.equal((appJs.match(/redirect: 'error'/g) ?? []).length, 3, 'طلبات واجهة حاملة توكن بلا redirect error');
  assert.match(botJs, /redirect: 'error'/, 'tg بلا redirect error');
  const wrangler = read('worker/wrangler.toml');
  assert.match(wrangler, /compatibility_flags = \["fetch_redirect_error"\]/, 'علم redirect غائب فالكود يرفض قبل الإرسال');
  assert.match(appJs, /count === 0 \? 'يوم'/, 'صفر سلسلة يعرض ورا بعض');
  assert.match(botJs, /settingsKeyFoldCte/, 'طي مفاتيح الإعدادات رجع تعبيرا متداخلا');
  assert.match(botJs, /0x2064.*0x034F|0x034F.*0x2064/, 'محارف خفية U+2064/U+034F خارج تجريد مفاتيح الإعدادات');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 02:56: سقف أساس الويب و404 بلا تمرير وتوثيق DATABASE_ID v140', () => {
  assert.match(appJs, /Math\.trunc\(p\.baseStreak\) <= 36600/, 'سقف قرن الأساس ما وصلش الويب');
  const notFound = read('404.html');
  assert.match(notFound, /box-sizing:border-box/, '404 أطول من الشاشة بلا box-sizing');
  assert.match(notFound, /min-height:100dvh/, '404 بلا dvh');
  assert.match(notFound, /name="theme-color"/, '404 بلا theme-color');
  assert.match(notFound, /href="\/fajr-board\/icons\/icon\.svg"/, 'أيقونة 404 مش مطلقة المسار');
  assert.match(setupMd, /DATABASE_ID/, 'SETUP لا يذكر DATABASE_ID');
  assert.doesNotMatch(read('سجل-الشغل/ملفات.md'), /المشترك بين الواجهة والبوت/, 'ملفات.md يدّعي مشاركة الواجهة في shared');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 03:26: تطبيق تجريبي يعزل مرساة الخادم في كل المسارات v140', () => {
  assert.match(appJs, /function applyDemoBoard\(\)/, 'مساعد التطبيق التجريبي غائب');
  assert.equal((appJs.match(/applyBoard\(loadDemoData\(\), true\)/g) || []).length, 2, 'مسار تجريبي مباشر خارج العزل');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 04:26: TDZ وتوأم BLOB وsmall-caps ويب وجيل BLOB وعدّاد حمولة v140', () => {
  assert.doesNotMatch(botJs, /\?\? row(Date|Status)/, 'مرجع ذاتي TDZ في مسار فاسد');
  assert.match(botJs, /typeof\(date\) AS dt/, 'فحص توأم BLOB قبل الكتابة غائب');
  assert.match(botJs, /CAST\(value AS TEXT\) = \? AND \(SELECT COUNT\(\*\) FROM settings/, 'CAS جيل بلا CAST يقفل BLOB صفر');
  assert.match(appJs, /const SMALL_CAPS =/, 'small-caps لم تصل الويب');
  assert.match(workerIndex, /invalidParticipantFieldCount/, 'عدّاد حقول فاسدة خارج حمولة API');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 05:26: لا letter-spacing على عربي وملخص 04:56 في السجل v140', () => {
  for (const m of stylesCss.matchAll(/letter-spacing\s*:\s*([^;}]+)/g)) {
    assert.match(m[1].trim(), /^(0|normal)$/, `letter-spacing غير صفرية على عربي متصل: ${m[1]}`);
  }
  const progress = read('سجل-الشغل/progress.md');
  assert.match(progress, /فحص 04:56 بأربعة عمال:.*أُضيف سطر الملخص في 05:26/, 'سطر ملخص 04:56 مفقود رغم الختم');
  assert.match(appJs, /replace\(\/rn\/g, 'm'\)\.replace\(\/0\/g, 'o'\)/, 'طي ملتبسات ASCII لم يصل الويب');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 05:56: مفتاح run مكرر ومقارنات حدود CI وviewBox الأيقونة وhint قبل البداية v140', () => {
  // طفرة M2: مفتاح run ثانٍ في خطوة يلغي اختبارات worker أو يرفض YAML
  const runLines = pagesWorkflow.split('\n').filter((l) => /^\s*(-\s+)?run:/.test(l));
  assert.equal(runLines.length, 10, `عدد مفاتيح run اتغير: ${runLines.length}`);
  // طفرة M5: مقارنة حد بـ0 بدل متغيره تلغي السطح الثاني
  for (const v of ['FAJR_MIN_TESTS', 'FAJR_MIN_AGREEMENT_ITEMS', 'FAJR_MIN_ASSERTS_AGREEMENT',
    'FAJR_MIN_ASSERTS_HANDLERS', 'FAJR_MIN_ASSERTS_REMINDERS', 'FAJR_MIN_ASSERTS_STREAKS', 'FAJR_MIN_TASKS', 'FAJR_MIN_RULES']) {
    assert.ok(pagesWorkflow.includes(`-ge "$${v}"`), `مقارنة ${v} بلا متغيرها`);
  }
  assert.doesNotMatch(pagesWorkflow, /-ge 0\b/, 'مقارنة حد بصفر في CI');
  // طفرة M6: viewBox صفر يعرض أيقونة فارغة والمراجع خضراء
  const icon = read('icons/icon.svg');
  const vb = icon.match(/viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/);
  assert.ok(vb, 'viewBox الأيقونة غائب/مشوّه');
  assert.ok(Number(vb[3]) > 0 && Number(vb[4]) > 0, 'viewBox الأيقونة صفر المساحة');
  assert.match(icon, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, 'xmlns الأيقونة غائب');
  // hint قبل بداية التسجيل المضبوطة
  assert.match(appJs, /اليوم ده قبل بداية التسجيل/, 'يوم قبل البداية بلا تفسير');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 06:56: أرضيات بالفعلي وجرد test-tz مغلق وهوية حزمة SW وconfig فاسد v140', () => {
  // أرضيات متأخرة: حذف أحدث مهمة و25 قاعدة عدّى أخضر (مراجعة 06:56).
  // الأرضية تساوي الفعلي ومربوطة بالمصدر، لا رقمًا يتنسى تحديثه.
  const names = [...allTestSources.matchAll(/^test\((['"`])([^'"`]+)\1/gm)].map((m) => m[2]);
  assert.equal(Number(pagesWorkflow.match(/FAJR_MIN_TESTS: "(\d+)"/)?.[1]), names.length,
    'أرضية عدد الاختبارات في CI لا تساوي الفعلي');
  assert.equal(Number(pagesWorkflow.match(/FAJR_MIN_TASKS: "(\d+)"/)?.[1]), tasks.tasks.length,
    'أرضية عدد المهام في CI لا تساوي الفعلي');
  for (const [envName, file] of [['FAJR_MIN_ASSERTS_AGREEMENT', 'test/agreement.test.mjs'],
    ['FAJR_MIN_ASSERTS_HANDLERS', 'worker/test/handlers.test.mjs'],
    ['FAJR_MIN_ASSERTS_REMINDERS', 'worker/test/reminders.test.mjs'],
    ['FAJR_MIN_ASSERTS_STREAKS', 'worker/test/streaks.test.mjs']]) {
    assert.equal(Number(pagesWorkflow.match(new RegExp(envName + ': "(\\d+)"'))?.[1]),
      (read(file).match(/assert\./g) ?? []).length, `أرضية تأكيدات ${file} لا تساوي الفعلي`);
  }
  // جرد test-tz مغلق: exclude/if/working-directory زائدة تفرّغ البُعد
  // وبوابة النشر مربوطة شكليًا (مراجعة 06:56)
  const tzJob = section(pagesWorkflow, '  test-tz:', '\n  deploy:');
  assert.doesNotMatch(tzJob, /exclude:/, 'exclude في مصفوفة TZ تحذف منطقة صامتًا');
  assert.doesNotMatch(tzJob, /^\s+if:/m, 'if في test-tz يعطّل خطوة صامتًا');
  assert.equal((tzJob.match(/working-directory:/g) ?? []).length, 1,
    'working-directory في test-tz ليست مرة واحدة في خطوة worker');
  assert.match(tzJob, /tz: \[Africa\/Cairo, Pacific\/Kiritimati, Pacific\/Niue, America\/New_York\]/,
    'قائمة مناطق TZ اتغيرت');
  assert.equal((tzJob.match(/^\s+- (?:uses|run|name):/gm) ?? []).length, 5,
    'عدد خطوات test-tz اتغير بلا مراجعة جرد');
  // هوية حزمة SW من src/href الفعليين لا أي سمة (تدريب 06:56)
  const bundleFn = serviceWorker.match(/const bundleVersionOk = \(html, version\) => \{[\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk غائبة من sw.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${bundleFn}; this.ok = bundleVersionOk;`, sandbox);
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'), true,
    'حزمة سليمة مرفوضة');
  assert.equal(sandbox.ok('<script data-note="app.js?v=168" src="old-app.js"></script><link data-note="styles.css?v=168" rel="stylesheet" href="old.css">', '168'), false,
    'مرجع وهمي في data-note زوّر هوية الحزمة');
  assert.equal(sandbox.ok('<!-- app.js?v=168 styles.css?v=168 -->', '168'), false,
    'تعليق وحده عدّى كهوية حزمة');
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><script src="config.js" defer></script><script src="app.js?v=128"></script><link rel="stylesheet" href="styles.css?v=168">', '168'), false,
    'مرجع فعلي ثانٍ بنسخة قديمة عدّى');
  assert.equal((serviceWorker.match(/event\.waitUntil\?\.\(runtimeVersionOk/g) ?? []).length, 2,
    'كتابة كاش SW وقت التشغيل عائمة بلا waitUntil في فرع');
  // config بـviewToken فاسد لا يرمي apiBase الصالح (مراجعة 06:56)
  assert.match(appJs, /if \(apiBase\) \{ state\.apiBase = apiBase; state\.viewToken = viewTokenError \? '' : viewToken; \}/,
    'apiBase الصالح يُرمى مع viewToken فاسد');
  assert.match(appJs, /state\.mode === 'demo' && state\.apiBase && \(state\.viewToken \|\| apiAdminToken\(\)\)/,
    'رجوع التجريبي بتوكن مشرف بلا viewToken مقفول');
  assert.match(appJs, /state\.lastServerDate = null; \/\/ كـapplyDemoBoard/,
    'enterDemo لا يعزل مرساة الخادم قبل التطبيق');
  assert.match(appJs, /state\.records = records;\s*\n\s*state\.recordsVersion \+= 1;/,
    'دمج تبويبي التجريبي لا يصل حالة الشاشة');
  // تصنيف ويبهوك: claim-failed عابر 500 (مراجعة 06:56)
  assert.match(workerIndex, /'claim-error', 'claim-failed', 'auto-delete-warn-failed'\]\.includes/,
    'claim-failed خارج أسباب 500 فيضيع الأمر بلا إعادة تسليم');
  // سطر أحدث فحص مربوط بالختم والأعداد (مراجعة 06:56: غاب مرتين رغم الختم)
  const progress = read('سجل-الشغل/progress.md');
  assert.match(progress, /^آخر تحديث: 2027-01-02 12:26\.$/m, 'ختم progress مش 12:26');
  const lastCheck = progress.trimEnd().split('\n').at(-1);
  for (const part of ['فحص 12:26', 'v183', 'حد أدنى 682', '248 اتفاق + 434 worker',
    'قواعد مهارة 1157–1160']) {
    assert.ok(lastCheck.includes(part), `سطر أحدث فحص ناقص: ${part}`);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 07:26: noindex وأسطورة كاملة وبديل بلا تكرار ومعزولون بـSet v140', () => {
  const indexHtml = read('index.html');
  const notFound = read('404.html');
  // بحث 07:26: لوحة بمشاركين حقيقيين وتوكن مشاهدة منشور قابلة للفهرسة
  // بالاسم؛ noindex يقلل الاكتشاف وrobots.txt تحت مسار فرعي لا يُقرأ
  // أصلًا (RFC 9309) ولو حجب لأخفى noindex نفسه (Google).
  assert.match(indexHtml, /<meta name="robots" content="noindex, nofollow">/, 'noindex غائب من index.html');
  assert.match(notFound, /<meta name="robots" content="noindex, nofollow">/, 'noindex غائب من 404.html');
  assert.equal(existsSync(new URL('robots.txt', root)), false, 'robots.txt في الريبو إحساس زائف بالأمان');
  // طفرة M5 07:26: حذف بند «لسه جاي» من الأسطورة عدّى أخضر؛ البنود الستة مثبّتة
  for (const item of ['badge-present">حاضر ✓', 'badge-absent">غائب #', 'badge-missing">ناقص ؟',
    'badge-standing">واقف هنا ◎', 'badge-today">النهاردة ☀', 'badge-upcoming">لسه جاي']) {
    assert.ok(indexHtml.includes(item), `بند أسطورة غائب: ${item}`);
  }
  // طفرة M3 07:26: تضييق جرد الشوارد الأول عدّى شكليًا بتكرار الجرد؛ الصيغة مثبّتة
  const self = read('test/agreement.test.mjs');
  assert.ok(self.includes(String.raw`\.(test|spec)\.`), 'جرد الشوارد الأول فقد spec');
  const appJs = read('app.js');
  assert.match(appJs, /if \(!apiAdminToken\(\) \|\| !state\.viewToken\) throw primaryError;/,
    'بديل Bearer المطابق بلا viewToken رجع');
  assert.doesNotMatch(appJs, /isolatedParticipantIds[\s\S]{0,200}participants\.some/,
    'ترشيح المعزولين رجع تربيعيًا بـsome');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 07:56: CodeQL طبقة مستقلة وprecache بـreload وبلا تعليق v140', () => {
  // بحث 07:56: taint-tracking مستقل (js/polynomial-redos في الحزمة
  // الموسعة) ولغة actions لتحليل workflows دلاليًا؛ كشف وبلاغ لا بوابة.
  const codeql = read('.github/workflows/codeql.yml');
  for (const part of ['javascript-typescript', 'actions', 'security-extended',
    'security-events: write', 'persist-credentials: false', "cron: '30 3 * * 1'",
    "paths: ['**.js'"]) assert.ok(codeql.includes(part), `CodeQL ناقص: ${part}`);
  assert.doesNotMatch(codeql, /pull_request_target/, 'CodeQL بـpull_request_target خطر');
  const writes = codeql.match(/:\s*write/g) ?? [];
  assert.equal(writes.length, 1, `صلاحيات كتابة CodeQL زادت: ${writes.length}`);
  const config = read('.github/codeql/codeql-config.yml');
  assert.match(config, /paths-ignore:[\s\S]*- test[\s\S]*- worker\/test/, 'استثناء اختبارات CodeQL غائب');
  assert.doesNotMatch(config, /query-filters/, 'استبعاد استعلامات قبل رؤية التنبيهات');
  // مراجعة 07:56: precache بلا reload قرأ قديم كاش HTTP، ومراجع تعليق
  // HTML عدّت فحص الحزمة بلا مراجع حقيقية.
  const sw = read('sw.js');
  assert.match(sw, /fetch\(url, \{ credentials: 'omit', cache: 'reload' \}\)/, 'precache بلا cache reload');
  assert.match(sw, /html\.replace\(\/<!--/, 'تجريد تعليقات HTML قبل فحص الحزمة غائب');
  assert.match(sw, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 08:26: نفي عربي وتوأم İ وحضور هوية النتيجة وقائمة تأكيد مولّدة v140', () => {
  const app = read('app.js');
  const bot = read('worker/src/bot.js');
  const streaks = read('shared/streaks.js');
  // تدريب 08:26: أصناف الصياغة (فعل/نفي) في الأسطح الثلاثة معًا
  for (const src of [app, bot, streaks]) {
    for (const alias of ['غير حاضر', 'لم يحضر', 'متغيب', 'حضر']) {
      assert.ok(src.includes(alias), `اسم مستعار ${alias} غائب من سطح`);
    }
  }
  // توأم İ: تجريد العلامات بعد التخفيض في الواجهة كالبوت
  assert.match(app, /\.toLowerCase\(\)\s*\n\s*\.replace\(\/\\p\{M\}\/gu, ''\)/, 'تجريد علامات ما بعد التخفيض غائب من nameKey الواجهة');
  // حضور from/date شرط لا غياب اختلافهما
  assert.match(bot, /\|\| !result\.from \|\| typeof result\.from !== 'object'/, 'حضور from غير مشترط');
  assert.match(bot, /\|\| !Number\.isSafeInteger\(result\.date\)/, 'حضور date غير مشترط');
  // مراجعة 08:26: تأكيد الكل حاضر يستعمل القائمة المولّدة نفسها
  assert.match(bot, /statusNormSql\('r\.status'\)\} IN \(SELECT value FROM json_each\(\?\)\)/, 'تأكيد الكل حاضر بقائمة يدوية');
  assert.match(bot, /const maxPiece = cores\.reduce\(\(m, c\) => Math\.max\(m, c\.length\), 0\)/, 'سقف قطعة السر المقسوم غائب أو بنشر مصفوفة');
  assert.match(bot, /!\/\^\[\\x21-\\x7E\]\+\$\/\.test\(adminTok\)/, 'زر مشرف بتوكن غير قابل للطباعة');
  // BOT_USERNAME ينتهي بـbot في الفحصين
  assert.match(bot, /\{1,28\}bot\$\/i/, 'فحص BOT_USERNAME في البوت بلا لاحقة bot');
  assert.match(read('worker/src/index.js'), /\{1,28\}bot\$\/i/, 'readiness بلا لاحقة bot');
  assert.match(app, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 08:56: بياض مركّب وحضور تعديل وأرقام عربية وحدود اسم بوت v140', () => {
  const app = read('app.js');
  const bot = read('worker/src/bot.js');
  const reminders = read('worker/src/reminders.js');
  const styles = read('styles.css');
  // تدريب 08:56: طيّ بياض داخلي في SQL كـJS، وحضور عقد التعديل،
  // وأرقام عربية في تاريخ سجل التذكير بسطحيه
  assert.match(bot, /unbracketed = `replace\(\$\{unbracketed\}, '  ', ' '\)`/, 'طيّ بياض SQL الداخلي غائب');
  assert.match(bot, /\|\| edited\.text !== text/, 'حضور نص التعديل غير مشترط');
  assert.match(bot, /\|\| !edited\.from \|\| typeof edited\.from !== 'object'/, 'حضور مرسل التعديل غير مشترط');
  assert.match(reminders, /٠١٢٣٤٥٦٧٨٩/, 'أرقام عربية غائبة من normDateSql');
  assert.match(reminders, /\[٠-٩۰-۹\]/, 'طيّ أرقام عربية غائب من normLogDate');
  // مراجعة 08:56: حدّا اسم البوت 5–32، وحقل فترة 16px ضد زوم iOS،
  // وصيغ مستقبل/ناقص العربية معروفة في الواجهة، ونفي ملزوق بالأسطح
  assert.match(bot, /\{1,28\}bot\$\/i/, 'حد اسم البوت في البوت غلط');
  assert.match(read('worker/src/index.js'), /\{1,28\}bot\$\/i/, 'حد اسم البوت في readiness غلط');
  assert.match(styles, /\.period-controls input\[type="text"\] \{[^}]*font-size: 16px/, 'حقل الفترة تحت 16px يزوّم iOS');
  assert.match(app, /'لسه جاية', '؟', '؟؟', '\?', '\?\?', 'upcoming'/, 'صيغ معروفة تُسجّل مجهولة في الواجهة');
  for (const src of [app, bot, read('shared/streaks.js')]) {
    assert.ok(src.includes('محضرش'), 'نفي ملزوق غائب من سطح');
  }
  assert.match(app, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 09:26: حزمة SW كاملة وافتراضيات readiness وتنوين بالأسطح v140', () => {
  const sw = read('sw.js');
  const index = read('worker/src/index.js');
  const reminders = read('worker/src/reminders.js');
  // تدريب 09:26: كاش سابق ناقص لا يُقدَّم منه أصل لحزمة مختلطة
  assert.match(sw, /bundle\.some\(\(r\) => !r\)/, 'بديل SW بلا فحص اكتمال الحزمة');
  assert.match(sw, /ASSETS\.map\(\(a\) => c\.match\(a/, 'اكتمال حزمة SW لا يفحص الأصول الحرجة');
  // تدريب 09:26: done DEFAULT 1 يولّد حجزًا متممًا وreadiness خضراء
  assert.match(index, /'processed_updates\.done': '0'/, 'افتراضي done غير مفحوص في readiness');
  assert.match(index, /defaultsOk/, 'فحص افتراضيات readiness غائب');
  // مراجعة 09:26: تنوين أساسي بالأسطح الثلاثة، ولحقة وقت/ترقيم خانة
  for (const src of [read('app.js'), read('worker/src/bot.js'), read('shared/streaks.js')]) {
    for (const alias of ['حاضرا', 'حضورا', 'غائبا', 'غايبا', 'غيابا']) {
      assert.ok(src.includes(alias), `صيغة تنوين ${alias} غائبة من سطح`);
    }
  }
  assert.ok(reminders.includes('[ T].*$'), 'normLogDate لا يقصّ لاحقة الوقت');
  assert.match(read('app.js'), /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 09:56: علامة نسخة SW بحد رقمي وطيّات التوائم بالسطحين v140', () => {
  const sw = read('sw.js');
  // مراجعة 09:56: includes('fajr-ui v183') طابقت v1490KEEP كبادئة
  assert.match(sw, /hasUiMark/, 'فحص علامة SW بلا حد رقمي');
  assert.doesNotMatch(sw, /includes\(`fajr-ui/, 'مطابقة علامة SW كبادئة رجعت');
  assert.ok(new RegExp('fajr-ui v183(?!\\d)').test('/* fajr-ui v183'), 'علامة v149 لا تطابق نفسها');
  assert.ok(!new RegExp('fajr-ui v183(?!\\d)').test('/* fajr-ui v1830KEEP'), 'علامة v149 طابقت v1490KEEP');
  // تدريب 09:56: طيّات ڪ/ے/ۀ/ⲁ في البوت والواجهة معًا
  for (const src of [read('app.js'), read('worker/src/bot.js')]) {
    for (const fold of ['\\u06AA', '\\u06D2', '\\u06C0', '\\u2C81']) {
      assert.ok(src.includes(fold), `طيّة توأم ${fold} غائبة من سطح`);
    }
  }
  assert.match(read('app.js'), /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 10:26: صيغ حالة وتوائم بالسطحين وprotect_content v140', () => {
  for (const src of [read('app.js'), read('worker/src/bot.js'), read('shared/streaks.js')]) {
    for (const alias of ['غيرحاضر', 'مشحاضرة', 'لميحضر', '☑', '❎']) {
      assert.ok(src.includes(alias), `صيغة 10:26 ${alias} غائبة من سطح`);
    }
  }
  for (const src of [read('app.js'), read('worker/src/bot.js')]) {
    for (const fold of ['\\u0585', '\\u0578', '\\u0561', '\\u0565', '\\u0570', '\\u0672', '\\u0673', '\\u06C7', '\\u06D3']) {
      assert.ok(src.includes(fold), `طيّة توأم 10:26 ${fold} غائبة من سطح`);
    }
  }
  const bot = read('worker/src/bot.js');
  assert.ok(bot.includes('protect_content'), 'protect_content غائب من إرسال البوت');
  assert.ok(bot.includes('hasAdminCapability(text, replyMarkup)'), 'حارس تحرير قائمة القدرة غائب');
  assert.match(read('app.js'), /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});

test('حارس الخطة 10:56: حزمة SW واعية بالاقتباس والأصل وCodeQL لا يُعطَّل بالإضافة وتأكيد حفظ صارم v140', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<script src="config.js" defer></script><script data-note=\\' src="app.js?v=168"\\' src="app.js?v=135"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
    bundleVersionOk('<script src="https://evil.example/app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
    bundleVersionOk('<script src="//evil.example/app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
    bundleVersionOk('<base href="https://evil.example/"><script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
    bundleVersionOk('<script src="config.js" defer></script><script src="app.js?v=168" src="app.js?v=135"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
    bundleVersionOk('<script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'),
  ];`, sandbox);
  assert.deepEqual([...sandbox.r], [false, false, false, false, false, true],
    'حزمة SW قبلت مرجعًا وهميًا/خارجيًا/مكررًا');
  // تعطيل CodeQL بالإضافة: قائمة الاستثناء تامة ولا if/paths-ignore بالـworkflow
  const config = read('.github/codeql/codeql-config.yml');
  const ignores = [...config.matchAll(/^\s*-\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(ignores, ['test', 'worker/test'], 'استثناءات CodeQL اتسعت صامتًا');
  const codeql = read('.github/workflows/codeql.yml');
  assert.doesNotMatch(codeql, /^\s*if:/m, 'CodeQL معطّل بـif');
  assert.doesNotMatch(codeql, /paths-ignore|branches-ignore/, 'CodeQL معطّل بتجاهل مسارات/فروع');
  // تأكيد حفظ بمعرّف مكره النوع (true/[1]/"01") لا يُقبل
  assert.match(appJs, /data\.participantId !== Number\(participantId\)/, 'تأكيد حفظ يقبل معرّفًا مكرهًا');
  assert.doesNotMatch(appJs, /Number\(data\.participantId\)/, 'إكراه معرّف تأكيد الحفظ رجع');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 11:26: قالب SW الخامل وكيان المرجع وتوكن مرمّز بأول fragment وskip truthy v140', () => {
  // تدريب 11:26: مرجع v149 داخل <template> خامل زوّر هوية حزمة v137
  // حقيقية مشفّرة بكيان، وسمة data_x قانونية رفضت حزمة سليمة.
  const bundleFn = serviceWorker.match(/const bundleVersionOk = \(html, version\) => \{[\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk غائبة من sw.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${bundleFn}; this.ok = bundleVersionOk;`, sandbox);
  assert.equal(sandbox.ok('<template><script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168"></template><script src="app&#46;js?v=137"></script><link href="styles&#46;css?v=137">', '168'), false,
    'قالب خامل + كيان زوّرا هوية الحزمة');
  assert.equal(sandbox.ok('<template><script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168"></template>', '168'), false,
    'قالب خامل وحده زوّر هوية حزمة قديمة');
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script data_x="1" src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'), true,
    'سمة data_x قانونية رفضت حزمة سليمة');
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" href="styles.css?v=168">', '168'), true,
    'حزمة v149 سليمة مرفوضة');
  // مراجعة 11:26: توكن مرمّز في أول الـfragment أو بـ%3d بقي في العنوان
  assert.match(appJs, /\(\?:\^#\|\[\?;&=\]\)\(\?:%61dmin/, 'admin مرمّزة بأول fragment بلا تنظيف');
  assert.match(appJs, /admin%3d/, 'admin%3d بلا تنظيف');
  assert.match(appJs, /\(\?:%76iew\|v%69ew\|vi%65w\|vie%77\)\(\?:=\|%3d/, 'view مرمّزة بأول fragment بلا تنظيف');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 11:56: activate لا يحذف كاش النسخة الحالية وتنوين الواجهة كامل v140', async () => {
  // طفرة M2 11:56 تسربت: <= بدل < في مرشّح الأقدم بلا تأكيد أن الحالي
  // برّه قائمة الحذف. محاكاة بمفاتيح أقدم + الحالي نفسه مكتملًا.
  const handlers = {};
  const deleted = [];
  const sandbox = {
    console, setTimeout, clearTimeout, AbortController, URL,
    fetch: async () => ({ ok: true, clone() { return this; },
      text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>',
      headers: { get: () => 'text/html' } }),
    caches: {
      keys: async () => ['fajr-board-v137', 'fajr-board-v138', 'fajr-board-v183'],
      delete: async (k) => { deleted.push(k); return true; },
      open: async () => ({ match: async (a) => ({ clone() { return this; }, text: async () => 'fajr-ui v183 <link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>', headers: { get: () => String(a).includes('.js') ? 'text/javascript' : String(a).includes('.css') ? 'text/css' : 'text/html' } }), put: async () => {} }),
      match: async () => undefined,
    },
  };
  sandbox.self = {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    location: { origin: 'https://example.github.io' },
    registration: { scope: 'https://example.github.io/fajr-board/' },
  };
  vm.createContext(sandbox);
  vm.runInContext(serviceWorker, sandbox);
  let activateDone;
  handlers.activate({ waitUntil: (p) => { activateDone = p; } });
  await activateDone;
  assert.deepEqual([...deleted].sort(), ['fajr-board-v137', 'fajr-board-v138'],
    'activate حذف كاش النسخة الحالية أو ساب أقدم');
  assert.doesNotMatch(serviceWorker, /<=\s*Number\(CACHE/, 'مرشّح أقدم بـ<= يضم الحالي');
  // مراجعة 11:56: صيغ تنوين مركّبة في قائمة الواجهة كـshared/SQL
  for (const form of ['مش حاضرا', 'مشحاضرا', 'متغيبا', 'لم يحضرا', 'لم تحضرا', 'ما حضرا', 'لميحضرا', 'غابتا', 'حضرتا']) {
    assert.ok(appJs.includes(`'${form}':`), `صيغة تنوين غائبة من الواجهة: ${form}`);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 12:26: سياقات وسمات خاملة لا تزور هوية حزمة SW', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sb = { r: null };
  vm.createContext(sb);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<noscript><link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script><\\/noscript>', '168'),
    bundleVersionOk('<style>/*<link rel="stylesheet" href="styles.css?v=168">*/<\\/style><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<xmp><link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script><\\/xmp>', '168'),
    bundleVersionOk('<link rel="stylesheet" media="print" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" disabled href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="alternate stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script type="text/plain" src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<script>var x = "<link href=styles.css?v=168><script src="config.js" defer></script><script src=app.js?v=168>";<\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168" defer><\\/script>', '168'),
  ];`, sb);
  assert.deepEqual([...sb.r], [false, false, false, false, false, false, false, false, true],
    'سياق/سمة خاملة زوّرت هوية الحزمة أو الحقيقية اترفضت');
  for (const form of ['ناقصة', 'لسه جاية', '؟؟']) {
    assert.ok(appJs.includes(`'${form}'`), `صيغة ${form} غائبة من قائمة الواجهة المعروفة`);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 12:56: nomodule/integrity/plaintext لا تزور الحزمة وقِدَم الاستطلاع معلن وحشوة الاسم توأم', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sb = { r: null };
  vm.createContext(sb);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script nomodule src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script integrity="sha384-x" src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" integrity="sha384-x" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<plaintext><link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"><\\/script>', '168'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168" defer><\\/script>', '168'),
  ];`, sb);
  assert.deepEqual([...sb.r], [false, false, false, false, true], 'مرجع خامل جديد زوّر الحزمة أو السليم اترفض');
  // قِدَم الاستطلاع: عدّاد فشل وبانر صريح وعبور منتصف الليل (تدريب 12:56)
  assert.match(appJs, /pollFailures \+= 1/, 'فشل الاستطلاع لا يُعدّ');
  assert.match(appJs, /الاتصال بالخادم واقف — دي آخر نسخة وصلت/, 'بانر القِدَم غائب');
  assert.match(appJs, /todayLocalKey\(\) !== state\.today/, 'عبور منتصف الليل بلا فحص');
  assert.match(appJs, /state\.pollFailures = 0;/, 'النجاح لا يصفّر عدّاد الفشل');
  // حشوات هانغول/برايل في مفتاحي الاسم (مراجعة 12:56)
  for (const src of [appJs, botJs]) assert.ok(src.includes('\\u2800\\u3164\\uFFA0\\u115F\\u1160\\uFFFC'), 'مجموعة حشوات الاسم ناقصة في سطح');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 13:26: خريطة التذكير تطابق الكود وreferrer وعدد فشل الاستطلاع وموجود', () => {
  const mapMd = read('خريطة-البوت-والنموذج-التفاعلي.md');
  const remindersJs = read('worker/src/reminders.js');
  const win = remindersJs.match(/morning:[^}]*?startHour:\s*(\d+),\s*endHour:\s*(\d+)\s*\}[\s\S]*?evening:[^}]*?startHour:\s*(\d+),\s*endHour:\s*(\d+)\s*\}/);
  assert.ok(win, 'REMINDER_WINDOWS غير مقروءة');
  const [, ms, me, es, ee] = win.map(Number);
  assert.ok(mapMd.includes(`${ms}–${me} صباحًا`), 'نافذة الصباح في الخريطة تخالف الكود');
  assert.ok(mapMd.includes(`${es - 12}–${ee - 12} مساءً`), 'نافذة المساء في الخريطة تخالف الكود');
  assert.match(indexHtml, /<meta name="referrer" content="no-referrer">/, 'index بلا no-referrer فيتسرب التوكن في Referer');
  assert.match(appJs, /'\|stale' \+ state\.pollFailures/, 'عدد فشل الاستطلاع خارج توقيع البانر فيتجمد');
  assert.match(appJs, /else renderHeader\(\);/, 'فشل الاستطلاع المتكرر لا يحدّث البانر');
  assert.equal((appJs.match(/const aliasTable =/g) || []).length, 1, 'جدول الأسماء المستعارة يُبنى أكثر من مرة');
  assert.ok(appJs.indexOf('const aliasTable =') < appJs.indexOf('Object.entries(data.records)'), 'جدول الأسماء داخل حلقة الخلايا');
  assert.match(serviceWorker, /fetch\(request, \{ cache: 'reload', signal: hangGuard\.signal \}\)/, 'تحديث cache-first بلا reload');
  for (const form of ['موجود', 'موجودة', 'مش موجود', 'مش موجودة']) {
    assert.ok(appJs.includes(`'${form}'`), `صيغة ${form} غائبة من الواجهة`);
    assert.ok(botJs.includes(`'${form}'`), `صيغة ${form} غائبة من SQL البوت`);
  }
  assert.match(workerIndex, /readinessCache/, 'readiness العامة بلا كاش فيستهلك الغريب حصة D1');
  assert.match(botJs, /cv\.length > 4096/, 'فحص السر المجمّع بلا سقف طول');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 13:56: رابط CSS خامل لا يزوّر الحزمة ونفي موجود بالأسطح v149', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = \(html, version\) => \{[\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk غائبة من sw.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${bundleFn}; this.ok = bundleVersionOk;`, sandbox);
  // مراجعة 13:56: link بلا rel أو type=text/plain لا يُطبَّق stylesheet
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><link href="styles.css?v=168">', '168'), false,
    'link بلا rel زوّر هوية الحزمة');
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" type="text/plain" href="styles.css?v=168">', '168'), false,
    'link بـtype خامل زوّر هوية الحزمة');
  assert.equal(sandbox.ok('<script src="config.js" defer></script><script src="app.js?v=168"></script><link rel="stylesheet" type="text/css" href="styles.css?v=168">', '168'), true,
    'link سليم بـtype=text/css مرفوض');
  // نفي موجود بكل أدواته في الواجهة وقوائم SQL (تدريب+مراجعة 13:56)
  for (const alias of ['موجودا', 'غير موجود', 'غير موجودة', 'مش موجودا', 'ليس حاضر', 'ليست حاضرة']) {
    assert.ok(appJs.includes(`'${alias}'`), `${alias} غائبة من واجهة app.js`);
    assert.ok(botJs.includes(`'${alias}'`), `${alias} غائبة من قوائم SQL`);
  }
  const progress = read('سجل-الشغل/progress.md');
  assert.match(progress, /^آخر تحديث: 2027-01-02 12:26\.$/m, 'ختم progress مش 12:26');
  const lastCheck = progress.trimEnd().split('\n').at(-1);
  for (const part of ['فحص 12:26', 'v183', 'حد أدنى 682', '248 اتفاق + 434 worker',
    'قواعد مهارة 1157–1160']) {
    assert.ok(lastCheck.includes(part), `سطر أحدث فحص ناقص: ${part}`);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 14:26: جمع الحالة بالأسطح وتوأم الأسماء البصري v149', () => {
  for (const alias of ['حاضرون', 'حاضرات', 'موجودين', 'حضروا', 'غائبون', 'غائبات', 'مش موجودين', 'غير حاضرون', 'غابوا']) {
    assert.ok(appJs.includes(`'${alias}'`), `${alias} غائبة من واجهة app.js`);
    assert.ok(botJs.includes(`'${alias}'`), `${alias} غائبة من قوائم SQL`);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 14:56: حزمة SW بـmeta refresh/CSP مانعة مرفوضة v149', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  const refs = '<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"></script>';
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('${refs}', '168'),
    bundleVersionOk('<meta http-equiv="refresh" content="0; url=https://evil.example">${refs}', '168'),
    bundleVersionOk('<meta http-equiv="Content-Security-Policy" content="script-src \\'none\\'">${refs}', '168'),
  ];`, sandbox);
  assert.deepEqual([...sandbox.r], [true, false, false], 'حزمة ميتة/محولّة عدّت هوية SW');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 15:26: meta بكيانات أو CSP بلا self مرفوضة من حزمة SW v149', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  const refs = '<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"></script>';
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('${refs}', '168'),
    bundleVersionOk('<meta http-equiv="ref&#114;esh" content="0;url=https://evil.example">${refs}', '168'),
    bundleVersionOk('<meta http-equiv="Content-Security-Policy" content="script-src https://evil.example">${refs}', '168'),
    bundleVersionOk('<meta http-equiv="Content-Security-Policy" content="style-src \\'none\\'">${refs}', '168'),
  ];`, sandbox);
  assert.deepEqual([...sandbox.r], [true, false, false, false], 'حزمة محوّلة/ميتة بكيانات عدّت هوية SW');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 16:26: صيغ ناقص/لسه جاي الموسّعة تُسقط في الواجهة كالأساسية', () => {
  // مراجعة 16:26: ناقصا/لسه جايين خُزّنتا missing/future فبان اليوم
  // مكتملًا وكسر CAS التسجيل بـexpected مرفوض خادميًا.
  const fn = section(appJs, 'function normalizeBoard(data, demo = false)', 'function applyBoard');
  const sandbox = { result: null };
  vm.createContext(sandbox);
  vm.runInContext(`
    const isValidKey = (k) => /^\\d{4}-\\d{2}-\\d{2}$/.test(k);
    ${fn}
    this.result = normalizeBoard({
      participants: [{ id: 1, name: 'سليم' }, { id: 2, name: 'أحمد' }],
      records: { '2026-12-28': { 1: 'ناقصا', 2: 'لسه جايين' }, '2026-12-29': { 1: 'present' } },
      settings: {}, serverDate: '2026-12-29',
    });
  `, sandbox);
  assert.deepEqual(Object.keys(sandbox.result.records), ['2026-12-29'],
    'صيغة موسّعة اتحفظت سجلًا بدل إسقاطها');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 16:56: meta بـ> مقتبس لا تفوت SW وملفات النسخ مهملة ودارجة الحالة في الواجهة v149', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sandbox = { r: null };
  vm.createContext(sandbox);
  const refs = '<link rel="stylesheet" href="styles.css?v=168"><script src="config.js" defer></script><script src="app.js?v=168"></script>';
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('${refs}', '168'),
    bundleVersionOk('<meta content="a>b" http-equiv="refresh">${refs}', '168'),
    bundleVersionOk('<meta content=\\'a>b\\' http-equiv="Content-Security-Policy">${refs}', '168'),
  ];`, sandbox);
  assert.deepEqual([...sandbox.r], [true, false, false], 'meta بـ> مقتبس فاتت فحص حزمة SW');
  const gitignore = read('.gitignore');
  for (const pat of ['*.sqlite', '*.db', '*.dump', '*backup*.sql', '*.log']) {
    assert.ok(gitignore.split('\n').includes(pat), `نمط إهمال النسخ غائب: ${pat}`);
  }
  const fn = section(appJs, 'function normalizeBoard(data, demo = false)', 'function applyBoard');
  const sb2 = { result: null };
  vm.createContext(sb2);
  vm.runInContext(`
    const isValidKey = (k) => /^\\d{4}-\\d{2}-\\d{2}$/.test(k);
    ${fn}
    this.result = normalizeBoard({
      participants: [{ id: 1, name: 'سليم' }, { id: 2, name: 'أحمد' }],
      records: { '2026-12-28': { 1: 'جه', 2: 'لسه مجاتش' }, '2026-12-29': { 1: 'حاضره', 2: 'غائبه' }, '2026-12-30': { 1: 'ناقصه' } },
      settings: {}, serverDate: '2026-12-30',
    });
  `, sb2);
  assert.equal(sb2.result.records['2026-12-28'][1], 'present', 'جه سقطت في الواجهة');
  assert.equal(sb2.result.records['2026-12-28'][2], 'absent', 'لسه مجاتش سقطت في الواجهة');
  assert.equal(sb2.result.records['2026-12-29'][1], 'present', 'حاضره سقطت في الواجهة');
  assert.equal(sb2.result.records['2026-12-29'][2], 'absent', 'غائبه سقطت في الواجهة');
  assert.equal(sb2.result.records['2026-12-30'], undefined, 'ناقصه اتحفظت سجلًا في الواجهة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 17:26: أزرار التسجيل باسم المشارك والمختار aria-current', () => {
  const appJs = read('app.js');
  assert.match(appJs, /aria-label', 'حاضر ✓ — ' \+ p\.name/, 'زر حاضر بلا اسم مشارك لقارئ الشاشة');
  assert.match(appJs, /aria-label', 'غائب # — ' \+ p\.name/, 'زر غائب بلا اسم مشارك لقارئ الشاشة');
  assert.match(appJs, /aria-label', 'مسح — ' \+ p\.name/, 'زر مسح بلا اسم مشارك لقارئ الشاشة');
  assert.match(appJs, /setAttribute\('aria-current', 'date'\)/, 'اليوم المختار بلا حالة برمجية');
});

test('حارس الخطة 17:56: سقفا الجسم مثبّتان وحالات إبهام/بوليان بالأسطح واسم حقل التوكن', () => {
  const workerIndex = read('worker/src/index.js');
  assert.match(workerIndex, /WEBHOOK_BODY_MAX_BYTES = 256 \* 1024/, 'سقف جسم الويبهوك غير مثبّت: رفعه 16 ضعفًا تسرب أخضر (طفرة 17:56)');
  assert.match(workerIndex, /RECORD_BODY_MAX_BYTES = 64 \* 1024/, 'سقف جسم التسجيل غير مثبّت');
  const appJs = read('app.js'); const botJs = read('worker/src/bot.js');
  for (const alias of ['👍', '👎', '🟡', '🟨']) {
    assert.ok(appJs.includes(alias), alias + ' غائبة من واجهة app.js');
  }
  for (const alias of ['yes', 'true', 'no', 'false']) {
    assert.ok(botJs.includes("'" + alias + "'"), alias + ' غائبة من قوائم SQL');
  }
  const indexHtml = read('index.html');
  assert.ok(indexHtml.includes('aria-label="توكن المشرف"'), 'اسم حقل التوكن الميسّر يتلوث بنص زر الإظهار');
  const gitignore = read('.gitignore').split('\n');
  for (const pat of ['*.har', 'id_ed25519*', 'id_ecdsa*']) {
    assert.ok(gitignore.includes(pat), 'نمط إهمال غائب: ' + pat);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
});


test('حارس الخطة 18:26: مرادفات بالأسطح وaria الجدول وحارس تنفيذ تلقائي محمول v161', () => {
  for (const alias of ['متواجد', 'مش غايب', 'غير غائب', 'ما حضرش الفجر', 'مو حاضر']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من واجهة app.js');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من قوائم SQL');
  }
  assert.match(appJs, /th\.scope = 'col'/, 'رؤوس أعمدة الجدول بلا scope');
  assert.match(appJs, /aria-label', n === null \? 'حاضر' : 'حاضر، سلسلة '/, 'خلية حاضر رقم مجرد لقارئ الشاشة');
  // بحث 18:26 رسمي: ملفات تنفيذ تلقائي محمولة في الريبو تنفذ على جهاز
  // المالك عند فتح المجلد/التثبيت بره CI — ظهورها قرار مالك صريح لا إضافة صامتة.
  const forbidden = ['.vscode/tasks.json', '.vscode/mcp.json', '.mcp.json', '.devcontainer.json', '.devcontainer/devcontainer.json', '.envrc', '.gitmodules'];
  for (const f of forbidden) {
    assert.equal(existsSync(new URL(f, root)), false, 'ملف تنفيذ تلقائي محمول ظهر بلا قرار: ' + f);
  }
  const lifecycle = ['preinstall', 'install', 'postinstall', 'preuninstall', 'postuninstall', 'prepublish', 'prepublishOnly', 'prepare', 'prepack', 'postpack'];
  for (const pkg of [workerPackage]) {
    for (const name of lifecycle) {
      assert.equal(pkg.scripts?.[name], undefined, 'سكربت دورة حياة npm ظهر بلا قرار: ' + name);
    }
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 18:56: عائلة نفي الغياب والغياب السببي بالأسطح وسر استعلام عارٍ v161', () => {
  for (const alias of ['غير غايب', 'مش متغيب', 'ما غابتش', 'متواجدون', 'حاضر الفجر', 'مش متواجد', 'غير متواجدة', 'غائب الفجر', 'فاته الفجر', 'نام عن الفجر', 'راحت عليه']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من واجهة app.js');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من قوائم SQL');
  }
  assert.match(botJs, /uuOf/, 'uuencode/xxencode غائبتان من حجب الأسرار');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 19:26: عائلات متواجد/الفجر بالأسطح وشاهد تجريبي بعمر وزر قديم بلا متوقعة v161', () => {
  for (const alias of ['متواجده', 'متواجدات', 'حضرت الفجر', 'ليس غائب', 'لم يغب', 'غير متواجد', 'فاتها الفجر', 'نامت عن الفجر', 'غائبة الفجر', 'فاتهم الفجر']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من واجهة app.js');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من قوائم SQL');
  }
  assert.match(appJs, /demoTombstones: new Map\(\)/, 'شاهد المسح التجريبي بلا وقت');
  assert.match(appJs, /Number\(stored\.savedAt\) > tombAt/, 'كتابة أحدث لا تكسب شاهد مسح بائتًا');
  assert.match(appJs, /savedAt: Date\.now\(\)/, 'حفظ التجريبي بلا عمر كتابة');
  assert.match(botJs, /expectedArg === undefined && currentNorm !== null/, 'زر قديم بلا متوقعة يدهس قيمة قائمة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 19:56: عائلات مثنى/جمع مؤنث بالأسطح وحارس عمر /today v161', () => {
  for (const alias of ['متواجدتان', 'حضرن الفجر', 'لم تغب', 'مش متواجدون', 'فاتهن الفجر', 'نامن عن الفجر', 'مش حاضر الفجر']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من واجهة app.js');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من قوائم SQL');
  }
  assert.match(botJs, /أمر \/today ده قديم التوقيت/, 'حارس عمر /today غائب');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 20:56: نافذة الجدول تنتهي عند الأحدث وSETUP بلا سر في argv وnosniff v161', () => {
  // مراجعة 20:56: القصّ من الأول أخفى النهاردة نفسه بعد 2000 يوم؛
  // النافذة تنتهي عند end وبناء السلاسل يمشي من البداية المعروفة.
  assert.match(appJs, /addDays\(end, -1999\) > state\.today \? state\.today : addDays\(end, -1999\)/,
    'نافذة الجدول لا تنتهي عند آخر يوم');
  assert.match(appJs, /buildStreakCells\(displayStart, end\)/, 'سلاسل النافذة الجديدة لا تُبنى');
  assert.match(appJs, /for \(let date = displayStart; date <= end && rows < 2000;/,
    'حلقة الجدول لا تبدأ من النافذة الجديدة');
  // مراجعة 20:56: سر webhook في أمر curl بـSETUP يبقى في سجل الشل وargv.
  assert.match(setupMd, /read -rsp/, 'SETUP لا يقرأ الأسرار صامتًا');
  assert.match(setupMd, /curl -s -K -/, 'SETUP لا يمرر إعداد curl من stdin');
  assert.doesNotMatch(setupMd, /-d "secret_token=/, 'سر webhook رجع لargv في SETUP');
  // طفرة 20:56 تسرّبت: update_id صفر في بوابة الويبهوك؛ وnosniff غائبة.
  assert.match(workerIndex, /update\.update_id <= 0/, 'بوابة update_id الصفري ضعفت');
  assert.match(workerIndex, /'x-content-type-options': 'nosniff'/, 'nosniff غائبة من ردود worker');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 21:26: لون 404 وTTL readiness ومرادفات الأسطح وتأكيد بتاريخ v161', () => {
  // مراجعة 21:26: theme-color في 404 انحرف عن اللوحة والمانيفست أخضر.
  const themeOf = (src) => src.match(/name="theme-color" content="([^"]+)"/)?.[1];
  assert.equal(themeOf(read('404.html')), themeOf(indexHtml), 'لون سمة 404 مختلف عن اللوحة');
  assert.ok(read('manifest.webmanifest').includes(themeOf(indexHtml)), 'لون المانيفست مختلف عن اللوحة');
  // طفرة 21:26 تسرّبت: TTL كاش readiness الأخضر 60s إلى ساعة عدّى أخضر.
  assert.match(workerIndex, /ready \? 60000 : 10000/, 'TTL كاش readiness غير مثبّت');
  // مراجعة 21:26: مرادفات حالة جديدة بالأسطح الثلاثة معًا.
  for (const alias of ['صلى جماعة', 'حضر الصلاة', 'مصلية', 'ما قامش', 'تأخر عن الفجر']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من واجهة app.js');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من قوائم SQL');
  }
  // تدريب 21:26: تأكيد تسجيل يوم غير النهاردة يسمّي التاريخ.
  assert.match(botJs, /اتسجل ✅ ليوم/, 'تأكيد التسجيل لا يسمّي تاريخ يوم غير النهاردة');
  assert.match(botJs, /auto-delete-warned/, 'تحذير الحذف التلقائي غائب');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 22:56: الحارس يحرس نفسه وجرد الملفات كامل وسقف حلقة السلاسل v161', () => {
  // طفرة M6: حذف بديل ok(true) من regex التافه تسرّب أخضر — عيّنات
  // مبنية بالتجميع حتى لا يصطاد الحارسُ نفسه، وكل عيّنة لازم تطابق.
  const trivialDef = read('test/agreement.test.mjs').match(/const trivial = new RegExp\('assert' \+ '([^']+)'\)/);
  assert.ok(trivialDef, 'تعريف حارس التأكيدات التافهة غائب');
  const trivial = new RegExp('assert' + trivialDef[1].split('\\\\').join('\\'));
  for (const sample of ['assert' + '.ok(true)', 'assert' + '.equal(true, true)', 'assert' + '.notEqual(x, undefined)']) {
    assert.match(sample, trivial, 'عيّنة تافهة لا يراها الحارس: ' + sample);
  }
  const trivialLiteral = new RegExp('assert' + '\\.(?:equal|strictEqual|deepEqual)\\(\\s*(\\d+|\'[^\']*\'|"[^"]*")\\s*,\\s*\\1\\s*\\)');
  assert.match('assert' + '.equal(1, 1)', trivialLiteral, 'عيّنة حرفية لا يراها الحارس');
  // مراجعة 22:56: ملفات.md يدّعي الكل وناقص CodeQL وملفات اختبار
  const filesIndex = read('سجل-الشغل/ملفات.md');
  for (const f of ['.github/workflows/codeql.yml', '.github/codeql/codeql-config.yml', '.gitattributes', '.gitignore',
    'worker/test/handlers.test.mjs', 'worker/test/reminders.test.mjs', 'worker/test/streaks.test.mjs', 'ملفات.md']) {
    assert.ok(filesIndex.includes(f), 'جرد الملفات ناقص: ' + f);
  }
  // مراجعة 22:56: سجل 9999-12-31 جمّد حلقة السلاسل معجميًا
  assert.match(appJs, /effEnd = end > state\.today \? state\.today : end/, 'سقف نهاية حلقة السلاسل غائب');
  assert.match(appJs, /guard < 40000/, 'سقف تكرار حلقة السلاسل غائب');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 23:26: ref نشر وربط TZ وخطوات CodeQL ومفاتيح wrangler المقتبسة v168', () => {
  // ref: في checkout النشر/test-tz يستبدل الكود المختبر صامتًا (مراجعة 23:26)
  assert.doesNotMatch(pagesWorkflow, /^\s+ref:/m, 'ref: في checkout يستبدل نسخة النشر');
  // ربط TZ بالمصفوفة: قيمة ثابتة تجعل خطوة الفحص تقارن نفسها بنفسها
  assert.match(pagesWorkflow, /TZ: \$\{\{ matrix\.tz \}\}/, 'ربط TZ بالمصفوفة غير مثبّت');
  // CodeQL: حذف analyze أو تثبيت لغة أو تعطيل استعلامات يمر صامتًا
  const codeql = read('.github/workflows/codeql.yml');
  const uses = [...codeql.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(uses, ['actions/checkout@v4', 'github/codeql-action/init@v4', 'github/codeql-action/analyze@v4'],
    'جرد خطوات CodeQL اتغير: ' + uses.join(','));
  assert.match(codeql, /languages: \$\{\{ matrix\.language \}\}/, 'لغة CodeQL غير مربوطة بالمصفوفة');
  const codeqlConfig = read('.github/codeql/codeql-config.yml');
  const configKeys = [...codeqlConfig.matchAll(/^([a-z-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(configKeys, ['paths-ignore'], 'مفاتيح إعداد CodeQL زائدة: ' + configKeys.join(','));
  // wrangler: مفتاح مقتبس أو traces داخل قسم يفلت الجرود النصية
  const wrangler = read('worker/wrangler.toml');
  assert.doesNotMatch(wrangler, /^\s*["'][^"'\n]+["']\s*=/m, 'مفتاح wrangler مقتبس يفلت الجرد');
  assert.doesNotMatch(wrangler, /^\s*\[observability\.traces\]/m, 'traces مفعّلة بلا قرار كناري');
  assert.doesNotMatch(wrangler, /^\s*routes\s*=/m, 'routes في wrangler بلا جرد');
  // رسالة جزئي تسمي الفاشلين وتنظيف vis بنفس صيغ الجلب (مراجعة 23:26)
  assert.match(appJs, /كمّل الباقي \(\$\{genericError\.message\}\)/, 'رسالة الجزئي بلا أسماء الفاشلين');
  assert.match(botJs, /replace\(replace\(replace\(lower\(trim\(k,/, 'تنظيف vis أضيق من جلب التشخيص');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 23:56: النهارده والموقّع والفارسية بالأسطح وخانة رقم ومفتاح إعدادات v168', async () => {
  const { normalizeStatus, STATUS } = await import('../shared/streaks.js');
  const appJs = read('app.js'); const botJs = read('worker/src/bot.js');
  const remindersJs = read('worker/src/reminders.js'); const schema = read('worker/schema.sql');
  for (const src of [appJs, botJs]) assert.ok(src.includes('النهارده'), 'حشو النهارده غائب من سطح');
  assert.ok(botJs.includes("GLOB '-[0-9]'"), 'حارس موقّع SQL غائب');
  assert.ok(remindersJs.includes("'رقم'"), 'كلمة رقم الوسيطة في الخانة غير محذوفة');
  assert.ok(remindersJs.includes("replace(?, '-', '')"), 'جلب مضغوط عربي الأرقام غائب من logFetch');
  assert.ok(schema.includes('key   TEXT NOT NULL PRIMARY KEY'), 'مفتاح إعدادات يقبل NULL');
  assert.equal(normalizeStatus('غايب النهارده'), STATUS.ABSENT, 'غايب النهارده سقطت مجهولة');
  assert.equal(normalizeStatus('-1'), null, '-1 انقلبت حاضرًا');
  assert.equal(normalizeStatus('۱'), STATUS.PRESENT, '۱ فارسية مجهولة');
  assert.equal(normalizeStatus('۰'), STATUS.ABSENT, '۰ فارسية مجهولة');
});

test('حارس الخطة 00:56: دوال تاريخ الواجهة النقية منفذة وضمير متكلم بالأسطح v168', async () => {
  // طفرة addDays+1 تسرّبت خضراء لأن الدوال النقية لم تُنفَّذ كما هي
  // (طفرات 00:56): استخراجها من app.js وتنفيذها في vm.
  const sectionStart = appJs.indexOf('const pad2');
  const sectionEnd = appJs.indexOf('function todayLocalKey');
  assert.ok(sectionStart !== -1 && sectionEnd > sectionStart, 'قسم دوال التاريخ غائب');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(appJs.slice(sectionStart, sectionEnd) +
    "; this.r = [addDays('2026-12-22', 0), addDays('2026-12-31', 1), addDays('2027-01-01', -1), addDays('2028-02-28', 1), addDays(addDays('2027-03-15', 1), -1), isValidKey('2026-02-30'), isValidKey('2028-02-29')];",
    sandbox);
  assert.deepEqual([...sandbox.r], ['2026-12-22', '2027-01-01', '2026-12-31', '2028-02-29', '2027-03-15', false, true],
    'دوال تاريخ الواجهة مزحوفة');
  for (const src of [appJs, botJs]) assert.ok(src.includes("'أنا '") || src.includes("'أنا ', 'انا '"), 'حشو ضمير متكلم غائب من سطح');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 01:26: كيان SW خارج النطاق وadminx وقيم إظهار طبيعية', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  const sb = { r: null }; vm.createContext(sb);
  vm.runInContext(bundleFn + "; this.r = bundleVersionOk('<meta name=\"x\" content=\"&#x110000;\"><link rel=\"stylesheet\" href=\"styles.css?v=168\"><script src=\"config.js\" defer></script><script src=\"app.js?v=168\"></script>', '168');", sb);
  assert.equal(sb.r, true, 'كيان خارج النطاق رمى أو رفض حزمة سليمة');
  assert.match(appJs, /\[\^#&;=\]\*admin/, 'اسم بارامتر قريب من admin يفلت من التنظيف');
  assert.match(appJs, /includes\('admin'\)/, 'حذف مفاتيح admin القريبة غائب');
  assert.match(botJs, /'yes', 'on', 'نعم'/, 'قيم إظهار طبيعية تُرفض');
  for (const src of [appJs, botJs]) assert.ok(src.includes("'كنت '"), 'حشو كنت غائب من سطح');
});

test('حارس الخطة 01:56: عائلة نام/فعلا/فاصلة بالأسطح الثلاثة وطبقات SQL بعمق JS v168', async () => {
  const { normalizeStatus, STATUS } = await import('../shared/streaks.js');
  for (const src of [appJs, botJs]) {
    assert.ok(src.includes("'فعلا '"), 'حشو فعلا غائب من سطح');
    assert.ok(src.includes("'لسه محضرش'"), 'لسه محضرش غائبة من سطح');
    assert.ok(src.includes("'نام'"), 'نام غائبة من سطح');
  }
  assert.match(botJs, /layer < 9/, 'طبقات تجريد SQL أقصر من عمق JS');
  assert.match(botJs, /\[2, 3, 4, 5, 6, 7\]/, 'خطوات سر مُداخل ناقصة 6/7');
  assert.equal(normalizeStatus('نام عن صلاة الفجر'), STATUS.ABSENT, 'نام عن صلاة الفجر سقطت');
  assert.equal(normalizeStatus('غائب، أكيد'), STATUS.ABSENT, 'فاصلة داخلية كسرت الحالة');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 02:26: ماجاش ولواحق توكيد ومربعة سالبة بالأسطح v168', async () => {
  for (const src of [appJs, botJs]) {
    assert.ok(src.includes("'ماجاش'"), 'ماجاش غائبة من سطح');
    assert.ok(src.includes("' خالص'"), 'لاحقة خالص غائبة من سطح');
    assert.ok(src.includes("' متأخر'"), 'لاحقة متأخر غائبة من سطح');
  }
  assert.match(botJs, /1F170/, 'طي المربعة السالبة غائب من bot.js');
  assert.match(botJs, /blockSwap/, 'تبديل الكتل غائب من bot.js');
  assert.match(botJs, /rot94/, 'إزاحة ASCII الكاملة غائبة من bot.js');
  const { normalizeStatus, STATUS } = await import('../shared/streaks.js');
  assert.equal(normalizeStatus('هو هو هو هو هو غائب اليوم اليوم اليوم اليوم اليوم'), STATUS.ABSENT, 'خلط حشو×لاحقة سقط في JS');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});
test('حارس الخطة 02:56: صلينا ومتكلم مفرد والحمد لله بالأسطح v168', async () => {
  for (const src of [appJs, botJs]) {
    assert.ok(src.includes("'صلينا'"), 'صلينا غائبة من سطح');
    assert.ok(src.includes("'صليت'"), 'صليت غائبة من سطح');
    assert.ok(src.includes("'فاتني'"), 'فاتني غائبة من سطح');
    assert.ok(src.includes("' الحمد لله'"), 'لاحقة الحمد لله غائبة من سطح');
  }
  const { normalizeStatus, STATUS } = await import('../shared/streaks.js');
  assert.equal(normalizeStatus('صلينا'), STATUS.PRESENT, 'صلينا وحدها سقطت في JS');
  assert.equal(normalizeStatus('صليت الحمد لله'), STATUS.PRESENT, 'صليت الحمد لله سقطت');
  assert.equal(normalizeStatus('فاتني'), STATUS.ABSENT, 'فاتني سقطت');
  assert.equal(normalizeStatus('نمت'), STATUS.ABSENT, 'نمت سقطت');
  assert.equal(normalizeStatus('الحمد لله'), null, 'الحمد لله وحدها صارت حالة');
  assert.equal(normalizeStatus('صليت؟'), null, 'شك صليت صار يقينًا');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});
test('حارس الخطة 03:26: تصريف مجاور والحمد لله بادئة ومهلات SW بمواضعها v183', async () => {
  for (const src of [appJs, botJs]) {
    assert.ok(src.includes("'قمنا'"), 'قمنا غائبة من سطح');
    assert.ok(src.includes("'ما صليناش'"), 'ما صليناش غائبة من سطح');
    assert.ok(src.includes("'الحمد لله '"), 'حشو الحمد لله البادئ غائب من سطح');
    assert.ok(src.includes("' بفضل الله'"), 'لاحقة بفضل الله غائبة من سطح');
  }
  const { normalizeStatus, STATUS } = await import('../shared/streaks.js');
  assert.equal(normalizeStatus('قمنا'), STATUS.PRESENT, 'قمنا سقطت في JS');
  assert.equal(normalizeStatus('ما صليناش'), STATUS.ABSENT, 'ما صليناش سقطت في JS');
  assert.equal(normalizeStatus('الحمد لله صلينا'), STATUS.PRESENT, 'الحمد لله بادئة سقطت');
  assert.equal(normalizeStatus('صلينا الحمدلله'), STATUS.PRESENT, 'الحمدلله ملزوقة سقطت');
  assert.equal(normalizeStatus('الحمد لله'), null, 'الحمد لله وحدها صارت حالة');
  // طفرة 03:26 تسرّبت: رفع مهلة فرع الكاش القديم 12000→120000 عدّى
  // لأن regex القيمة طابق نسخة أخرى؛ العدد والمواضع الثلاثة مثبّتة.
  assert.equal((serviceWorker.match(/hangGuard\.abort\(\), 12000/g) ?? []).length, 2,
    'مهلتا hangGuard في SW مش اتنين بـ12000');
  assert.match(serviceWorker, /const hangTimer = hangGuard \? setTimeout\(\(\) => hangGuard\.abort\(\), 12000\) : null;/,
    'مهلة فرع الكاش القديم بلا نسخة دقيقة اتغيرت');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});
test('حارس الخطة 03:56: SW يبقي الشبكة ومفتاح كاش معروف وreadiness بأصلها وشاهد مطوي وطباعة مفتوحة v183', () => {
  assert.match(serviceWorker, /event\.waitUntil\?\.\(network\.catch\(\(\) => \{\}\)\); \} catch/, 'الفرع الرئيسي لا يبقي الشبكة حية بعد فوز الكاش');
  assert.ok(!serviceWorker.includes('cache.put(request, copy)'), 'مفتاح كاش بquery عشوائي باقٍ');
  assert.match(workerIndex, /String\(env\.API_BASE \?\? ''\)\]\.join/, 'مفتاح readiness بلا أصل الطلب');
  assert.match(schemaSql, /lower\(trim\(key, char\(9,10/, 'شاهد البذرة حساس لحالة/بياض المفتاح');
  assert.match(stylesCss, /\.table-wrap \{ overflow: visible; \}/, 'طباعة الجدول تُقص أفقيًا');
  assert.ok(!botJs.includes('sendChecklist') && !botJs.includes('editMessageChecklist'), 'قائمة مهام Telegram دخلت بلا قرار حساب أعمال');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 04:26: قيم مثال وبيانات اعتماد CI وطباعة وgitignore v183', () => {
  // مراجعة 04:26: قيم config.example الحرفية عدّت بوابة النشر خضراء،
  // وcheckout بلا persist-credentials احتفظ بتوكن git في وظيفة النشر،
  // وحوار المشرف كان يطبع، وتصدير D1 باسم عادي قابل للدفع بالغلط.
  assert.match(pagesWorkflow, /example\/i\.test\(u\.hostname\)/, 'رفض apiBase المثال غائب من بوابة النشر');
  assert.match(pagesWorkflow, /PUT_\|PLACEHOLDER/, 'رفض توكن placeholder غائب من بوابة النشر');
  assert.equal((pagesWorkflow.match(/persist-credentials: false/g) ?? []).length, 3,
    'persist-credentials مش على كل checkout في pages.yml');
  const print = stylesCss.slice(stylesCss.indexOf('@media print'));
  assert.match(print, /dialog, \.mode-banner \{ display: none !important; \}/, 'حوار/بانر يطبع');
  assert.match(print, /td\.cell \{ min-width: 0; \}/, 'min-width الخلية يقص أعمدة الطباعة');
  const ignore = read('.gitignore');
  for (const pat of ['*.sql', '!worker/schema.sql', 'secrets.*', 'secret.*', 'token.*', '*.ppk', '*.kdbx']) {
    assert.ok(ignore.split('\n').includes(pat), 'gitignore ناقص: ' + pat);
  }
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 04:56: حدود قصّ وثيم وmanifest وسر webhook v183', () => {
  assert.match(appJs, /\.slice\(0, 10\)\.map\(\(d\) => \(\{ id: d\.id/, 'حد تشخيصات المعزولين مش 10');
  assert.match(serviceWorker, /text\.slice\(0, 64\)/, 'نافذة علامة الواجهة مش 64');
  assert.match(appJs, /themeBtn\.setAttribute\('aria-pressed', String\(dark\)\)/, 'زر الثيم بلا حالة لقارئ الشاشة');
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.background_color, '#14161a');
  assert.equal(manifest.theme_color, '#14161a');
  assert.match(setupMd, /data-urlencode = "secret_token=/, 'سر webhook بلا ترميز URL في SETUP');
  assert.doesNotMatch(read('worker/wrangler.toml'), /secret_token=/, 'سر webhook في رابط تعليق wrangler');
  assert.match(appJs, /fajr-ui v183/);
  assert.match(serviceWorker, /fajr-board-v183/);
});

test('حارس الخطة 05:26: ال+حشو وحزمة أجنبية ومهلة جسم SW وسنة صفر ونص توكن صادق v183', async () => {
  const { normalizeStatus } = await import('../shared/streaks.js');
  for (const [input, want] of [['الاليوم غائب', 'absent'], ['الكان غائب', 'absent'], ['الالنهارده حاضر', 'present'], ['الالغائب', 'absent']]) {
    assert.equal(normalizeStatus(input), want, `ال+حشو اختلف JS عن SQL: ${input}`);
  }
  assert.match(appJs, /rest\.slice\(2\)\.startsWith\('ال'\)/, 'ال+حشو غائبة من واجهة app.js');
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sb = { r: null };
  vm.createContext(sb);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<script src="config.js" defer></script><script src="app.js?v=183"/><link rel="stylesheet" href="styles.css?v=183">', '183'),
    bundleVersionOk('<svg><script src="config.js" defer></script><script src="app.js?v=183"></script></svg><link rel="stylesheet" href="styles.css?v=183">', '183'),
    bundleVersionOk('<math><link rel="stylesheet" href="styles.css?v=183"></math><script src="config.js" defer></script><script src="app.js?v=183"></script>', '183'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script>', '183'),
  ];`, sb);
  assert.deepEqual([...sb.r], [false, false, false, true], 'حزمة بسياق أجنبي/ذاتي الإغلاق اتقبلت هوية سليمة');
  assert.match(serviceWorker, /exactCached \? 3500 : 12000/, 'مهلة جسم SW للكاش الدقيق مش مثبّتة بموضعها (طفرة 05:26 تسربت)');
  assert.match(appJs, /key\.startsWith\('0000-'\)/, 'سنة صفر صالحة في الواجهة ومرفوضة في الخادم');
  assert.match(indexHtml, /مع جلب اللوحة لتشخيص صحته ومع طلبات التسجيل/, 'نص حوار المشرف يناقض إرسال التوكن مع جلب اللوحة');
  assert.match(pagesWorkflow, /\/\^\\\/\+\$\/\.test\(u\.pathname\)/, 'محلّل config في CI أضيق من الواجهة في شرطات apiBase');
  assert.match(botJs, /rows\.length && rows\.every/, 'متأخر الكل حاضر يقرأ أول صف خلية بس');
  assert.match(botJs, /const rawBoard = String\(env\.BOARD_URL \?\? ''\)\.trim\(\)/, 'BOARD_URL بلا قص بياض طرفي');
  assert.match(read('worker/src/reminders.js'), /hasBoard \? 'سجّلهم من الزراير تحت أو من اللوحة\.'/, 'نص التذكير يوعد بلوحة بلا زر');
});

test('حارس الخطة 05:56: إبرة حجب وبذرة قديمة وترحيلات SQL ظاهرة v183', () => {
  assert.match(botJs, /punctSquash\(v\)\.length >= 8/, 'إبرة punctSquash بلا حد أدنى تحجب كل الأسماء بسر منخفض التنوع');
  assert.match(botJs, /punctSquash\(b\)\.length >= 8/, 'إبرة مشتقة مجردة بلا حد أدنى');
  assert.match(appJs, /state\.demoSeedDay >= addDays\(state\.today, -3660\)/, 'بذرة تجريبي عبثية القدم تجمّد أرقام السلاسل');
  const ignore = read('.gitignore');
  assert.ok(ignore.split('\n').includes('!worker/migrations/*.sql'), 'ترحيلات D1 المستقبلية مخفية بنمط *.sql العام');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 06:26: نافذة جدول لا تتجاوز النهاردة وأرضية تجريبي وسقف معرّف 52 بت v183', () => {
  assert.match(appJs, /addDays\(end, -1999\) > state\.today \? state\.today : addDays\(end, -1999\)/,
    'سجل مستقبلي بعيد يزيح نافذة الجدول ويخفي النهاردة');
  assert.match(appJs, /سجل مستقبلي بعيد — الجدول يعرض 2000 صف من النهاردة/,
    'قصّ السجل البعيد بلا إعلان في سطر المدى');
  assert.match(appJs, /const demoFloor = addDays\(state\.today, -3660\);/,
    'احتياط تجريبي بلا بذرة يمشي آلاف السنين كل رسم');
  assert.match(botJs, /4503599627370495/, 'سقف معرّف Telegram 52 بت غائب من البوت');
  assert.match(read('worker/src/reminders.js'), /4503599627370495/, 'سقف المعرّف غائب من التذكير');
  assert.match(read('worker/src/index.js'), /4503599627370495/, 'سقف المعرّف غائب من readiness');
  assert.match(appJs, /fajr-ui v183/, 'نسخة واجهة app.js مش v183');
  assert.match(serviceWorker, /fajr-board-v183/, 'نسخة كاش SW مش v183');
});

test('حارس الخطة 07:26: هوية حزمة config ومنسّق تاريخ مخزّن وتحقق مشرف فوري v183', () => {
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk مش موجودة');
  const sb = { r: null };
  vm.createContext(sb);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183" defer></script>', '183'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="app.js?v=183" defer></script>', '183'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="app.js?v=183" defer></script><script src="config.js" async></script>', '183'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183"></script><script src="app.js?v=183"></script>', '183'),
  ];`, sb);
  assert.deepEqual([...sb.r], [true, false, false, false], 'حزمة بلا config/بترتيب غلط/مكررة اتقبلت هوية سليمة');
  assert.match(appJs, /const dateFormatters = \{/, 'منسّق التاريخ يُنشأ لكل صف');
  assert.match(appJs, /if \(state\.mode !== 'demo'\) void refresh\(\);/, 'دخول المشرف بلا تحقق فوري من الخادم');
  assert.match(appJs, /fajr-ui v183/);
  assert.match(serviceWorker, /fajr-board-v183/);
});

test('حارس الخطة 07:56: ال لا تدمر حشوًا وasync مرفوض وطيّات أسماء الويب وأرضية مرآة CI v183', () => {
  // مراجعة 07:56 منفذة: «هو اليوم غائب» علقت CAS لأن تجريد ال في SQL
  // دمّر الحشو البادئ بها؛ الحارس في طبقة ال نفسها لا تعداد تركيبات.
  assert.match(botJs, /NOT LIKE 'اليوم %'/, 'تجريد ال يدمر حشو اليوم في SQL');
  assert.match(botJs, /NOT LIKE 'الحمد لله %'/, 'تجريد ال يدمر حشو الحمد لله في SQL');
  const bundleFn = serviceWorker.match(/const bundleVersionOk = [\s\S]*?\n\};/)?.[0];
  assert.ok(bundleFn, 'bundleVersionOk غائبة');
  const sb = { r: null };
  vm.createContext(sb);
  vm.runInContext(`${bundleFn}; this.r = [
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183" async></script>', '183'),
    bundleVersionOk('<link rel="stylesheet" href="styles.css?v=183"><script src="config.js" defer></script><script src="app.js?v=183" defer></script>', '183'),
  ];`, sb);
  assert.deepEqual([...sb.r], [false, true], 'app.js async عدّى هوية حزمة فيعلق التحميل');
  assert.match(appJs, /replace\(\/vv\/g, 'w'\)\.replace\(\/cl\/g, 'd'\)/, 'طيّات vv/cl لم تصل مفتاح أسماء الويب');
  assert.match(appJs, /replace\(\/5\/g, 's'\)/, 'طيّ 5/S لم يصل مفتاح أسماء الويب');
  assert.match(pagesWorkflow, /FAJR_MIN_RULES: "1160"/, 'أرضية مرآة القواعد بلا نظير CI');
  assert.match(appJs, /fajr-ui v183/);
  assert.match(serviceWorker, /fajr-board-v183/);
});

test('حارس الخطة 08:56: نطاق SW ويتيم اليوم على كل الأسطح v183', () => {
  // مراجعة 08:56: أصل مشروع شقيق كُتب فوق مفتاح أيقونة اللوحة باللاحقة.
  assert.match(serviceWorker, /if \(!pathname\.startsWith\(scopePath\)\) return;/,
    'SW يقبل أصولًا خارج نطاق التسجيل فوق مفاتيحه القانونية');
  // مراجعة 08:56: اكتمال فوق يتيم اليوم في شاشة تسجيل البوت وشارة الويب.
  assert.match(botJs, /const orphanToday = orphanRecordDates\?\.\[date\]/,
    'شاشة تسجيل البوت تعلن اكتمالًا فوق يتيم نفس اليوم');
  assert.match(read('worker/src/index.js'), /orphanRecordDates: orphanRecordDates \?\? \{\}/,
    'حمولة API بلا تواريخ يتيم فالويب أعمى عنها');
  assert.match(appJs, /!\(state\.orphanRecordDates\?\.\[date\] \?\? 0\)/,
    'شارة الويب تعلن مكتملًا فوق يتيم اليوم');
  assert.match(appJs, /state\.orphanRecordDates\?\.\[date\] \?\? 0\) > 0/,
    'بحث الناقص يتخطى يوم اليتيم');
  const progress = read('سجل-الشغل/progress.md');
  for (const part of ['فحص 09:26', 'v183', 'حد أدنى 667', '245 اتفاق + 422 worker',
    'قواعد مهارة 1125–1130']) {
    assert.ok(progress.includes(part), `سطر ملخص 08:56 ناقص: ${part}`);
  }
  assert.match(appJs, /fajr-ui v183/);
  assert.match(serviceWorker, /fajr-board-v183/);
});

test('حارس الخطة 09:26: شارة غائب # وكاش أيقونة ?v= ولون بشرة الويب وإغلاق لواحق alias v183', () => {
  // طفرة 09:26 تسربت: شارة الصف «غائب ✓» عدّت كل الاختبارات.
  assert.match(appJs, /badge\('absent', 'غائب #'\)/, 'شارة الغائب في الصف مش غائب #');
  assert.doesNotMatch(appJs, /badge\('absent', 'غائب ✓'\)/, 'شارة غائب بعلامة حضور');
  // تدريب 09:26: فرع cache-first كتب بمفتاح قانوني وقرأ بلا ignoreSearch.
  assert.match(serviceWorker, /safeCacheMatch\(request, \{ ignoreSearch: true \}\)\.then\(\(rawCached\)/,
    'أيقونة/manifest بـ?v= تموت أوفلاين رغم وجودها في الكاش');
  // مراجعة 09:26: لون البشرة توأم في مفتاح أسماء الويب وحده.
  assert.match(appJs, /\\u\{1F3FB\}-\\u\{1F3FF\}/, 'لون البشرة غائب من nameKey الويب');
  // مراجعة 09:26: إغلاق صيغ alias تحت تجريد اللواحق كـSQL.
  assert.match(botJs, /إغلاق الصيغ تحت تجريد اللواحق/, 'aliasSql بلا إغلاق لواحق فتكرار مركّب ينقلب');
  // مراجعة 09:26: جرد ملفات الاختبار الشاردة يشمل جذر الريبو كله.
  const agreementSrc = read('test/agreement.test.mjs');
  assert.match(agreementSrc, /walkTestFiles\('\.'\)/, 'جرد الاختبارات الشاردة أعمى عن shared/');
  const progress = read('سجل-الشغل/progress.md');
  for (const part of ['فحص 09:26', 'v183', 'حد أدنى 667', '245 اتفاق + 422 worker',
    'قواعد مهارة 1131–1137']) {
    assert.ok(progress.includes(part), `سطر ملخص 09:26 ناقص: ${part}`);
  }
  assert.match(appJs, /fajr-ui v183/);
  assert.match(serviceWorker, /fajr-board-v183/);
});

test('حارس الخطة 09:56: مفاتيح توائم الويب كلها في regex التطبيق ولاحقة الصبح بالأسطح', () => {
  const app = readFileSync(new URL('app.js', root), 'utf8');
  const table = app.match(/const homoglyphs = \{([^}]*)\}/)[1];
  const keys = [...table.matchAll(/'(\\u[0-9A-Fa-f]{4})':/g)].map((m) => m[1]);
  const regex = app.match(/\.replace\(\/\[([^\]]*)\]\/g, \(c\) => homoglyphs\[c\]\)/)[1];
  assert.ok(keys.length > 40, 'جدول توائم الويب ناقص');
  for (const k of keys) assert.ok(regex.includes(k), 'مفتاح توأم بلا تطبيق في الويب: ' + k);
  for (const rel of ['app.js', 'shared/streaks.js', 'worker/src/bot.js']) {
    assert.ok(readFileSync(new URL(rel, root), 'utf8').includes("' عن الصبح'"), 'لاحقة الصبح غائبة من ' + rel);
  }
});

test('حارس الخطة 10:26: راح المسجد بالأسطح وتعليقات DDL وهوية مكررة', () => {
  for (const alias of ['راح المسجد', 'راحت المسجد', 'ما راحش', 'ما راحتش', 'فاتته الجماعة']) {
    assert.ok(appJs.includes(`'${alias}'`), alias + ' غائبة من الويب');
    assert.ok(botJs.includes(`'${alias}'`), alias + ' غائبة من SQL');
  }
  assert.match(workerIndex, /stripSqlComments/, 'تعليقات DDL لا تُجرّد قبل جرد CHECK/COLLATE');
  assert.match(botJs, /dup_count/, 'هوية مكررة بلا عزل عند القراءة');
  assert.match(botJs, /\\p\{Cf\}/, 'دور بمحرف خفي بلا تجريد');
});

test('حارس الخطة 12:26: ذيل مميّز الويب المزوّر كالبوت (إيموجي/لون بشرة/#)', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /Extended_Pictographic/, 'ويب بلا لاحقة إيموجي في كشف المزوّر');
  assert.match(app, /1F3FB/, 'ويب بلا لون بشرة في كشف المزوّر');
});
