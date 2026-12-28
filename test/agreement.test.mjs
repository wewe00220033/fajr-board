import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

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
const allTestSources = [
  read('test/agreement.test.mjs'),
  read('worker/test/reminders.test.mjs'),
  read('worker/test/streaks.test.mjs'),
  read('worker/test/handlers.test.mjs'),
].join('\n');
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
  assert.match(indexHtml, /<html[^>]*data-theme="dark"/);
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
  assert.match(appJs, /'cell cell-upcoming', 'لسه جاي'/);
});

test('الاتفاق: الجدول يبدأ من أول يوم مسجل', () => {
  const knownStart = section(appJs, 'function knownStart()', 'function isBeforeStart');
  assert.match(knownStart, /recordDates\(\)/);
  assert.match(knownStart, /dates\[0\]/);
  assert.match(appJs, /Object\.keys\(state\.records\)\.filter\(isValidKey\)\.sort\(\)/);

  const tableRange = section(appJs, 'function tableRange()', 'function renderTable()');
  assert.match(tableRange, /const ks = knownStart\(\);/);
  assert.match(tableRange, /const start = ks \|\| state\.today;/);
  assert.doesNotMatch(tableRange, /addDays\(start,\s*-/);

  const renderTable = section(appJs, 'function renderTable()', 'function streakAt');
  assert.match(renderTable, /for \(let date = start; date <= end/);
});

test('الاتفاق: أزرار التسجيل والمسح موجودة للمشرف في الموقع والبوت', () => {
  assert.match(indexHtml, /id="allPresentBtn" data-admin-only/);
  assert.match(indexHtml, /id="clearDayBtn" data-admin-only/);
  assert.match(appJs, /status: 'present'/);
  assert.match(appJs, /status: 'absent'/);
  assert.match(appJs, /status: null/);
  assert.match(appJs, /document\.querySelectorAll\('\[data-admin-only\]'\)/);

  assert.match(botJs, /حاضر ✓`, `set:\$\{date\}:\$\{p\.id\}:present`/);
  assert.match(botJs, /غائب #', `set:\$\{date\}:\$\{p\.id\}:absent`/);
  assert.match(botJs, /مسح ؟', `set:\$\{date\}:\$\{p\.id\}:none`/);
  assert.match(botJs, /DELETE FROM records WHERE date = \? AND participant_id = \?/);
  assert.ok((botJs.match(/if \(!canEdit\(user\)\)/g) ?? []).length >= 3, 'bot edit actions must stay permission-gated');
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
  assert.match(pagesWorkflow, /run: node --test "test\/\*\.test\.mjs"/);
  assert.match(pagesWorkflow, /name: Worker tests \(streaks \+ reminders\)/);
  assert.match(pagesWorkflow, /working-directory: worker/);
  assert.match(pagesWorkflow, /deploy:\n    needs: test/);
  // سطر واحد continue-on-error يلغي البوابة رغم needs: test
  assert.doesNotMatch(pagesWorkflow, /continue-on-error/);
  // وif: false على خطوة اختبارات يلغيها بنفس الهدوء (تسرب مراجعة 23:56)
  assert.doesNotMatch(pagesWorkflow, /if:\s*false/);
  // غياب أسرار الإعداد ما ينشرش وضعًا تجريبيًا فوق الموقع الحي
  assert.match(pagesWorkflow, /refusing to deploy demo mode/);
  assert.match(pagesWorkflow, /test -f _site\/config\.js/);
});

test('حارس الخطة: توصيل التذكير والمصادقة مربوطين فعليًا مش دوال بس', () => {
  // شكل cron مضبوط بالحرف: أي cron سنوي/نادر يلغي التذكير اليومي ويعدّي regex عام
  assert.match(wranglerToml, /crons = \["0 \* \* \* \*"\]/, 'cron التذكير لازم يفضل كل ساعة');
  assert.match(workerIndex, /async scheduled\(_event, env, ctx\)/);
  assert.match(workerIndex, /runReminders\(env\)/, 'scheduled مش بينادي runReminders');
  assert.match(workerIndex, /safeEqual\(viewToken, env\.VIEW_TOKEN\)/);
  assert.match(workerIndex, /safeEqual\(bearerToken\(request\), env\.ADMIN_TOKEN\)/);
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
  const skipPattern = new RegExp('test' + '\\.(skip|todo)\\(');
  assert.doesNotMatch(allTestSources, skipPattern, 'تخطي اختبار قرار صريح بمهمة مفتوحة مش تعديل صامت');
  const count = (allTestSources.match(/(^|\n)test\('/g) ?? []).length;
  assert.ok(count >= 33, `عدد الاختبارات نقص: ${count} < 33`);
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
  assert.match(appJs, /if \(savedTheme\) document\.documentElement\.dataset\.theme = savedTheme;/, 'استرجاع الثيم المحفوظ اتعطّل');
  assert.match(appJs, /else if \(status === 'absent'\) cell = el\('td', 'cell cell-absent', 'غائب #'\)/, 'فرع غائب في الجدول اتغيّر');
  assert.doesNotMatch(appJs, /!status && date/, 'الناقص بيتحول غائب في العرض');
});
