import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.js';
import { allowedOrigin, containsJoinedSecret, displayLabels, fitTelegramText, isPublicSecret, getBoardData, getBotUser, getSettings, handleUpdate, isValidDateString, nameKeyOf, recordAllPresent, recordStatus, scrubSecrets, statusNormSql, sendMessage, tg } from '../src/bot.js';

// اختبارات معالج حقيقية للمصادقة: الفحص بيحصل قبل أي وصول لقاعدة البيانات،
// فمش محتاجين D1. الهدف إن تعديل يفتح التسجيل/المشاهدة من غير توكن يقع هنا.
const env = { VIEW_TOKEN: 'view-secret', ADMIN_TOKEN: 'admin-secret', WEBHOOK_SECRET: 'hook-secret' };

test('حارس الخطة: اللوحة والتسجيل والويبهوك مرفوضين من غير توكن صحيح', async () => {
  const board = await worker.fetch(new Request('https://x.test/api/board'), env);
  assert.equal(board.status, 401);
  const boardWrong = await worker.fetch(new Request('https://x.test/api/board?view=wrong'), env);
  assert.equal(boardWrong.status, 401);

  const record = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(record.status, 401);
  const recordViewToken = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer view-secret' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(recordViewToken.status, 401, 'توكن المشاهدة ما ينفعش يسجّل');

  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), env);
  assert.equal(hook.status, 403);
});

test('حارس الخطة: غياب status خطأ مش مسح، وردود API من غير كاش', async () => {
  const env2 = { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', WEBHOOK_SECRET: 's-test' };
  const missing = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1 }),
  }), env2);
  assert.equal(missing.status, 400, 'طلب من غير status ما يمسحش التسجيل');
  assert.equal(missing.headers.get('cache-control'), 'no-store');
});

// DB وهمية بتلقط الكتابات: شكل الرد وسلوك المعالج بيتثبتوا فعليًا،
// مش نصوص الزر والمسار بس (طفرتا M2/M3 عدّتا 33/33 قبل كده).
function fakeDb({ settingsRows = [], processedRows = [] } = {}) {
  const writes = [];
  const records = {};
  const processed = new Map(processedRows); // id -> done (جارٍ 0 / تم 1)
  const prepare = (sql) => ({
    bind(...args) {
      this.args = args;
      return this;
    },
    async all() {
      if (sql.includes('FROM settings')) return { results: settingsRows };
      if (sql.includes('JOIN participants') && sql.includes('json_each')) { // قائمة الغياب معامل JSON مربوط (مراجعة 22:26)
        const names = { 1: 'سليم', 2: 'أحمد', 3: 'كارما' };
        const date = this.args?.[0];
        return { results: Object.entries(records[date] ?? {})
          .filter(([, s]) => sql.includes('replace(r.status, char(1600)')
            ? ['absent','غائب','#','✗','✕'].includes(String(s).replace(/[\u0640\u064B-\u065F\u0670]/g, '').trim().toLowerCase()) : s === 'absent')
          .map(([pid]) => ({ id: Number(pid), name: names[pid] })) };
      }
      if (sql.includes('typeof(date) AS dt')) {
        const [date, pid] = this.args ?? [];
        return { results: records[date]?.[pid] === undefined ? [] : [{ dt: 'text', st: 'text' }] };
      }
      if (sql.includes('FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))')) {
        const [date, pid] = this.args ?? [];
        const status = records[date]?.[pid];
        return { results: status === undefined ? [] : [{ status }] };
      }
      if (sql.includes('FROM records')) {
        return {
          results: Object.entries(records).flatMap(([date, byPid]) =>
            Object.entries(byPid).map(([pid, status]) => ({
              date,
              participant_id: Number(pid),
              status,
            })),
          ),
        };
      }
      if (sql.includes('FROM participants')) {
        // صفوف غير مرتبة وقيم base_streak مختلفة بوضوح عن sort: الـfake
        // بيطبّق اتجاه ORDER BY المقروء من SQL فعليًا، فعكس الترتيب أو
        // تمرير sort مكان base_streak يبان (طفرتا 03:56)
        const rows = [
          { id: 3, name: 'كارما', base_streak: 9, sort: 3 },
          { id: 1, name: 'سليم', base_streak: 17, sort: 1 },
          { id: 2, name: 'أحمد', base_streak: 15, sort: 2 },
        ];
        if (sql.includes('WHERE id = ?')) {
          const wanted = rows.filter((r) => r.id === this.args?.[0]);
          // مشارك 2 غير نشط في هذا الـfake: شرط active يخفيه عن الكتابة
          return { results: wanted.filter((r) => r.id === 1) }; // الـfake: مشارك 1 وحده قابل للكتابة كـfirst() قبلها
        }
        if (sql.includes('ORDER BY')) {
          const dir = /ORDER BY sort DESC/.test(sql) ? -1 : 1;
          rows.sort((a, b) => dir * (a.sort - b.sort || a.id - b.id));
        }
        return { results: rows };
      }
      return { results: [] };
    },
    async first() {
      if (sql.includes('FROM processed_updates')) {
        const done = processed.get(this.args?.[0]);
        return done === undefined ? null : { done };
      }
      if (sql.includes('FROM records')) {
        const [date, pid] = this.args ?? [];
        const status = records[date]?.[pid];
        return status === undefined ? null : { status };
      }
      if (sql.includes('FROM participants')) {
        if (this.args?.[0] === 1) return { id: 1 };
        // مشارك 2 غير نشط: الـfake بيطبّق شرط active = 1 لو موجود في
        // الـSQL فعليًا، فحذف الشرط من الكود يبان هنا (طفرة 03:26)
        if (this.args?.[0] === 2) return sql.includes('active = 1') ? null : { id: 2 };
        return null;
      }
      if (sql.includes('FROM telegram_users')) {
        // صف غير متسق عمدًا: مشاهد ومعه can_edit=1 (طفرة 02:56)
        if (this.args?.[0] === 444444) {
          return { telegram_id: 444444, display_name: 'مالك قاعدة', role: 'owner', can_view: 1, can_edit: 1, active: 1 };
        }
        if (this.args?.[0] === 555) {
          return { telegram_id: 555, display_name: 'مشاهد', role: 'viewer', can_view: 1, can_edit: 1, active: 1 };
        }
        // مشاهد بلا صلاحية مشاهدة أصلًا: canView لازم ترفضه (طفرة 03:56)
        if (this.args?.[0] === 666) {
          return { telegram_id: 666, display_name: 'محجوب', role: 'viewer', can_view: 0, can_edit: 0, active: 1 };
        }
        // admin غير مالك: إدارة المستخدمين/الرؤية للمالك بس (طفرة 03:26)
        if (this.args?.[0] === 777) {
          return { telegram_id: 777, display_name: 'مشرف', role: 'admin', can_view: 1, can_edit: 1, active: 1 };
        }
        // admin معطّل: حذف فحص active من getBotUser كان بيعدّي ويرجّع
        // له التسجيل بصلاحياته القديمة (طفرة 07:26)
        if (this.args?.[0] === 77777) {
          return { telegram_id: 77777, display_name: 'مشرف قائم', role: 'admin', can_view: 1, can_edit: 1, active: 1 };
        }
        if (this.args?.[0] === 88888) {
          return { telegram_id: 88888, display_name: 'مشرف موقوف التسجيل', role: 'admin', can_view: 1, can_edit: 0, active: 1 };
        }
        if (this.args?.[0] === 555001) {
          return { telegram_id: 555001, display_name: 'أحمد', role: 'admin', can_view: 0, can_edit: 1, active: 1 };
        }
        if (this.args?.[0] === 888) {
          return { telegram_id: 888, display_name: 'معطّل', role: 'admin', can_view: 1, can_edit: 1, active: 0 };
        }
        return null;
      }
      return null;
    },
    async run() {
      writes.push({ sql, args: this.args });
      if (sql.includes('INSERT OR IGNORE INTO processed_updates')) {
        const id = this.args[0];
        if (processed.has(id)) return { success: true, meta: { changes: 0 } };
        processed.set(id, 0);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT INTO processed_updates (update_id, seen_at, done)')) {
        if (processed.has(this.args[0])) processed.set(this.args[0], 1);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.includes('AND datetime(seen_at)')) {
        // قيمة done شاذة تُسترد فورًا لو الشرط في SQL (مراجعة 00:56)
        if (sql.includes('done NOT IN (0, 1)') && ![0, 1].includes(processed.get(this.args[0]))) {
          processed.delete(this.args[0]);
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 0 } };
      }
      if (sql.startsWith('DELETE FROM processed_updates WHERE update_id')) {
        processed.delete(this.args[0]);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT INTO records')) {
        const [date, pid, status] = this.args;
        // الـfake بيحترم DO NOTHING لو موجودة: تغيير يوم مسجل لازم
        // يعدّي فعليًا مش يتجاهل بصمت (طفرة 03:56)
        const exists = records[date]?.[pid] !== undefined;
        // CAS الحالة المتوقعة في SQL (تدريب 00:56): الـfake يطبّقه فعليًا
        // CAS بالمعنى (مراجعة 01:26): الـfake يقرأ قائمة الأسماء المستعارة
        // من SQL نفسها ويطبّقها على الصف الحالي فعليًا.
        const casAliases = (this.args ?? []).flatMap((a) => { try { const v = JSON.parse(a); return Array.isArray(v) ? v : []; } catch { return []; } }); // أسماء CAS معامل JSON (مراجعة 22:26)
        if (sql.includes('NOT EXISTS (SELECT 1 FROM records WHERE CAST(date AS TEXT) = ? AND (participant_id = ? OR CAST(participant_id AS TEXT) = CAST(? AS TEXT))')) {
          if (exists && (!casAliases || casAliases.includes(String(records[date][pid]).trim().toLowerCase()))) {
            return { success: true, meta: { changes: 0 } };
          }
        } else if (sql.includes('EXISTS (SELECT 1 FROM records WHERE date = ? AND participant_id = ?')) {
          if (!exists || !(casAliases ?? [this.args.at(-1)]).includes(String(records[date][pid]).trim().toLowerCase())) {
            return { success: true, meta: { changes: 0 } };
          }
        }
        // الـfake بيحترم شرط الحفاظ على الغياب في SQL نفسه (مراجعة 13:26)
        const preserveAliases = sql.includes('NOT IN (SELECT value FROM json_each')
          ? JSON.parse(this.args.at(-1)) : []; // قائمة الحفاظ معامل JSON أخير (مراجعة 22:26)
        if (exists && preserveAliases.includes(String(records[date][pid]).trim().toLowerCase())) {
          return { success: true, meta: { changes: 0 } };
        }
        if (!(exists && sql.includes('DO NOTHING'))) {
          (records[date] ??= {})[pid] = status;
        }
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('DELETE FROM records')) {
        const [date, pid] = this.args;
        const cur = records[date]?.[pid];
        const aliases = (this.args ?? []).flatMap((a) => { try { const v = JSON.parse(a); return Array.isArray(v) ? v : []; } catch { return []; } });
        if (sql.includes('NOT EXISTS (SELECT 1 FROM records') && cur !== undefined
          && (!aliases || aliases.includes(String(cur).trim().toLowerCase()))) {
          return { success: true, meta: { changes: 0 } };
        }
        if (sql.includes('AND EXISTS (SELECT 1 FROM records') && !(cur !== undefined && (aliases ?? []).includes(String(cur).trim().toLowerCase()))) {
          return { success: true, meta: { changes: 0 } };
        }
        if (records[date]) delete records[date][pid];
      }
      return { success: true, meta: { changes: 1 } };
    },
  });
  return { DB: { prepare }, writes, records };
}

test('حارس الخطة: شكل رد اللوحة الناجح ثابت الحقول', async () => {
  const { DB } = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/board?view=v-test'), {
    VIEW_TOKEN: 'v-test',
    ADMIN_TOKEN: 'a-test',
    DB,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  // إعادة تسمية records إلى rows كانت بتعدّي واللوحة تفضى بصمت (طفرة M2)
  assert.deepEqual(Object.keys(body).sort(), ['isolatedCount', 'isolatedParticipantIds', 'orphanRecordDates', 'participants', 'records', 'serverDate', 'settings', 'startDate']);
  assert.deepEqual(Object.keys(body.participants[0]).sort(), ['baseStreak', 'id', 'name', 'sort']);
  // قلب افتراضي showTable كان بيعدّي رغم إن settings الوهمية فارغة (طفرة M6)
  assert.deepEqual(body.settings, {
    title: 'مبادرة رجال الفجر',
    showStreaks: true,
    showTable: true,
    showRecordCard: true,
  });
  assert.match(body.serverDate, /^\d{4}-\d{2}-\d{2}$/);
});

test('حارس الخطة: زرار حاضر في البوت يكتب حاضر وغائب يكتب غائب', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const env3 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const press = (data) =>
    handleUpdate(
      {
        callback_query: {
          id: 'cb1',
          from: { id: 999 },
          data,
          message: { message_id: 5, chat: { id: 999, type: 'private' } },
        },
      },
      env3,
      fetchFn,
    );

  // قلب present/absent في المعالج كان بيعدّي لأن النصوص ثابتة (طفرة M3)
  assert.equal((await press('set:2026-12-28:1:present')).handled, true);
  assert.equal(fake.records['2026-12-28'][1], 'present');
  assert.equal((await press('set:2026-12-28:1:absent')).reason, 'stale-set-button', 'زر قديم بلا متوقعة دهس قيمة قائمة');
  assert.equal(fake.records['2026-12-28'][1], 'present', 'زر قديم كتب فوق تصحيح أحدث');
  await press('set:2026-12-28:1:absent:0:p');
  assert.equal(fake.records['2026-12-28'][1], 'absent');
  // missing/future حالات عرض مش تسجيل، وpid غير رقمي مرفوض: بلا أي كتابة
  const writesBefore = fake.writes.length;
  assert.equal((await press('set:2026-12-28:1:missing')).reason, 'bad-request');
  assert.equal((await press('set:2026-12-28:1:future')).reason, 'bad-request');
  assert.equal((await press('set:2026-12-28:x:present')).reason, 'bad-request');
  assert.equal(fake.writes.length, writesBefore);
  assert.equal(fake.records['2026-12-28'][1], 'absent');
});

test('حارس الخطة: صيغة التاريخ صارمة YYYY-MM-DD وتاريخ حقيقي', () => {
  // إضعاف regex لـ\d{1,2} كان بيعدّي ويخزّن 2026-1-1 بمفتاح مختلف (طفرة 01:26)
  assert.equal(isValidDateString('2026-01-01'), true);
  for (const bad of ['2026-1-1', '2026-01-1', '2026-02-30', '2026-13-01', '', null, undefined, 20260101]) {
    assert.equal(isValidDateString(bad), false, `اتقبل تاريخ غلط: ${bad}`);
  }
});

test('حارس الخطة: الكل حاضر في البوت يكتب حاضر وCORS للأصل المسموح بس', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envAll = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  // قلب present لـabsent في recordAllPresent كان بيعدّي: ضغطة «الكل حاضر»
  // تسجّل الكل غائب وتصفّر السلاسل (طفرة 01:56)
  const pressed = await handleUpdate(
    {
      callback_query: {
        id: 'cb-all',
        from: { id: 999 },
        data: 'all:2026-12-28',
        message: { message_id: 6, chat: { id: 999, type: 'private' } },
      },
    },
    envAll,
    fetchFn,
  );
  assert.equal(pressed.handled, true);
  assert.equal(fake.records['2026-12-28'][1], 'present', 'الكل حاضر كتب غير حاضر');

  // قلب مقارنة Origin كان بيعدّي: الموقع الحقيقي يتحظر والغريب ياخد
  // هيدرز CORS (طفرة 01:56)؛ لا اختبار كان بيبعت Origin أصلًا
  const corsEnv = {
    VIEW_TOKEN: 'v-test',
    ADMIN_TOKEN: 'a-test',
    ALLOWED_ORIGIN: 'https://wewe00220033.github.io',
    DB: fakeDb().DB,
  };
  const allowedRes = await worker.fetch(
    new Request('https://x.test/api/board?view=v-test', {
      headers: { Origin: 'https://wewe00220033.github.io' },
    }),
    corsEnv,
  );
  assert.equal(allowedRes.status, 200);
  assert.equal(
    allowedRes.headers.get('access-control-allow-origin'),
    'https://wewe00220033.github.io',
  );
  const foreignRes = await worker.fetch(
    new Request('https://x.test/api/board?view=v-test', {
      headers: { Origin: 'https://evil.example' },
    }),
    corsEnv,
  );
  assert.equal(foreignRes.headers.get('access-control-allow-origin'), null,
    'أصل غريب خد هيدرز CORS');

  // حذف Authorization من Allow-Headers كان بيعدّي: preflight تسجيل
  // المشرف يترفض في المتصفح فيموت التسجيل من الموقع، واختبار CORS
  // كان بيفحص allow-origin بس (طفرة 02:26)
  const preflight = await worker.fetch(
    new Request('https://x.test/api/record', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://wewe00220033.github.io',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    }),
    corsEnv,
  );
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Authorization/);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /Content-Type/);
});

test('حارس الخطة: حمولة sendMessage فيها chat_id وtext وreply_markup', async () => {
  // إعادة تسمية chat_id لـchatId كانت بتعدّي: كل رسائل البوت
  // والتذكيرات تفشل عند Telegram والكتابة تنجح، والـfetch الوهمي
  // كان بيرجّع ok من غير ما يبص على الحمولة (طفرة 02:26)
  const { sendMessage } = await import('../src/bot.js');
  let seen = null;
  const fetchFn = async (url, init) => {
    seen = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'سلام', { inline_keyboard: [] }, fetchFn);
  assert.ok(seen.url.endsWith('/sendMessage'), 'رابط sendMessage غلط');
  assert.equal(seen.body.chat_id, 999, 'chat_id غائب أو غلط في الحمولة');
  assert.equal(seen.body.text, 'سلام');
  assert.deepEqual(seen.body.reply_markup, { inline_keyboard: [] });
});

test('حارس الخطة: بادئة التوكن أو زيادته ما تعديش المصادقة', async () => {
  // إسقاط فرق الطول من safeEqual كان بيقبل أي بادئة صحيحة من التوكن
  // الحقيقي أو التوكن متبوعًا بزيادة (طفرة 02:56)، والاختبارات كانت
  // بتجرب توكن غلط تمامًا بس
  for (const view of ['view-secre', 'view-secretX', 'view']) {
    const res = await worker.fetch(new Request(`https://x.test/api/board?view=${view}`), env);
    assert.equal(res.status, 401, `بادئة/زيادة توكن المشاهدة عدّت: ${view}`);
  }
  for (const bearer of ['admin-secre', 'admin-secretX']) {
    const res = await worker.fetch(new Request('https://x.test/api/record', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
    }), env);
    assert.equal(res.status, 401, `بادئة/زيادة توكن المشرف عدّت: ${bearer}`);
  }
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secre' },
    body: '{}',
  }), env);
  assert.equal(hook.status, 403, 'بادئة سر الويبهوك عدّت');
});

test('حارس الخطة: مشاهد can_edit ما يسجلش في البوت', async () => {
  // حذف شرط الدور من canEdit كان بيخلي صف viewer بـcan_edit=1 يسجّل
  // (طفرة 02:56): الصلاحية دور وعلَم معًا، مش علَم لوحده
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const pressed = await handleUpdate(
    {
      callback_query: {
        id: 'cb-viewer',
        from: { id: 555 },
        data: 'set:2026-12-28:1:present',
        message: { message_id: 7, chat: { id: 555, type: 'private' } },
      },
    },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
    fetchFn,
  );
  assert.equal(pressed.reason, 'no-edit');
  assert.equal(fake.writes.length, 0, 'مشاهد كتب تسجيلًا');
});

test('حارس الخطة: مسح ؟ في البوت يمسح التسجيل مش يكتبه غائب', async () => {
  // تحويل none لـabsent بدل null كان بيعدّي: زرار «مسح ؟» يكتب غائب #
  // ويصفّر السلسلة بدل ما يرجّع اليوم ؟ (طفرة 03:26)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const press = (data) =>
    handleUpdate(
      {
        callback_query: {
          id: 'cb-clear',
          from: { id: 999 },
          data,
          message: { message_id: 8, chat: { id: 999, type: 'private' } },
        },
      },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
      fetchFn,
    );
  await press('set:2026-12-28:1:present');
  assert.equal(fake.records['2026-12-28'][1], 'present');
  await press('set:2026-12-28:1:none:0:p');
  assert.equal(fake.records['2026-12-28'][1], undefined,
    'مسح البوت ساب قيمة بدل ما يرجّع اليوم ؟');
  assert.ok(fake.writes.some((w) => w.sql.startsWith('DELETE FROM records')),
    'مسح البوت ما عملش DELETE');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO records') && w.args?.includes('absent')),
    'مسح البوت كتب absent');
});

test('حارس الخطة: تسجيل مشارك غير نشط مرفوض 404 من غير كتابة', async () => {
  // حذف AND active = 1 من recordStatus كان بيعدّي: تسجيل غير النشط
  // ينجح بدل 404 في API والبوت معًا (طفرة 03:26)
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 2, status: 'present' }),
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB });
  assert.equal(res.status, 404, 'مشارك غير نشط اتسجّل بدل الرفض');
  assert.equal(fake.writes.length, 0, 'تسجيل غير النشط كتب في القاعدة');
});

test('حارس الخطة: إدارة مستخدمين البوت للمالك بس مش لأي admin', async () => {
  // تعطيل isOwner في فرع إدارة المستخدمين/الرؤية كان بيعدّي: أي admin
  // يحذف مستخدمين ويبدّل صلاحيات وإعدادات رؤية (طفرة 03:26)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const press = (data) =>
    handleUpdate(
      {
        callback_query: {
          id: 'cb-admin',
          from: { id: 777 },
          data,
          message: { message_id: 9, chat: { id: 777, type: 'private' } },
        },
      },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
      fetchFn,
    );
  for (const data of ['udel2:555:d35ca5051b82ffc3:1:1:1:d616c0043458dfb0', 'vis:showStreaks', 'urole:555', 'uactive:555']) {
    assert.equal((await press(data)).reason, 'owner-only',
      `admin غير مالك نفّذ ${data}`);
  }
  assert.equal(fake.writes.length, 0, 'admin غير مالك كتب في المستخدمين/الإعدادات');
});

test('حارس الخطة: قيم اللوحة وترتيبها وإعداداتها المخزنة بالضبط', async () => {
  // عكس ORDER BY، أو baseStreak من sort، أو قلب قراءة قيمة settings
  // المخزنة، كلها كانت بتعدّي لأن الـfake كان صفًا واحدًا وإعدادات
  // فارغة واختبار الشكل بيبص على أسماء الحقول بس (طفرات 03:56)
  const { DB } = fakeDb({
    settingsRows: [
      { key: 'showStreaks', value: '0' },
      { key: 'showTable', value: '1' },
      { key: 'showRecordCard', value: 'true' },
    ],
  });
  const res = await worker.fetch(new Request('https://x.test/api/board?view=v-test'), {
    VIEW_TOKEN: 'v-test',
    ADMIN_TOKEN: 'a-test',
    DB,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.participants, [
    { id: 1, name: 'سليم', baseStreak: 17, sort: 1 },
    { id: 2, name: 'أحمد', baseStreak: 15, sort: 2 },
    { id: 3, name: 'كارما', baseStreak: 9, sort: 3 },
  ], 'ترتيب المشاركين أو قيم baseStreak غلط');
  assert.equal(body.settings.showStreaks, false, 'إعداد مخفي مخزّن ظهر');
  assert.equal(body.settings.showTable, true, 'إعداد ظاهر مخزّن اختفى');
  assert.equal(body.settings.showRecordCard, true, "قيمة 'true' المخزنة ما اتقرتش");
});

test('حارس الخطة: مستخدم بوت can_view=0 ما يشوفش اللوحة', async () => {
  // تحويل canView لـtrue دائمًا كان بيعدّي: أي مستخدم نشط محجوب
  // المشاهدة يقرأ اللوحة والسلاسل (طفرة 03:56)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const pressed = await handleUpdate(
    {
      callback_query: {
        id: 'cb-noview',
        from: { id: 666 },
        data: 'board',
        message: { message_id: 10, chat: { id: 666, type: 'private' } },
      },
    },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
    fetchFn,
  );
  assert.equal(pressed.reason, 'no-view', 'محجوب المشاهدة فتح اللوحة');
  assert.ok(!sent.some((m) => typeof m.text === 'string' && m.text.includes('سليم')),
    'نص اللوحة وصل لمحجوب المشاهدة');
});

test('حارس الخطة: أنواع ملفوفة وparticipantId صفر مرفوضين 400 بلا كتابة', async () => {
  // طفرة 04:26: participantId:0 عدّى كل الاختبارات. ومراجعة 04:26:
  // date كمصفوفة كانت ترمي TypeError فتطلع 500، وstatus كـ['present'] أو
  // '#' كانت تعدّي normalizeStatus وتتكتب بره عقد API الصارم.
  const fake = fakeDb();
  const envBad = { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB };
  const post = (body) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify(body),
  }), envBad);
  const writesBefore = fake.writes.length;
  for (const body of [
    { date: '2026-12-28', participantId: 0, status: 'present' },
    { date: ['2026-12-28'], participantId: 1, status: 'present' },
    { date: { y: 2026 }, participantId: 1, status: 'present' },
    { date: '2026-12-28', participantId: 1, status: ['present'] },
    { date: '2026-12-28', participantId: 1, status: '#' },
    { date: '2026-12-28', participantId: 1, status: 'حاضر' },
  ]) {
    const res = await post(body);
    assert.equal(res.status, 400, `اتقبل طلب مشوّه: ${JSON.stringify(body)}`);
  }
  assert.equal(fake.writes.length, writesBefore, 'طلب مرفوض كتب في القاعدة');
  assert.equal(isValidDateString(['2026-12-28']), false);
});

test('حارس الخطة: حذف مستخدم البوت يربط المستهدف وحمولات edit/answer بالضبط', async () => {
  // bind(fromId) بدل targetId كان بيخلي المالك يحذف نفسه أخضر، وحمولات
  // editMessageText/answerCallbackQuery ما كانتش مختبرة (طفرة ومراجعة 04:56)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  await handleUpdate({ callback_query: { id: 'cb-menu', from: { id: 999 }, data: 'menu',
    message: { message_id: 42, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const answer = calls.find((c) => c.url.endsWith('/answerCallbackQuery'));
  assert.equal(answer?.body.callback_query_id, 'cb-menu', 'answerCallbackQuery بمعرّف غلط');
  const edit = calls.find((c) => c.url.endsWith('/editMessageText'));
  assert.equal(edit?.body.chat_id, 999);
  assert.equal(edit?.body.message_id, 42, 'editMessageText بيعدّل رسالة غير المضغوطة');
  await handleUpdate({ callback_query: { id: 'cb-del', from: { id: 999 }, data: 'udel2:555:d35ca5051b82ffc3:1:1:1:d616c0043458dfb0',
    message: { message_id: 43, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const del = fake.writes.find((w) => w.sql.startsWith('DELETE FROM telegram_users'));
  assert.deepEqual(del?.args, [555, 'مشاهد', 'viewer', 1, 1, 1], 'حذف مستخدم البوت بلا CAS حالة كاملة داخل DELETE (06:26)');
});

test('حارس الخطة: قائمة فارغة تشرح السبب ورابط المشرف يرمّز التوكن كاملًا', async () => {
  // مستخدم بلا صلاحيات كان بياخد «اختار من القائمة» فوق قائمة فارغة،
  // وتوكن base64 كان بيتقطع في رابط المشرف (مراجعة وتدريب 04:56)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate({ message: { from: { id: 666 }, chat: { id: 666, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.match(sent.at(-1)?.text ?? '', /صلاحياتك في البوت موقوفة/,
    'القائمة الفارغة ما شرحتش سببها');
  const token = 'Ab3+Cd/Ef=Gh';
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB,
      BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: token }, fetchFn);
  const rows = sent.at(-1)?.reply_markup?.inline_keyboard ?? [];
  const adminUrl = rows.flat().find((b) => String(b.url ?? '').includes('#admin='))?.url ?? '';
  assert.equal(decodeURIComponent(adminUrl.split('#admin=')[1] ?? ''), token,
    'توكن المشرف ما وصلش كاملًا في رابط البوت');
});

test('حارس الخطة: فشل Telegram بـok:false وعدد الكل حاضر وقيمة Max-Age', async () => {
  // قلب || لـ&& في tg كان بيعدي: رد ok:false مع HTTP 200 يتحسب نجاحًا
  // فيضيع فك حجز التذكير؛ وrecordAllPresent يرجع العدد ناقص واحد
  // فيكذب تأكيد البوت؛ وMax-Age بلا تثبيت (طفرات 05:26)
  const { tg, recordAllPresent } = await import('../src/bot.js');
  const failFetch = async (url, init) => new Response(
    JSON.stringify({ ok: false, description: 'chat not found' }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', {}, failFetch),
    /chat not found/, 'ok:false مع HTTP 200 اتحسب نجاحًا');
  const fake = fakeDb();
  const { recorded: count } = await recordAllPresent({ DB: fake.DB }, '2026-12-28', 'test');
  // الـfake فيه مشارك واحد بس بيعدّي فحص النشط في recordStatus، فالعدد
  // المعلن لازم يساوي المكتوب فعلًا لا عدد الصفوف المجلوبة (مهمة 252).
  assert.equal(count, 1, 'عدد الكل حاضر مش عدد المكتوب فعلًا');
  assert.equal(fake.records['2026-12-28'][1], 'present');
  const preflight = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'OPTIONS',
    headers: { Origin: 'https://wewe00220033.github.io',
      'Access-Control-Request-Method': 'POST' },
  }), { ALLOWED_ORIGIN: 'https://wewe00220033.github.io', DB: fakeDb().DB });
  assert.equal(preflight.headers.get('access-control-max-age'), '86400',
    'قيمة Max-Age اتغيرت من غير قرار مسجل (مهمة إلغاء الأصل في السجل)');
});

test('حارس الخطة: Bearer بلا مسافة مرفوض وخطأ webhook العابر قبل الالتزام يرد 500', async () => {
  // \s+ لـ\s* في regex المصادقة كان بيعدي: Bearer<token> بلا مسافة
  // يبقى صيغة مقبولة بره العقد (طفرة 05:56)
  for (const authorization of ['Bearer admin-secret', 'Beareradmin-secret', 'Bearer']) {
    const res = await worker.fetch(new Request('https://x.test/api/record', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
    }), { ...env, BOT_TOKEN: '424242424:x', DB: fakeDb().DB });
    assert.equal(res.status, authorization === 'Bearer admin-secret' ? 200 : 401,
      `صيغة Authorization بره العقد عدّت أو الصحيحة اترفضت: ${authorization}`);
  }
  // خطأ قبل أي أثر ملتزم بـ200 كان يضيع الأمر بلا إعادة تسليم
  // (مراجعة 03:56): 500 للعابر غير الملتزم، والحجز يمنع التكرار.
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
    body: JSON.stringify({ update_id: 1, message: { message_id: 1, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: '/start' } }),
  }), { ...env, DB: { prepare() { throw new Error('db down'); } } });
  assert.equal(hook.status, 500, 'خطأ عابر غير ملتزم أُقرّ 200 فضاع الأمر');
});

test('حارس الخطة: ردود API نوع محتواها JSON بترميز utf-8', async () => {
  // تغيير content-type لـtext/plain في json() عدّى 67/67 (طفرة 06:56)
  const unauthorized = await worker.fetch(new Request('https://x.test/api/board'), env);
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get('content-type') ?? '',
    /^application\/json;\s*charset=utf-8$/, 'رد 401 نوع محتواه مش JSON');
  const badRequest = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1 }),
  }), { ...env, DB: fakeDb().DB });
  assert.equal(badRequest.status, 400);
  assert.match(badRequest.headers.get('content-type') ?? '',
    /^application\/json;\s*charset=utf-8$/, 'رد 400 نوع محتواه مش JSON');
});

test('حارس الخطة: مستخدم بوت معطّل مرفوض و/adduser الافتراضي مشاهد', async () => {
  // حذف !row.active من getBotUser عدّى 71/71: admin معطّل يرجع يسجّل.
  // وتحويل افتراضي parseAddUser لـadmin عدّى كمان: أي إضافة بلا دور
  // تصعيد صلاحية بـcan_edit=1 (طفرتا 07:26)
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const disabled = await handleUpdate(
    { callback_query: { id: 'cb-off', from: { id: 888 }, data: 'set:2026-12-28:1:present',
      message: { message_id: 11, chat: { id: 888, type: 'private' } } } },
    envBot, fetchFn);
  assert.equal(disabled.reason, 'refused', 'مستخدم بوت معطّل ما اترفضش');
  assert.equal(fake.writes.length, 0, 'مستخدم بوت معطّل كتب تسجيلًا');

  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 999001 اسم تجريبي' } },
    envBot, fetchFn);
  const added = fake.writes.find((w) => w.sql.startsWith('INSERT INTO telegram_users'));
  assert.deepEqual(added?.args, [999001, 'اسم تجريبي', 'viewer', 0],
    '/adduser بلا دور ما بقاش مشاهدًا بلا تسجيل');
  // طفرة 17:56: can_view الحرفي 1→0 تسرب لأن الـfake لا يبني الصف من SQL.
  assert.match(added?.sql ?? '', /VALUES \(\?, \?, \?, 1, \?, 1\)/,
    '/adduser الجديد ما بقاش can_view=1 وactive=1');
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 999002 اسم تاني admin' } },
    envBot, fetchFn);
  const addedAdmin = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1);
  assert.deepEqual(addedAdmin?.args, [999002, 'اسم تاني', 'admin', 1],
    '/adduser بدور admin صريح ما اداش admin/can_edit');
});

test('حارس الخطة: تبديل إظهار المالك يكتب عكس القيمة الحالية', async () => {
  // عكس bind التبديل عدّى 71/71: vis: يكتب نفس القيمة فالزرار بلا أثر
  // صامتًا، والاختبار القديم كان بيبعت vis: من admin غير مالك بس (طفرة 07:26)
  const { handleUpdate } = await import('../src/bot.js');
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  for (const [stored, expected] of [['1', '0'], ['0', '1']]) {
    const fake = fakeDb({ settingsRows: [{ key: 'showStreaks', value: stored }, { key: 'visgen', value: '0' }] }); // زر صفر شرعي فقط بصف جيل موجود (19:26)
    await handleUpdate(
      { callback_query: { id: 'cb-vis', from: { id: 999 }, data: `vis:showStreaks:${expected}:0`,
        message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    const write = fake.writes.find((w) => w.sql.startsWith('INSERT INTO settings'));
    assert.deepEqual(write?.args, ['showStreaks', expected],
      `تبديل showStreaks من ${stored} ما كتبش ${expected}`);
  }
});

test('حارس الخطة: سر فارغ في الإعداد ما يفتحش اللوحة ولا التسجيل', async () => {
  // حذف !a || !b من safeEqual عدّى 71/71: VIEW_TOKEN فارغ بالغلط مع
  // ?view= فارغ يفتح اللوحة (طفرة 07:26)
  const fake = fakeDb();
  const board = await worker.fetch(new Request('https://x.test/api/board?view='),
    { VIEW_TOKEN: '', ADMIN_TOKEN: '', DB: fake.DB });
  assert.equal(board.status, 401, 'سر مشاهدة فارغ فتح اللوحة');
  const record = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: '', ADMIN_TOKEN: '', DB: fake.DB });
  assert.equal(record.status, 401, 'سر مشرف فارغ فتح التسجيل');
  assert.equal(fake.writes.length, 0, 'سر فارغ كتب في القاعدة');
});

test('حارس الخطة: فشل تعديل رسالة البوت غير «not modified» يبعت رسالة جديدة', async () => {
  // طفرة 07:56: ابتلاع أي خطأ تعديل عدّى؛ زر على رسالة اتمسحت بلا رد.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const methods = [];
  const fetchFn = async (url, init) => {
    const method = String(url).split('/').pop();
    methods.push(method);
    if (method === 'editMessageText') {
      return new Response(JSON.stringify({ ok: false, description: 'Bad Request: message to edit not found' }),
        { headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { callback_query: { id: 'cb-edit-fail', from: { id: 999 }, data: 'menu',
      message: { message_id: 11, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.ok(methods.includes('sendMessage'),
    `فشل التعديل اتبتلع بلا رسالة بديلة: ${methods}`);
});

test('حارس الخطة: /adduser يرفض رقم تيليجرام قصيرًا بلا كتابة', async () => {
  // طفرة 07:56: تخفيف \d{5,} إلى \d{1,} عدّى وقبل أرقامًا غير صالحة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 123 أحمد' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, 0,
    'رقم قصير اتكتب مستخدم بوت');
});

test('حارس الخطة: Bearer يقبل مسافتين أو Tab بعد الكلمة', async () => {
  // طفرة 07:56: مسافة واحدة بالضبط رفضت توكنًا صحيحًا 401 بصمت.
  for (const authorization of ['Bearer  admin-secret', 'Bearer\tadmin-secret']) {
    const res = await worker.fetch(new Request('https://x.test/api/board', {
      headers: { authorization },
    }), { ...env, DB: fakeDb().DB });
    assert.equal(res.status, 200, `Bearer بمسافة بيضاء مختلفة اترفض: ${JSON.stringify(authorization)}`);
  }
});

test('حارس الخطة: سلاسل مخفية ما تظهرش لغير المالك في نص بوت اللوحة', async () => {
  // طفرة 08:26: showStreaks=true دائمًا في boardText عدّت، فالمخفية عن
  // المشاهدين ظهرت لأي مستخدم بوت.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'showStreaks', value: '0' }] });
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  // 777 admin غير مالك في fakeDb
  await handleUpdate(
    { callback_query: { id: 'cb-hide', from: { id: 777 }, data: 'board',
      message: { message_id: 10, chat: { id: 777, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
    fetchFn,
  );
  const texts = sent.map((m) => m.text).filter((t) => typeof t === 'string');
  assert.ok(texts.some((t) => t.includes('سليم')), 'نص اللوحة ما وصلش للمشرف أصلًا');
  assert.ok(!texts.some((t) => t.includes('السلسلة:')),
    'السلاسل المخفية ظهرت لغير المالك في البوت');
});

test('حارس الخطة: أزرار تبديل صلاحيات مستخدم البوت تكتب عكس القيمة', async () => {
  // طفرة 08:56: can_edit = can_edit خلّى زرار سحب صلاحية التسجيل
  // بلا أثر والمستخدم يفضل يقدر يسجّل، والاختبارات خضراء.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'ugen:555', value: '0' }] });
  const envT = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  for (const [action, column] of [['uedit', 'can_edit'], ['uview', 'can_view'], ['uactive', 'active']]) {
    await handleUpdate({
      callback_query: {
        id: 'cb-t', from: { id: 999 }, data: `${action}:555:0:0`,
        message: { message_id: 5, chat: { id: 999, type: 'private' } },
      },
    }, envT, fetchFn);
    const w = fake.writes.filter((x) => x.sql.includes('UPDATE telegram_users')).at(-1);
    assert.ok(w?.sql.includes(`${column} = ?`),
      `تبديل ${column} مش بقيمة مستهدفة: ${w?.sql}`);
    assert.deepEqual(w.args, [0, 555, 1]); // + الحالة المتوقعة عكس المستهدفة CAS (01:56)
  }
});


test('حارس الخطة: serverDate بتوقيت القاهرة مش UTC بعد منتصف الليل', async (t) => {
  // طفرة 09:26: serverDate من toISOString (UTC) عدّت، فبين منتصف الليل
  // و2 فجرًا بتوقيت القاهرة اللوحة تعرض اليوم اللي فات كأنه النهاردة.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T22:30:00Z') });
  try {
    const { DB } = fakeDb();
    const res = await worker.fetch(new Request('https://x.test/api/board?view=v-test'), {
      VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.serverDate, '2026-12-30',
      'serverDate مش بتوقيت القاهرة: 22:30 UTC = 00:30 القاهرة يوم 30');
  } finally {
    t.mock.timers.reset();
  }
});

test('حارس الخطة: رد CORS المسموح يحمل Vary Origin', async () => {
  // طفرة 09:56: حذف Vary عدّى 105/105؛ الرد يختلف حسب Origin فلازم
  // الكاش الوسيط يعرف إنه ما يشاركش رد أصل مسموح مع أصل تاني.
  const res = await worker.fetch(new Request('https://x.test/api/board', {
    headers: { Origin: 'https://example.test' },
  }), { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', ALLOWED_ORIGIN: 'https://example.test' });
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://example.test');
  assert.equal(res.headers.get('vary'), 'Origin, Authorization', 'Vary غائب من رد CORS');
});

test('حارس الخطة: أصل CORS يبدأ بالمسموح ويلحقه نطاق غريب مرفوض', async () => {
  // طفرة 10:56: startsWith بدل التطابق التام عدّت 113/113، وأصل مثل
  // المسموح.evil.example كان هياخد Access-Control-Allow-Origin.
  const envC = { VIEW_TOKEN: 'v-test', ALLOWED_ORIGIN: 'https://example.test' };
  for (const method of ['GET', 'OPTIONS']) {
    const res = await worker.fetch(new Request('https://x.test/api/board', {
      method, headers: { Origin: 'https://example.test.evil.example' },
    }), envC);
    assert.equal(res.headers.get('access-control-allow-origin'), null,
      `أصل بادئة ${method} أخد سماح CORS`);
  }
});

test('حارس الخطة: جسم JSON بايظ في التسجيل 400 بلا كتابة', async () => {
  // طفرة 10:56: رد 200 {ok:true} على جسم بايظ عدّى؛ نجاح وهمي بلا كتابة.
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: '{مش json',
  }), { ADMIN_TOKEN: 'a-test', DB: fake.DB });
  assert.equal(res.status, 400);
  assert.equal(fake.writes.length, 0, 'جسم بايظ كتب في القاعدة');
});

test('حارس الخطة: رابط المشرف في قائمة البوت للمحرر بس مش للمشاهد', async () => {
  // طفرة 10:56: ظهور #admin= لـcanView بدل canEdit عدّى، والمشاهد كان
  // هيستلم توكن المشرف كاملًا في رابط القائمة.
  const { handleUpdate } = await import('../src/bot.js');
  const menuOf = async (fromId) => {
    const fake = fakeDb();
    const sent = [];
    const fetchFn = async (url, init) => {
      sent.push(init.body);
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
        headers: { 'content-type': 'application/json' },
      });
    };
    await handleUpdate(
      { message: { from: { id: fromId }, chat: { id: fromId, type: 'private' }, text: '/start' } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB,
        BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: 'tok-secret-test' },
      fetchFn);
    return sent.join('\n');
  };
  const viewerMenu = await menuOf(555);
  assert.ok(!viewerMenu.includes('#admin=') && !viewerMenu.includes('tok-secret-test'),
    'قائمة المشاهد فيها رابط/توكن المشرف');
  assert.ok((await menuOf(999)).includes('#admin=tok-secret-test'),
    'قائمة المالك فقدت رابط المشرف');
});

test('حارس الخطة: البوت صامت في المحادثات الجماعية فلا يتسرب رابط المشرف', async () => {
  // تدريب 10:56: /start من المالك في مجموعة كانت تبعت القائمة برابط
  // #admin= لكل الأعضاء؛ صلاحية المرسل لا تكفي وجمهور المحادثة أوسع.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: -100999, type: 'supergroup' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB,
      BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: 'tok-secret-test' },
    fetchFn);
  assert.equal(result.reason, 'group-chat');
  assert.equal(sends, 0, 'البوت رد في محادثة جماعية');
});

test('حارس الخطة: اسم adduser أطول من حد العرض مرفوض بلا كتابة', async () => {
  // تدريب 10:56: اسم 4050 حرفًا اتكتب وتأكيده 8291 حرفًا رفضته Telegram
  // فكل /users بعدها بايظة؛ الحد عند المنبع قبل الكتابة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
    headers: { 'content-type': 'application/json' },
  });
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: `/adduser 123456789 ${'س'.repeat(100)} admin` } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.ok(!fake.writes.some((w) => w.sql.includes('INSERT INTO telegram_users')),
    'اسم فوق الحد اتكتب في القاعدة');
});

test('حارس الخطة: تبديل دور مستخدم لا يطال مالكًا مسجلًا في القاعدة', async () => {
  // طفرة 10:56: حذف AND role != 'owner' من urole عدّى، ومالك DB كان
  // قابلًا للتخفيض لـviewer بضغطة زر.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'ugen:555', value: '0' }] });
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
    headers: { 'content-type': 'application/json' },
  });
  await handleUpdate(
    { callback_query: { id: 'cb-role', from: { id: 999 }, data: 'urole:555:viewer:0',
      message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const w = fake.writes.find((x) => x.sql.includes('UPDATE telegram_users'));
  // الحارس بقى CAS بالدور المتوقع (01:56): صف owner لا يطابق viewer/admin
  // المتوقع أصلًا، فلا يُخفَّض ولا يُرقّى بزر قديم.
  assert.ok(w?.sql.includes('replace(role, char(65345)') && w.sql.includes(') = ?'), `حارس مالك DB غائب: ${w?.sql}`); // حارس دور مطبّع fullwidth كـroleOf (09:56)
  assert.equal(w?.args.at(-1), 'admin', 'الدور المتوقع مش عكس المستهدف');
});

test('حارس الخطة: vis بمفتاح خارج عناصر الإظهار مرفوض بلا كتابة', async () => {
  // طفرة 11:26: تعطيل فحص VISIBILITY_ITEMS عدّى، فالمالك (أو زر مزور
  // باسمه) يكتب أي مفتاح إعدادات مثل start_date عبر vis:.
  const { handleUpdate } = await import('../src/bot.js');
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
    headers: { 'content-type': 'application/json' },
  });
  for (const key of ['start_date', 'title']) {
    const fake = fakeDb();
    const result = await handleUpdate(
      { callback_query: { id: 'cb-vis-bad', from: { id: 999 }, data: `vis:${key}`,
        message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    assert.equal(result.reason, 'bad-setting', `vis:${key} ما اترفضش`);
    assert.equal(fake.writes.filter((w) => w.sql.includes('settings')).length, 0,
      `vis:${key} كتب في الإعدادات`);
  }
});

test('حارس الخطة: /adduser لا يصنع مالكًا', async () => {
  // طفرة 11:26: إضافة owner لregex الدور عدّت، فأمر إضافة عادي يصنع
  // مالك قاعدة بيانات بكل الصلاحيات.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
    headers: { 'content-type': 'application/json' },
  });
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/adduser 123456789 فلان owner' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const added = fake.writes.find((w) => w.sql.startsWith('INSERT INTO telegram_users'));
  assert.ok(!added || added.args[2] !== 'owner',
    `/adduser صنع مالكًا: ${JSON.stringify(added?.args)}`);
});

test('حارس الخطة: إعادة إضافة مستخدم لا تغيّر تفعيله وزر المجموعة يُرد عليه فارغًا', async () => {
  // طفرة 11:56: active=0 في ON CONFLICT عدّت فإعادة الإضافة تعطّل بدل
  // التفعيل؛ ومراجعة 11:56: زر مجموعة بلا answerCallbackQuery يعلق.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 555001 مشاهد viewer' } }, envBot, fetchFn);
  const upsert = fake.writes.find((w) => w.sql.includes('telegram_users'));
  assert.ok(upsert, 'كتابة إضافة المستخدم غائبة');
  // تدريب 15:26: إعادة إضافة معطّل للترقية/التسمية كانت تحييه صامتًا؛
  // فرع التعارض لا يلمس active أصلًا (الإنشاء الجديد يبدأ نشطًا).
  assert.doesNotMatch(upsert.sql.split('ON CONFLICT')[1], /active\s*=/, 'إعادة الإضافة تغيّر حالة التفعيل');

  calls.length = 0;
  const res = await handleUpdate(
    { callback_query: { id: 'cb-group', from: { id: 999 }, data: 'menu',
      message: { message_id: 7, chat: { id: -100, type: 'supergroup' } } } },
    envBot, fetchFn);
  assert.equal(res.reason, 'group-chat');
  assert.equal(calls.length, 1, 'زر المجموعة لم يتلق ردًا واحدًا فارغًا');
  assert.ok(calls[0].url.endsWith('/answerCallbackQuery'));
  assert.equal(calls[0].body.text, undefined, 'رد زر المجموعة يحمل نصًا');
});

test('حارس الخطة: أوامر البوت ترفض وسائط زائدة بدل تجاهلها', async () => {
  // مراجعة 11:56: /today <تاريخ> كان يفتح النهاردة فيُسجَّل على يوم
  // غير المقصود؛ الأمر بوسيط زائد يقع لقائمة الاختيار لا لشاشة تسجيل.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/today 2026-12-28' } }, envBot, fetchFn);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].text, /سجّل|حاضر/, '/today بوسيط فتح شاشة تسجيل');
});

test('حارس الخطة: بداية النهاردة وحد اسم 64 ومسافة أصل CORS', async () => {
  // طفرات 12:26 التسربت: startDate<today تجاهل بداية النهاردة،
  // واسم 64 بالضبط اترفض بـ>=، وحذف trim من ALLOWED_ORIGIN عدّى.
  const { handleUpdate } = await import('../src/bot.js');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
  const fake = fakeDb({ settingsRows: [{ key: 'start_date', value: today }] });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate({ callback_query: { id: 'cb-old', from: { id: 999 },
    data: 'set:2020-01-01:1:absent', message: { message_id: 8, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  sent.length = 0;
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/board' } }, envBot, fetchFn);
  assert.match(sent[0].text, /سليم:[^\n]*السلسلة: 18/, 'بداية النهاردة اتجاهلت وحُسب غياب قديم');

  const before = fake.writes.filter((w) => w.sql.includes('telegram_users')).length;
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: `/adduser 555002 ${'أ'.repeat(64)} viewer` } }, envBot, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, before + 1,
    'اسم 64 حرفًا اترفض');
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: `/adduser 555003 ${'أ'.repeat(65)} viewer` } }, envBot, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, before + 1,
    'اسم 65 حرفًا اتقبل');

  const cors = await worker.fetch(new Request('https://x.test/api/board?view=v-test', {
    headers: { Origin: 'https://example.pages.dev' },
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', ALLOWED_ORIGIN: ' https://example.pages.dev ', DB: fake.DB });
  assert.equal(cors.headers.get('access-control-allow-origin'), 'https://example.pages.dev',
    'مسافة حول ALLOWED_ORIGIN عطّلت CORS');
});

test('حارس الخطة: رد Telegram بلا ok يرمي وpreflight المرفوض 403', async () => {
  // طفرتا 12:56 تسربتا: !data?.ok ← data?.ok===false عدّى ردًا فارغًا
  // كنجاح، و204 بدل 403 للـOPTIONS المرفوض عدّى لأن CORS اتفحص بالهيدرز بس.
  const { tg } = await import('../src/bot.js');
  const emptyFetch = async (url, init) => new Response('<html>proxy</html>', { status: 200 });
  await assert.rejects(() => tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', {}, emptyFetch),
    /failed/, 'رد Telegram غير JSON اتحسب نجاحًا');
  const noOkFetch = async (url, init) => new Response(JSON.stringify({ result: {} }), {
    headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', {}, noOkFetch),
    /failed/, 'رد Telegram بلا ok اتحسب نجاحًا');
  const denied = await worker.fetch(new Request('https://x.test/api/board', {
    method: 'OPTIONS', headers: { Origin: 'https://evil.example' },
  }), env);
  assert.equal(denied.status, 403, 'preflight من أصل مرفوض ما رجعش 403');
});

test('حارس الخطة: إعدادات إظهار بقيم غير 1/true مخفية وتسجيل المستقبل مرفوض', async () => {
  // طفرة 13:26 تسربت: raw !== '0' كانت هتظهر ما أخفاه المالك عند أي
  // قيمة تالفة. التنفيذ سلوكي بقاعدة وهمية مش نصي.
  const { getSettings } = await import('../src/bot.js');
  const db = { prepare: () => ({ async all() { return { results: [
    { key: 'showStreaks', value: 'false' },
    { key: 'showTable', value: 'garbage' },
    { key: 'showRecordCard', value: '1' },
  ] }; } }) };
  const settings = await getSettings({ DB: db });
  assert.deepEqual(
    [settings.showStreaks, settings.showTable, settings.showRecordCard],
    [false, false, true], 'قيمة إظهار غير 1/true ظهرت للمشاهدين');
  // ملحوظة طفرات 13:26: الخادم كان بيقبل تسجيل يوم لسه جاي.
  const future = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' },
    body: JSON.stringify({ date: '2999-01-01', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(future.status, 400, 'تسجيل مستقبلي من API اتقبل');
});

test('حارس الخطة: حالة غير معروفة ما تضخّمش السلسلة كحاضر مؤقت', async () => {
  // مراجعة 13:26 بالتنفيذ: 'presnet' كانت بتتحسب +1 مؤقت زي الفجوة.
  const { computeStreak } = await import('../../shared/streaks.js');
  const r = computeStreak(5, ['present', 'presnet', 'present']);
  assert.equal(r.streak, 7, 'قيمة مجهولة ضخّمت السلسلة');
  assert.equal(r.provisional, true, 'قيمة مجهولة ما اتعلمتش مؤقتة');
});

test('حارس الخطة: Bearer غير حساس لحالة الأحرف وview المكرر مرفوض', async () => {
  // طفرة 14:26: حذف علم i عدّى. وتدريب 14:26: view مكرر كان الأول-يكسب.
  const { DB } = fakeDb();
  const envB = { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB };
  for (const scheme of ['bearer', 'BEARER', 'BeArEr']) {
    const res = await worker.fetch(new Request('https://x.test/api/board', {
      headers: { authorization: `${scheme} a-test` },
    }), envB);
    assert.equal(res.status, 200, `مخطط ${scheme} اترفض`);
  }
  for (const q of ['view=wrong&view=v-test', 'view=v-test&view=wrong', 'view=v-test&view=v-test']) {
    const res = await worker.fetch(new Request(`https://x.test/api/board?${q}`), envB);
    assert.equal(res.status, 400, `view مكرر عدّى: ${q}`);
  }
});

test('حارس الخطة: غياب chat.type رفض وشاشة تسجيل المستقبل مرفوضة', async () => {
  // تدريب 14:26: غياب type بعت رابط المشرف؛ مراجعة 14:26: rec مستقبلي.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const noType = await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: -100123456 }, text: '/start' } }, envBot, fetchFn);
  assert.equal(noType.reason, 'group-chat', 'محادثة بلا type عدّت كخاصة');
  assert.equal(sent.length, 0, 'اتبعت حاجة لمحادثة بلا type');
  const future = await handleUpdate(
    { callback_query: { id: 'cb-f', from: { id: 999 }, data: 'rec:2999-01-01',
      message: { message_id: 9, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  // مستقبل البوت صار شاشة مسح تصحيحي فقط (مراجعة 10:26) لا رفضًا:
  // السجل المستقبلي المسموم له مخرج، وأزرار حاضر/غائب غائبة.
  assert.equal(future.handled, true, 'شاشة مسح مستقبلي في البوت مرفوضة');
  assert.ok(!JSON.stringify(sent.at(-1).reply_markup ?? {}).includes('حاضر ✓'),
    'شاشة المستقبل فيها زر حاضر');
});

test('حارس الخطة: تغيير يوم مسجل يكتب القيمة الجديدة وnormalizeStatus نصي فقط', async () => {
  // طفرة 14:26: status = records.status عدّت؛ الـfake لازم يطبّق دلالة
  // excluded فعليًا: من غير excluded.status في SQL القيمة القديمة تفضل.
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
    headers: { 'content-type': 'application/json' },
  });
  const { handleUpdate } = await import('../src/bot.js');
  const press = (data) => handleUpdate(
    { callback_query: { id: 'cb2', from: { id: 999 }, data,
      message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  await press('set:2026-12-28:1:present');
  await press('set:2026-12-28:1:absent:0:p');
  const insertSql = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).at(-1).sql;
  assert.match(insertSql, /status\s*=\s*excluded\.status/,
    'تغيير يوم مسجل ما بيكتبش القيمة الجديدة في SQL');
  assert.equal(fake.records['2026-12-28'][1], 'absent');
  const { normalizeStatus } = await import('../../shared/streaks.js');
  assert.equal(normalizeStatus(['present']), null, 'قيمة ملفوفة عدّت كحالة');
  assert.equal(normalizeStatus({ toString: () => 'present' }), null);
  assert.equal(normalizeStatus('present'), 'present');
});

test('حارس الخطة: missing/future وتاريخ قبل البداية مرفوضون بلا كتابة', async () => {
  // طفرة 15:26: قبول status:'missing' في API عدّى خضراء وكتب في القاعدة،
  // وتدريب 15:26: تاريخ 1026 سمّم السلاسل. الرفض في طبقة الكتابة نفسها.
  const fake = fakeDb();
  const envRec = { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', DB: fake.DB };
  const post = (body) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a' },
    body: JSON.stringify(body),
  }), envRec);
  for (const status of ['missing', 'future']) {
    const res = await post({ date: '2026-12-28', participantId: 1, status });
    assert.equal(res.status, 400, `status ${status} اتقبل في API`);
  }
  const early = await post({ date: '1026-12-29', participantId: 1, status: 'present' });
  assert.equal(early.status, 400, 'تاريخ قبل بداية المبادرة اتقبل');
  assert.deepEqual(fake.writes, [], 'حصلت كتابة رغم الرفض');
  const { recordStatus } = await import('../src/bot.js');
  assert.equal(await recordStatus(envRec, { date: '2026-12-28', participantId: 1, status: 'missing' }), false);
  assert.equal(await recordStatus(envRec, { date: '2026-12-21', participantId: 1, status: 'present' }), 'before-start');
  assert.deepEqual(fake.writes, [], 'recordStatus كتب رغم الحارس');
});

test('حارس الخطة: يوم بداية المبادرة نفسه قابل للتسجيل واليوم قبله مرفوض', async () => {
  const fake = fakeDb();
  const envB = { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', DB: fake.DB };
  const rec = (date) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a' },
    body: JSON.stringify({ date, participantId: 1, status: 'present' }),
  }), envB);
  assert.equal((await rec('2026-12-21')).status, 400, 'قبل البداية لازم يترفض');
  assert.equal((await rec('2026-12-22')).status, 200, 'يوم البداية نفسه حد شامل (طفرة 16:26)');
  assert.equal(fake.records['2026-12-22'][1], 'present');
});

test('حارس الخطة: توكن المشرف في ?view= مرفوض وعنوان فارغ يرجع للافتراضي', async () => {
  // طفرتا 16:56 تسربتا: قبول ADMIN في بارامتر المشاهدة، و?? بدل ||
  // فيمر عنوان '' من القاعدة لرد API ونص البوت.
  const asView = await worker.fetch(
    new Request('https://x.test/api/board?view=admin-secret'), env);
  assert.equal(asView.status, 401, 'توكن المشرف اتقبل في رابط المشاهدة');
  const { getSettings } = await import('../src/bot.js');
  const db = { prepare: () => ({ async all() { return { results: [{ key: 'title', value: '' }] }; } }) };
  assert.equal((await getSettings({ DB: db })).title, 'مبادرة رجال الفجر',
    'عنوان فارغ من القاعدة عدى كما هو');
  // عنوان مسافات فقط كان يفرّغ العنوان في البوت ويرجع للافتراضي في الموقع (17:26).
  const dbSpaces = { prepare: () => ({ async all() { return { results: [{ key: 'title', value: '   ' }] }; } }) };
  assert.equal((await getSettings({ DB: dbSpaces })).title, 'مبادرة رجال الفجر',
    'عنوان مسافات من القاعدة عدى كما هو');
});

test('حارس الخطة: /adduser يرفض رقم البوت نفسه بلا كتابة', async () => {
  // تدريب 16:56: نسخ رقم البوت من BotFather اتضاف admin ودخل التذكيرات.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/adduser 424242424 البوت admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:test-secret', DB: fake.DB }, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, 0,
    'رقم البوت اتكتب مستخدمًا');
  assert.ok(sent.some((m) => String(m.text).includes('رقم البوت نفسه')),
    'الرفض بلا رسالة صريحة');
});

test('حارس الخطة: الكل حاضر قبل بداية المبادرة صفر كتابة وبلا نجاح معلن', async () => {
  // مراجعة 17:56 بمحاكاة: all:2026-12-21 كتب صفرًا وأعلن «اتسجل الكل حاضر».
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(options?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const result = await handleUpdate(
    { callback_query: { id: 'cb-early', from: { id: 999 }, data: 'all:2026-12-21',
      message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
    envBot, fetchFn);
  assert.equal(result.reason, 'bad-date', 'الكل حاضر قبل البداية ما اترفضش كتاريخ');
  assert.equal(fake.writes.length, 0, 'الكل حاضر قبل البداية كتب شيئًا');
  const answer = calls.find((c) => c.url.endsWith('/answerCallbackQuery'));
  assert.doesNotMatch(answer?.body.text ?? '', /اتسجل الكل حاضر/,
    'نجاح معلن بلا كتابة قبل بداية المبادرة');
});

test('حارس الخطة: مخطط D1 يقبل base_streak صفر ويرفض السالب فعليًا', async () => {
  // طفرة 17:56: CHECK (base_streak > 0) تسربت؛ صفر سلسلة مشارك جديد شرعي.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare('INSERT INTO participants (name, base_streak, sort) VALUES (?, 0, 9)').run('جديد');
  assert.throws(
    () => db.prepare('INSERT INTO participants (name, base_streak, sort) VALUES (?, -1, 10)').run('فاسد'),
    /CHECK/, 'base_streak سالب اتقبل في المخطط');
  db.close();
});

test('حارس الخطة: فشل cron يرفض waitUntil وتسميات vis مربوطة بمفاتيحها', async () => {
  // طفرة 18:56: حذف catch الـcron تسرب، وبحث 18:56: ابتلاعه يخلي
  // Cloudflare تسجل التشغيلة الفاشلة نجاحًا؛ فالرفض بعد اللوج هو العقد.
  let waited;
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    await worker.scheduled({ cron: '0 * * * *' }, { DB: { prepare() { throw new Error('d1 down'); } } },
      { waitUntil: (p) => { waited = p; } });
    await assert.rejects(waited, /d1 down/, 'فشل cron اتبتلع فهيتسجل نجاحًا عند المنصة');
  } finally {
    console.error = origError;
  }
  assert.ok(errors.some((e) => e.includes('reminders error')), 'فشل cron بلا لوج');
  // طفرة 18:56: تبديل تسميتي showTable/showRecordCard تسرب.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push({ method: String(url).split('/').pop(), body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { callback_query: { id: 'cb-vis-screen', from: { id: 999 }, data: 'vis',
      message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const edit = sent.find((m) => m.method === 'editMessageText');
  const pairs = edit.body.reply_markup.inline_keyboard.flat()
    .map((b) => [b.text.split(':')[0], b.callback_data]);
  // جيل الشاشة الأولى زمني مهيّأ لا صفر (تدريب 19:26): التسمية مربوطة
  // بمفتاحها والجيل واحد موجب في الأزرار الثلاثة.
  const gens = pairs.slice(0, 3).map(([, data]) => data.split(':')[3]);
  assert.deepEqual(pairs.slice(0, 3).map(([label, data]) => [label, data.split(':').slice(0, 3).join(':')]),
    [['السلاسل', 'vis:showStreaks:0'], ['الجدول', 'vis:showTable:0'],
      ['بطاقة التسجيل', 'vis:showRecordCard:0']],
    'تسمية زر إظهار/إخفاء مش مربوطة بمفتاحها');
  assert.ok(gens.every((g) => /^\d+$/.test(g) && Number(g) > 0) && new Set(gens).size === 1,
    'جيل شاشة الإظهار صفر أو مختلف بين الأزرار');
});

test('حارس الخطة: توكن مزاح +128 لكل حرف مرفوض وتساوي توكني المشاهدة والمشرف يقفل التسجيل', async () => {
  // طفرة safeEqual بـ%128 عدّت 167/167: حرف +128 يطابق الأصلي في المقارنة
  // المكسورة (طفرة 19:26). التوكنات هنا ASCII فالإزاحة بره ASCII.
  const shift = (s) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) + 128)).join('');
  const board = await worker.fetch(
    new Request(`https://x.test/api/board?view=${encodeURIComponent(shift(env.VIEW_TOKEN))}`), env);
  assert.equal(board.status, 401, 'توكن مشاهدة مزاح +128 اتقبل');
  const record = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${shift(env.ADMIN_TOKEN)}` },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(record.status, 401, 'توكن مشرف مزاح +128 اتقبل');
  // تدريب 19:26 منفذ: VIEW_TOKEN=ADMIN_TOKEN خلّى توكن المشاهدة المنشور
  // يسجّل بـ200. الفشل المغلق 503 وصفر كتابات.
  const fake = fakeDb();
  const same = { VIEW_TOKEN: 'same-secret', ADMIN_TOKEN: 'same-secret', DB: fake.DB };
  const blocked = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer same-secret' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), same);
  // الرد يطابق رفض توكن غلط حرفيًا: 503 الصريحة كانت عرّافًا قبل
  // المصادقة يؤكد أن التوكن المنشور هو توكن التسجيل (تدريب 22:56).
  assert.equal(blocked.status, 401, 'تساوي التوكنين ما قفلش التسجيل أو كشف نفسه');
  assert.equal((await blocked.json()).error, 'غير مصرح بالتسجيل.',
    'رسالة تساوي التوكنين تفرّق عن رفض التوكن الغلط');
  assert.equal(fake.writes.length, 0, 'تساوي التوكنين كتب تسجيلًا');
});

test('حارس الخطة: /adduser يرفض رقم تيليجرام 16 خانة بلا كتابة', async () => {
  // تدريب 19:26 منفذ: 9007199254740992 اتخزن 9007199254740992 مع رسالة
  // نجاح، فالشخص الحقيقي يترفض للأبد والتذكير يروح لرقم غلط.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/adduser 9007199254740992 سليم admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, 0,
    'رقم 16 خانة اتكتب مقربًا لشخص آخر');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('الصيغة')),
    'رفض الرقم الطويل بلا رسالة صيغة واضحة');
});

test('حارس الخطة: رقم البوت مالكًا مرفوض وأمر بوت آخر وتاريخ بلاحقة بلا كتابة', async () => {
  // مراجعة/تدريب 19:54: OWNER_TELEGRAM_ID = رقم البوت كان مالكًا ومستقبل
  // تذكير، و/adduser@OtherBot كان يمنح admin، وrecordStatus يقبل تاريخًا بلاحقة.
  const { getBotUser, recordStatus, handleUpdate } = await import('../src/bot.js');
  const { reminderRecipients } = await import('../src/reminders.js');
  const fake = fakeDb();
  const botEnv = { OWNER_TELEGRAM_ID: '777000', BOT_TOKEN: '777000:x', DB: fake.DB };
  assert.equal(await getBotUser(botEnv, 777000), null, 'البوت نفسه بقى مالكًا');
  assert.deepEqual(await reminderRecipients(botEnv), [], 'التذكير يروح للبوت نفسه');
  assert.equal(await recordStatus({ DB: fake.DB },
    { date: '2026-12-28x', participantId: 1, status: 'present', updatedBy: 'test' }), false,
    'تاريخ بلاحقة اتقبل في طبقة الكتابة');
  assert.equal(fake.writes.length, 0, 'تاريخ فاسد كتب سجلًا');
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/adduser@OtherBot 123456789 اختبار admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '777000:x', DB: fake.DB }, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, 0,
    'أمر موجه لبوت آخر منح صلاحية هنا');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('بوت تاني')),
    'رفض أمر البوت الآخر بلا رسالة واضحة');
});

test('حارس الخطة: upsert التسجيل والمستخدم يحدّث كل الحقول وnot-modified صامت', async () => {
  // طفرات 20:26 الست تسربت: حذف updated_by من upsert السجل يسيب «مين
  // سجّل» قديمًا، وحذف role من upsert المستخدم يتجاهل تخفيض admin
  // صامتًا ورسالة النجاح تكذب، وحذف رجوع not-modified يكرر الرسالة.
  const { handleUpdate, recordStatus } = await import('../src/bot.js');
  const fake = fakeDb();
  assert.equal(await recordStatus({ DB: fake.DB },
    { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'telegram:999' }), true);
  const recWrite = fake.writes.find((w) => w.sql.startsWith('INSERT INTO records'));
  for (const field of ['status', 'updated_by', 'updated_at']) {
    assert.ok(recWrite.sql.includes(`${field} = excluded.${field}`),
      `upsert السجل لا يحدّث ${field} عند التعارض`);
  }
  const methods = [];
  const fetchFn = async (url, init) => {
    const method = String(url).split('/').pop();
    methods.push(method);
    if (method === 'editMessageText') {
      return new Response(JSON.stringify(
        { ok: false, description: 'Bad Request: message is not modified' }),
        { headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/adduser 999003 اسم تجريبي viewer' } }, envBot, fetchFn);
  const userWrite = fake.writes.find((w) => w.sql.includes('INSERT INTO telegram_users'));
  for (const field of ['display_name', 'role', 'can_edit']) {
    assert.ok(userWrite.sql.includes(`${field} = excluded.${field}`),
      `upsert المستخدم لا يحدّث ${field} عند إعادة الإضافة`);
  }
  assert.ok(!userWrite.sql.split('ON CONFLICT')[1].includes('active'), 'upsert يلمس active عند التعارض');
  methods.length = 0;
  await handleUpdate(
    { callback_query: { id: 'cb-same', from: { id: 999 }, data: 'menu',
      message: { message_id: 12, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(!methods.includes('sendMessage'),
    `ضغطة تعيد نفس الشاشة بعتت رسالة مكررة: ${methods}`);
});

test('حارس الخطة: هوية ضاغط الزر من callback.from وtg ترسل POST وهوية cron', async () => {
  // طفرات/مراجعة 20:56: تجهيزات callback بلا message.from أخفت أولوية
  // هوية خاطئة (message.from هو البوت نفسه)، ومحاكيات tg تجاهلت method
  // فـGET مع جسم عدّى، وscheduled لا يتحقق من هوية الـcron.
  const { handleUpdate, tg } = await import('../src/bot.js');
  const fake = fakeDb();
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '111:secret', DB: fake.DB };
  await handleUpdate({ callback_query: { id: 'cb-real', from: { id: 999 }, data: 'menu',
    message: { message_id: 7, from: { id: 111, is_bot: true }, chat: { id: 999, type: 'private' } } } },
  envBot, fetchFn);
  assert.ok(!calls.some((c) => String(c.body.text ?? '').includes('مش مسجل')),
    'هوية الضاغط اتاخدت من message.from (البوت) فرفضت المالك');
  calls.length = 0;
  await tg(envBot, 'sendMessage', { chat_id: 999, text: 'اختبار' }, fetchFn);
  assert.equal(calls[0].init.method, 'POST', 'tg لا ترسل POST');
  assert.match(calls[0].init.headers['content-type'], /application\/json/);
  assert.ok(calls[0].url.endsWith('/sendMessage'));
  assert.deepEqual(calls[0].body, { chat_id: 999, text: 'اختبار' });
  // cron غريب: صفر لمس لقاعدة البيانات (DB ترمي لو اتلمست)
  const boomDb = { prepare() { throw new Error('DB touched'); } };
  // ومن فحص 04:56: cron مجهول يرمي بصوت (تعبير مكافئ معدّل من اللوحة
  // كان يوقف التذكير بنجاح صامت) مع صفر لمس لقاعدة البيانات.
  await assert.rejects(
    () => worker.scheduled({ cron: '*/5 * * * *' }, { DB: boomDb }, { waitUntil() { throw new Error('waitUntil'); } }),
    /unknown cron/);
});

test('حارس الخطة: إعادة تشغيل المخطط لا تمسح تعديلات المالك وurole يمنح التسجيل فعليًا', async () => {
  // طفرتا 21:26: INSERT OR REPLACE في البذرة رجّع base_streak والإخفاء
  // لقيم البذرة عند أي إعادة تطبيق، وcan_edit في urole بقى صفرًا عند
  // الترقية فالمشرف بالاسم لا يسجل؛ الـfake لا ينفذ SQL فالاتنين تسربا.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  db.prepare('UPDATE participants SET base_streak = 99, active = 0 WHERE id = 1').run();
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'showTable'").run();
  db.exec(schema); // إعادة تطبيق كاملة كما في الاستعادة
  assert.equal(db.prepare('SELECT base_streak FROM participants WHERE id = 1').get().base_streak, 99,
    'إعادة تشغيل المخطط مسحت base_streak المعدّل');
  assert.equal(db.prepare('SELECT active FROM participants WHERE id = 1').get().active, 0,
    'إعادة تشغيل المخطط أحيت مشاركًا معطّلًا');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'showTable'").get().value, '0',
    'إعادة تشغيل المخطط رجّعت إخفاء المالك لظهور');
  // محول D1 فوق SQLite حقيقي: SQL الـCASE يتنفذ فعلًا لا يُقرأ نصيًا
  const DB = {
    prepare(sql) {
      let args = [];
      return {
        bind(...a) { args = a; return this; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async run() {
          const r = db.prepare(sql).run(...args);
          return { meta: { changes: Number(r.changes) } };
        },
      };
    },
  };
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (999, 'مالك', 'owner', 1, 1, 1)").run();
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (555, 'مشاهد', 'viewer', 1, 0, 1)").run();
  const { handleUpdate } = await import('../src/bot.js');
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '111:secret', DB };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  db.prepare("INSERT INTO settings (key, value) VALUES ('ugen:555', '0')").run(); // صف جيل صفر: بلا صف الزر قديم (11:26)
  let pressData = 'urole:555:admin:0';
  const press = (id) => handleUpdate(
    { callback_query: { id, from: { id: 999 }, data: pressData,
      message: { message_id: 7, from: { id: 111, is_bot: true }, chat: { id: 999, type: 'private' } } } },
    envBot, fetchFn);
  await press('cb-promote');
  let row = db.prepare('SELECT role, can_edit FROM telegram_users WHERE telegram_id = 555').get();
  assert.equal(row.role, 'admin', 'الترقية لـadmin ما حصلتش');
  assert.equal(row.can_edit, 1, 'admin مترقّي بلا صلاحية تسجيل');
  pressData = 'urole:555:viewer:1'; // الجيل زاد بعد الترقية
  await press('cb-demote');
  row = db.prepare('SELECT role, can_edit FROM telegram_users WHERE telegram_id = 555').get();
  assert.equal(row.role, 'viewer', 'التخفيض لـviewer ما حصلش');
  assert.equal(row.can_edit, 0, 'viewer مخفّض لسه يقدر يسجل');
  db.close();
});

test('حارس الخطة: /board بوسائط مرفوض ومسح الناقص صادق والقائمة تتجدد', async () => {
  // فحص 21:56: طفرة تخفيف صرامة /board تسربت، ومسح ؟ على يوم ناقص أعلن
  // «اتسجل» بلا تغيير، وصلاحية جديدة ما كانتش تبان في قائمة قديمة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/board junk' } }, envBot, fetchFn);
  assert.ok(!sent.some((s) => /السلسلة/.test(s.body.text ?? '')), '/board بوسيط زائد عرض اللوحة');
  sent.length = 0;
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  const buttons = sent[0].body.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(buttons.includes('menu'), 'القائمة بلا زر تحديث يعيد قراءة الصلاحيات');
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'cb-none', from: { id: 999 },
    data: 'set:2026-12-28:1:none', message: { message_id: 9, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const toast = sent.find((s) => s.url.endsWith('/answerCallbackQuery'));
  assert.match(toast.body.text, /أصلًا ناقص/, 'مسح يوم ناقص أعلن تسجيلًا لم يحدث');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('DELETE FROM records')),
    'مسح يوم ناقص كتب DELETE عبثيًا');
  sent.length = 0;
  await handleUpdate({ message: { from: { id: 424242 }, chat: { id: 424242, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  assert.match(sent[0].body.text, /\/start/, 'رسالة الرفض لا تقول إعادة /start بعد الإضافة');
});

test('حارس الخطة: /adduser يرفض رقم موبايل ويقبل الدور بالعربي والأمر بعد علامة اتجاه', async () => {
  // تدريب 22:26 منفذ: رقم موبايل مصري سقط صفره ومنح معرّفًا مصادفًا
  // admin وتوكن المشرف؛ و«مشرف» بالعربي ابتُلع في الاسم ومنح viewer؛
  // وعلامة RLM قبل الأمر أسكتت التنفيذ برد قائمة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
  await handleUpdate(msg('/adduser 01001234567 أحمد admin'), envBot, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.includes('telegram_users')).length, 0,
    'رقم موبايل اتكتب مستخدمًا بصلاحية');
  assert.ok(sent.some((m) => String(m.text).includes('رقم موبايل')),
    'رفض رقم الموبايل بلا رسالة صريحة');
  sent.length = 0;
  await handleUpdate(msg('/adduser 555010 أحمد مشرف'), envBot, fetchFn);
  const arabicRole = fake.writes.find((w) => w.sql.includes('telegram_users'));
  assert.ok(arabicRole, 'إضافة بدور عربي ما اتكتبتش');
  assert.deepEqual(arabicRole.args.slice(0, 3), [555010, 'أحمد', 'admin'],
    'الدور العربي «مشرف» ابتُلع في الاسم أو منح دورًا أقل');
  sent.length = 0;
  await handleUpdate(msg('\u200F/adduser 555011 سليم مشاهد'), envBot, fetchFn);
  const rlm = fake.writes.filter((w) => w.sql.includes('telegram_users')).at(-1);
  assert.deepEqual(rlm.args.slice(0, 3), [555011, 'سليم', 'viewer'],
    'أمر بعد علامة اتجاه غير مرئية ما اتنفذش');
});

test('حارس الخطة: adduser يرفض موبايل دولي ومجموعات ويقبل مؤنث الدور ولاحقة البوت نفسه ومحارف داخل الأمر', async () => {
  // تدريب ومراجعة 22:56 منفذان: 20... منح admin كامنًا، وRLM لاحقة بعد
  // الدور أسقطت admin، و«مشرفة» ابتُلعت في الاسم، ورقم بمجموعات منح
  // المجموعة الأولى، و/add\u200Buser صمت، و@اسم البوت الصحيح رُفض.
  const { handleUpdate } = await import('../src/bot.js');
  const run = async (text, extra = {}) => {
    const fake = fakeDb(); const sent = [];
    const fetchFn = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
        { headers: { 'content-type': 'application/json' } });
    };
    await handleUpdate(
      { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB, ...extra }, fetchFn);
    return { writes: fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')), sent };
  };
  for (const bad of ['/adduser 201012345678 أحمد admin', '/adduser 12345 67890 أحمد admin']) {
    const r = await run(bad);
    assert.equal(r.writes.length, 0, `صيغة هاتف/مجموعات كتبت مستخدمًا: ${bad}`);
  }
  const fem = await run('/adduser 123456789 كارما مشرفة\u200F');
  assert.equal(fem.writes.length, 1, 'دور مؤنث مع RLM لاحقة لم يُكتب');
  assert.deepEqual(fem.writes[0].args.slice(1, 3), ['كارما', 'admin'],
    'مشرفة ابتُلعت في الاسم أو RLM اللاحقة أسقطت الدور');
  const own = await run('/adduser@FajrBot 123456780 سليم admin', { BOT_USERNAME: 'fajrbot' });
  assert.equal(own.writes.length, 1, 'لاحقة اسم البوت نفسه رُفضت');
  const other = await run('/adduser@OtherBot 123456781 سليم admin', { BOT_USERNAME: 'fajrbot' });
  assert.equal(other.writes.length, 0, 'أمر موجه لبوت آخر نُفذ');
  const zwsp = await run('/add\u200Buser 123456782 حسين viewer');
  assert.equal(zwsp.writes.length, 1, 'محرف غير مرئي داخل اسم الأمر أسكته');
});

test('حارس الخطة: دور ملتبس ومحارف تنسيق وأرقام عربية ومفاتيح JSON مكررة وwebhook فاسد', async () => {
  // تدريب ومراجعة وطفرات 23:26 منفذة: admin. و(admin) ومشرف وحده ومشرفًا
  // ابتُلعت في الاسم ومنحت viewer، ومحارف تنسيق أسقطت الدور، ومعرّف
  // بأرقام عربية فشل برسالة عامة، ومفاتيح JSON مكررة كتبت مشاركًا آخر،
  // وwebhook بجسم فاسد كان يرجع 200 بطفرة تسربت.
  const { handleUpdate } = await import('../src/bot.js');
  const run = async (text) => {
    const fake = fakeDb(); const sent = [];
    const fetchFn = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
        { headers: { 'content-type': 'application/json' } });
    };
    await handleUpdate(
      { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    return { writes: fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')), sent };
  };
  for (const bad of ['/adduser 123456789 أحمد admin.', '/adduser 123456790 سليم (admin)',
    '/adduser 123456791 مشرف', '/adduser 123456792 أحمد مشرفًا',
    '/adduser 123456793 أحمد \u061Cadmin', '/adduser 123456794 أحمد adm\u00ADin',
    '/adduser +201012345678 أحمد admin', '/adduser 00201012345678 أحمد admin']) {
    const r = await run(bad);
    assert.equal(r.writes.length, 0, `صيغة ملتبسة كتبت مستخدمًا بدور غلط: ${bad}`);
    assert.ok(r.sent.some((s) => /ما اتنفذش|ملتبسة|تنسيق|موبايل/.test(s.text ?? '')),
      `رفض بلا رسالة تسمي السبب: ${bad}`);
  }
  const arabicDigits = await run('/adduser ١٢٣٤٥٦٧٨٩ أحمد admin');
  assert.equal(arabicDigits.writes.length, 1, 'معرّف بأرقام عربية مشرقية رُفض');
  assert.deepEqual(arabicDigits.writes[0].args.slice(0, 3), [123456789, 'أحمد', 'admin'],
    'تطبيع الأرقام العربية غيّر قيمة المعرّف أو الدور');
  const almPrefix = await run('\u061C/adduser 123456795 حسين viewer');
  assert.equal(almPrefix.writes.length, 1, 'علامة ALM قبل الأمر أسكته');
  // مفاتيح مكررة في جسم التسجيل: 400 وصفر كتابات، والمهرب نفس المفتاح.
  const fake = fakeDb();
  const envDup = { VIEW_TOKEN: 'view-secret', ADMIN_TOKEN: 'admin-secret', DB: fake.DB };
  for (const raw of [
    '{"date":"2026-12-28","participantId":1,"status":"absent","participantId":2,"status":"present"}',
    '{"date":"2026-12-28","participantId":1,"status":"present","\\u0073tatus":"absent"}',
  ]) {
    const res = await worker.fetch(new Request('https://x.test/api/record', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' },
      body: raw,
    }), envDup);
    assert.equal(res.status, 400, 'مفتاح JSON مكرر عدّى وكتب آخر قيمة صامتًا');
  }
  assert.equal(fake.writes.filter((w) => w.sql.includes('records')).length, 0,
    'طلب بمفاتيح مكررة كتب سجلًا رغم الرفض');
  // webhook: جسم فاسد/مكرر بسر صحيح يُسقَط بـ200 (400 يدعو لإعادة
  // تسليم سام، مراجعة 04:56)، وبسر غلط 403 قبل أي تحليل.
  const hookEnv = { WEBHOOK_SECRET: 'hook-secret', DB: fakeDb().DB };
  const badJson = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
    body: 'not-json{',
  }), hookEnv);
  assert.equal(badJson.status, 200, 'webhook بجسم فاسد بعد مصادقة رجع غير 200 فيُعاد تسليمه');
  const dupHook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
    body: '{"update_id":1,"update_id":2}',
  }), hookEnv);
  assert.equal(dupHook.status, 200, 'webhook بمفاتيح مكررة بعد مصادقة رجع غير 200 فيُعاد تسليمه');
});

test('حارس الخطة: معرّف مجمع بأرقام عربية ودور قريب الصيغة ما يمنحوش صلاحية غلط', async () => {
  // مراجعة 23:56 منفذة: مجموعات عربية منحت صاحب المجموعة الأولى admin،
  // ودور بترقيم/اقتباس/تشكيل اتبتلع في الاسم واتمنح viewer صامتًا.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const text of [
    '/adduser ١٢٣٤٥ ٦٧٨٩٠ أحمد admin',
    '/adduser 12345 ٦٧٨٩٠ أحمد admin',
    '/adduser 555101 أحمد admin,',
    '/adduser 555102 أحمد «مشرف»',
    '/adduser 555103 أحمد مشرفٌ',
    '/adduser 555104 أحمد ادمن',
    '/adduser 555105 أحمد المشرف',
  ]) {
    await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }, envBot, fetchFn);
  }
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length, 0,
    'صيغة ملتبسة كتبت مستخدمًا');
  assert.equal(sent.length, 7, 'كل صيغة ملتبسة لازمها رد توضيح');
});

test('حارس الخطة: تعديل رسالة يرد صراحة وتكرار زر الإظهار بلا أثر إضافي ومرسل بوت مرفوض', async () => {
  // تدريب 23:56 منفذ: edited_message اتبتلع بصمت، ونفس تحديث vis اتسلم
  // مرتين فقلب مرتين وألغى ضغطة المالك. مراجعة 23:56: from.is_bot.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'visgen', value: '0' }] });
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const edited = await handleUpdate({ edited_message: { message_id: 5, chat: { id: 999, type: 'private' }, from: { id: 999 }, date: Math.floor(Date.now() / 1000), text: '/adduser 555123456 أحمد admin' } }, envBot, fetchFn);
  assert.equal(edited.reason, 'edited-message');
  assert.ok(sent.some((m) => /ما بيتنفذش/.test(m.text ?? '')), 'تعديل الرسالة بلا رد صريح');
  assert.equal(fake.writes.length, 0, 'تعديل الرسالة نفّذ كتابة');
  const dup = { update_id: 2002, callback_query: { id: 'cb1', from: { id: 999 }, data: 'vis:showTable:0:0', message: { message_id: 7, chat: { id: 999, type: 'private' } } } };
  await handleUpdate(dup, envBot, fetchFn);
  await handleUpdate(dup, envBot, fetchFn);
  const visWrites = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO settings'));
  // حجز update_id (تدريب 02:26) خلّى الإعادة بلا كتابة أصلًا: أقوى من
  // كتابة نفس القيمة المستهدفة مرتين.
  assert.deepEqual(visWrites.map((w) => w.args), [['showTable', '0']],
    'تكرار نفس التحديث كتب تاني أو قلب القيمة');
  const botSender = await handleUpdate({ message: { from: { id: 999, is_bot: true }, chat: { id: 999, type: 'private' }, text: '/board' } }, envBot, fetchFn);
  assert.equal(botSender.reason, 'bot-sender');
});

test('حارس الخطة: مجموعة معرّف مغلّفة واسم بسطر ودور قريب وBOARD_URL غلط لا تمنح ولا تسرب', async () => {
  // مراجعة وتدريب 00:26 منفذان: (67890) منحت صاحب المجموعة الأولى
  // admin، واسم بسطر جديد زوّر سطر مالك، وBOARD_URL على أصل مختلف
  // سلّم توكن المشرف، وصيغ دور قريبة اتبتلعت viewer.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const text of [
    '/adduser 555206 (67890) أحمد admin',
    '/adduser 555207 "67890" أحمد admin',
    '/adduser 555208 +67890 أحمد admin',
    '/adduser 555209 -67890 أحمد admin',
    '/adduser 555210 .67890 أحمد admin',
    '/adduser 555211 أحمد\n• زيزو — مالك (admin) — 999999999 admin',
    '/adduser 555212 أحمد المشرفة',
    '/adduser 555213 أحمد الأدمن',
    '/adduser 555214 أحمد admins',
    '/adduser 555215 أحمد المشرفين',
    '/adduser 555216 أحمد/admin',
    '/adduser 555217 أحمد #admin',
    '/adduser 555218 أحمد ✅admin',
  ]) {
    await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }, envBot, fetchFn);
  }
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length, 0,
    'صيغة ملتبسة كتبت مستخدمًا');
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { ...envBot, BOARD_URL: 'https://staging.example-board.test/', ALLOWED_ORIGIN: 'https://example.github.io', ADMIN_TOKEN: 'tok-secret' }, fetchFn);
  const urls = (sent.at(-1)?.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.url ?? '');
  assert.ok(!urls.some((u) => u.includes('tok-secret') || u.includes('staging.example-board.test')),
    'زر لوحة/مشرف على أصل مختلف عن ALLOWED_ORIGIN سرب التوكن');
});

test('حارس الخطة: رابط اللوحة فشل مغلق ومسار مثبّت وBOT_USERNAME بصيغة @', async () => {
  // تدريب+مراجعة 00:56: غياب ALLOWED_ORIGIN كان يسلّم توكن المشرف لأي
  // أصل، ومسار مشروع شقيق/userinfo/query عدّت خامًا، و@name كسر الأمر.
  const { safeBoardUrl, handleUpdate } = await import('../src/bot.js');
  const good = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test' };
  assert.equal(safeBoardUrl(good), 'https://example.test/fajr-board/');
  assert.equal(safeBoardUrl({ BOARD_URL: good.BOARD_URL }), null, 'غياب ALLOWED_ORIGIN فتح الرابط');
  assert.equal(safeBoardUrl({ ...good, BOARD_URL: 'https://example.test/other-project/' }), null, 'مسار شقيق استلم الرابط');
  assert.equal(safeBoardUrl({ ...good, BOARD_URL: 'https://user:pass@example.test/fajr-board/' }), null, 'userinfo عدّى');
  assert.equal(safeBoardUrl({ ...good, BOARD_URL: 'https://example.test/fajr-board/?view=secret' }), null, 'query عدّت');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: JSON.parse(init?.body ?? '{}').message_id ?? 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser@Fajr_Bot 555301 أحمد admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB, BOT_USERNAME: ' @fajr_bot ' }, fetchFn);
  assert.ok(fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users') && w.args[0] === 555301),
    'BOT_USERNAME بصيغة @ ومسافات كسر أمرًا موجهًا للبوت نفسه');
});

test('حارس الخطة: adduser لا يخفّض مالكًا مسجلًا في قاعدة البيانات', async () => {
  // مراجعة 00:56: زر تغيير الدور محمي من owner و/adduser كان يكتب فوقه.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 444444 مالك قاعدة' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users')),
    'adduser كتب فوق صف owner');
  assert.match(sent.at(-1)?.text ?? '', /مالك/, 'الرفض ما سمّاش سبب المالك');
});

test('حارس الخطة: تسجيل النهاردة مسموح وبكرة مرفوض وhttp وALLOWED_ORIGIN موحّدان', async () => {
  // طفرة 01:26: date >= النهاردة رفضت تسجيل اليوم نفسه وعدّت خضرا،
  // وhttp في BOARD_URL عدّى، وALLOWED_ORIGIN بشرطة أخيرة كسر CORS
  // بينما زر البوت شغال (تدريب ومراجعة 01:26).
  const { cairoNowParts, safeBoardUrl } = await import('../src/bot.js');
  const fake = fakeDb();
  const envT = { VIEW_TOKEN: 'view-secret', ADMIN_TOKEN: 'admin-secret', DB: fake.DB,
    ALLOWED_ORIGIN: 'https://example.test/', BOARD_URL: 'https://example.test/fajr-board/' };
  const today = cairoNowParts().date;
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const post = (date) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + 'admin-secret', origin: 'https://example.test' },
    body: JSON.stringify({ date, participantId: 1, status: 'present' }),
  }), envT);
  const okRes = await post(today);
  assert.equal(okRes.status, 200, 'تسجيل النهاردة اترفض');
  assert.equal(okRes.headers.get('access-control-allow-origin'), 'https://example.test',
    'شرطة ALLOWED_ORIGIN الأخيرة كسرت CORS');
  assert.equal((await post(tomorrow)).status, 400, 'تسجيل بكرة عدّى');
  assert.equal(safeBoardUrl({ ...envT, BOARD_URL: 'http://example.test/fajr-board/' }), null,
    'رابط لوحة http عدّى لزر البوت');
  assert.equal(safeBoardUrl({ BOARD_URL: 'http://localhost/fajr-board/', ALLOWED_ORIGIN: 'http://localhost' }), null,
    'رابط لوحة http على localhost عدّى بتوكن المشرف');
  assert.equal(safeBoardUrl({ ...envT, ALLOWED_ORIGIN: 'https://example.test/fajr-board/' }), null,
    'ALLOWED_ORIGIN بمسار عدّى عند البوت ويرفضه CORS');
  const pre = await worker.fetch(new Request('https://x.test/api/board', {
    method: 'OPTIONS', headers: { origin: 'https://example.test' },
  }), { ...envT, ALLOWED_ORIGIN: 'https://example.test/fajr-board/' });
  assert.equal(pre.status, 403, 'ALLOWED_ORIGIN بمسار عدّى عند CORS');
});

test('حارس الخطة: كلمة دور غير أخيرة واسم ترقيم في adduser بلا كتابة', async () => {
  // مراجعة 01:26 منفذة: قصد admin واضح اتبتلع viewer واسم --- منح admin.
  const { handleUpdate } = await import('../src/bot.js');
  for (const text of ['/adduser 555401 أحمد admin شكرًا', '/adduser 555402 admin أحمد',
    '/adduser 555403 --- admin']) {
    const fake = fakeDb();
    const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
    await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users')),
      `adduser كتب رغم الغموض: ${text}`);
  }
});

test('حارس الخطة: إعادة تسليم زر تعطيل لا تفعّل وتاريخ إعداد فاسد لا يضخم وأمر بوسائط صريح', async () => {
  // تدريب/مراجعة 01:56 منفذة: uactive قلب أعمى، start_date=1026 سلسلة
  // 365269، و/board please ابتلع في القائمة العامة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'ugen:555', value: '0' }] });
  const envT = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envT, fetchFn);
  await press('uactive:555:0:0');
  await press('uactive:555:0:0'); // إعادة تسليم: نفس القيمة المستهدفة
  const writes = fake.writes.filter((x) => x.sql.includes('SET active'));
  assert.equal(writes.length, 2);
  assert.ok(writes.every((w) => w.args[0] === 0), 'إعادة التسليم قلبت التعطيل لتفعيل');
  const before = fake.writes.length;
  const old = await press('uactive:555'); // زر قديم بلا قيمة
  assert.equal(old.reason, 'bad-target');
  assert.equal(fake.writes.length, before, 'زر قديم بلا قيمة كتب');
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/board please' } }, envT, fetchFn);
  assert.ok(sent.some((m) => String(m.text).includes('من غير وسائط')), 'أمر بوسائط ابتلع صامتًا');
  const botJs = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'));
  assert.match(botJs, /isValidDateString\(startDate\) && startDate >= INITIATIVE_START/,
    'تاريخ إعداد فاسد يدخل حساب السلسلة');
});

test('حارس الخطة: سر الويبهوك من الهيدر بس وطرق API مقيدة بمساراتها', async () => {
  // قبول السر من ?secret= وإسقاط شرط طريقة /api/record عدّيا 206/206
  // (طفرتا 02:26): قناة/طريقة بديلة لازم تترفض صراحة بصفر كتابة.
  const fake = fakeDb();
  const envX = { VIEW_TOKEN: 'view-x', ADMIN_TOKEN: 'admin-x', WEBHOOK_SECRET: 'hook-x', DB: fake.DB };
  const hookQuery = await worker.fetch(
    new Request('https://x.test/telegram/webhook?secret=hook-x', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }), envX);
  assert.equal(hookQuery.status, 403, 'سر ويبهوك صحيح في الرابط اتقبل');
  const hookWrongHeader = await worker.fetch(
    new Request('https://x.test/telegram/webhook?secret=hook-x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
      body: '{}',
    }), envX);
  assert.equal(hookWrongHeader.status, 403, 'هيدر غلط + سر صحيح في الرابط اتقبل');
  for (const [method, path] of [['PUT', '/api/record'], ['DELETE', '/api/record'],
    ['GET', '/api/record'], ['POST', '/api/board'], ['GET', '/telegram/webhook']]) {
    const res = await worker.fetch(new Request(`https://x.test${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer admin-x' },
      body: method === 'GET' ? undefined : JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
    }), envX);
    assert.equal(res.status, 405, `${method} ${path} ما اترفضش`); // 405+Allow من فحص 04:00
  }
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length, 0,
    'طريقة بديلة كتبت تسجيلًا');
});

test('حارس الخطة: إعادة تسليم تحديث منح لا تعيد الصلاحية والكل حاضر يؤكد قبل قلب غياب', async () => {
  // تدريب 02:26 منفذ: إعادة تسليم /adduser admin بعد تخفيض رجّعت
  // admin، وزر تذكير قديم قلب غيابًا مسجلًا صامتًا.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const grant = { update_id: 424242, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 555001 أحمد admin' } };
  await handleUpdate(grant, envBot, fetchFn);
  const replay = await handleUpdate(grant, envBot, fetchFn);
  assert.equal(replay.reason, 'duplicate-update', 'إعادة تسليم نفس التحديث اتنفذت تاني');
  assert.equal(
    fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length, 1,
    'منح الصلاحية اتكتب مرتين من تحديث واحد');
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 77777 قائم' } },
    envBot, fetchFn);
  const kept = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1);
  assert.deepEqual(kept?.args, [77777, 'قائم', 'admin', 1],
    '/adduser بلا دور خفض مشرفًا قائمًا');
  fake.records['2026-12-28'] = { 2: 'absent' };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-all', from: { id: 999 }, data,
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const writesBefore = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length;
  const confirm = await press('all:2026-12-28');
  assert.equal(confirm.reason, 'confirm-all', 'الكل حاضر قلب غيابًا بلا تأكيد');
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length, writesBefore,
    'ضغطة التأكيد كتبت قبل التأكيد');
  assert.ok(sent.some((m) => String(m.text).includes('غياب مسجل')), 'رسالة التأكيد ما سمّتش الغياب');
  await press('all:2026-12-28:force:2');
  assert.ok(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length > writesBefore,
    'التأكيد الصريح ما كتبش');
});

test('حارس الخطة: اسم بإيموجي قلب وZWNJ يُحفظ كما هو وVS16 بعد الدور مرفوض', async () => {
  // تدريب 03:56 منفذ: «أحمد ❤️ admin» رُفض بمحارف تنسيق وZWNJ حُذف صامتًا
  // من الاسم؛ محارف التركيب المشروعة ليست محارف تزوير اتجاه.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 999003 أحمد ❤️ admin' } },
    envBot, fetchFn);
  let added = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1);
  assert.deepEqual(added?.args, [999003, 'أحمد ❤️', 'admin', 1],
    'اسم بإيموجي قلب ما اتحفظش بدوره');
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 999004 أحمد‌رضا viewer' } },
    envBot, fetchFn);
  added = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1);
  assert.equal(added?.args?.[1], 'أحمد‌رضا', 'ZWNJ اتحذف صامتًا من الاسم');
  const before = fake.writes.length;
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 999005 اسم admin️' } },
    envBot, fetchFn);
  assert.equal(fake.writes.length, before, 'VS16 بعد كلمة الدور منح دورًا صامتًا');
});

test('حارس الخطة: سلسلة البوت لما أول سجل يكون النهاردة وبلا start_date', async () => {
  // طفرة 04:26 تسربت: d < today بدل d <= today في recordedDates عدّت
  // 214/214 لأن اختبار «السلسلة: 18» القائم يضبط start_date صراحة.
  const { handleUpdate } = await import('../src/bot.js');
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  // الرقم كان ثابتًا 18 فانكسر عند منتصف ليل 31/12 (فحص 23:26):
  // المرساة بداية المبادرة وكل يوم ناقص مؤقت، فالمتوقع من التاريخ.
  const daysSinceStart = Math.round((Date.parse(`${today}T00:00:00Z`)
    - Date.parse('2026-12-22T00:00:00Z')) / 86400000) + 1;
  for (const [status, streak] of [['present', 17 + daysSinceStart], ['absent', 0]]) {
    const fake = fakeDb();
    fake.records[today] = { 1: status };
    const sent = [];
    const fetchFn = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
        headers: { 'content-type': 'application/json' },
      });
    };
    await handleUpdate(
      { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/board' } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    assert.ok(sent.some((m) => String(m.text).includes(`سليم:`) &&
      String(m.text).includes(`السلسلة: ${streak}`)),
      `سلسلة أول سجل النهاردة (${status}) مش ${streak}: ${sent.map((m) => m.text)}`);
  }
});

test('حارس الخطة: خطأ بعد كتابة ملتزمة لا يفك حجز التحديث وتعديل مكرر بلا رد ثانٍ', async () => {
  // مراجعة 04:26 منفذة: كتابة حاضر ثم فشل قراءة الشاشة فُكّ الحجز،
  // وإعادة التسليم بعد تصحيح لغائب أعادته حاضر. والتعديل كان بره الحجز.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  let failAfterWrite = false;
  const DB = {
    prepare(sql) {
      const stmt = fake.DB.prepare(sql);
      return {
        bind(...args) { stmt.bind(...args); return this; },
        async all() {
          if (failAfterWrite && sql.includes('FROM participants')) throw new Error('d1 down');
          return stmt.all();
        },
        first: () => stmt.first(),
        async run() {
          const result = await stmt.run();
          if (sql.startsWith('INSERT INTO records')) failAfterWrite = true;
          return result;
        },
      };
    },
  };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = {
    update_id: 777001,
    callback_query: {
      id: 'cb-x', from: { id: 999 }, data: 'set:2026-12-28:1:present',
      message: { message_id: 9, chat: { id: 999, type: 'private' } },
    },
  };
  const first = await handleUpdate(press, envBot, fetchFn);
  assert.equal(first.reason, 'error', 'الفشل بعد الكتابة ما ظهرش');
  assert.equal(fake.records['2026-12-28'][1], 'present', 'الكتابة الملتزمة ما حصلتش أصلًا');
  fake.records['2026-12-28'][1] = 'absent'; // تصحيح أحدث من الموقع
  failAfterWrite = false;
  const replay = await handleUpdate(press, envBot, fetchFn);
  assert.equal(replay.reason, 'duplicate-update', 'إعادة تسليم بعد أثر ملتزم اتنفذت تاني');
  assert.equal(fake.records['2026-12-28'][1], 'absent', 'الأمر القديم دهس التصحيح الأحدث');
  const edited = {
    update_id: 777002,
    edited_message: {
      message_id: 10, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: '/board',
    },
  };
  await handleUpdate(edited, envBot, fetchFn);
  await handleUpdate(edited, envBot, fetchFn);
  assert.equal(sent.filter((m) => String(m.text).includes('ما بيتنفذش')).length, 1,
    'تعديل مكرر رد مرتين');
});

test('حارس الخطة: اسم فرانكو برقم وحفظ can_edit وحجز بلا meta يفشل مغلقًا', async () => {
  // تدريب/مراجعة 04:56: 3laa اترفض كرقم مقسّم، وإعادة adduser بلا دور
  // رجّعت can_edit، وحجز بلا meta.changes فشل مفتوحًا.
  const { handleUpdate, allowedOrigin } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
  await handleUpdate(msg('/adduser 555002 3laa admin'), envBot, fetchFn);
  assert.deepEqual(
    fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1)?.args,
    [555002, '3laa', 'admin', 1], 'اسم فرانكو مشروع اترفض أو اتشوّه');
  const before = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length;
  await handleUpdate(msg('/adduser 12345 67890 admin'), envBot, fetchFn);
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length,
    before, 'رقم مقسّم منح صاحب المجموعة الأولى');
  await handleUpdate(msg('/adduser 88888 اسم جديد'), envBot, fetchFn);
  assert.deepEqual(
    fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1)?.args,
    [88888, 'اسم جديد', 'admin', 0], 'إعادة adduser بلا دور رجّعت can_edit الموقوف');
  // حجز بلا meta: لا تنفيذ أصلًا
  const noMetaDb = { prepare: (sql) => ({
    bind() { return this; },
    async first() { return null; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { return { success: true }; },
  }) };
  const claimed = await handleUpdate(
    { update_id: 313131, ...msg('/adduser 555003 أحمد admin') },
    { ...envBot, DB: noMetaDb }, fetchFn);
  assert.equal(claimed.reason, 'claim-failed', 'حجز بلا meta.changes اتصدّق ونفّذ أو سُمّي مكررًا');
  // طفرة M4: ALLOWED_ORIGIN باستعلام/هاش يُرفض لا يُطبَّع صامتًا
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://x.test/?a=1' }), null);
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://x.test/#h' }), null);
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://x.test' }), 'https://x.test');
});

test('حارس الخطة: ويبهوك سام بعد المصادقة يُسقَط بـ200 وcron مجهول يرمي', async () => {
  // مراجعة/تدريب 04:56: 400 يدعو لإعادة تسليم سام، وcron مكافئ معدّل
  // من اللوحة كان يوقف التذكير بنجاح صامت.
  const fake = fakeDb();
  const envHook = { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', WEBHOOK_SECRET: 's3cret', DB: fake.DB };
  const headers = { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 's3cret' };
  const badJson = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers, body: '{bad',
  }), envHook);
  assert.equal(badJson.status, 200, 'جسم فاسد بعد مصادقة رجع غير 200 فيُعاد تسليمه');
  const dupKeys = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers, body: '{"update_id":1,"update_id":2}',
  }), envHook);
  assert.equal(dupKeys.status, 200, 'مفاتيح مكررة بعد مصادقة رجعت غير 200');
  await assert.rejects(
    () => worker.scheduled({ cron: '0 */1 * * *' }, envHook, { waitUntil() {} }),
    /unknown cron/, 'cron مكافئ مجهول عدّى صامتًا');
});

test('حارس الخطة: رقم مجمّع بفواصل ودور بإيموجي/هاء لا يمنحان خطأ', async () => {
  // مراجعة 05:26 منفذة: 678,901 منح صاحب 12345 admin، وadmin✅/مشرفه
  // اتبلعا في الاسم ومنحا viewer. وطفرة أصل http عدّت خضراء.
  const { handleUpdate, allowedOrigin } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
  const userWrites = () => fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length;
  for (const text of [
    '/adduser 12345 678,901 أحمد admin',
    '/adduser 12345 678-901 أحمد admin',
    '/adduser 12345 678/901 أحمد admin',
    '/adduser 12345 678.901 أحمد admin',
    '/adduser 12345 678_901 أحمد admin',
    '/adduser 123456789 أحمد admin✅',
    '/adduser 123456789 أحمد admin👍',
    '/adduser 123456789 أحمد مشرف…',
    '/adduser 123456789 أحمد مشرفه',
  ]) {
    const before = userWrites();
    await handleUpdate(msg(text), envBot, fetchFn);
    assert.equal(userWrites(), before, `أمر ملتبس كتب مستخدمًا: ${text}`);
  }
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://example.test' }), null,
    'أصل http غير TLS بقى موثوقًا في CORS');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://localhost:8080' }), 'http://localhost:8080',
    'استثناء localhost المقصود اتكسر');
});

test('حارس الخطة: فواصل عربية وأرقام كاملة العرض في adduser بلا منح، ولصق Tab يعمل', async () => {
  // مراجعة وتدريب 05:56 منفذان: مجموعة ثانية بفاصلة عربية/فاصل آلاف
  // عربي/أرقام fullwidth منحت صاحب الأولى admin، ودور ملتصق بفاصلة
  // عربية ابتُلع viewer، ولصق جدول بـTab اترفض بتشخيص مضلل.
  const { handleUpdate, allowedOrigin } = await import('../src/bot.js');
  const fake = fakeDb();
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
  const userWrites = () => fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length;
  for (const text of [
    '/adduser 12345 678،901 أحمد admin',
    '/adduser 12345 678٬901 أحمد admin',
    '/adduser 12345 ６７８９０１ أحمد admin',
    '/adduser 123456789 أحمد،مشرف',
  ]) {
    const before = userWrites();
    await handleUpdate(msg(text), envBot, fetchFn);
    assert.equal(userWrites(), before, `صيغة ملتبسة كتبت مستخدمًا: ${text}`);
  }
  await handleUpdate(msg('/adduser 123456790\tأحمد\tadmin'), envBot, fetchFn);
  const added = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1);
  assert.deepEqual(added?.args, [123456790, 'أحمد', 'admin', 1], 'لصق Tab من جدول ما اشتغلش');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://127.0.0.1:8787' }), 'http://127.0.0.1:8787');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'ftp://localhost' }), null, 'مخطط غريب على localhost اتقبل');
});

test('حارس الخطة: الرد يصدي موضوع المحادثة وتنظيف الحجز يسبق الحجز', async () => {
  // تدريب 05:56 منفذ: رد بلا message_thread_id هبط في General، وتنظيف
  // الحجز بعد الحجز ابتلع أول أمر بعد خمول عند إعادة تدوير update_id.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { update_id: 88001, message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      is_topic_message: true, message_thread_id: 42, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const reply = sent.find((s) => s.url.endsWith('/sendMessage'));
  assert.equal(reply?.body.message_thread_id, 42, 'الرد ما صدّاش موضوع المحادثة');
  const sqls = fake.writes.map((w) => w.sql);
  const cleanup = sqls.findIndex((s) => s.includes("datetime(seen_at) IS NULL"));
  const claim = sqls.findIndex((s) => s.includes('INSERT OR IGNORE INTO processed_updates'));
  assert.ok(cleanup !== -1 && claim !== -1 && cleanup < claim,
    'تنظيف الحجز البائت لا يسبق الحجز أو الاحتفاظ مش 48 ساعة');
});

test('حارس الخطة: مشاهدة admin المحجوبة ومفاتيح متداخلة وزر set صارم وIPv6 وسنة قديمة', async () => {
  // طفرات/تدريب/مراجعة 06:26: admin بـcan_view=0، مفاتيح JSON متداخلة،
  // قطعة زائدة ومعرّف 0x2 في set، [::1]، سنة <1000، غلاف D1 فاشل،
  // وTelegram 200 بـok:false يحبس الحجز.
  const { handleUpdate, allowedOrigin, cairoNowParts, recordStatus } = await import('../src/bot.js');
  const { computeStreaks } = await import('../../shared/streaks.js');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://[::1]:8787' }), 'http://[::1]:8787');
  assert.equal(cairoNowParts(new Date('0999-06-15T12:00:00Z')).date, '0999-06-15');
  assert.equal(isValidDateString('0099-01-01'), true);
  // معرّف __proto__ غير رقمي يُرفض عند الحد (تدريب 13:56) فلا تلوث أصلًا
  assert.throws(() => computeStreaks([{ id: '__proto__', baseStreak: 1 }], {}, []), /معرّف غير قانوني/);

  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const press = (data, fromId = 999) => handleUpdate(
    { callback_query: { id: 'cb', from: { id: fromId }, data,
      message: { message_id: 5, chat: { id: fromId, type: 'private' } } } }, envBot, okFetch);
  const writesBefore = fake.writes.length;
  assert.equal((await press('set:2026-12-28:0x2:present:extra')).reason, 'bad-request');
  assert.equal((await press('set:2026-12-28:1:present:extra')).reason, 'bad-request', 'قطعة زائدة في set اتبتلعت ونفذت');
  assert.equal((await press('set:2026-12-28:2.0:absent')).reason, 'bad-request');
  assert.equal(fake.writes.length, writesBefore, 'زر set غير قياسي كتب');

  const nested = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: '{"date":"2026-12-28","participantId":1,"status":"present","x":{"a":1,"a":2}}',
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB });
  assert.equal(nested.status, 400, 'مفاتيح JSON متداخلة مكررة عدّت');

  const adminDb = { prepare: (sql) => ({
    bind() { return this; },
    async first() {
      if (sql.includes('FROM telegram_users')) {
        return { telegram_id: 7777, display_name: 'مشرف محجوب', role: 'admin', can_view: 0, can_edit: 1, active: 1 };
      }
      return null;
    },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }) };
  const noView = await handleUpdate(
    { callback_query: { id: 'cb', from: { id: 7777 }, data: 'board',
      message: { message_id: 5, chat: { id: 7777, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: adminDb }, okFetch);
  assert.equal(noView.reason, 'no-view', 'admin بـcan_view=0 شاف اللوحة');

  const failDb = { prepare: (sql) => ({
    bind() { return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() { return sql.includes('FROM participants') ? { id: 1 } : null; },
    async run() { return { success: false, meta: { changes: 0 } }; },
  }) };
  assert.equal(await recordStatus({ DB: failDb },
    { date: '2026-12-28', participantId: 1, status: 'present' }), 'write-failed',
    'غلاف D1 فاشل اتعلن نجاحًا أو اتصنّف غير موجود');

  const claimWrites = [];
  const claimDb = { prepare: (sql) => ({
    bind(...args) { this.args = args; return this; },
    async first() { return null; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { claimWrites.push(sql); return { success: true, meta: { changes: 1 } }; },
  }) };
  const refused = await handleUpdate(
    { update_id: 99001, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: claimDb },
    async () => new Response(JSON.stringify({ ok: false, description: 'nope' }),
      { headers: { 'content-type': 'application/json' } }));
  assert.equal(refused.handled, false);
  assert.ok(claimWrites.some((s) => s.startsWith('DELETE FROM processed_updates WHERE update_id')),
    'رد Telegram بـok:false حبس حجز التحديث فلا إعادة محاولة');
});

test('حارس الخطة: قطع زائدة في أفعال callback القرائية تترفض بلا أثر', async () => {
  // menu:extra عرض القائمة برابط المشرف وrec/users/user بقطعة زائدة
  // نفّذت (مراجعة 06:56 منفذة): جرد عدد قطع لكل فعل لا الكاتب بس.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const env3 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  let uid = 700000;
  for (const data of ['menu:restricted', 'board:extra', 'rec:today:extra',
    'users:extra', 'user:123456:extra', 'udel:123456:extra', 'all:2026-12-28:bogus']) {
    sent.length = 0;
    const res = await handleUpdate(
      { update_id: uid++, callback_query: { id: 'c', from: { id: 999 },
        message: { message_id: 1, chat: { id: 999, type: 'private' } }, data } },
      env3, fetchFn);
    assert.equal(res.reason, 'bad-request' in res ? res.reason : res.reason, data);
    assert.ok(['bad-request', 'bad-date'].includes(res.reason),
      `${data} نفّذ بدل الرفض: ${JSON.stringify(res)}`);
    assert.ok(!sent.some((b) => String(b.text ?? '').includes('#admin=')),
      `${data} سرّب رابط المشرف`);
  }
});

test('حارس الخطة: دور بصيغة Unicode قريبة وسقف طول adduser قبل المطابقة', async () => {
  // admin+ZWNJ/fullwidth/Cyrillic/ADMİN ابتُلعت في الاسم ومنحت viewer
  // صامتًا (مراجعة 06:56 منفذة)؛ ونص بلا سقف سطح تعقيد regex (بحث 06:56).
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const env3 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  let uid = 710000;
  const forms = ['admin\u200C', 'admin\u200D', 'admin\uFE0E', 'admin\u0301',
    '\uFF41\uFF44\uFF4D\uFF49\uFF4E', '\u0430dmin', 'ADM\u0130N'];
  for (const form of forms) {
    const before = fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')).length;
    await handleUpdate(
      { update_id: uid++, message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
        date: Math.floor(Date.now() / 1000), text: `/adduser 555444333 أحمد ${form}` } }, env3, fetchFn);
    const after = fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')).length;
    assert.equal(after, before, `دور قريب الصيغة كتب مستخدمًا: ${JSON.stringify(form)}`);
  }
  const beforeLong = fake.writes.length;
  await handleUpdate(
    { update_id: uid++, message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: `/adduser 555444333 ${'أ'.repeat(300)} admin` } }, env3, fetchFn);
  assert.ok(!fake.writes.slice(beforeLong).some((w) => w.sql.includes('INSERT INTO telegram_users')),
    'أمر adduser فوق سقف الطول كتب مستخدمًا');
});

test('حارس الخطة: حجز تحديث غير مكتمل يُسترد والإتمام يُختم', async () => {
  // موت التنفيذ بعد الحجز ابتلع الأمر نهائيًا (تدريب 06:56 منفذ):
  // استرداد حجز أقدم من 21 دقيقة بلا ختم (بعد نافذة قبول الأمر)، وختم إتمام بـseen_at مستقبلي.
  const { handleUpdate } = await import('../src/bot.js');
  const sqls = [];
  const DB = { prepare: (sql) => ({
    bind(...args) { this.args = args; return this; },
    async first() { return null; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { sqls.push(sql); return { success: true, meta: { changes: 1 } }; },
  }) };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  await handleUpdate(
    { update_id: 720001, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  const reclaim = sqls.findIndex((s) => s.includes("datetime(seen_at) < datetime('now', '-21 minutes')"));
  const claim = sqls.findIndex((s) => s.includes('INSERT OR IGNORE INTO processed_updates'));
  assert.ok(reclaim >= 0 && reclaim < claim, 'استرداد الحجز القديم غائب أو بعد الحجز');
  assert.ok(sqls.some((s) => s.includes("INSERT INTO processed_updates (update_id, seen_at, done)") && s.includes("ON CONFLICT (update_id) DO UPDATE")),
    'ختم إتمام الحجز غائب فالمكتمل يُسترد كأنه مات');
});

test('حارس الخطة: خطأ بعد إجابة الزر يوصل رسالة وحجز يرمي يعلن ومالك البيئة ظاهر', async () => {
  // تدريب 07:26: إجابة callback فارغة قبل الفعل حرقت قناة الخطأ الوحيدة.
  // ومراجعة 07:26: حجز يرمي ابتلع الأمر، ومالك البيئة غائب من شاشة الإدارة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ method: url.split('/').at(-1), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const press = (env, data, uid) => handleUpdate(
    { update_id: uid, callback_query: { id: 'c', from: { id: 999 }, data,
      message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, env, fetchFn);
  // شاشة المستخدمين تسمّي مالك البيئة برقمه
  await press({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, 'users', 730001);
  assert.ok(sent.some((m) => String(m.body.text ?? '').includes('مالك البيئة') && String(m.body.text).includes('999')),
    'شاشة الإدارة لا تسمّي مالك البيئة');
  // خطأ usersScreen بعد الإجابة الفارغة يوصل sendMessage صريحة
  sent.length = 0;
  const brokenDb = { prepare: (sql) => {
    const stmt = fake.DB.prepare(sql);
    if (sql.includes('FROM telegram_users ORDER BY')) {
      stmt.all = async () => { throw new Error('d1 down'); };
    }
    return stmt;
  } };
  const res = await press({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: brokenDb }, 'users', 730002);
  assert.equal(res.reason, 'error');
  assert.equal(sent.filter((m) => m.method === 'answerCallbackQuery').length, 1,
    'إجابة callback اتكررت رغم قبول Telegram واحدة بس');
  assert.ok(sent.some((m) => m.method === 'sendMessage' && String(m.body.text).includes('حصل خطأ')),
    'خطأ بعد إجابة الزر ضاع صامتًا');
  // حجز يرمي: إعلان صريح لا ابتلاع
  sent.length = 0;
  const claimDb = { prepare: () => { throw new Error('db down'); } };
  const claimRes = await handleUpdate(
    { update_id: 730003, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: claimDb }, fetchFn);
  assert.equal(claimRes.reason, 'claim-error');
  assert.ok(sent.some((m) => String(m.body.text ?? '').includes('حصل خطأ')),
    'فشل الحجز ابتلع الأمر صامتًا');
});

test('حارس الخطة: تأكيد الكل حاضر بلقطة قديمة يعيد التأكيد بالغائب الجديد', async () => {
  // تدريب 07:26 منفذ: غائب جديد بين التأكيد والتنفيذ اتقلب بلا ما يتسمّى.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 2: 'absent', 3: 'absent' };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data,
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const before = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length;
  const stale = await press('all:2026-12-28:force:2');
  assert.equal(stale.reason, 'confirm-all', 'لقطة قديمة نفّذت وقلبت غائبًا جديدًا');
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length, before,
    'لقطة قديمة كتبت قبل إعادة التأكيد');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('كارما')),
    'إعادة التأكيد ما سمّتش الغائب الجديد');
  const fresh = await press('all:2026-12-28:force:2-3');
  assert.notEqual(fresh.reason, 'confirm-all', 'لقطة مطابقة ما نفّذتش');
  assert.ok(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO records')).length > before,
    'لقطة مطابقة ما كتبتش');
});

test('حارس الخطة: سباق الكل حاضر ولقطة مكررة وخطأ حجز معدّل وفشل شاشة بعد نجاح', async () => {
  const { handleUpdate, recordAllPresent } = await import('../src/bot.js');
  // تدريب 07:56: غائب لم يُسمَّ في التأكيد لا يُقلب، والمسمّى يُقلب.
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 1: 'absent' };
  const skippedRun = await recordAllPresent({ DB: fake.DB }, '2026-12-28', 'test', []);
  assert.equal(skippedRun.skipped.length, 1, 'غائب غير مسمّى اتقلب في الكل حاضر');
  assert.equal(fake.records['2026-12-28'][1], 'absent');
  const flipRun = await recordAllPresent({ DB: fake.DB }, '2026-12-28', 'test', [1]);
  assert.equal(flipRun.recorded, 1, 'غائب مسمّى في اللقطة ما اتقلبش');
  assert.equal(fake.records['2026-12-28'][1], 'present');
  const okFetch = (sent) => async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  // مراجعة 07:56: لقطة مكررة [2,2] لا تطابق غائبين [2,3].
  const fake2 = fakeDb();
  fake2.records['2026-12-28'] = { 2: 'absent', 3: 'absent' };
  const sent2 = [];
  const dup = await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 },
    data: 'all:2026-12-28:force:2-2',
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake2.DB }, okFetch(sent2));
  assert.equal(dup.reason, 'confirm-all', 'لقطة مكررة نفّذت وقلبت غير المسمّى');
  // مراجعة 07:56: فشل حجز رسالة معدّلة يرد صراحة لا صمتًا.
  const fake3 = fakeDb();
  const sent3 = [];
  const brokenDb = { prepare: (sql) => sql.includes('processed_updates')
    ? { bind() { return this; }, async run() { throw new Error('d1 down'); } }
    : fake3.DB.prepare(sql) };
  const edited = await handleUpdate({ update_id: 12345, edited_message: {
    from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: brokenDb }, okFetch(sent3));
  assert.equal(edited.reason, 'edited-claim-error');
  assert.ok(sent3.some((m) => String(m.text ?? '').includes('حصل خطأ')),
    'خطأ حجز المعدّلة صامت');
  // مراجعة 07:56: نجاح تسجيل ثم فشل رسم الشاشة لا يدعو لإعادة الضغط.
  const fake4 = fakeDb();
  const sent4 = [];
  let editFailed = false;
  const flakyFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if ((String(url).includes('editMessageText') || String(url).includes('sendMessage')) && !editFailed) {
      if (String(url).includes('sendMessage')) editFailed = true;
      return new Response(JSON.stringify({ ok: false, description: 'edit failed' }),
        { headers: { 'content-type': 'application/json' } });
    }
    sent4.push(body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 },
    data: 'set:2026-12-28:1:present',
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake4.DB }, flakyFetch);
  assert.equal(fake4.records['2026-12-28'][1], 'present', 'التسجيل نفسه ما تمش');
  assert.ok(sent4.some((m) => String(m.text ?? '').includes('اتنفذت')),
    'فشل الشاشة بعد نجاح ما اتعلنش كنجاح ملتزم');
  assert.ok(!sent4.some((m) => String(m.text ?? '').includes('جرّب تاني')),
    'فشل الشاشة بعد نجاح دعا لإعادة الضغط');
});

test('حارس الخطة: نجاح adduser الكاذب وأمر شبه أمر وBOARD_URL مرفوض وترميز الجسم', async () => {
  // فحص 08:26: success:false أعلن «اتضاف ✅»، وأمر منسوخ وقع في القائمة
  // العامة، وBOARD_URL مرفوض أسقط الأزرار صامتًا، وUTF-16 رُفض برسالة
  // مضللة، وخطأ D1 في رسالة معدّلة عومل كغريب.
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });

  const fake = fakeDb();
  const failingDb = { prepare: (sql) => {
    const stmt = fake.DB.prepare(sql);
    const origRun = stmt.run.bind(stmt);
    stmt.run = async () => sql.startsWith('INSERT INTO telegram_users')
      ? { success: false, meta: { changes: 0 } } : origRun();
    return stmt;
  } };
  await handleUpdate(msg('/adduser 123456789 أحمد admin'),
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: failingDb }, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتكتبتش')),
    'adduser بـsuccess:false ما أعلنش فشل الكتابة');
  assert.ok(!sent.some((m) => String(m.text ?? '').includes('اتضاف')),
    'adduser بـsuccess:false أعلن نجاحًا كاذبًا');

  sent.length = 0;
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const bad of ['／adduser 123456789 أحمد admin', '/today.', 'لإضافة مستخدم ابعت: /adduser 123456789 أحمد admin']) {
    await handleUpdate(msg(bad), envBot, fetchFn);
  }
  assert.equal(sent.filter((m) => String(m.text ?? '').includes('شكله أمر لكنه ما اتنفذش')).length, 3,
    'أمر شبه أمر ما اتشرحش عدم تنفيذه');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users') && w.args?.[0] === 123456789 && w.args?.[2] === 'admin' && sent.length === 0),
    'أمر مضمّن اتنفذ');

  sent.length = 0;
  await handleUpdate(msg('/start'), { ...envBot, BOARD_URL: 'https://wewe00220033.github.io/fajr-board-v2/',
    ALLOWED_ORIGIN: 'https://wewe00220033.github.io' }, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('BOARD_URL مضبوط لكنه مرفوض')),
    'BOARD_URL المرفوض أسقط الأزرار صامتًا');

  sent.length = 0;
  const brokenDb = { prepare: () => ({ bind() { return this; },
    first: async () => { throw new Error('D1 down'); },
    run: async () => ({ success: true, meta: { changes: 1 } }), all: async () => ({ results: [] }) }) };
  const edited = await handleUpdate({ edited_message: { from: { id: 555 },
    chat: { id: 555, type: 'private' }, text: '/today' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: brokenDb }, fetchFn);
  assert.equal(edited.reason, 'edited-lookup-error', 'خطأ D1 في معدّلة عومل كغريب صامت');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتنفذش')),
    'خطأ D1 في معدّلة بلا رد صريح');

  const utf16 = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-16', authorization: 'Bearer a-test' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB });
  assert.equal(utf16.status, 415, 'ترميز غير UTF-8 ما اترفضش 415');
  assert.match((await utf16.json()).error, /غير مدعوم/, 'رفض الترميز لا يسمي السبب');
});

test('حارس الخطة: أمر caption وزر vis قديم وفشل كتابة vis وسلاسل ظاهرة لغير المالك', async () => {
  // تدريب 08:56: أمر في وصف صورة ابتُلع في القائمة؛ مراجعة 08:56:
  // مفتاح vis غير معروف صمت وفشل كتابته ما ظهرش؛ طفرة 08:56:
  // && بدل || في showStreaks أخفت السلاسل عن غير المالك دائمًا.
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const fake = fakeDb({ settingsRows: [{ key: 'showStreaks', value: '1' }, { key: 'visgen', value: '0' }] });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const cap = await handleUpdate({ message: { from: { id: 999 },
    chat: { id: 999, type: 'private' }, caption: '/adduser 123456789 أحمد admin',
    caption_entities: [{ type: 'bot_command', offset: 0, length: 8 }] } }, envBot, fetchFn);
  assert.equal(cap.reason, 'caption-command', 'أمر caption ابتُلع في القائمة');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('ما بيتنفذش')),
    'أمر caption بلا رد صريح');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users')),
    'أمر caption نفّذ إضافة مستخدم');
  sent.length = 0;
  const visOld = await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 },
    data: 'vis:showTableX:1', message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    envBot, fetchFn);
  assert.equal(visOld.reason, 'bad-setting');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('إعداد قديم')),
    'زر vis بمفتاح غير معروف صمت');
  // فشل كتابة vis يظهر صراحة
  const failDb = { prepare: (sql) => {
    const stmt = fake.DB.prepare(sql);
    if (sql.startsWith('INSERT INTO settings')) {
      return { bind(...a) { stmt.bind(...a); return this; },
        run: async () => ({ success: false, meta: { changes: 0 } }) };
    }
    return stmt;
  } };
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 },
    data: 'vis:showTable:0:0', message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    { ...envBot, DB: failDb }, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتكتبش')),
    'فشل كتابة vis ما ظهرش كخطأ');
  // سلاسل مفعّلة الإظهار تظهر لغير المالك (777 admin)
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'cb', from: { id: 777 }, data: 'board',
    message: { message_id: 7, chat: { id: 777, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('السلسلة:')),
    'سلاسل مفعّلة الإظهار مخفية عن غير المالك');
});

test('حارس الخطة: زر تأكيد الكل حاضر تحت حد callback_data وcharset بارامترات صارمة', async () => {
  // تدريب 08:56: 15 غائبًا كسر حد 64 بايت فمات التأكيد؛ مراجعة 08:56:
  // charset داخل قيمة بارامتر آخر رفض طلبًا سليمًا والتكرار عدّى.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 1: 'absent' };
  for (let id = 10; id <= 23; id += 1) fake.records['2026-12-28'][id] = 'absent';
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data,
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const confirm = await press('all:2026-12-28');
  assert.equal(confirm.reason, 'confirm-all');
  const buttons = sent.flatMap((m) => m.reply_markup?.inline_keyboard?.flat() ?? []);
  const forceBtn = buttons.find((b) => String(b.callback_data ?? '').includes(':force:'));
  assert.ok(forceBtn, 'زر تأكيد الكل حاضر غائب');
  assert.ok(new TextEncoder().encode(forceBtn.callback_data).length <= 64,
    `callback_data فوق حد Telegram: ${forceBtn.callback_data}`);
  const done = await press(forceBtn.callback_data);
  assert.notEqual(done.reason, 'confirm-all', 'بصمة لقطة مطابقة ما نفّذتش');
  assert.equal(fake.records['2026-12-28'][1], 'present', 'غائب مسمّى ما اتقلبش بالبصمة');
  // charset: داخل قيمة مقتبسة أو باسم مختلف لا يرفض، والتكرار يرفض
  const post = (ct) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': ct, authorization: 'Bearer adm-x' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'view-x', ADMIN_TOKEN: 'adm-x', DB: fakeDb().DB });
  assert.equal((await post('application/json; note="charset=utf-16"')).status, 200,
    'charset داخل قيمة بارامتر آخر رفض طلبًا سليمًا');
  assert.equal((await post('application/json; x-charset=utf-16')).status, 200,
    'x-charset رفض طلبًا سليمًا');
  assert.equal((await post('application/json; charset=utf-8; charset=utf-16')).status, 415,
    'charset مكرر متعارض عدّى وكتب');
});

test('حارس الخطة: شبه أمر caption وكيانات مشوهة واسم مستخدم وبديل إجابة زر فاشلة', async () => {
  // مراجعة 09:26: caption بـRLM/شرطة كاملة رجع للقائمة، وكيانات غير
  // مصفوفة أسكتت الرد. تدريب 09:26: @username بلا تشخيص، ورفض زر
  // بإجابة منتهية بلا أي رسالة دائمة.
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url: String(url), ...JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const caption of ['\u200F/adduser 123456789 أحمد admin', '／adduser 123456789 أحمد admin']) {
    sent.length = 0;
    const res = await handleUpdate({ message: { from: { id: 999 },
      chat: { id: 999, type: 'private' }, caption } }, envBot, fetchFn);
    assert.equal(res.reason, 'caption-command', `شبه أمر caption ابتُلع: ${caption}`);
    assert.ok(sent.some((m) => String(m.text ?? '').includes('ما بيتنفذش')),
      'شبه أمر caption بلا رد صريح');
  }
  sent.length = 0;
  const malformed = await handleUpdate({ message: { from: { id: 999 },
    chat: { id: 999, type: 'private' }, caption: 'صورة', caption_entities: 'bot_command' } },
    envBot, fetchFn);
  assert.notEqual(malformed.reason, 'error', 'caption_entities مشوهة أسكتت الرد');
  sent.length = 0;
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser @ahmed_fajr أحمد admin' } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('اسم المستخدم (@...)')),
    'اسم مستخدم Telegram سقط في رسالة الصيغة العامة');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users')),
    'اسم مستخدم كتب مستخدمًا');
  // رفض زر بإجابة منتهية: البديل رسالة دائمة بنفس السبب
  sent.length = 0;
  const failingAnswer = async (url, init) => {
    sent.push({ url: String(url), ...JSON.parse(init.body) });
    if (String(url).endsWith('/answerCallbackQuery')) {
      return new Response(JSON.stringify({ ok: false, description: 'query is too old' }),
        { headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const rejected = await handleUpdate({ callback_query: { id: 'cb', from: { id: 555 },
    data: 'set:2026-12-28:1:present',
    message: { message_id: 7, chat: { id: 555, type: 'private' } } } }, envBot, failingAnswer);
  assert.equal(rejected.reason, 'no-edit');
  assert.ok(sent.some((m) => m.url.endsWith('/sendMessage')
    && String(m.text ?? '').includes('مش مسموح لك تسجّل')),
  'رفض زر بإجابة فاشلة بلا رسالة دائمة بديلة');
});

test('حارس الخطة: charset بعد اقتباس مهرب في بارامتر سابق لا يرفض طلبًا سليمًا', async () => {
  // مراجعة 09:26 بتنفيذ: note="a\";charset=utf-16" قلب حالة الاقتباس
  // فرفض charset=utf-8 الفعلي 415 برسالة مضللة.
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: {
      'content-type': 'application/json; note="a\\";charset=utf-16"; charset=utf-8',
      authorization: 'Bearer admin-x',
    },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'view-x', ADMIN_TOKEN: 'admin-x', DB: fake.DB });
  assert.equal(res.status, 200, 'اقتباس مهرب في بارامتر سابق رفض تسجيلًا سليمًا');
  assert.equal(fake.records['2026-12-28']?.[1], 'present', 'التسجيل السليم ما اتكتبش');
});

test('حارس الخطة: tg يرفض 500 بـok:true وبمهلة وCORS مثبّت ومسار index مرفوض', async () => {
  // طفرات 09:56 تسربت: حذف !res.ok، وإضافة Allow-Credentials،
  // وقبول /fajr-board/index.html عدّت كلها خضراء.
  const { tg, safeBoardUrl, handleUpdate } = await import('../src/bot.js');
  let seenSignal = null;
  const errFetch = async (url, init) => {
    seenSignal = init.signal;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      status: 500, headers: { 'content-type': 'application/json' },
    });
  };
  await assert.rejects(() => tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', {}, errFetch),
    'رد 500 بجسم ok:true اتقبل نجاحًا');
  assert.ok(seenSignal instanceof AbortSignal, 'tg بلا مهلة إلغاء فيعلّق الحلقة');
  const good = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test' };
  assert.equal(safeBoardUrl({ ...good, BOARD_URL: 'https://example.test/fajr-board/index.html' }), null,
    'مسار index.html بره عقد safeBoardUrl اتقبل');
  const pre = await worker.fetch(new Request('https://x.test/api/board', {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'GET' },
  }), { VIEW_TOKEN: 'v', ALLOWED_ORIGIN: 'https://example.test' });
  assert.deepEqual(Object.fromEntries([...pre.headers].filter(([k]) => k.startsWith('access-control') || k === 'vary')), {
    'access-control-allow-origin': 'https://example.test',
    'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type',
    'access-control-max-age': '86400',
    vary: 'Origin, Authorization',
  }, 'مجموعة هيدرز CORS اتوسعت صامتًا');
  // إعادة adduser بدور صريح تحفظ can_edit الموقوف، وزر القائمة يحذّر المالك
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB,
    BOARD_URL: 'https://example.test/other/', ALLOWED_ORIGIN: 'https://example.test' };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 88888 اسم جديد admin' } }, envBot, fetchFn);
  assert.deepEqual(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).at(-1)?.args,
    [88888, 'اسم جديد', 'admin', 0], 'دور admin صريح أعاد تفعيل تسجيل موقوف');
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data: 'menu',
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('BOARD_URL مضبوط لكنه مرفوض')
    && String(m.text ?? '').includes('ADMIN_TOKEN غير مضبوط')),
  'زر تحديث القائمة أخفى تحذير صحة إعدادات المالك');
});

test('حارس الخطة: فشل كتابة API يرجع 503 وخانة صباح فائتة بلاغ أحمر', async () => {
  // مراجعة+تدريب 09:56 منفذان: فشل كتابة اتصنّف 404، وفوات نافذة
  // الصباح كلها اتصنّف not-due أخضر.
  const failDb = { prepare: (sql) => ({
    bind() { return this; },
    async first() { return sql.includes('FROM participants') ? { id: 1 } : null; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { return { success: false, meta: { changes: 0 } }; },
  }) };
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', DB: failDb });
  assert.equal(res.status, 503, 'فشل كتابة D1 اتصنّف غير 503');
  const { runReminders } = await import('../src/reminders.js');
  const fake = fakeDb();
  const missed = await runReminders({ DB: fake.DB }, new Date('2026-12-30T10:00:00Z'));
  assert.equal(missed.reason, 'missed-morning', `خانة صباح فائتة اتصنّفت ${missed.reason}`);
});

test('حارس الخطة: فوات ممتد ومسائي أحمر ومرادفات الدور توضيح بلا كتابة', async () => {
  // تدريب 10:26 منفذ: بلاغ الفوات ساعة واحدة والمساء صامت، ومرادفات
  // الدور (owner/مسؤول/مدير) اتبتلعت في الاسم ومنحت viewer.
  const { runReminders } = await import('../src/reminders.js');
  const fake = fakeDb();
  const late = await runReminders({ DB: fake.DB }, new Date('2026-12-30T11:00:00Z'));
  assert.equal(late.reason, 'missed-morning', 'عطل لحد 13:00 قاهرة اتصنف أخضر');
  const evening = await runReminders({ DB: fake.DB }, new Date('2026-12-30T22:00:00Z'));
  assert.equal(evening.reason, 'missed-evening', 'فوات مساء أمس اتصنف أخضر');
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const [i, word] of ['owner', 'administrator', 'مسؤول', 'مدير', 'editor'].entries()) {
    const before = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length;
    await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: `/adduser ${555900 + i} أحمد ${word}` } }, envBot, fetchFn);
    assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length,
      before, `مرادف دور ${word} اتكتب بدل التوضيح`);
  }
});

test('حارس الخطة: رسالة غير نصية ترد صراحة وخطأ بعد أثر ملتزم يختم الحجز', async () => {
  // تدريب 10:56: فويس/صورة/ملصق/موقع رجعوا القائمة العامة بلا إشارة
  // عدم فهم؛ مراجعة 10:56: خطأ بعد كتابة ملتزمة لا يختم حجز التحديث
  // فإعادة تسليم بعد 5 دقائق تعيد التنفيذ فوق تصحيح أحدث.
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const [i, kind] of ['voice', 'photo', 'sticker', 'location'].entries()) {
    sent.length = 0;
    const res = await handleUpdate({ update_id: 7000 + i,
      message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
        [kind]: kind === 'photo' ? [{ file_id: 'p' }] : { file_id: 'f' } } },
      envBot, fetchFn);
    assert.equal(res.reason, 'non-text-message', `رسالة ${kind} ابتُلعت في القائمة`);
    assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتسجلش حاجة')),
      `رسالة ${kind} بلا رد صريح بعدم التسجيل`);
  }
  // ختم الحجز عند خطأ بعد أثر: كتابة تنجح ثم قراءة الشاشة ترمي
  const sqls = [];
  let recordWritten = false;
  const db = { prepare: (sql) => { sqls.push(sql); const stmt = fake.DB.prepare(sql);
    return { bind(...a) { stmt.bind(...a); return this; },
      run: async () => { if (sql.startsWith('INSERT INTO records')) recordWritten = true;
        return stmt.run(); },
      first: async () => stmt.first(),
      all: async () => { if (recordWritten && sql.includes('FROM participants')) throw new Error('screen down');
        return stmt.all(); } }; } };
  const res = await handleUpdate({ update_id: 7999, callback_query: { id: 'cb9',
    from: { id: 999 }, data: 'set:2026-12-30:1:present',
    message: { message_id: 9, chat: { id: 999, type: 'private' } } } },
    { ...envBot, DB: db }, fetchFn);
  assert.ok(sqls.some((s) => s.includes("INSERT INTO processed_updates (update_id, seen_at, done)") && s.includes("ON CONFLICT (update_id) DO UPDATE")),
    'خطأ بعد أثر ملتزم ساب الحجز بلا ختم إتمام');
});

test('حارس الخطة: المكرر لا يختم حجزًا جارٍ ومعرّف إدارة بصيغة غير قانونية يرفض بصفر حذف', async () => {
  // مراجعة 11:26: إعادة تسليم متزامنة ختمت حجز المنفذ الأول فمات
  // الأمر لو مات؛ تدريب 11:26: udel2:1e9 حذف معرّف المليار بـNumber().
  const { handleUpdate } = await import('../src/bot.js');
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const fake = fakeDb();
  const sqls = [];
  const db = { prepare: (sql) => { sqls.push(sql); return fake.DB.prepare(sql); } };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: db };
  const upd = { update_id: 8100, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } };
  await handleUpdate(upd, envBot, fetchFn);
  sqls.length = 0;
  const dup = await handleUpdate(upd, envBot, fetchFn);
  assert.equal(dup.reason, 'duplicate-update', 'إعادة التسليم لم تُصنّف مكررة');
  assert.ok(!sqls.some((q) => q.includes("INSERT INTO processed_updates (update_id, seen_at, done)")),
    'المكرر ختم الحجز كأنه المنفذ');
  sqls.length = 0;
  const bad = await handleUpdate({ update_id: 8101, callback_query: { id: 'cb10',
    from: { id: 999 }, data: 'udel2:1e9',
    message: { message_id: 10, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(bad.reason, 'bad-request', 'معرّف إدارة بصيغة 1e9 لم يُرفض');
  assert.ok(!sqls.some((q) => q.includes('DELETE FROM telegram_users')),
    'صيغة معرّف غير قانونية حذفت مستخدمًا');
});

test('حارس الخطة: كتابة success:false لا تعلّم أثرًا ملتزمًا فيفك الحجز', async () => {
  // مراجعة 11:56 بمحاكاة: كتابة إعداد رجعت success:false ثم فشل
  // Telegram فخُتم الحجز «تم» وضاعت إعادة المحاولة رغم صفر أثر.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sqls = [];
  const db = { prepare: (sql) => {
    sqls.push(sql);
    const stmt = fake.DB.prepare(sql);
    if (sql.startsWith('INSERT INTO settings')) {
      return { bind(...a) { stmt.bind(...a); return this; },
        run: async () => ({ success: false, meta: { changes: 0 } }),
        all: () => stmt.all(), first: () => stmt.first() };
    }
    return stmt;
  } };
  const fetchFn = async (url, init) => { throw new Error('telegram down'); };
  const res = await handleUpdate(
    { update_id: 8200, callback_query: { id: 'cb-sf', from: { id: 999 }, data: 'vis:showTable:0:0',
      message: { message_id: 9, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: db }, fetchFn);
  assert.equal(res.handled, false, 'فشل الكتابة والإرسال اتعلن نجاحًا');
  // حجز جيل vis قبل الكتابة أثر ملتزم فعلًا (19:26): إعادة تسليم نفس
  // الزر سترفض كقديمة، فالختم صحيح ولا فك حجز يعيد المحاولة عبثًا.
  assert.ok(!sqls.some((q) => q === 'DELETE FROM processed_updates WHERE update_id = ?'),
    'حجز تحديث بأثر جيل ملتزم اتفك لإعادة محاولة مستحيلة');
});


test('حارس الخطة: معرّف فوق حد الأمان وتأكيد حذف ببصمة حالة', async () => {
  // تدريب 12:26 منفذ: participantId=9007199254740992 اتقرّب وكتب
  // مشاركًا آخر بنجاح معلن؛ وتأكيد حذف مجهول حذف تجسيدًا جديدًا.
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + 'a' + '-test' },
    body: '{"date":"2026-12-28","participantId":9007199254740992,"status":"present"}',
  }), { VIEW_TOKEN: 'v'+'-test', ADMIN_TOKEN: 'a'+'-test', DB: fake.DB });  assert.equal(res.status, 400, 'معرّف فوق 2^53 ما اترفضش قبل الكتابة');
  assert.equal(fake.writes.length, 0, 'معرّف مقرَّب كتب رغم الرفض');
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data,
    message: { message_id: 9, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  await press('udel:555');
  const confirm = sent.at(-1);
  assert.match(confirm.text, /مشاهد.*555/, 'تأكيد الحذف ما سمّاش المستخدم ورقمه');
  assert.match(JSON.stringify(confirm.reply_markup), /udel2:555:[0-9a-f]{16}:1:1:1:[0-9a-f]{16}/, 'زر الحذف بلا بصمة حالة واسم');
  const stale = await press('udel2:555:8c6976e5b5410415:1:1:1:d616c0043458dfb0');
  assert.equal(stale.reason, 'stale-delete', 'بصمة مختلفة حذفت رغم تغيّر الحالة');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('DELETE FROM telegram_users')),
    'حذف ببصمة قديمة نفّذ DELETE');
});


test('حارس الخطة: بياض طرفي في أسرار env لا يقتل اللوحة والتسجيل والويبهوك', async () => {
  // مراجعة 12:26 منفذة: سر ملصوق بسطر جديد أخير رد 401/403 على كل
  // شيء والبوت ميت بلا قناة إبلاغ.
  const fake = fakeDb();
  const envW = { VIEW_TOKEN: 'v'+'-test\n', ADMIN_TOKEN: ' a'+'-test ', WEBHOOK_SECRET: 'hook\n', DB: fake.DB };
  const board = await worker.fetch(new Request('https://x.test/api/board?view=' + 'v' + '-test'), envW);
  assert.equal(board.status, 200, 'VIEW_TOKEN بسطر جديد رفض رابطًا صحيحًا');
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook' },
    body: '{}',
  }), envW);
  assert.notEqual(hook.status, 403, 'WEBHOOK_SECRET بسطر جديد قتل الويبهوك');
});

test('حارس الخطة: مالك بصيغة علمية لا يُمنح وتوكن بياض بلا زر وتشخيص adduser', async () => {
  // تدريب 12:56 منفذ: OWNER_TELEGRAM_ID='1.23456789E+9' منح غريبًا
  // المالك؛ ومراجعة 12:56: ADMIN_TOKEN بياض صنع زر #admin= فارغًا،
  // واسم إيموجي/طويل شُخّصا خطأ.
  const { getBotUser, handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sci = await getBotUser({ OWNER_TELEGRAM_ID: '1.23456789E+9', BOT_TOKEN: '424242424:x', DB: fake.DB }, 1234567890);
  assert.notEqual(sci?.role, 'owner', 'صيغة علمية منحت المالك');
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', ADMIN_TOKEN: '   ',
    BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://wewe00220033.github.io', DB: fake.DB };
  await handleUpdate({ update_id: 125601, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  assert.doesNotMatch(JSON.stringify(sent.at(-1)), /#admin=/, 'زر مشرف بتوكن بياض');
  assert.match(sent.at(-1).text, /ADMIN_TOKEN غير مضبوط/, 'تحذير توكن البياض غائب');
  await handleUpdate({ update_id: 125602, message: { message_id: 2, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 123456 🌙🌙 admin' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /حرف أو رقم/, 'اسم إيموجي بلا تشخيصه');
  await handleUpdate({ update_id: 125603, message: { message_id: 3, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 123456 ' + 'أ'.repeat(70) + ' admin' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /64 حرفًا/, 'اسم طويل بلا ذكر الحد');
});

test('حارس الخطة: الكل حاضر لا يقلب غيابًا وصل بعد الفحص ونقطة الأصل الأخيرة تُطبَّع', async () => {
  // مراجعة 13:26 TOCTOU منفذة: غياب بين إعادة الفحص والكتابة اتقلب
  // حاضرًا؛ الشرط الآن داخل SQL والمتخطى يُسمّى.
  const { recordAllPresent, allowedOrigin, safeBoardUrl } = await import('../src/bot.js');
  const store = { status: null };
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: [{ id: 1, name: 'سليم' }] }; },
    async first() {
      if (sql.includes('FROM records')) { store.status = 'absent'; return null; }
      return { id: 1 };
    },
    async run() {
      if (sql.startsWith('INSERT INTO records')) {
        if (store.status === 'absent' && sql.includes('NOT IN (SELECT value FROM json_each')) {
          return { success: true, meta: { changes: 0 } };
        }
        store.status = 'present';
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 1 } };
    } }) };
  const out = await recordAllPresent({ DB }, '2026-12-28', 'test', []);
  assert.equal(store.status, 'absent', 'غياب وصل بعد الفحص اتقلب حاضرًا');
  assert.equal(out.recorded, 0);
  assert.deepEqual(out.skipped.map((x) => x.id), [1]);
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://example.com./' }), 'https://example.com');
  assert.equal(safeBoardUrl({ BOARD_URL: 'https://example.com./fajr-board/', ALLOWED_ORIGIN: 'https://example.com' }),
    'https://example.com/fajr-board/');
});

test('حارس الخطة: تحديثات Business تُتجاهل بسبب مميز ومعرّف adduser بأنظمة أرقام يُطبَّع', async () => {
  // تدريب 13:26 منفذ: business_message اتبلعت بـno-sender، ومعرّف
  // كاملة العرض/مفتاحية فشل برسالة عامة أو مضللة.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  for (const key of ['business_message', 'edited_business_message', 'deleted_business_messages', 'business_connection']) {
    const res = await handleUpdate({ update_id: 132601, [key]: { from: { id: 555 }, chat: { id: 999, type: 'private' }, text: '/today' } }, envBot, fetchFn);
    assert.equal(res.reason, 'business-update-ignored', key);
  }
  assert.equal(sent.length, 0, 'تحديث Business بعت رسالة');
  await handleUpdate({ update_id: 132602, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser １２３４５６ أحمد admin' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /اتضاف أحمد بدور مشرف/, 'معرّف كاملة العرض ما اتطبّعش');
  await handleUpdate({ update_id: 132603, message: { message_id: 2, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣ سليم viewer' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /اتضاف سليم/, 'معرّف مفتاحية ما اتطبّعش');
});

test('حارس الخطة: أمر محوّل لا يُنفذ ومالك بصفر بادئ لا يمنح غريبًا وشاشة المستخدمين بصفحات', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const writes = [];
  const sent = [];
  const users = Array.from({ length: 60 }, (_, i) => ({
    telegram_id: 1000 + i, display_name: 'م'.repeat(64), role: 'viewer', can_view: 1, can_edit: 0, active: 1,
  }));
  const DB = { prepare: (sql) => ({
    args: [],
    bind(...a) { this.args = a; return this; },
    async all() { return { results: sql.includes('ORDER BY role') ? users : [] }; },
    async first() { return null; },
    async run() { writes.push(sql); return { success: true, meta: { changes: 1 } }; },
  }) };
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    const b = JSON.parse(init?.body ?? '{}');
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: b.message_id ?? 1, text: b.text, chat: { id: b.chat_id ?? 999 }, ...(b.reply_markup ? { reply_markup: b.reply_markup } : {}) } }), { headers: { 'content-type': 'application/json' } });
  };
  const envF = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  // تدريب 13:56: adduser محوّل من غريب منح admin
  const fwd = await handleUpdate({ update_id: 1, message: {
    message_id: 1, chat: { id: 999, type: 'private' }, from: { id: 999 },
    date: Math.floor(Date.now() / 1000), text: '/adduser 123456789 مهاجم admin', forward_origin: { type: 'user', sender_user: { id: 555 } },
  } }, envF, fetchFn);
  assert.equal(fwd.reason, 'forwarded-message');
  assert.ok(!writes.some((s) => s.includes('INSERT INTO telegram_users')), 'أمر محوّل كتب مستخدمًا');
  // تدريب 13:56: موبايل بصفر بادئ في OWNER منح غريبًا المالك
  const stranger = await handleUpdate({ update_id: 2, message: {
    message_id: 2, chat: { id: 1012345678, type: 'private' }, from: { id: 1012345678 }, text: '/start',
  } }, { OWNER_TELEGRAM_ID: '01012345678', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  assert.equal(stranger.reason, 'refused', 'صفر بادئ منح غريبًا المالك');
  // تدريب 13:56: شاشة 60 مستخدمًا تعدّت 4096 وماتت
  sent.length = 0;
  const page = await handleUpdate({ update_id: 3, callback_query: {
    id: 'cb-users', from: { id: 999 }, data: 'users:2',
    message: { message_id: 5, chat: { id: 999, type: 'private' } },
  } }, envF, fetchFn);
  assert.equal(page.handled, true);
  const screenText = sent.map((b) => b.text ?? '').join('\n');
  assert.ok(screenText.length <= 4096, `شاشة المستخدمين ${screenText.length} حرفًا`);
  assert.match(screenText, /صفحة 3 من 3/);
  assert.match(screenText, /1059/, 'آخر مستخدم مش قابل للوصول');
});

test('حارس الخطة: فشل رد رسالة معدّلة لا يُختم كأنه تم', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const writes = [];
  const DB = { prepare: (sql) => ({
    bind() { return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() { return null; },
    async run() { writes.push(sql); return { success: true, meta: { changes: 1 } }; },
  }) };
  const envE = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const res = await handleUpdate({ update_id: 7, edited_message: {
    message_id: 3, chat: { id: 999, type: 'private' }, from: { id: 999 }, date: Math.floor(Date.now() / 1000), text: '/adduser 1 س admin',
  } }, envE, async () => { throw new Error('tg down'); });
  assert.equal(res.handled, false);
  assert.equal(res.reason, 'edited-reply-failed');
  assert.ok(!writes.some((s) => s.includes("'+2 days'")), 'فشل الرد اتختم كأنه تم');
});

test('حارس الخطة: via_bot لا يمنح وأنواع محتوى جديدة صريحة وخدمة صامتة ونسبة ويب مثبتة وصفحة المضاف', async () => {
  // تدريب+مراجعة 14:26: /adduser عبر via_bot منح admin، وchecklist/poll
  // رجعا قائمة عامة، ورسالة خدمة أطلقت القائمة؛ طفرة 14:26: تزوير
  // updated_by من web-admin عدّى أخضر؛ مراجعة 14:26: المضاف يختفي من
  // شاشة نجاحه لو في صفحة تانية.
  const { handleUpdate } = await import('../src/bot.js');
  const writes = [];
  const sent = [];
  const users = Array.from({ length: 25 }, (_, i) => ({
    telegram_id: 1000 + i, display_name: `مستخدم${String(i).padStart(2, '0')}`,
    role: 'viewer', can_view: 1, can_edit: 0, active: 1,
  }));
  const DB = { prepare: (sql) => ({
    args: [],
    bind(...a) { this.args = a; return this; },
    async all() { return { results: sql.includes('ORDER BY role') ? users : [] }; },
    async first() { return null; },
    async run() { writes.push({ sql, args: this.args }); return { success: true, meta: { changes: 1 } }; },
  }) };
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 777000, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envF = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '777000:x', DB };
  const via = await handleUpdate({ update_id: 11, message: {
    message_id: 1, chat: { id: 999, type: 'private' }, from: { id: 999 },
    date: Math.floor(Date.now() / 1000), text: '/adduser 555001 غريب admin', via_bot: { id: 777001, is_bot: true },
  } }, envF, fetchFn);
  assert.equal(via.reason, 'forwarded-message');
  assert.ok(!writes.some((w) => w.sql.includes('INSERT INTO telegram_users')), 'via_bot منح صلاحية');
  for (const kind of ['checklist', 'poll', 'dice']) {
    sent.length = 0;
    const r = await handleUpdate({ update_id: 12, message: {
      message_id: 2, chat: { id: 999, type: 'private' }, from: { id: 999 }, [kind]: {},
    } }, envF, fetchFn);
    assert.equal(r.reason, 'non-text-message', kind);
    assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتسجلش')), kind);
  }
  sent.length = 0;
  const svc = await handleUpdate({ update_id: 13, message: {
    message_id: 3, chat: { id: 999, type: 'private' }, from: { id: 999 },
    pinned_message: { message_id: 1 },
  } }, envF, fetchFn);
  assert.equal(svc.reason, 'service-message');
  assert.equal(sent.length, 0, 'رسالة خدمة أطلقت ردًا');
  // نسبة التسجيل من الويب تُثبت عبر المعالج لا بفحص نصي
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + 'adm' + 'in-secret' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { ...env, DB: fake.DB });
  assert.equal(res.status, 200);
  const rec = fake.writes.find((w) => w.sql.startsWith('INSERT INTO records'));
  assert.ok(rec && rec.args.includes('web-admin'), `updated_by مش web-admin: ${JSON.stringify(rec?.args)}`);
  // المضاف الأخير ترتيبًا يظهر في شاشة نجاحه (صفحة التركيز)
  users.push({ telegram_id: 555002, display_name: 'ياسر', role: 'viewer', can_view: 1, can_edit: 0, active: 1 });
  sent.length = 0;
  await handleUpdate({ update_id: 14, message: {
    message_id: 4, chat: { id: 999, type: 'private' }, from: { id: 999 },
    date: Math.floor(Date.now() / 1000), text: '/adduser 555002 ياسر',
  } }, envF, fetchFn);
  const successText = sent.map((m) => m.text ?? '').join('\n');
  assert.match(successText, /اتضاف ياسر/);
  assert.match(successText, /• ياسر —/, 'المضاف مش ظاهر في شاشة نجاحه');
});

test('حارس الخطة: قراءة D1 الفاشلة ترمي وحالة شاذة الصيغة لا تُقلب ومسح قبل البداية تصحيحي', async () => {
  const { getBoardData, getSettings, recordStatus, recordAllPresent } = await import('../src/bot.js');
  // مراجعة 14:56 منفذة: success:false في القراءة رجع افتراضيات كأنها بيانات
  const failDb = { prepare: () => ({ bind() { return this; },
    async all() { return { success: false, results: [] }; },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  await assert.rejects(() => getSettings({ DB: failDb }), /D1 read failed/);
  await assert.rejects(() => getBoardData({ DB: failDb }), /D1 read failed/);
  // تدريب 14:56 منفذ: 'Absent ' غائب عند البوت وناقص عند الموقع ويتقلب
  // في «الكل حاضر» بلا تأكيد؛ التطبيع عند القراءة وفي إعادة الفحص.
  const store = { '2026-12-28': { 1: 'Absent ', 2: 'Present ' } };
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('JOIN participants')) return { results: [
        { date: '2026-12-28', participant_id: 1, status: 'Absent ' },
        { date: '2026-12-28', participant_id: 2, status: 'Present ' },
        { date: '2026-12-28', participant_id: 3, status: 'weird' },
      ] };
      const rows = [{ id: 1, name: 'سليم' }, { id: 2, name: 'أحمد' }];
      return { results: sql.includes('WHERE id = ?') ? rows.filter((r) => r.id === this.args?.[0]) : rows };
    },
    async first() {
      if (sql.includes('FROM records')) return { status: store[this.args[0]]?.[this.args[1]] ?? null };
      return { id: this.args?.[0] ?? 1 };
    },
    async run() {
      if (sql.startsWith('INSERT INTO records')) {
        const [date, pid, status] = this.args;
        if (sql.includes('NOT IN (SELECT value FROM json_each')
          && ['absent','غائب','#','✗','✕'].includes(String(store[date]?.[pid] ?? '').trim().toLowerCase())) {
          return { success: true, meta: { changes: 0 } };
        }
        (store[date] ??= {})[pid] = status;
      }
      if (sql.startsWith('DELETE FROM records')) delete store[this.args[0]]?.[this.args[1]];
      return { success: true, meta: { changes: 1 } };
    } }) };
  const board = await getBoardData({ DB });
  assert.deepEqual(board.records, { '2026-12-28': { 1: 'absent', 2: 'present' } },
    'حالة شاذة الصيغة مش مطبّعة عند حد القراءة أو المجهول اتدّعى');
  const out = await recordAllPresent({ DB }, '2026-12-28', 'test', []);
  assert.equal(store['2026-12-28'][1], 'Absent ', 'غياب شاذ الصيغة اتقلب حاضرًا صامتًا');
  assert.deepEqual(out.skipped.map((x) => x.id), [1]);
  // مراجعة 14:56: سجل قبل البداية لا يُمسح من أي سطح؛ المسح تصحيحي
  store['2026-12-21'] = { 1: 'present' };
  assert.equal(await recordStatus({ DB }, { date: '2026-12-21', participantId: 1, status: 'absent', updatedBy: 't' }), 'before-start',
    'كتابة قبل البداية اتقبلت');
  assert.equal(await recordStatus({ DB }, { date: '2026-12-21', participantId: 1, status: null, updatedBy: 't' }), true,
    'مسح تصحيحي قبل البداية اترفض');
  assert.equal(store['2026-12-21'][1], undefined);
  // مراجعة 14:56: غياب نتيجة الكتابة أصلًا كان نجاحًا معلنًا
  const noResultDb = { prepare: (sql) => ({ bind() { return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() { return { id: 1 }; }, async run() { return undefined; } }) };
  assert.equal(await recordStatus({ DB: noResultDb },
    { date: '2026-12-28', participantId: 11, status: 'present', updatedBy: 't' }), 'write-failed');
});

test('حارس الخطة: محارف فاصلة ووسم في adduser مرفوضة ومشرف يرى سبب اختفاء رابط الموقع', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const sent = [];
  const users = new Map([[999, { telegram_id: 999, display_name: 'المالك', role: 'owner', can_view: 1, can_edit: 1, active: 1 }],
    [777, { telegram_id: 777, display_name: 'مشرف', role: 'admin', can_view: 1, can_edit: 1, active: 1 }]]);
  const writes = [];
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: [...users.values()] }; },
    async first() { return users.get(this.args?.[0]) ?? null; },
    async run() { writes.push({ sql, args: this.args }); return { success: true, meta: { changes: 1 } }; } }) };
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, json: async () => ({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: sent.length } }) };
  };
  const envBot = { DB, BOT_TOKEN: '424242424:x', OWNER_TELEGRAM_ID: '999',
    BOARD_URL: 'https://evil.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: 'tok' };
  // مراجعة 14:56 منفذة: U+2028/U+2066/وسم خُزنت وأسقطت admin إلى viewer
  let uid = 145600;
  for (const bad of ['أحمد\u2028admin', 'أحمد admin\u2066', 'أحمد admin\u{E0061}', 'أحمد\u0085• مالك']) {
    writes.length = 0;
    await handleUpdate({ update_id: ++uid, message: { message_id: 1, from: { id: 999 },
      chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: `/adduser 123456 ${bad}` } }, envBot, fetchFn);
    assert.equal(writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')).length, 0,
      `اسم بمحرف فاصل/وسم اتكتب: ${JSON.stringify(bad)}`);
  }
  // مراجعة 14:56 منفذة: مشرف بلا زرار موقع وبلا سبب عند كسر BOARD_URL
  sent.length = 0;
  await handleUpdate({ update_id: ++uid, message: { message_id: 2, from: { id: 777 },
    chat: { id: 777, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  const text = sent.map((m) => m.text ?? '').join('\n');
  assert.match(text, /زرار فتح الموقع مخفي حاليًا بسبب كسر في إعداد الرابط/, 'مشرف بلا تفسير اختفاء الرابط');
  assert.ok(!text.includes('evil.test'), 'تفاصيل إعداد تسربت لغير المالك');
});

test('حارس الخطة: ويبهوك بلا سر وتوكن بـNUL وأصل CORS لاحق ومسح تصحيحي قبل البداية', async () => {
  // طفرات 15:26 تسربت: فشل مفتوح بلا WEBHOOK_SECRET، وsafeEqual بلا
  // فرق طول يقبل توكن+NUL، وCORS بلاحقة مضيف. ومراجعة 15:26: مسح
  // سجل ملوث قبل البداية كان مستحيلًا من API.
  const noSecret = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test' });
  assert.equal(noSecret.status, 403, 'ويبهوك بلا سر مضبوط نفّذ تحديثًا مزورًا');
  const blankSecret = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': ' ' }, body: '{}',
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', WEBHOOK_SECRET: '  ' });
  assert.equal(blankSecret.status, 403, 'سر ويبهوك بياض فقط فشل مفتوحًا');
  const nul = await worker.fetch(new Request('https://x.test/api/board?view=v-test%00'), env);
  assert.equal(nul.status, 401, 'توكن مشاهدة + NUL عدّى المصادقة');
  for (const origin of ['https://evil-example.test', 'https://example.test.evil.test', 'http://example.test']) {
    const pre = await worker.fetch(new Request('https://x.test/api/board', {
      method: 'OPTIONS', headers: { Origin: origin },
    }), { ...env, ALLOWED_ORIGIN: 'https://example.test' });
    assert.equal(pre.status, 403, `أصل لاحق ${origin} عدّى CORS`);
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
  }
  const fake = fakeDb();
  const envR = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB };
  const write = (status) => worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify({ date: '2026-12-21', participantId: 1, status }),
  }), envR);
  assert.equal((await write('present')).status, 400, 'كتابة قبل البداية عدّت');
  assert.equal((await write(null)).status, 200, 'مسح تصحيحي قبل البداية مرفوض');
  assert.ok(fake.writes.some((w) => w.sql.startsWith('DELETE FROM records')), 'المسح التصحيحي ما حذفش');
});

test('حارس الخطة: فشل قراءة مستقبلي التذكير يرمي ومالك بيئة خام لا يزوّر سطرًا', async () => {
  // تدريب 15:26: success:false في مستقبلي التذكير أسقط مشرفًا صامتًا
  // واستهلك الخانة. ومراجعة 15:26: OWNER بسطر جديد زوّر سطر مالك.
  const { reminderRecipients } = await import('../src/reminders.js');
  const badDb = { prepare: () => ({ bind() { return this; },
    async all() { return { success: false, results: [] }; } }) };
  await assert.rejects(() => reminderRecipients({ DB: badDb, OWNER_TELEGRAM_ID: '999' }),
    /D1 read failed/, 'فشل قراءة المستقبلين ابتُلع كقائمة ناقصة');
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ callback_query: { id: 'cb-u', from: { id: 444444 }, data: 'users',
    message: { message_id: 9, chat: { id: 444444, type: 'private' } } } },
  { OWNER_TELEGRAM_ID: '123\n• مزور — مالك (owner) — 456', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const text = sent.map((m) => m.text ?? '').join('\n');
  assert.ok(!text.includes('مزور'), 'قيمة مالك البيئة الخام زوّرت سطرًا في شاشة المستخدمين');
  assert.match(text, /صلاحية المالك بس/, 'env فاسدة فتحت إدارة المستخدمين لمالك قاعدة (تدريب 21:56)');
});

test('حارس الخطة: /board بتسعين مشاركًا لا يموت صامتًا وعنوان بسطر لا يزوّر اكتمالًا', async () => {
  // تدريب 16:26 منفذ من الطرف للطرف: 90 مشاركًا = رسالة 4117 حرفًا
  // اترفضت وصفر بديل وwebhook 200. ومراجعة 16:26: عنوان الإعدادات
  // بسطر جديد زوّر سطر اكتمال.
  const { handleUpdate } = await import('../src/bot.js');
  const participants = Array.from({ length: 90 }, (_, i) => ({
    id: i + 1, name: `مشارك رقم ${i + 1}`, base_streak: 0, sort: i + 1,
  }));
  const prepare = (sql) => ({
    args: [],
    bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [{ key: 'title', value: 'مبادرة\n✅ تسجيل النهاردة كامل.' }] };
      if (sql.includes('FROM participants')) return { results: participants };
      return { results: [] };
    },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  });
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare } };
  const res = await handleUpdate(
    { message: { text: '/board', from: { id: 999 }, chat: { id: 999, type: 'private' } } },
    env, fetchFn,
  );
  assert.equal(res.handled, true);
  const text = sent.find((m) => m.text)?.text ?? '';
  assert.ok(text.length > 0 && text.length <= 4096, `نص /board طوله ${text.length} بره حد Telegram`);
  assert.match(text, /مش معروضين هنا لحد طول رسالة Telegram/, 'القصّ صامت بلا إعلان عدد المحذوف');
  assert.ok(!text.startsWith('🕌 مبادرة\n✅'), 'عنوان بسطر جديد زوّر سطر اكتمال');
});

test('حارس الخطة: مشاركان بنفس الاسم مميّزان في شاشة تسجيل البوت', async () => {
  // مراجعة 16:26 منفذة: صفا «أحمد» متطابقان نصًا وأزرارًا
  const { handleUpdate } = await import('../src/bot.js');
  const participants = [
    { id: 1, name: 'أحمد', base_streak: 0, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
  ];
  const prepare = (sql) => ({
    args: [],
    bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      return { results: [] };
    },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  });
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare } };
  await handleUpdate(
    { callback_query: { id: 'cb-dup', from: { id: 999 }, data: 'rec:today',
      message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    env, fetchFn,
  );
  const screen = sent.find((m) => m.reply_markup);
  assert.ok(screen, 'شاشة التسجيل ما اتبعتتش');
  assert.match(screen.text, /أحمد \(#1\)/, 'الأول بلا مميّز');
  assert.match(screen.text, /أحمد \(#2\)/, 'الثاني بلا مميّز');
  const buttons = screen.reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.ok(buttons.some((t) => t.includes('أحمد (#1)')) && buttons.some((t) => t.includes('أحمد (#2)')),
    'أزرار التسجيل متطابقة الاسم');
});

test('حارس الخطة: معدّل/محوّل غير أمري صمت ورد الرفض بلا قائمة توكن وغياب شاذ الصيغة في التأكيد', async () => {
  // تدريب 16:56 منفذ: تعديل موقع حي وخبر محوّل أخذا رفض أمر، ورد
  // التحويل حمل قائمة فيها زر #admin=. مراجعة 16:56: 'Absent ' بره
  // استعلام تأكيد الكل حاضر.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 2: 'Absent ' };
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB, BOARD_URL: 'https://example.github.io/fajr-board/', ADMIN_TOKEN: 'adm-test' };
  const editedPlain = await handleUpdate({ edited_message: { message_id: 6, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: 'تمام يا جماعة' } }, envBot, fetchFn);
  assert.equal(editedPlain.reason, 'edited-noncommand');
  const editedLocation = await handleUpdate({ edited_message: { message_id: 7, chat: { id: 999, type: 'private' }, from: { id: 999 }, location: { latitude: 30, longitude: 31 } } }, envBot, fetchFn);
  assert.equal(editedLocation.reason, 'edited-noncommand');
  const fwdNews = await handleUpdate({ message: { message_id: 8, from: { id: 999 }, chat: { id: 999, type: 'private' }, text: 'خبر مهم', forward_origin: { type: 'channel' } } }, envBot, fetchFn);
  assert.equal(fwdNews.reason, 'forwarded-noncommand');
  assert.equal(sent.length, 0, 'محتوى غير أمري استدعى ردًا/قائمة توكن');
  const fwdCmd = await handleUpdate({ message: { message_id: 9, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 123456789 مهاجم admin', forward_origin: { type: 'user' } } }, envBot, fetchFn);
  assert.equal(fwdCmd.reason, 'forwarded-message');
  assert.equal(sent.length, 1, 'أمر محوّل بلا رد رفض');
  assert.ok(!JSON.stringify(sent[0]).includes('#admin='),
    'رد رفض التحويل حمل زر توكن المشرف');
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length, 0,
    'أمر محوّل كتب مستخدمًا');
  const confirm = await handleUpdate({ callback_query: { id: 'cb-absent-case', from: { id: 999 }, data: 'all:2026-12-28', message: { message_id: 10, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(confirm.reason, 'confirm-all',
    "غياب 'Absent ' ما ظهرش في تأكيد الكل حاضر");
  assert.ok(sent.some((m) => /أحمد/.test(m.text ?? '') && /غياب مسجل/.test(m.text ?? '')),
    'تأكيد الكل حاضر ما سمّاش الغائب شاذ الصيغة');
});

test('حارس الخطة: حالة عربية ودور شاذ الصيغة وتكرار ZWSP متسقة عبر الأسطح', async () => {
  // مراجعة 17:14 منفذة: غائب عربي ناقص في اللوحة وغائب في الكل حاضر،
  // ودور Admin أسقط الصلاحية وعرض undefined، واسم ZWSP بلا مميّز.
  const { getBoardData, getBotUser, handleUpdate } = await import('../src/bot.js');
  const users = [
    { telegram_id: 111111, display_name: 'أحمد', role: 'Admin ', can_view: 1, can_edit: 1, active: 1 },
    { telegram_id: 222222, display_name: 'أحمد\u200B', role: 'viewer', can_view: 1, can_edit: 0, active: 1 },
  ];
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('JOIN participants')) return { results: [
        { date: '2026-12-28', participant_id: 1, status: 'غائب' },
        { date: '2026-12-28', participant_id: 2, status: 'حاضر' },
      ] };
      if (sql.includes('FROM telegram_users')) return { results: users };
      return { results: [
        { id: 1, name: 'أحمد', base_streak: 0, sort: 1 },
        { id: 2, name: 'أحمد\u200B', base_streak: 0, sort: 2 },
      ] };
    },
    async first() {
      if (sql.includes('FROM telegram_users')) return users.find((u) => u.telegram_id === this.args[0]) ?? null;
      return null;
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const board = await getBoardData({ DB });
  assert.deepEqual(board.records, { '2026-12-28': { 1: 'absent', 2: 'present' } },
    'حالة عربية مش مطبّعة عند حد القراءة');
  const admin = await getBotUser({ DB, BOT_TOKEN: '424242424:x' }, 111111);
  assert.equal(admin.role, 'admin', 'دور Admin بمسافة ما اتطبّعش');
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  await handleUpdate({ update_id: 171401, callback_query: { id: 'cb', from: { id: 999 }, data: 'users',
    message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const screen = sent.at(-1);
  assert.doesNotMatch(screen.text, /undefined/, 'دور شاذ الصيغة عرض undefined');
  const buttons = screen.reply_markup.inline_keyboard.flat().map((b) => b.text);
  assert.ok(buttons.includes('⚙️ أحمد (#111111)') && buttons.includes('⚙️ أحمد\u200B (#222222)'),
    `أزرار مستخدمين مكررين بلا مميّز: ${buttons}`);
});

test('حارس الخطة: كتابة ملتزمة غامضة لا تفك الحجز وخطأ أمر نصي يرد', async () => {
  // تدريب 17:14 منفذ: upsert وصل ثم رمى ففُك الحجز وأعادت إعادة التسليم
  // منح admin بعد تخفيضه، وخطأ الأمر النصي ابتُلع بلا رد.
  const { handleUpdate } = await import('../src/bot.js');
  const processed = new Map(); // id -> done: ختم الالتزام الغامض يفرّق تم عن جارٍ (22:26)
  const store = { role: null };
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() {
      if (sql.includes('FROM processed_updates')) {
        const done = processed.get(this.args?.[0]);
        return done === undefined ? null : { done };
      }
      return null;
    },
    async run() {
      if (sql.includes('INSERT OR IGNORE INTO processed_updates')) {
        if (processed.has(this.args[0])) return { success: true, meta: { changes: 0 } };
        processed.set(this.args[0], 0);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT INTO processed_updates (update_id, seen_at, done)')) {
        if (processed.has(this.args[0])) processed.set(this.args[0], 1);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql === 'DELETE FROM processed_updates WHERE update_id = ?') {
        processed.delete(this.args[0]);
        return { success: true, meta: { changes: 1 } };
      }
      if (sql.includes('telegram_users')) {
        store.role = 'admin'; // الكتابة وصلت فعلًا ثم ضاع الرد
        throw new Error('D1 network timeout');
      }
      return { success: true, meta: { changes: 1 } };
    } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const update = { update_id: 777001, message: { message_id: 1, from: { id: 999 },
    chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 555000111 أحمد admin' } };
  const first = await handleUpdate(update, envBot, fetchFn);
  assert.equal(first.reason, 'error');
  assert.equal(first.committed, true, 'كتابة رامية عوملت كأنها لم تحدث');
  assert.ok(processed.has(777001), 'حجز تحديث غامض الالتزام اتفك');
  assert.match(sent.at(-1).text, /ممكن تكون اتنفذت/, 'خطأ أمر نصي بلا رد صريح');
  store.role = 'viewer'; // تخفيض صريح بعدها
  const again = await handleUpdate(update, envBot, fetchFn);
  assert.equal(again.reason, 'duplicate-update', 'إعادة تسليم أعادت تنفيذ أمر غامض');
  assert.equal(store.role, 'viewer', 'إعادة تسليم أعادت منح admin بعد تخفيضه');
});

test('حارس الخطة: كتابات إدارة المستخدمين تفحص النتيجة والمالك محمي بكل صيغة دور', async () => {
  // تدريب+مراجعة 17:26 منفذان: حذف success:false أُعلن «اتحذف ✅»،
  // وصف owner يُعطَّل ويُحذف، و«Owner » يُخفَّض بـ/adduser.
  const { handleUpdate, safeName } = await import('../src/bot.js');
  assert.ok(!safeName('أحمد\u202Eadmin').includes('\u202E'), 'محرف اتجاه باقٍ في الاسم المعروض');
  const users = {
    555: { telegram_id: 555, display_name: 'مشاهد', role: 'viewer', can_view: 1, can_edit: 0, active: 1 },
    444444: { telegram_id: 444444, display_name: 'مالك', role: 'Owner ', can_view: 1, can_edit: 1, active: 1 },
    55555: { telegram_id: 55555, display_name: 'مالك تاني', role: 'Owner ', can_view: 1, can_edit: 1, active: 1 },
  };
  const writes = [];
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: sql.includes('telegram_users') ? Object.values(users) : sql.includes('FROM settings') ? [{ key: this.args?.[0], value: '0' }] : [] }; },
    async first() { return sql.includes('telegram_users') ? (users[this.args?.[0]] ?? null) : null; },
    async run() { writes.push(sql);
      if (sql.includes('processed_updates')) return { success: true, meta: { changes: 1 } };
      return { success: false, meta: { changes: 0 } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-' + data, from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const view = await press('uview:555:0:0');
  assert.equal(view.reason, 'write-failed', 'uview فاشل أُعلن نجاحًا');
  assert.match(sent.at(-1).text, /ما اتكتبش/);
  await press('udel:555');
  const delBtn = JSON.stringify(sent.at(-1).reply_markup).match(/udel2:555:[^"]+/)?.[0];
  assert.ok(delBtn, 'زر تأكيد الحذف غائب');
  const del = await press(delBtn);
  assert.equal(del.reason, 'write-failed', 'حذف فاشل أُعلن «اتحذف ✅»');
  assert.doesNotMatch(sent.at(-1).text, /^اتحذف ✅/);
  const ownerDel = await press('udel:444444');
  assert.equal(ownerDel.reason, 'owner-protected', 'مالك بصيغة شاذة وصل لشاشة الحذف');
  await press('uactive:444444:0:0');
  assert.ok(writes.some((s) => s.includes('replace(role, char(65345)') && s.includes("!= 'owner'")), 'تعطيل المالك بلا حارس دور مطبَّع');
  const downgrade = await handleUpdate({ message: { message_id: 9, from: { id: 999 },
    chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 55555 اسم جديد viewer' } }, envBot, fetchFn);
  assert.ok(!writes.some((s) => s.includes('INSERT INTO telegram_users')), 'مالك «Owner » اتخفّض بـ/adduser');
  assert.match(sent.at(-1).text, /مالك/, 'رفض تخفيض المالك بلا سبب معلن');
});

test('حارس الخطة: افتراضيات schema سلوكيًا وتاريخ مستحيل مرفوض بالمخطط', async () => {
  // طفرة 17:56 تسربت: participants.active DEFAULT 0 عدّى 299/299
  // فمشارك يُدخل بلا active يختفي صامتًا؛ وتدريب 17:56: 2026-12-99
  // عدّى قيد الشكل واختفى من كل الأسطح.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO participants (name) VALUES ('جديد')").run();
  const row = db.prepare("SELECT active FROM participants WHERE name = 'جديد'").get();
  assert.equal(row.active, 1, 'مشارك بلا active صار مخفيًا بالافتراضي');
  db.prepare("INSERT INTO telegram_users (telegram_id) VALUES (424242)").run();
  const u = db.prepare('SELECT can_view, can_edit, active FROM telegram_users WHERE telegram_id = 424242').get();
  assert.deepEqual([u.can_view, u.can_edit, u.active], [1, 0, 1], 'افتراضيات telegram_users اختلفت');
  for (const bad of ['2026-12-99', '2027-02-30']) {
    assert.throws(
      () => db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?, 1, 'present')").run(bad),
      /CHECK/, `تاريخ مستحيل ${bad} اتقبل في المخطط`);
  }
  db.close();
});

test('حارس الخطة: اسم تنسيق-فقط وgrapheme ومفتاح تكرار بصري وتاريخ فاسد في اللوحة', async () => {
  // مراجعة+تدريب 17:56 منفذان: اسم ZWSP فقط صف فارغ محسوب، قصّ
  // code points كسر عائلة إيموجي، NFC/NFD وتطويل وتشكيل وياء فارسية
  // بلا مميّز، وسجل بتاريخ مستحيل اختفى بلا لوج.
  const { safeName, nameKeyOf, getBoardData } = await import('../src/bot.js');
  assert.equal(safeName('\u200B\u200B'), 'بدون اسم');
  assert.equal(safeName('\u00AD'), 'بدون اسم');
  const fam = 'س'.repeat(62) + '👨‍👩‍👧‍👦' + 'س'.repeat(5);
  assert.ok(safeName(fam).includes('👨‍👩‍👧‍👦'), 'قص الاسم كسر عنقود العائلة');
  assert.equal(nameKeyOf('أحمد'), nameKeyOf('أحمد'.normalize('NFD')));
  assert.equal(nameKeyOf('سليم'), nameKeyOf('سليـم'));
  assert.equal(nameKeyOf('سليم'), nameKeyOf('سَلِيم'));
  assert.equal(nameKeyOf('علي'), nameKeyOf('علی'));
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const DB = { prepare: (sql) => ({ bind() { return this; },
      async all() {
        if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'س'.repeat(5000), base_streak: 0, sort: 1 }] };
        if (sql.includes('FROM records')) return { results: [
          { date: '2026-12-99', participant_id: 1, status: 'present' },
          { date: '2026-12-30', participant_id: 1, status: 'present' }] };
        return { results: [] };
      } }) };
    const data = await getBoardData({ DB });
    assert.deepEqual(Object.keys(data.records), ['2026-12-30'], 'تاريخ مستحيل وصل لرد اللوحة');
    assert.ok([...data.participants[0].name].length <= 64, 'اسم اللوحة بلا سقف عند حد القراءة');
  } finally { console.error = origError; }
  assert.ok(errors.some((e) => e.includes('invalid date')), 'سجل التاريخ الفاسد سقط بلا لوج'); assert.ok(!errors.some((e) => e.includes('2026-12-99')), 'تاريخ فاسد خام اتطبع في اللوج');
});

test('حارس الخطة: إعادة adduser لمشرف مشاهدته مقفولة تعلن القيد المحفوظ', async () => {
  // تدريب 17:56 منفذ: نجاح ظاهري والمشاهدة فضلت مقفولة بلا أي سطح
  // يقول للمالك، عكس قيد التعطيل المعلن.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 555001 أحمد admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.ok(sent.some((m) => /المشاهدة لسه مقفولة/.test(m.text ?? '')),
    'إعادة إضافة مشرف can_view=0 نجحت بلا إعلان قيد المشاهدة');
});


test('حارس الخطة: لاحقة بوت آخر ترفض كل الأوامر وأعلام الصلاحية فشل مغلق', async () => {
  // تدريب 18:26 منفذ: /start@OtherBot بعت قائمة رابط المشرف لأن حارس
  // المخاطَب كان على adduser بس. ومراجعة 18:26: active='false' نصية
  // truthy فمعطّل يدويًا لسه يسجّل.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', BOT_USERNAME: 'fajr_board_bot', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  for (const cmd of ['/start@OtherBot', '/board@OtherBot', '/today@OtherBot', '/users@OtherBot']) {
    const r = await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: cmd } }, envBot, fetchFn);
    assert.equal(r.reason, 'wrong-bot', `${cmd} اتنفذ هنا`);
  }
  assert.ok(!JSON.stringify(sent).includes('#admin='), 'قائمة رابط المشرف خرجت لأمر موجه لبوت آخر');
  const own = await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start@fajr_board_bot' } }, envBot, fetchFn);
  assert.equal(own.handled, true, 'أمر موجه للبوت نفسه اترفض');

  const flagDb = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() {
      return sql.includes('telegram_users')
        ? { telegram_id: 555, display_name: 'مشرف', role: 'admin', can_view: 'false', can_edit: 'false', active: 'false' }
        : null;
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const refused = await handleUpdate({ message: { from: { id: 555 }, chat: { id: 555, type: 'private' }, text: '/today' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: flagDb }, fetchFn);
  assert.equal(refused.reason, 'refused', "active='false' النصية عدّت كنشط");
});

test('حارس الخطة: زر ترقية قديم بعد حذف وإعادة إضافة لا يدهس القرار الأحدث', async () => {
  // تدريب 18:26 منفذ: حذف ثم إعادة إضافة viewer ثم زر urole قديم رقّى
  // admin صامتًا. الجيل في الزر يبطل مع كل كتابة إدارية.
  const { handleUpdate } = await import('../src/bot.js');
  const users = new Map([[555001, { telegram_id: 555001, display_name: 'أحمد', role: 'viewer', can_view: 1, can_edit: 0, active: 1 }]]);
  const settings = new Map();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM telegram_users')) return { results: [...users.values()] };
      if (sql.includes('FROM settings')) return { results: [...settings].map(([key, value]) => ({ key, value })) };
      return { results: [] };
    },
    async first() {
      if (sql.includes('FROM telegram_users')) return users.get(this.args[0]) ?? null;
      if (sql.includes('FROM settings')) return settings.has(this.args[0]) ? { value: settings.get(this.args[0]) } : null;
      return null;
    },
    async run() {
      if (sql.includes('INSERT OR IGNORE INTO settings')) {
        if (settings.has(this.args[0])) return { success: true, meta: { changes: 0 } };
        settings.set(this.args[0], this.args[1]);
      } else if (sql.includes('UPDATE settings SET value')) {
        if (settings.get(this.args[1]) !== this.args[2]) return { success: true, meta: { changes: 0 } };
        settings.set(this.args[1], this.args[0]);
      } else if (sql.includes('INSERT OR IGNORE INTO settings')) settings.set(this.args[0], this.args[1]);
      else if (sql.includes('INSERT INTO telegram_users')) {
        const [id, name, role, canEdit] = this.args;
        const prev = users.get(id);
        users.set(id, { telegram_id: id, display_name: name, role,
          can_view: prev?.can_view ?? 1, can_edit: canEdit, active: prev?.active ?? 1 });
      } else if (sql.includes('DELETE FROM telegram_users')) users.delete(this.args[0]);
      else if (sql.includes('UPDATE telegram_users SET role')) {
        const u = users.get(this.args[2]); if (u) { u.role = this.args[0]; u.can_edit = this.args[1]; }
      }
      return { success: true, meta: { changes: 1 } };
    } }) };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-' + data, from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  await press('user:555001');
  const promoteBtn = JSON.stringify(sent.at(-1).reply_markup).match(/urole:555001:admin:\d+/)?.[0];
  assert.ok(promoteBtn, 'زر الترقية بلا جيل');
  await press('udel:555001');
  const delBtn = JSON.stringify(sent.at(-1).reply_markup).match(/udel2:555001:[^"]+/)?.[0];
  await press(delBtn);
  assert.equal(users.has(555001), false, 'الحذف ما حصلش');
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 555001 أحمد viewer' } }, envBot, fetchFn);
  assert.equal(users.get(555001)?.role, 'viewer');
  const stale = await press(promoteBtn);
  assert.equal(stale.reason, 'stale-user-button', 'زر قديم نفّذ بعد إعادة الإضافة');
  assert.equal(users.get(555001)?.role, 'viewer', 'زر قديم رقّى admin فوق قرار أحدث');
  await press('user:555001');
  const freshBtn = JSON.stringify(sent.at(-1).reply_markup).match(/urole:555001:admin:\d+/)?.[0];
  await press(freshBtn);
  assert.equal(users.get(555001)?.role, 'admin', 'زر طازج ما رقّاش');
});

test('حارس الخطة: تسميات مكررة نقطة ثابتة و429 بلا رسالة ثانية وبسقف', async () => {
  // تدريب 18:26: أحمد/أحمد/«أحمد (#1)» طلعوا تسميتين متطابقتين في
  // أزرار التسجيل. ومراجعة 18:26: 429 من رد بوت ما اتحفظش ورد الخطأ
  // ضرب الشبكة تاني، وretry_after شاذ قفل سنين.
  const { handleUpdate } = await import('../src/bot.js');
  const participants = [
    { id: 1, name: 'أحمد', base_streak: 0, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
    { id: 3, name: 'أحمد (#1)', base_streak: 0, sort: 3 },
  ];
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      return { results: [] };
    },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ callback_query: { id: 'cb-rec', from: { id: 999 }, data: 'rec:today',
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  const presentBtns = (sent.at(-1).reply_markup.inline_keyboard.flat())
    .filter((b) => String(b.callback_data).includes(':present:')).map((b) => b.text);
  assert.equal(new Set(presentBtns).size, 3, `أزرار حاضر متطابقة النص: ${presentBtns}`);

  const fake = fakeDb();
  let calls = 0;
  const floodFetch = async (url, init) => {
    calls += 1;
    return new Response(JSON.stringify({ ok: false, error_code: 429,
      description: 'Too Many Requests', parameters: { retry_after: 315360000 } }),
      { status: 429, headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, floodFetch);
  assert.equal(calls, 1, 'رسالة خطأ ثانية ضربت flood-wait');
  const saved = fake.writes.find((w) => w.sql.includes('tg_retry_until'));
  assert.ok(saved, 'مهلة 429 من رد بوت ما اتحفظتش');
  assert.ok(Number(saved.args[0]) <= Date.now() + 6 * 3600 * 1000 + 5000,
    'retry_after الشاذ اتحفظ بلا سقف');
});

test('حارس الخطة: إعادة إضافة admin مقفول التسجيل تُعلن وأمر adduser الطويل مرفوض', async () => {
  // مراجعة 18:26: stillNoEdit غائبة فالمالك ظن التسجيل شغالًا.
  // وطفرة 18:26 تسربت: سقف طول adduser 256 بلا اختبار حدودي.
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 88888 مشرف موقوف التسجيل admin' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /التسجيل لسه مقفول/, 'قيد التسجيل المحفوظ بلا إعلان');
  const before = fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')).length;
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 777777 أحمد' + ' '.repeat(300) + 'admin' } }, envBot, fetchFn);
  assert.match(sent.at(-1).text, /طويل زيادة/, 'أمر فوق 256 ما اترفضش بسقف الطول');
  assert.equal(fake.writes.filter((w) => w.sql.includes('INSERT INTO telegram_users')).length, before,
    'أمر طويل منح admin رغم السقف');
});

test('حارس الخطة: محادثة خاصة غريبة وupdate_id مشوّه وتصفيح تسجيل وتسمية مزوّرة (18:56)', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const { missingNames } = await import('../src/reminders.js');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, opts) => {
    sent.push({ url: String(url), body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', ADMIN_TOKEN: 'SECRET-ADMIN', BOARD_URL: 'https://example.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://example.github.io', DB: fake.DB };
  // زر قائمة محوَّل في محادثة خاصة لطرف ثالث سرّب توكن المشرف (تدريب 18:56)
  const foreign = await handleUpdate({ update_id: 7001, callback_query: { id: 'cb-f', from: { id: 999 }, data: 'menu',
    message: { message_id: 1, chat: { id: 555, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(foreign.reason, 'foreign-private-chat');
  assert.ok(!JSON.stringify(sent).includes('SECRET-ADMIN'), 'توكن المشرف خرج لمحادثة طرف ثالث');
  // update_id نصي ألغى حجز منع التكرار وأعاد منح admin (تدريب 18:56)
  const badId = await handleUpdate({ update_id: '7002', message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/adduser 424242 غريب admin' } }, envBot, fetchFn);
  assert.equal(badId.reason, 'bad-update-id');
  assert.ok(!fake.writes.some((w) => w.sql.includes('telegram_users')), 'تحديث مشوّه الرقم كتب مستخدمًا');
  // اسم مزوّر بمميّز غيره اتهم حاضرًا في التذكير (مراجعة 18:56)
  assert.deepEqual(
    missingNames([{ id: 1, name: 'أحمد' }, { id: 3, name: 'أحمد (#1)' }], { 1: 'present' }),
    ['أحمد (#1) (#3)'], 'تسمية مزوّرة عدّت بلا مميّز حقيقي');
});

test('حارس الخطة: جيل vis وأزرار المستخدم يُحجز ذرّيًا والفاسد لا يُصفَّر (19:26)', async () => {
  // مراجعة وتدريب 19:26 منفذان: vis بلا جيل دهس قرارًا أحدث بعد دورة
  // كاملة، وضغطتا إدارة متزامنتان بنفس الجيل نفّذتا معًا، وbump لجيل
  // فاسد صفّره إلى 1 فأحيا أقدم زر.
  const { handleUpdate } = await import('../src/bot.js');
  const settings = new Map([['showTable', '1'], ['visgen', '0'], ['ugen:55555', 'corrupt']]);
  const user = { telegram_id: 55555, display_name: 'أحمد', role: 'viewer', can_view: 1, can_edit: 0, active: 1 };
  const DB = { prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async first() {
      if (sql.includes('FROM settings WHERE key')) return settings.has(args[0]) ? { value: settings.get(args[0]) } : null;
      if (sql.includes('FROM telegram_users')) return { ...user };
      return null;
    },
    async all() { return { results: [...settings].map(([key, value]) => ({ key, value })) }; },
    async run() {
      if (sql.startsWith('INSERT OR IGNORE INTO settings')) {
        if (settings.has(args[0])) return { success: true, meta: { changes: 0 } };
        settings.set(args[0], args[1]); return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('UPDATE settings SET value')) {
        if (settings.get(args[1]) !== args[2]) return { success: true, meta: { changes: 0 } };
        settings.set(args[1], args[0]); return { success: true, meta: { changes: 1 } };
      }
      if (sql.startsWith('INSERT INTO settings')) { settings.set(args[0], args[1]); return { success: true, meta: { changes: 1 } }; }
      if (sql.startsWith('UPDATE telegram_users SET role')) { user.role = args[0]; user.can_edit = args[1]; }
      if (sql.startsWith('UPDATE telegram_users SET active')) { user.active = args[0]; }
      return { success: true, meta: { changes: 1 } };
    },
  }; } };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data,
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  // دورة vis كاملة ثم زر قديم بنفس القيمة المستهدفة: الجيل يرفضه
  assert.equal((await press('vis:showTable:0:0')).handled, true);
  assert.equal(settings.get('showTable'), '0');
  assert.equal((await press('vis:showTable:1:1')).handled, true);
  assert.equal((await press('vis:showTable:0:0')).reason, 'stale-vis-button');
  assert.equal(settings.get('showTable'), '1', 'زر vis قديم دهس قرار الإظهار الأحدث');
  // جيل مستخدم فاسد: adduser لا يصفّره وزر قديم يبقى مرفوضًا
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 55555 أحمد admin' } }, envBot, fetchFn);
  assert.equal(settings.get('ugen:55555'), 'corrupt', 'bump صفّر جيلًا فاسدًا إلى 1');
  assert.equal((await press('urole:55555:viewer:1')).reason, 'stale-user-button');
  // ضغطتان متزامنتان بنفس الجيل السليم: واحدة بس تنفّذ
  settings.set('ugen:55555', '5'); user.role = 'viewer'; user.active = 1;
  const both = await Promise.all([press('urole:55555:admin:5'), press('uactive:55555:0:5')]);
  assert.equal(both.filter((r) => r.reason === 'stale-user-button').length, 1,
    'ضغطتان بنفس الجيل نفّذتا معًا رغم الحجز الذري');
  assert.equal(settings.get('ugen:55555'), '6');
});

test('حارس الخطة: مهلة 429 مسمومة تُستبدل ومسح بلا حذف لا ينجح وبذرة لا تُحيي (19:26)', async () => {
  // مراجعة 19:26: قيمة tg_retry_until فوق السقف منعت أي حفظ جديد للأبد،
  // ومسح changes=0 والسجل باقٍ أُعلن نجاحًا. تدريب 19:26: بذرة schema
  // أحيت مشاركًا محذوفًا عند إعادة التشغيل.
  const { recordStatus, tg } = await import('../src/bot.js');
  const { readFileSync } = await import('node:fs');
  const writes = [];
  const DB = { prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async first() {
      if (sql.includes('FROM participants')) return { id: 1 };
      if (sql.includes('FROM records')) return { status: 'present' };
      return null;
    },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() { writes.push({ sql, args }); return { success: true, meta: { changes: 0 } }; },
  }; } };
  assert.equal(await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: null, updatedBy: 'test' }),
    false, 'مسح لم يحذف والسجل باقٍ أُعلن نجاحًا');
  const flood = async () => new Response(JSON.stringify({ ok: false, error_code: 429,
    description: 'Too Many Requests', parameters: { retry_after: 3600 } }),
    { status: 429, headers: { 'content-type': 'application/json' } });
  await assert.rejects(tg({ BOT_TOKEN: '424242424:x', DB }, 'sendMessage', {}, flood));
  const saved = writes.find((w) => w.sql.includes('tg_retry_until'));
  assert.match(saved.sql, /OR CAST\(settings\.value AS INTEGER\) > \?/,
    'حفظ مهلة 429 لا يستبدل قيمة مخزنة فوق السقف');
  assert.ok(Number(saved.args[1]) > Date.now(), 'حد استبدال الفاسد ليس سقفًا مستقبليًا');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /WHERE NOT EXISTS \(SELECT 1 FROM participants\)/,
    'بذرة المشاركين تُحيي محذوفًا عند إعادة تشغيل المخطط');
});

test('حارس الخطة: مالك قاعدة قديم وصفحة تسجيل وافتراضي updated_at (19:56)', async () => {
  // تدريب 19:56: نقل OWNER_TELEGRAM_ID لم يُسقط صف owner قديمًا.
  // مراجعة 19:56: التسجيل من صفحة 2 يرجع لصفحة 1. طفرة 19:56:
  // افتراضي updated_at بـdate('now') تسرب بلا اختبار.
  const { getBotUser, handleUpdate } = await import('../src/bot.js');
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /updated_at\s+TEXT\s+NOT NULL DEFAULT \(datetime\('now'\)\)/,
    'افتراضي updated_at فقد الوقت');
  const sent = [];
  const DB = { prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async first() {
      if (sql.includes('FROM telegram_users')) return { telegram_id: 111, display_name: 'قديم', role: 'owner', can_view: 1, can_edit: 1, active: 1 };
      return null;
    },
    async all() {
      if (sql.includes('FROM participants')) return { results: Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, base_streak: 0, sort: i + 1 })) };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }; } };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB };
  const stale = await getBotUser(env, 111);
  assert.equal(stale.role, 'admin', 'مالك قاعدة قديم بقي مالكًا بعد نقل env');
  assert.equal(stale.staleOwnerRow, true);
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const today = new Date().toISOString().slice(0, 10);
  await handleUpdate({ update_id: 777001, callback_query: { id: 'cb', from: { id: 999 },
    data: `set:${today}:21:present:1`, message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    env, fetchFn);
  const screen = sent.find((m) => String(m.text ?? '').includes('صفحة'));
  assert.ok(screen && screen.text.includes('صفحة 2 من 2'),
    `سياق صفحة التسجيل ضاع: ${screen?.text?.slice(0, 80)}`);
});

test('حارس الخطة: موضوع ميت ومشارك صفر وجيل 0/007 وسقف وحدات الاسم (20:26)', async () => {
  const { sendMessage, safeName, getBoardData, handleUpdate } = await import('../src/bot.js');
  // تدريب: موضوع اتحذف قبل الرد فمات التأكيد والخطأ معًا بعد منح admin.
  const payloads = [];
  const threadFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    payloads.push(body);
    if (body.message_thread_id) {
      return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message thread not found' }),
        { status: 400, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: body.text, chat: { id: body.chat_id } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'تم', undefined, threadFetch, 42);
  assert.equal(payloads.length, 2, 'لا إعادة إرسال بعد موت الموضوع');
  assert.ok(!('message_thread_id' in payloads[1]), 'إعادة الإرسال لسه موجّهة للموضوع الميت');
  // مراجعة: سقف الغرافيم وحده مرّر 5001 وحدة.
  assert.ok(safeName('أ' + 'ً'.repeat(5000)).length <= 256, 'اسم عنقود تشكيل تجاوز سقف الوحدات');
  // تدريب: مشارك id=0 مانع اكتمال أبدي لا يُسجَّل من أي باب.
  const boardEnv = { DB: { prepare: (sql) => ({
    bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [
        { id: 0, name: 'زومبي', base_streak: 0, sort: 0 },
        { id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM records')) return { results: [
        { date: '2026-12-30', participant_id: 0, status: 'present' }] };
      return { results: [] };
    },
  }) } };
  const board = await getBoardData(boardEnv);
  assert.deepEqual(board.participants.map((p) => p.id), [1], 'مشارك صفر عدّى حد القراءة');
  assert.deepEqual(board.records, {}, 'سجل مشارك صفر عدّى حد القراءة');
  // مراجعة: visgen='0' قفل الأزرار للأبد و'007' برسالة مضللة.
  const makeEnv = (visgen) => {
    const settings = new Map([['visgen', visgen], ['showTable', '1']]);
    const processed = new Set();
    const sent = [];
    const DB = { prepare: (sql) => ({
      args: [],
      bind(...a) { this.args = a; return this; },
      async all() {
        if (sql.includes('FROM settings')) return { results: [...settings].map(([key, value]) => ({ key, value })) };
        return { results: [] };
      },
      async first() {
        if (sql.includes('FROM settings')) {
          const v = settings.get(this.args[0]);
          return v === undefined ? null : { value: v };
        }
        return null;
      },
      async run() {
        if (sql.includes('processed_updates')) {
          if (sql.startsWith('DELETE')) { processed.delete(this.args[0]); return { success: true, meta: { changes: 1 } }; }
          if (processed.has(this.args[0])) return { success: true, meta: { changes: 0 } };
          processed.add(this.args[0]);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes('INTO settings')) {
          const [key, value] = this.args;
          if (sql.includes("WHERE settings.value = '0'")) {
            if (settings.has(key) && settings.get(key) !== '0') return { success: true, meta: { changes: 0 } };
            settings.set(key, '1');
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT OR IGNORE') && settings.has(key)) return { success: true, meta: { changes: 0 } };
          settings.set(key, value);
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.startsWith('UPDATE settings')) {
          const [value, key, expected] = this.args;
          if (settings.get(key) !== expected) return { success: true, meta: { changes: 0 } };
          settings.set(key, value);
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      },
    }) };
    const fetchFn = async (url, opts) => {
      sent.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(opts?.body ?? '{}').text, chat: { id: JSON.parse(opts?.body ?? '{}').chat_id ?? 999 } } }),
        { headers: { 'content-type': 'application/json' } });
    };
    return { env: { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn, settings, sent };
  };
  const pressVis = (ctx, gen) => handleUpdate({
    update_id: 7001,
    callback_query: { id: 'cb-vis', from: { id: 999 }, data: `vis:showTable:0:${gen}`,
      message: { message_id: 5, chat: { id: 999, type: 'private' } } },
  }, ctx.env, ctx.fetchFn);
  const zero = makeEnv('0');
  const zeroRes = await pressVis(zero, 0);
  assert.notEqual(zeroRes.reason, 'stale-vis-button', 'جيل 0 المخزن قفل زر الإظهار');
  assert.equal(zero.settings.get('showTable'), '0', 'ضغطة vis بجيل 0 ما كتبتش');
  const padded = makeEnv('007');
  const paddedRes = await pressVis(padded, 7);
  assert.equal(paddedRes.reason, 'stale-vis-button', 'جيل 007 غير القانوني نفّذ');
  assert.ok(padded.sent.some((m) => String(m.text ?? '').includes('فاسد')),
    'جيل 007 بلا تشخيص فساد صريح');
});

test('حارس الخطة: توائم بصرية عربية وغير مرئية تأخذ مميّزًا و«…» ليست اسمًا (20:56)', async () => {
  // مراجعة+تدريب 20:56 منفذان: 0/10 توائم بصرية أخذت مميّزًا، واسم
  // عنقوده الأول ضخم رجع «…» فقط فلا هوية.
  const { safeName, nameKeyOf, displayLabels } = await import('../src/bot.js');
  for (const [a, b] of [['أحمد', 'احمد'], ['فاطمة', 'فاطمه'], ['علي', 'على'],
    ['موسى', 'موسي'], ['أحمد', 'أحمد\u200C'], ['أحمد', 'أحمد\u00AD'],
    ['Ahmed', '\u0410hmed'], ['\uFF21hmed', 'Ahmed']]) {
    assert.equal(nameKeyOf(a), nameKeyOf(b), `توأم بصري بلا مفتاح واحد: ${a} / ${b}`);
  }
  const labels = displayLabels([{ id: 7, name: 'أحمد' }, { id: 8, name: 'احمد\u200C' }]);
  assert.match(labels.get('7'), /\(#7\)$/);
  assert.match(labels.get('8'), /\(#8\)$/);
  assert.ok(safeName('أ' + '\u064B'.repeat(500)).startsWith('أ'), 'قنبلة تشكيل أول حرف محَت الاسم (تدريب 08:56، كان «بدون اسم»)');
  assert.notEqual(nameKeyOf('سليم'), nameKeyOf('أحمد'), 'أسماء متميزة انهارت لمفتاح واحد');
});

test('حارس الخطة: زر تسجيل قديم لا يقلب قيمة أحدث وإقفال المشاهدة يسري على الماضي (21:26)', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 1: 'absent' };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const press = (fromId, data) => handleUpdate({
    callback_query: { id: 'cb-stale', from: { id: fromId }, data, message: { message_id: 5, chat: { id: fromId, type: 'private' } } },
  }, envBot, fetchFn);
  // شاشة اتفتحت والسجل ناقص (n) ثم اتسجل غائب: الضغط القديم لا يكتب
  const stale = await press(999, 'set:2026-12-28:1:present:0:n');
  assert.equal(stale.reason, 'stale-set-button', 'زر قديم قلب غيابًا أحدث صامتًا');
  assert.equal(fake.records['2026-12-28'][1], 'absent', 'الكتابة القديمة وصلت قاعدة البيانات');
  assert.ok(sent.some((m) => String(m.body.text ?? '').includes('غائب #')), 'التعارض لم يسمِّ الحالة الحالية');
  // نفس الضغط بالحالة المتوقعة الصحيحة (a) ينفّذ
  await press(999, 'set:2026-12-28:1:present:0:a');
  assert.equal(fake.records['2026-12-28'][1], 'present', 'زر بالحالة المتوقعة الصحيحة اترفض');
  // admin بـcan_view=0: شاشة ماضي وزر ماضي مرفوضان، لا تسريب حالات
  const recPast = await press(555001, 'rec:2026-12-22');
  assert.equal(recPast.reason, 'no-view', 'شاشة تسجيل قديمة سرّبت الحالات لمقفل المشاهدة');
  const setPast = await press(555001, 'set:2026-12-22:1:present:0:n');
  assert.equal(setPast.reason, 'no-view', 'زر ماضٍ نفّذ لمقفل المشاهدة');
});

test('حارس الخطة: فواصل adduser العامة و429 إجابة الزر وشاشة مسح قبل البداية (21:26)', async () => {
  const { handleUpdate } = await import('../src/bot.js');
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  const say = (text) => handleUpdate({
    message: { message_id: 9, from: { id: 999 }, chat: { id: 999, type: 'private' }, text },
  }, envBot, okFetch);
  await say('/adduser 12345 678+901 أحمد admin');
  await say('/adduser 12345 أحمد.مشرف');
  await say('/adduser 12345 أحمد مشرف+');
  assert.ok(!fake.writes.some((w) => w.sql.includes('INSERT INTO telegram_users')),
    'فاصل غير مغطى منح دورًا/شخصًا غلط');
  // 429 على إجابة الزر: لا تعديل ولا إرسال بعدها
  const calls = [];
  const floodFetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith('/answerCallbackQuery')) {
      return new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 60 } }),
        { status: 429, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const flooded = await handleUpdate({
    callback_query: { id: 'cb-429', from: { id: 999 }, data: 'menu', message: { message_id: 5, chat: { id: 999, type: 'private' } } },
  }, envBot, floodFetch);
  assert.equal(flooded.reason, 'rate-limited', '429 إجابة الزر لم يوقف الفعل');
  assert.deepEqual(calls.filter((u) => !u.endsWith('/answerCallbackQuery')), [], 'إرسال ثانٍ أثناء flood-wait');
  // شاشة قبل البداية: أزرار مسح فقط وبلا «الكل حاضر»
  const sent = [];
  const capFetch = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate({
    callback_query: { id: 'cb-pre', from: { id: 999 }, data: 'rec:2026-12-21', message: { message_id: 5, chat: { id: 999, type: 'private' } } },
  }, envBot, capFetch);
  const markup = JSON.stringify(sent.at(-1)?.reply_markup ?? {});
  assert.ok(markup.includes(':none:'), 'شاشة قبل البداية بلا زر مسح');
  assert.ok(!markup.includes(':present:') && !markup.includes('all:'), 'شاشة قبل البداية تعرض تسجيلًا ممنوعًا');
});

test('حارس الخطة: 429 فرع المالك وإجابة منتهية ودور ملزوق ومالك env فاسدة (21:56)', async () => {
  const { handleUpdate, getBotUser, getSettings, SQL_WS } = await import('../src/bot.js');
  const fake = fakeDb({ settingsRows: [{ key: 'start_date', value: ' 2026-12-25 ' }] });
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  assert.equal((await getSettings(envBot)).startDate, '2026-12-25', 'بياض start_date لم يُقصّ');
  for (const cp of [5760, 8195, 8232, 8239, 8287, 12288]) assert.ok(SQL_WS.includes(String(cp)), `SQL_WS ناقص ${cp}`);
  const downgraded = await getBotUser({ ...envBot, OWNER_TELEGRAM_ID: '1.23E+9' }, 444444);
  assert.equal(downgraded.role, 'admin', 'env فاسدة أحيت مالك قاعدة كاملًا');
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  const say = (text) => handleUpdate({ message: { message_id: 9, from: { id: 999 }, chat: { id: 999, type: 'private' }, text } }, envBot, okFetch);
  await say('/adduser 123456789 أحمدadmin');
  await say('/adduser 123456789 مشرفأحمد');
  await say('/adduser 123456789 67890أحمد admin');
  assert.ok(!fake.writes.some((w) => w.sql.includes('INSERT INTO telegram_users')), 'دور/معرّف ملزوق منح صامتًا');
  const calls = [];
  const floodFetch = async (url, init) => {
    calls.push(String(url));
    return String(url).endsWith('/answerCallbackQuery')
      ? new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 60 } }), { status: 429, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const writesBefore = fake.writes.length;
  const flooded = await handleUpdate({ callback_query: { id: 'cb-vis429', from: { id: 999 }, data: 'vis:showStreaks:0:0', message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, floodFetch);
  assert.equal(flooded.reason, 'rate-limited', '429 فرع المالك لم يوقف الفعل');
  assert.deepEqual(calls.filter((u) => !u.endsWith('/answerCallbackQuery')), [], 'إرسال ثانٍ من فرع المالك أثناء flood-wait');
  assert.ok(!fake.writes.slice(writesBefore).some((w) => /showStreaks|visgen/.test(w.sql) || JSON.stringify(w.args??[]).includes('showStreaks')), `كتابة إعداد أثناء flood-wait: ${JSON.stringify(fake.writes.slice(writesBefore).map(w=>w.sql))}`);
  const expiredCalls = [];
  const expiredFetch = async (url, init) => {
    expiredCalls.push(String(url));
    return String(url).endsWith('/answerCallbackQuery')
      ? new Response(JSON.stringify({ ok: false, error_code: 400, description: 'query is too old' }), { status: 400, headers: { 'content-type': 'application/json' } })
      : new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const expired = await handleUpdate({ callback_query: { id: 'cb-old', from: { id: 999 }, data: 'menu', message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, expiredFetch);
  assert.notEqual(expired.reason, 'rate-limited', 'إجابة منتهية سُمّيت rate-limited');
  assert.ok(expiredCalls.some((u) => u.endsWith('/editMessageText') || u.endsWith('/sendMessage')), 'إجابة منتهية أوقفت الشاشة');
});


test('حارس الخطة: مرساة بوت ثابتة ودور ZWNJ ومكرر جارٍ ومالك قديم يُخفَّض وتسميات فريدة (22:26)', async () => {
  const { handleUpdate, displayLabels, cairoNowParts } = await import('../src/bot.js');
  const { computeStreaks } = await import('../../shared/streaks.js');
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  // دور ملزوق بـZWNJ/ZWJ كان يُمنح viewer ويتلوث الاسم (تدريب منفذ)
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const say = (text) => handleUpdate({ message: { message_id: 9, from: { id: 999 },
    chat: { id: 999, type: 'private' }, text } }, envBot, okFetch);
  await say('/adduser 123456789 أحمد\u200Cadmin');
  await say('/adduser 123456789 أحمد\u200Dadmin');
  assert.ok(!fake.writes.some((w) => w.sql.includes('INSERT INTO telegram_users')),
    'دور ملزوق بمحرف تركيب منح viewer صامتًا');
  // سلسلة أسماء مصنوعة كسرت سقف 4 جولات التمييز (مراجعة منفذة)
  const Z = '\u200B';
  const chain = ['أحمد', 'أحمد', `أحمد (#1)${Z}`, `أحمد (#1) (#3)${Z}`,
    `أحمد (#1) (#3) (#4)${Z}`, `أحمد (#1) (#3) (#4) (#5)${Z}`]
    .map((name, i) => ({ id: i + 1, name }));
  // سلسلة المراجعة نفسها: كل اسم مفتاحه يساوي تسمية سابقه بعد جولة تمييز،
  // وZWSP أخير يخفي المميّز المزوّر عن regex فاحتاجت أكثر من 4 جولات
  const labels = displayLabels(chain);
  const keys = [...labels.values()].map((v) => v.replace(/[\u200B-\u200D]/g, ''));
  assert.equal(new Set(keys).size, keys.length, `تسميات متطابقة بصريًا: ${keys.join(' | ')}`);
  // مكرر متزامن: حجز جارٍ لا يُدّعى تنفيذه، والمتمم يُدّعى (تدريب منفذ)
  const dupEnv = (done) => ({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async first() { return sql.includes('FROM processed_updates') ? { done } : null; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async run() {
      if (sql.includes('INSERT OR IGNORE INTO processed_updates')) return { success: true, meta: { changes: 0 } };
      return { success: true, meta: { changes: 1 } };
    },
  }) } });
  const answers = [];
  const capFetch = async (url, init) => { answers.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const pressDup = (done) => handleUpdate({ update_id: 7, callback_query: { id: 'cb-dup',
    from: { id: 999 }, data: 'menu', message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    dupEnv(done), capFetch);
  assert.equal((await pressDup(0)).reason, 'duplicate-in-progress', 'حجز جارٍ صُنّف متممًا');
  assert.ok(String(answers.at(-1).text).includes('لسه بيتنفذ'), 'رد الجارٍ يدّعي التنفيذ');
  assert.equal((await pressDup(1)).reason, 'duplicate-update');
  assert.ok(String(answers.at(-1).text).includes('اتنفذ قبل كده'), 'المتمم بلا تأكيد');
  // مالك قديم: تحذير في الشاشة وزر تخفيض يعمل فعليًا (تدريب منفذ)
  const staleRow = { telegram_id: 555, display_name: 'قديم', role: 'owner', can_view: 1, can_edit: 1, active: 1 };
  const staleDb = { prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async first() {
      if (sql.includes('FROM telegram_users')) return { ...staleRow };
      return null;
    },
    async all() {
      if (sql.includes('FROM telegram_users')) return { results: [{ ...staleRow }] };
      if (sql.includes('FROM settings')) return { results: [{ key: 'ugen:555', value: '0' }] };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("UPDATE telegram_users SET role = 'admin'")) staleRow.role = 'admin';
      return { success: true, meta: { changes: 1 } };
    },
  }) };
  const staleEnv = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: staleDb };
  const sentStale = [];
  const staleFetch = async (url, init) => { sentStale.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const pressStale = (data) => handleUpdate({ callback_query: { id: 'cb-stale', from: { id: 999 },
    data, message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, staleEnv, staleFetch);
  await pressStale('user:555');
  assert.ok(String(sentStale.at(-1).text).includes('مالك قديم'), 'شاشة مالك قديم بلا تحذير');
  assert.ok(JSON.stringify(sentStale.at(-1).reply_markup).includes('ustale:555:0'), 'لا زر تخفيض للمالك القديم');
  await pressStale('ustale:555:0');
  assert.equal(staleRow.role, 'admin', 'زر تخفيض المالك القديم لم يكتب');
  // مرساة البوت عند غياب start_date هي البداية الثابتة كالموقع (مراجعة منفذة)
  const boardDb = { prepare: (sql) => ({
    bind() { return this; },
    async first() { return null; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] };
      if (sql.includes('FROM records')) return { results: [{ date: '2026-12-27', participant_id: 1, status: 'present' }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }) };
  const sentBoard = [];
  await handleUpdate({ message: { message_id: 3, from: { id: 999 },
    chat: { id: 999, type: 'private' }, text: '/board' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: boardDb },
    async (url, init) => { sentBoard.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); });
  const today = cairoNowParts().date;
  const dates = [];
  for (let d = '2026-12-22'; d <= today; d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)) dates.push(d);
  const expected = computeStreaks([{ id: 1, baseStreak: 17 }],
    { '2026-12-27': { 1: 'present' } }, dates)['1'].streak;
  assert.ok(sentBoard.some((m) => String(m.text).includes(`السلسلة: ${expected}`)),
    `سلسلة البوت بمرساة غير البداية الثابتة: ${sentBoard.map((m) => m.text).join(' / ')}`);
});


test('حارس الخطة: ustale SQL صالح وغياب meta فشل وصلاحية الكل حاضر داخل SQL (22:56)', async () => {
  // مراجعة+تدريب 22:56: SQL التخفيض حمل ${SQL_WS} حرفية فمات في SQLite،
  // وغياب meta صدّق كتابة، وإلغاء مشرف أثناء الكل حاضر لم يوقف كتابة.
  const sqls = [];
  const row = { telegram_id: 555, display_name: 'قديم', role: 'owner', can_view: 0, can_edit: 0, active: 1 };
  const DB = { prepare: (sql) => { sqls.push(sql); return {
    bind() { return this; },
    async first() { return sql.includes('FROM telegram_users') ? { ...row } : null; },
    async all() { return { results: sql.includes('FROM telegram_users') ? [{ ...row }] : sql.includes('FROM settings') ? [{ key: 'ugen:555', value: '0' }] : [] }; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }; } };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-2256', from: { id: 999 },
    data, message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  await press('user:555');
  assert.ok(String(sent.at(-1).text).includes('يقدر يسجّل: لأ'),
    `شاشة مالك قديم can_edit=0 تدّعي التسجيل: ${sent.at(-1).text}`);
  await press('ustale:555:0');
  const ustaleSql = sqls.find((s) => s.startsWith("UPDATE telegram_users SET role = 'admin'"));
  assert.ok(ustaleSql && !ustaleSql.includes('${') && ustaleSql.includes('char(9,'),
    `SQL تخفيض مالك قديم فيه placeholder حرفي: ${ustaleSql}`);
  // غياب meta في كتابة تسجيل = فشل صريح لا «اتسجل»
  const noMetaDb = { prepare: (sql) => ({
    bind() { return this; },
    async all() { return { results: sql.includes('FROM participants WHERE id = ?') ? [{ id: 1, name: 'سليم', base_streak: 17, sort: 1 }] : [] }; },
    async first() { return { id: 1 }; },
    async run() { return { success: true }; },
  }) };
  assert.equal(await recordStatus({ DB: noMetaDb },
    { date: '2026-12-30', participantId: 1, status: 'present', updatedBy: 'telegram:777' }),
    'write-failed', 'كتابة بلا meta اتصدقت نجاحًا');
  // كتابات الكل حاضر لمشرف غير مالك البيئة مشروطة بصلاحيته في SQL نفسه
  const allSqls = [];
  const allDb = { prepare: (sql) => { allSqls.push(sql); return {
    bind() { return this; },
    async first() { return { id: 1 }; },
    async all() { return { results: [{ id: 1, name: 'سليم' }] }; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }; } };
  await recordAllPresent({ OWNER_TELEGRAM_ID: '999', DB: allDb }, '2026-12-30', 'telegram:777');
  assert.ok(allSqls.some((s) => s.includes('INSERT INTO records') && s.includes('FROM telegram_users')
    && s.includes('can_edit = 1')), 'كتابة الكل حاضر بلا شرط صلاحية حي في SQL');
});


test('حارس الخطة: توكن مختلط الحالة وصلاحية ملغاة وتوائم غير مرئية (23:26)', async () => {
  // طفرة M2 تسربت: تخفيض حالة سر env عدّى لأن كل توكنات الاختبارات
  // صغيرة أصلًا؛ الصحيح مختلط الحالة ينجح وصورته الصغيرة تُرفض.
  const mixed = { VIEW_TOKEN: 'View-Secret-ABC', ADMIN_TOKEN: 'Admin-Secret-XYZ', WEBHOOK_SECRET: 'Hook-Secret-Q' };
  const okView = await worker.fetch(new Request('https://x.test/api/board?view=View-Secret-ABC'), mixed);
  assert.notEqual(okView.status, 401, 'توكن مشاهدة مختلط الحالة بصورته الصحيحة رُفض');
  const lowView = await worker.fetch(new Request('https://x.test/api/board?view=view-secret-abc'), mixed);
  assert.equal(lowView.status, 401, 'صورة التوكن الصغيرة عدّت المصادقة');
  const lowAdmin = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret-xyz' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), mixed);
  assert.equal(lowAdmin.status, 401, 'صورة توكن المشرف الصغيرة عدّت المصادقة');
  // مراجعة 23:26: إلغاء المشرف أثناء الكتابة يُصنّف auth-revoked لا
  // غائب/مش موجود، في الكل حاضر والفردي معًا.
  const revokedDb = { prepare: (sql) => ({
    bind() { return this; },
    async first() {
      if (sql.includes('FROM participants')) return { id: 1 };
      if (sql.includes('FROM telegram_users')) return null;
      return null;
    },
    async all() {
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم' }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 0 } }; },
  }) };
  const single = await recordStatus({ DB: revokedDb },
    { date: '2026-12-30', participantId: 1, status: 'present', updatedBy: 'telegram:777', authTelegramId: 777 });
  assert.equal(single, 'auth-revoked', 'كتابة فردية بعد إلغاء الصلاحية لم تُصنّف إلغاءً');
  const all = await recordAllPresent({ OWNER_TELEGRAM_ID: '999', DB: revokedDb }, '2026-12-30', 'telegram:777');
  assert.equal(all.recorded, 0, 'الكل حاضر سجّل رغم إلغاء الصلاحية');
  assert.equal(all.skipped.length, 0, 'إلغاء الصلاحية صُنّف غائبًا لم يُسمَّ');
  assert.equal(all.failed[0]?.reason, 'auth-revoked', 'فشل الكل حاضر لم يسمِّ إلغاء الصلاحية');
  // تدريب 23:26: محارف تغيير/وسوم غير مرئية صنعت توائم بلا مميّز.
  const twins = displayLabels([
    { id: 2, name: 'أحمد\uFE00' }, { id: 7, name: 'أحمد\u{E0100}' }, { id: 9, name: 'أحمد\u{E0061}' },
  ]);
  assert.ok(twins.get('2').includes('(#2)'), 'توأم FE00 بلا مميّز');
  assert.ok(twins.get('7').includes('(#7)'), 'توأم E0100 بلا مميّز');
  assert.ok(twins.get('9').includes('(#9)'), 'توأم وسم E0061 بلا مميّز');
  assert.equal(nameKeyOf('أحمد\uFE00'), nameKeyOf('أحمد'), 'مفتاح الاسم لا يطوي مدى التغيير كله');
});

test('حارس الخطة: توأم LRM يأخذ مميزًا وأمر صلاحية قديم لا ينفذ وذيل الشاشة مقصوص (23:56)', async () => {
  const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد\u200E' }, { id: 3, name: 'أحمد\u206A' }]);
  assert.match(labels.get('1'), /\(#1\)/, 'توأم LRM بلا مميز');
  assert.match(labels.get('2'), /\(#2\)/, 'توأم LRM بلا مميز');
  assert.match(labels.get('3'), /\(#3\)/, 'توأم Default Ignorable بلا مميز');
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const stale = await handleUpdate(
    { message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000) - 3 * 86400, text: '/adduser 999003 شخص admin' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.equal(stale.reason, 'stale-command', 'أمر صلاحية قديم نفّذ');
  assert.ok(!fake.writes.some((w) => w.sql.startsWith('INSERT INTO telegram_users')),
    'أمر صلاحية قديم كتب مستخدمًا');
  assert.match(sent.at(-1)?.text ?? '', /قديم التوقيت/, 'رفض الأمر القديم بلا تفسير');
});

test('حارس الخطة: قص ذيل الشاشة لا يقطع إيموجي لنصف surrogate (00:26)', () => {
  const tail = ['الناقصين: ' + 'س'.repeat(3900) + '😀' + 'س'.repeat(200)];
  const out = fitTelegramText(['رأس'], [], tail);
  assert.ok(out.isWellFormed(), 'نص الشاشة غير صالح الترميز بعد القص');
  assert.ok(out.length <= 4096, 'نص الشاشة تجاوز حد Telegram');
});

test('حارس الخطة: CAS ويب وعقد مغلق وموضوع مغلق وحجز مسموم (00:56)', async () => {
  const fake = fakeDb();
  const envX = { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB };
  const post = (url, body) => worker.fetch(new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify(body),
  }), envX);
  const day = new Date().toISOString().slice(0, 10);
  assert.equal((await post('https://x.test/api/record', { date: day, participantId: 1, status: 'absent', expected: null })).status, 200);
  const stale = await post('https://x.test/api/record', { date: day, participantId: 1, status: 'present', expected: null });
  assert.equal(stale.status, 409, 'تبويب قديم دهس غيابًا مسجلًا');
  assert.equal(fake.records[day][1], 'absent', 'التعارض كتب رغم 409');
  assert.equal((await post('https://x.test/api/record', { date: day, participantId: 1, status: 'present', expected: 'absent', admin: true })).status, 400, 'مفتاح مجهول ابتُلع');
  assert.equal((await post('https://x.test/api/record?view=x', { date: day, participantId: 1, status: 'present', expected: 'absent' })).status, 400, 'query ابتُلعت');
  assert.equal(fake.records[day][1], 'absent', 'رفض العقد كتب');
  // موضوع مغلق: إعادة إرسال بلا thread
  const bodies = [];
  let calls = 0;
  const fetchFn = async (url, init) => {
    bodies.push(JSON.parse(init.body)); calls += 1;
    return new Response(JSON.stringify(calls === 1
      ? { ok: false, error_code: 400, description: 'Bad Request: TOPIC_CLOSED' }
      : { ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'سلام', null, fetchFn, 7);
  assert.equal(bodies.length, 2, 'موضوع مغلق لم يُعد الإرسال');
  assert.ok(!('message_thread_id' in bodies[1]), 'إعادة الإرسال حملت thread الميت');
  // حجز done شاذ يُسترد وينفذ
  const fake3 = fakeDb({ processedRows: [[4242, 2]] });
  const res = await handleUpdate(
    { update_id: 4242, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake3.DB },
    async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }));
  assert.notEqual(res.reason, 'in-progress', 'حجز done=2 سمّم التحديث للأبد');
});

test('حارس الخطة: CAS بالمعنى ومسح مستقبلي وصيغة توكن واسم خامل ومعرّف تحديث (01:26)', async () => {
  const { safeName } = await import('../src/bot.js');
  const fake = fakeDb();
  const day = new Date().toISOString().slice(0, 10);
  // صف بصيغة عربية يعرضه الموقع present: CAS بالمعنى لا يقفل الخلية
  (fake.records[day] ??= {})[1] = 'حاضر';
  assert.equal(await recordStatus({ DB: fake.DB }, {
    date: day, participantId: 1, status: 'absent', updatedBy: 'web-admin', expected: 'present',
  }), true, 'CAS الحرفي قفل خلية «حاضر»');
  assert.equal(fake.records[day][1], 'absent');
  // صف missing معروض ناقصًا: expected null يطابقه
  fake.records[day][1] = 'missing';
  assert.equal(await recordStatus({ DB: fake.DB }, {
    date: day, participantId: 1, status: 'present', updatedBy: 'web-admin', expected: null,
  }), true, 'صف missing قفل الخلية رغم عرضه ناقصًا');
  // سجل مستقبلي مسموم يُمسح تصحيحيًا ولا يُكتب
  (fake.records['2099-01-01'] ??= {})[1] = 'present';
  assert.equal(await recordStatus({ DB: fake.DB }, {
    date: '2099-01-01', participantId: 1, status: 'absent', updatedBy: 'web-admin',
  }), false, 'كتابة مستقبلية عدّت');
  assert.equal(await recordStatus({ DB: fake.DB }, {
    date: '2099-01-01', participantId: 1, status: null, updatedBy: 'web-admin',
  }), true, 'مسح مستقبلي مسموم اترفض');
  assert.equal(fake.records['2099-01-01'][1], undefined, 'السجل المستقبلي باقٍ بعد المسح');
  // توكن مشوّه لا يحوّل الإرسال لنداء آخر يُحسب وصولًا
  let called = false;
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '111:abc/../../getMe#x' }, 999, 'سلام', undefined,
      async () => { called = true; return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } })); }),
    /BOT_TOKEN/, 'توكن مشوّه عدّى');
  assert.equal(called, false, 'نداء Telegram انطلق بتوكن مشوّه');
  // اسم بأنماط نشطة يخرج خاملًا
  const inert = safeName('@victim evil.example.com /today +201012345678');
  assert.ok(!/@\w/.test(inert) && !/\s\/[A-Za-z]/.test(inert) && !/example\.com/.test(inert) && !/\+\d/.test(inert), // تحييد الهاتف تسرب بطفرة 10:56: المدخل جاهز والتأكيد ناقص
    `اسم نشط خرج خامًا: ${inert}`);
  // update_id سالب/ضخم فشل مغلق بلا حجز
  const bad = await handleUpdate(
    { update_id: -5, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB },
    async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }));
  assert.equal(bad.reason, 'bad-update-id', 'update_id سالب اتنفذ واتحجز');
});

test('حارس الخطة: لقطة قديمة وحجز تعديل واسم adduser وكتابة خارجية وهدف وهمي (01:56)', async () => {
  // مراجعة+تدريب 01:56 منفذان على SQLite حقيقي بالمخطط الحقيقي.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (777, 'مشرف', 'admin', 1, 1, 1), (123, 'هدف', 'viewer', 1, 0, 1)").run();
  let claimNoMeta = false;
  let lateAbsentHooked = false;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() {
      // غياب يظهر أثناء حلقة «الكل حاضر» بعد فحص الغائبين
      if (!lateAbsentHooked && sql.startsWith('INSERT INTO records') && this.args?.[1] === 1) {
        lateAbsentHooked = true;
        db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-28', 2, 'absent')").run();
      }
      const r = db.prepare(sql).run(...(this.args ?? []));
      if (claimNoMeta && sql.includes('INSERT OR IGNORE INTO processed_updates')) return { success: true };
      return { success: true, meta: { changes: Number(r.changes) } };
    } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-' + data, from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);

  // زر force بلقطة [2] والغائبين صفر لحظة الفحص: غياب 2 المتأخر يفضل
  await press('all:2026-12-28:force:2');
  const day = Object.fromEntries(db.prepare("SELECT participant_id, status FROM records WHERE date = '2026-12-28'").all()
    .map((r) => [r.participant_id, r.status]));
  assert.deepEqual(day, { 1: 'present', 2: 'absent', 3: 'present' },
    'لقطة قديمة قلبت غائبًا لم يُسمَّ في تأكيد');

  // حجز تعديل بلا meta: رسالة صريحة وبلا ختم done
  claimNoMeta = true;
  const edited = await handleUpdate({ update_id: 9001, edited_message: {
    from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/today' } }, envBot, fetchFn);
  claimNoMeta = false;
  assert.equal(edited.handled, false, 'حجز تعديل فاشل اتختم تم');
  assert.ok(sent.some((m) => /حصل خطأ/.test(m.text ?? '')), 'حجز تعديل فاشل صامت');
  assert.equal(db.prepare('SELECT done FROM processed_updates WHERE update_id = 9001').get()?.done, 0);

  // اسم adduser بأنماط نشطة يخرج خاملًا في رسالة النجاح نفسها
  await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/adduser 555111 @victim admin' } }, envBot, fetchFn);
  assert.ok(!sent.some((m) => (m.text ?? '').includes('اتضاف @victim')),
    'رسالة نجاح adduser فعّلت منشن الاسم');

  // كتابة خارجية (admin بلا تسجيل) لا يدهسها زر ترقية قديم
  db.prepare("UPDATE telegram_users SET role = 'admin', can_edit = 0 WHERE telegram_id = 123").run();
  const stale = await press('urole:123:admin:0');
  assert.equal(stale.reason, 'stale-user-button', 'زر قديم دهس كتابة خارجية');
  assert.equal(db.prepare('SELECT can_edit FROM telegram_users WHERE telegram_id = 123').get().can_edit, 0);

  // هدف غير موجود: لا صف ugen وهمي
  const ghost = await press('uactive:424242:0:0');
  assert.equal(ghost.reason, 'no-such-user');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'ugen:424242'").get(), undefined,
    'صف جيل اتخلق لهدف غير موجود');
  db.close();
});

test('حارس الخطة: مشاهد والكل حاضر وustale وهمي وmeta غائبة وعلم شاذ وحجز تعديل رامٍ (02:26)', async () => {
  // طفرة M5 تسربت ومراجعة 02:26 منفذة على SQLite حقيقي.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (555, 'مشاهد', 'viewer', 1, 0, 1), (123, 'هدف', 'viewer', 0, 0, 1), (777, 'محرر', 'admin', 1, 1, 1)").run();
  let casNoMeta = false;
  let claimThrows = false;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() {
      if (claimThrows && sql.includes('INSERT OR IGNORE INTO processed_updates')) throw new Error('claim down');
      const r = db.prepare(sql).run(...(this.args ?? []));
      if (casNoMeta && sql.startsWith('UPDATE telegram_users SET can_view')) return { success: true };
      return { success: true, meta: { changes: Number(r.changes) } };
    } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const pressAs = (id, data) => handleUpdate({ callback_query: { id: 'cb-' + data + id, from: { id }, data,
    message: { message_id: 5, chat: { id, type: 'private' } } } }, envBot, fetchFn);

  const viewerAll = await pressAs(555, 'all:2026-12-28');
  assert.equal(viewerAll.reason, 'no-edit', 'مشاهد نفّذ الكل حاضر');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM records').get().n, 0, 'مشاهد كتب سجلات');

  const ghost = await pressAs(999, 'ustale:424242:0');
  assert.equal(ghost.reason, 'no-such-user');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'ugen:424242'").get(), undefined,
    'ustale خلق صف جيل لهدف وهمي');

  db.prepare("INSERT INTO settings (key, value) VALUES ('ugen:123', '0')").run(); // صف جيل صفر (11:26)
  casNoMeta = true;
  const ambiguous = await pressAs(999, 'uview:123:1:0');
  casNoMeta = false;
  assert.equal(ambiguous.reason, 'write-ambiguous', 'غياب meta اتصنف قديمًا مؤكدًا');
  assert.equal(db.prepare('SELECT can_view FROM telegram_users WHERE telegram_id = 123').get().can_view, 1);
  assert.ok(sent.some((m) => /مش متأكد التغيير اتكتب/.test(m.text ?? '')), 'غموض meta بلا رسالة صريحة');

  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare('UPDATE telegram_users SET can_view = 2 WHERE telegram_id = 123').run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  const gen = Number(db.prepare("SELECT value FROM settings WHERE key = 'ugen:123'").get()?.value ?? 0);
  const fixed = await pressAs(999, `uview:123:1:${gen}`);
  assert.notEqual(fixed.reason, 'stale-user-button', 'علم شاذ 2 قفل الزر للأبد');
  assert.equal(db.prepare('SELECT can_view FROM telegram_users WHERE telegram_id = 123').get().can_view, 1);

  claimThrows = true;
  const edited = await handleUpdate({ update_id: 9002, edited_message: {
    from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/today' } }, envBot, fetchFn);
  claimThrows = false;
  assert.equal(edited.handled, false, 'رمي حجز التعديل اتختم تم');
  db.close();
});

test('حارس الخطة: مغلّف Telegram بأنواع صارمة وقص خام ودور مجهول وstatus NULL (02:56)', async () => {
  const { tg, safeName } = await import('../src/bot.js');
  const envTg = { BOT_TOKEN: '424242424:x' };
  // تدريب 02:56: ok:"false" نصية اتحسبت توصيلًا ناجحًا.
  await assert.rejects(
    tg(envTg, 'sendMessage', {}, async () => new Response(
      JSON.stringify({ ok: 'false', error_code: 403, description: 'blocked' }),
      { headers: { 'content-type': 'application/json' } })),
    (err) => err.errorCode === 403 && err.ambiguous === true,
    'مغلّف ok نصية عدّى نجاحًا أو بلا غموض');
  // error_code:"429" نصية ضيّعت إشارة flood-wait.
  await assert.rejects(
    tg(envTg, 'sendMessage', {}, async () => new Response(
      JSON.stringify({ ok: false, error_code: '429', parameters: { retry_after: 30 } }),
      { status: 429, headers: { 'content-type': 'application/json' } })),
    (err) => err.errorCode === 429 && err.retryAfter === 30,
    'error_code نصية لم تُطبَّع رقميًا');
  // قص خام قبل المسح: اسم مليون حرف يرجع بسرعة وبنفس سقف المخرج.
  const t0 = Date.now();
  const capped = safeName('أ'.repeat(1000000));
  assert.ok(Date.now() - t0 < 100, 'safeName لاسم مليون حرف بطيء رغم القص الخام');
  assert.ok(capped.length <= 256, 'مخرج safeName فوق السقف');

  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (55555, 'غريب', 'superuser', 1, 1, 1), (66666, 'محرر', 'admin', 0, 1, 1)").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB,
    BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: 'tok-secret-test' };
  // مشرف تسجيل بلا مشاهدة لا يأخذ رابط التوكن الكامل (مهمتا 16/649).
  await handleUpdate({ message: { from: { id: 66666 }, chat: { id: 66666, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  assert.ok(!JSON.stringify(sent).includes('#admin='), 'رابط توكن المشرف وصل لمشرف بلا مشاهدة');
  // دور مجهول: تحذير صريح وبلا زر urole ميت.
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'u1', from: { id: 999 }, data: 'users',
    message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const detailBtn = JSON.stringify(sent).match(/"callback_data":"([^"]*55555[^"]*)"/)?.[1];
  assert.ok(detailBtn, 'زر تفاصيل المستخدم المجهول الدور غائب');
  sent.length = 0;
  await handleUpdate({ callback_query: { id: 'u2', from: { id: 999 }, data: detailBtn,
    message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('دور غير معروف')), 'دور مجهول بلا تحذير صريح');
  assert.ok(!JSON.stringify(sent).includes('urole:'), 'زر دور ميت معروض لدور مجهول');
  // status=NULL في قاعدة قديمة: الكل حاضر يسجّله لا يتخطاه كغائب.
  db.prepare("INSERT INTO participants (id, name, sort, active) VALUES (9, 'سليم', 9, 1)").run();
  // قاعدة قديمة بمخطط بلا NOT NULL: إعادة إنشاء الجدول بلا القيد.
  db.exec("ALTER TABLE records RENAME TO records_new; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id))");
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-28', 9, NULL)").run();
  const all = await recordAllPresent({ DB }, '2026-12-28', 'test');
  assert.ok(!all.skipped.some((x) => x.id === 9), 'سجل NULL اتخطى كغائب ضمني');
  assert.equal(db.prepare('SELECT status FROM records WHERE participant_id = 9').get().status, 'present');
  db.close();
});

test('حارس الخطة: أنواع مغلّف Telegram كاملة وبياض بادئ وزر دور قديم وadduser بلا تاريخ (03:26)', async () => {
  const { tg, safeName, handleUpdate } = await import('../src/bot.js');
  const envTg = { BOT_TOKEN: '424242424:x' };
  // مراجعة 03:26: error_code كسري وretry_after منطقي وdescription
  // كائن كانت تُحوَّل بـNumber() فتضيع إشارة أو تُخترع مهلة.
  await assert.rejects(
    tg(envTg, 'sendMessage', {}, async () => new Response(
      JSON.stringify({ ok: false, error_code: 429.5, description: { x: 1 }, parameters: { retry_after: true } }),
      { status: 400, headers: { 'content-type': 'application/json' } })),
    (err) => err.errorCode === 400 && err.retryAfter === undefined && !err.message.includes('[object'),
    'أنواع مغلّف مشوّهة اتحوّلت رقميًا أو دخلت رسالة الخطأ');
  // ok:true بلا result اتحسب توصيلًا ناجحًا (مهمة 380).
  await assert.rejects(
    tg(envTg, 'sendMessage', {}, async () => new Response(
      JSON.stringify({ ok: true, result: null }),
      { headers: { 'content-type': 'application/json' } })),
    (err) => err.ambiguous === true,
    'ok بلا result اتحسب نجاحًا مؤكدًا');
  // قصّ 4096 قبل trim محا اسمًا ببياض بادئ طويل.
  assert.equal(safeName(' '.repeat(4096) + 'أحمد'), 'أحمد', 'بياض بادئ محا الاسم');

  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (55555, 'غريب', 'superuser', 1, 1, 1), (66666, 'محرر', 'admin', 0, 1, 1)").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB,
    BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', ADMIN_TOKEN: 'tok-secret-test' };
  // قائمة المستخدمين: الدور المجهول بعلامة صريحة لا خامًا.
  await handleUpdate({ callback_query: { id: 'v1', from: { id: 999 }, data: 'users',
    message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('دور غير معروف')), 'قائمة بلا علامة دور مجهول');
  // زر urole قديم على دور مجهول: تشخيص صادق وبلا حرق جيل.
  sent.length = 0;
  const staleRole = await handleUpdate({ callback_query: { id: 'v2', from: { id: 999 }, data: 'urole:55555:admin:0',
    message: { message_id: 1, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(staleRole.reason, 'unknown-role', 'زر دور قديم على مجهول اتشخّص غلط');
  assert.ok(Number(db.prepare("SELECT value FROM settings WHERE key = 'ugen:55555'").get()?.value) > 1,
    'زر دور ميت حرق الجيل (البذرة الزمنية من الشاشة مش حجز)');
  assert.equal(db.prepare('SELECT role FROM telegram_users WHERE telegram_id = 55555').get().role, 'superuser');
  // مشرف تسجيل بلا مشاهدة يرى سبب اختفاء زر رابط المشرف.
  sent.length = 0;
  await handleUpdate({ message: { from: { id: 66666 }, chat: { id: 66666, type: 'private' }, text: '/start' } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('صلاحية المشاهدة مقفولة')),
    'اختفاء زر المشرف بلا تفسير لغير المالك');
  // adduser بلا date: رفض بلا كتابة (غياب دليل الوقت لا إعفاء).
  const noDate = await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    text: '/adduser 777001 جديد admin' } }, envBot, fetchFn);
  assert.equal(noDate.reason, 'bad-command-date', 'adduser بلا تاريخ نفّذ');
  assert.equal(db.prepare('SELECT telegram_id FROM telegram_users WHERE telegram_id = 777001').get(), undefined,
    'adduser بلا تاريخ كتب مستخدمًا');
  db.close();
});

test('حارس الخطة 04:00: HEAD يعكس GET بلا جسم وطريقة غلط على مسار معروف 405 بـAllow', async () => {
  const head = await worker.fetch(new Request('https://x.test/', { method: 'HEAD' }), { ...env, BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare: (sql) => ({ all: async () => ({ success: true, results: sql.includes('pragma_table_info') ? [['participants',['id','name','base_streak','sort','active']],['records',['date','participant_id','status','updated_by','updated_at']],['telegram_users',['telegram_id','display_name','role','can_view','can_edit','active']],['settings',['key','value']],['reminder_log',['date','slot','sent_at']],['processed_updates',['update_id','seen_at','claim_token','done']]].flatMap(([t,cs]) => cs.map((name) => ({ t, name, type: ['id','base_streak','sort','active','participant_id','telegram_id','can_view','can_edit','update_id','done'].includes(name) ? 'INTEGER' : 'TEXT', pk: ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'].includes(t + '.' + name) ? 1 : 0 }))) : sql.includes('COUNT(*)') ? [{ p: 3, s: 1 }] : ['participants','records','telegram_users','settings','reminder_log','processed_updates'].map((name) => ({ name })) }) }) } });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const headBoard = await worker.fetch(new Request('https://x.test/api/board', { method: 'HEAD' }), env);
  assert.equal(headBoard.status, 401, 'HEAD بلا توكن لازم يطابق GET');
  const wrong = await worker.fetch(new Request('https://x.test/api/record', { method: 'GET' }), env);
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get('allow'), 'POST');
  const absent = await worker.fetch(new Request('https://x.test/nope', { method: 'GET' }), env);
  assert.equal(absent.status, 404);
});

test('حارس الخطة 04:00: base_streak عربي/كسري وstart_date وtelegram_id غير آمن عند حد القراءة', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { getBoardData } = await import('../src/bot.js');
  const { reminderRecipients } = await import('../src/reminders.js');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO participants (id, name, base_streak, sort, active) VALUES (11,'سليم','١٧',11,1),(12,'أحمد',17.9,12,1),(13,'كارما','x',13,1)").run();
  db.prepare("INSERT INTO settings (key,value) VALUES ('start_date','2026-12-28') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (555,'مشرف','admin',1,1,1)").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      // D1 يقرّب فوق 2^53 لعدد JS بينما node:sqlite يرمي: محاكاة حد D1.
      if (sql.includes('ORDER BY telegram_id')) return { results: [
        { telegram_id: 555, role: 'admin', can_edit: 1, can_view: 1 },
        { telegram_id: 9007199254740992, role: 'admin', can_edit: 1, can_view: 1 }] };
      return { results: db.prepare(sql).all(...(this.args ?? [])) };
    },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const board = await getBoardData({ DB });
  assert.deepEqual(board.participants.filter((x) => x.id > 10).map((x) => x.baseStreak), [17, 17, 0]);
  // كتابة قبل start_date الفعّال مرفوضة بلا صف، والمسح التصحيحي مسموح.
  assert.equal(await recordStatus({ DB }, { date: '2026-12-25', participantId: 11, status: 'present', updatedBy: 't' }), 'before-start');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM records WHERE date='2026-12-25'").get().c, 0);
  // معرّف مقرَّب فوق 2^53 لا يدخل المستلمين، والسليم يدخل مرتبًا.
  assert.deepEqual(await reminderRecipients({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }), [999, 555]);
  db.close();
});

test('حارس الخطة: حجز مستقبلي/فاسد يُسترد وبوابة بداية فاشلة مغلقة وأساس فارسي/كسري (04:26)', async () => {
  // مراجعة 04:26 بتنفيذ فعلي: إصلاح seen_at المعلن في 04:00 ما كانش
  // في الكود، وcatch قراءة الإعدادات فتح بوابة start_date، وبداية
  // مستقبلية سمحت بكتابة مخفية، وأساس «۱۷»/«17.5» صفّر السلسلة.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { getBoardData } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO participants (id, name, base_streak, sort, active) VALUES (11,'سليم','۱۷',11,1),(12,'أحمد','17.5',12,1)").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  db.prepare("INSERT INTO settings (key,value) VALUES ('start_date','2027-01-05') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  db.exec("CREATE TABLE IF NOT EXISTS processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT NOT NULL DEFAULT (datetime('now')), done INTEGER NOT NULL DEFAULT 0)");
  db.prepare("INSERT INTO processed_updates (update_id, seen_at, done) VALUES (7001,'2999-01-01',0),(7002,'garbage',0),(7003,datetime('now','+2 days'),1)").run();
  let settingsDown = false;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (settingsDown && sql.includes('FROM settings')) throw new Error('settings down');
      return { results: db.prepare(sql).all(...(this.args ?? [])) };
    },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const msg = (update_id) => handleUpdate({ update_id, message: {
    from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/today' } }, envBot, fetchFn);

  assert.notEqual((await msg(7001)).reason, 'duplicate-in-progress', 'حجز مستقبلي عالق');
  assert.notEqual((await msg(7002)).reason, 'duplicate-in-progress', 'حجز فاسد عالق');
  assert.equal((await msg(7003)).reason, 'duplicate-update', 'متمم شرعي باحتفاظ +2 يوم اتمسح');

  const board = await getBoardData({ DB });
  assert.deepEqual(board.participants.filter((x) => x.id > 10).map((x) => x.baseStreak), [17, 17],
    'أساس فارسي/كسري نصي صفّر السلسلة');

  // بداية مستقبلية: كتابة قبلها مخفية عند التفعيل فتُرفض بلا صف.
  assert.equal(await recordStatus({ DB }, { date: '2026-12-30', participantId: 11, status: 'present', updatedBy: 't' }), 'before-start');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM records WHERE date='2026-12-30'").get().c, 0);
  // فشل قراءة الإعدادات فشل مغلق لا بوابة مفتوحة.
  settingsDown = true;
  await assert.rejects(recordStatus({ DB }, { date: '2026-12-30', participantId: 11, status: 'present', updatedBy: 't' }));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM records WHERE date='2026-12-30'").get().c, 0);
  db.close();
});

test('حارس الخطة: Authorization مكرر رفض مسمّى وOrigin مكافئ دلاليًا مقبول (04:26)', async () => {
  // تدريب 04:26 منفذ: صحيح+صحيح رجع 401 عامًا، وOrigin بنقطة أخيرة
  // أخد preflight 403 بينما قيمة الإعداد نفسها مطبّعة.
  const envCors = { ...env, ALLOWED_ORIGIN: 'https://example.test' };
  const dup = new Headers();
  dup.append('Authorization', `Bearer ${env.ADMIN_TOKEN}`);
  dup.append('Authorization', `Bearer ${env.ADMIN_TOKEN}`);
  dup.set('content-type', 'application/json');
  const dupRes = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: dup,
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), envCors);
  assert.equal(dupRes.status, 400, 'Authorization مكرر ما اتسمّاش');
  assert.match((await dupRes.json()).error, /مكرر/);

  for (const origin of ['https://example.test.', 'https://example.test:443']) {
    const pre = await worker.fetch(new Request('https://x.test/api/record', {
      method: 'OPTIONS', headers: { Origin: origin },
    }), envCors);
    assert.equal(pre.status, 204, `Origin مكافئ ${origin} اترفض`);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://example.test');
  }
  const evil = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'OPTIONS', headers: { Origin: 'https://example.test.evil.example' },
  }), envCors);
  assert.equal(evil.status, 403, 'أصل غريب قريب الصيغة اتقبل');
});


test('حارس الخطة: تسميات حاضر/غائب مقترنة بصاحبها وretry_after كسري مرفوض (05:26)', async () => {
  // طفرتا 05:26 تسربتا: تبديل STATUS_AR عدّى 362 اختبارًا لأن الوحيد
  // المذكور فيه «غائب #» فحص وجود لا اقتران، وحذف isInteger من
  // retry_after قبل 1.5 وحفظ مهلة كسرية.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { tg, cairoNowParts } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const today = cairoNowParts().date;
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?,1,'present'),(?,2,'absent')").run(today, today);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  await handleUpdate({ update_id: 8101, message: { from: { id: 999 }, chat: { id: 999, type: 'private' },
    date: Math.floor(Date.now() / 1000), text: '/board' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  const boardText = sent.map((m) => m.text ?? '').join('\n');
  assert.match(boardText, /سليم: حاضر ✓/, 'الحاضر المعروف مش مقترن بتسميته');
  assert.match(boardText, /أحمد: غائب #/, 'الغائب المعروف مش مقترن بتسميته');

  const err = await tg({ BOT_TOKEN: '424242424:x', DB }, 'sendMessage', { chat_id: 1, text: 'x' },
    async () => new Response(JSON.stringify({ ok: false, error_code: 429, description: 'flood',
      parameters: { retry_after: 1.5 } }), { status: 429, headers: { 'content-type': 'application/json' } }))
    .then(() => null, (e) => e);
  assert.equal(err?.errorCode, 429);
  // الكسري لا يُقبل قيمةً، لكن 429 نفسه حالة تُحفظ بافتراضي معلن 60
  // بدل ضياع الحظر بين التشغيلات (تدريب 22:56): لا 1.5 ولا لا شيء.
  assert.equal(err?.retryAfter, 60, 'retry_after كسري اتقبل أو 429 بلا افتراضي');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM settings WHERE key='tg_retry_until'").get().c, 1,
    'حالة حظر 429 ما اتحفظتش بالافتراضي');
  db.close();
});

test('حارس الخطة: قبل البداية مصنّف، وسر في حقل عرض محجوب، وحجز NULL يُسترد (05:26)', async () => {
  // مراجعة+تدريب 05:26 منفذان: رفض start_date اتصنّف «مش موجود»،
  // وتوكن ملصوق في عنوان/اسم اتبث للمشاهدين، وحجز done=NULL عالق.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { getBoardData } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO participants (id, name, base_streak, sort, active) VALUES (11,'SECRET-ADMIN-TOKEN-XYZ','١٧٫٥',11,1),(12,'１７',0,12,1)").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  db.prepare("INSERT INTO settings (key,value) VALUES ('title','لوحة SECRET-ADMIN-TOKEN-XYZ'),('start_date','2027-01-05') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  // جدول حجز بصيغة مستوردة بلا NOT NULL على done.
  db.exec('DROP TABLE IF EXISTS processed_updates');
  db.exec('CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, done INTEGER)');
  db.prepare("INSERT INTO processed_updates (update_id, seen_at, done) VALUES (8201, datetime('now'), NULL)").run();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envX = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', ADMIN_TOKEN: 'SECRET-ADMIN-TOKEN-XYZ', DB };
  const board = await getBoardData(envX);
  assert.ok(!JSON.stringify(board).includes('SECRET-ADMIN-TOKEN-XYZ'), 'سر ملصوق اتبث في اللوحة');
  assert.equal(board.participants.find((x) => x.id === 11).baseStreak, 17, 'فاصلة عشرية عربية صفّرت الأساس');
  assert.equal(await recordStatus(envX, { date: '2026-12-30', participantId: 11, status: 'present', updatedBy: 't' }),
    'before-start', 'رفض قبل البداية اتصنّف غلط');
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const res = await handleUpdate({ update_id: 8201, message: { from: { id: 999 },
    chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/today' } }, envX, fetchFn);
  assert.notEqual(res.reason, 'duplicate-in-progress', 'حجز done=NULL عالق للأبد');

  // عقد Content-Type وسر رقمي وAPI قبل البداية.
  const envNum = { VIEW_TOKEN: 6789, ADMIN_TOKEN: 12345, WEBHOOK_SECRET: 9999, DB };
  const wrongType = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
    headers: { 'content-type': 'text/plain', authorization: 'Bearer 12345' },
    body: JSON.stringify({ date: '2026-12-30', participantId: 11, status: 'present' }) }), envNum);
  assert.equal(wrongType.status, 415, 'media type غلط كتب أو اترفض بغير 415');
  const beforeStart = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer 12345' },
    body: JSON.stringify({ date: '2026-12-30', participantId: 11, status: 'present' }) }), envNum);
  assert.equal(beforeStart.status, 400, 'سر رقمي أو تصنيف قبل البداية في API غلط');
  assert.match((await beforeStart.json()).error, /قبل بداية التسجيل/);
  db.close();
});

test('حارس الخطة: سر مقسوم/مرمّز/رقمي محجوب وغياب مشكّل وإعداد مطبّع (05:56)', async () => {
  const { scrubSecrets, getSettings } = await import('../src/bot.js');
  const { normalizeStatus } = await import('../../shared/streaks.js');
  const tok = 'Ab3+xY9/zQ7=wR2t';
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'Ab3+xY9/\nzQ7=wR2t'), '«محجوب»', 'سر مقسوم بسطر اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'Ab3+xY9/\u200BzQ7=wR2t'), '«محجوب»', 'سر مقسوم بمحرف صفري اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, encodeURIComponent(tok)), '«محجوب»', 'سر مرمّز اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 12345678 }, 'لوحة 12345678'), '«محجوب»', 'سر رقمي اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'سليم'), 'سليم', 'اسم سليم اتحجب');
  assert.equal(normalizeStatus('غَائِب'), 'absent', 'غياب مشكّل سقط ناقصًا');
  assert.equal(normalizeStatus('حاضــر'), 'present', 'حضور مطوّل سقط');
  const rows = [{ key: 'showStreaks', value: ' TRUE ' }, { key: 'showTable', value: '1 ' }, { key: 'showRecordCard', value: '0' }];
  const envS = { DB: { prepare: () => ({ async all() { return { results: rows }; } }) } };
  const s = await getSettings(envS);
  assert.deepEqual([s.showStreaks, s.showTable, s.showRecordCard], [true, true, false], 'إعداد إظهار ببياض/حروف كبيرة أخفى عناصر');
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  assert.throws(() => db.prepare("INSERT INTO telegram_users (telegram_id) VALUES (-5)").run(),
    'معرّف مستخدم سالب قبله المخطط');
  assert.match(readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'),
    /del\.meta\?\.changes === 1/, 'حذف changes=0 يُعلن نجاحًا');
  db.close();
});

test('حارس الخطة: حجب سر بترميز مزدوج وكيانات وbase64 وdisplay_name ومتأخر حاضر (06:26)', async () => {
  // مراجعة 06:26 منفذة: ترميز percent مزدوج وكيان HTML وbase64 وسر
  // قصير مساوٍ للحقل مرّت، وdisplay_name خارج الحجب أصلًا، ومتأخر
  // «الكل حاضر» أُعلن ناقصًا بلا قراءة حالته.
  const { readFileSync } = await import('node:fs');
  const { scrubSecrets, recordAllPresent: rap } = await import('../src/bot.js');
  const secret = 'a+b/c=d!e~f';
  const envS = { ADMIN_TOKEN: secret };
  assert.equal(scrubSecrets(envS, 'a%252Bb%252Fc%253Dd!e~f'), '«محجوب»', 'ترميز مزدوج فلت');
  assert.equal(scrubSecrets(envS, 'a&#43;b/c=d!e~f'), '«محجوب»', 'كيان HTML فلت');
  assert.equal(scrubSecrets(envS, Buffer.from(secret, 'utf8').toString('base64')), '«محجوب»', 'base64 فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'abc' }, 'abc'), '«محجوب»', 'سر قصير مساوٍ للحقل فلت');
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم عادي اتحجب');
  const botJs = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.ok((botJs.match(/scrubSecrets\(env, (?:u|target|user)\.display_name\)/g) || []).length >= 3,
    'display_name لسه بره الحجب في سطح عرض');
  let participantsCalls = 0;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM participants')) {
        participantsCalls += 1;
        return { results: participantsCalls === 1 ? [{ id: 1, name: 'سليم' }]
          : [{ id: 1, name: 'سليم' }, { id: 2, name: 'أحمد' }] };
      }
      if (sql.includes('FROM records')) return { results: this.args?.[1] === 2 ? [{ status: 'present' }] : [] };
      return { results: [] };
    },
    async first() {
      if (sql.includes('FROM records')) return this.args?.[1] === 2 ? { status: 'present' } : null;
      return null;
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const out = await rap({ DB }, '2026-12-31', 'test', []);
  assert.deepEqual(out.late, [], 'متأخر حاضر أُعلن ناقصًا');
});

test('حارس الخطة: حذف udel2 بـCAS داخل DELETE وأهلية تذكير تُعاد قبل كل إرسال (06:26)', async () => {
  // تدريب+مراجعة 06:26: بصمة الحذف فُحصت بقراءة والحذف بلا شرطها،
  // ومستلم تذكير أُلغيت صلاحيته أثناء الإرسال وصله التذكير كاملًا.
  const { readFileSync } = await import('node:fs');
  const botJs = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.match(botJs, /DELETE FROM telegram_users[\s\S]*?display_name IS \? AND role IS \? AND can_view IS \? AND can_edit IS \? AND active IS \?/,
    'حذف udel2 بلا حالة متوقعة داخل DELETE');
  const remindersJs = readFileSync(new URL('../src/reminders.js', import.meta.url), 'utf8');
  assert.match(remindersJs, /const eligibleNow = await reminderRecipients\(env\)[\s\S]*?if \(!eligibleNow\.includes\(chatId\)\) \{ revokedDuringDelivery \+= 1; continue; \}/,
    'أهلية مستلم التذكير لا تُعاد قبل الإرسال التالي');
});

test('حارس الخطة: توكن بنفس الطول وأول حرف واختلاف أخير مرفوض في الأسطح الثلاثة (06:56)', async () => {
  // طفرة safeEqual تقارن أول حرف بس تسربت 370/370: كل توكنات الاختبار
  // الغلط كانت مختلفة أول حرف أو الطول. نفس الطول + نفس أول حرف +
  // اختلاف في آخر حرف لازم 401/403 في المشاهدة والتسجيل والويبهوك.
  const e = { VIEW_TOKEN: 'view-token-aaaa', ADMIN_TOKEN: 'admin-token-aaaa', WEBHOOK_SECRET: 'hook-secret-aaaa' };
  const board = await worker.fetch(new Request('https://x.test/api/board?view=view-token-aaab'), e);
  assert.equal(board.status, 401, 'توكن مشاهدة مختلف آخر حرف اتقبل');
  const record = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-token-aaab' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), e);
  assert.equal(record.status, 401, 'توكن مشرف مختلف آخر حرف اتقبل');
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret-aaab' },
    body: '{}',
  }), e);
  assert.equal(hook.status, 403, 'سر ويبهوك مختلف آخر حرف اتقبل');
});

test('حارس الخطة: حجب الأسرار بصيغ base64 بلا Buffer وhex ومقسوم ومعكوس ونتيجة sendMessage بعقد (06:56)', async () => {
  const { scrubSecrets } = await import('../src/bot.js');
  const secret = 'Ab3+xY9/zQ7=wR2tSECRET';
  const e = { ADMIN_TOKEN: secret };
  const b64 = Buffer.from(secret).toString('base64');
  const savedBuffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined; // بيئة Workers بلا nodejs_compat
    assert.equal(scrubSecrets(e, b64), '«محجوب»', 'base64 بلا Buffer فلت');
  } finally { globalThis.Buffer = savedBuffer; }
  assert.equal(scrubSecrets(e, Buffer.from(secret).toString('hex')), '«محجوب»', 'hex فلت');
  assert.equal(scrubSecrets(e, [...secret].join('.')), '«محجوب»', 'مقسوم بنقط فلت');
  assert.equal(scrubSecrets(e, [...secret].join('-')), '«محجوب»', 'مقسوم بشرط فلت');
  assert.equal(scrubSecrets(e, [...secret].reverse().join('')), '«محجوب»', 'معكوس فلت');
  assert.equal(scrubSecrets(e, 'سليم'), 'سليم', 'اسم بريء اتحجب');
  // نتيجة sendMessage ليست رسالة أو لchat آخر: غامضة لا توصيل مؤكد.
  const mkFetch = (result) => async (url, init) => new Response(JSON.stringify({ ok: true, result }),
    { headers: { 'content-type': 'application/json' } });
  for (const bad of [true, 'ok', 123, { message_id: 1, chat: { id: 555 } }]) {
    await assert.rejects(
      () => sendMessage({ BOT_TOKEN: '424242424:x' }, 111, 'سلام', undefined, mkFetch(bad)),
      (err) => err.ambiguous === true, `نتيجة ${JSON.stringify(bad)} اتحسبت توصيلًا`);
  }
  const good = await sendMessage({ BOT_TOKEN: '424242424:x' }, 111, 'سلام', undefined,
    mkFetch({ from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 7, text: 'سلام', chat: { id: 111 } }));
  assert.equal(good.message_id, 7);
});

test('حارس الخطة: غياب مشكَّل/مطوَّل يحرسه CAS وpreserveAbsent وسجل مكرر متعارض يسقط معلنًا (06:56)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { getBoardData } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  // قاعدة مستوردة/قديمة بلا CHECK الحالة: ده أصل السيناريو نفسه.
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT DEFAULT '');
    INSERT INTO participants (id, name, sort, active) VALUES (1, 'سليم', 1, 1);`);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const pid = 1;
  const date = '2026-12-28';
  db.prepare('INSERT INTO records (date, participant_id, status) VALUES (?, ?, ?)').run(date, pid, 'غَائِب');
  // تبويب قديم شاف ناقصًا: CAS expected=null لازم تعارض لا قلب صامت.
  assert.equal(await recordStatus({ DB }, { date, participantId: pid, status: 'present', updatedBy: 'test', expected: null }),
    'conflict', 'غياب مشكَّل اتقلب حاضرًا بلا تأكيد');
  // مشرف شرعي شاف غائبًا: expected=absent لازم يكتب لا يقفل الخلية.
  assert.equal(await recordStatus({ DB }, { date, participantId: pid, status: 'present', updatedBy: 'test', expected: 'absent' }),
    true, 'غياب مشكَّل قفل الخلية على المشرف الشرعي');
  db.prepare('UPDATE records SET status = ? WHERE date = ? AND participant_id = ?').run('غــائب', date, pid);
  assert.equal(await recordStatus({ DB }, { date, participantId: pid, status: 'present', updatedBy: 'test', preserveAbsent: true }),
    'skipped-absent', 'غياب مطوَّل اتقلب في الكل حاضر');
  // سجل مكرر متعارض عند حد القراءة: الخلية تسقط ناقصًا لا آخر-يكسب.
  const dupEnv = { DB: { prepare: (sql) => ({ bind() { return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('JOIN participants')) return { results: [
        { date, participant_id: pid, status: 'absent' },
        { date, participant_id: pid, status: 'present' }] };
      return { results: [{ id: pid, name: 'سليم', base_streak: 0, sort: 1 }] };
    } }) } };
  const board = await getBoardData(dupEnv);
  assert.equal(board.records[date]?.[pid], undefined, 'سجل مكرر متعارض حسمه ترتيب القراءة');
  db.close();
});

test('حارس الخطة: سر مركّب الترميز وحقول startDate/sort ومشارك مكرر ونتيجة إرسال فارغة (07:26)', async () => {
  const { scrubSecrets, getBoardData, sendMessage } = await import('../src/bot.js');
  const secret = 'AbC-123_xYz9';
  const envS = { ADMIN_TOKEN: secret };
  const hex = [...new TextEncoder().encode(secret)].map((b) => b.toString(16).padStart(2, '0'));
  const forms = [
    [...secret].map((c) => `&#38;#${c.codePointAt(0)};`).join(''),
    [...secret].map((c) => `\\u${c.codePointAt(0).toString(16).padStart(4, '0')}`).join(''),
    hex.join(':'),
    [...secret].reverse().join('-'),
  ];
  for (const form of forms) {
    assert.equal(scrubSecrets(envS, `اسم ${form}`), '«محجوب»', `سر مركّب الترميز فلت: ${form.slice(0, 24)}`);
  }
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم عادي اتحجب كذبًا');
  // start_date/sort الخامان قناة تسريب للمشاهد، والمشارك المكرر المتعارض يُعزل.
  const boardEnv = { ADMIN_TOKEN: secret, DB: { prepare: (sql) => ({ bind() { return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [{ key: 'start_date', value: secret }] };
      if (sql.includes('JOIN participants')) return { results: [] };
      return { results: [
        { id: 1, name: 'سليم', base_streak: 17, sort: secret },
        { id: 1, name: 'سليم-نسخة', base_streak: 99, sort: 1 },
        { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
        { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
      ] };
    } }) } };
  const board = await getBoardData(boardEnv);
  assert.ok(!JSON.stringify(board).includes(secret), 'سر خرج في رد اللوحة عبر startDate/sort');
  assert.deepEqual(board.participants.map((p) => p.id), [2], 'مكرر متعارض ما اتعزلش أو متطابق ما اتطواش');
  // نتيجة sendMessage فارغة/ناقصة الهوية غامضة لا توصيل مؤكد.
  for (const result of [{}, { message_id: 5 }, { chat: { id: 999 } }, { chat: { id: 999 }, message_id: -1 }]) {
    const fetchFn = async () => new Response(JSON.stringify({ ok: true, result }),
      { headers: { 'content-type': 'application/json' } });
    await assert.rejects(
      () => sendMessage({ BOT_TOKEN: '1:x' }, 999, 'نص', undefined, fetchFn),
      (e) => e.ambiguous === true, `نتيجة ناقصة اتحسبت توصيلًا: ${JSON.stringify(result)}`);
  }
});

test('حارس الخطة: غياب مشكَّل يدخل تأكيد الكل حاضر في البوت (07:26)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
    CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, role TEXT, can_edit INTEGER, can_view INTEGER, active INTEGER, display_name TEXT);
    CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, done INTEGER, seen_at TEXT);
    INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1), (2, 'أحمد', 0, 2, 1);`);
  const { cairoNowParts, handleUpdate } = await import('../src/bot.js');
  const date = cairoNowParts().date;
  db.prepare('INSERT INTO records (date, participant_id, status) VALUES (?, 1, ?)').run(date, 'غَائِب');
  const DB = { prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async all() { return { results: db.prepare(sql).all(...args) }; },
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async run() { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  }; } };
  const sent = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init?.body ?? '{}');
    sent.push(body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const res = await handleUpdate(
    { update_id: 7701, callback_query: { id: 'cb1', from: { id: 999 }, data: `all:${date}`,
      message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  assert.equal(res.reason, 'confirm-all', 'غياب مشكَّل بره تأكيد الكل حاضر فلا قلب ممكن');
  assert.ok(sent.some((m) => String(m.text).includes('سليم')), 'التأكيد ما سمّاش الغائب المشكَّل');
  db.close();
});

test('حارس الخطة: حجب سر بصيغ مطبّعة كاملة وعزل متعارض الهوية وختم حجز upsert (07:56)', async () => {
  const { scrubSecrets, getBoardData, recordStatus, handleUpdate } = await import('../src/bot.js');
  const tok = 'Ab3+xY9/zQ7=wR2t';
  const env = { ADMIN_TOKEN: tok };
  const join = (ch) => [...tok].join(ch);
  for (const [label, text] of [
    ['word joiner', join('⁠')], ['soft hyphen', join('­')],
    ['variation selector', join('️')], ['combining acute', join('́')],
    ['fullwidth', [...tok].map((c) => String.fromCodePoint(c.codePointAt(0) + 0xfee0)).join('')],
    ['hex escape', [...tok].map((c) => '\\x' + c.charCodeAt(0).toString(16)).join('')],
    ['unicode brace escape', [...tok].map((c) => '\\u{' + c.codePointAt(0).toString(16) + '}').join('')],
  ]) assert.equal(scrubSecrets(env, text), '«محجوب»', `سر بصيغة ${label} اتبث`);
  const b64 = Buffer.from(tok, 'utf8').toString('base64');
  assert.equal(scrubSecrets(env, [...b64].join('-')), '«محجوب»', 'base64 مفصول بشرطات اتبث');
  assert.equal(scrubSecrets(env, [...b64].reverse().join('')), '«محجوب»', 'base64 معكوس اتبث');
  assert.equal(scrubSecrets(env, 'سليم'), 'سليم', 'اسم عادي اتحجب');
  // مشارك متعارض الهوية: سجلاته خارج الحمولة وغير قابل للكتابة.
  const rows = {
    participants: [
      { id: 1, name: 'سليم', base_streak: 17, sort: 1 },
      { id: 1, name: 'غيره', base_streak: 3, sort: 9 },
      { id: 2, name: 'أحمد', base_streak: 15, sort: 2 },
    ],
    records: [
      { date: '2026-12-28', participant_id: 1, status: 'present' },
      { date: '2026-12-28', participant_id: 2, status: 'absent' },
    ],
  };
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('JOIN participants')) return { results: rows.records };
      if (sql.includes('WHERE id = ?')) return { results: rows.participants.filter((p) => p.id === this.args[0]) };
      return { results: rows.participants };
    },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const board = await getBoardData({ DB, ...env });
  assert.deepEqual(board.participants.map((p) => p.id), [2], 'متعارض الهوية بقي في القائمة');
  assert.deepEqual(board.records, { '2026-12-28': { 2: 'absent' } }, 'سجلات المعزول بقيت في الحمولة');
  assert.equal(await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 't' }),
    false, 'متعارض الهوية قابل للكتابة');
  // ختم الإتمام: صف الحجز اختفى فالختم upsert بـchanges=1 لا UPDATE صفر.
  const sqls = [];
  const stampDb = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { results: [] }; },
    async first() { return null; },
    async run() { sqls.push(sql); return { success: true, meta: { changes: 1 } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const res = await handleUpdate(
    { update_id: 8801, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' },
      date: Math.floor(Date.now() / 1000), text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: stampDb }, fetchFn);
  assert.ok(sqls.some((q) => q.includes('INSERT INTO processed_updates (update_id, seen_at, done)')
    && q.includes('ON CONFLICT (update_id) DO UPDATE')), 'ختم الحجز مش upsert');
  assert.notEqual(res.stampFailed, true, 'ختم ناجح أُعلن فاشلًا');
});

test('حارس الخطة: الكل حاضر يعدّ هويات لا صفوف وحجب مركّب وسقف قبل التحويل (08:26)', async () => {
  // مراجعة+تدريب 08:26: مكرر متطابق ضخّم العدد ومتعارض ضاعف الفشل.
  const participants = [
    { id: 1, name: 'سليم', base_streak: 1, sort: 1 },
    { id: 1, name: 'سليم', base_streak: 1, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 1, sort: 2 },
    { id: 2, name: 'غيره', base_streak: 9, sort: 9 },
    { id: 3, name: 'كارما', base_streak: 1, sort: 3 },
  ];
  const writes = [];
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM settings') || sql.includes('typeof(date)')) return { results: [] };
      if (sql.includes('WHERE id = ?')) return { results: participants.filter((p) => p.id === this.args[0]) };
      return { results: participants };
    },
    async first() { return null; },
    async run() { writes.push(this.args); return { success: true, meta: { changes: 1 } }; } }) };
  const res = await recordAllPresent({ DB }, '2026-12-28', 'test');
  assert.equal(res.total, 2, 'الكل حاضر عدّ صفوفًا مكررة/متعارضة');
  assert.equal(res.recorded, 2, 'الكل حاضر سجّل مكررًا أو معزولًا');
  assert.equal(res.failed.length, 0, 'المعزول اتسمّى فشلًا في الكل حاضر');
  assert.equal(writes.length, 2, 'كتابات الكل حاضر مكررة لنفس الخلية');
  // مراجعة 08:26: entity->percent عدّى، وسر ضخم وقّع RangeError.
  const secret = 'AbC-123_xYz!9';
  const entityPercent = [...secret].map((c) => `&#37;${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, entityPercent), '«محجوب»', 'تركيب entity/percent فلت من الحجب');
  const huge = 'x'.repeat(200000);
  assert.equal(scrubSecrets({ ADMIN_TOKEN: huge }, 'اسم عادي'), 'اسم عادي', 'سر ضخم وقّع الحجب');
  // تدريب 08:26: اسم مليوني كان يحوّل كله قبل القصّ؛ الناتج مقصوص بسقف.
  const longName = ' '.repeat(50000) + secret + 'a'.repeat(1000000);
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, longName), '«محجوب»', 'سر بعد بياض بادئ طويل فلت');
  assert.ok(scrubSecrets({ ADMIN_TOKEN: secret }, 'a'.repeat(1000000)).length <= 8192, 'حجب الاسم الطويل بلا سقف قبل التحويل');
});

test('حارس الخطة: حجب تركيب ترميز وفواصل ومعزول الكل حاضر يُسمّى (08:56)', async () => {
  const secret = 'AbC123xYz9';
  const pctDotted = [...secret].map((c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('.');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, pctDotted), '«محجوب»', 'تركيب percent وفواصل فلت من الحجب');
  const entityDashed = [...secret].map((c) => '&#' + c.charCodeAt(0) + ';').join('-');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, entityDashed), '«محجوب»', 'تركيب كيانات وفواصل فلت من الحجب');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'سليم'), 'سليم', 'اسم سليم اتحجب');
  const participants = [
    { id: 1, name: 'سليم', base_streak: 1, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 1, sort: 2 },
    { id: 2, name: 'غيره', base_streak: 9, sort: 9 },
  ];
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM settings') || sql.includes('typeof(date)')) return { results: [] };
      if (sql.includes('WHERE id = ?')) return { results: participants.filter((p) => p.id === this.args[0]) };
      return { results: participants };
    },
    async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const res = await recordAllPresent({ DB }, '2026-12-28', 'test');
  assert.deepEqual(res.isolated, [2], 'معزول تعارض الهوية اختفى من نتيجة الكل حاضر');
  assert.equal(res.recorded, 1, 'الكل حاضر سجّل معزولًا');
});

test('حارس الخطة: دوران ومهلة حظر وحجز نصي ومسح مستقبلي وإعادة idempotent (10:26)', async () => {
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init?.body ?? '{}'));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const msg = (text) => ({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text } });
  const press = (data) => ({ callback_query: { id: 'cb-1026', from: { id: 999 }, data, message: { message_id: 9, chat: { id: 999, type: 'private' } } } });

  // تدريب 10:26: دوران متعارضان ابتلع أولهما في الاسم ومنح الثاني.
  const fake1 = fakeDb();
  await handleUpdate(msg('/adduser 123456789 أحمد admin viewer'),
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake1.DB }, fetchFn);
  assert.ok(sent.at(-1).text.includes('ملتبسة'), 'دوران في أمر واحد بلا توضيح');
  assert.ok(!fake1.writes.some((w) => w.sql.includes('INSERT INTO telegram_users')),
    'دوران في أمر واحد كتبا صلاحية');

  // تدريب 10:26: إعادة نفس طلب CAS بعد التزامه رجعت تعارضًا مضللًا.
  const fake2 = fakeDb();
  const env2 = { DB: fake2.DB };
  assert.equal(await recordStatus(env2, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: null }), true);
  assert.equal(await recordStatus(env2, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: null }), true,
    'إعادة نفس الطلب بعد التزامه ليست idempotent');
  assert.equal(await recordStatus(env2, { date: '2026-12-28', participantId: 1, status: null, updatedBy: 'test', expected: 'present' }), true);
  assert.equal(await recordStatus(env2, { date: '2026-12-28', participantId: 1, status: null, updatedBy: 'test', expected: 'present' }), true,
    'إعادة نفس المسح بعد التزامه ليست idempotent');

  // مراجعة 10:26: فشل حجز رسالة نصية كان صمتًا كاملًا.
  const fake3 = fakeDb();
  const orig3 = fake3.DB.prepare;
  fake3.DB.prepare = (sql) => {
    const stmt = orig3(sql);
    if (sql.includes('INSERT OR IGNORE INTO processed_updates')) {
      stmt.run = async () => ({ success: false, meta: { changes: 0 } });
    }
    return stmt;
  };
  const claimRes = await handleUpdate({ update_id: 777001, ...msg('/start') },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake3.DB }, fetchFn);
  assert.equal(claimRes.reason, 'claim-failed');
  assert.ok(sent.at(-1).text.includes('حصل خطأ'), 'فشل حجز نصي بلا رسالة للمستخدم');

  // مراجعة 10:26: كتابة بوت أثناء flood-wait معروف التزمت بلا تأكيد.
  const fake4 = fakeDb();
  const orig4 = fake4.DB.prepare;
  fake4.DB.prepare = (sql) => {
    const stmt = orig4(sql);
    if (sql.includes("key = 'tg_retry_until'")) {
      stmt.all = async () => ({ results: [{ value: String(Date.now() + 3600 * 1000) }] });
    }
    return stmt;
  };
  const floodRes = await handleUpdate(press('set:2026-12-28:1:present'),
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake4.DB }, fetchFn);
  assert.equal(floodRes.reason, 'rate-limited', 'كتابة بوت أثناء مهلة حظر معروفة نفذت');
  assert.ok(!fake4.writes.some((w) => w.sql.startsWith('INSERT INTO records')),
    'كتابة بوت التزمت أثناء مهلة الحظر');

  // مراجعة 10:26: شاشة مستقبل في البوت مسح تصحيحي فقط، وstart_date
  // الفاسد يظهر للمالك في اللوحة لا اللوج بس.
  const fake5 = fakeDb({ settingsRows: [{ key: 'start_date', value: '2026-13-01' }] });
  const env5 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake5.DB };
  const futureDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const recRes = await handleUpdate(press(`rec:${futureDate}`), env5, fetchFn);
  assert.equal(recRes.handled, true, 'شاشة مسح مستقبلي في البوت مرفوضة');
  const buttons = JSON.stringify(sent.at(-1).reply_markup ?? {});
  assert.ok(buttons.includes('مسح ؟') && !buttons.includes('حاضر ✓') && !buttons.includes('الكل حاضر'),
    'شاشة المستقبل ليست مسحًا تصحيحيًا فقط');
  await handleUpdate(press('board'), env5, fetchFn);
  assert.ok(sent.at(-1).text.includes('start_date'), 'start_date الفاسد صامت عن المالك');
});

test('حارس الخطة: fitTelegramText بذيل متعدد الأسطر لا يتجاوز حد Telegram (10:56)', () => {
  // مراجعة 10:56 منفذة: ذيل [ضخم, قصير] خرج 5007 فوق حد 4096.
  const out = fitTelegramText(['head'], [], ['x'.repeat(5000), 'y']);
  assert.ok(out.length <= 4000, `ناتج fitTelegramText ${out.length} فوق الميزانية`);
  const out2 = fitTelegramText(['head'], ['a'.repeat(3000)], ['b'.repeat(3000), 'c'.repeat(3000)]);
  assert.ok(out2.length <= 4000, `ناتج ببنود وذيل ضخمين ${out2.length} فوق الميزانية`);
});

test('حارس الخطة: نتيجة editMessageText المشوّهة تشغّل بديل الإرسال (11:26)', async () => {
  const fake = fakeDb();
  const calls = [];
  const fetchFn = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = JSON.parse(init.body); calls.push(method);
    const result = method === 'editMessageText' ? false
      : method === 'sendMessage' ? { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 9, text: body.text, chat: { id: body.chat_id } }
      : true;
    return new Response(JSON.stringify({ ok: true, result }),
      { headers: { 'content-type': 'application/json' } });
  };
  const res = await handleUpdate({ callback_query: { id: 'cb', from: { id: 999 }, data: 'menu',
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  assert.equal(res.handled, true);
  assert.ok(calls.includes('sendMessage'), 'نتيجة تعديل مشوّهة اتحسبت نجاحًا بلا بديل');
});

test('حارس الخطة: علامة قصّ fitTelegramText داخل الميزانية وسلاسل بلا تكرار (11:56)', async () => {
  // تدريب 11:56 منفذ: ملء الميزانية بالبنود ثم علامة خارجها.
  const items = Array.from({ length: 60 }, (_, i) => 'بند ' + i + ' ' + 'x'.repeat(90));
  const out = fitTelegramText(['head'], items, ['tail']);
  assert.ok(out.length <= 4000, `ناتج fitTelegramText ${out.length} فوق الميزانية مع العلامة`);
  assert.ok(out.includes('مش معروضين'), 'علامة القصّ غائبة رغم حذف بنود');
  // تدريب 11:56 منفذ: تكرار النهاردة/مفتاح فاسد ضخّم السلسلة.
  const { computeStreaks } = await import('../../shared/streaks.js');
  const records = { '2026-12-30': { 1: 'present' }, '2026-12-31': { 1: 'present' }, '2026-13-40': { 1: 'present' }, garbage: { 1: 'present' } };
  const clean = computeStreaks([{ id: 1, baseStreak: 17 }], records, ['2026-12-30', '2026-12-31']);
  const dup = computeStreaks([{ id: 1, baseStreak: 17 }], records, ['2026-12-30', '2026-12-31', '2026-12-31', '2026-12-30']);
  assert.equal(clean['1'].streak, 19, 'سلسلة نظيفة غلط');
  assert.equal(dup['1'].streak, 19, 'تواريخ مكررة ضخّمت السلسلة');
  const implicit = computeStreaks([{ id: 1, baseStreak: 17 }], records);
  assert.equal(implicit['1'].streak, 19, 'مفاتيح فاسدة ضخّمت السلسلة');
});

test('حارس الخطة: هاشتاج عربي وبادئة تحكم طويلة في الاسم (12:26)', async () => {
  const { safeName } = await import('../src/bot.js');
  // مراجعة 12:26: كسر # كان قبل حرف لاتيني بس فالهاشتاج العربي نشط.
  assert.ok(safeName('#صلاة_الفجر').includes('#\u200c'), 'هاشتاج عربي نشط في الاسم');
  assert.ok(!safeName('#1 سليم').includes('#\u200c'), 'مميّز هوية #1 اتكسر');
  // مراجعة 12:26: بادئة تحكم/ZWSP أطول من ميزانية القصّ محَت الاسم.
  assert.equal(safeName('\u0001'.repeat(5000) + 'أحمد'), 'أحمد');
  assert.equal(safeName('\u200b'.repeat(5000) + 'أحمد'), 'أحمد');
});


test('حارس الخطة: غايب وهاشتاج رقمي وبادئة غير مرئية وتوائم (12:56)', async () => {
  const { safeName, displayLabels } = await import('../src/bot.js');
  // مراجعة 12:56: هاشتاج يبدأ برقم وفيه حرف نشط، ومميّز #1 وحده سليم.
  assert.ok(safeName('#1أحمد').includes('#\u200c'), 'هاشتاج رقمي البداية نشط');
  assert.ok(!safeName('#1 سليم').includes('#\u200c'), 'مميّز هوية #1 اتكسر');
  // مراجعة 12:56: بادئة FE0F/حشوة هانغول أطول من الميزانية محَت الاسم.
  assert.equal(safeName('\uFE0F'.repeat(5000) + 'أحمد'), 'أحمد');
  assert.equal(safeName('\u3164'.repeat(5000) + 'أحمد'), 'أحمد');
  // تدريب 12:56: توائم يونانية/أرمنية/شيروكي تأخذ مميّزًا كالسيريلية.
  const labels = displayLabels([{ id: 1, name: 'Ahmed' }, { id: 2, name: '\u0391hmed' }, { id: 3, name: 'Omar' }, { id: 4, name: '\u0555mar' }]);
  assert.ok(labels.get('1').includes('(#1)') && labels.get('2').includes('(#2)'), 'توأم يوناني بلا مميّز');
  assert.ok(labels.get('3').includes('(#3)') && labels.get('4').includes('(#4)'), 'توأم أرمني بلا مميّز');
});

test('حارس الخطة: اعتماد غائب غير مرفوض وstart_date برّه النطاق معلن (13:26)', async () => {
  const missing = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).code, 'auth-missing', 'غياب الاعتماد اتشخّص رفضًا');
  const wrong = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal((await wrong.json()).code, 'auth-rejected', 'اعتماد مرفوض بلا تصنيف');
  const { getSettings } = await import('../src/bot.js');
  const dbOf = (value) => ({ prepare: () => ({ bind() { return this; },
    all: async () => ({ results: [{ key: 'start_date', value }] }) }) });
  assert.equal((await getSettings({ DB: dbOf('2026-12-20') })).startDateOutOfRange, '2026-12-20',
    'بداية قبل المبادرة ابتُلعت صامتًا');
  assert.equal((await getSettings({ DB: dbOf('2027-12-22') })).startDateOutOfRange, '2027-12-22',
    'خطأ سنة مستقبلي ابتُلع صامتًا');
  assert.equal((await getSettings({ DB: dbOf('2026-12-22') })).startDateOutOfRange, '',
    'بداية صالحة اتعلمت برّه النطاق كذبًا');
});

test('حارس الخطة: أسطح 13:56 — غياب # ووسم سر وهوية نصية ومعزول غير صالح', async () => {
  const { getBoardData, getBotUser, handleUpdate, recordStatus, safeName, scrubSecrets } = await import('../src/bot.js');
  // طفرة 13:56 تسربت: حذف '#' من preserveAbsent قلب الغياب حاضرًا.
  const fake = fakeDb();
  fake.records['2026-12-28'] = { 1: '#' };
  assert.equal(await recordStatus({ DB: fake.DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'غياب # اتقلب حاضرًا');
  assert.equal(fake.records['2026-12-28'][1], '#');
  // تدريب 13:56: سر بمحارف وسم غير مرئية في اسم مرّ الحجب والعرض.
  const secret = 'Tok3n-XYZ-9876';
  const tagged = 'أحمد' + [...secret].map((c) => String.fromCodePoint(0xE0000 + c.codePointAt(0))).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, tagged), '«محجوب»', 'سر وسمي اتبث في الاسم');
  assert.ok(!/[\u{E0000}-\u{E007F}]/u.test(safeName(tagged)), 'محارف الوسم بقيت في الاسم المعروض');
  // تدريب 13:56: هوية نصية بصفر بادئ منحت المالك وقائمة توكن المشرف.
  const fake2 = fakeDb();
  assert.equal(await getBotUser({ OWNER_TELEGRAM_ID: '12345', BOT_TOKEN: '424242424:x', DB: fake2.DB }, '012345'), null, 'هوية نصية منحت المالك');
  let sentCount = 0;
  const res = await handleUpdate({ update_id: 135601, message: { from: { id: '012345' }, chat: { id: '012345', type: 'private' }, text: '/start' } },
    { OWNER_TELEGRAM_ID: '12345', BOT_TOKEN: '424242424:x', DB: fake2.DB },
    async () => { sentCount += 1; return new Response(JSON.stringify({ ok: true, result: {} }), { headers: { 'content-type': 'application/json' } }); });
  assert.equal(res.reason, 'bad-sender-id', 'هوية نصية عدّت بوابة التحديث');
  assert.equal(sentCount, 0, 'قائمة خرجت لهوية مشوّهة النوع');
  // مراجعة 13:56: مشارك نشط بمعرّف غير صالح اختفى من الاكتمال والتذكير.
  const db = { prepare: (sql) => ({ bind() { return this; }, all: async () => ({
    results: sql.includes('FROM participants')
      ? [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }, { id: 0, name: 'شبح', base_streak: 0, sort: 2 }, { id: 'x', name: 'شبح٢', base_streak: 0, sort: 3 }]
      : sql.includes('FROM settings') ? [] : [],
  }) }) };
  const board = await getBoardData({ DB: db });
  assert.equal(board.participants.length, 1);
  assert.equal(board.isolatedCount, 2, 'معزول غير صالح المعرّف لا يمنع الاكتمال الكاذب');
  // مراجعة 13:56: sort=NULL أول في SQL وآخر في الواجهة.
  const botSrc = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'));
  assert.ok((botSrc.match(/ORDER BY (?:p\.)?sort IS NULL/g) ?? []).length >= 5, 'ترتيب NULL رجع أولًا في استعلام مشاركين');
});

test('حارس الخطة: توأم قرآني وترميزات سر ومعزول مكرر وخلية مجهول+معروف (14:26)', async () => {
  const { getBoardData, recordAllPresent: rap2, recordStatus: rs2 } = await import('../src/bot.js');
  // تدريب 14:26: علامة وقف قرآنية U+06D6 توأم بلا مميّز.
  const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد\u06D6' }]);
  assert.ok([...labels.values()].every((l) => /\(#\d\)/.test(l)), 'توأم بعلامة قرآنية بلا مميّز');
  // تدريب 14:26: base32/quoted-printable/UTF-16LE-base64 مرّت الحجب.
  const tok = 'Ab3xY9zQ7wR2tK8m';
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'IFRDG6CZHF5FCN3XKIZHISZYNU======'), '«محجوب»', 'base32 فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, [...tok].map((c) => '=' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).join('')), '«محجوب»', 'quoted-printable فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, Buffer.from(tok, 'utf16le').toString('base64')), '«محجوب»', 'UTF-16LE base64 فلت');
  // مراجعة 14:26: صفّان بنفس المعرّف الفاسد هوية واحدة في العدّاد.
  const dbDup = { prepare: (sql) => ({ bind() { return this; }, all: async () => ({
    results: sql.includes('FROM participants')
      ? [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }, { id: 0, name: 'شبح', base_streak: 0, sort: 2 }, { id: 0, name: 'شبح', base_streak: 0, sort: 2 }]
      : [],
  }) }) };
  assert.equal((await getBoardData({ DB: dbDup })).isolatedCount, 1, 'معزول مكرر عُدّ مرتين');
  // مراجعة 14:26: تعارض base_streak وحده معزول في «الكل حاضر» لا «مش موجود».
  const rowsAll = [
    { id: 1, name: 'سليم', base_streak: 17, sort: 1 },
    { id: 1, name: 'سليم', base_streak: 99, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
  ];
  const dbAll = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    all: async function () {
      if (sql.includes('FROM settings') || sql.includes('typeof(date)')) return { results: [] };
      if (sql.includes('WHERE id = ?')) return { results: rowsAll.filter((r) => r.id === this.args[0]).slice(0, 1) };
      return { results: rowsAll };
    },
    first: async () => null,
    run: async () => ({ success: true, meta: { changes: 1 } }),
  }) };
  const allRes = await rap2({ DB: dbAll }, '2026-12-31', 'test');
  assert.deepEqual(allRes.isolated, [1], 'متعارض base_streak لم يُعزل في الكل حاضر');
  assert.equal(allRes.recorded, 1);
  // مراجعة 14:26: مسح خلية مجهول+معروف لا يعلن نجاحًا كاذبًا.
  const dbCell = { prepare: (sql) => ({ bind() { return this; },
    all: async () => ({ results: sql.includes('FROM participants')
      ? [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }]
      : [{ status: '???' }, { status: 'present' }] }),
    first: async () => null,
    run: async () => ({ success: true, meta: { changes: 0 } }),
  }) };
  assert.equal(await rs2({ DB: dbCell }, { date: '2026-12-31', participantId: 1, status: null, updatedBy: 'test', expected: null }),
    'conflict', 'مسح مجهول+معروف أعلن نجاحًا كاذبًا');
});

test('حارس الخطة: حدود 14:56 — مالك 15 رقمًا وcharset كبيرة وHTTP حاسم ونص نتيجة وسر مقسوم وstart_date متعارض ونوع مجهول', async () => {
  const owner = await getBotUser({ OWNER_TELEGRAM_ID: '123456789012345', BOT_TOKEN: '1:x' }, 123456789012345);
  assert.equal(owner?.role, 'owner', 'مالك 15 رقمًا اتقفل برّه البوت');
  const cs = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', authorization: 'Bearer admintoken' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1 }),
  }), { VIEW_TOKEN: 'viewtoken', ADMIN_TOKEN: 'admintoken' });
  assert.notEqual(cs.status, 415, 'charset=UTF-8 كبيرة اترفضت كترميز غير مدعوم');
  await assert.rejects(
    tg({ BOT_TOKEN: '1:x' }, 'sendMessage', {}, async () => new Response(
      JSON.stringify({ ok: false, error_code: 400, parameters: { retry_after: 600 } }),
      { status: 429, headers: { 'content-type': 'application/json' } })),
    (e) => e.errorCode === 429 && e.retryAfter === 600, 'HTTP 429 بجسم 400 أخفى flood');
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '1:x' }, 999, 'نص أصلي', undefined, async () => new Response(
      JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, chat: { id: 999 }, text: 'نص تاني' } }),
      { status: 200, headers: { 'content-type': 'application/json' } })),
    /contract mismatch/, 'نص نتيجة مختلف اتحسب توصيلًا');
  const secret = 'A'.repeat(20) + 'B'.repeat(20);
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'A'.repeat(20)), '«محجوب»', 'نصف سر في حقل اتبث');
  const db = { prepare: () => ({ bind() { return this; },
    all: async () => ({ results: [
      { key: 'start_date', value: '2026-12-25' }, { key: 'start_date', value: '2026-12-27' }] }),
    first: async () => null, run: async () => ({ success: true, meta: { changes: 1 } }) }) };
  assert.equal((await getSettings({ DB: db })).startDateInvalid, true, 'تعارض start_date بلا علم تحذير');
  const unknown = await handleUpdate({ update_id: 5, my_chat_member: { from: { id: 999 } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x' }, async () => { throw new Error('no call'); });
  assert.equal(unknown.reason, 'unsupported-update:my_chat_member');
});

test('حارس الخطة: أسطح 15:26 — مخطط رابط ونوع مجهول وpercent شاردة وتساوي توكنين وflood مجهول ودليل تغيير وتعديل قديم', async () => {
  const { safeName } = await import('../src/bot.js');
  assert.ok(safeName('tg://resolve?domain=attacker').includes(':\u200c//'), 'رابط tg:// نشط في الاسم');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'Abcdef123456' }, '%41bcdef123456%'), '«محجوب»', 'سر مرمّز مع % شاردة اتبث');
  const sent = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init?.body ?? '{}'); sent.push({ url, body });
    const isEdit = String(url).includes('editMessageText');
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 5, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 },
      ...(isEdit ? { text: 'نص قديم' } : {}) } }), { headers: { 'content-type': 'application/json' } });
  };
  const fake = fakeDb();
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const gift = await handleUpdate({ update_id: 152601, message: { from: { id: 999 },
    chat: { id: 999, type: 'private' }, gift: { id: 'g1' } } }, envBot, fetchFn);
  assert.equal(gift.reason, 'non-text-message', 'هدية وقعت في القائمة العامة');
  assert.ok(sent.some((m) => String(m.body.text ?? '').includes('ما اتسجلش حاجة')), 'هدية بلا رد صريح');
  // تساوي التوكنين لا يتكشف من شكل الرد قبل المصادقة
  const eqEnv = { VIEW_TOKEN: 'same-token-123', ADMIN_TOKEN: 'same-token-123' };
  const noTok = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' }), eqEnv);
  assert.equal((await noTok.json()).code, 'auth-missing', 'غياب التوكن كشف تساوي التوكنين');
  const eqTok = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer same-token-123' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }) }), eqEnv);
  assert.equal(eqTok.status, 401); assert.equal((await eqTok.json()).code, 'auth-rejected', 'شكل رفض التساوي مختلف');
  // flood مجهول (قراءة الإعدادات ترمي) يقفل إضافة مستخدم
  const dbThrow = { prepare: (sql) => { const stmt = fake.DB.prepare(sql);
    return { bind(...a) { stmt.bind(...a); return this; }, run: () => stmt.run(),
      first: () => stmt.first(),
      all: async () => { if (sql.includes('tg_retry_until')) throw new Error('settings down'); return stmt.all(); } }; } };
  const before = fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length;
  const add = await handleUpdate({ update_id: 152602, message: { from: { id: 999 },
    chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000),
    text: '/adduser 555123 أحمد viewer' } }, { ...envBot, DB: dbThrow }, fetchFn);
  assert.equal(add.reason, 'write-failed', 'flood مجهول فتح الكتابة');
  assert.equal(fake.writes.filter((w) => w.sql.startsWith('INSERT INTO telegram_users')).length, before, 'إضافة اتكتبت رغم flood مجهول');
  // تعديل بنص قديم يشغّل بديل الإرسال
  sent.length = 0;
  await handleUpdate({ update_id: 152603, callback_query: { id: 'cb1526', from: { id: 999 },
    data: 'menu', message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.ok(sent.some((m) => String(m.url).includes('sendMessage')), 'تعديل قديم النص بلا بديل إرسال');
});

test('حارس الخطة: 15:56 — مميّز مزوّر بأرقام غير ASCII وRetry-After بتاريخ وويبهوك بسر مشترك', async () => {
  const labels = displayLabels([
    { id: 2, name: 'أحمد' }, { id: 5, name: 'أحمد (#٢)' },
    { id: 6, name: 'أحمد (#２)' }, { id: 7, name: 'أحمد (#۲)' },
  ]);
  assert.equal(labels.get('5'), 'أحمد (#٢) (#5)', 'مميّز عربي-هندي مزوّر فلت');
  assert.equal(labels.get('6'), 'أحمد (#２) (#6)', 'مميّز كامل العرض مزوّر فلت');
  assert.equal(labels.get('7'), 'أحمد (#۲) (#7)', 'مميّز مشرقي مزوّر فلت');
  // 429 بترويسة HTTP-date: المهلة تُحسب وتُحفظ لا تضيع
  const saved = [];
  const db = { prepare: () => ({ bind: (...a) => { saved.push(a); return { run: async () => ({ success: true }) }; } }) };
  const when = new Date(Date.now() + 3600_000).toUTCString();
  const fetchFn = async () => new Response(JSON.stringify({ ok: false, error_code: 429 }),
    { status: 429, headers: { 'content-type': 'application/json', 'retry-after': when } });
  await assert.rejects(
    tg({ BOT_TOKEN: '424242424:synthetic', DB: db }, 'sendMessage', { chat_id: 1, text: 'x' }, fetchFn),
    (e) => e.errorCode === 429 && e.retryAfter > 3500 && e.retryAfter <= 3600,
    'مهلة HTTP-date ضاعت');
  assert.equal(saved.length, 1, 'tg_retry_until لم تُحفظ من تاريخ Retry-After');
  // ويبهوك سرّه يساوي VIEW المنشور: فشل مغلق حتى بالترويسة الصحيحة
  const shared = 'synthetic-shared-secret-value-0123456789';
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': shared },
    body: JSON.stringify({ update_id: 155601 }),
  }), { VIEW_TOKEN: shared, WEBHOOK_SECRET: shared, ADMIN_TOKEN: 'synthetic-admin-0123456789abcdef' });
  assert.equal(hook.status, 403, 'سر ويبهوك مشترك مع VIEW قُبل');
});

test('حارس الخطة 16:26: active شاذ/متعارض يُعزل وسجل نصي الهوية يظهر وتعـارض إظهار يخفي وسر عام يُرفض', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { getBoardData, getSettings } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  // قاعدة قديمة بلا PK/CHECK: نفس فرضية المراجعة.
  db.exec(`CREATE TABLE participants (id INTEGER, name, base_streak, sort, active);
    CREATE TABLE records (date, participant_id TEXT, status);
    CREATE TABLE settings (key, value);`);
  db.prepare("INSERT INTO participants VALUES (1,'سليم',0,1,1),(2,'أحمد',0,2,'yes'),(3,'كارما',0,3,1),(3,'كارما',0,3,0),(4,'معطّل',0,4,0)").run();
  db.prepare("INSERT INTO records VALUES ('2026-12-31','01','absent')").run();
  db.prepare("INSERT INTO settings VALUES ('showStreaks','0'),('showStreaks','1')").run();
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const board = await getBoardData({ DB });
  assert.deepEqual(board.participants.map((x) => x.id), [1], 'active شاذ/متعارض أو معطّل ظهر');
  assert.equal(board.isolatedCount, 2, 'المعزولان (شاذ+متعارض) لم يُعدّا فيمنعان الاكتمال');
  assert.equal(board.records['2026-12-31']?.[1], 'absent', 'غياب بهوية نصية اختفى من الويب');
  const settings = await getSettings({ DB });
  assert.equal(settings.showStreaks, false, 'تعارض إظهار فتح الخصوصية');
  assert.deepEqual(settings.settingsConflictKeys, ['showStreaks']);
  db.close();
  // سر يساوي BOARD_URL العام: تسجيل وويبهوك مرفوضان بشكل الرفض العادي.
  const pub = 'https://wewe00220033.github.io/fajr-board/';
  const rec = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
    headers: { authorization: `Bearer ${pub}`, 'content-type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-31', participantId: 1, status: 'present' }) }),
  { ADMIN_TOKEN: pub, BOARD_URL: pub, DB });
  assert.equal(rec.status, 401, 'ADMIN_TOKEN يساوي رابطًا عامًا قُبل');
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': pub },
    body: JSON.stringify({ update_id: 162601 }) }),
  { WEBHOOK_SECRET: pub, BOARD_URL: pub, DB });
  assert.equal(hook.status, 403, 'WEBHOOK_SECRET يساوي رابطًا عامًا قُبل');
  // عقد wrangler: BOT_USERNAME موجود في [vars] كما يقول SETUP.
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[vars\][\s\S]*BOT_USERNAME\s*=/, 'BOT_USERNAME غائب من [vars]');
});

test('حارس الخطة 16:56: أزواج أسرار BOT/WEBHOOK فشل مغلق وحجب مطوي ومعزول active لا يُكتب', async () => {
  const board = await worker.fetch(new Request('https://x.test/api/board?view=bot-secret-value'),
    { VIEW_TOKEN: 'bot-secret-value', BOT_TOKEN: 'bot-secret-value', ADMIN_TOKEN: 'admin-secret' });
  assert.equal(board.status, 401, 'VIEW=BOT_TOKEN قُبل في اللوحة');
  for (const shared of ['bot-secret-value', 'hook-secret-value']) {
    const rec = await worker.fetch(new Request('https://x.test/api/record', { method: 'POST',
      headers: { authorization: `Bearer ${shared}`, 'content-type': 'application/json' },
      body: JSON.stringify({ date: '2026-12-31', participantId: 1, status: 'present' }) }),
    { ADMIN_TOKEN: shared, BOT_TOKEN: 'bot-secret-value', WEBHOOK_SECRET: 'hook-secret-value' });
    assert.equal(rec.status, 401, 'ADMIN يساوي سرًا أعلى قُبل');
  }
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'bot-secret-value' },
    body: JSON.stringify({ update_id: 165601 }) }),
  { WEBHOOK_SECRET: 'bot-secret-value', BOT_TOKEN: 'bot-secret-value' });
  assert.equal(hook.status, 403, 'WEBHOOK=BOT_TOKEN قُبل');
  const tok = 'Ab3xY9zQ7wR2tK5mN8pL4sD6fG1hJ0k';
  const swapped = [...tok].map((c) => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, swapped), '«محجوب»', 'سر بتبديل حالة الأحرف فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: '1234567890abcdef1234567890abcdef' },
    '١٢٣٤٥٦٧٨٩٠abcdef1234567890abcdef'), '«محجوب»', 'سر بأرقام عربية فلت');
  // معزول active=1/0: كتابة فردية مرفوضة و«الكل حاضر» يسمّيه ولا يكتبه.
  const rows = [
    { id: 1, name: 'سليم', base_streak: 0, sort: 1, active: 1 },
    { id: 1, name: 'سليم', base_streak: 0, sort: 1, active: 0 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2, active: 1 },
  ];
  const writes = [];
  const DB = { prepare(sql) { return { bind(...a) { this.a = a; return this; },
    async all() {
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('WHERE id = ?')) return { results: rows.filter((r) => r.id === this.a[0]) };
      if (sql.includes('FROM participants')) return { results: rows };
      return { results: [] };
    },
    async first() { return null; },
    async run() { writes.push(sql); return { success: true, meta: { changes: 1 } }; } }; } };
  assert.equal(await recordStatus({ DB }, { date: '2026-12-31', participantId: 1, status: 'present' }), false,
    'كتابة لمعزول active نجحت');
  const all = await recordAllPresent({ DB }, '2026-12-31', 'admin');
  assert.deepEqual(all.isolated, [1], 'الكل حاضر لم يسمِّ المعزول');
  assert.equal(all.recorded, 1, 'الكل حاضر عدّ المعزول نجاحًا');
  assert.equal(writes.length, 1, 'كتابة وصلت لغير النشط الوحيد');
});

test('حارس الخطة 17:26: توأم ھ/أرقام واسم BLOB وعدّ معزول وتشخيص بتوكن معروف وحجز بائت', async () => {
  assert.equal(nameKeyOf('محمد ھ'), nameKeyOf('محمد ه'), 'ھ بلا طيّ في مفتاح الاسم');
  assert.equal(nameKeyOf('أحمد ١'), nameKeyOf('أحمد 1'), 'رقم عربي بلا طيّ في مفتاح الاسم');
  const labels = displayLabels([{ id: 1, name: 'محمد ه' }, { id: 2, name: 'محمد ھ' }, { id: 3, name: 'أحمد ١' }, { id: 4, name: 'أحمد 1' }]);
  assert.ok(labels.get('1').includes('(#1)') && labels.get('2').includes('(#2)'), 'توأم ھ بلا مميّز');
  assert.ok(labels.get('3').includes('(#3)') && labels.get('4').includes('(#4)'), 'توأم أرقام بلا مميّز');
  // اسم BLOB يُعزل، وشاذ+متعارض لنفس الشخص يُعدّ مرة واحدة
  const rows = [
    { id: 1, name: new ArrayBuffer(4), base_streak: 0, sort: 1, active: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2, active: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2, active: 2 },
    { id: 3, name: 'كارما', base_streak: 0, sort: 3, active: 1 },
  ];
  const DB = { prepare(sql) { return { bind() { return this; },
    async all() { return { results: sql.includes('FROM participants') ? rows : [] }; },
    async first() { return null; }, async run() { return { success: true, meta: { changes: 1 } }; } }; } };
  const board = await getBoardData({ DB });
  assert.deepEqual(board.participants.map((x) => x.id), [3], 'اسم BLOB أو معزول ظهر في اللوحة');
  assert.equal(board.isolatedCount, 2, 'معزولان (BLOB وشاذ/متعارض) عُدّا بغير عددهما');
  // ADMIN=VIEW: قراءة المشاهدة تعمل وتشخيص المشرف لا يخرج
  const same = 'same-token-1234567890abcdef';
  const res = await worker.fetch(new Request('https://x.test/api/board?view=' + same,
    { headers: { authorization: 'Bearer ' + same } }),
    { VIEW_TOKEN: same, ADMIN_TOKEN: same, DB });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(!('settingsConflictKeys' in body), 'تشخيص مشرف خرج بتوكن مشاهدة معروف');
  // حجز جارٍ بائت: تصنيف منفصل يدعو لإعادة تسليم لا إقرار ضياع
  const staleEnv = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare: (sql) => ({
    bind() { return this; },
    async first() { return sql.includes('FROM processed_updates') ? { done: 0, age_min: 20 } : null; },
    async all() { return { results: [] }; },
    async run() { return { success: true, meta: { changes: sql.includes('INSERT OR IGNORE') ? 0 : 1 } }; },
  }) } };
  const cap = async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const dup = await handleUpdate({ update_id: 777, callback_query: { id: 'cb-stale', from: { id: 999 },
    data: 'menu', message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, staleEnv, cap);
  assert.equal(dup.reason, 'duplicate-in-progress-stale', 'حجز بائت أُقرّ كجارٍ فضاع الأمر');
});

test('حارس الخطة 17:56: مهلة Telegram مثبّتة وتأخير مستقبِل غامض والباقون يصلون', async () => {
  const { tg, TG_TIMEOUT_MS } = await import('../src/bot.js');
  const { readFileSync } = await import('node:fs');
  assert.equal(TG_TIMEOUT_MS, 10000, 'مهلة Telegram اتغيرت بلا قرار');
  const botSrc = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.match(botSrc, /timeoutMs = TG_TIMEOUT_MS/, 'المهلة الافتراضية انفصلت عن الثابت');
  assert.match(botSrc, /signal: AbortSignal\.timeout\(timeoutMs\)/, 'إشارة المهلة غائبة من نداء Telegram');
  const envTg = { BOT_TOKEN: '424242424:x' };
  // حقن تأخير: المستقبِل الأول يعلّق لحد إلغاء الإشارة فيُصنّف غامضًا
  // (قد يكون وصل) فلا يُفكّ حجز تذكيره، والثاني يصل بعده عادي.
  const slowFetch = (url, opts) => new Promise((resolve, reject) => {
    opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
  });
  await assert.rejects(
    tg(envTg, 'sendMessage', { chat_id: 1, text: 'أ' }, slowFetch, 25),
    (err) => err.ambiguous === true,
    'تعليق Telegram ما اتصنّفش غامضًا فحجزه قد يُفكّ ويتكرر');
  const okFetch = async (url, init) => new Response(
    JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 7, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 2 } } }),
    { headers: { 'content-type': 'application/json' } });
  const delivered = await tg(envTg, 'sendMessage', { chat_id: 2, text: 'ب' }, okFetch, 1000);
  assert.equal(delivered.message_id, 7, 'المستقبِل التالي ما وصلش بعد تعليق الأول');
});

test('حارس الخطة 17:56: صفوف ugen/visgen مكررة بلا PK فساد معلن بلا كتابة أو حرق جيل', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  // قاعدة قديمة بلا PK: التكرار ممكن فعلًا، متطابقًا ومتعارضًا.
  db.exec(`CREATE TABLE participants (id INTEGER, name, base_streak, sort, active);
    CREATE TABLE records (date, participant_id, status, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key, value);
    CREATE TABLE telegram_users (telegram_id, display_name, role, can_view, can_edit, active);`);
  db.prepare("INSERT INTO telegram_users VALUES (555,'مشاهد','viewer',1,0,1),(666,'تاني','viewer',1,0,1)").run();
  db.prepare("INSERT INTO settings VALUES ('showTable','1'),('visgen','1'),('visgen','1'),('ugen:555','1'),('ugen:555','2'),('ugen:666','3'),('ugen:666','3')").run();
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-' + data, from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  const genRows = (key) => db.prepare('SELECT value FROM settings WHERE key = ? ORDER BY rowid').all(key).map((r) => r.value);

  const vis = await press('vis:showTable:0:1');
  assert.equal(vis.reason, 'write-failed', 'visgen مكرر متطابق اتصنّف زرًا قديمًا');
  assert.ok(sent.some((m) => /فاسد/.test(m.text ?? '')), 'فساد visgen المكرر بلا إعلان');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='showTable'").get().value, '1',
    'إعداد الإظهار اتكتب رغم فساد الجيل');
  assert.deepEqual(genRows('visgen'), ['1', '1'], 'جيل visgen المكرر اتحرق');

  const conflict = await press('urole:555:admin:1');
  assert.equal(conflict.reason, 'write-failed', 'ugen مكرر متعارض اتصنّف زرًا قديمًا');
  assert.equal(db.prepare('SELECT role FROM telegram_users WHERE telegram_id=555').get().role, 'viewer',
    'دور اتكتب رغم فساد الجيل');
  assert.deepEqual(genRows('ugen:555'), ['1', '2'], 'جيل ugen المتعارض اتحرق');

  const identical = await press('uview:666:0:3');
  assert.equal(identical.reason, 'write-failed', 'ugen مكرر متطابق اتصنّف زرًا قديمًا');
  assert.equal(db.prepare('SELECT can_view FROM telegram_users WHERE telegram_id=666').get().can_view, 1,
    'صلاحية اتكتبت رغم فساد الجيل');
  assert.deepEqual(genRows('ugen:666'), ['3', '3'], 'جيل ugen المتطابق اتحرق');
  db.close();
});

test('حارس الخطة 17:56: مصفوفة BLOB ويتيم وتشخيص معزول ونوع إعدادات واسم مستخدم', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER, name, base_streak, sort, active);
    CREATE TABLE records (date, participant_id, status, updated_by, updated_at,
      PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key, value);
    CREATE TABLE telegram_users (telegram_id, display_name, role, can_view, can_edit, active);`);
  db.prepare(`INSERT INTO participants VALUES
    (1, x'0102', 0, 1, 1),
    (2, 'أحمد', 0, 2, 1), (2, x'0304', 0, 2, 1),
    (3, x'0506', 0, 3, 0),
    (4, 'معطّل', 0, 4, 0),
    (5, 'كارما', 0, 5, 1)`).run();
  db.prepare(`INSERT INTO records (date, participant_id, status) VALUES
    ('2026-12-30', 99, 'present'), ('2026-12-31', 99, 'absent'),
    ('2026-12-31', 98, 'present'), ('2026-12-31', 4, 'present'),
    ('2026-12-31', 1, 'present')`).run();
  db.prepare(`INSERT INTO settings VALUES
    ('title', x'0708'), ('showStreaks', x'31'), ('showTable', 1), ('showRecordCard', '1')`).run();
  db.prepare(`INSERT INTO telegram_users VALUES
    (555, 'مشاهد', 'viewer', 1, 0, 1), (777, x'090a', 'admin', 1, 1, 1)`).run();
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envDb = { DB, VIEW_TOKEN: 'view-token-1756', ADMIN_TOKEN: 'admin-token-1756',
    OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x' };

  const board = await getBoardData(envDb);
  assert.deepEqual(board.participants.map((p) => p.id), [2, 5],
    'BLOB وحده/معطّل ظهر أو مطوي BLOB+نصي اختفى');
  assert.equal(board.isolatedCount, 1, 'معطّل BLOB أو مرئي مطوي عُدّ معزولًا');
  assert.deepEqual(board.isolatedDiagnostics, [{ id: 1, reason: 'non-text-name' }],
    'تشخيص المعزول بلا id/سبب');
  assert.equal(board.orphanParticipantCount, 2, 'يتيم الشبح ما اتعدّش أو المعطّل اتعدّ يتيمًا');
  assert.equal(board.orphanRecordCount, 3, 'عدد سجلات اليتيم غلط');
  assert.equal(board.settings.title, 'مبادرة رجال الفجر', 'عنوان BLOB ما سقطش للافتراضي');
  assert.equal(board.settings.showStreaks, false, 'showStreaks BLOB ما انطفاش فشلًا مغلقًا');
  assert.deepEqual([...board.settingsTypeInvalidKeys].sort(), ['showStreaks', 'showTable', 'title'],
    'علم نوع الإعدادات الفاسد ناقص');

  // كتابة: BLOB وحده مرفوض من طبقة الكتابة، والمطوي يُكتب.
  assert.equal(await recordStatus(envDb, { date: '2026-12-31', participantId: 1, status: 'absent' }),
    false, 'BLOB وحده اتكتب له من طبقة الكتابة');
  assert.equal(await recordStatus(envDb, { date: '2026-12-31', participantId: 2, status: 'present' }),
    true, 'مطوي BLOB+نصي اترفضت كتابته');
  const all = await recordAllPresent(envDb, '2026-12-31', 'admin');
  assert.deepEqual(all.isolated, [1], 'الكل حاضر عدّ معطّلًا/مطويًا معزولًا أو نسي BLOB وحده');
  assert.equal(all.recorded, 2, 'الكل حاضر ما سجّلش المرئيين بس');

  // API: التشخيص/اليتيم/نوع الإعدادات للمشرف بس لا المشاهد.
  const viewerRes = await worker.fetch(new Request('https://x.test/api/board?view=view-token-1756'), envDb);
  const viewerBody = await viewerRes.json();
  assert.ok(!('isolatedDiagnostics' in viewerBody) && !('orphanRecordCount' in viewerBody)
    && !('settingsTypeInvalidKeys' in viewerBody), 'تشخيص المشرف تسرّب للمشاهد');
  const adminRes = await worker.fetch(new Request('https://x.test/api/board',
    { headers: { authorization: 'Bearer admin-token-1756' } }), envDb);
  const adminBody = await adminRes.json();
  assert.deepEqual(adminBody.isolatedDiagnostics, [{ id: 1, reason: 'non-text-name' }],
    'تشخيص المعزول ما وصلش المشرف في API');
  assert.equal(adminBody.orphanRecordCount, 3, 'عدّاد اليتيم ما وصلش المشرف');
  assert.ok(adminBody.settingsTypeInvalidKeys.includes('title'), 'علم نوع الإعدادات ما وصلش المشرف');

  // بوت: المشاهد عدد بس، والمشرف تشخيص ويتيم؛ واسم BLOB «بدون اسم».
  const { safeName } = await import('../src/bot.js');
  assert.equal(safeName(new ArrayBuffer(4)), 'بدون اسم', 'اسم BLOB طلع [object ArrayBuffer]');
  assert.equal(scrubSecrets({}, new ArrayBuffer(4)), '', 'حجب الأسرار حوّل BLOB لنص وهمي');
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const pressAs = (id, data) => handleUpdate({ callback_query: { id: 'cb-' + id + data, from: { id }, data,
    message: { message_id: 5, chat: { id, type: 'private' } } } }, envDb, fetchFn);
  await pressAs(555, 'board');
  assert.ok(!sent.at(-1).text.includes('تشخيص المعزولين') && !sent.at(-1).text.includes('يتيم'),
    'تشخيص/يتيم وصل المشاهد في البوت');
  await pressAs(777, 'board');
  assert.ok(sent.at(-1).text.includes('تشخيص المعزولين') && sent.at(-1).text.includes('#1')
    && sent.at(-1).text.includes('اسم غير نصي') && sent.at(-1).text.includes('يتيم'),
    'تشخيص/يتيم ما وصلش المشرف في البوت');
  await handleUpdate({ message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/start' } },
    envDb, fetchFn);
  assert.ok(sent.at(-1).text.includes('بدون اسم') && !sent.at(-1).text.includes('[object'),
    'display_name BLOB طلع نصًا وهميًا في التحية');
  db.close();
});

test('حارس الخطة 17:56: زر مشرف مخفي لمساواة سر/عام يفسَّر لغير المالك بلا كشف', async () => {
  const fake = fakeDb();
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const base = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB,
    BOARD_URL: 'https://example.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://example.github.io' };
  for (const adminToken of ['424242424:x', 'https://example.github.io/fajr-board/']) {
    sent.length = 0;
    await handleUpdate({ message: { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: '/start' } },
      { ...base, ADMIN_TOKEN: adminToken }, fetchFn);
    const text = sent.at(-1).text ?? '';
    assert.match(text, /زرار فتح الموقع كمشرف مخفي حاليًا بسبب إعداد عند المالك/,
      'اختفاء زر المشرف بلا تفسير لغير المالك');
    assert.ok(!JSON.stringify(sent.at(-1)).includes('#admin='), 'زر المشرف وزّع ADMIN المساوي لسر/عام');
    assert.ok(!text.includes('424242424:x'), 'سبب عام كشف قيمة سر لغير المالك');
  }
});

test('حارس الخطة 17:56: سقف جسم chunked بلا Content-Length و413 قبل التحليل', async () => {
  const chunked = (text, size = 8192) => new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(text);
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
  const fake = fakeDb();
  const envCap = { VIEW_TOKEN: 'view-cap', ADMIN_TOKEN: 'admin-cap',
    WEBHOOK_SECRET: 'hook-cap-secret', DB: fake.DB };
  const bigRecord = JSON.stringify({ date: '2026-12-31', participantId: 1,
    status: 'present', pad: 'x'.repeat(70 * 1024) });
  const rec = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', duplex: 'half',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-cap' },
    body: chunked(bigRecord),
  }), envCap);
  assert.equal(rec.status, 413, 'جسم تسجيل chunked فوق 64KB ما اترفضش 413');
  assert.equal(fake.writes.length, 0, 'جسم فوق السقف كتب تسجيلًا');

  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', duplex: 'half',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-cap-secret' },
    body: chunked(JSON.stringify({ update_id: 1, pad: 'y'.repeat(300 * 1024) })),
  }), envCap);
  assert.equal(hook.status, 200, 'جسم ويبهوك فوق 256KB تحديث سام: إسقاط 200 لا إعادة تسليم (06:56)');

  // تحت السقف chunked يشتغل عادي: السقف مش كسر لمسار التدفق نفسه.
  const smallHook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', duplex: 'half',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-cap-secret' },
    body: chunked('{}'),
  }), envCap);
  assert.equal(smallHook.status, 200, 'ويبهوك chunked صغير اترفض');
  const smallRec = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', duplex: 'half',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-cap' },
    body: chunked(JSON.stringify({ date: '2026-12-31', participantId: 1, status: 'present' })),
  }), envCap);
  assert.equal(smallRec.status, 200, 'تسجيل chunked صغير اترفض');
});

test('حارس الخطة 18:26: UTF-8 فاسد وVIEW عام وإعادة تسليم جارية وأمر مجهول', async () => {
  const fake = fakeDb();
  const envX = { VIEW_TOKEN: '999', ADMIN_TOKEN: 'admin-secret-1826-abcdef', BOT_TOKEN: '424242424:x',
    WEBHOOK_SECRET: 'hook-secret-1826', OWNER_TELEGRAM_ID: '999', DB: fake.DB ?? fake };
  // VIEW يساوي معرّف المالك العام: قراءة مغلقة رغم صحة القيمة
  const board = await worker.fetch(new Request('https://x.test/api/board?view=999'), envX);
  assert.equal(board.status, 401, 'VIEW بقيمة عامة فتح اللوحة');
  // بايت UTF-8 فاسد في الويبهوك: 500 لإعادة تسليم نظيفة لا ختم فساد
  const badHook = new Uint8Array([...new TextEncoder().encode('{"update_id":182601,"message":{"text":"/start '), 0xff,
    ...new TextEncoder().encode('"}}')]);
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret-1826' },
    body: badHook,
  }), envX);
  assert.equal(hook.status, 500, 'UTF-8 فاسد في الويبهوك ابتُلع');
  // وبايت فاسد في التسجيل: 400 يسمي الترميز بصفر كتابات
  const badRec = new Uint8Array([...new TextEncoder().encode('{"date":"2026-12-31","participantId":1,"status":"present'), 0xff,
    ...new TextEncoder().encode('"}')]);
  const rec = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret-1826-abcdef' },
    body: badRec,
  }), envX);
  assert.equal(rec.status, 400, 'UTF-8 فاسد في التسجيل ما اترفضش');
  // إعادة تسليم أثناء حجز طازج: 500 لا إقرار يضيع الأمر لو مات الأول
  const dupEnv = { ...envX, VIEW_TOKEN: 'view-secret-1826-abcdef', DB: { prepare: (sql) => ({
    bind() { return this; },
    async first() { return sql.includes('FROM processed_updates') ? { done: 0, age_min: 0 } : null; },
    async all() { return { results: [] }; },
    async run() { return { success: true, meta: { changes: sql.includes('INSERT OR IGNORE') ? 0 : 1 } }; },
  }) } };
  const dup = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret-1826' },
    body: JSON.stringify({ update_id: 182602, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/today' } }),
  }), dupEnv);
  assert.equal(dup.status, 500, 'حجز جارٍ طازج أُقرّ 200 فضاع الأمر عند موت الأول');
  // أمر مجهول: تنبيه عدم تنفيذ صريح لا قائمة صامتة
  const sent = [];
  const cap = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const fake2 = fakeDb();
  await handleUpdate({ update_id: 182603, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/deleteall' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake2.DB ?? fake2 }, cap);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('غير معروف وما اتنفذش')),
    'أمر مجهول رجع قائمة بلا تنبيه عدم تنفيذ');
});

test('حارس الخطة 18:56: readiness وصيغ عامة وحجب مشتق وإعدادات مطبّعة', async () => {
  const dead = await worker.fetch(new Request('https://x.test/'), {});
  assert.equal(dead.status, 503, 'صحة خضراء كاذبة بلا env/DB');
  const db = { prepare: (sql) => ({ all: async () => ({ success: true, results: sql.includes('pragma_table_info') ? [['participants',['id','name','base_streak','sort','active']],['records',['date','participant_id','status','updated_by','updated_at']],['telegram_users',['telegram_id','display_name','role','can_view','can_edit','active']],['settings',['key','value']],['reminder_log',['date','slot','sent_at']],['processed_updates',['update_id','seen_at','claim_token','done']]].flatMap(([t,cs]) => cs.map((name) => ({ t, name, type: ['id','base_streak','sort','active','participant_id','telegram_id','can_view','can_edit','update_id','done'].includes(name) ? 'INTEGER' : 'TEXT', pk: ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'].includes(t + '.' + name) ? 1 : 0 }))) : sql.includes('COUNT(*)') ? [{ p: 3, s: 1 }] : ['participants','records','telegram_users','settings','reminder_log','processed_updates'].map((name) => ({ name })) }), first: async () => null, run: async () => ({ success: true }) }) };
  const alive = await worker.fetch(new Request('https://x.test/'),
    { DB: db, BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1856', ADMIN_TOKEN: 'a-1856', BOT_TOKEN: '424242424:b1856', WEBHOOK_SECRET: 'w-1856' });
  assert.equal(alive.status, 200, 'readiness سليمة مرفوضة');
  // صيغة مكافئة لقيمة عامة لا تفتح التسجيل
  const pub = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer <redacted>' },
    body: JSON.stringify({ date: '2026-12-31', participantId: 1, status: 'present' }),
  }), { DB: db, ADMIN_TOKEN: 'example.github.io', BOARD_URL: 'https://example.github.io/fajr-board/', VIEW_TOKEN: 'v-1856' });
  assert.equal(pub.status, 401, 'سر يساوي مضيف قيمة عامة عدّى المصادقة');
  // ROT13 وbase64 مزدوج يُحجبان
  const secret = 'Abcdefghij1234567890XYZ';
  const rot13 = secret.replace(/[a-z]/gi, (c) => String.fromCharCode((c <= 'Z' ? 65 : 97) + (c.charCodeAt(0) - (c <= 'Z' ? 65 : 97) + 13) % 26));
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, rot13), '«محجوب»', 'ROT13 للسر مرّ');
  const dbl = btoa(btoa(secret));
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, dbl), '«محجوب»', 'base64 مزدوج للسر مرّ');
  // مفتاح إعدادات بمسافة/حالة مختلفة يصل لقصده
  const settingsDb = { prepare: (sql) => ({ all: async () => ({ success: true, results: sql.includes('settings')
    ? [{ key: 'showStreaks ', value: '0' }, { key: 'ShowTable', value: '0' }] : [] }) }) };
  const settings = await getSettings({ DB: settingsDb });
  assert.equal(settings.showStreaks, false, 'مفتاح بمسافة أخيرة ابتُلع');
  assert.equal(settings.showTable, false, 'مفتاح بحالة مختلفة ابتُلع');
  // Vary Authorization على رد JSON
  const board = await worker.fetch(new Request('https://x.test/api/board'), { VIEW_TOKEN: 'v-1856' });
  assert.match(board.headers.get('vary') ?? '', /Authorization/, 'Vary Authorization غائب');
  // هيدر ويبهوك مكرر متطابق صحيح لا يقتل البوت
  const hookDb = { prepare: () => ({ bind() { return this; }, first: async () => null,
    all: async () => ({ success: true, results: [] }), run: async () => ({ success: true, meta: { changes: 1 } }) }) };
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-1856, hook-1856' },
    body: JSON.stringify({ update_id: 185601 }),
  }), { DB: hookDb, WEBHOOK_SECRET: 'hook-1856', OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x' });
  assert.equal(hook.status, 200, 'هيدر سر مكرر متطابق قتل الويبهوك');
});

test('حارس الخطة 19:26: readiness عميقة وصيغ عامة مكافئة وويبهوك بفاصلة وتشخيص خام', async () => {
  const tables = ['participants', 'records', 'telegram_users', 'settings', 'reminder_log', 'processed_updates'];
  const dbOf = (names) => ({ prepare: (sql) => ({ bind() { return this; },
    all: async () => ({ success: true, results: sql.includes('pragma_table_info') ? [['participants',['id','name','base_streak','sort','active']],['records',['date','participant_id','status','updated_by','updated_at']],['telegram_users',['telegram_id','display_name','role','can_view','can_edit','active']],['settings',['key','value']],['reminder_log',['date','slot','sent_at']],['processed_updates',['update_id','seen_at','claim_token','done']]].flatMap(([t,cs]) => cs.map((name) => ({ t, name, type: ['id','base_streak','sort','active','participant_id','telegram_id','can_view','can_edit','update_id','done'].includes(name) ? 'INTEGER' : 'TEXT', pk: ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'].includes(t + '.' + name) ? 1 : 0 }))) : sql.includes('COUNT(*)') ? [{ p: 3, s: 1 }] : names.map((name) => ({ name })) }),
    first: async () => null, run: async () => ({ success: true, meta: { changes: 1 } }) }) });
  const good = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', DB: dbOf(tables), OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1926', ADMIN_TOKEN: 'a-1926', BOT_TOKEN: '424242424:b1926', WEBHOOK_SECRET: 'w-1926' };
  assert.equal((await worker.fetch(new Request('https://x.test/'), good)).status, 200, 'readiness سليمة مرفوضة');
  // أسرار متساوية / جداول غائبة / توكن بوت مشوّه: كانت 200 (مراجعة 19:26)
  assert.equal((await worker.fetch(new Request('https://x.test/'),
    { ...good, VIEW_TOKEN: 'same', ADMIN_TOKEN: 'same', BOT_TOKEN: 'same', WEBHOOK_SECRET: 'same' })).status, 503,
    'readiness خضراء فوق أسرار متساوية');
  assert.equal((await worker.fetch(new Request('https://x.test/'),
    { ...good, DB: dbOf([]) })).status, 503, 'readiness خضراء بلا جداول');
  assert.equal((await worker.fetch(new Request('https://x.test/'),
    { ...good, BOT_TOKEN: 'not-a-token' })).status, 503, 'readiness خضراء بتوكن بوت مشوّه');
  // صيغ عامة مكافئة لا تفتح التسجيل (مراجعة 19:26: الستة عدّت 404)
  for (const admin of ['EXAMPLE.GITHUB.IO', 'example.github.io.', 'example.github.io/fajr-board',
    'http://example.github.io', 't.me/fajr_board_bot', 'https://t.me/fajr_board_bot']) {
    const r = await worker.fetch(new Request('https://x.test/api/record', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
      body: JSON.stringify({ date: '2026-12-31', participantId: 1, status: 'present' }),
    }), { DB: dbOf(tables), ADMIN_TOKEN: admin, BOARD_URL: 'https://example.github.io/fajr-board/',
      BOT_USERNAME: 'fajr_board_bot', VIEW_TOKEN: 'v-1926' });
    assert.equal(r.status, 401, `سر عام مكافئ عدّى المصادقة: ${admin}`);
  }
  // سر ويبهوك بفاصلة مكررة المقاطع بهيدره الصحيح الواحد لا يموت 403
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'aa,aa' },
    body: JSON.stringify({ update_id: 192601 }),
  }), { DB: dbOf(tables), WEBHOOK_SECRET: 'aa,aa', OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x' });
  assert.equal(hook.status, 200, 'سر ويبهوك بفاصلة مات بهيدره الصحيح');
  // تشخيص معزول: '007' لا يسقط وx1/y2 لا ينطويان (مراجعة 19:26)
  const fake = { prepare: (sql) => ({ bind() { return this; }, async all() {
    if (sql.includes('FROM settings')) return { success: true, results: [] };
    if (sql.includes('FROM participants')) return { success: true, results: [
      { id: '007', name: 'أ', base_streak: 0, sort: 1, active: 1 },
      { id: 'x1', name: 'ب', base_streak: 0, sort: 2, active: 1 },
      { id: 'y2', name: 'ج', base_streak: 0, sort: 3, active: 1 }] };
    if (sql.includes('FROM records')) return { success: true, results: [
      { date: '2026-12-30T00:00:00', participant_id: 1, raw_participant_id: 1, status: 'present' }] };
    return { success: true, results: [] };
  }, async first() { return null; }, async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const board = await getBoardData({ DB: fake });
  assert.equal(board.isolatedCount, 3);
  assert.equal(board.isolatedDiagnostics.length, 3, 'تشخيص المعزولين أقل من العدد المعلن');
  assert.ok(board.isolatedDiagnostics.some((d) => d.id === 7), "تشخيص '007' سقط من المرشّح");
  // تاريخ بساعة من استيراد: عدّاد مالك لا لوج فقط (تدريب 19:26)
  assert.equal(board.invalidRecordCount, 1, 'سجل بتاريخ غير صالح بلا عدّاد مالك');
});

test('حارس الخطة 19:26: إعدادات ببياض غير مسافة وvariant لا يقفل الإظهار وجيل محذوف لا يُحيي زرًا', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  // فهرس تعبيري: استعلام الإعدادات المطوي SEARCH لا SCAN (مراجعة 19:26)
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT key, value FROM settings
    WHERE lower(trim(key, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)))
    IN ('title','showstreaks','showtable','showrecordcard','start_date')`).all()
    .map((r) => r.detail).join(' ');
  assert.match(plan, /SEARCH.*idx_settings_folded_key/, `استعلام إعدادات بلا فهرس: ${plan}`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('\tshowStreaks', '0'), ('showTable ', '0'), ('visgen', '5')").run();
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const settings = await getSettings({ DB });
  assert.equal(settings.showStreaks, false, 'مفتاح إعدادات بتاب ابتُلع');
  assert.equal(settings.showTable, false, 'مفتاح إعدادات بمسافة أخيرة ابتُلع');
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const press = (data, id) => handleUpdate({ update_id: id, callback_query: { id: 'cb' + id, from: { id: 999 }, data,
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  // إظهار الجدول فوق variant=0: لا تعارض دائم بعد الكتابة
  assert.equal((await press('vis:showTable:1:5', 192611)).handled, true);
  const after = await getSettings({ DB });
  assert.equal(after.showTable, true, 'variant قديم قفل الإظهار بعد كتابة المالك');
  assert.ok(!after.settingsConflictKeys.includes('showTable'), 'تعارض variant باقٍ بعد التنظيف');
  // حذف صف visgen لا يُحيي زر أول شاشة (جيل صفر) — تدريب 19:26
  db.prepare("DELETE FROM settings WHERE key = 'visgen'").run();
  const revived = await press('vis:showTable:0:0', 192612);
  assert.equal(revived.reason, 'stale-vis-button', 'زر صفر بعد حذف الجيل نفّذ قصدًا قديمًا');
  assert.equal((await getSettings({ DB })).showTable, true, 'زر محيي غيّر الإظهار');
  db.close();
});

test('حارس الخطة 19:56: محارف اتجاه في الحالة ونقطتا مضيف ودور محجوب وعدّ BLOB ومفتاح شبه مطابق', async () => {
  const { normalizeStatus } = await import('../../shared/streaks.js');
  const { allowedOrigin, safeBoardUrl, statusNormSql } = await import('../src/bot.js');
  for (const v of ['غائب\u200F', '\u200Fغائب', 'غائب\u061C', 'present\u200E', 'حاضر\u2060', 'غائب\u00AD']) {
    assert.equal(normalizeStatus(v), v.includes('present') ? 'present' : v.includes('حاضر') ? 'present' : 'absent',
      `حالة بمحرف اتجاه سقطت ناقصًا: ${JSON.stringify(v)}`);
  }
  for (const cp of [1564, 173, 8206, 8207, 8288]) {
    assert.ok(statusNormSql('status').includes(`char(${cp})`), `SQL بلا تجريد char(${cp}) فاختلف عن JS`);
  }
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://example.github.io..' }), null, 'مضيف بنقطتين عدّى البوت وكسر CORS');
  assert.equal(safeBoardUrl({ BOARD_URL: 'https://example.github.io../fajr-board/', ALLOWED_ORIGIN: 'https://example.github.io..' }), null);
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://example.github.io.' }), 'https://example.github.io');
  // دور فيه سر محجوب في الأسطح الثلاثة (مراجعة 19:56)
  const botSrc = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'));
  assert.equal((botSrc.match(/safeName\(scrubSecrets\(env, (?:dbText\(role\) \?\? role|u\.role|targetRole)\)\)/g) ?? []).length, 3,
    'سطح دور بلا حجب سر');
  // عدّ BLOB: معزولان ويتيمان مختلفان لا ينطويان (مراجعة 19:56)
  const blob = () => new ArrayBuffer(4);
  const fake = { prepare: (sql) => ({ bind() { return this; }, async all() {
    if (sql.includes('FROM settings')) return { success: true, results: [{ key: 'showTable\u200B', value: '0' }] };
    if (sql.includes('FROM participants')) return { success: true, results: [
      { id: blob(), name: 'أ', base_streak: 0, sort: 1, active: 1 },
      { id: blob(), name: 'ب', base_streak: 0, sort: 2, active: 1 }] };
    if (sql.includes('FROM records')) return { success: true, results: [
      { date: '2026-12-30', participant_id: null, raw_participant_id: blob(), status: 'present' },
      { date: '2026-12-30', participant_id: null, raw_participant_id: blob(), status: 'present' }] };
    return { success: true, results: [] };
  }, async first() { return null; }, async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const board = await getBoardData({ DB: fake });
  assert.equal(board.isolatedCount, 2, 'معزولا BLOB انطويا في عدّ واحد');
  assert.equal(board.orphanParticipantCount, 2, 'يتيما BLOB بنفس الطول انطويا');
  assert.deepEqual(board.settingsNearMatchKeys, ['showTable'], 'مفتاح صفر-عرض تجاهل بلا تشخيص');
  assert.equal(board.settings.showTable, true, 'قيمة مفتاح شبه مطابق طُبّقت صامتًا');
});

test('حارس الخطة 19:56: فك حجز قديم لا يمسح ختم أحدث وشاهد بذرة يتيم readiness حمراء', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  let releaseFirst; let calls = 0;
  const fetchFn = async (url, opts) => {
    calls += 1;
    if (calls === 1) { await new Promise((r) => { releaseFirst = r; }); throw new Error('network down'); }
    const body = JSON.parse(opts.body);
    if (calls === 3) return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'bad' }), // الأول يفشل وإشعار خطئه يفشل، والمسترد ينجح
      { status: 400, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: calls, text: body.text, chat: { id: body.chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const upd = () => ({ update_id: 195601, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/board' } });
  const first = handleUpdate(upd(), envBot, fetchFn);
  // انتظر وصول الأول للإرسال المعلّق ثم قدّم عمر حجزه فوق الاسترداد
  for (let i = 0; i < 200 && calls < 1; i += 1) await new Promise((r) => setTimeout(r, 5));
  db.prepare("UPDATE processed_updates SET seen_at = datetime('now', '-22 minutes') WHERE update_id = 195601").run();
  const second = await handleUpdate(upd(), envBot, fetchFn);
  assert.equal(second.handled, true, 'الاسترداد البائت لم ينفّذ');
  releaseFirst();
  await first; // فشل الأول وفكّه لا يمسح ختم الثاني (تدريب 19:56)
  const row = db.prepare('SELECT done FROM processed_updates WHERE update_id = 195601').get();
  assert.equal(row?.done, 1, 'فك الحجز القديم مسح ختم التنفيذ الأحدث');
  const third = await handleUpdate(upd(), envBot, fetchFn);
  assert.equal(third.reason, 'duplicate-update', 'إعادة تسليم ثالثة نفّذت من جديد');
  // شاهد بذرة بلا مشاركين: readiness حمراء لا خضراء (تدريب 19:56)
  db.prepare('DELETE FROM participants').run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('participants_seeded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  const ready = await worker.fetch(new Request('https://x.test/'),
    { DB, VIEW_TOKEN: 'v-1956', ADMIN_TOKEN: 'a-1956', BOT_TOKEN: '424242424:b1956', WEBHOOK_SECRET: 'w-1956' });
  assert.equal(ready.status, 503, 'readiness خضراء فوق شاهد بذرة بلا مشاركين');
  db.close();
});

test('حارس الخطة 20:26: صيغ عامة بشرطة ومفتاح U+2060 وauth-unconfigured وreadiness processed_updates وتنظيف vis وحظر بلا نداء', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { publicSecretForms } = await import('../src/bot.js');
  const forms = publicSecretForms({ BOARD_URL: 'https://example.github.io/fajr-board/', BOT_USERNAME: '@fajr_bot' });
  assert.ok(forms.includes('example.github.io/fajr-board/'), 'hostname+path بشرطة أفلتت من حارس الأسرار');
  assert.ok(forms.includes('t.me/fajr_bot/'), 't.me بشرطة أخيرة أفلتت من حارس الأسرار');
  const unconfigured = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer whatever-token' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'view-x' });
  assert.equal((await unconfigured.json()).code, 'auth-unconfigured', 'غياب ADMIN_TOKEN اتشخّص رفض قيمة');

  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('show\u2060Table', '0');
  const settings = await getSettings(envBot);
  assert.deepEqual(settings.settingsNearMatchKeys, ['showTable'], 'مفتاح U+2060 اختفى بلا تشخيص');
  assert.equal(settings.showTable, true, 'مفتاح شبه مطابق طُبّق صامتًا');
  db.prepare("DELETE FROM settings WHERE key LIKE 'show%'").run();

  // تنظيف صيغ vis يفشل بعد كتابة ناجحة: الرسالة تسمّي التنظيف وحده
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('visgen', '1');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('showTable ', '1');
  db.exec(`CREATE TRIGGER fail_vis_clean BEFORE DELETE ON settings
    WHEN OLD.key = 'showTable ' BEGIN SELECT RAISE(ABORT, 'clean down'); END;`);
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  await handleUpdate({ callback_query: { id: 'cb-vis-clean', from: { id: 999 }, data: 'vis:showTable:0:1',
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='showTable'").get().value, '0', 'كتابة vis لم تنجح أصلًا');
  assert.ok(sent.some((m) => /اتكتب، بس تنظيف/.test(m.text ?? '')), 'فشل التنظيف أُعلن كأن الكتابة لم تحدث');
  db.exec('DROP TRIGGER fail_vis_clean');

  // حظر مؤكد: فعل كاتب بلا أي نداء Telegram
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run('tg_retry_until', String(Date.now() + 600000));
  let floodCalls = 0;
  const flooded = await handleUpdate({ callback_query: { id: 'cb-flood', from: { id: 999 }, data: 'vis:showTable:1:2',
    message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, envBot,
    async () => { floodCalls += 1; return new Response('{}', { headers: { 'content-type': 'application/json' } }); });
  assert.equal(flooded.reason, 'rate-limited');
  assert.equal(floodCalls, 0, 'إشعار الحظر نداء Telegram أثناء حظر مؤكد');

  // processed_updates كـview: readiness حمراء لا خضراء
  db.exec('DROP TABLE processed_updates; CREATE VIEW processed_updates AS SELECT 1 AS update_id;');
  const ready = await worker.fetch(new Request('https://x.test/'),
    { DB, VIEW_TOKEN: 'view-x1', ADMIN_TOKEN: 'admin-x1', BOT_TOKEN: '424242424:x', WEBHOOK_SECRET: 'hook-x1' });
  assert.equal(ready.status, 503, 'readiness خضراء فوق processed_updates view');
  db.close();
});

test('حارس الخطة 20:56: موضوع رد مزاح وخانة Morning وreadiness مالك/أعمدة وتوكن مشرف معلن وOPTIONS مقصور وحالة مجهولة معدودة', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { runReminders, reminderTimesForDate } = await import('../src/reminders.js');
  const { cairoNowParts } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const okFetch = (extra = {}) => async (url, init) => {
    const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 7, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id }, text: body.text, ...extra } }),
      { headers: { 'content-type': 'application/json' } });
  };
  // نتيجة بموضوع غير المطلوب: غامضة لا نجاح صامت (تدريب 20:56)
  await assert.rejects(
    () => sendMessage(envBot, 999, 'نص', undefined, okFetch({ message_thread_id: 777 }), 42),
    (e) => e.ambiguous === true, 'رد بموضوع مزاح اتحسب توصيلًا');
  const inThread = await sendMessage(envBot, 999, 'نص', undefined, okFetch({ message_thread_id: 42 }), 42);
  assert.equal(inThread.message_thread_id, 42, 'رد في موضوعه مرفوض');
  // خانة Morning من جدول أقدم من CHECK: لا تذكير صباحي ثانٍ (تدريب 20:56)
  const today = cairoNowParts().date;
  db.exec('DROP TABLE reminder_log; CREATE TABLE reminder_log (date TEXT NOT NULL, slot TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime(\'now\')), PRIMARY KEY (date, slot));');
  db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(today, 'Morning');
  const hourUtc = reminderTimesForDate(today).morning.hour - 2; // القاهرة UTC+2 شتاءً
  const rem = await runReminders(envBot, new Date(`${today}T${String(hourUtc).padStart(2, '0')}:00:00Z`), okFetch());
  assert.notEqual(rem.slot, 'morning', 'خانة Morning أرسلت صباحيًا ثانيًا');
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM reminder_log WHERE date = ? AND lower(slot) = 'morning'").get(today).c, 1,
    'صف صباحي مكرر اتكتب');
  // حالة مجهولة معدودة للمالك لا لوج بس (مراجعة 20:56)
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?, 1, 'present')").run(today);
  db.exec('DROP TABLE records; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));'); // PK لازم لreadiness (21:56)
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?, 1, 'weird')").run(today);
  const board = await getBoardData(envBot);
  assert.equal(board.unknownStatusCount, 1, 'حالة مجهولة بلا عدّاد');
  // readiness: مالك مشوّه وعمود ناقص أحمران، والسليم أخضر (مراجعة 20:56)
  const readyEnv = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', DB, VIEW_TOKEN: 'v-2056', ADMIN_TOKEN: 'a-2056', BOT_TOKEN: '424242424:b2056', WEBHOOK_SECRET: 'w-2056', OWNER_TELEGRAM_ID: '999' };
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv)).status, 503, 'readiness خضراء فوق جداول أُسقطت قيود CHECK منها (10:26)');
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...readyEnv, OWNER_TELEGRAM_ID: '9.99e2' })).status, 503,
    'readiness خضراء فوق مالك مشوّه');
  db.exec('ALTER TABLE participants DROP COLUMN active;');
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv)).status, 503,
    'readiness خضراء فوق عمود active غائب');
  db.exec('ALTER TABLE participants ADD COLUMN active INTEGER NOT NULL DEFAULT 1;');
  // توكن مشرف غلط مع رابط مشاهدة سليم: علم صريح (مراجعة 20:56)
  const boardRes = await worker.fetch(new Request('https://x.test/api/board?view=v-2056',
    { headers: { authorization: 'Bearer <redacted>' } }), readyEnv);
  assert.equal(boardRes.status, 200);
  assert.equal((await boardRes.json()).adminTokenValid, false, 'توكن مشرف غلط صامت');
  // OPTIONS مقصور على مساري API (مراجعة 20:56)
  const optEnv = { ...readyEnv, ALLOWED_ORIGIN: 'https://example.test' };
  const optHeaders = { Origin: 'https://example.test', 'Access-Control-Request-Method': 'POST' };
  assert.equal((await worker.fetch(new Request('https://x.test/nope', { method: 'OPTIONS', headers: optHeaders }), optEnv)).status, 404,
    'OPTIONS لمسار مجهول نجح');
  assert.equal((await worker.fetch(new Request('https://x.test/telegram/webhook', { method: 'OPTIONS', headers: optHeaders }), optEnv)).status, 405,
    'OPTIONS للويبهوك نجح');
  assert.equal((await worker.fetch(new Request('https://x.test/api/record', { method: 'OPTIONS', headers: optHeaders }), optEnv)).status, 204,
    'preflight التسجيل الحقيقي اتكسر');
  db.close();
});

test('حارس الخطة 21:26: مميّز مزوّر خفي وإظهار عربي وسر عام مكافئ وهوية تعديل وحالة معروفة', async () => {
  // تدريب 21:26: مزوّر وحيد بمحرف خفي أخير أو رقم نظام آخر أو مسافة
  // داخل القوس أفلت فبدا مميَّزًا بمعرّف غيره في البوت.
  for (const forgedName of ['أحمد (#1)‏', 'أحمد (#1)​', 'أحمد (#𝟏)', 'أحمد (# 1)', 'أحمد (#१)']) {
    const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: forgedName }]);
    assert.ok(labels.get('2').endsWith('(#2)'), `مميّز مزوّر أفلت: ${JSON.stringify(forgedName)} -> ${labels.get('2')}`);
  }
  // تدريب 21:26: «١» قصد إظهار أخفت العنصر و«ture» بلا علم تشخيص.
  const settingsDb = { prepare: () => ({ all: async () => ({ results: [
    { key: 'showStreaks', value: '١' }, { key: 'showTable', value: 'ture' }, { key: 'showRecordCard', value: 'yes' },
  ] }) }) };
  const settings = await getSettings({ DB: settingsDb });
  assert.equal(settings.showStreaks, true, 'قيمة إظهار برقم عربي أخفت العنصر');
  assert.equal(settings.showTable, false, 'قيمة إظهار مجهولة فتحت العنصر');
  assert.deepEqual([...settings.settingsBoolInvalidKeys].sort(), ['showTable'],
    'قيمة إظهار مجهولة بلا علم تشخيص');
  // تدريب+مراجعة 21:26: سر يساوي رابط اللوحة بصيغة مكافئة أو مضيف
  // الـworker أو database_id لا يفتح اللوحة كمشرف.
  const boardEnv = { VIEW_TOKEN: 'view-2126-long', BOT_TOKEN: '424242424:x', WEBHOOK_SECRET: 'hook-2126-long',
    BOARD_URL: 'https://board.example/fajr-board/', DATABASE_ID: 'db-id-public-2126',
    DB: { prepare: () => ({ all: async () => ({ results: [] }) }) } };
  for (const adminTok of ['https://board.example:443/fajr-board/', 'https://board.example./fajr-board/',
    'https://board.example/%66ajr-board/', 'x.test', 'https://x.test', 'db-id-public-2126']) {
    const res = await worker.fetch(new Request('https://x.test/api/board',
      { headers: { authorization: `Bearer ${adminTok}` } }), { ...boardEnv, ADMIN_TOKEN: adminTok });
    assert.equal(res.status, 401, `سر عام مكافئ فتح اللوحة: ${adminTok}`);
  }
  // طفرة M6: edited_message بمحادثة لا تخص المحرِّر لا يرد لأي طرف.
  let sends = 0;
  const fetchFn = async () => { sends += 1; return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1 } }),
    { headers: { 'content-type': 'application/json' } }); };
  const edited = await handleUpdate({ update_id: 212601, edited_message: {
    message_id: 5, chat: { id: 111, type: 'private' }, from: { id: 999 }, text: '/adduser 555 أحمد admin',
  } }, { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fakeDb().DB ?? fakeDb() }, fetchFn);
  assert.equal(sends, 0, 'رد تعديل وصل محادثة لا تخص المحرِّر');
  assert.equal(edited.reason, 'edited-message');
  // مراجعة 21:26: missing/future معروفتان فلا عدّاد مجهول، وxyz وحدها تعدّ.
  const boardDb = { prepare: (sql) => ({ all: async () => ({ results: sql.includes('FROM participants')
    ? [{ id: 1, name: 'سليم', base_streak: 0, sort: 1, active: 1 }]
    : sql.includes('FROM records')
      ? [{ date: '2026-12-29', participant_id: 1, raw_participant_id: 1, status: 'missing' },
         { date: '2026-12-30', participant_id: 1, raw_participant_id: 1, status: 'future' },
         { date: '2026-12-31', participant_id: 1, raw_participant_id: 1, status: 'xyz' }]
      : [] }) }) };
  const board = await getBoardData({ DB: boardDb });
  assert.equal(board.unknownStatusCount, 1, 'حالة معروفة عُدّت مجهولة أو مجهولة لم تُعدّ');
});

test('حارس الخطة 21:56: رأس fitTelegramText ومضيف عارٍ بمنفذ ومسح مجهول وخانة fullwidth وreadiness بلا مفاتيح', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { runReminders, reminderTimesForDate } = await import('../src/reminders.js');
  const { cairoNowParts } = await import('../src/bot.js');
  // رأس وحده فوق الميزانية (تدريب 21:56)
  assert.ok(fitTelegramText(['x'.repeat(5000)], ['• سليم: حاضر'], ['✅ كامل']).length <= 4000,
    'رأس fitTelegramText كسر حد Telegram');
  // مضيف عارٍ بمنفذ افتراضي وصفر بادئ (مراجعة 21:56)
  const pubEnv = { BOARD_URL: 'https://board.example/fajr-board/', OWNER_TELEGRAM_ID: '123456789' };
  assert.equal(isPublicSecret(pubEnv, 'board.example:443/fajr-board'), true, 'مضيف عارٍ :443 أفلت');
  assert.equal(isPublicSecret(pubEnv, '0123456789'), true, 'معرّف مالك بصفر بادئ أفلت');
  assert.equal(isPublicSecret(pubEnv, 'board.example:8443/fajr-board'), false, 'منفذ غير افتراضي عُدّ عامًا');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const today = cairoNowParts().date;
  // مسح expected=null فوق صف مجهول مع حجب صلاحية: لا نجاح كاذب (مراجعة 21:56)
  db.exec('DROP TABLE records; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));');
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?, 1, '???')").run(today);
  const del = await recordStatus(envBot, { date: today, participantId: 1, status: null, expected: null, authTelegramId: 555 });
  assert.notEqual(del, true, 'مسح مجهول محجوب أُعلن نجاحًا والصف باقٍ');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM records').get().c, 1);
  // خانة fullwidth لا تذكير مكرر (مراجعة 21:56)
  db.exec('DROP TABLE reminder_log; CREATE TABLE reminder_log (date TEXT NOT NULL, slot TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime(\'now\')), PRIMARY KEY (date, slot));');
  db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(today, 'ｍｏｒｎｉｎｇ');
  const hourUtc = reminderTimesForDate(today).morning.hour - 2;
  const okFetch = async (url, init) => { const body = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 7, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id }, text: body.text } }),
      { headers: { 'content-type': 'application/json' } }); };
  const rem = await runReminders(envBot, new Date(`${today}T${String(hourUtc).padStart(2, '0')}:00:00Z`), okFetch);
  assert.notEqual(rem.slot, 'morning', 'خانة fullwidth أرسلت صباحيًا ثانيًا');
  // معرّف نصي مزوّر في شاشة المستخدمين + تحذير BOT_USERNAME (مراجعة 21:56)
  db.exec('DROP TABLE telegram_users; CREATE TABLE telegram_users (telegram_id TEXT, display_name TEXT, role TEXT, can_view INTEGER DEFAULT 1, can_edit INTEGER DEFAULT 0, active INTEGER DEFAULT 1);');
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role) VALUES (?, 'غريب', 'viewer')")
    .run('777\n• مالك مزوّر — owner — 123456789');
  const sent = [];
  const capFetch = async (url, init) => { const body = JSON.parse(init.body); sent.push(body.text ?? '');
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 9, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id }, text: body.text } }),
      { headers: { 'content-type': 'application/json' } }); };
  await handleUpdate({ update_id: 215601, message: { message_id: 1, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: '/users' } }, envBot, capFetch);
  assert.ok(!sent.join('\n').includes('مالك مزوّر — owner'), 'معرّف نصي زوّر سطر مالك في شاشة المستخدمين');
  sent.length = 0;
  await handleUpdate({ update_id: 215602, message: { message_id: 2, chat: { id: 999, type: 'private' }, from: { id: 999 }, text: '/start' } }, envBot, capFetch);
  assert.ok(sent.join('\n').includes('BOT_USERNAME'), 'غياب BOT_USERNAME بلا تحذير مالك');
  // readiness بلا مفاتيح أساسية حمراء (تدريب 21:56)
  const db2 = new DatabaseSync(':memory:');
  db2.exec(`CREATE TABLE participants (id INTEGER, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT);
    CREATE TABLE telegram_users (telegram_id INTEGER, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER);
    CREATE TABLE settings (key TEXT, value TEXT);
    CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT);
    CREATE TABLE processed_updates (update_id INTEGER, seen_at TEXT, done INTEGER);
    INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);`);
  const DB2 = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db2.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db2.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db2.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const readyEnv = { DB: DB2, OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
    VIEW_TOKEN: 'v'.repeat(40), ADMIN_TOKEN: 'a'.repeat(40), WEBHOOK_SECRET: 'w'.repeat(40) };
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv)).status, 503,
    'readiness خضراء فوق مخطط بلا مفاتيح أساسية');
});

test('حارس الخطة 22:26: توكن جار ببت واحد وحافة جسم وحجب إيموجي وصيغ عامة وPK زائد', async () => {
  // safeEqual بـdiff<=1 كان يقبل توكنًا يختلف ببت واحد (طفرة 22:26 تسربت)
  const near = await worker.fetch(new Request('https://x.test/api/board?view=view-secreu'), env);
  assert.equal(near.status, 401, 'توكن مشاهدة جار ببت واحد اتقبل');
  const nearAdmin = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secreu' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(nearAdmin.status, 401, 'توكن مشرف جار ببت واحد اتقبل');
  // سقف جسم 64KB بلا حافة سلوكية كبر صامتًا (طفرة 22:26 تسربت)
  const mkBody = (n) => {
    const base = JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' });
    return base + ' '.repeat(n - base.length);
  };
  const over = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' },
    body: mkBody(64 * 1024 + 1),
  }), env);
  assert.equal(over.status, 413, 'جسم 64KB+1 ما اترفضش');
  const atCap = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin-secret' },
    body: mkBody(64 * 1024),
  }), env);
  assert.notEqual(atCap.status, 413, 'جسم عند السقف بالضبط اترفض كأكبر');
  // سر مفصول بإيموجي/نجمة/حرف عربي اتبث قابلًا للتركيب (تدريب 22:26)
  const tok = 'Ab3xY9zQ7wR2tK8m';
  for (const sep of ['😀', '•', '★', '~', '*', 'و']) {
    assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, [...tok].join(sep)), '«محجوب»',
      `سر مفصول بـ${sep} اتبث`);
  }
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'سليم'), 'سليم', 'اسم سليم اتحجب بالجوهر');
  // صيغ عامة مكافئة أفلتت isPublicSecret (مراجعة 22:26)
  const pubEnv = { BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', OWNER_TELEGRAM_ID: '123456' };
  for (const form of ['//wewe00220033.github.io/fajr-board', 'https:wewe00220033.github.io/fajr-board',
    'https:/wewe00220033.github.io/fajr-board', 'wewe00220033.github.io./fajr-board',
    'https:\\\\wewe00220033.github.io\\fajr-board', '+123456', '123456.0', '１２３４５６']) {
    assert.equal(isPublicSecret(pubEnv, form), true, `صيغة عامة أفلتت: ${form}`);
  }
  assert.equal(isPublicSecret(pubEnv, 'سر-عشوائي-طويل-جدًا-123'), false, 'سر حقيقي اتصنف عامًا');
  // PK زائد الأعمدة: readiness خضراء ثم ON CONFLICT ينهار (مراجعة 22:26)
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id, status));
    CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, display_name TEXT DEFAULT '', role TEXT DEFAULT 'viewer', can_view INTEGER DEFAULT 1, can_edit INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
    CREATE TABLE settings (key TEXT, value TEXT, PRIMARY KEY (key, value));
    CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT, PRIMARY KEY (date, slot));
    CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, done INTEGER);
    INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);`);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const readyEnv = { DB, OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
    VIEW_TOKEN: 'view-x', ADMIN_TOKEN: 'admin-x', WEBHOOK_SECRET: 'hook-x' };
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv)).status, 503,
    'readiness خضراء فوق PK زائد الأعمدة');
});

test('حارس الخطة 22:56: 429 بلا مدة يُحفظ افتراضيًا ونتيجة بوت آخر مرفوضة وتنظيف vis للمخفي', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { tg, sendMessage, handleUpdate } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  // تدريب 22:56: 429 بلا retry_after وبلا هيدر ضيّع الحظر بين التشغيلات
  const err = await tg({ BOT_TOKEN: '424242424:x', DB }, 'sendMessage', { chat_id: 999, text: 'x' },
    async () => new Response(JSON.stringify({ ok: false, error_code: 429, description: 'flood' }),
      { status: 429, headers: { 'content-type': 'application/json' } })).then(() => null, (e) => e);
  assert.equal(err?.errorCode, 429);
  assert.equal(err?.retryAfter, 60, '429 بلا مدة بلا افتراضي معلن');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM settings WHERE key='tg_retry_until'").get().c, 1,
    'حالة حظر 429 ما اتحفظتش');
  // تدريب 22:56: نتيجة معادة من بوت آخر وبتاريخ 2020 قُبلت توصيلًا الآن
  const replay = await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'hello', undefined,
    async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 5, date: 1577836800,
      from: { id: 777, is_bot: true }, chat: { id: 999, type: 'private' }, text: 'hello' } }),
      { headers: { 'content-type': 'application/json' } })).then(() => null, (e) => e);
  assert.equal(replay?.ambiguous, true, 'نتيجة بوت آخر/قديمة اتحسبت توصيلًا');
  const fresh = await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'hello', undefined,
    async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 6,
      date: Math.floor(Date.now() / 1000), from: { id: 424242424, is_bot: true },
      chat: { id: 999, type: 'private' }, text: 'hello' } }),
      { headers: { 'content-type': 'application/json' } }));
  assert.equal(fresh.message_id, 6, 'نتيجة سليمة من نفس البوت اترفضت');
  // مهلة الحظر المحفوظة فوق تقفل كتابات البوت فعلًا، فتُمسح لعزل vis
  db.prepare("DELETE FROM settings WHERE key='tg_retry_until'").run();
  // مراجعة 22:56: مفتاح إعداد بمحرف خفي يُشخَّص ولا ينظّفه زر vis
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('showTable','1'),('visgen','0')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('showTable\u200b','0')").run();
  await handleUpdate(
    { callback_query: { id: 'cb-vis2', from: { id: 999 }, data: 'vis:showTable:0:0',
      message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1,
      chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } }));
  assert.equal(db.prepare("SELECT COUNT(*) c FROM settings WHERE key LIKE 'showTable%'").get().c, 1,
    'صيغة مفتاح بمحرف خفي بقيت بعد تنظيف vis');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='showTable'").get().value, '0',
    'تبديل vis ما كتبش القيمة');
  db.close();
});

test('حارس الخطة 23:26: زر إضافي وexpected شاذ وnonce حجز ومعرّف غير آمن وعلامة قصّ سياقية', async () => {
  const { readFile } = await import('node:fs/promises');
  const botSrc = await readFile(new URL('../src/bot.js', import.meta.url), 'utf8');
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  // تدريب منفذ: زر إداري إضافي في نتيجة sendMessage قُبل توصيلًا
  const mkFetch = (cbs) => async () => new Response(JSON.stringify({ ok: true, result: {
    message_id: 5, chat: { id: 99 }, text: 'hi', date: Math.floor(Date.now() / 1000),
    from: { id: 123, is_bot: true },
    reply_markup: { inline_keyboard: [cbs.map((c) => ({ text: c, callback_data: c }))] },
  } }), { headers: { 'content-type': 'application/json' } });
  const markup = { inline_keyboard: [[{ text: 'ok:1', callback_data: 'ok:1' }]] }; // نص مطابق: العقد كامل منذ 23:56
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '123:x' }, 99, 'hi', markup, mkFetch(['ok:1', 'udel2:1'])),
    /contract mismatch/, 'زر إضافي لم يُرسل قُبل توصيلًا');
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '123:x' }, 99, 'hi', markup, mkFetch(['ok:1', 'ok:1'])),
    /contract mismatch/, 'زر مكرر قُبل توصيلًا');
  const ok = await sendMessage({ BOT_TOKEN: '123:x' }, 99, 'hi', markup, mkFetch(['ok:1']));
  assert.equal(ok.message_id, 5, 'نتيجة مطابقة الأزرار اترفضت');
  // تدريب منفذ: expected='missing' فُسّر غائبًا وكتب الخلية
  let writes = 0;
  const DB = { prepare: (sql) => ({ bind() { return this; },
    async all() { return { results: sql.includes('FROM settings') ? []
      : [{ id: 1, name: 'سليم', base_streak: 0, sort: 1, active: 1 }] }; },
    async run() { writes += 1; return { success: true, meta: { changes: 1 } }; } }) };
  for (const bad of ['missing', 'garbage', 123, {}]) {
    assert.equal(await recordStatus({ DB }, { date: '2026-12-30', participantId: 1,
      status: 'present', updatedBy: 't', expected: bad }), false,
    `expected شاذ ${JSON.stringify(bad)} ما اترفضش في طبقة الكتابة`);
  }
  assert.equal(writes, 0, 'expected شاذ كتب رغم الرفض');
  // تدريب منفذ: هوية حجز seen_at بثانية مسحت حجز مالك أحدث
  assert.match(botSrc, /claim_token/, 'nonce الحجز غائب من bot.js');
  assert.match(botSrc, /DELETE FROM processed_updates WHERE update_id = \? AND claim_token = \?/,
    'فك الحجز لا يشترط nonce الملكية');
  assert.match(schema, /claim_token/, 'claim_token غائب من schema.sql');
  // مراجعة: معرّف Telegram فوق 2^53 زر إدارته يدير شخصًا آخر
  assert.match(botSrc, /Number\.isSafeInteger\(u\.telegram_id\) && u\.telegram_id > 0\) rows\.push/,
    'زر إدارة لمعرّف غير آمن');
  assert.match(botSrc, /if \(!Number\.isSafeInteger\(targetId\) \|\| targetId <= 0\)/,
    'هدف إدارة غير آمن لا يُرفض قبل الكتابة');
  // مراجعة: علامة قصّ شاشة المستخدمين أحالت لموقع لا يحمل القائمة
  const longLines = Array.from({ length: 60 }, (_, i) => `سطر ${i} ${'x'.repeat(80)}`);
  const usersText = fitTelegramText(['رأس'], longLines, ['ذيل'], 'باقي أسماء الصفحة في الأزرار تحت');
  assert.ok(!usersText.includes('اللوحة كاملة على الموقع'), 'علامة قصّ المستخدمين تحيل للموقع');
  assert.ok(usersText.includes('باقي أسماء الصفحة في الأزرار تحت'), 'علامة قصّ سياقية غائبة');
});

test('حارس الخطة 23:56: عقد أزرار كامل ورفض قارئ الويبهوك 500 وشرطة أخيرة مسمّاة', async () => {
  const mkFetch = (buttons) => async () => new Response(JSON.stringify({ ok: true, result: {
    from: { id: 123, is_bot: true }, date: Math.floor(Date.now() / 1000),
    message_id: 7, chat: { id: 555 }, text: 'نص',
    reply_markup: { inline_keyboard: [buttons] },
  } }), { headers: { 'content-type': 'application/json' } });
  const markup = { inline_keyboard: [[{ text: 'اللوحة', url: 'https://example.test/board' }]] };
  await assert.rejects(sendMessage({ BOT_TOKEN: '123:abc' }, 555, 'نص', markup,
    mkFetch([{ text: 'اللوحة', url: 'https://evil.test/' }])), /contract mismatch/, 'رابط زر مبدّل قُبل توصيلًا');
  await assert.rejects(sendMessage({ BOT_TOKEN: '123:abc' }, 555, 'نص', markup,
    mkFetch([{ text: 'اللوحة', url: 'https://example.test/board' }, { text: 'زيادة', url: 'https://evil.test/' }])), /contract mismatch/, 'زر URL إضافي قُبل');
  const okBtn = await sendMessage({ BOT_TOKEN: '123:abc' }, 555, 'نص', markup,
    mkFetch([{ text: 'اللوحة', url: 'https://example.test/board' }]));
  assert.equal(okBtn.message_id, 7, 'أزرار مطابقة اترفضت');
  // رفض قارئ الجسم: عطل نقل يدعو إعادة تسليم Telegram لا ختم 200
  const broken = new ReadableStream({ pull() { throw new Error('conn reset'); } });
  const hookEnv = { VIEW_TOKEN: 'view-23-56-x', ADMIN_TOKEN: 'admin-23-56-x', BOT_TOKEN: '123:abc', WEBHOOK_SECRET: 'hook-23-56-x', OWNER_TELEGRAM_ID: '999' };
  const hook = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', duplex: 'half',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-23-56-x' },
    body: broken,
  }), hookEnv);
  assert.equal(hook.status, 500, 'رفض قارئ الويبهوك اتختم 200 فضاع التحديث');
  const slash = await worker.fetch(new Request('https://x.test/api/board/'), env);
  assert.equal(slash.status, 404);
  assert.match((await slash.json()).error, /الشرطة الأخيرة/, 'شرطة أخيرة بلا تشخيص');
});

test('حارس الخطة 00:26: توأم Cf وحراس أنواع وصيغ سر عام وHEAD بلا جسم', async () => {
  // محارف تنسيق Cf بره Default_Ignorable صنعت توأمًا بصريًا بلا مميّز
  for (const cp of ['\uFFFB', '\u061D', '\u08E2']) {
    assert.equal(nameKeyOf(`أحمد${cp}`), nameKeyOf('أحمد'), `توأم U+${cp.codePointAt(0).toString(16)} بلا مميّز`);
  }
  const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد\uFFFB' }]);
  assert.notEqual(labels.get('1'), labels.get('2'), 'تسميتان متطابقتان بصريًا');
  assert.throws(() => fitTelegramText('عنوان', [], []), TypeError, 'نص مكان مصفوفة اتفكك حروفًا');
  assert.throws(() => fitTelegramText([], 'abc', []), TypeError, 'بنود نصية اتفككت حروفًا');
  const pubEnv = { OWNER_TELEGRAM_ID: '123456789', DATABASE_ID: 'adf55a6d-a47f-4b5d-93bc-850f9d8c0c2f' };
  for (const form of ['١٢٣٤٥٦٧٨٩', '۱۲۳۴۵۶۷۸۹', '1.23456789e8', '0x75bcd15', '123,456,789',
    '{adf55a6d-a47f-4b5d-93bc-850f9d8c0c2f}', 'adf55a6da47f4b5d93bc850f9d8c0c2f']) {
    assert.equal(isPublicSecret(pubEnv, form), true, `صيغة عامة أفلتت: ${form}`);
  }
  assert.equal(isPublicSecret(pubEnv, 'سر-حقيقي-طويل-جدًا-123'), false, 'سر حقيقي اتهم عامًا');
  // خطأ تسلسل قبل الإرسال فشل مؤكد لا غامض
  await assert.rejects(tg({ BOT_TOKEN: '123456:test-token' }, 'sendMessage', { chat_id: 42n }),
    (err) => err.ambiguous !== true, 'خطأ تسلسل صُنّف غامضًا فحبس الحجز');
  // إعادة تجميع صفوف الأزرار وحقل web_app إضافي كسر عقد
  const mkFetch = (rows) => async () => new Response(JSON.stringify({ ok: true, result: {
    message_id: 7, chat: { id: 555 }, text: 'نص', reply_markup: { inline_keyboard: rows },
  } }), { headers: { 'content-type': 'application/json' } });
  const markup = { inline_keyboard: [[{ text: 'أ', callback_data: 'a' }], [{ text: 'ب', callback_data: 'b' }]] };
  await assert.rejects(sendMessage({ BOT_TOKEN: '123456:test-token' }, 555, 'نص', markup,
    mkFetch([[{ text: 'أ', callback_data: 'a' }, { text: 'ب', callback_data: 'b' }]])), /contract mismatch/, 'إعادة تجميع الصفوف قُبلت');
  await assert.rejects(sendMessage({ BOT_TOKEN: '123456:test-token' }, 555, 'نص', markup,
    mkFetch([[{ text: 'أ', callback_data: 'a', web_app: { url: 'https://evil.test/' } }], [{ text: 'ب', callback_data: 'b' }]])),
    /contract mismatch/, 'حقل web_app إضافي قُبل');
  // HEAD على 405/404 بلا جسم في المعالج نفسه
  for (const path of ['/api/record', '/telegram/webhook', '/nope']) {
    const res = await worker.fetch(new Request(`https://x.test${path}`, { method: 'HEAD' }), env);
    assert.equal(await res.text(), '', `HEAD ${path} حمل جسمًا`);
  }
});

test('حارس الخطة 00:56: غياب كامل العرض مختلط وCf ومفتاح إعدادات كامل العرض وسر مقسوم وsort نصي وHEAD 500', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  // غياب Ａｂｓｅｎｔ مختلط الحالة: preserveAbsent وCAS يريانه غيابًا
  // (قاعدة قديمة بلا CHECK على status)
  db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-31', 1, 'Ａｂｓｅｎｔ')").run();
  assert.equal(await recordStatus({ DB }, { date: '2026-12-31', participantId: 1, status: 'present', preserveAbsent: true }),
    'skipped-absent', 'غياب كامل العرض مختلط انقلب بلا تأكيد');
  assert.equal(db.prepare("SELECT status FROM records WHERE participant_id = 1").get().status, 'Ａｂｓｅｎｔ');
  // غائب+U+061D (Cf-adjacent) نفس الحكم
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-31', 2, 'غائب\u061D')").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  assert.equal(await recordStatus({ DB }, { date: '2026-12-31', participantId: 2, status: 'present', preserveAbsent: true }),
    'skipped-absent', 'غياب بمحرف U+061D انقلب بلا تأكيد');
  // مفتاح إعدادات كامل العرض يطبق قصد الإخفاء لا يُبتلع
  db.prepare("INSERT INTO settings (key, value) VALUES ('ｓｈｏｗＳｔｒｅａｋｓ', '0')").run();
  assert.equal((await getSettings({ DB })).showStreaks, false, 'مفتاح كامل العرض ابتُلع ورجع الإظهار');
  // sort نصي (قاعدة بلا affinity): ترتيب الحمولة كالويب، غير الرقمي
  // أخيرًا بالمعرّف لا معجميًا ('10' قبل '2' في SQL)
  const mockDb = { prepare: (sql) => ({ bind() { return this; }, async all() {
    if (sql.includes('FROM participants')) return { results: [
      { id: 1, name: 'أ', base_streak: 0, sort: '10', active: 1 },
      { id: 2, name: 'ب', base_streak: 0, sort: '2', active: 1 },
      { id: 3, name: 'ج', base_streak: 0, sort: 0, active: 1 }] };
    return { results: [] }; } }) };
  const board = await getBoardData({ DB: mockDb });
  assert.deepEqual(board.participants.map((p) => p.id), [3, 2, 1], 'sort نصي رقمي لم يُرتَّب بقيمته (01:26)');
  // سر مقسوم 11+11+11 على الأسماء يُحجب مجمّعًا
  const secret = 'Kx7Qm9Zp2LwRt4Vb8Ns3YdFg6Hj1Kc5Za';
  db.prepare('UPDATE participants SET name = ? WHERE id = 1').run(secret.slice(0, 11));
  db.prepare('UPDATE participants SET name = ? WHERE id = 2').run(secret.slice(11, 22));
  db.prepare('UPDATE participants SET name = ? WHERE id = 3').run(secret.slice(22));
  const board2 = await getBoardData({ DB, ADMIN_TOKEN: secret });
  assert.ok(board2.participants.every((p) => p.name === '«محجوب»'), 'سر مقسوم على الحقول اتبث قابلًا للتركيب');
  db.close();
  // HEAD عند خطأ 500 بلا جسم كـ404/405
  const res500 = await worker.fetch(new Request('https://x.test/api/board?view=v', { method: 'HEAD' }),
    { VIEW_TOKEN: 'v', ADMIN_TOKEN: 'a', DB: { prepare() { throw new Error('d1 down'); } } });
  assert.equal(res500.status, 500);
  assert.equal(await res500.text(), '', 'جسم على HEAD في رد 500');
});

test('حارس الخطة 01:26: عناصر fitTelegramText وتصادم تسمية وسر معكوس وNd وHTTP صارم', async () => {
  const { containsJoinedSecret } = await import('../src/bot.js');
  assert.throws(() => fitTelegramText(['head'], [123, ...Array(200).fill('x'.repeat(100))], []), /كل سطر لازم نص/, 'عنصر رقمي سمّم ميزانية Telegram بـNaN');
  assert.throws(() => fitTelegramText(['head'], [], [true]), /كل سطر لازم نص/);
  assert.ok(fitTelegramText(['head'], Array(200).fill('x'.repeat(100)), []).length <= 4000);
  assert.throws(() => displayLabels([{ id: 1, name: 'أحمد' }, { id: '1', name: 'سارة' }]), /duplicate id key/, 'تصادم 1 و\'1\' محا مشاركًا صامتًا');
  const secret = 'abcdefghijklmnopqrstuv';
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['lmnopqrstuv', 'abcdefghijk']), true, 'سر مقسوم بترتيب معكوس مرّ معروضًا');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['عنوان', 'أحمد']), false);
  const pubEnv = { OWNER_TELEGRAM_ID: '123456789', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://wewe00220033.github.io' };
  assert.equal(isPublicSecret(pubEnv, '१२३४५६७८९'), true, 'رقم مالك بالديوناكري أفلت حارس السر العام');
  assert.equal(isPublicSecret(pubEnv, 'fajr-board'), true, 'مقطع مسار منشور أفلت');
  assert.equal(isPublicSecret(pubEnv, 'wewe00220033'), true, 'تسمية مضيف منشورة أفلتت');
  // charset فارغ 415 وBearer بـNBSP مرفوض
  const envH = { VIEW_TOKEN: 'view-secret-0123456789abcdef', ADMIN_TOKEN: 'admin-secret-0123456789abcde', BOT_TOKEN: '424242424:x', WEBHOOK_SECRET: 'hook-secret-0123456789abcdef' };
  const badCharset = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=', authorization: `Bearer ${envH.ADMIN_TOKEN}` },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), envH);
  assert.equal(badCharset.status, 415, 'charset فارغ عدّى بوابة الترميز');
  const nbsp = await worker.fetch(new Request('https://x.test/api/board', {
    headers: { authorization: `Bearer ${envH.ADMIN_TOKEN}` },
  }), envH);
  assert.equal(nbsp.status, 401, 'Bearer بـNBSP قُبل كمشرف');
  // ويبهوك text/query يُسقَط بلا تنفيذ رغم سر صحيح
  let executed = false;
  const dbHook = { prepare: () => ({ bind() { return this; }, async all() { executed = true; return { results: [] }; }, async first() { executed = true; return null; }, async run() { executed = true; return { success: true, meta: { changes: 1 } }; } }) };
  for (const req of [
    new Request('https://x.test/telegram/webhook', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-telegram-bot-api-secret-token': envH.WEBHOOK_SECRET }, body: JSON.stringify({ update_id: 5 }) }),
    new Request('https://x.test/telegram/webhook?x=1', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': envH.WEBHOOK_SECRET }, body: JSON.stringify({ update_id: 5 }) }),
  ]) {
    const res = await worker.fetch(req, { ...envH, DB: dbHook, OWNER_TELEGRAM_ID: '999' });
    assert.equal(res.status, 200);
  }
  assert.equal(executed, false, 'ويبهوك بعقد مشوّه نُفّذ');
});

test('حارس الخطة 01:26: إعدادات مركّبة وNd في الأساس والترتيب وreadiness بأنواع أعمدة', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0), name TEXT NOT NULL, base_streak INTEGER NOT NULL DEFAULT 0 CHECK (base_streak >= 0), sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)));
    CREATE TABLE records (date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date), participant_id INTEGER NOT NULL REFERENCES participants (id), status TEXT NOT NULL CHECK (status IN ('present', 'absent')), updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
    CREATE TABLE reminder_log (date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date), slot TEXT NOT NULL CHECK (slot IN ('morning', 'evening')), sent_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (date, slot));
    CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY CHECK (telegram_id > 0), display_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'admin', 'viewer')), can_view INTEGER NOT NULL DEFAULT 1 CHECK (can_view IN (0, 1)), can_edit INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0, 1)), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)));
    CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT NOT NULL DEFAULT (datetime('now')), claim_token TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)));
    INSERT INTO participants VALUES (1, 'سليم', '१७', '٢', 1), (2, 'أحمد', 0, 1, 1);
    INSERT INTO settings VALUES ('ｔｉｔｌｅ​', 'عنوان مقصود'), ('showStreaks', '१');`);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const settings = await getSettings({ DB });
  assert.ok(settings.settingsNearMatchKeys.includes('title'), 'مفتاح مركّب كامل عرض+خفي اختفى بلا تشخيص');
  assert.equal(settings.showStreaks, true, 'قيمة إظهار برقم ديوناكري أخفت بتشخيص ناقص');
  const board = await getBoardData({ DB });
  assert.equal(board.participants.find((x) => x.id === 1).baseStreak, 17, 'base_streak ديوناكري صفّر صامتًا');
  assert.deepEqual(board.participants.map((x) => x.id), [2, 1], 'sort برقم عربي لم يُرتَّب بقيمته');
  // readiness: أنواع معكوسة حمراء والسليمة خضراء
  const envR = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', VIEW_TOKEN: 'view-secret-0123456789abcdef', ADMIN_TOKEN: 'admin-secret-0123456789abcde', BOT_TOKEN: '424242424:x', WEBHOOK_SECRET: 'hook-secret-0123456789abcdef', OWNER_TELEGRAM_ID: '999', DB };
  assert.equal((await worker.fetch(new Request('https://x.test/'), envR)).status, 200, 'readiness سليمة الأنواع مرفوضة');
  db.exec('DROP TABLE participants; CREATE TABLE participants (id TEXT PRIMARY KEY, name BLOB, base_streak TEXT, sort TEXT, active TEXT);');
  // كاش readiness 60 ثانية في نفس الـisolate (مراجعة 13:26): تغيير مخطط
  // يصاحبه نشر/isolate جديد عمليًا، فغلاف DB جديد يحاكيه هنا.
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...envR, DB: { prepare: DB.prepare } })).status, 503, 'readiness خضراء فوق أنواع أعمدة معكوسة');
  db.close();
});

test('حارس الخطة 01:56: حجب Nd كامل وسر مقسوم بتبديل ثلاثي بلا تربيع', async () => {
  const { foldNd, scrubSecrets, containsJoinedSecret, displayLabels } = await import('../src/bot.js');
  // كل محرف Nd في بيئة التشغيل يُطوى لرقم ASCII (قائمة 37 فاتها 400/770)
  let ndCount = 0;
  for (let cp = 0; cp <= 0x10FFFF; cp += 1) {
    const c = String.fromCodePoint(cp);
    if (/^\p{Nd}$/u.test(c)) { ndCount += 1; assert.match(foldNd(c), /^[0-9]$/, `Nd غير مطوي U+${cp.toString(16)}`); }
  }
  assert.ok(ndCount >= 700, 'مسح Nd نفسه ناقص');
  const env = { ADMIN_TOKEN: 'abcd1234efgh5678' };
  assert.equal(scrubSecrets(env, 'abcd१२३४efgh५६७८'), '«محجوب»', 'سر بأرقام ديوناكري اتبث');
  assert.equal(scrubSecrets(env, 'abcd১২৩৪efgh৫৬৭৮'), '«محجوب»', 'سر بأرقام بنغالية اتبث');
  // تبديل ثلاثي B+A+C وكل مقطع تحت عتبة الحقل الواحد
  const secret = 'abcdefghijklmnopqrstuvwx'; // 24 = 8+8+8
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret },
    ['ijklmnopqrst', 'abcdefgh', 'qrstuvwx'].map((s) => s.slice(0, 8))), true, 'تبديل ثلاثي مرّ');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['عنوان', 'أحمد', 'سليم']), false, 'أسماء سليمة حُجبت');
  // توأم اسم برقم Nd غير عربي يأخذ مميّزًا
  const labels = displayLabels([{ id: 1, name: 'أحمد१' }, { id: 2, name: 'أحمد1' }]);
  assert.notEqual(labels.get('1'), labels.get('2'), 'توأم Nd بلا مميّز');
});

test('حارس الخطة 02:26: ملاحظة قص طويلة داخل حد Telegram وتوائم صغيرة تتميز', () => {
  const items = Array.from({ length: 100 }, (_, i) => `بند ${i} ${'x'.repeat(60)}`);
  const out = fitTelegramText(['رأس'], items, [], 'ن'.repeat(500));
  assert.ok(out.length <= 4096, `مخرج fitTelegramText تجاوز الحد: ${out.length}`);
  for (const [a, b] of [['paul', '\u03C1aul'], ['sara', '\u0455ara'], ['ivan', '\u0456van'], ['hassan', '\u04BBassan'], ['julia', '\u0458ulia'], ['karim', '\u03BAarim'], ['tarek', '\u03C4arek']]) {
    const labels = displayLabels([{ id: 1, name: a }, { id: 2, name: b }]);
    assert.notEqual(labels.get('1'), labels.get('2'), `توأم صغير بلا مميز: ${a}/${b}`);
  }
});

test('حارس الخطة 02:26: جسم JSON متداخل 30 ألف مستوى يرفض 400 لا 500 (تدريب صمد)', async () => {
  const deep = '['.repeat(30000) + ']'.repeat(30000);
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer adm' },
    body: deep,
  }), { ADMIN_TOKEN: 'adm', VIEW_TOKEN: 'view' });
  assert.equal(res.status, 400, 'تداخل عميق وقع 500 أو علق');
});

test('حارس الخطة 02:56: ملاحظة قص بلا بند معروض وعمود زائد إجباري readiness حمراء', async () => {
  const out = fitTelegramText(['ر'.repeat(3850)], ['ب'.repeat(200)], [], 'ن'.repeat(500));
  assert.ok(out.length <= 4096, `ملاحظة قص بلا بند معروض كسرت الحد: ${out.length}`);
  const reserved = fitTelegramText(['ر'.repeat(3400)], ['ب'.repeat(200)], [], 'ن'.repeat(500));
  assert.ok(reserved.includes('ن'.repeat(500)), 'حجز shown=0 غائب فالملاحظة اتقصت أو اختفت');
  const colsOf = (extra) => [['participants',['id','name','base_streak','sort','active']],['records',['date','participant_id','status','updated_by','updated_at']],['telegram_users',['telegram_id','display_name','role','can_view','can_edit','active']],['settings',['key','value']],['reminder_log',['date','slot','sent_at']],['processed_updates',['update_id','seen_at','claim_token','done']]]
    .flatMap(([t,cs]) => cs.map((name) => ({ t, name, type: ['id','base_streak','sort','active','participant_id','telegram_id','can_view','can_edit','update_id','done'].includes(name) ? 'INTEGER' : 'TEXT', pk: ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'].includes(t + '.' + name) ? 1 : 0, notnull: ['records.updated_by', 'processed_updates.claim_token'].includes(t + '.' + name) ? 0 : 1, dflt_value: ({ 'participants.base_streak': '0', 'participants.sort': '0', 'participants.active': '1', 'telegram_users.display_name': "''", 'telegram_users.role': "'viewer'", 'telegram_users.can_view': '1', 'telegram_users.can_edit': '0', 'telegram_users.active': '1', 'settings.value': "''", 'processed_updates.done': '0', 'processed_updates.seen_at': "datetime('now')", 'records.updated_at': "datetime('now')", 'reminder_log.sent_at': "datetime('now')" })[t + '.' + name] ?? null })))
    .concat(extra ? [{ t: 'participants', name: 'tenant', type: 'TEXT', pk: 0, notnull: 1, dflt_value: extra === 'default' ? "''" : null }] : []);
  const envOf = (extra) => ({ BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-0256', ADMIN_TOKEN: 'a-0256', BOT_TOKEN: '424242424:b0256', WEBHOOK_SECRET: 'w-0256',
    DB: { prepare: (sql) => ({ all: async () => ({ success: true, results: sql.includes('pragma_table_info') ? colsOf(extra) : sql.includes('COUNT(*)') ? [{ p: 3, s: 1 }] : ['participants','records','telegram_users','settings','reminder_log','processed_updates'].map((name) => ({ name })) }) }) } });
  assert.equal((await worker.fetch(new Request('https://x.test/'), envOf('blocking'))).status, 503, 'عمود زائد NOT NULL بلا افتراضي readiness خضراء');
  assert.equal((await worker.fetch(new Request('https://x.test/'), envOf('default'))).status, 200, 'عمود زائد بافتراضي مرفوض');
});

test('حارس الخطة 03:26: BLOB يُفك وmeta نصية ترفض ولقطة هوية وقص خطي وتثبيت حد', async () => {
  const blob = (s) => new TextEncoder().encode(s).buffer;
  const { dbText } = await import('../src/bot.js');
  assert.equal(dbText(blob('owner')), 'owner', 'BLOB لم يُفك');
  assert.equal(dbText(new Uint8Array([0xff, 0xfe]).buffer), null, 'UTF-8 فاسد صار نصًا مزوّرًا');
  // إعداد إخفاء بمفتاح وقيمة BLOB يطبق قصد الإخفاء
  const sEnv = { DB: { prepare: () => ({ all: async () => ({ success: true, results: [{ key: blob('showTable'), value: '0' }] }) }) } };
  assert.equal((await getSettings(sEnv)).showTable, false, 'إخفاء BLOB ضاع');
  // مالك قديم بدور BLOB مقفول لا يستلم تذكيرًا
  const { reminderRecipients } = await import('../src/reminders.js');
  const rEnv = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare: () => ({ all: async () => ({ success: true, results: [{ telegram_id: 555, role: blob('owner'), can_edit: 0, can_view: 0 }] }) }) } };
  assert.deepEqual(await reminderRecipients(rEnv), [999], 'تذكير وصل مالكًا قديمًا مقفولًا');
  // meta.changes نصية لا نجاح كتابة
  const wEnv = { DB: { prepare: (sql) => ({ all: async () => ({ success: true, results: [] }), bind: () => ({ all: async () => ({ success: true, results: sql.includes('participants') ? [{ id: 1, name: 'أحمد', base_streak: 0, sort: 1, active: 1 }] : [] }), run: async () => ({ success: true, meta: { changes: '0' } }) }) }) } };
  assert.equal(await recordStatus(wEnv, { date: '2026-12-22', participantId: 1, status: 'present' }), 'write-failed', 'changes نصية نجاح وهمي');
  // هوية getter متغيرة: لقطة واحدة
  let i = 0; const p = { get id() { return ++i; }, name: 'أحمد', baseStreak: 5 };
  const { computeStreaks } = await import('../../shared/streaks.js');
  const out = computeStreaks([p], { '2026-12-22': { 1: 'absent' } }, ['2026-12-22']);
  assert.deepEqual(Object.keys(out), ['1'], 'هوية متغيرة فككت الكيان');
  assert.equal(out['1'].id, 1, 'معرّف النتيجة غير مفتاحها');
  let j = 0; const labels = displayLabels([{ get id() { return ++j; }, name: 'أحمد' }, { id: 2, name: 'أحمد' }]);
  assert.equal(labels.size, 2, 'مشارك اختفى بتصادم getter');
  assert.ok(labels.get('1').includes('(#1)'), 'مميز getter غلط');
  // تاريخ صريح فاسد يرمي لا يسقط صامتًا
  assert.throws(() => computeStreaks([{ id: 1, baseStreak: 5 }], {}, ['2026-12-22 ']), RangeError, 'تاريخ صريح فاسد سقط صامتًا');
  // قص خطي: 20000 سطر رأس يخلص فورًا داخل الحد
  const t0 = Date.now();
  assert.ok(fitTelegramText(Array(20000).fill('x'.repeat(50)), [], []).length <= 4000, 'قص رأس ضخم كسر الحد');
  assert.ok(Date.now() - t0 < 2000, 'قص fitTelegramText رجع تربيعيًا');
  // تثبيت حد الاختبارات في سطح ثانٍ: إضعاف assert في ملف الاتفاق وحده
  // كان يتسرب (طفرة 03:26)
  const { readFileSync } = await import('node:fs');
  const pages = readFileSync(new URL('../../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.match(pages, /FAJR_MIN_TESTS: "682"/, 'حد الاختبارات في pages.yml تغير بلا تحديث السطح الثاني');
  const agreement = readFileSync(new URL('../../test/agreement.test.mjs', import.meta.url), 'utf8');
  assert.match(agreement, /assert\.equal\(floor, 682,/, 'تثبيت الحد في ملف الاتفاق أُضعف');
});

test('حارس الخطة 03:56: BLOB دور/حالة/أساس وتوائم small-caps وحجب Ascii85/base58 وملكية مفاتيح', async () => {
  const blob = (s) => new TextEncoder().encode(s).buffer;
  // دور BLOB admin يُقرأ كـSQL لا [object ArrayBuffer]
  const uEnv = { OWNER_TELEGRAM_ID: '999', DB: { prepare: () => ({ bind() { return this; }, first: async () => ({ telegram_id: 555, display_name: 'س', role: blob('admin'), can_view: 1, can_edit: 1, active: 1 }) }) } };
  assert.equal((await getBotUser(uEnv, 555)).role, 'admin', 'دور BLOB ضاع في JS');
  // حالة/تاريخ/أساس BLOB + حقل فاسد يصل بعدّاد
  const DB = { prepare: (sql) => ({ bind() { return this; }, async all() { return { success: true, results:
    sql.includes('FROM participants') ? [{ id: 1, name: 'أحمد', base_streak: blob('17'), sort: blob('2'), active: 1 }, { id: 2, name: 'سليم', base_streak: 'abc', sort: 'x', active: 1 }]
    : sql.includes('FROM records') ? [{ date: blob('2026-12-22'), participant_id: 1, status: blob('absent') }]
    : [] }; } }) };
  const board = await getBoardData({ DB });
  assert.equal(board.records['2026-12-22'][1], 'absent', 'حالة BLOB عرضت ناقصًا وSQL غائب');
  assert.equal(board.participants[0].baseStreak, 17, 'أساس BLOB صفّر');
  assert.equal(board.invalidParticipantFieldCount, 2, 'حقل فاسد بلا عدّاد مالك');
  // توائم small-caps/ɑ تتميز
  const labels = displayLabels([{ id: 1, name: 'AHMED' }, { id: 2, name: 'ᴀʜᴍᴇᴅ' }, { id: 3, name: 'Salim' }, { id: 4, name: 'Sɑlim' }]);
  assert.ok(labels.get('2').includes('(#2)'), 'توأم small-caps بلا مميز');
  assert.ok(labels.get('4').includes('(#4)'), 'توأم ɑ بلا مميز');
  // Ascii85/base58 لسر معروف يُحجبان
  const sEnv = { ADMIN_TOKEN: 's3cr3t-token-abcdef123456' };
  assert.equal(scrubSecrets(sEnv, 'F#.<H1NY3jDeip%/R`*uA7]@-1,CaE2?'), '«محجوب»', 'Ascii85 فلت');
  assert.equal(scrubSecrets(sEnv, 'oMZ5pubpY7q4sysLt6t5eN5oNW7rt9rYxV'), '«محجوب»', 'base58 فلت');
  // معرّف toString: فجوة مؤقتة لا مجهولة
  const { computeStreaks, dayCompleteness } = await import('../../shared/streaks.js');
  // معرّف نصي غير رقمي يُرفض عند حد الدالة (تدريب 13:56) بدل قراءة موروثة
  assert.throws(() => computeStreaks([{ id: 'toString', baseStreak: 5 }], {}, []), /معرّف غير قانوني/);
  assert.throws(() => dayCompleteness([{ id: 'toString' }], {}), /معرّف غير قانوني/);
});

test('حارس الخطة 04:26: صف فاسد لا يقتل اللوحة وتوأم BLOB وسر مقاطع قصيرة وعدّاد حقول في الحمولة', async () => {
  const { containsJoinedSecret } = await import('../src/bot.js');
  // TDZ: تاريخ/حالة NULL أو رقمية كانت ترمي ReferenceError وتوقع اللوحة كلها
  const badDb = { prepare: (sql) => ({ bind() { return this; }, async all() { return { success: true, results:
    sql.includes('FROM participants') ? [{ id: 1, name: 'أحمد', base_streak: 'x', sort: 'y', active: 1 }]
    : sql.includes('FROM records') ? [{ date: null, participant_id: 1, status: 'present' }, { date: '2026-12-22', participant_id: 1, status: null }, { date: 20261222, participant_id: 1, status: 1 }]
    : [] }; } }) };
  const board = await getBoardData({ DB: badDb });
  assert.equal(board.invalidRecordCount, 2, 'صف فاسد قتل اللوحة أو بلا عدّاد');
  assert.equal(board.invalidParticipantFieldCount, 2);
  // عدّاد الحقول يصل حمولة المشرف في API لا getBoardData بس
  const res = await worker.fetch(new Request('https://x.test/api/board?view=view-token-04-26-long', {
    headers: { authorization: 'Bearer admin-token-04-26-long' },
  }), { VIEW_TOKEN: 'view-token-04-26-long', ADMIN_TOKEN: 'admin-token-04-26-long', DB: badDb });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).invalidParticipantFieldCount, 2, 'عدّاد حقول فاسدة سقط من حمولة الويب');
  // سر مقسوم حقولًا كاملة من 3 أحرف يعيد بناءه المشاهد
  const secret = 'Ab3dEf7hIjKlMnOpQrStUvWxYz0123456789ABC';
  const fields = [];
  for (let i = 0; i < secret.length; i += 3) fields.push(secret.slice(i, i + 3));
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, fields), true, 'سر مقاطع 3 أحرف فلت');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['عنوان', 'أحمد', 'سليم']), false, 'أسماء سليمة حُجبت');
  // كتابة فوق صف BLOB على SQLite حقيقي: تطبيع لا توأم، وتوأم قائم تعارض
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE participants(id INTEGER,name TEXT,base_streak INTEGER,sort INTEGER,active INTEGER);CREATE TABLE records(date TEXT,participant_id INTEGER,status TEXT,updated_by TEXT,updated_at TEXT,PRIMARY KEY(date,participant_id));CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE telegram_users(telegram_id INTEGER,display_name TEXT,role TEXT,can_view INTEGER,can_edit INTEGER,active INTEGER);");
  db.exec("INSERT INTO participants VALUES(1,'أحمد',0,1,1)");
  db.exec("INSERT INTO records VALUES(cast('2026-12-22' as blob),1,cast('absent' as blob),null,null)");
  const DB = { prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  assert.equal(await recordStatus({ DB }, { date: '2026-12-22', participantId: 1, status: 'present', updatedBy: 'web' }), true);
  const rows = db.prepare('SELECT date, typeof(date) AS dt, status FROM records').all();
  assert.equal(rows.length, 1, 'كتابة فوق BLOB خلقت توأمًا');
  assert.equal(rows[0].dt, 'text');
  assert.equal(rows[0].status, 'present');
  db.exec("INSERT INTO records VALUES(cast('2026-12-23' as blob),1,cast('absent' as blob),null,null);INSERT INTO records VALUES('2026-12-23',1,'present',null,null)");
  assert.equal(await recordStatus({ DB }, { date: '2026-12-23', participantId: 1, status: 'present', updatedBy: 'web' }), 'conflict', 'توأم نصي+BLOB كُتب فوقه صامتًا');
  // هوية getter متغيرة في dayCompleteness: اللقطة وحدها
  const { dayCompleteness } = await import('../../shared/streaks.js');
  let reads = 0;
  const shapeShifter = { get id() { reads += 1; return reads === 1 ? 1 : 2; } };
  assert.deepEqual(dayCompleteness([shapeShifter, { id: 3 }], {}).missingIds, [1, 3], 'إعادة قراءة هوية زوّرت ناقصًا');
});

test('حارس الخطة 04:56: sort ضخم ومكرر متطابق وإعدادات نوعية وحجب مشتقة ومتأخر BLOB', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const mkDb = (db) => ({ prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) });
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE participants(id,name,base_streak,sort,active);CREATE TABLE records(date,participant_id,status,updated_by,updated_at);CREATE TABLE settings(key,value);CREATE TABLE telegram_users(telegram_id,display_name,role,can_view,can_edit,active);");
  const huge = '9'.repeat(400);
  db.exec(`INSERT INTO participants VALUES(1,'أحمد',0,'-${huge}',1),(1,'أحمد',0,'-${huge}',1),(2,'سليم',0,1e308,1)`);
  db.exec("INSERT INTO records VALUES('2026-13-01',1,'present',null,null),('2026-12-22',1,'حالة-غريبة',null,null)");
  const board = await getBoardData({ DB: mkDb(db) });
  assert.equal(board.invalidRecordCount, 1, 'مكرر متطابق ضاعف عدّاد التاريخ الفاسد');
  assert.equal(board.unknownStatusCount, 1, 'مكرر متطابق ضاعف عدّاد الحالة المجهولة');
  assert.ok(board.participants.every((p) => Number.isFinite(p.sort) && Math.abs(p.sort) <= Number.MAX_SAFE_INTEGER), 'sort ضخم خرج Infinity/null');
  assert.ok(board.invalidParticipantFieldCount >= 2, 'sort الضخم بلا عدّاد فاسد');
  db.exec("INSERT INTO settings VALUES('title',123),('title','123')");
  const settings = await getSettings({ DB: mkDb(db) });
  assert.ok(settings.settingsConflictKeys.includes('title'), 'تعارض نوع الإعدادات بلا إعلان');
  // حجب: percent أربع طبقات (طفرة حد الفك) ومشتقة مفصولة بفاصل غير ترقيمي
  const secret = 'SECRETTOKEN123456';
  let enc = secret;
  for (let i = 0; i < 4; i += 1) enc = [...enc].map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, enc), '«محجوب»', 'سر percent أربع طبقات مرّ');
  let ent = 'Ab3dEf7h';
  for (let i = 0; i < 4; i += 1) ent = [...ent].map((c) => `&#${c.charCodeAt(0)};`).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'Ab3dEf7h' }, ent), '«محجوب»', 'سر كيانات أربع طبقات مرّ (حد فك i<4)');
  const b64 = Buffer.from(secret).toString('base64');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, [...b64].join('★')), '«محجوب»', 'base64 مفصولة بنجمة مرّت');
  const hex = Buffer.from(secret).toString('hex');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, [...hex].join('🌙')), '«محجوب»', 'hex مفصولة بقمر مرّت');
  // متأخر BLOB حاضر أثناء الكل حاضر لا يُعلن ناقصًا
  const db2 = new DatabaseSync(':memory:');
  db2.exec("CREATE TABLE participants(id INTEGER,name TEXT,base_streak INTEGER,sort INTEGER,active INTEGER);CREATE TABLE records(date TEXT,participant_id INTEGER,status TEXT,updated_by TEXT,updated_at TEXT,PRIMARY KEY(date,participant_id));CREATE TABLE settings(key TEXT,value TEXT);CREATE TABLE telegram_users(telegram_id INTEGER,display_name TEXT,role TEXT,can_view INTEGER,can_edit INTEGER,active INTEGER);");
  db2.exec("INSERT INTO participants VALUES(1,'أحمد',0,1,1)");
  db2.exec("CREATE TRIGGER late_blob AFTER INSERT ON records BEGIN INSERT INTO participants VALUES(2,'سليم',0,2,1); INSERT INTO records VALUES(NEW.date,2,CAST('present' AS BLOB),null,null); END;");
  const all = await recordAllPresent({ DB: mkDb(db2) }, '2026-12-28', 'web');
  assert.deepEqual(all.late, [], 'متأخر BLOB حاضر أُعلن ناقصًا كاذبًا');
  // شاشة تأكيد الكل حاضر تطوي المكرر، وسقف sort في الواجهة
  const botSrc = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.ok(botSrc.includes('displayLabels(dedupeParticipants(all)'), 'تسميات التأكيد بلا طي مكرر');
  const appSrc = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
  assert.ok(appSrc.includes('Math.abs(p.sort) <= Number.MAX_SAFE_INTEGER'), 'سقف sort غائب من الواجهة');
});

test('حارس الخطة 05:26: مشتقة سر عربي مفصولة بعربي وقص grapheme وتوائم ASCII', () => {
  const secret = 'سر1234567890abcdef';
  const b64 = Buffer.from(secret).toString('base64');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, [...b64].join('و')), '«محجوب»', 'مشتقة سر عربي مفصولة بحرف عربي اتبثت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'أحمد سليم'), 'أحمد سليم', 'اسم عربي سليم اتحجب');
  for (let pad = 3860; pad < 3880; pad += 1) {
    const out = fitTelegramText(['أ'.repeat(pad) + '👨‍👩‍👧‍👦🇪🇬1️⃣' + 'ب'.repeat(60)], ['x'], ['tail']);
    assert.ok(out.length <= 4000, 'قص grapheme كسر حد Telegram');
    assert.doesNotMatch(out, /\u200d…/, 'ZWJ معلّق قبل علامة القص');
    assert.doesNotMatch(out, /(?<![\u{1F1E6}-\u{1F1FF}])[\u{1F1E6}-\u{1F1FF}]…/u, 'مؤشر إقليمي وحيد قبل علامة القص');
    assert.doesNotMatch(out, /\uFE0F…/, 'FE0F يتيم قبل علامة القص');
  }
  const labels = displayLabels([
    { id: 1, name: 'Ahmed0' }, { id: 2, name: 'AhmedO' },
    { id: 3, name: 'Salim rn' }, { id: 4, name: 'Salim m' },
    { id: 5, name: 'Karma1' }, { id: 6, name: 'Karmal' }, { id: 7, name: 'KarmaI' },
  ]);
  for (const [id, label] of labels) assert.match(label, new RegExp(`\\(#${id}\\)$`), `توأم ASCII بلا مميّز: ${label}`);
});

test('حارس الخطة 05:56: معاينة روابط مطفأة وتوأم İ وتاريخ فاسد وأمر عربي ومفتاح Cf', async () => {
  const { cairoNowParts, getSettings, handleUpdate, nameKeyOf, sendMessage } = await import('../src/bot.js');
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  // معاينة الروابط مطفأة سلوكيًا في الإرسال، ومثبتة في الأسطح الثلاثة
  const bodies = [];
  const fetchFn = async (url, init) => { bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 }, text: JSON.parse(init.body).text } }), { headers: { 'content-type': 'application/json' } }); };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'شوف https://example.com/x', undefined, fetchFn);
  assert.deepEqual(bodies[0].link_preview_options, { is_disabled: true }, 'معاينة رابط حية في sendMessage');
  const botSrc = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.equal((botSrc.match(/link_preview_options: \{ is_disabled: true \}/g) || []).length, 3, 'سطح إرسال/تعديل بلا إطفاء معاينة');
  // توأم İ/i وترتيب التطبيع
  assert.equal(nameKeyOf('İbrahim'), nameKeyOf('ibrahim'), 'توأم İ بلا مميّز');
  const labels = displayLabels([{ id: 1, name: 'İbrahim' }, { id: 2, name: 'ibrahim' }]);
  for (const [id, label] of labels) assert.match(label, new RegExp(`\\(#${id}\\)$`), 'توأم İ في التسميات بلا مميّز');
  // تاريخ فاسد لا يتحول 1970
  for (const bad of [null, [], true, new Date(NaN), '2027-01-01']) {
    assert.throws(() => cairoNowParts(bad), /invalid date/, 'قيمة فاسدة صارت تاريخًا');
  }
  // قاعدة حقيقية: أمر عربي مجهول + مفتاح إعدادات بـCf يُجلب ويُشخَّص
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO settings (key, value) VALUES (?, '0')").run('showTable\u2061');
  const mkDb = (d) => ({ prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { results: d.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return d.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = d.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) });
  const settings = await getSettings({ DB: mkDb(db) });
  assert.ok((settings.settingsNearMatchKeys ?? []).includes('showTable') || settings.showTable === false,
    'مفتاح إعدادات بـU+2061 لم يُجلب ولا شُخّص');
  const sent = [];
  const fetch2 = async (url, init) => { const b = JSON.parse(init.body); sent.push(b);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: b.chat_id ?? 999 }, text: b.text } }), { headers: { 'content-type': 'application/json' } }); };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: mkDb(db) };
  await handleUpdate({ update_id: 56001, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/تسجيل' } }, envBot, fetch2);
  assert.match(sent.at(-1).text, /غير معروف وما اتنفذش/, 'أمر عربي سقط للقائمة بلا تنبيه');
  await handleUpdate({ update_id: 56002, message: { message_id: 2, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/123' } }, envBot, fetch2);
  assert.match(sent.at(-1).text, /غير معروف وما اتنفذش/, 'أمر رقمي سقط للقائمة بلا تنبيه');
  db.close();
});

test('حارس الخطة 06:26: يوم فاسد وترقيم حالة واكتمال مكرر وسر مستودع وإعدادات تنويع', async () => {
  const { computeStreaks, dayCompleteness, normalizeStatus } = await import('../../shared/streaks.js');
  for (const day of ['absent', ['absent'], 0, true, new Map([[1, 'absent']])])
    assert.throws(() => computeStreaks([{ id: 1, baseStreak: 10 }], { '2027-01-01': day }), /كائن عادي/, 'يوم فاسد ابتلع الغياب');
  assert.equal(normalizeStatus('غائب.'), 'absent'); assert.equal(normalizeStatus('حاضر!'), 'present');
  assert.equal(normalizeStatus('حاضر ✅'), 'present'); assert.equal(normalizeStatus('؟'), 'missing');
  assert.throws(() => dayCompleteness([{ id: 1 }, { id: '1' }], { 1: 'present' }), /duplicate/, 'اكتمال كاذب بهوية مكررة');
  const envGh = { BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://wewe00220033.github.io' };
  for (const s of ['github.com/wewe00220033/fajr-board', 'https://github.com/wewe00220033/fajr-board', 'wewe00220033/fajr-board'])
    assert.equal(isPublicSecret(envGh, s), true, 'سر يساوي رابط المستودع المشتق: ' + s);
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('showStreaks\u{E0100}', '0');
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run('\u{E0000}showTable', '0');
  const DB = { prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const settings = await getSettings({ DB });
  assert.equal(settings.showStreaks, false, 'مفتاح إخفاء بمحدد تنويع ابتُلع');
  assert.equal(settings.showTable, false, 'مفتاح إخفاء بوسم U+E0000 ابتُلع');
  db.close();
});

test('حارس الخطة 06:56: رد Telegram مشوّه غامض وصف D1 فارغ مسمّى وclaim-failed وغياب مركّب', async () => {
  const envTg = { BOT_TOKEN: '424242424:x' };
  for (const fetchFn of [
    async () => null,
    async () => ({}),
    async () => ({ ok: true, status: 200, json: () => { throw new Error('sync boom'); } }),
  ]) {
    await assert.rejects(() => tg(envTg, 'sendMessage', { chat_id: 1, text: 'hi' }, fetchFn),
      (e) => e.ambiguous === true, 'رد مشوّه بعد الإرسال صُنّف فشلًا مؤكدًا فتكرر الإرسال');
  }
  await assert.rejects(
    () => tg(envTg, 'sendMessage', { chat_id: 1, text: 'hi' },
      async () => new Response(JSON.stringify({ ok: false, error_code: 400, description: 'bad' }), { status: 400 })),
    (e) => e.ambiguous !== true && e.errorCode === 400, 'رفض صريح صار غامضًا');
  await assert.rejects(() => tg(envTg, 'sendMessage', { chat_id: 1n }, async () => { throw new Error('no'); }),
    (e) => e.ambiguous !== true, 'خطأ تسلسل قبل الإرسال صار غامضًا');
  // صف null داخل نتائج D1: رمي مسمّى بالسطح لا TypeError خام
  await assert.rejects(
    () => getSettings({ DB: { prepare: () => ({ bind() { return this; }, async all() { return { success: true, results: [null] }; } }) } }),
    /D1 read failed: settings/, 'صف null قتل السطح بلا تشخيص');
  // جسم ويبهوك أكبر من الحد: إسقاط 200 لا إعادة تسليم سامة
  const big = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret' },
    body: JSON.stringify({ update_id: 1, pad: 'x'.repeat(300 * 1024) }),
  }), { VIEW_TOKEN: 'view-secret', ADMIN_TOKEN: 'admin-secret', WEBHOOK_SECRET: 'hook-secret', BOT_TOKEN: '424242424:x', DB: fakeDb().DB });
  assert.equal(big.status, 200, 'جسم أكبر من الحد أعاد تسليم نفسه بـ413');
  // فشل حجز عابر (success:false) سبب صريح يحوّله الويبهوك 500
  const claimDb = { prepare: (sql) => ({ bind() { return this; },
    async all() { return { success: true, results: [] }; },
    async first() { return null; },
    async run() { return sql.includes('INSERT OR IGNORE INTO processed_updates')
      ? { success: false, meta: { changes: 0 } } : { success: true, meta: { changes: 1 } }; } }) };
  const claimRes = await handleUpdate(
    { update_id: 66001, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/menu' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: claimDb },
    async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }), { headers: { 'content-type': 'application/json' } }));
  assert.equal(claimRes.reason, 'claim-failed', 'فشل الحجز العابر بلا سبب صريح');
  // تعديل أمر + خطأ قراءة مستخدم + فشل الإشعار: لا ختم «تم»
  const editedRes = await handleUpdate(
    { update_id: 66002, edited_message: { message_id: 2, from: { id: 555 }, chat: { id: 555, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/menu' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
      DB: { prepare: () => { throw new Error('d1 down'); } } },
    async () => new Response(JSON.stringify({ ok: false, error_code: 400, description: 'bad' }), { status: 400 }));
  assert.equal(editedRes.reason, 'edited-reply-failed', 'فشل إشعار التعديل خُتم كأنه تم');
  // غياب مركّب «غائب ❌» يدخل تأكيد الكل حاضر كأي غياب
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { cairoNowParts } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  // قاعدة قديمة بلا CHECK الحالة: المركّب موجود فعلًا فيها (06:56)
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
    CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, role TEXT, can_edit INTEGER, can_view INTEGER, active INTEGER, display_name TEXT);
    CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, done INTEGER, seen_at TEXT, claim_token TEXT);
    INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1), (2, 'أحمد', 0, 2, 1);`);
  const date = cairoNowParts().date;
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES (?, 1, 'غائب ❌')").run(date);
  const wrapDb = (database, failSeed) => ({ prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async all() { if (failSeed && sql.includes('participants_seeded')) return { success: false, results: [] };
      return { success: true, results: database.prepare(sql).all(...args) }; },
    async first() { return database.prepare(sql).get(...args) ?? null; },
    async run() { const r = database.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
  }; } });
  const sent = [];
  const okFetch = async (url, init) => { sent.push(JSON.parse(init?.body ?? '{}'));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const allRes = await handleUpdate(
    { update_id: 66003, callback_query: { id: 'cb66003', from: { id: 999 }, data: `all:${date}`,
      message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: wrapDb(db, false) }, okFetch);
  assert.equal(allRes.reason, 'confirm-all', 'غياب مركّب بره تأكيد الكل حاضر فطريق مسدود');
  // readiness: فشل استعلام شاهد البذرة وحده أحمر
  const readyEnv = { VIEW_TOKEN: 'view-secret', ADMIN_TOKEN: 'admin-secret', WEBHOOK_SECRET: 'hook-secret',
    BOT_TOKEN: '424242424:x', OWNER_TELEGRAM_ID: '999', BOT_USERNAME: 'fajr_test_bot',
    BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', ALLOWED_ORIGIN: 'https://wewe00220033.github.io' };
  const db2 = new DatabaseSync(':memory:');
  db2.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const readyOk = await worker.fetch(new Request('https://x.test/'), { ...readyEnv, DB: wrapDb(db2, false) });
  assert.equal(readyOk.status, 200, 'readiness سليمة حمراء');
  const readyBad = await worker.fetch(new Request('https://x.test/'), { ...readyEnv, DB: wrapDb(db2, true) });
  db2.close();
  assert.equal(readyBad.status, 503, 'فشل شاهد البذرة أبقى readiness خضراء');
  db.close();
});

test('حارس الخطة 07:26: أصل قانوني ومركّب حالة وcallback بروتوتايب', async () => {
  const { allowedOrigin } = await import('../src/bot.js');
  const { normalizeStatus } = await import('../../shared/streaks.js');
  // تدريب 07:26: منفذ 0/نقطة بادئة/شرطة سفلية/مضيف بلا نقطة عدّوا صامتًا
  for (const bad of ['https://example.com:0', 'https://.example.com', 'https://exa_mple.com', 'https://intranet']) {
    assert.equal(allowedOrigin({ ALLOWED_ORIGIN: bad }), null, `أصل ميت مقبول: ${bad}`);
  }
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://wewe00220033.github.io' }), 'https://wewe00220033.github.io');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://localhost:8787' }), 'http://localhost:8787');
  // مراجعة 07:26: مركّب كلمة+رمز بكل الإملاءات، والمتعارض مجهول لا قلب صامت
  assert.equal(normalizeStatus('غايب ❌'), 'absent');
  assert.equal(normalizeStatus('حضور ✅'), 'present');
  assert.equal(normalizeStatus('حاضر✅'), 'present');
  assert.equal(normalizeStatus('✅ حاضر'), 'present');
  assert.equal(normalizeStatus('حاضر ❌'), null);
  assert.equal(normalizeStatus('غائب ✅'), null);
  const botSrc = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'));
  // القوائم مولّدة من الكلمات/الرموز (تدريب 07:56): مدخلات التوليد
  // مثبّتة هنا والسلوك على SQLite حقيقي في اختبار 07:56.
  for (const item of ["'حضور'", "'غايبة'", "'✅'", "'❌'", "'✗'", 'aliasSql(']) {
    assert.ok(botSrc.includes(item), `مدخل توليد قوائم SQL ناقص: ${item}`);
  }
  // تدريب 07:26: أسماء Object.prototype تصنيفها زر غير معروف لا طلب فاسد
  const fake = fakeDb();
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  for (const data of ['constructor:x', 'toString', '__proto__:x', 'hasOwnProperty']) {
    const res = await handleUpdate(
      { callback_query: { id: 'cb-proto', from: { id: 999 }, data, message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    assert.equal(res.reason, 'unknown-callback', `تصنيف بروتوتايب غلط: ${data}`);
  }
});

test('حارس الخطة 07:56: نتيجة sendMessage بلا نص غامضة لا توصيل مؤكد', async () => {
  // تدريب 07:56 منفذ: هوية سليمة وcaption مختلف وبلا text قُبلت
  // توصيلًا واستهلكت حجز التذكير؛ الحقل الغائب يمرّ كل المقارنات.
  const fetchFn = async () => new Response(JSON.stringify({
    ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 7, caption: 'غيره', chat: { id: 999 } },
  }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'سلام', undefined, fetchFn),
    (err) => err.ambiguous === true, 'نتيجة بلا نص عدّت توصيلًا');
});

test('حارس الخطة 07:56: غائبة ✗ تصمد وreadiness ترفض فهرسًا فريدًا زائدًا', async () => {
  // تدريب 07:56 منفذ بمحرك حقيقي: قائمة SQL اليدوية فاتتها «غائبة ✗»
  // فقلبها preserveAbsent حاضرًا، وفهرس UNIQUE زائد أبقى readiness
  // خضراء والكتابة الثانية بنفس الحالة ميتة.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const mkDb = (extra = '') => {
    const db = new DatabaseSync(':memory:');
    db.exec(schema); db.exec('ALTER TABLE records RENAME TO records_chk'); db.exec('CREATE TABLE records (date TEXT NOT NULL, participant_id INTEGER NOT NULL, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id))'); db.exec('DROP TABLE records_chk'); if (extra) db.exec(extra); // قاعدة قديمة بلا CHECK على الحالة (فرضية التدريب)
    const wrap = (sql) => ({
      bind(...args) { this.args = args; return this; },
      async all() { return { success: true, results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; },
    });
    return { db, DB: { prepare: wrap } };
  };
  const { db, DB } = mkDb();
  db.prepare("INSERT INTO participants (id, name, base_streak, sort, active) VALUES (99, 'أ', 0, 99, 1)").run();
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2027-01-01', 99, 'غائبة ✗')").run();
  const outcome = await recordStatus({ DB }, { date: '2027-01-01', participantId: 99, status: 'present', updatedBy: 'test', preserveAbsent: true });
  assert.equal(outcome, 'skipped-absent', 'غائبة ✗ انقلبت حاضرًا صامتًا');
  assert.equal(db.prepare('SELECT status FROM records').get().status, 'غائبة ✗');
  const readyEnv = (DB2) => ({ ...env, BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: DB2 });
  const bad = mkDb('CREATE UNIQUE INDEX ux_status ON records(status)');
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv(bad.DB))).status, 503, 'فهرس فريد زائد وreadiness خضراء');
  const trig = mkDb("CREATE TRIGGER trg AFTER INSERT ON records BEGIN SELECT 1; END");
  assert.equal((await worker.fetch(new Request('https://x.test/'), readyEnv(trig.DB))).status, 503, 'trigger زائد وreadiness خضراء');
});

test('حارس الخطة 08:26: نتيجة sendMessage بلا from/date غامضة وسر طويل لا يعلّق الجلب', async () => {
  const mkFetch = (result) => async () => new Response(JSON.stringify({ ok: true, result }),
    { headers: { 'content-type': 'application/json' } });
  const base = { message_id: 7, chat: { id: 555 }, text: 'سلام' };
  for (const bad of [base, { ...base, from: { id: 424242424, is_bot: true } },
    { ...base, date: Math.floor(Date.now() / 1000) }]) {
    await assert.rejects(() => sendMessage({ BOT_TOKEN: '424242424:x' }, 555, 'سلام', undefined, mkFetch(bad)),
      (err) => err.ambiguous === true, 'نتيجة ناقصة الهوية اتحسبت توصيلًا مؤكدًا');
  }
  const { containsJoinedSecret } = await import('../src/bot.js');
  const longSecret = 'a'.repeat(16384);
  const t0 = Date.now();
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: longSecret }, ['x'.repeat(300)]), false);
  assert.ok(Date.now() - t0 < 1000, 'فحص السر المقسوم تربيعي بلا سقف قطعة');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: 'abcdefghijkl' }, ['abcdef', 'ghijkl']), true,
    'سقف القطعة كسر كشف السر المقسوم الحقيقي');
});

test('حارس الخطة 08:56: غياب ببياض مزدوج محفوظ وتعديل بهوية فقط له بديل', async () => {
  // تدريب 08:56: «غير  حاضر» تُعرض غائبًا لكن SQL لم يطوِ البياض
  // الداخلي فقلبها preserveAbsent حاضرًا؛ ونتيجة editMessageText
  // بهوية فقط بلا text/from/reply_markup اتحسبت تعديلًا ناجحًا.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA ignore_check_constraints = ON'); // قاعدة قديمة قبل CHECK: حالة عربية يدوية
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-28', 1, 'غير  حاضر'), ('2026-12-28', 2, 'مش\tحاضر'), ('2026-12-28', 3, 'محضرش')").run();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  for (const pid of [1, 2, 3]) {
    const out = await recordStatus(envBot, { date: '2026-12-28', participantId: pid, status: 'present', updatedBy: 'test', preserveAbsent: true });
    assert.notEqual(out, true, `غياب مشارك ${pid} انقلب حاضرًا بلا تأكيد`);
  }
  assert.deepEqual(db.prepare("SELECT status FROM records WHERE date = '2026-12-28' ORDER BY participant_id").all().map((r) => r.status),
    ['غير  حاضر', 'مش\tحاضر', 'محضرش'], 'حالة غياب اتكتبت فوقها');
  const calls = [];
  const fetchFn = async (url, init) => { const method = String(url).split('/').pop(); calls.push(method);
    const body = JSON.parse(init.body);
    const result = method === 'editMessageText' ? { message_id: 7, chat: { id: 999 } }
      : method === 'sendMessage' ? { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 9, text: body.text, chat: { id: body.chat_id }, ...(body.reply_markup ? { reply_markup: body.reply_markup } : {}) }
      : true;
    return new Response(JSON.stringify({ ok: true, result }), { headers: { 'content-type': 'application/json' } }); };
  const res = await handleUpdate({ callback_query: { id: 'cb856', from: { id: 999 }, data: 'menu',
    message: { message_id: 7, chat: { id: 999, type: 'private' } } } }, envBot, fetchFn);
  assert.equal(res.handled, true);
  assert.ok(calls.includes('sendMessage'), 'تعديل بهوية فقط اتحسب نجاحًا بلا بديل');
  db.close();
});

test('حارس الخطة 09:56: رمز ملزوق قبل الكلمة وبياض طويل وتوائم وsurrogate', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO participants (id, name, active) VALUES (11, 'أحمد', 1), (12, 'سليم', 1)").run();
  db.exec('DROP TABLE records; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id))'); // جدول قديم بلا CHECK حالة
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-29', 11, '❌غائب')").run();
  db.prepare('INSERT INTO records (date, participant_id, status) VALUES (?, 12, ?)').run('2026-12-29', 'غير' + ' '.repeat(300) + 'حاضر');
  const DB = { prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  // مراجعة 09:56: ❌غائب وبياض >256 كانا يفلتان من قوائم SQL فينقلبان حاضرًا
  assert.equal(await recordStatus({ DB }, { date: '2026-12-29', participantId: 11, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'رمز ملزوق قبل الكلمة انقلب حاضرًا');
  assert.equal(await recordStatus({ DB }, { date: '2026-12-29', participantId: 12, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'غياب ببياض طويل انقلب حاضرًا');
  db.close();
  // تدريب 09:56: توائم ڪ/ے/ۀ/ⲁ بلا مميّز
  const labels = displayLabels([
    { id: 1, name: 'كارما' }, { id: 2, name: '\u06AAارما' },
    { id: 3, name: 'هدى' }, { id: 4, name: 'هد\u06D2' },
    { id: 5, name: 'فاطمة' }, { id: 6, name: 'فاطم\u06C0' },
    { id: 7, name: 'Karma' }, { id: 8, name: 'K\u2C81rma' },
  ]);
  for (const [id, label] of labels) assert.match(label, new RegExp(`\\(#${id}\\)$`), `توأم 09:56 بلا مميّز: ${label}`);
  // تدريب 09:56: surrogate وحيد مرّ بلا قص فيرفضه Telegram
  const out = fitTelegramText(['عنوان\uD800'], ['بند\uDC00'], ['ذيل']);
  assert.doesNotMatch(out, /[\uD800-\uDFFF]/, 'surrogate وحيد في مخرج fitTelegramText');
});

test('حارس الخطة 09:56: افتراضيات readiness دلالية لا حرفية', async () => {
  const tables = [['participants',['id','name','base_streak','sort','active']],['records',['date','participant_id','status','updated_by','updated_at']],['telegram_users',['telegram_id','display_name','role','can_view','can_edit','active']],['settings',['key','value']],['reminder_log',['date','slot','sent_at']],['processed_updates',['update_id','seen_at','claim_token','done']]];
  const dflts = { 'participants.base_streak': '(0)', 'participants.sort': '+0', 'participants.active': "'1'", 'processed_updates.done': '((0))', 'telegram_users.display_name': "''", 'telegram_users.role': "'viewer'", 'telegram_users.can_view': '1', 'telegram_users.can_edit': '0', 'telegram_users.active': '1', 'settings.value': "''", 'processed_updates.seen_at': "datetime('now')", 'records.updated_at': "datetime('now')", 'reminder_log.sent_at': "datetime('now')" };
  const mkDb = (extra) => ({ prepare: (sql) => ({ bind() { return this; },
    all: async () => ({ success: true, results: sql.includes('pragma_table_info')
      ? [...tables.flatMap(([t, cs]) => cs.map((name) => ({ t, name, type: ['id','base_streak','sort','active','participant_id','telegram_id','can_view','can_edit','update_id','done'].includes(name) ? 'INTEGER' : 'TEXT', pk: ['participants.id','records.date','records.participant_id','telegram_users.telegram_id','settings.key','reminder_log.date','reminder_log.slot','processed_updates.update_id'].includes(t + '.' + name) ? 1 : 0, notnull: ['records.updated_by', 'processed_updates.claim_token'].includes(t + '.' + name) ? 0 : 1, dflt_value: dflts[t + '.' + name] ?? null }))), ...(extra ? [extra] : [])]
      : sql.includes('COUNT(*)') ? [{ p: 3, s: 1 }]
      : sql.includes('pragma_index_list') ? []
      : tables.map(([name]) => ({ name })) }),
    first: async () => null, run: async () => ({ success: true }) }) });
  const base = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-0956', ADMIN_TOKEN: 'a-0956', BOT_TOKEN: '424242424:b0956', WEBHOOK_SECRET: 'w-0956' };
  // (0)/+0/'1'/((0)) صيغ سليمة دلاليًا: أحمر كاذب قبل الإصلاح
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...base, DB: mkDb(null) })).status, 200, 'readiness حمراء فوق افتراضيات سليمة الصيغة');
  // عمود زائد NOT NULL DEFAULT NULL يكسر أول إدراج: أخضر كاذب قبل الإصلاح
  const blocking = { t: 'records', name: 'extra_col', type: 'TEXT', pk: 0, notnull: 1, dflt_value: 'NULL' };
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...base, DB: mkDb(blocking) })).status, 503, 'readiness خضراء فوق عمود زائد DEFAULT NULL مانع');
});

test('حارس الخطة 10:26: رمز مضاعف ومقوّس CAS وتوائم أرمينية/همزة وprotect_content وCHECK readiness', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER DEFAULT 0, sort INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT DEFAULT '');
    INSERT INTO participants (id, name, sort, active) VALUES (1, 'سليم', 1, 1);`);
  const wrap = (d) => ({ prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: d.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return d.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = d.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) });
  const DB = wrap(db);
  // خلية رمز مضاعف/مقوّس/نفي ملزوق: CAS بالحالة المعروضة يكتب لا يقفل
  for (const stored of ['❌❌', '##', '(غائب)', 'غيرحاضر', '❎']) {
    db.prepare('INSERT OR REPLACE INTO records (date, participant_id, status) VALUES (?, 1, ?)').run('2026-12-28', stored);
    assert.equal(await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: 'absent' }),
      true, `خلية ${stored} عالقة أمام CAS`);
  }
  for (const stored of ['✅✅', '☑', '«حاضر»']) {
    db.prepare('INSERT OR REPLACE INTO records (date, participant_id, status) VALUES (?, 1, ?)').run('2026-12-28', stored);
    assert.equal(await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: 'absent', updatedBy: 'test', expected: 'present' }),
      true, `خلية ${stored} عالقة أمام CAS`);
  }
  db.close();
  // توائم أرمينية وهمزة علوية/مموّجة تأخذ مميّزًا
  const labels = displayLabels([
    { id: 1, name: 'John' }, { id: 2, name: 'J\u0585hn' },
    { id: 3, name: 'Anna' }, { id: 4, name: 'A\u0578\u0578a' },
    { id: 5, name: 'Sara' }, { id: 6, name: 'S\u0561r\u0561' },
    { id: 7, name: 'Eman' }, { id: 8, name: '\u0565man' },
    { id: 9, name: 'Hany' }, { id: 10, name: '\u0570any' },
    { id: 11, name: 'آدم' }, { id: 12, name: '\u0672دم' },
    { id: 13, name: 'إسلام' }, { id: 14, name: '\u0673سلام' },
    { id: 15, name: 'سائل' }, { id: 16, name: 'سا\u0677ل' },
    { id: 17, name: 'علي' }, { id: 18, name: 'عل\u06D3' },
  ]);
  for (const [id, label] of labels) assert.match(label, new RegExp(`\\(#${id}\\)$`), `توأم 10:26 بلا مميّز: ${label}`);
  // protect_content لرسالة زر القدرة فقط
  const bodies = [];
  const cap = async (url, init) => { const body = JSON.parse(init.body); bodies.push(body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: bodies.length, text: body.text, chat: { id: 999 }, reply_markup: body.reply_markup } }),
      { headers: { 'content-type': 'application/json' } }); };
  const adminMarkup = { inline_keyboard: [[{ text: 'لوحة المشرف', url: 'https://example.test/fajr-board/#admin=tok' }]] };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'قائمة', adminMarkup, cap);
  assert.equal(bodies[0].protect_content, true, 'رسالة زر التوكن قابلة لإعادة التوجيه');
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'تذكير', undefined, cap);
  assert.equal(bodies[1].protect_content, undefined, 'رسالة عادية حُميت فانكسرت مشاركتها');
  // readiness فوق CHECK أضيق من استعادة: أحمر، والسليم أخضر
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const mkEnv = (mutate) => {
    const d = new DatabaseSync(':memory:');
    d.exec(schema);
    if (mutate) mutate(d);
    return { d, env: { DB: wrap(d), BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1026', ADMIN_TOKEN: 'a-1026', BOT_TOKEN: '424242424:b1026', WEBHOOK_SECRET: 'w-1026' } };
  };
  const good = mkEnv(null);
  assert.equal((await worker.fetch(new Request('https://x.test/'), good.env)).status, 200, 'readiness سليمة مرفوضة بعد جرد CHECK');
  good.d.close();
  const narrow = mkEnv((d) => {
    d.exec(`CREATE TABLE tu2 (telegram_id INTEGER PRIMARY KEY CHECK (telegram_id > 0), display_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'admin', 'viewer')), can_view INTEGER NOT NULL DEFAULT 1 CHECK (can_view IN (0, 1)), can_edit INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0, 1)), active INTEGER NOT NULL DEFAULT 1 CHECK (active = 1));
      DROP TABLE telegram_users; ALTER TABLE tu2 RENAME TO telegram_users;`);
  });
  assert.equal((await worker.fetch(new Request('https://x.test/'), narrow.env)).status, 503, 'readiness خضراء فوق CHECK active=1 مانع للتعطيل');
  narrow.d.close();
});

test('حارس الخطة 10:56: مركّب رمز ثانٍ وCOLLATE/FK/AUTOINCREMENT وCHECK مكافئ في readiness', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const wrap = (d) => ({ prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: d.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return d.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = d.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) });
  const mk = (mutate) => {
    const d = new DatabaseSync(':memory:');
    d.exec(schema);
    if (mutate) mutate(d);
    return { d, DB: wrap(d), env: { DB: wrap(d), BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1056', ADMIN_TOKEN: 'a-1056', BOT_TOKEN: '424242424:b1056', WEBHOOK_SECRET: 'w-1056' } };
  };
  // غياب برمز ثانٍ («غائب ❌❌»/«❌ غائب ❌») كان ينقلب حاضرًا في سباق
  // preserveAbsent ويعلق CAS رغم عرضه غائبًا (تدريب+مراجعة 10:56)
  const main = mk(null);
  // قاعدة قديمة بلا CHECK الحالة: المركّب موجود فعلًا فيها
  main.d.exec(`CREATE TABLE records_old (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    DROP TABLE records; ALTER TABLE records_old RENAME TO records;`);
  for (const stored of ['غائب ❌❌', '❌ غائب ❌', 'غائب ❌ ✗']) {
    main.d.prepare('INSERT OR REPLACE INTO records (date, participant_id, status) VALUES (?, 1, ?)').run('2026-12-28', stored);
    assert.equal(await recordStatus({ DB: main.DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', preserveAbsent: true }),
      'skipped-absent', `غياب ${stored} انقلب حاضرًا`);
    assert.equal(await recordStatus({ DB: main.DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: 'absent' }),
      true, `خلية ${stored} عالقة أمام CAS`);
  }
  for (const stored of ['حاضر ✅✅', '✅ حاضر ✅']) {
    main.d.prepare('INSERT OR REPLACE INTO records (date, participant_id, status) VALUES (?, 1, ?)').run('2026-12-28', stored);
    assert.equal(await recordStatus({ DB: main.DB }, { date: '2026-12-28', participantId: 1, status: 'absent', updatedBy: 'test', expected: 'present' }),
      true, `خلية ${stored} عالقة أمام CAS`);
  }
  main.d.close();
  const clean = mk(null);
  assert.equal((await worker.fetch(new Request('https://x.test/'), clean.env)).status, 200, 'readiness سليمة مرفوضة');
  clean.d.close();
  // COLLATE NOCASE على مفتاح الإعدادات: دهس صامت فوق جاهزية خضراء
  const collate = mk((d) => d.exec(`CREATE TABLE settings2 (key TEXT PRIMARY KEY COLLATE NOCASE, value TEXT NOT NULL DEFAULT '');
    INSERT INTO settings2 SELECT * FROM settings; DROP TABLE settings; ALTER TABLE settings2 RENAME TO settings;`));
  assert.equal((await worker.fetch(new Request('https://x.test/'), collate.env)).status, 503, 'readiness خضراء فوق COLLATE NOCASE');
  collate.d.close();
  // غياب FK/AUTOINCREMENT من استعادة: يتامى وإعادة استعمال معرّف
  const noFk = mk((d) => d.exec(`CREATE TABLE records2 (date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date), participant_id INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('present', 'absent')), updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (date, participant_id));
    DROP TABLE records; ALTER TABLE records2 RENAME TO records;`));
  assert.equal((await worker.fetch(new Request('https://x.test/'), noFk.env)).status, 503, 'readiness خضراء بلا FK');
  noFk.d.close();
  // CHECK مكافئ دلاليًا (اقتباس/ترتيب IN/مقارنة معكوسة) لا أحمر كاذب
  const equiv = mk((d) => d.exec(`CREATE TABLE participants2 (id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (("id" > 0)), name TEXT NOT NULL, base_streak INTEGER NOT NULL DEFAULT 0 CHECK (0 <= base_streak), sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (1, 0)));
    INSERT INTO participants2 SELECT * FROM participants; DROP TABLE participants; ALTER TABLE participants2 RENAME TO participants;`));
  assert.equal((await worker.fetch(new Request('https://x.test/'), equiv.env)).status, 200, 'readiness حمراء كاذبة أمام CHECK مكافئ');
  equiv.d.close();
});

test('حارس الخطة 11:26: زر ugen صفر بعد حذف الصف وFK CASCADE وseen_at وسر عام مكافئ', async () => {
  // تدريب 11:26: حذف صف ugen أحيا زر ترقية صفر فوق قرارات أحدث،
  // وON DELETE CASCADE مرّ فوق readiness خضراء ومسح تاريخ مشارك.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  const mk = (mutate) => {
    const db = new DatabaseSync(':memory:');
    db.exec(schema);
    if (mutate) mutate(db);
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    return { db, DB };
  };
  const envOf = (DB) => ({ BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1126', ADMIN_TOKEN: 'a-1126', BOT_TOKEN: '424242424:b1126', WEBHOOK_SECRET: 'w-1126', DB });
  assert.equal((await worker.fetch(new Request('https://x.test/'), envOf(mk(null).DB))).status, 200, 'readiness حمراء فوق مخطط سليم');
  const cascade = mk((db) => {
    db.exec("ALTER TABLE records RENAME TO records_old; CREATE TABLE records (date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date), participant_id INTEGER NOT NULL REFERENCES participants (id) ON DELETE CASCADE, status TEXT NOT NULL CHECK (status IN ('present', 'absent')), updated_by TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (date, participant_id)); DROP TABLE records_old;");
  });
  assert.equal((await worker.fetch(new Request('https://x.test/'), envOf(cascade.DB))).status, 503, 'ON DELETE CASCADE فوق readiness خضراء');
  const noSeen = mk((db) => {
    db.exec("ALTER TABLE processed_updates RENAME TO pu_old; CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, claim_token TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))); DROP TABLE pu_old;");
  });
  assert.equal((await worker.fetch(new Request('https://x.test/'), envOf(noSeen.DB))).status, 503, 'seen_at بلا NOT NULL/افتراضي فوق readiness خضراء');
  // زر صفر بلا صف ugen: قديم لا أول استعمال
  const { db, DB } = mk(null);
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (555, 'مشاهد', 'viewer', 1, 0, 1)").run();
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const press = (data) => handleUpdate({ callback_query: { id: 'cb-' + data, from: { id: 999 }, data, message: { message_id: 5, chat: { id: 999, type: 'private' } } } }, { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, fetchFn);
  const stale = await press('urole:555:admin:0');
  assert.equal(stale.reason, 'stale-user-button', 'زر ugen صفر بلا صف نُفّذ');
  assert.equal(db.prepare('SELECT role FROM telegram_users WHERE telegram_id = 555').get().role, 'viewer', 'زر صفر رقّى مشاهدًا');
  assert.ok(Number(db.prepare("SELECT value FROM settings WHERE key = 'ugen:555'").get()?.value) > 1, 'شاشة المستخدم لم تبذر جيلًا زمنيًا');
  db.close();
  // مراجعة 11:26: صيغ سر عام مكافئة أفلتت
  const pubEnv = { OWNER_TELEGRAM_ID: '123456789', BOT_USERNAME: 'fajr_board_bot', BOARD_URL: 'https://xn--mgbh0fb.com/board' };
  for (const form of ['telegram.dog/fajr_board_bot', '123 456 789', 'مثال.com']) {
    assert.equal(isPublicSecret(pubEnv, form), true, `صيغة عامة أفلتت: ${form}`);
  }
});

test('حارس الخطة 11:56: عطل D1 جزئي في الكل حاضر ومسارات مستعارة وزر inline وupdate_id صفر', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT OR IGNORE INTO participants (id, name, base_streak, sort, active) VALUES (1, 'سليم', 0, 1, 1), (2, 'أحمد', 0, 2, 1), (3, 'كارما', 0, 3, 1)").run(); // البذرة فيها الثلاثة أصلًا
  // تدريب 11:56: قراءة ما قبل الكتابة للمشارك 2 ترمي بعد كتابة 1 —
  // كان الاستثناء يلغي التصنيف كله والمشارك 3 لا يُجرَّب أصلًا.
  let thrown = false;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() {
      if (!thrown && sql.startsWith('SELECT status FROM records') && this.args?.[1] === 2) {
        thrown = true; throw new Error('D1 transient read failure (mock)');
      }
      return db.prepare(sql).get(...(this.args ?? [])) ?? null;
    },
    async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const envBot = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const all = await recordAllPresent(envBot, '2026-12-30', 'telegram:999');
  assert.equal(all.recorded, 2, 'عطل قراءة جزئي ألغى تسجيل الباقين');
  assert.deepEqual(all.failed.map((f) => [f.id, f.reason]), [[2, 'write-failed']], 'المشارك المعطّل غير مصنّف');
  assert.equal(db.prepare("SELECT status FROM records WHERE date = '2026-12-30' AND participant_id = 3").get().status, 'present', 'المشارك 3 لم يُجرَّب بعد عطل 2');
  // تدريب 11:56: أسماء مستعارة صامتة لمسارات الكتابة عبر تطبيع URL
  const envApi = { VIEW_TOKEN: 'v-1156', ADMIN_TOKEN: 'a-1156', BOT_TOKEN: '424242424:b1156', WEBHOOK_SECRET: 'w-1156', OWNER_TELEGRAM_ID: '999', ALLOWED_ORIGIN: 'https://example.test', DB };
  const rawReq = (method, url) => ({ method, url, headers: new Headers() });
  for (const [method, url] of [['POST', 'https://x.test/api\\record'], ['GET', 'https://x.test/api/./board'], ['GET', 'https://x.test/api/%2e/board'], ['POST', 'https://x.test/telegram/../telegram/webhook']]) {
    const res = await worker.fetch(rawReq(method, url), envApi);
    assert.equal(res.status, 404, `مسار مستعار عدّى: ${url}`);
  }
  // تدريب 11:56: زر inline بلا رسالة — إجابة فارغة وسبب مسمّى وبلا كتابة
  const sent = [];
  const fetchFn = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: true }), { headers: { 'content-type': 'application/json' } }); };
  const inline = await handleUpdate(
    { update_id: 7001, callback_query: { id: 'cb-inline', from: { id: 999 }, inline_message_id: 'im-1', data: 'set:2026-12-30:1:present' } },
    envBot, fetchFn);
  assert.equal(inline.reason, 'callback-no-message', 'زر inline بلا رسالة بسبب مضلل');
  assert.equal(sent.length, 1, 'زر inline بلا إجابة توقف مؤشر التحميل');
  assert.ok(sent[0].url.includes('answerCallbackQuery'), 'إجابة الزر ليست answerCallbackQuery');
  // طفرة M3 11:56 تسربت: update_id صفر حدّي بلا اختبار
  const zero = await handleUpdate(
    { update_id: 0, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/start' } },
    envBot, fetchFn);
  assert.equal(zero.reason, 'bad-update-id', 'update_id صفر اتنفذ واتحجز');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = 0').get().n, 0, 'صف حجز لصفر');
  db.close();
});

test('حارس الخطة 12:26: FK خارج records وكل المشاركين معطلين وSQL رمز مضاعف', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const mk = (mutate) => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
    if (mutate) mutate(db);
    const DB = { prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
      async all() { return { success: true, results: db.prepare(sql).all(...(this.a ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    return { db, DB };
  };
  const base = { BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1226', ADMIN_TOKEN: 'a-1226', BOT_TOKEN: '424242424:b1226', WEBHOOK_SECRET: 'w-1226' };
  const good = mk(null);
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...base, DB: good.DB })).status, 200, 'readiness سليمة حمراء');
  // خلية غائب برمز مضاعف غير إيموجي محمية في SQL كـJS (مراجعة 12:26)
  good.db.exec("DROP TABLE records; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id)); INSERT INTO records VALUES ('2026-12-29', 1, 'غائب ✗✗', 'x', 'now'), ('2026-12-29', 2, 'غائب غائب', 'x', 'now');");
  assert.equal(await recordStatus({ DB: good.DB }, { date: '2026-12-29', participantId: 1, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'غائب ✗✗ انقلب حاضرًا في SQL');
  assert.equal(await recordStatus({ DB: good.DB }, { date: '2026-12-29', participantId: 2, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'غائب غائب انقلب حاضرًا في SQL');
  good.db.close();
  const fk = mk((db) => db.exec('DROP TABLE telegram_users; CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY CHECK (telegram_id > 0) REFERENCES participants(id) ON DELETE CASCADE, display_name TEXT NOT NULL DEFAULT \'\', role TEXT NOT NULL DEFAULT \'viewer\' CHECK (role IN (\'owner\',\'admin\',\'viewer\')), can_view INTEGER NOT NULL DEFAULT 1 CHECK (can_view IN (0,1)), can_edit INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0,1)), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)));'));
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...base, DB: fk.DB })).status, 503, 'FK cascade خارج records أخضر');
  fk.db.close();
  const off = mk((db) => db.exec('UPDATE participants SET active = 0;'));
  assert.equal((await worker.fetch(new Request('https://x.test/'), { ...base, DB: off.DB })).status, 503, 'كل المشاركين معطلين بصحة خضراء');
  off.db.close();
});

test('حارس الخطة 12:56: رموز حالة مختلطة كـSQL والثلاثي مجهول وحشوة الاسم توأم', async () => {
  const { normalizeStatus } = await import('../../shared/streaks.js');
  assert.equal(normalizeStatus('✓ حاضر ✅'), 'present', 'مختلط الترتيب سقط بينما SQL يعرفه');
  assert.equal(normalizeStatus('# غائب ❌'), 'absent', 'مختلط الترتيب سقط بينما SQL يعرفه');
  assert.equal(normalizeStatus('✗ غائب ❌'), 'absent');
  assert.equal(normalizeStatus('❌❌❌'), null, 'ثلاثي الرمز قُبل هنا ولا تعرفه SQL');
  assert.equal(normalizeStatus('حاضر ✅ ✅ ✅'), null, 'ثلاثة رموز مع كلمة قُبلت هنا فقط');
  assert.equal(normalizeStatus('حاضر ❌'), null, 'المتعارض لازم يفضل مجهولًا');
  for (const filler of ['\u3164', '\u2800', '\uFFA0', '\u115F', '\u1160', '\uFFFC']) {
    assert.equal(nameKeyOf('أحمد' + filler), nameKeyOf('أحمد'), `حشوة ${filler.codePointAt(0).toString(16)} هربت من مميّز التوأم`);
  }
});

test('حارس الخطة 13:26: t.me/@ وwww.github عامة وموجود وكاش readiness وسقف سر مجمّع', async () => {
  const { normalizeStatus } = await import('../../shared/streaks.js');
  assert.equal(normalizeStatus('موجود'), 'present');
  assert.equal(normalizeStatus('موجودة'), 'present');
  assert.equal(normalizeStatus('مش موجود'), 'absent');
  assert.equal(normalizeStatus('مش موجودة'), 'absent');
  const pubEnv = { BOT_USERNAME: 'fajr_board_bot', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  assert.equal(isPublicSecret(pubEnv, 'https://t.me/@fajr_board_bot'), true, 't.me/@name عدّى كسر');
  assert.equal(isPublicSecret(pubEnv, 't.me/@fajr_board_bot'), true);
  assert.equal(isPublicSecret(pubEnv, 'https://www.github.com/wewe00220033/fajr-board'), true, 'www.github عدّى كسر');
  assert.equal(isPublicSecret(pubEnv, 'x9-random-secret-value'), false);
  let prepares = 0;
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  rawDb.prepare("INSERT INTO participants (name, base_streak, sort, active) VALUES ('سليم', 0, 1, 1)").run();
  rawDb.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('participants_seeded', '1')").run();
  const db = { prepare: (sql) => { prepares += 1; const stmt = rawDb.prepare(sql); return { bind: (...a) => ({ all: async () => ({ success: true, results: stmt.all(...a) }), first: async () => stmt.get(...a) ?? null, run: async () => ({ success: true }) }), all: async () => ({ success: true, results: stmt.all() }), first: async () => stmt.get() ?? null, run: async () => ({ success: true }) }; } };
  const good = { DB: db, BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test', BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '999', VIEW_TOKEN: 'v-1326', ADMIN_TOKEN: 'a-1326', BOT_TOKEN: '424242424:b1326', WEBHOOK_SECRET: 'w-1326' };
  assert.equal((await worker.fetch(new Request('https://x.test/'), good)).status, 200);
  const afterFirst = prepares;
  assert.ok(afterFirst > 0, 'readiness لم تفحص D1 أصلًا');
  assert.equal((await worker.fetch(new Request('https://x.test/'), good)).status, 200);
  assert.equal(prepares, afterFirst, 'readiness الثانية لمست D1 رغم الكاش');
  rawDb.close();
  const { containsJoinedSecret } = await import('../src/bot.js');
  const longSecret = 'ab'.repeat(32000);
  const t0 = Date.now();
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: longSecret }, ['اسم عادي']), false);
  assert.ok(Date.now() - t0 < 1000, 'سر عبثي الطول بطّأ فحص الحجب');
});

test('حارس الخطة 13:56: مضيف DNS غير قانوني الطول يُرفض فشلًا مغلقًا', () => {
  const label63 = 'a'.repeat(63); const label64 = 'a'.repeat(64);
  assert.ok(allowedOrigin({ ALLOWED_ORIGIN: `https://${label63}.example.com` }), 'label 63 القانوني رُفض');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: `https://${label64}.example.com` }), null, 'label 64 عدّى');
  const host253 = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
  assert.equal(host253.length, 253);
  assert.ok(allowedOrigin({ ALLOWED_ORIGIN: `https://${host253}` }), 'مضيف 253 القانوني رُفض');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: `https://${host253}x` }), null, 'مضيف 254 عدّى');
});

test('حارس الخطة 14:26: خام الأصل لا يغيّر الهوية والحقبة مرفوضة والجمع معروف', async () => {
  const { allowedOrigin, safeBoardUrl, cairoNowParts, isValidDateString, displayLabels } = await import('../src/bot.js');
  const { normalizeStatus } = await import('../../shared/streaks.js');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://exam\tple.com' }), null, 'Tab داخل المضيف غيّر هويته صامتًا');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://%65xample.com' }), null, '% في المضيف فكّ صامتًا');
  assert.equal(safeBoardUrl({ BOARD_URL: 'https://example.com/x/../fajr-board/', ALLOWED_ORIGIN: 'https://example.com' }), null, 'dot-segment طوى المسار صامتًا');
  assert.ok(safeBoardUrl({ BOARD_URL: 'https://example.com/fajr-board/', ALLOWED_ORIGIN: 'https://example.com' }), 'رابط سليم مرفوض');
  const bc = new Date(0); bc.setUTCFullYear(0, 5, 15);
  assert.throws(() => cairoNowParts(bc), /cairo year out of range/, '1BC خرجت 0001 شرعية');
  assert.equal(isValidDateString('0000-02-29'), false, 'سنة 0000 مقبولة على سطح ومرفوضة على آخر');
  assert.equal(normalizeStatus('غائبون'), 'absent'); assert.equal(normalizeStatus('حاضرون'), 'present');
  assert.equal(normalizeStatus('مش موجودين'), 'absent'); assert.equal(normalizeStatus('غابوا'), 'absent');
  const labels = displayLabels([{ id: 1, name: 'Ahmed' }, { id: 2, name: '\u13AAhmed' }, { id: 3, name: 'سلام' }, { id: 4, name: '\uFEB3\uFEFC\uFEE1' }]);
  assert.match(labels.get('1'), /\(#1\)/); assert.match(labels.get('2'), /\(#2\)/);
  assert.match(labels.get('3'), /\(#3\)/); assert.match(labels.get('4'), /\(#4\)/);
});

test('حارس الخطة 14:56: صيغ سر عام مكافئة وترميزات حجب ودعوة مالك صامتة', async () => {
  const envP = { BOT_USERNAME: 'fajr_board_bot', OWNER_TELEGRAM_ID: '123456789',
    DATABASE_ID: '123e4567-e89b-12d3-a456-426614174000', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  for (const sec of ['www.t.me/fajr_board_bot', 'https://www.t.me/fajr_board_bot', '123_456_789',
    '0b111010110111100110100010101', '123٬456٬789', 'urn:uuid:123e4567-e89b-12d3-a456-426614174000',
    'github.com/wewe00220033/fajr-board.git', 'wewe00220033.github.io/fajr-board/index.html',
    'api.github.com/repos/wewe00220033/fajr-board']) {
    assert.equal(isPublicSecret(envP, sec), true, `سر عام مكافئ فلت: ${sec}`);
  }
  const tok = 'AbC123xYz9QwErTy';
  const bytes = [...new TextEncoder().encode(tok)];
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, bytes.map((b) => '\\' + b.toString(8).padStart(3, '0')).join('')), '«محجوب»', 'هروب ثماني فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, bytes.join(',')), '«محجوب»', 'بايتات عشرية فلتت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, bytes.map((b) => b.toString(2).padStart(8, '0')).join(' ')), '«محجوب»', 'ثنائي فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, 'BcD234yZa0RxFsUz'), '«محجوب»', 'ROT1 فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: tok }, [...tok].map((c) => 'U+' + c.codePointAt(0).toString(16).padStart(4, '0')).join(' ')), '«محجوب»', 'U+ فلت');
  const { containsJoinedSecret } = await import('../src/bot.js');
  const b64 = Buffer.from(tok).toString('base64');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: tok }, [b64.slice(0, 12), b64.slice(12)]), true, 'نصفا base64 على حقلين مرّا');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: tok }, ['سليم', 'أحمد']), false, 'أسماء بريئة حُجبت');
  // دعوة مالك t.me/botinvite (Bot API 10.5): الصمت الحالي مثبّت قبل قرار
  // zizo في مهمة 757 — لا ربط ولا دور من رسالة خدمة write_access_allowed.
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ ok: true, result: {} }), { headers: { 'content-type': 'application/json' } }); };
  const invite = await handleUpdate({ update_id: 1456, message: {
    message_id: 1, chat: { id: 555003, type: 'private' }, from: { id: 555003 },
    write_access_allowed: { inviter: { id: 999 } },
  } }, { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '777000:x', DB: { prepare: () => ({ bind() { return this; },
    async all() { return { success: true, results: [] }; }, async first() { return null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) } }, fetchFn);
  assert.equal(invite.reason, 'service-message', 'دعوة مالك لم تصمت');
  assert.equal(sent.length, 0, 'دعوة مالك أطلقت ردًا/ربطًا قبل القرار');
});

test('حارس الخطة 14:56: مفاتيح إعدادات underscore/camel تُشخَّص لا تُبتلع', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('show_streaks', '0'), ('startDate', '2026-12-22'), ('title.', 'عنوان')").run();
  const DB = { prepare: (sql) => ({ bind(...a) { this.args = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const settings = await getSettings({ DB });
  assert.ok(settings.settingsNearMatchKeys.includes('showStreaks'), 'show_streaks ابتُلعت بلا تشخيص');
  assert.ok(settings.settingsNearMatchKeys.includes('start_date'), 'startDate ابتُلعت بلا تشخيص');
  assert.ok(settings.settingsNearMatchKeys.includes('title'), 'title. ابتُلعت بلا تشخيص');
  assert.equal(settings.showStreaks, true, 'قيمة مفتاح شبه مطابق طُبّقت صامتًا');
});

test('حارس الخطة 15:26: ROT47 وbase32hex وتطويل فاصل تُحجب وlocalhost. أصل صالح', () => {
  const secret = 'Ab3-xY9_qW7zK2mN8pR4sT6v';
  const envS = { ADMIN_TOKEN: secret };
  const rot47 = secret.replace(/[!-~]/g, (c) => String.fromCharCode(33 + (c.charCodeAt(0) - 33 + 47) % 94));
  assert.ok(scrubSecrets(envS, `x ${rot47} y`).includes('محجوب'), 'ROT47 مرّت قابلة للفك');
  const bytes = new TextEncoder().encode(secret);
  const b32hex = (() => { const A = '0123456789ABCDEFGHIJKLMNOPQRSTUV'; let bits = 0; let val = 0; let s = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) s += A[(val << (5 - bits)) & 31]; return s; })();
  assert.ok(scrubSecrets(envS, `x ${b32hex} y`).includes('محجوب'), 'base32hex مرّت قابلة للفك');
  assert.ok(scrubSecrets(envS, `x ${b32hex.toLowerCase()} y`).includes('محجوب'), 'base32hex صغيرة مرّت');
  // تطويل U+0640 حرف لا علامة فكان الفاصل الوحيد الذي يخفي السر (تدريب 15:26)
  assert.ok(scrubSecrets(envS, `x ${secret.slice(0, 8)}\u0640${secret.slice(8)} y`).includes('محجوب'), 'سر مقسوم بتطويل مرّ');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://localhost.:8787' }), 'http://localhost:8787');
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'https://localhost.' }), 'https://localhost');
});

test('حارس الخطة 15:26: مالك هو البوت بصفر بادئ في التوكن readiness حمراء', async () => {
  const envR = {
    DB: {},
    VIEW_TOKEN: 'view-9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    ADMIN_TOKEN: 'admin-1a2b3c4d5e6f708192a3b4c5d6e7f809',
    BOT_TOKEN: '0123:abcDEF123_-xyzABC456_-defGHI789',
    WEBHOOK_SECRET: 'hook-0a1b2c3d4e5f60718293a4b5c6d7e8f9',
    OWNER_TELEGRAM_ID: '123',
    BOARD_URL: 'https://example.com/fajr-board/',
    ALLOWED_ORIGIN: 'https://example.com',
    BOT_USERNAME: 'fajr_board_bot',
  };
  const res = await worker.fetch(new Request('https://x.test/'), envR);
  assert.equal(res.status, 503, 'مالك=بوت بصفر بادئ وreadiness خضراء');
});

test('حارس الخطة 15:56: سر بطبقتي ترميز يُحجب واسم محوّط يحتفظ بهويته', async () => {
  const { safeName } = await import('../src/bot.js');
  const env = { ADMIN_TOKEN: 's3cret-token-xyz-123' };
  const hex = [...new TextEncoder().encode(env.ADMIN_TOKEN)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const b64 = btoa(env.ADMIN_TOKEN);
  assert.equal(scrubSecrets(env, btoa(hex)), '«محجوب»', 'base64(hex(secret)) مرّ');
  const hexOfB64 = [...new TextEncoder().encode(b64)].map((b) => b.toString(16).padStart(2, '0')).join('');
  assert.equal(scrubSecrets(env, hexOfB64), '«محجوب»', 'hex(base64(secret)) مرّ');
  assert.equal(safeName('Ⓐⓗⓜⓔⓓ'), 'Ahmed', 'اسم محوّط صار بدون اسم');
  assert.notEqual(safeName('🄰🄷🄼🄴🄳'), 'بدون اسم', 'اسم مربع صار بدون اسم');
});

test('حارس الخطة 16:26: قدرة في النص محمية وعلم اسم وسر أقواس/keycap ومستخدم مكرر وربط نص الزر', async () => {
  const { safeName } = await import('../src/bot.js');
  // قدرة مشرف في نص الرسالة لا الزر أفلتت protect_content (تدريب 16:26)
  const bodies = [];
  const cap = async (url, init) => { const body = JSON.parse(init.body); bodies.push(body);
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: bodies.length, text: body.text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'رابطك https://example.test/#admin=tok', undefined, cap);
  assert.equal(bodies[0].protect_content, true, 'قدرة في النص قابلة لإعادة التوجيه');
  await sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'رسالة عادية', undefined, cap);
  assert.equal(bodies[1].protect_content, undefined, 'رسالة عادية حُميت فانكسرت مشاركتها');
  // اسم علم فقط صار «بدون اسم» فالزرّان بلا هوية (تدريب 16:26)
  assert.equal(safeName('\u{1F1EA}\u{1F1EC}'), '\u{1F1EA}\u{1F1EC}', 'اسم علم ضاعت هويته');
  assert.notEqual(safeName('\u{1F1F8}\u{1F1E6}'), 'بدون اسم', 'اسم علم آخر ضاعت هويته');
  // رقم مالك بصيغة أقواس/keycap سر عام قابل للتخمين (مراجعة 16:26)
  const ownerEnv = { OWNER_TELEGRAM_ID: '123456789' };
  assert.equal(isPublicSecret(ownerEnv, '⑴⑵⑶⑷⑸⑹⑺⑻⑼'), true, 'رقم مالك بأقواس أفلت');
  assert.equal(isPublicSecret(ownerEnv, '1️⃣2️⃣3️⃣4️⃣5️⃣6️⃣7️⃣8️⃣9️⃣'), true, 'رقم مالك keycap أفلت');
  // صفوف telegram_users مكررة قتلت شاشة الإدارة كلها (مراجعة 16:26)
  const fake = fakeDb();
  const dupDb = { prepare: (sql) => {
    const stmt = fake.DB.prepare(sql);
    if (sql.includes('FROM telegram_users ORDER BY')) {
      stmt.all = async () => ({ results: [
        { telegram_id: 555, display_name: 'أ', role: 'viewer', can_view: 1, can_edit: 0, active: 1 },
        { telegram_id: 555, display_name: 'ب', role: 'viewer', can_view: 1, can_edit: 0, active: 1 },
      ] });
    }
    return stmt;
  } };
  const sent = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    sent.push({ method: url.split('/').at(-1), body });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: body.text, chat: { id: body.chat_id ?? 999 }, reply_markup: body.reply_markup } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const res = await handleUpdate(
    { update_id: 162601, callback_query: { id: 'c', from: { id: 999 }, data: 'users',
      message: { message_id: 1, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: dupDb }, fetchFn);
  assert.notEqual(res.reason, 'error', 'مستخدم مكرر قتل شاشة الإدارة');
  assert.ok(sent.some((m) => String(m.body.text ?? '').includes('معرّفه مكرر')), 'تكرار المعرّف غير معلن في الشاشة');
  // تبديل نصّي حاضر/غائب أعمى عن مجموعة worker وحدها (طفرة 16:26):
  // ربط نص الزر بـcallback سلوكيًا هنا لا بمرساة اتفاق فقط.
  sent.length = 0;
  await handleUpdate(
    { update_id: 162602, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: '/today' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const buttons = sent.flatMap((m) => (m.body.reply_markup?.inline_keyboard ?? []).flat());
  const present = buttons.filter((b) => String(b.callback_data).includes(':present:'));
  const absent = buttons.filter((b) => String(b.callback_data).includes(':absent:'));
  assert.ok(present.length > 0 && absent.length > 0, 'أزرار تسجيل غائبة من شاشة النهاردة');
  assert.ok(present.every((b) => b.text.includes('حاضر')), 'زر present نصه مش حاضر');
  assert.ok(absent.every((b) => b.text.includes('غائب')), 'زر absent نصه مش غائب');
});

test('حارس الخطة 16:56: سر مكتوب بلوحة مفاتيح عربية يُحجب', () => {
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'admin-secret-xyz' }, 'log: شيةهى-سثؤقثف-ءغئ'), '«محجوب»', 'سر بلوحة عربية عدّى الحجب قابلًا للعكس');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'admin-secret-xyz' }, 'سليم'), 'سليم', 'اسم سليم اتحجب كاذبًا');
});

test('حارس الخطة 17:26: سر بمورس يُحجب واسم عادي بنقط وشرطات يعدّي', () => {
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'FAJR2027SECRET' }, '..-. .- .--- .-. ..--- ----- ..--- --... ... . -.-. .-. . -'), '«محجوب»', 'سر بمورس عدّى الحجب قابلًا للفك');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'FAJR2027SECRET' }, 'سليم ... ---'), 'سليم ... ---', 'اسم سليم بنقط وشرطات اتحجب كاذبًا');
});

test('حارس الخطة 17:56: سر بتوأم بصري وناتو و0x يُحجب ولون بشرة الاسم يُميَّز', () => {
  const envT = { ADMIN_TOKEN: 'S3cret-Token-99x' };
  assert.equal(scrubSecrets(envT, 'S3\u0441r\u0435t-T\u03bfk\u0435n-99x'), '«محجوب»', 'توأم سيريلي/يوناني للسر مرّ بلا حجب');
  assert.equal(containsJoinedSecret(envT, ['S3\u0441r\u0435t-T\u03bfk\u0435n-99x']), true, 'توأم بصري مجمّع مرّ');
  assert.equal(scrubSecrets(envT, 'sierra three charlie romeo echo tango tango oscar kilo echo november nine nine xray'), '«محجوب»', 'سر بالناتو مرّ بلا حجب');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'Ab3xY9' }, '0x41 0x62 0x33 0x78 0x59 0x39'), '«محجوب»', 'سر ببايتات 0x مرّ بلا حجب');
  const labels = [...displayLabels([{ id: 1, name: 'أحمد 👋' }, { id: 2, name: 'أحمد 👋🏽' }, { id: 3, name: 'Zizo' }, { id: 4, name: '\u0396izo' }]).values()];
  assert.ok(labels.every((l) => l.includes('(#')), 'لون بشرة أو Ζ توأم بلا مميّز: ' + labels.join(' | '));
});

test('حارس الخطة 17:56: جسم ويبهوك فوق السقف لا يكتب حجزًا', async () => {
  const fake = fakeDb();
  const body = JSON.stringify({ update_id: 175601, message: { message_id: 1, from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/menu' }, pad: 'x'.repeat(300 * 1024) });
  const res = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-cap-1756' },
    body,
  }), { VIEW_TOKEN: 'view-1756', WEBHOOK_SECRET: 'hook-cap-1756', OWNER_TELEGRAM_ID: '999', DB: fake.DB });
  assert.equal(res.status, 200, 'جسم فوق السقف لم يُسقط بـ200');
  assert.equal(fake.writes.length, 0, 'جسم فوق سقف الويبهوك عولج وكتب حجزًا: السقف مرفوع أو غائب');
});

test('حارس الخطة 18:26: small-caps وCherokee ومورس مفصول وROT13/base85/برايل لا تعدي الحجب', () => {
  const envS = { ADMIN_TOKEN: 'AbCdEfGh12345678', OWNER_TELEGRAM_ID: '123456789' };
  assert.equal(scrubSecrets(envS, 'ᴀʙᴄᴅᴇꜰɢʜ12345678'), '«محجوب»', 'small-caps عدّى الحجب');
  assert.equal(scrubSecrets(envS, 'ᎪbCdEfGh12345678'), '«محجوب»', 'Cherokee بعد التخفيض عدّى الحجب');
  const morse = '.- -... -.-. -.. . ..-. --. .... .---- ..--- ...-- ....- ..... -.... --... ---..';
  assert.equal(scrubSecrets(envS, morse.replaceAll(' ', '/')), '«محجوب»', 'مورس بشرطة عدّى الحجب');
  assert.equal(scrubSecrets(envS, morse.replaceAll(' ', '_')), '«محجوب»', 'مورس بشرطة سفلية عدّى الحجب');
  assert.equal(scrubSecrets(envS, morse.replaceAll('.', '•').replaceAll('-', '−')), '«محجوب»', 'مورس يونيكود عدّى الحجب');
  assert.equal(scrubSecrets(envS, 'DJWQMRIzE2tkZwZ0AGL3BN=='), '«محجوب»', 'ROT13 فوق base64 عدّى الحجب');
  assert.equal(scrubSecrets(envS, 'Tm9QcVJzVHUxMjM0NTY3OA=='), '«محجوب»', 'base64 فوق ROT13 عدّى الحجب');
  assert.equal(scrubSecrets(envS, 'L1IH>MP^56F)}kWH8wXm'), '«محجوب»', 'base85 عدّى الحجب');
  const braille = '⠠⠁⠃⠠⠉⠙⠠⠑⠋⠠⠛⠓⠼⠁⠃⠉⠙⠑⠋⠛⠓';
  assert.equal(scrubSecrets(envS, braille), '«محجوب»', 'برايل عدّى الحجب');
  assert.equal(containsJoinedSecret(envS, [braille.slice(0, 10), braille.slice(10)]), true, 'برايل مقسوم على حقلين عدّى');
  assert.equal(containsJoinedSecret(envS, ['ᴀʙᴄᴅᴇꜰɢʜ', '12345678']), true, 'small-caps مقسوم عدّى');
  assert.equal(isPublicSecret(envS, '123-456-789'), true, 'رقم مالك بشرطات أفلت');
  assert.equal(isPublicSecret(envS, '123.456.789'), true, 'رقم مالك بنقط أفلت');
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم سليم اتحجب كاذبًا');
});

test('حارس الخطة 18:56: سر عام باستعلام عارٍ وuu/xxencode محجوبان', () => {
  assert.equal(isPublicSecret({ BOT_USERNAME: 'fajr_bot' }, '@fajr_bot?start=x'), true, '@bot?start= أفلت السر العام');
  assert.equal(isPublicSecret({ BOT_USERNAME: 'fajr_bot' }, 'fajr_bot?start=x'), true, 'bot?start= أفلت السر العام');
  const env = { ADMIN_TOKEN: 'AbC123xYz9QwErTy' };
  assert.equal(scrubSecrets(env, '06)#,3(S>%EZ.5%W17)4>0'), '«محجوب»', 'uuencode اتبث');
  assert.equal(scrubSecrets(env, 'EK71AH6nS3ZuCJ3rFL7ISE++'), '«محجوب»', 'xxencode اتبث');
});

test('حارس الخطة 19:26: crypt-base64 وDNA وثنائي غير مبطّن ومضعّف محجوبة وروابط عامة فرعية', async () => {
  const envS = { ADMIN_TOKEN: 'Kx9Qm2Zp7Lw4Rt8Y', BOT_USERNAME: 'fajr_board_bot', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  assert.equal(scrubSecrets(envS, 'اسم 9VLCFpaAO/rBAR5BGF5CN/'), '«محجوب»', 'crypt-base64 اتبث');
  const bytes = new TextEncoder().encode(envS.ADMIN_TOKEN);
  const dna = [...bytes].map((b) => 'ACGT'[(b >> 6) & 3] + 'ACGT'[(b >> 4) & 3] + 'ACGT'[(b >> 2) & 3] + 'ACGT'[b & 3]).join('');
  assert.equal(scrubSecrets(envS, dna), '«محجوب»', 'DNA اتبث');
  assert.equal(scrubSecrets(envS, [...bytes].map((b) => b.toString(2)).join(' ')), '«محجوب»', 'ثنائي غير مبطّن اتبث');
  assert.equal(scrubSecrets(envS, 'KKxx99QQmm22ZZpp77LLww44RRtt88YY'), '«محجوب»', 'حروف مضعّفة اتبثت');
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم سليم اتحجب كاذبًا');
  assert.equal(isPublicSecret(envS, 'https://github.com/wewe00220033/fajr-board/tree/main'), true, 'رابط GitHub فرعي أفلت');
  assert.equal(isPublicSecret(envS, 'https://raw.githubusercontent.com/wewe00220033/fajr-board/main/app.js'), true, 'رابط خام أفلت');
  assert.equal(isPublicSecret(envS, 'https://t.me/s/fajr_board_bot'), true, 't.me/s أفلت');
  // طفرة 19:26 تسربت: قص أسماء الناقصين 20->2 أخضر — الحد مثبّت بباقيه
  const { readFileSync } = await import('node:fs');
  const bot = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.match(bot, /missingNames\.slice\(0, 20\)/, 'قص أسماء الناقصين تغير بلا قرار');
  assert.match(bot, /missingNames\.length - 20/, 'باقي أسماء الناقصين لا يُعلن');
});

test('حارس الخطة 19:56: base45/base62 ومعكوس base32 محجوبة ومجمّع مشتق وروابط SSH/codeload/tg عامة', () => {
  const envS = { ADMIN_TOKEN: 'AbC123xYz9QwErTy', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/', BOT_USERNAME: '@fajr_test_bot' };
  assert.equal(scrubSecrets(envS, '/B8BM8QF6T9FEKFKDA3Z8PUA'), '«محجوب»', 'base45 اتبث');
  assert.equal(scrubSecrets(envS, '1zNPFlhtcf6EV4p4zKlbgH'), '«محجوب»', 'base62 اتبث');
  assert.equal(scrubSecrets(envS, 'EPUS4KU3FKZR6SF4NGSJMGERFI'), '«محجوب»', 'معكوس base32 اتبث');
  const bytes = new TextEncoder().encode(envS.ADMIN_TOKEN);
  const dna = [...bytes].map((b) => 'ACGT'[(b >> 6) & 3] + 'ACGT'[(b >> 4) & 3] + 'ACGT'[(b >> 2) & 3] + 'ACGT'[b & 3]).join('');
  assert.equal(containsJoinedSecret(envS, [dna.slice(0, 32), dna.slice(32)]), true, 'DNA مقسوم على حقلين عدّى');
  assert.equal(isPublicSecret(envS, 'git@github.com:wewe00220033/fajr-board.git'), true, 'رابط SSH أفلت');
  assert.equal(isPublicSecret(envS, 'https://codeload.github.com/wewe00220033/fajr-board/zip/refs/heads/main'), true, 'codeload أفلت');
  assert.equal(isPublicSecret(envS, 'tg://resolve?domain=fajr_test_bot'), true, 'tg resolve أفلت');
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم سليم اتحجب كاذبًا');
});

test('حارس الخطة 20:26: توائم مركّبة ومميّز حرفي وZ85/base91 وروابط عامة وSQL مركّب مكرر', async () => {
  const twins = [...displayLabels([{ id: 1, name: 'Salimvv' }, { id: 2, name: 'Salimw' }, { id: 3, name: 'clina' }, { id: 4, name: 'dina' }, { id: 5, name: '5alim' }, { id: 6, name: 'Salim' }]).values()];
  assert.ok(twins.every((x) => /\(#\d+\)$/.test(x)), 'توأم مركّب بلا مميّز: ' + twins.join('|'));
  const forged = [...displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد (#l)' }, { id: 3, name: 'سارة (#Ⅰ)' }]).values()];
  assert.ok(forged[1].endsWith('(#2)') && forged[2].endsWith('(#3)'), 'مميّز حرفي مزوّر فلت: ' + forged.join('|'));
  const envS = { ADMIN_TOKEN: 'secret-token-123456', OWNER_TELEGRAM_ID: '123456789', BOT_USERNAME: 'fajr_test_bot', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  assert.equal(scrubSecrets(envS, 'B7F<4wPPICz!&{4eIP1pg=me'), '«محجوب»', 'Z85 اتبث');
  assert.equal(scrubSecrets(envS, 'eP)1f,#;n%I9},}PQztEmlRB'), '«محجوب»', 'base91 اتبث');
  assert.equal(isPublicSecret(envS, 'tg://user?id=123456789'), true, 'tg user أفلت');
  assert.equal(isPublicSecret(envS, 'https://t.me/fajr_test_bot/123'), true, 't.me فرعي أفلت');
  assert.equal(isPublicSecret(envS, 'https://wewe00220033.github.io/fajr-board/app.js'), true, 'Pages فرعي أفلت');
  assert.equal(scrubSecrets(envS, 'سليم'), 'سليم', 'اسم سليم اتحجب كاذبًا');
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const DB = { prepare: (sql) => ({ bind(...a) { this.a = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...(this.a ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.a ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  db.exec("DROP TABLE records; CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id)); INSERT INTO records VALUES ('2026-12-29', 1, 'غائب ❌ غائب ❌', 'x', 'now'), ('2026-12-29', 2, 'ما صلاش', 'x', 'now'), ('2026-12-29', 3, '𝐚𝐛𝐬𝐞𝐧𝐭', 'x', 'now');");
  for (const pid of [1, 2, 3]) {
    assert.equal(await recordStatus({ DB }, { date: '2026-12-29', participantId: pid, status: 'present', updatedBy: 'test', preserveAbsent: true }), 'skipped-absent', 'غياب SQL انقلب حاضرًا للمشارك ' + pid);
  }
  db.close();
});

test('حارس الخطة 20:56: update_id صفر يُسقَط بلا حجز وnosniff على كل الردود', async () => {
  // طفرة 20:56 تسرّبت: <= 0 إلى < 0 في بوابة الويبهوك عدّت خضراء.
  const zero = await handleUpdate(
    { update_id: 0, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/start' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x' },
    async () => { throw new Error('لا يجب أن يُرسَل شيء'); });
  assert.equal(zero.reason, 'bad-update-id', 'update_id صفر اتنفذ واتحجز');
  const hookEnv = { WEBHOOK_SECRET: 'hook-secret-2056' };
  const hookZero = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook-secret-2056' },
    body: JSON.stringify({ update_id: 0 }),
  }), hookEnv);
  assert.equal(hookZero.status, 200, 'ويبهوك update_id صفر لم يُسقَط بـ200');
  assert.equal(hookZero.headers.get('x-content-type-options'), 'nosniff', 'رد ويبهوك بلا nosniff');
  const hookForbidden = await worker.fetch(new Request('https://x.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), hookEnv);
  assert.equal(hookForbidden.status, 403);
  assert.equal(hookForbidden.headers.get('x-content-type-options'), 'nosniff', '403 ويبهوك بلا nosniff');
  const board = await worker.fetch(new Request('https://x.test/api/board'), hookEnv);
  assert.equal(board.headers.get('x-content-type-options'), 'nosniff', 'رد API بلا nosniff');
});

test('حارس الخطة 21:26: هروب CSS وكيانات مسماة وgithub.dev وviewTokenValid وحذف تلقائي', async () => {
  // مراجعة 21:26: سر بهروب CSS أو كيانات HTML مسماة مرّ قابلًا للتركيب.
  const secretEnv = { ADMIN_TOKEN: 'S3cr3t-Token_9' };
  const cssEscaped = [...'S3cr3t-Token_9'].map((c) => '\\' + c.codePointAt(0).toString(16) + ' ').join('');
  assert.equal(scrubSecrets(secretEnv, cssEscaped), '«محجوب»', 'سر بهروب CSS مرّ بلا حجب');
  assert.equal(scrubSecrets(secretEnv, 'S3cr3t&hyphen;Token&lowbar;9'), '«محجوب»', 'سر بكيانات مسماة مرّ بلا حجب');
  // مراجعة 21:26: github.dev وtg://resolve بunderscore مرمّزة مكافئان عامان.
  const pubEnv = { BOT_USERNAME: 'fajr_board_bot', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  assert.equal(isPublicSecret(pubEnv, 'https://github.dev/wewe00220033/fajr-board'), true, 'github.dev لم يُقرأ مكافئًا عامًا');
  assert.equal(isPublicSecret(pubEnv, 'tg://resolve?domain=fajr%5Fboard_bot'), true, 'tg resolve مرمّز لم يُقرأ مكافئًا عامًا');
  // طفرة 21:26 تسرّبت: إعادة تسمية viewTokenValid في حمولة اللوحة عدّت خضراء.
  const boardEnv = { VIEW_TOKEN: 'view-x-2126', ADMIN_TOKEN: 'admin-x-2126', DB: fakeDb().DB };
  const asAdmin = await worker.fetch(new Request('https://x.test/api/board?view=view-x-2126', {
    headers: { authorization: 'Bearer admin-x-2126' },
  }), boardEnv);
  assert.equal(asAdmin.status, 200);
  assert.equal((await asAdmin.json()).viewTokenValid, true, 'viewTokenValid غائب/مسمّى غلط في حمولة المشرف');
  const wrongView = await worker.fetch(new Request('https://x.test/api/board?view=wrong', {
    headers: { authorization: 'Bearer admin-x-2126' },
  }), boardEnv);
  assert.equal((await wrongView.json()).viewTokenValid, false, 'viewTokenValid لا يفرّق رابط مشاهدة مكسورًا');
  // تدريب 21:26: حذف تلقائي مفعّل ابتُلع صامتًا فتختفي التذكيرات بلا تحذير.
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init.body).text, chat: { id: JSON.parse(init.body).chat_id } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const autoDel = await handleUpdate(
    { update_id: 212601, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), message_auto_delete_timer_changed: { message_auto_delete_time: 86400 } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fakeDb().DB }, fetchFn);
  assert.equal(autoDel.reason, 'auto-delete-warned', 'حذف تلقائي مفعّل ابتُلع صامتًا');
  assert.ok(sent.some((m) => String(m.text ?? '').includes('الحذف التلقائي')), 'تحذير الحذف التلقائي لم يُرسَل');
});

test('حارس الخطة 21:56: نافذة /today ومميّز مزوّر وترميزات سر ومرايا عامة وOPTIONS', async () => {
  // طفرة 21:56 تسرّبت: توسيع نافذة قِدَم /today من 900 لـ3600 عدّى أخضر.
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init.body).text, chat: { id: JSON.parse(init.body).chat_id } } }), { headers: { 'content-type': 'application/json' } });
  const nowSec = Math.floor(Date.now() / 1000);
  const todayAt = (date, uid) => handleUpdate(
    { update_id: uid, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date, text: '/today' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fakeDb().DB }, fetchFn);
  assert.equal((await todayAt(nowSec - 901, 215601)).reason, 'stale-command', '/today بعمر 901 ثانية نفّذ');
  assert.notEqual((await todayAt(nowSec - 899, 215602)).reason, 'stale-command', '/today بعمر 899 ثانية اترفض غلط');
  assert.equal((await todayAt(nowSec + 302, 215603)).reason, 'stale-command', '/today من المستقبل 302 نفّذ');
  // تدريب 21:56: مميّز مزوّر بترقيم أخير/أقواس معقوفة فلت، وتوأم ترقيم بلا مميّز.
  for (const forgedName of ['أحمد (#1).', 'أحمد (#1)!', 'أحمد ( #1)', 'أحمد [#1]']) {
    const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: forgedName }]);
    assert.ok(labels.get('2').endsWith('(#2)'), `مميّز مزوّر فلت: ${forgedName} -> ${labels.get('2')}`);
  }
  const twin = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد.' }]);
  assert.ok(twin.get('1').endsWith('(#1)') && twin.get('2').endsWith('(#2)'), 'توأم ترقيم أخير بلا مميّز');
  // مراجعة 21:56: ترميزات قياسية وهجاء مؤشرات إقليمية مرّت بلا حجب.
  const secret = 'S3cr3t-Token_9x';
  const secretEnv = { ADMIN_TOKEN: secret };
  const bytes = new TextEncoder().encode(secret);
  const b32Of = (A) => { let bits = 0; let val = 0; let s = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { s += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) s += A[(val << (5 - bits)) & 31]; return s; };
  const bigOf = (base, A) => { let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x); let s = ''; while (n > 0n) { s = A[Number(n % base)] + s; n /= base; } return s; };
  assert.equal(scrubSecrets(secretEnv, b32Of('0123456789ABCDEFGHJKMNPQRSTVWXYZ')), '«محجوب»', 'Crockford مرّ');
  assert.equal(scrubSecrets(secretEnv, b32Of('ybndrfg8ejkmcpqxot1uwisza345h769')), '«محجوب»', 'z-base-32 مرّ');
  assert.equal(scrubSecrets(secretEnv, bigOf(36n, '0123456789abcdefghijklmnopqrstuvwxyz')), '«محجوب»', 'base36 مرّ');
  assert.equal(scrubSecrets(secretEnv, bigOf(10n, '0123456789')), '«محجوب»', 'base10 مرّ');
  const ri = [...'secret'].map((c) => String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 97)).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'secret' }, ri), '«محجوب»', 'مؤشرات إقليمية مرّت');
  // مراجعة 21:56: مرايا عامة للمستودع/البوت لم تُقرأ مكافئات.
  const pubEnv = { BOT_USERNAME: 'fajr_board_bot', BOARD_URL: 'https://wewe00220033.github.io/fajr-board/' };
  for (const mirror of [
    'https://cdn.jsdelivr.net/gh/wewe00220033/fajr-board@main/app.js',
    'https://raw.githack.com/wewe00220033/fajr-board/main/app.js',
    'https://sourcegraph.com/github.com/wewe00220033/fajr-board',
    'https://uithub.com/wewe00220033/fajr-board',
    'https://vscode.dev/github/wewe00220033/fajr-board',
    'https://web.telegram.org/k/#@fajr_board_bot',
  ]) assert.equal(isPublicSecret(pubEnv, mirror), true, `مرآة عامة فلتت: ${mirror}`);
  // مراجعة 21:56: ردود OPTIONS بلا nosniff.
  const optEnv = { ALLOWED_ORIGIN: 'https://wewe00220033.github.io' };
  const preflight = await worker.fetch(new Request('https://x.test/api/board', { method: 'OPTIONS', headers: { origin: 'https://wewe00220033.github.io' } }), optEnv);
  assert.equal(preflight.headers.get('x-content-type-options'), 'nosniff', 'preflight ناجح بلا nosniff');
  const preflightBad = await worker.fetch(new Request('https://x.test/api/board', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }), optEnv);
  assert.equal(preflightBad.headers.get('x-content-type-options'), 'nosniff', 'preflight مرفوض بلا nosniff');
});

test('حارس الخطة 22:26: جملة SQL التسجيل تحت حد D1 ومميّز بإيموجي وخدمة أحدث صامتة وتوكن NUL مرفوض', async () => {
  // جملة CAS كانت 640–903KB وحد D1 الرسمي 100KB (مراجعة 22:26):
  // كل SQL مولّد من مسارات التسجيل تحت 90KB بايت.
  const sqls = [];
  const fake = fakeDb();
  const DB = { prepare: (sql) => { sqls.push(sql); return fake.DB.prepare(sql); } };
  await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: null, preserveAbsent: true });
  await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: null, updatedBy: 'test', expected: 'absent' });
  for (const sql of sqls) {
    // رفع معلن 09:56 لبوابة 95KB: لاحقة الصبح وفحص نام بدري وroleSql رفعتها فوق 90KB وحد D1 الرسمي 100KB فالهامش باقٍ؛ تقليص بنيوي مهمة 848
    assert.ok(new TextEncoder().encode(sql).length < 95000, `جملة SQL فوق حد D1: ${sql.length}`);
  }
  assert.ok(sqls.some((s) => s.includes('json_each')), 'قوائم الأسماء ليست معامل JSON مربوطًا');
  // مميّز مزوّر بلاحقة إيموجي (تدريب 22:26)
  const labels = displayLabels([{ id: 1, name: 'أحمد' }, { id: 2, name: 'أحمد (#1) ✨' }]);
  assert.ok(labels.get('2').endsWith('(#2)'), 'مزوّر بإيموجي فلت بلا مميّز حقيقي: ' + labels.get('2'));
  // أنواع خدمة أحدث صامتة للمالك والغريب (مراجعة 22:26)
  for (const kind of ['video_chat_scheduled', 'chat_background_set', 'giveaway_created', 'paid_message_price_changed']) {
    const sent = [];
    const out = await handleUpdate(
      { update_id: 424242, message: { message_id: 1, date: 1767225600, chat: { id: 123456789, type: 'private' }, from: { id: 123456789 }, [kind]: {} } },
      { OWNER_TELEGRAM_ID: '123456789', BOT_TOKEN: '424242424:x', DB: fakeDb().DB },
      async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true, json: async () => ({ ok: true, result: { message_id: 1, date: 1, from: { id: 1 } } }) }; });
    assert.equal(out.reason, 'service-message', kind + ' لم تصمت');
    assert.equal(sent.length, 0, kind + ' أرسلت ردًا');
  }
  // safeEqual سلوكيًا: توكن بلاحقة NUL ليس السر (طفرة 22:26)
  const nul = await worker.fetch(new Request('https://x.test/api/board?view=v-test%00'), { VIEW_TOKEN: 'v-test', DB: fakeDb().DB });
  assert.equal(nul.status, 401, 'توكن بلاحقة NUL قُبل كالسر');
});

test('حارس الخطة 22:56: عقد رد التسجيل وسر عام بمسار وسر مُداخل', async () => {
  // طفرة M5: participantId إلى participant_id تسرّبت خضراء والواجهة
  // ترفض تأكيد الحفظ — جسم الرد كاملًا بمفاتيحه بالضبط.
  const fake = fakeDb();
  const res = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer a-test' },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), { VIEW_TOKEN: 'v-test', ADMIN_TOKEN: 'a-test', DB: fake.DB });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, date: '2026-12-28', participantId: 1, status: 'present' });
  // تدريب 22:56: مضيف منشور + /api/board سر عام لا يصادق
  const pubEnv = { API_BASE: 'https://fajr-board.example.workers.dev' };
  assert.equal(isPublicSecret(pubEnv, 'https://fajr-board.example.workers.dev/api/board'), true, 'مضيف+مسار معروف عدّى حارس السر العام');
  assert.equal(isPublicSecret(pubEnv, 'https://other.example.workers.dev/api/board'), false, 'مضيف غير منشور حُجب خطأ');
  // تدريب 22:56: سر مُداخل بحرف حشو ومقسوم زوجي/فردي
  const secret = 'AbC123xYz9QwErTy78';
  const interleaved = [...secret].join('x');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, interleaved), '«محجوب»', 'سر مُداخل اتبث قابلًا للفك');
  const even = [...secret].filter((_, i) => i % 2 === 0).join('');
  const odd = [...secret].filter((_, i) => i % 2 === 1).join('');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, [even, odd]), true, 'مقسوم زوجي/فردي عدّى الفحص المجمّع');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'سليم أحمد كارما'), 'سليم أحمد كارما', 'اسم سليم حُجب خطأ');
});

test('حارس الخطة 23:26: غموض Telegram بالرفض الصريح وتبديل مواضع السر ونقطتا الشك SQL', async () => {
  const mk = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: () => null } });
  const grab = async (fetchFn) => { try { await tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', {}, fetchFn); return null; } catch (e) { return e; } };
  assert.equal((await grab(mk(502, null))).ambiguous, true, '502 بعد قبول محتمل فشل مؤكد فتكرر الإرسال');
  assert.equal((await grab(mk(500, { ok: false, error_code: 500 }))).ambiguous, true, '500 ok:false فشل مؤكد');
  assert.notEqual((await grab(mk(200, { ok: false, error_code: 400 }))).ambiguous, true, 'رفض 400 صريح بـ200 حُسب غامضًا فضاعت إعادة المحاولة');
  const envS = { ADMIN_TOKEN: 'AbC123xYz9QwErTy78' };
  for (const s of ['bA1C32Yx9zwQrEyT87', 'bC123xYz9QwErTy78A', '1CbAYx32wQ9zyTrE87']) {
    assert.equal(scrubSecrets(envS, s), '«محجوب»', 'سر بتبديل مواضع اتبث: ' + s);
  }
  assert.equal(containsJoinedSecret(envS, ['bA1C32Yx', '9zwQrEyT87']), true, 'تبديل مواضع مقسوم عدّى الفحص المجمّع');
  const { statusNormSql } = await import('../src/bot.js');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const q = (v) => db.prepare(`SELECT ${statusNormSql('x')} AS n FROM (SELECT ? AS x)`).get(v).n;
  assert.equal(q('غائب.'), 'غائب', 'نقطة واحدة كسرت غيابًا مؤكدًا');
  assert.notEqual(q('غائب..'), 'غائب', 'نقطتا شك صارتا غيابًا في SQL ومجهولًا في JS فعلق CAS');
  assert.notEqual(q('غائب...'), 'غائب', 'ثلاث نقاط شك صارت غيابًا في SQL');
  assert.notEqual(q('حاضر…'), 'حاضر', 'حذف أفقي صار حضورًا في SQL');
});

test('حارس الخطة 23:56: سر مجمّع percent-encoded ومفتاح إعدادات NOT NULL', async () => {
  const secret = 'AbCdEfGh12345678';
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['%41bCdEfGh', '12345678']), true,
    'سر مقسوم percent-encoded مرّ قابلًا لإعادة البناء');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['&#65;bCdEfGh', '12345678']), true,
    'سر مقسوم بكيان HTML مرّ');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL DEFAULT '');");
  assert.throws(() => db.prepare('INSERT INTO settings VALUES (NULL, ?)').run('x'), /NOT NULL/,
    'مفتاح إعدادات NULL قُبل');
  db.close();
});

test('حارس الخطة 00:56: شك خفي الفاصل وتركيب حشو SQL وسر سالب ومُداخل خطوة 4', async () => {
  const { statusNormSql } = await import('../src/bot.js');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const q = (v) => db.prepare(`SELECT ${statusNormSql('x')} AS n FROM (SELECT ? AS x)`).get(v).n;
  // شك/موقّع مفصول بخفي أو مغلَّف: SQL يقين وJS مجهول كانا يعلقان CAS
  for (const s of ['غائب.\u200B.', 'غائب.\u0640.', '-\u200B1', '-\u061C1', '(-1)', '-1.']) {
    assert.notEqual(q(s), 'غائب', s + ' صارت غيابًا في SQL');
    assert.notEqual(q(s), '1', s + ' صارت حاضرًا في SQL');
  }
  // تركيب حشو×لاحقة وضمير متكلم تركيبيًا في SQL كـJS
  assert.equal(q('هو غائب اليوم'), 'غائب', 'تركيب حشو+لاحقة علق CAS');
  assert.equal(q('الغائب اليوم'), 'غائب', 'تعريف+لاحقة علق CAS');
  assert.equal(q('اليوم غائب اليوم'), 'غائب', 'حشو مزدوج علق CAS');
  assert.equal(q('غائب عن الفجر'), 'غائب', 'لاحقة عن الفجر علقت CAS');
  assert.equal(q('أنا غايب'), 'غايب', 'ضمير متكلم علق CAS');
  assert.equal(q('حاضر في المسجد'), 'حاضر', 'لاحقة مسجد علقت CAS');
  // حشو بعد ضمير بادئ بالتعريف: تجريد ال دمّره فعلق CAS (مراجعة 07:56)
  assert.equal(q('هو اليوم غائب'), 'غائب', 'هو اليوم غائب علقت CAS');
  assert.equal(q('هي اليوم غائبة'), 'غائبة', 'هي اليوم غائبة علقت CAS');
  assert.equal(q('هم النهاردة غائبين'), 'غائبين', 'هم النهاردة غائبين علقت CAS');
  assert.equal(q('هو الحمد لله غائب'), 'غائب', 'هو الحمد لله غائب علقت CAS');
  db.close();
  const secret = 'AbCdEfGh12345678';
  const neg = [...secret].map((c) => /[A-Za-z]/.test(c)
    ? String.fromCodePoint(0x1F150 + c.toLowerCase().charCodeAt(0) - 97) : c).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, neg), '«محجوب»', 'سر سالب دائري اتبث مقروءًا');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret },
    [[...neg].slice(0, 8).join(''), [...neg].slice(8).join('')]), true, 'سالب مقسوم عدّى المجمّع');
  const step4 = [...secret].join('xyz');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, step4), '«محجوب»', 'مُداخل خطوة 4 اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'Ab/CdEfGh1234567' }, 'Ab&SOL;CdEfGh1234567'),
    '«محجوب»', 'كيان HTML كبير اتبث');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret },
    [...secret].map((c) => '\\U' + c.codePointAt(0).toString(16).padStart(8, '0')).join('')),
    '«محجوب»', 'هروب بايثون \\U اتبث');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: 'Ab/CdEfGh1234567' },
    ['Ab&SOL;CdEf', 'Gh1234567']), true, 'كيان مسمى مقسوم عدّى المجمّع');
});

test('حارس الخطة 01:56: SQL بعمق JS وأسماء ناقصة وسر خطوة 6/7 وحمولة مربوطة مقاسة', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const norm = (s) => db.prepare(`SELECT ${statusNormSql('?')} AS n`).get(s).n;
  for (const s of ['غائب أكيد أكيد أكيد أكيد', 'أكيد أكيد أكيد أكيد غائب', 'هو هو هو هو غائب اليوم اليوم اليوم اليوم', 'غائب، أكيد', 'فعلا غائب', 'نام عن صلاة الفجر']) {
    assert.ok(['غائب', 'نام'].includes(norm(s)), s + ' اختلفت SQL عن JS: ' + norm(s));
  }
  assert.equal(norm('حضرنا'), 'حضرنا', 'حضرنا تُجرَّد لغير اسمها في SQL');
  // أسماء SQL الناقصة (حضرنا/غبنا/تأخر/صلينا) كانت تنقلب بلا تسمية:
  // العضوية تثبت من حمولة الكتابة المربوطة نفسها لا من نص المصدر.
  const captured = [];
  const fake = fakeDb();
  const DB = { prepare: (sql) => { const stmt = fake.DB.prepare(sql); const origBind = stmt.bind.bind(stmt); stmt.bind = (...args) => { captured.push({ sql, args }); return origBind(...args); }; return stmt; } };
  await recordStatus({ DB }, { date: '2026-12-28', participantId: 1, status: 'present', updatedBy: 'test', expected: null, preserveAbsent: true });
  const write = captured.at(-1);
  const boundJson = write.args.filter((a) => typeof a === 'string' && a.startsWith('['));
  const allForms = boundJson.flatMap((j) => JSON.parse(j));
  for (const w of ['حضرنا', 'حضرن', 'صلينا', 'أدى', 'غبنا', 'تأخر', 'تأخرت', 'نام', 'فاته', 'لسه محضرش', 'فاتهم', 'ناموا', 'أدوا', 'لم يأت', 'أدرك']) { // مفردات بعد تجريد لاحقة غابت عن الإغلاق (تدريب 09:56)
    assert.ok(allForms.includes(w), w + ' غائبة من قوائم SQL المربوطة');
  }
  // تدريب 01:56: قياس نص SQL وحده أعمى عن المعاملات (97% من الحمولة):
  // البوابة على الإجمالي بسقف معلن، والنمو فوقه قرار لا صمت.
  const totalBytes = new TextEncoder().encode(write.sql).length
    + write.args.reduce((n, a) => n + new TextEncoder().encode(String(a ?? '')).length, 0);
  assert.ok(totalBytes > 900000, 'الحمولة المربوطة لم تُقَس أصلًا: ' + totalBytes);
  assert.ok(totalBytes < 2250000, // رفع معلن 10:26 بعد قياس 2167921 بصيغ راح المسجد؛ تقليص الحمولة مهمة 848 مفتوحة
     'حمولة كتابة CAS فوق السقف المعلن: ' + totalBytes);
  // سر مُداخل خطوة 6/7 فلت بسقف 5 (مراجعة 01:56)
  const secret = 'AbCdEfGh12345678';
  for (const step of [6, 7]) {
    let field = '';
    for (const ch of secret) field += ch + 'XYZWVU'.slice(0, step - 1);
    assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, field), '«محجوب»', 'سر خطوة ' + step + ' فلت');
  }
  // تدريب 01:56: زر تأكيد الحذف عند أقصى معرّف 16 خانة داخل حد 64 بايت
  const worstCallback = `udel2:${'9'.repeat(16)}:${'a'.repeat(16)}:1:1:1:${'b'.repeat(16)}`;
  assert.ok(new TextEncoder().encode(worstCallback).length <= 64, 'callback الحذف فوق حد Telegram');
});

test('حارس الخطة 02:26: مربعة سالبة وتبديل كتل وإزاحة ASCII كاملة محجوبة', async () => {
  const secret = 'AbCdEfGh12345678';
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, '🅰🅱🅲🅳🅴🅵🅶🅷12345678'), '«محجوب»', 'مربعة سالبة بثّت السر مقروءًا');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['🅰🅱🅲🅳', '🅴🅵🅶🅷12345678']), true, 'مربعة سالبة مجمّعة عدّت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'EfGhAbCd56781234'), '«محجوب»', 'تبديل أرباع عدّى الحجب');
  const shifted = [...secret].map((c) => String.fromCharCode(c.charCodeAt(0) + 1)).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, shifted), '«محجوب»', 'إزاحة ASCII +1 عدّت الحجب');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, [shifted.slice(0, 8), shifted.slice(8)]), true, 'إزاحة +1 مجمّعة عدّت');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const norm = (s) => db.prepare(`SELECT ${statusNormSql('?')} AS n`).get(s).n;
  assert.equal(norm('هو هو هو هو هو غائب اليوم اليوم اليوم اليوم اليوم'), 'غائب', 'خلط حشو×لاحقة اختلف SQL عن JS');
  assert.equal(norm('غائب خالص'), 'غائب', 'لاحقة خالص غائبة من SQL');
  assert.equal(norm('ماجاش'), 'ماجاش', 'ماجاش تُجرَّد لغير اسمها في SQL');
});
test('حارس الخطة 02:56: فصل زوجي/فردي وإزاحة رموز ROT94 محجوبان', async () => {
  const secret = 'AbCdEfGh12345678';
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'ACEG1357bdfh2468'), '«محجوب»', 'زوجي/فردي فلت');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: secret }, 'bdfh2468ACEG1357'), '«محجوب»', 'فردي/زوجي فلت');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: secret }, ['ACEG1357bdfh2468']), true, 'زوجي/فردي فلت مجمّعًا');
  // طفرة إطفاء rot94 تسربت 02:56 لأن fixture الحروف غطّاه قيصر: رموز فقط تثبّته
  const sym = 'Ab3!xY9#qW7$zK2&';
  const shifted = [...sym].map((c) => String.fromCharCode(33 + (c.charCodeAt(0) - 33 + 1) % 94)).join('');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: sym }, shifted), '«محجوب»', 'إزاحة ASCII بالرموز فلتت');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const norm = (s) => db.prepare(`SELECT ${statusNormSql('?')} AS n`).get(s).n;
  assert.equal(norm('حاضر الحمد لله'), 'حاضر', 'لاحقة الحمد لله غائبة من SQL');
  assert.equal(norm('صليت الحمد لله'), 'صليت', 'صليت الحمد لله اختلفت SQL عن JS');
});
test('حارس الخطة 03:26: نص حر شبه إعلان حضور يرد ما اتسجلش صراحة', async () => {
  const sent = [];
  const cap = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: 999 } } }),
      { headers: { 'content-type': 'application/json' } }); };
  const fake = fakeDb();
  await handleUpdate({ update_id: 326001, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, text: 'أنا صليت الفجر النهاردة' } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB ?? fake }, cap);
  assert.ok(sent.some((m) => String(m.text ?? '').includes('ما اتسجلش')),
    'نص حر رجع قائمة بلا قول إنه ما اتسجلش');
});
test('حارس الخطة 05:56: سر منخفض التنوع لا يحجب كل الأسماء وضغطتان متعاكستان فائز واحد', async () => {
  // مراجعة 05:56 منفذة: إبرة punctSquash فارغة/قصيرة طابقت كل حقل فظهر
  // كل اسم وعنوان «محجوب» بسر حرف مكرر؛ الإبرة نفسها لها حد أدنى.
  for (const weak of ['a'.repeat(64), '1'.repeat(32), '.'.repeat(32), '-'.repeat(32), 'ab'.repeat(16), '\u200b'.repeat(16)]) {
    assert.equal(scrubSecrets({ ADMIN_TOKEN: weak }, 'سليم'), 'سليم', 'سر منخفض التنوع حجب اسمًا سليمًا');
  }
  const real = 'xK9mQ2wZ8pL4nR7tY3vB6cF1hJ5sD0gA';
  assert.equal(scrubSecrets({ ADMIN_TOKEN: real }, real.split('').join('.')), '«محجوب»', 'سر حقيقي مفصول بنقط مرّ بعد حد الإبرة');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'a'.repeat(64) }, 'a'.repeat(64)), '«محجوب»', 'سر منخفض التنوع حرفيًا مرّ');
  // تدريب 05:56 منفذ: ضغطتا حاضر/غائب متزامنتان من نفس اللقطة (expected=n)
  // فائز واحد وخاسر تعارض صريح، لا دهس صامت ولا نجاحان متناقضان.
  const fake = fakeDb();
  const env3 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB };
  const fetchFn = async (url, init) =>
    new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  const press = (id, data) => handleUpdate(
    { callback_query: { id, from: { id: 999 }, data, message: { message_id: 5, chat: { id: 999, type: 'private' } } } },
    env3, fetchFn);
  const [r1, r2] = await Promise.all([
    press('cb-race-1', 'set:2026-12-28:1:present:0:n'),
    press('cb-race-2', 'set:2026-12-28:1:absent:0:n'),
  ]);
  const reasons = [r1.reason, r2.reason];
  assert.equal(reasons.filter((r) => r === 'stale-set-button').length, 1, 'ضغطتان متعاكستان بلا خاسر تعارض واحد بالضبط');
  assert.ok(['present', 'absent'].includes(fake.records['2026-12-28'][1]), 'الحالة النهائية مش حالة فائز');
  assert.equal(fake.records['2026-12-28'][1], r1.reason === 'stale-set-button' ? 'absent' : 'present', 'الحالة النهائية لا تساوي حالة الفائز');
});
test('حارس الخطة 06:26: معرّف 16 خانة بسقف 52 بت وهوية قانونية وهيدر رامٍ وحجب مكرر', async () => {
  // مراجعة 06:26: مالك بمعرّف 16 خانة داخل حد Telegram الموثق كان
  // مقفولًا بره البوت والتذكير وreadiness بسقف 15 خانة.
  const cap = 4503599627370495;
  const owner = await getBotUser({ OWNER_TELEGRAM_ID: String(cap), BOT_TOKEN: '424242424:x', DB: fakeDb().DB }, cap);
  assert.equal(owner?.role, 'owner', 'مالك 16 خانة داخل 52 بت مرفوض');
  const over = await getBotUser({ OWNER_TELEGRAM_ID: String(cap + 1), BOT_TOKEN: '424242424:x', DB: fakeDb().DB }, cap + 1);
  assert.equal(over, null, 'معرّف فوق سقف 52 بت بقى مالكًا');
  // تدريب 06:26: toString متغير محا مشاركًا من displayLabels صامتًا.
  let calls = 0;
  const evil = { toString() { calls += 1; return calls === 1 ? '9' : '2'; } };
  const labels = displayLabels([{ id: evil, name: 'سارة' }, { id: 2, name: 'أحمد' }]);
  assert.equal(labels.size, 2, 'هوية متغيرة الصيغة ابتلعت مشاركًا');
  // تدريب 06:26: headers.get رامٍ استبدل خطأ 429 وضيّع حالة الحظر.
  const err = await tg({ BOT_TOKEN: '424242424:x' }, 'sendMessage', { chat_id: 1, text: 'x' },
    async () => ({ ok: false, status: 429, json: async () => ({ ok: false, error_code: 429 }),
      headers: { get() { throw new Error('headers exploded'); } } })).catch((e) => e);
  assert.equal(err.errorCode, 429, 'هيدر رامٍ استبدل خطأ Telegram الأصلي');
  assert.equal(err.retryAfter, 60, 'مهلة الحظر الافتراضية ضاعت مع هيدر رامٍ');
  // تدريب 06:26: أسماء مكررة كثيرة فجّرت الزوجي وMath.max بالنشر.
  const fields = Array.from({ length: 500 }, (_, i) => 'أحمد محمد علي حسن ' + (i % 10));
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: 'xK9mQ2wZ8pL4nR7tY3vB6cF1hJ5sD0gA' }, fields), false,
    'حجب مجمّع كاذب أو سقوط عند أسماء مكررة كثيرة');
});

test('حارس الخطة 07:26: سقف 52 بت لصفوف DB وتوكن البوت وفشل تحذير الحذف التلقائي مصنّف', async () => {
  const cap = 4503599627370495;
  const adminDb = { prepare: () => ({ bind() { return this; }, async first() {
    return { telegram_id: cap + 1, display_name: 'مشرف', role: 'admin', can_view: 1, can_edit: 1, active: 1 };
  } }) };
  assert.equal(await getBotUser({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: adminDb }, cap + 1), null,
    'صف مشرف فوق سقف Telegram بقى مشرفًا كاملًا');
  let fetched = false;
  await assert.rejects(tg({ BOT_TOKEN: `${cap + 1}:x` }, 'getMe', {}, async () => { fetched = true; }), /صيغته غلط/);
  assert.equal(fetched, false, 'توكن بوت فوق السقف وصل الشبكة');
  const failFetch = async () => new Response(JSON.stringify({ ok: false, error_code: 500, description: 'boom' }),
    { status: 500, headers: { 'content-type': 'application/json' } });
  const warned = await handleUpdate(
    { update_id: 726001, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), message_auto_delete_timer_changed: { message_auto_delete_time: 86400 } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fakeDb().DB }, failFetch);
  assert.equal(warned.reason, 'auto-delete-warn-failed', 'فشل إرسال تحذير الحذف التلقائي ضاع بلا تصنيف');
  assert.equal(warned.handled, false, 'فشل التحذير اتختم متممًا فلا إعادة تسليم');
});

test('حارس الخطة 08:56: IPv4 بديل مرفوض وقنبلة تشكيل أول حرف لا تمحو الاسم', async () => {
  // تدريب 08:56: new URL طبّع البديل لـ127.0.0.1 فعدّى فحوص المضيف.
  for (const u of ['https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1', 'http://2130706433', 'https://3232235521']) {
    assert.equal(allowedOrigin({ ALLOWED_ORIGIN: u }), null, `IPv4 بديل عدّى: ${u}`);
  }
  assert.equal(allowedOrigin({ ALLOWED_ORIGIN: 'http://127.0.0.1:8787' }), 'http://127.0.0.1:8787', 'القانوني المحلي انكسر');
  const { safeName } = await import('../src/bot.js');
  assert.notEqual(safeName('أ' + '\u064B'.repeat(400)), 'بدون اسم', 'قنبلة تشكيل محَت الهوية');
  assert.ok(safeName('أ' + '\u064B'.repeat(400)).startsWith('أ'), 'رأس العنقود ضاع');
  assert.equal(safeName('أَحْمَد'), 'أَحْمَد', 'اسم مشكّل طبيعي اتغير');
});

test('حارس الخطة 09:26: gzip يترفض 415 مسمّى وانحراف تاريخ نتيجة Telegram مسمّى وتكرار مركّب الفجر معروف SQL', async () => {
  // تدريب 09:26: جسم مضغوط سليم اترفض «مش UTF-8» مضللًا.
  const gz = await worker.fetch(new Request('https://x.test/api/record', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', authorization: `Bearer ${env.ADMIN_TOKEN}` },
    body: JSON.stringify({ date: '2026-12-28', participantId: 1, status: 'present' }),
  }), env);
  assert.equal(gz.status, 415, 'gzip ما اترفضش 415');
  assert.match((await gz.json()).error, /Content-Encoding|ترميز نقل/, 'رفض gzip بلا تسمية');
  // تدريب 09:26: هوية نتيجة سليمة وتاريخ بعيد = غموض مسمّى dateSkew لا عقد عام.
  const skewFetch = async (url, init) => new Response(JSON.stringify({
    ok: true,
    result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000) - 3600, message_id: 7, text: JSON.parse(init.body).text, chat: { id: 999 } },
  }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    sendMessage({ BOT_TOKEN: '424242424:x' }, 999, 'سلام', undefined, skewFetch),
    (e) => e.ambiguous === true && e.dateSkew === true && /date skew/.test(e.message),
    'انحراف التاريخ وحده ما اتسمّاش',
  );
  // مراجعة 09:26: SQL تقصّ لاحقة التكرار المركّب فالصيغة المجرّدة لازم
  // تكون داخل قائمة alias المولّدة (إغلاق اللواحق في aliasSql).
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const norm = (v) => db.prepare(`SELECT ${statusNormSql('?')} AS s`).get(v).s;
  assert.equal(norm('غائب الفجر غائب الفجر'), 'غائب الفجر غائب', 'تطبيع SQL للتكرار المركّب اتغير');
  assert.equal(norm('حاضر الفجر حاضر الفجر'), 'حاضر الفجر حاضر', 'تطبيع SQL لتكرار الحضور اتغير');
});

test('حارس الخطة 09:56: إغلاق aliasSql للمفردة وSQL نام بدري ودور fullwidth ومرادفات adduser', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { roleOf, roleSql } = await import('../src/bot.js');
  const db = new DatabaseSync(':memory:');
  const norm = (v) => db.prepare(`SELECT ${statusNormSql('?')} AS s`).get(v).s;
  assert.equal(norm('فاتهم الفجر'), 'فاتهم', 'تجريد SQL للغياب الجماعي اتغير');
  assert.equal(norm('نام بدري'), '\u0001', 'نام بدري حُسمت غيابًا في SQL وهي ملتبسة');
  assert.equal(norm('صحي متأخر'), '\u0001', 'صحي متأخر حُسمت حضورًا في SQL وهي ملتبسة');
  assert.equal(norm('حاضر متأخر'), 'حاضر', 'حاضر متأخر انكسرت في SQL');
  assert.equal(norm('نام عن الصبح'), 'نام', 'لاحقة الصبح غائبة من SQL');
  const role = (v) => db.prepare(`SELECT ${roleSql('?')} AS s`).get(v).s;
  assert.equal(roleOf('ａｄｍｉｎ'), 'admin', 'دور fullwidth فقد التسجيل');
  assert.equal(roleOf('admin.'), 'admin', 'دور منقّط فقد التسجيل');
  assert.equal(role('ａｄｍｉｎ'), 'admin', 'توأم SQL للدور fullwidth مختلف');
  assert.equal(role('admin.'), 'admin', 'توأم SQL للدور المنقّط مختلف');
  db.close();
  // مرادفات دور/مركّب كلمتين كانت تُبتلع في الاسم وتمنح viewer (مراجعة 09:56)
  for (const cmd of ['/adduser 999101 أحمد مساعد', '/adduser 999102 أحمد helper', '/adduser 999103 أحمد guest', '/adduser 999104 أحمد مشرف عام', '/adduser 999105 أحمد مشاهد فقط']) {
    const fake = fakeDb();
    const sent = [];
    const fetchFn = async (url, opts) => {
      sent.push({ method: String(url).split('/').pop(), body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 999 } } }), { headers: { 'content-type': 'application/json' } });
    };
    await handleUpdate({ message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Math.floor(Date.now() / 1000), text: cmd } },
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
    assert.ok(!fake.writes.some((w) => /INSERT INTO telegram_users/.test(w.sql)), cmd + ' كتبت رغم التباس الدور');
  }
});

test('حارس الخطة 10:26: هوية مكررة معزولة ودور خفي واظهار بلا همزة', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE telegram_users (telegram_id INTEGER, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER)");
  db.exec("INSERT INTO telegram_users VALUES (555,'أ','admin',1,1,1),(555,'ب','viewer',1,0,1),(666,'ج','admin\u200B',1,1,1),(777,'د','ａｄｍｉｎ',1,1,1)");
  const wrap = (sql) => ({ bind(...a) { this.a = a; return this; },
    async first() { return db.prepare(sql).get(...(this.a ?? [])) ?? null; },
    async all() { return { results: db.prepare(sql).all(...(this.a ?? [])) }; } });
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare: wrap } };
  assert.equal(await getBotUser(env, 555), null, 'هوية مكررة منحت صلاحية بأول صف');
  assert.equal((await getBotUser(env, 666))?.role, 'admin', 'دور بمحرف خفي خُفّض صامتًا');
  const { reminderRecipients } = await import('../src/reminders.js');
  const ids = await reminderRecipients(env);
  assert.ok(ids.includes(666) && ids.includes(777), 'مشرف خفي/fullwidth بلا تذكير: ' + ids);
  assert.ok(!ids.includes(555), 'هوية مكررة وصلها تذكير');
  const s = await getSettings({ DB: { prepare: () => ({ bind() { return this; }, async all() { return { results: [{ key: 'showTable', value: 'اظهار' }, { key: 'showStreaks', value: 'اخفاء' }] }; } }) } });
  assert.equal(s.showTable, true, 'اظهار بلا همزة أخفت الجدول');
  assert.equal(s.showStreaks, false, 'اخفاء بلا همزة لم تُخفِ');
  assert.equal(nameKeyOf('Salim'), nameKeyOf('Salım'), 'ı توأم بلا مميّز');
  assert.equal(nameKeyOf('Layla'), nameKeyOf('łayla'), 'ł توأم بلا مميّز');
});

test('حارس الخطة 11:26: تاريخ يتيم خام لا يخرج للمشاهدين ولا اللوج وسر قصير يُحجب', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('PRAGMA foreign_keys = OFF'); db.exec('PRAGMA ignore_check_constraints = ON');
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('SECRET-XYZ',77,'present'),('__proto__',78,'present'),('2027-01-02',79,'present')").run();
  db.exec('PRAGMA ignore_check_constraints = OFF');
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? [])); return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const logs = []; const orig = console.error; console.error = (...a) => logs.push(a.join(' '));
  let board; try { board = await getBoardData({ DB }); } finally { console.error = orig; }
  assert.equal(board.orphanRecordDates['SECRET-XYZ'], undefined, 'تاريخ يتيم خام خرج في الحمولة');
  assert.equal(board.orphanRecordDates['2027-01-02'], 1, 'يتيم صالح التاريخ ضاع');
  assert.ok(!logs.join('\n').includes('SECRET-XYZ'), 'تاريخ يتيم خام اتطبع في اللوج');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'Ab3xY9' }, 'xx Ab3xY9 yy'), '«محجوب»', 'سر 6 محارف أفلت من الحجب');
  assert.equal(scrubSecrets({ ADMIN_TOKEN: 'K7zq' }, 'K7zq'), '«محجوب»', 'سر 4 محارف أفلت من الحجب');
  assert.match(readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'), /v\.length >= 4 && \(\(foldSecret\(v\)\.length >= 4/, 'حد إبرة الحجب اترفع عن 4 (طفرة M4)');
  db.close();
});

test('حارس الخطة 11:56: حد الاختبارات 682 مثبّت في الأسطح الثلاثة', async () => {
  const { readFileSync } = await import('node:fs');
  const pages = readFileSync(new URL('../../.github/workflows/pages.yml', import.meta.url), 'utf8');
  assert.match(pages, /FAJR_MIN_TESTS: "682"/, 'حد الاختبارات في pages.yml تغير');
});

test('حارس الخطة 11:56: موقّع محاط ببياض وشرطة –/— مجهولان في SQL كـJS وإجابة all القديمة تسمّي التاريخ', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { normalizeStatus } = await import('../../shared/streaks.js');
  const db = new DatabaseSync(':memory:');
  for (const v of [' -1 ', '\t-0\t', ' -١ ', 'غير – حاضر', 'حاضر — أكيد']) {
    assert.equal(normalizeStatus(v), null, `${JSON.stringify(v)} يقين في JS`);
    const n = db.prepare(`SELECT ${statusNormSql('?')} AS n`).get(v).n;
    assert.ok(!['1', '0', '١', 'حاضر', 'غير حاضر'].includes(n), `${JSON.stringify(v)} يقين في SQL: ${n}`);
  }
  assert.equal(db.prepare(`SELECT ${statusNormSql('?')} AS n`).get('غير - حاضر').n, 'غير حاضر', 'فاصل الشرطة العادية اتكسر');
  db.close();
  const fake = fakeDb();
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(options?.body ?? '{}').text, chat: { id: JSON.parse(options?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  await handleUpdate(
    { callback_query: { id: 'cb-all-old', from: { id: 999 }, data: 'all:2026-12-22', message: { message_id: 12, chat: { id: 999, type: 'private' } } } },
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: fake.DB }, fetchFn);
  const answer = calls.find((c) => c.url.endsWith('/answerCallbackQuery'));
  assert.match(answer?.body.text ?? '', /2026-12-22.*مش النهاردة/, 'إجابة all ليوم فات بلا تسمية تاريخ');
});

test('حارس الخطة 12:26: مميّز مزوّر بلاحقة لون بشرة أو # وسر مجمّع بقطع 5', () => {
  for (const name of ['أحمد (#2) 🌙', 'أحمد (#2)\u{1F3FD}', 'أحمد (#2) #']) {
    const labels = displayLabels([{ id: 1, name }, { id: 2, name: 'أحمد' }]);
    assert.ok(labels.get('1').endsWith('(#1)'), 'مزوّر فلت بلا مميّز حقيقي: ' + labels.get('1'));
  }
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: 'abcdefghijklmnop' }, ['abcde', 'fghij', 'klmno', 'p']), true, 'سر مجمّع بقطع 5+5+5+1 فلت');
  assert.equal(containsJoinedSecret({ ADMIN_TOKEN: 'abcdefghijklmnop' }, ['عنوان', 'أحمد', 'سليم']), false, 'أسماء سليمة حُجبت');
});
