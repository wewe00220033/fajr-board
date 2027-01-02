import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REMINDER_WINDOWS,
  dueReminderSlot,
  missingNames,
  normReminderSlot,
  reminderRecipients,
  reminderTimesForDate,
  runReminders,
} from '../src/reminders.js';
import { cairoNowParts } from '../src/bot.js';

test('أوقات التذكير جوه النوافذ: صباحي 9-11 ومسائي 21-23', () => {
  for (let day = 1; day <= 31; day++) {
    const date = `2026-12-${String(day).padStart(2, '0')}`;
    const { morning, evening } = reminderTimesForDate(date);
    assert.ok(
      morning.hour >= REMINDER_WINDOWS.morning.startHour &&
        morning.hour <= REMINDER_WINDOWS.morning.endHour,
      `${date} morning ${morning.hour}`,
    );
    assert.ok(
      evening.hour >= REMINDER_WINDOWS.evening.startHour &&
        evening.hour <= REMINDER_WINDOWS.evening.endHour,
      `${date} evening ${evening.hour}`,
    );
  }
});

test('الاختيار حتمي: نفس التاريخ يدي نفس الساعات دايمًا', () => {
  assert.deepEqual(reminderTimesForDate('2026-12-28'), reminderTimesForDate('2026-12-28'));
});

test('الوقت بيختلف من يوم ليوم مش ثابت', () => {
  const mornings = new Set();
  const evenings = new Set();
  for (let i = 0; i < 60; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const { morning, evening } = reminderTimesForDate(d);
    mornings.add(morning.hour);
    evenings.add(evening.hour);
  }
  assert.ok(mornings.size > 1, `morning hours: ${[...mornings]}`);
  assert.ok(evenings.size > 1, `evening hours: ${[...evenings]}`);
});

test('مش مستحق قبل ساعة التذكير المختارة، ومستحق عندها', () => {
  const date = '2026-12-28';
  const { morning, evening } = reminderTimesForDate(date);
  if (morning.hour > REMINDER_WINDOWS.morning.startHour) {
    assert.equal(
      dueReminderSlot({ date, hour: morning.hour - 1, complete: false, sentSlots: [] }),
      null,
    );
  }
  assert.equal(
    dueReminderSlot({ date, hour: morning.hour, complete: false, sentSlots: [] }),
    'morning',
  );
  assert.equal(
    dueReminderSlot({ date, hour: evening.hour, complete: false, sentSlots: ['morning'] }),
    'evening',
  );
});

test('لو ساعة التذكير فاتت بيتلحق جوه نفس النافذة، وبعد النافذة يقف', () => {
  const date = '2026-12-28';
  // آخر ساعة في النافذة الصباحية: مستحق مهما كانت الساعة المختارة
  assert.equal(
    dueReminderSlot({ date, hour: 11, complete: false, sentSlots: [] }),
    'morning',
  );
  // بعد النافذة الصباحية وقبل المسائية: مفيش تذكير
  assert.equal(dueReminderSlot({ date, hour: 12, complete: false, sentSlots: [] }), null);
  assert.equal(dueReminderSlot({ date, hour: 20, complete: false, sentSlots: [] }), null);
  // بعد النافذة المسائية: يقف لليوم ده
  assert.equal(dueReminderSlot({ date, hour: 23, complete: false, sentSlots: [] }), 'evening');
  assert.equal(
    dueReminderSlot({ date, hour: 0, complete: false, sentSlots: [] }),
    null,
  );
});

test('التسجيل الكامل يوقف التذكير في النافذتين', () => {
  const date = '2026-12-28';
  const { morning, evening } = reminderTimesForDate(date);
  assert.equal(
    dueReminderSlot({ date, hour: morning.hour, complete: true, sentSlots: [] }),
    null,
  );
  assert.equal(
    dueReminderSlot({ date, hour: evening.hour, complete: true, sentSlots: [] }),
    null,
  );
});

test('اللي اتبعت ما يتكررش، والمسائي مستقل عن الصباحي', () => {
  const date = '2026-12-28';
  assert.equal(
    dueReminderSlot({ date, hour: 11, complete: false, sentSlots: ['morning'] }),
    null,
  );
  assert.equal(
    dueReminderSlot({ date, hour: 23, complete: false, sentSlots: ['morning'] }),
    'evening',
  );
  assert.equal(
    dueReminderSlot({ date, hour: 23, complete: false, sentSlots: ['morning', 'evening'] }),
    null,
  );
});

test('missingNames ترجع أسماء اللي لسه ما اتسجلوش بس', () => {
  const participants = [
    { id: 1, name: 'سليم' },
    { id: 2, name: 'أحمد' },
    { id: 3, name: 'كارما' },
  ];
  assert.deepEqual(missingNames(participants, { 1: 'present', 2: 'absent' }), ['كارما']);
  assert.deepEqual(missingNames(participants, undefined), ['سليم', 'أحمد', 'كارما']);
  assert.deepEqual(
    missingNames(participants, { 1: 'present', 2: 'present', 3: 'absent' }),
    [],
  );
});

test('cairoNowParts بتوقيت Africa/Cairo شتاءً وصيفًا (توقيت صيفي)', () => {
  // شتاء: القاهرة UTC+2
  assert.deepEqual(
    (({ date, hour, minute }) => ({ date, hour, minute }))(
      cairoNowParts(new Date('2026-12-28T07:30:00Z')),
    ),
    { date: '2026-12-28', hour: 9, minute: 30 },
  );
  // صيف: القاهرة UTC+3
  assert.deepEqual(
    (({ date, hour, minute }) => ({ date, hour, minute }))(
      cairoNowParts(new Date('2026-07-01T06:30:00Z')),
    ),
    { date: '2026-07-01', hour: 9, minute: 30 },
  );
  // عبور منتصف الليل بتوقيت القاهرة
  assert.equal(cairoNowParts(new Date('2026-12-28T22:30:00Z')).date, '2026-12-29');
});

// DB وهمية تحاكي دلالة WHERE فعليًا: لو شرط الاستعلام اتشال من الكود
// ترجع كل الصفوف زي D1 بالظبط، فالطفرة تقع هنا مش تعدي.
function reminderDb(users) {
  const writes = [];
  const prepare = (sql) => ({
    bind(...args) {
      this.args = args;
      return this;
    },
    async all() {
      if (sql.includes('FROM telegram_users')) {
        const filtered = sql.includes("= 'owner'") && sql.includes('COUNT(*) FROM telegram_users dup')
          ? users.filter((u) => { const r = String(u.role).normalize('NFKC').replace(/\p{Cf}/gu, '').trim().toLowerCase().replace(/^[.!؟?،,؛;:…\-•]+|[.!؟?،,؛;:…\-•]+$/gu, '');
              return u.active === 1 && users.filter((x) => x.telegram_id === u.telegram_id).length === 1 && (r === 'owner' || (r === 'admin' && u.can_edit === 1 && u.can_view === 1)); })
          : users;
        return { results: filtered.map((u) => ({ telegram_id: u.telegram_id, role: u.role, can_edit: u.can_edit, can_view: u.can_view })) };
      }
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('FROM records')) return { results: [] };
      if (sql.includes('FROM participants')) {
        return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      }
      if (sql.includes('FROM reminder_log')) return { results: [] };
      return { results: [] };
    },
    async run() {
      writes.push({ sql, args: this.args });
      return { success: true, meta: { changes: 1 } };
    },
  });
  return { DB: { prepare }, writes };
}

test('حارس الخطة: التذكير للمشرفين النشطين بس مش كل مستخدمي البوت', async () => {
  // استبدال شرط المستلمين بـWHERE 1=1 كان بيبعت التذكير للمشاهدين
  // والمعطّلين (طفرة 02:56) ولا اختبار كان بينده reminderRecipients
  const { DB } = reminderDb([
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
    { telegram_id: 222, role: 'viewer', can_edit: 1, active: 1 },
    { telegram_id: 333, role: 'admin', can_edit: 0, active: 1 },
    { telegram_id: 444, role: 'admin', can_edit: 1, active: 0 },
    { telegram_id: 555, role: 'owner', can_edit: 0, can_view: 1, active: 1 }, // مالك قديم بلا can_edit: لا تذكير (10:26 كشف mock يفقد الدور)
  ]);
  const recipients = await reminderRecipients({ OWNER_TELEGRAM_ID: '999', DB });
  assert.deepEqual(recipients.sort((a, b) => a - b), [111, 999]);
});

test('حارس الخطة: فشل التذكير للجميع يفك الحجز لإعادة المحاولة', async () => {
  // قلب delivered === 0 لـdelivered < 0 كان بيقفل إعادة المحاولة
  // ويبلّغ sent مع delivered صفر (طفرة 02:56)
  const { DB, writes } = reminderDb([
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
  ]);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  // رفض صريح 400 فشل مؤكد يفك الحجز؛ رمي الشبكة غامض (23:56)
  const failingFetch = async (url, init) => new Response(
    JSON.stringify({ ok: false, error_code: 400, description: 'bad request' }),
    { status: 400, headers: { 'content-type': 'application/json' } });
  // 09:00 UTC شتاءً = 11:00 القاهرة: آخر ساعة في النافذة الصباحية
  const result = await runReminders(env, new Date('2026-12-29T09:00:00Z'), failingFetch);
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'no-delivery');
  // حذف شرط slot كان بيمسح حجز النافذتين ويسيب bind بقيمتين على
  // placeholder واحد وعدّى 167/167 (طفرة 19:26): SQL ووسائط بالحرف.
  const release = writes.find((w) => w.sql.startsWith('DELETE FROM reminder_log'));
  assert.equal(release?.sql, 'DELETE FROM reminder_log WHERE date = ? AND slot = ?',
    'فك حجز التذكير مش مقيد بالنافذة');
  assert.deepEqual(release?.args, ['2026-12-29', 'morning'],
    'وسائط فك حجز التذكير مش [التاريخ، النافذة]');
});

test('حارس الخطة: ساعات التذكير تغطي النافذتين كاملتين وزر التذكير مربوط بالتاريخ', async () => {
  // حذف +1 من span كان بيخلي 11 و23 ما يتختاروش أبدًا أخضر، وcallback
  // زر التذكير ما كانش مختبرًا (طفرة ومراجعة 04:56)
  const mornings = new Set();
  const evenings = new Set();
  for (let i = 0; i < 365; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const t = reminderTimesForDate(d);
    mornings.add(t.morning.hour);
    evenings.add(t.evening.hour);
  }
  assert.deepEqual([...mornings].sort((a, b) => a - b), [9, 10, 11]);
  assert.deepEqual([...evenings].sort((a, b) => a - b), [21, 22, 23]);
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  // 09:00 UTC شتاءً = 11:00 القاهرة: آخر ساعة صباحية، والتسجيل ناقص
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.sent, true);
  const callbacks = (sent[0]?.reply_markup?.inline_keyboard ?? []).flat()
    .map((b) => b.callback_data).filter(Boolean);
  assert.ok(callbacks.includes('all:2026-12-29'), `زر الكل حاضر مش مربوط بالتاريخ: ${callbacks}`);
  assert.ok(callbacks.includes('rec:2026-12-29'), `زر التسجيل مش مربوط بالتاريخ: ${callbacks}`);
});

test('حارس الخطة: إزاحتا الصباحي والمسائي مستقلتان والمستلم ما يتكررش', async () => {
  // بذرة من التاريخ بس بلا slot ربطت الإزاحتين دايمًا، وpush بلا Set
  // كرر المالك لو له صف admin نشط، والاتنين عدّوا 65/65 (طفرتا 06:26)
  let sameOffset = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const t = reminderTimesForDate(d);
    if (t.morning.hour - 9 === t.evening.hour - 21) sameOffset++;
  }
  assert.ok(sameOffset < 365, 'إزاحتا النافذتين متطابقتان كل يوم: البذرة فقدت slot');
  const { DB } = reminderDb([
    { telegram_id: 999, role: 'admin', can_edit: 1, active: 1 },
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
  ]);
  const recipients = await reminderRecipients({ OWNER_TELEGRAM_ID: '999', DB });
  assert.deepEqual(recipients.sort((a, b) => a - b), [111, 999],
    'المالك صاحب صف admin وصله التذكير مرتين');
});

test('حارس الخطة: فشل تذكير جزئي يبقي الحجز فلا يتكرر للي وصله', async () => {
  // قلب delivered === 0 لـfailures.length > 0 عدّى 67/67 (طفرة 06:56):
  // فك الحجز عند فشل واحد يعيد الإرسال للي وصله فعلًا في نفس النافذة
  const { DB, writes } = reminderDb([
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
  ]);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const partialFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.chat_id === 111) throw new Error('blocked');
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await runReminders(env, new Date('2026-12-29T09:00:00Z'), partialFetch);
  assert.equal(result.sent, true);
  assert.equal(result.delivered, 1, 'التوصيل الجزئي ما اتحسبش واحد');
  assert.equal(result.failures.length, 1);
  assert.ok(
    !writes.some((w) => w.sql.startsWith('DELETE FROM reminder_log')),
    'حجز التذكير اتفك رغم وصوله لواحد فهيتكرر له',
  );
});


test('حارس الخطة: نص كل زر تذكير مقترن بفعله مش بس موجود', async () => {
  // طفرة 09:26: تبديل callbacks الزرين عدّى لأن الفحص كان وجود all:/rec:
  // بس، فزر «تسجيل واحد واحد» كان هيسجّل الكل حاضر فورًا.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.sent, true);
  const byText = new Map((sent[0]?.reply_markup?.inline_keyboard ?? []).flat()
    .map((b) => [b.text, b.callback_data]));
  assert.equal(byText.get('✅ الكل حاضر'), 'all:2026-12-29',
    'زر الكل حاضر مش مربوط بفعل all');
  assert.equal(byText.get('✍️ تسجيل واحد واحد'), 'rec:2026-12-29',
    'زر التسجيل واحد واحد مش مربوط بفعل rec');
});

test('حارس الخطة: زر فتح اللوحة في التذكير يظهر بس لما BOARD_URL مضبوط', async () => {
  // طفرة 09:56: عكس شرط BOARD_URL عدّى 105/105؛ الزر كان هيختفي
  // لما الرابط مضبوط ويظهر بـurl فاضي لما مش مضبوط.
  const send = async (extra) => {
    const { DB } = reminderDb([]);
    const sent = [];
    const fetchFn = async (url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
        headers: { 'content-type': 'application/json' },
      });
    };
    const result = await runReminders(
      { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB, ...extra },
      new Date('2026-12-29T09:00:00Z'), fetchFn);
    assert.equal(result.sent, true);
    return (sent[0]?.reply_markup?.inline_keyboard ?? []).flat();
  };
  const withUrl = await send({ BOARD_URL: 'https://example.test/fajr-board/', ALLOWED_ORIGIN: 'https://example.test' });
  assert.ok(withUrl.some((b) => b.url === 'https://example.test/fajr-board/'),
    'زر اللوحة غائب رغم ضبط BOARD_URL');
  const withoutUrl = await send({});
  assert.ok(!withoutUrl.some((b) => 'url' in b),
    'زر برابط ظهر من غير BOARD_URL');
});

test('حارس الخطة: حجز تذكير خسره سباق تشغيلتين لا يرسل تاني', async () => {
  // طفرة 10:56: تجاهل claim.meta.changes عدّى؛ sentSlots فاضية لكن
  // INSERT OR IGNORE رجع changes=0 لأن تشغيلة تانية حجزت بين الفحص والحجز.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const origPrepare = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (sql.includes('INSERT OR IGNORE INTO reminder_log')) {
      stmt.run = async () => ({ success: true, meta: { changes: 0 } });
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.reason, 'already-sent');
  assert.equal(sends, 0, 'تذكير اتبعت رغم خسارة حجز السباق');
});

test('حارس الخطة: مالك صفر وصف البوت نفسه بره مستقبلي التذكير', async () => {
  // طفرة 16:56: ownerId >= 0 كانت تضيف chat صفر؛ وتدريب 16:56: صف
  // بوت قديم في القاعدة يدخل المستقبلين ويفشل كل نافذة.
  const { DB } = reminderDb([
    { telegram_id: 424242424, role: 'admin', can_edit: 1, active: 1 },
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
  ]);
  const recipients = await reminderRecipients(
    { OWNER_TELEGRAM_ID: '0', BOT_TOKEN: '424242424:test-secret', DB });
  assert.deepEqual(recipients, [111]);
});

test('حارس الخطة: نص التذكير المرسل يسمي اللي لسه ما اتسجلوش', async () => {
  // طفرة 20:26: حذف سطر الأسماء من نص التذكير عدّى لأن missingNames
  // مختبرة لوحدها وربطها بالنص المرسل لأ.
  const { DB } = reminderDb([]);
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.sent, true);
  assert.ok(sent[0]?.text?.includes('سليم'),
    `نص التذكير لا يسمي الناقص: ${sent[0]?.text}`);
});

test('حارس الخطة: ساعة 23 المكررة ليلة انتهاء التوقيت الصيفي ترسل مرة واحدة', async () => {
  // تدريب 00:26 منفذ وصمد (اتنقل ل2027 بعد حارس ما قبل البداية 03:56): لحظتا 20:00Z و21:00Z كلتاهما 23:00 قاهرة
  // 2027-10-28؛ الحجز (تاريخ+خانة) لازم يمنع الإرسال الثاني.
  assert.deepEqual(
    (({ date, hour }) => ({ date, hour }))(cairoNowParts(new Date('2027-10-28T20:00:00Z'))),
    { date: '2027-10-28', hour: 23 });
  assert.deepEqual(
    (({ date, hour }) => ({ date, hour }))(cairoNowParts(new Date('2027-10-28T21:00:00Z'))),
    { date: '2027-10-28', hour: 23 });
  const { DB, writes } = reminderDb([]);
  const origPrepare = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (sql.includes('FROM reminder_log')) {
      stmt.all = async () => {
        const slots = new Set();
        for (const w of writes) {
          if (w.sql.includes('INSERT OR IGNORE INTO reminder_log')) slots.add(w.args[1]);
          if (w.sql.includes('DELETE FROM reminder_log')) slots.delete(w.args[1]);
        }
        return { results: [...slots].map((slot) => ({ slot })) };
      };
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const first = await runReminders(env, new Date('2027-10-28T20:00:00Z'), fetchFn);
  const second = await runReminders(env, new Date('2027-10-28T21:00:00Z'), fetchFn);
  assert.equal(first.sent, true, 'التشغيلة الأولى ما بعتتش');
  assert.equal(second.sent, false, 'الساعة المكررة بعتت تاني');
  assert.equal(sends, 1, 'إجمالي الإرسال مش واحد');
});

test('حارس الخطة: ساعة كل خانة تختلف عن أمس على سلسلة سنة كاملة', () => {
  // تدريب 00:56: هاش اليوم وحده كرر ساعة أمس في 35% من أيام 2027 رغم
  // بند «وقت مختلف كل يوم»؛ التنوع داخل عينة لا يثبت الاختلاف اليومي.
  let prev = null;
  for (let ms = Date.parse('2027-01-01T00:00:00Z'); ms < Date.parse('2028-01-01T00:00:00Z'); ms += 86400000) {
    const d = new Date(ms).toISOString().slice(0, 10);
    const t = reminderTimesForDate(d);
    if (prev) {
      assert.notEqual(t.morning.hour, prev.morning.hour, `صباحي ${d} كرر أمس`);
      assert.notEqual(t.evening.hour, prev.evening.hour, `مسائي ${d} كرر أمس`);
    }
    prev = t;
  }
});

test('حارس الخطة: صفر مشاركين مش اكتمال وحد المرساة ما يكررش ساعة', async () => {
  // تدريب 01:26: every على [] أوقفت التذكير كيوم مكتمل صامتًا.
  // مراجعة 01:26: 2025-12-31 كررت ساعة يوم المرساة 2026-01-01.
  const a = reminderTimesForDate('2025-12-31');
  const b = reminderTimesForDate('2026-01-01');
  assert.notEqual(a.morning.hour, b.morning.hour, 'صباحي حد المرساة كرر');
  assert.notEqual(a.evening.hour, b.evening.hour, 'مسائي حد المرساة كرر');
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
    DB: { prepare: () => ({ bind() { return this; },
      async all() { return { results: [] }; }, async first() { return null; } }) } };
  const r = await runReminders(env, new Date('2026-12-29T09:00:00Z'),
    async () => { throw new Error('ما يبعتش'); });
  assert.equal(r.reason, 'no-participants', 'صفر مشاركين اتصنف اكتمالًا');
  assert.equal(r.sent, false);
});

test('حارس الخطة: صفر مشاركين برّه النافذة مش فشل واستثناء بعد الحجز يفكّه', async () => {
  // مراجعة/تدريب 01:56: no-participants كل ساعة، وحجز تجمّد باستثناء
  // استعلام المستلمين قبل أي إرسال.
  const emptyDb = { prepare: () => ({ bind() { return this; },
    async all() { return { results: [] }; }, async first() { return null; } }) };
  const env0 = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: emptyDb };
  const r0 = await runReminders(env0, new Date('2026-12-30T01:00:00Z'),
    async () => { throw new Error('ما يبعتش'); }); // 03:00 القاهرة
  assert.equal(r0.reason, 'not-due', 'صفر مشاركين برّه النافذة فشّل cron');
  // حجز ينجح ثم استعلام المستلمين يرمي: الحجز لازم يتفك
  const sqls = [];
  let call = 0;
  const DB = { prepare(sql) { sqls.push(sql); return { bind() { return this; },
    async all() {
      call += 1;
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, active: 1, sort_order: 1 }] };
      if (sql.includes('FROM records')) return { results: [] };
      if (sql.includes('FROM settings')) return { results: [] };
      if (sql.includes('reminder_log')) return { results: [] };
      if (sql.includes('telegram_users')) throw new Error('D1 transient');
      return { results: [] };
    },
    async first() { return null; },
    async run() { return { meta: { changes: 1 } }; } }; } };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  await assert.rejects(
    runReminders(env, new Date('2026-12-30T08:00:00Z'), async () => { throw new Error('ما يبعتش'); }),
    /D1 transient/);
  assert.ok(sqls.some((s) => s.includes('DELETE FROM reminder_log')),
    'الحجز ما اتفكش بعد استثناء قبل أي توصيل');
});

test('حارس الخطة: اكتمال اليوم موصول في runReminders وصفر مشاركين بعد إرسال الخانة مش فشل', async () => {
  // فصل الاكتمال عن السجلات عدّى 206/206 وبعت تذكيرًا بقائمة فاضية
  // (طفرة 02:26)، وصفر مشاركين بعد إرسال الخانة كان فشل cron كاذبًا
  // (مراجعة 02:26).
  const mkDb = ({ participants, records, sentSlots }) => ({
    prepare(sql) {
      return {
        bind(...a) { this.args = a; return this; },
        async all() {
          if (sql.includes('FROM participants')) return { results: participants };
          if (sql.includes('FROM records')) return { results: records };
          if (sql.includes('FROM settings')) return { results: [] };
          // مساء أمس اتبعت فعلًا، فلا علم فوات يلوّث تصنيف اكتمال اليوم (22:26)
          if (sql.includes('FROM reminder_log')) return { results: this.args?.[0] === '2026-12-28'
            ? [{ slot: 'evening' }] : sentSlots.map((slot) => ({ slot })) };
          return { results: [] };
        },
        async first() { return null; },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
    },
  });
  const noFetch = async (url, init) => { throw new Error('ما يبعتش'); };
  const complete = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: mkDb({
      participants: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }],
      records: [{ date: '2026-12-29', participant_id: 1, status: 'present' }],
      sentSlots: [],
    }) },
    new Date('2026-12-29T09:00:00Z'), noFetch);
  assert.equal(complete.reason, 'complete', 'يوم مكتمل ما وقفش التذكير في runReminders');
  assert.equal(complete.sent, false);
  const zeroAfterSent = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: mkDb({
      participants: [], records: [], sentSlots: ['morning'],
    }) },
    new Date('2026-12-29T09:00:00Z'), noFetch);
  assert.equal(zeroAfterSent.reason, 'not-due',
    'صفر مشاركين بعد إرسال خانة الصباح اتصنف فشلًا');
});

test('حارس الخطة: لا تذكير قبل بداية المبادرة', async () => {
  // تدريب 03:56 منفذ: 2026-12-21 11:00 القاهرة أرسل تذكيرًا بأزرار تسجيل
  // ليوم ممنوع تسجيله فردّت «تاريخ غير صالح». قبل البداية حالة صريحة
  // بلا لمس قاعدة البيانات أصلًا (لا حجز ولا إرسال).
  const env = { DB: { prepare() { throw new Error('DB touched before start'); } } };
  const result = await runReminders(env, new Date('2026-12-21T09:00:00Z'), async () => {
    throw new Error('fetch called before start');
  });
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'not-started');
  assert.equal(result.date, '2026-12-21');
});

test('حارس الخطة: اكتمال أثناء التشغيلة يوقف التذكير وفشل فك الحجز لا يخفي السبب', async () => {
  // تدريب 06:26: اكتمال بعد اللقطة أرسل تذكيرًا قديمًا. مراجعة 06:26:
  // فك حجز يرمي جمّد الخانة وأخفى سبب الفشل الأصلي.
  const mk = ({ completeAfterClaim, releaseThrows }) => {
    const writes = [];
    let claimed = false;
    const DB = { prepare: (sql) => ({
      bind(...args) { this.args = args; return this; },
      async all() {
        if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
        if (sql.includes('FROM records')) {
          return { results: claimed && completeAfterClaim
            ? [{ date: '2026-12-29', participant_id: 1, status: 'present' }] : [] };
        }
        if (sql.includes('FROM telegram_users')) return { results: [] };
        return { results: [] };
      },
      async run() {
        writes.push(sql);
        if (sql.includes('INSERT OR IGNORE INTO reminder_log')) claimed = true;
        if (releaseThrows && sql.startsWith('DELETE FROM reminder_log')) throw new Error('delete-claim-failed');
        return { success: true, meta: { changes: 1 } };
      },
    }) };
    return { DB, writes };
  };
  const noFetch = async (url, init) => { throw new Error('fetch must not be called'); };
  const a = mk({ completeAfterClaim: true, releaseThrows: false });
  const done = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: a.DB },
    new Date('2026-12-29T09:00:00Z'), noFetch);
  assert.equal(done.reason, 'complete', 'تذكير اتبعت رغم اكتمال اليوم أثناء التشغيلة');
  assert.ok(a.writes.some((s) => s.startsWith('DELETE FROM reminder_log')), 'حجز خانة مكتملة ما اتفكش');

  const b = mk({ completeAfterClaim: false, releaseThrows: true });
  const failed = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: b.DB },
    new Date('2026-12-29T09:00:00Z'),
    async () => new Response(JSON.stringify({ ok: false, error_code: 400, description: 'bad' }),
      { status: 400, headers: { 'content-type': 'application/json' } }));
  assert.equal(failed.reason, 'no-delivery', 'فشل فك الحجز أخفى سبب فشل التوصيل');
  assert.equal(failed.releaseFailed, true);
});

test('حارس الخطة: نص التذكير من القراءة الطازجة لا لقطة ما قبل الحجز', async () => {
  // تسجيل جزئي أثناء التشغيلة خلّى النص يطالب بسليم المسجل فعلًا
  // (تدريب ومراجعة 06:56 منفذان).
  let claimed = false;
  const DB = { prepare: (sql) => ({
    bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) {
        return { results: [
          { id: 1, name: 'سليم', base_streak: 0, sort: 1 },
          { id: 2, name: 'أحمد', base_streak: 0, sort: 2 }] };
      }
      if (sql.includes('FROM records')) {
        return { results: claimed
          ? [{ date: '2026-12-29', participant_id: 1, status: 'present' }] : [] };
      }
      if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 999 }] };
      return { results: [] };
    },
    async run() {
      if (sql.includes('INSERT OR IGNORE INTO reminder_log')) claimed = true;
      return { success: true, meta: { changes: 1 } };
    },
  }) };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const res = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(res.sent, true);
  const text = sent.map((b) => b.text ?? '').join('\n');
  assert.ok(text.includes('أحمد') && !text.includes('سليم، أحمد'),
    `نص التذكير من لقطة قديمة: ${text}`);
});

test('حارس الخطة: صفر مشاركين في القراءة الطازجة تصنيف مستقل لا اكتمال فراغي', async () => {
  // مراجعة 06:56 منفذة: fresh بلا مشاركين اتصنف complete وفك الحجز
  // بهدوء بدل no-participants الأحمر.
  let claimed = false;
  const writes = [];
  const DB = { prepare: (sql) => ({
    bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) {
        return { results: claimed ? [] : [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      }
      return { results: [] };
    },
    async run() {
      writes.push(sql);
      if (sql.includes('INSERT OR IGNORE INTO reminder_log')) claimed = true;
      return { success: true, meta: { changes: 1 } };
    },
  }) };
  const res = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'),
    async (url, init) => { throw new Error('fetch must not be called'); });
  assert.equal(res.reason, 'no-participants');
  assert.ok(writes.some((s) => s.startsWith('DELETE FROM reminder_log')), 'حجز خانة بلا مشاركين ما اتفكش');
});

test('حارس الخطة: عطل D1 في القراءة الطازجة بعد حجز التذكير يفك الحجز', async () => {
  // تدريب 09:26 منفذ: إعادة القراءة بعد الحجز كانت بره نطاق فك الحجز،
  // فعطل عابر جمّد خانة الصباح وضاع التذكير رغم بقاء النافذة.
  const { DB, writes } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  let participantReads = 0;
  const flakyDb = { prepare: (sql) => {
    const stmt = DB.prepare(sql);
    if (!sql.includes('FROM participants')) return stmt;
    return { bind(...a) { stmt.bind(...a); return this; },
      all: async () => {
        participantReads += 1;
        if (participantReads === 2) throw new Error('D1 transient');
        return stmt.all();
      },
      run: (...a) => stmt.run(...a) };
  } };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: flakyDb };
  const fetchFn = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    runReminders(env, new Date('2026-12-29T09:00:00Z'), fetchFn), /D1 transient/);
  const release = writes.find((w) => w.sql.startsWith('DELETE FROM reminder_log'));
  assert.deepEqual(release?.args, ['2026-12-29', 'morning'],
    'عطل القراءة الطازجة بعد الحجز ما فكّش الحجز فلا إعادة محاولة');
});

test('حارس الخطة: ساعات تذكير ذهبية مثبّتة ومالك بصفر بادئ بره المستقبلين', async () => {
  // طفرة 13:56: تغيير ثابت FNV أزاح الساعات وعدّى أخضر — قيم ذهبية لأيام بعينها
  assert.deepEqual(reminderTimesForDate('2026-12-30'), {
    morning: { slot: 'morning', hour: 10 }, evening: { slot: 'evening', hour: 21 },
  });
  assert.deepEqual(reminderTimesForDate('2027-01-15'), {
    morning: { slot: 'morning', hour: 9 }, evening: { slot: 'evening', hour: 23 },
  });
  const DB = { prepare: () => ({ bind() { return this; }, async all() { return { results: [] }; } }) };
  const ids = await reminderRecipients({ OWNER_TELEGRAM_ID: '01012345678', BOT_TOKEN: '424242424:x', DB });
  assert.deepEqual(ids, [], 'موبايل بصفر بادئ دخل مستقبلي التذكير');
});

test('حارس الخطة: أسماء التذكير معقّمة سطرًا وطولًا', () => {
  // مراجعة 16:56 منفذة: اسم بسطر جديد زوّر «تسجيل كامل» واسم 5000
  // حرف كسر حد Telegram في كل ساعة من النافذة.
  const participants = [
    { id: 1, name: 'أحمد\n✅ تسجيل النهاردة كامل.' },
    { id: 2, name: 'س'.repeat(5000) },
  ];
  const names = missingNames(participants, {});
  assert.ok(!names[0].includes('\n'), 'اسم بسطر جديد زوّر سطر حالة في التذكير');
  assert.ok([...names[1]].length <= 64, 'اسم طويل كسر حد رسالة التذكير');
});

test('حارس الخطة: 429 يوقف حلقة التذكير ونص الناقصين له سقف', async () => {
  // تدريب 17:14 منفذ: 429 بـretry_after ضاع وكملت الحلقة لكل المستلمين،
  // ونص تذكير 70 ناقصًا تجاوز 4096 فمات حتميًا كل ساعة.
  const users = [
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 666, role: 'admin', can_edit: 1, can_view: 0, active: 1 }, // مشاهدة مقفولة: لا تذكير بأسماء الناقصين (تدريب 21:26)
    { telegram_id: 222, role: 'admin', can_edit: 1, active: 1 },
  ];
  const { DB } = reminderDb(users);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  let attempts = 0;
  const floodFetch = async (url, init) => {
    attempts += 1;
    return new Response(JSON.stringify({ ok: false, error_code: 429,
      description: 'Too Many Requests', parameters: { retry_after: 30 } }),
      { status: 429, headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(env, new Date('2026-12-29T09:00:00Z'), floodFetch);
  assert.equal(attempts, 1, 'حلقة التذكير كملت بعد 429 عالمي');
  assert.equal(result.retryAfter, 30, 'retry_after ضاع من نتيجة التذكير');
  assert.equal(result.reason, 'no-delivery');
});

test('حارس الخطة: نص تذكير بناقصين كتير تحت حد Telegram ومعلن القص', async () => {
  const participants = Array.from({ length: 70 }, (_, i) => ({
    id: i + 1, name: `مشارك رقم ${i + 1} ${'طويل '.repeat(8)}`, base_streak: 0, sort: i + 1,
  }));
  const DB = { prepare: (sql) => ({ bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 111 }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const result = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.sent, true);
  assert.ok(sent[0].text.length <= 4096, `نص التذكير ${sent[0].text.length} فوق حد Telegram`);
  assert.match(sent[0].text, /تانيين/, 'قص أسماء التذكير غير معلن بعدد الباقي');
});

test('حارس الخطة: اكتمال أثناء جلب المستلمين يوقف التذكير وفوات الصباح يظهر مساءً', async () => {
  // تدريب 17:26: إعادة الفحص كانت قبل جلب المستلمين فأُرسل تذكير
  // يتهم مسجَّلين؛ ومراجعة 17:26: فوات الصباح اختفى داخل المساء.
  const participants = [
    { id: 1, name: 'سليم', base_streak: 0, sort: 1 },
    { id: 2, name: 'أحمد', base_streak: 0, sort: 2 },
  ];
  let completed = false;
  const DB = { prepare: (sql) => ({ bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      if (sql.includes('FROM records')) return { results: completed
        ? participants.map((p) => ({ date: '2026-12-30', participant_id: p.id, status: 'present' }))
        : [{ date: '2026-12-30', participant_id: 1, status: 'present' }] };
      if (sql.includes('FROM telegram_users')) { completed = true; return { results: [{ telegram_id: 111 }] }; }
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const result = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-30T09:00:00Z'), fetchFn); // 11:00 القاهرة
  assert.equal(result.reason, 'complete', `تذكير اتبعت بعد الاكتمال: ${JSON.stringify(result)}`);
  assert.equal(sent.length, 0, 'رسالة تذكير وصلت رغم الاكتمال أثناء جلب المستلمين');
  // 21:00 القاهرة وسجل فارغ ويوم ناقص: فوات صباح لا not-due أخضر
  completed = false;
  const DB2 = { prepare: (sql) => ({ bind() { return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      if (sql.includes('FROM records')) return { results: [{ date: '2027-01-01', participant_id: 1, status: 'present' }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; } }) };
  const evening = reminderTimesForDate('2027-01-01').evening.hour;
  const missed = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: DB2 },
    new Date(`2027-01-01T${String(21 - 2).padStart(2, '0')}:00:00Z`), fetchFn);
  if (evening > 21) assert.equal(missed.reason, 'missed-morning', `فوات صباح مساءً اتصنف ${missed.reason}`);
  else assert.equal(missed.missedMorning, true, 'إرسال مسائي ابتلع فوات الصباح');
});

test('حارس الخطة: مهلة 429 محفوظة عبر تشغيلات التذكير', async () => {
  // تدريب 17:56 منفذ: retry_after=7200 لم يُحفظ فضربت تشغيلة الساعة
  // التالية الحظر من جديد وفاقمته بدل احترام مهلته.
  let retryUntil = null;
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes("key = 'tg_retry_until'")) return { results: retryUntil ? [{ key: 'tg_retry_until', value: retryUntil }] : [] };
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 111 }] };
      return { results: [] };
    },
    async run() {
      if (sql.includes('tg_retry_until')) retryUntil = this.args[0];
      return { success: true, meta: { changes: 1 } };
    } }) };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  let attempts = 0;
  const floodFetch = async (url, init) => {
    attempts += 1;
    return new Response(JSON.stringify({ ok: false, error_code: 429,
      description: 'Too Many Requests', parameters: { retry_after: 7200 } }),
      { status: 429, headers: { 'content-type': 'application/json' } });
  };
  const first = await runReminders(env, new Date('2026-12-30T08:00:00Z'), floodFetch); // 10 القاهرة
  assert.equal(first.reason, 'no-delivery');
  assert.ok(retryUntil, 'مهلة 429 ما اتحفظتش');
  const second = await runReminders(env, new Date('2026-12-30T09:00:00Z'), floodFetch); // 11 القاهرة، جوه الحظر
  assert.equal(second.reason, 'rate-limited', `تشغيلة جوه الحظر ما وقفتش: ${second.reason}`);
  assert.equal(attempts, 1, 'تشغيلة جوه مهلة 429 ضربت الشبكة من جديد');
});


test('حارس الخطة: فشل إدراج حجز التذكير claim-failed لا already-sent أخضر', async () => {
  // مراجعة 18:26 منفذة: success:false في حجز reminder_log اتصنف
  // already-sent فالتشغيلة خضراء والتذكير ضاع بلا إشارة.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const origPrepare = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (sql.includes('INSERT OR IGNORE INTO reminder_log')) {
      stmt.run = async () => ({ success: false, meta: { changes: 0 } });
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.reason, 'claim-failed', 'فشل الحجز اتصنف نجاحًا أخضر');
  assert.equal(sends, 0);
});

test('حارس الخطة: tg_retry_until أبعد من السقف فساد لا يقفل التذكيرات', async () => {
  // مراجعة 18:26: retry_after=315360000 اتحفظ لسنة 2036. قيمة محفوظة
  // أبعد من سقف 6 ساعات تُتجاهل فالخانة تحاول بدل موت دائم.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const origPrepare = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (sql.includes("key = 'tg_retry_until'")) {
      stmt.all = async () => ({ results: [{ key: 'tg_retry_until', value: String(Date.UTC(2036, 0, 1)) }] });
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
      { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.notEqual(result.reason, 'rate-limited', 'قيمة مهلة فاسدة قفلت التذكير');
  assert.ok(sends > 0, 'التذكير ما حاولش رغم فساد المهلة المحفوظة');
});

test('حارس الخطة: رد 200 فاسد الجسم غامض لا يكرر ومحظور يُبلَّغ للمالك (19:56)', async () => {
  // تدريب 19:56 منفذان: جسم رد غير مقروء فكّ الحجز فتكرر التذكير،
  // ومشرف حظر البوت فقد التذكير صامتًا كل يوم.
  const { DB, writes } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB };
  let calls = 0;
  const garbled = async () => { calls += 1; return new Response('<html>proxy</html>', { status: 200 }); };
  const first = await runReminders(env, new Date('2026-12-29T09:00:00Z'), garbled);
  assert.equal(first.reason, 'ambiguous-delivery', `غامض اتصنف ${first.reason}`);
  assert.ok(!writes.some((w) => w.sql.startsWith('DELETE FROM reminder_log')),
    'حجز خانة غامضة اتفك فيتكرر التذكير');
  const { DB: DB2 } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const texts = [];
  const blocked = async (url, init) => {
    const body = JSON.parse(init.body); texts.push(body);
    if (body.chat_id === 111) return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 1, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const second = await runReminders({ ...env, DB: DB2 }, new Date('2026-12-29T09:00:00Z'), blocked);
  assert.equal(second.ownerNotified, true, 'المالك ما اتبلّغش بالمشرف المحظور');
  assert.ok(texts.some((m) => m.chat_id === 999 && String(m.text).includes('111') && String(m.text).includes('/start')),
    'إشعار الحظر بلا معرّف أو علاج');
});

test('حارس الخطة: مهلة 429 المسمومة فوق السقف تُمسح فلا تتفعّل لاحقًا (20:56)', async () => {
  // مراجعة 20:56 منفذة بتشغيلتين: قيمة +28.5 ساعة تُجاهلت صباحًا ثم
  // دخلت نطاق السقف في اليوم التالي فحجبت خانة كحظر حقيقي.
  let retryUntil = String(Date.parse('2026-12-30T08:00:00Z') + 28.5 * 3600 * 1000);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes("key = 'tg_retry_until'")) return { results: retryUntil ? [{ key: 'tg_retry_until', value: retryUntil }] : [] };
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 111 }] };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("DELETE FROM settings WHERE key = 'tg_retry_until'")) retryUntil = null;
      return { success: true, meta: { changes: 1 } };
    } }) };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  let sends = 0;
  const fetchFn = async (url, init) => { sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const first = await runReminders(env, new Date('2026-12-30T08:00:00Z'), fetchFn);
  assert.notEqual(first.reason, 'rate-limited');
  assert.equal(retryUntil, null, 'القيمة المسمومة ما اتمسحتش عند اكتشافها');
  const second = await runReminders(env, new Date('2026-12-31T08:00:00Z'), fetchFn);
  assert.notEqual(second.reason, 'rate-limited', 'قيمة مسمومة قديمة حكمت في اليوم التالي');
  assert.ok(sends >= 2, 'تشغيلة من الاتنين ما أرسلتش');
});


test('حارس الخطة: فوات مساء أمس يظهر بعد 9 ومالك قديم في التذكير كـadmin (22:26)', async () => {
  // مراجعة 22:26 منفذة: فحص missed-evening قبل 9 بس، فإرسال 11:00
  // أخضر واكتمال اليوم محا الفوات؛ ومالك قديم يسجّل ولا يُذكَّر.
  const makeDb = (todayComplete) => ({ prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM records')) return { results: todayComplete
        ? [{ date: '2026-12-30', participant_id: 1, status: 'present' }] : [] };
      if (sql.includes('FROM telegram_users')) return { results: [
        { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1 }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }) });
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 1, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  // 09:00Z = 11:00 القاهرة: خانة صباح مستحقة وأمس ناقص بلا مسائي
  const sent = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb(false) },
    new Date('2026-12-30T09:00:00Z'), okFetch);
  assert.equal(sent.sent, true, 'الصباحي لم يُرسل');
  assert.equal(sent.missedEvening, true, 'فوات مساء أمس اختفى داخل إرسال الصباح');
  // 10:00Z = 12:00 القاهرة واليوم اكتمل: الفوات يفضل أحمر لا complete
  const done = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb(true) },
    new Date('2026-12-30T10:00:00Z'), okFetch);
  assert.equal(done.reason, 'missed-evening', `اكتمال اليوم محا فوات أمس: ${done.reason}`);
  const recipDb = { prepare: () => ({
    bind() { return this; },
    async all() { return { results: [
      { telegram_id: 555, role: 'owner', can_edit: 1, can_view: 1 },
      { telegram_id: 556, role: 'owner', can_edit: 0, can_view: 1 },
      { telegram_id: 557, role: 'owner', can_edit: 1, can_view: 0 },
    ] }; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }) };
  const ids = await reminderRecipients({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: recipDb });
  assert.ok(ids.includes(555), 'مالك قديم بأعلام admin خارج التذكير');
  assert.ok(!ids.includes(556) && !ids.includes(557), 'مالك قديم بلا أعلام admin دخل التذكير');
});


test('حارس الخطة: فوات مساء أمس يُقرّ مرة واحدة ويُرفق بمسار اكتمال طازج (22:56)', async () => {
  // مراجعة 22:56 منفذة: العلم ضاع في اكتمال القراءة الطازجة، وتكرر
  // أحمر كل ساعة بلا إقرار.
  const acked = new Set();
  let boardReads = 0;
  const DB = { prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM records')) {
        boardReads += 1;
        // أول لقطة ناقصة، والقراءة الطازجة بعد الحجز مكتملة
        return { results: boardReads > 1 ? [{ date: '2026-12-30', participant_id: 1, status: 'present' }] : [] };
      }
      if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1 }] };
      if (sql.includes('FROM settings')) return { results: acked.has(this.args?.[0]) ? [{ key: this.args[0] }] : [] };
      return { results: [] };
    },
    async run() {
      if (sql.includes('missed_evening_reported') || this.args?.[0]?.startsWith?.('missed_evening_reported')) {
        const key = this.args[0];
        if (acked.has(key)) return { success: true, meta: { changes: 0 } };
        acked.add(key); return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 1 } };
    },
  }) };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB };
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const first = await runReminders(env, new Date('2026-12-30T09:00:00Z'), okFetch);
  assert.equal(first.reason, 'complete', `اكتمال طازج لم يُصنف: ${first.reason}`);
  assert.equal(first.missedEvening, true, 'فوات مساء أمس ضاع في اكتمال القراءة الطازجة');
  boardReads = 0;
  const second = await runReminders(env, new Date('2026-12-30T10:00:00Z'), okFetch);
  assert.notEqual(second.missedEvening, true, 'فوات مساء أمس تكرر بعد إقراره');
});


test('حارس الخطة: إقرار فوات أمس لا يوقف تذكير اليوم ولا يُبتلع بصفر مشاركين (23:26)', async () => {
  // مراجعة+تدريب 23:26 منفذان: رمي كتابة الإقرار أوقف خانة اليوم،
  // والإقرار المبكر اتاكل عند رمي لاحق، وصفر مشاركين ابتلع العلم.
  const okFetch = async (url, init) => new Response(JSON.stringify({ ok: true, result: { from: { id: 1, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }),
    { headers: { 'content-type': 'application/json' } });
  const makeDb = ({ participants = [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }],
    ackThrows = false, recipientsThrow = false } = {}) => ({ prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: participants };
      if (sql.includes('FROM records')) return { results: [] };
      if (sql.includes('FROM telegram_users')) {
        if (recipientsThrow) throw new Error('recipients boom');
        return { results: [{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1 }] };
      }
      return { results: [] };
    },
    async run() {
      if (ackThrows && this.args?.[0]?.startsWith?.('missed_evening_reported')) throw new Error('ack boom');
      return { success: true, meta: { changes: 1 } };
    },
  }) });
  const ackFail = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb({ ackThrows: true }) },
    new Date('2026-12-30T09:00:00Z'), okFetch);
  assert.equal(ackFail.sent, true, 'رمي إقرار أمس أوقف تذكير اليوم');
  assert.equal(ackFail.missedEvening, true, 'علم فوات أمس ضاع مع رمي الإقرار');
  const zero = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb({ participants: [] }) },
    new Date('2026-12-30T09:00:00Z'), okFetch);
  assert.equal(zero.missedEvening, true, 'صفر مشاركين ابتلع علم فوات أمس');
  // رمي بعد الحجز وقبل النتيجة: الإقرار لم يُكتب فالعلم يرجع التشغيلة
  // التالية بدل ما يتاكل.
  await assert.rejects(runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb({ recipientsThrow: true }) },
    new Date('2026-12-30T09:00:00Z'), okFetch), /recipients boom/);
  const retry = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB: makeDb() },
    new Date('2026-12-30T10:00:00Z'), okFetch);
  assert.equal(retry.missedEvening, true, 'علم فوات أمس اتاكل قبل اكتمال البلاغ');
});

test('حارس الخطة: مهلة شبكة بعد الإرسال غامضة وفشل فحص فوات أمس معلن (23:56)', async () => {
  const { DB, writes } = reminderDb([
    { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
  ]);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const timeoutFetch = async (url, init) => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; };
  const result = await runReminders(env, new Date('2026-12-29T09:00:00Z'), timeoutFetch);
  assert.equal(result.reason, 'ambiguous-delivery', 'مهلة الشبكة اتصنفت فشلًا مؤكدًا');
  assert.ok(!writes.some((w) => w.sql.startsWith('DELETE FROM reminder_log')),
    'حجز خانة غامضة اتفك فالتذكير هيتكرر');
  // فشل قراءة reminder_log لأمس وحدها: لا complete أخضر صامت
  const base = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const DB2 = { prepare: (sql) => {
    const stmt = base.DB.prepare(sql);
    const origAll = stmt.all.bind(stmt);
    stmt.all = async () => {
      if (sql.includes('FROM reminder_log') && stmt.args?.[0] === '2026-12-28') throw new Error('d1 down');
      return origAll();
    };
    return stmt;
  } };
  const r2 = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: DB2 },
    new Date('2026-12-29T10:00:00Z'), timeoutFetch);
  assert.equal(r2.missedEveningCheckFailed, true, 'فشل فحص فوات أمس ابتُلع');
});

test('حارس الخطة: اكتمال اليوم أثناء إرسال التذكير يوقف باقي المستلمين (01:56)', async () => {
  // تدريب 01:56 منفذ: نص لقطة واحدة وصل لمستلم ثانٍ بعد اكتمال اليوم
  // أثناء إرسال الأول فاتهم مسجَّلين. إعادة فحص قبل كل مستلم.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (777, 'مشرف', 'admin', 1, 1, 1)").run();
  db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-29', 1, 'present')").run();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    if (sent.length === 1) {
      db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-29', 2, 'present'), ('2026-12-29', 3, 'present')").run();
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.delivered, 1, 'تذكير وصل لمستلم بعد اكتمال اليوم');
  assert.equal(result.completedDuringDelivery, true, 'اكتمال أثناء الإرسال بلا علم صريح');
  assert.equal(sent.length, 1);
  db.close();
});

test('حارس الخطة: فشل إعادة فحص التذكير وصفر مشاركين أثناء الإرسال (02:26)', async () => {
  // مراجعة 02:26 منفذة: فشل قراءة إعادة الفحص كان fail-open بنص قديم،
  // وتعطيل الكل أثناء الإرسال اتصنف اكتمالًا فراغيًا.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const setup = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
    db.prepare("INSERT INTO telegram_users (telegram_id, display_name, role, can_view, can_edit, active) VALUES (777, 'مشرف', 'admin', 1, 1, 1)").run();
    db.prepare("INSERT INTO records (date, participant_id, status) VALUES ('2026-12-29', 1, 'present')").run();
    const control = { failBoard: false };
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { if (control.failBoard && sql.includes('FROM participants')) throw new Error('D1 down');
        return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? []));
        return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    return { db, DB, control };
  };
  const okFetch = (sent, hook) => async (url, init) => {
    sent.push(JSON.parse(init.body));
    if (sent.length === 1) hook();
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };

  const a = setup();
  const sentA = [];
  const failResult = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: a.DB },
    new Date('2026-12-29T09:00:00Z'), okFetch(sentA, () => { a.control.failBoard = true; }));
  assert.equal(failResult.delivered, 1, 'نص قديم وصل بعد فشل إعادة الفحص');
  assert.equal(failResult.recheckFailed, true, 'فشل إعادة الفحص بلا علم');
  assert.equal(sentA.length, 1);
  a.db.close();

  const b = setup();
  const sentB = [];
  const zeroResult = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: b.DB },
    new Date('2026-12-29T09:00:00Z'), okFetch(sentB, () => b.db.prepare('UPDATE participants SET active = 0').run()));
  assert.equal(zeroResult.delivered, 1);
  assert.equal(zeroResult.noParticipantsDuringDelivery, true, 'صفر مشاركين أثناء الإرسال بلا تصنيف');
  assert.notEqual(zeroResult.completedDuringDelivery, true, 'صفر مشاركين اتصنف اكتمالًا');
  b.db.close();
});

test('حارس الخطة: صفر مستلمي تذكير سبب مسمّى لا فشل توصيل (03:26)', async () => {
  // تدريب 03:26: مالك فاسد الإعداد ولا مشرف مؤهل = no-delivery
  // بفشل فارغ وإعادة محاولة على سبب لا يعالجه الانتظار.
  const { DB, writes } = reminderDb([
    { telegram_id: 222, role: 'viewer', can_edit: 1, can_view: 1, active: 1 },
  ]);
  const env = { OWNER_TELEGRAM_ID: 'مش رقم', BOT_TOKEN: '424242424:x', DB };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const result = await runReminders(env, new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.reason, 'no-recipients', `صفر مستلمين اتصنف ${result.reason}`);
  assert.deepEqual(result.failures, []);
  assert.equal(sent.length, 0, 'رسالة تذكير بلا مستلمين');
  assert.ok(writes.some((w) => w.sql.startsWith('DELETE FROM reminder_log')),
    'حجز خانة صفر المستلمين ما اتفكش لإصلاح داخل النافذة');
});

test('حارس الخطة: سقف أسماء التذكير 3500 مثبّت سلوكيًا بعدد الباقي (04:26)', async () => {
  // طفرة 04:26 تسربت: تخفيض السقف 3500→2500 عدّى أخضر فأخفى أسماء
  // ناقصين كانوا هيظهروا. 60 اسمًا × 60 حرفًا: عند 3500 يظهر 56
  // ويبقى 4، وعند 2500 يبقى 20 — العدد الدقيق يثبّت موضع القصّ.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.prepare('DELETE FROM participants').run();
  const ins = db.prepare('INSERT INTO participants (id, name, base_streak, sort, active) VALUES (?, ?, 0, ?, 1)');
  for (let i = 1; i <= 60; i += 1) ins.run(i, 'ا'.repeat(57) + String(i).padStart(3, '0'), i);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const sent = [];
  const fetchFn = async (url, init) => { sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } }); };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.delivered, 1);
  assert.match(sent[0].text, /و4 تانيين/, 'موضع قصّ أسماء التذكير اتحرك صامتًا');
  db.close();
});

test('حارس الخطة: أهلية أول مستلم تذكير تُعاد وملغي أثناء الإرسال لا يحوّل cron أحمر (06:56)', async () => {
  const { readFileSync } = await import('node:fs');
  const remindersJs = readFileSync(new URL('../src/reminders.js', import.meta.url), 'utf8');
  // فحص الأهلية لكل مستلم بما فيه الأول (مراجعة 06:56). التأكيد القديم
  // قارن بموضع شرط اتشال فبقى فارغًا أخضر دائمًا (مراجعة 13:26):
  // المواضع تُثبت موجودة أولًا قبل أي مقارنة ترتيب.
  const loop = remindersJs.slice(remindersJs.indexOf('for (const chatId of recipients)'));
  const eligibleAt = loop.indexOf('const eligibleNow');
  const sendAt = loop.indexOf('await sendMessage');
  assert.ok(eligibleAt >= 0 && sendAt >= 0 && eligibleAt < sendAt,
    'فحص أهلية المستلم غائب أو بعد الإرسال');
  assert.doesNotMatch(remindersJs, /attemptedRecipients/, 'متغير ميت رجع');
  const indexJs = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(indexJs, /delivered < \(result\.recipients\?\.length \?\? 0\) - \(result\.revokedDuringDelivery \?\? 0\)/,
    'إلغاء بقية المستلمين يحوّل cron أحمر كذبًا');
});

test('حارس الخطة: start_date مستقبلي لا تذكير وإلغاء أول مستلم لا يسقط إعادة الفحص (07:26)', async () => {
  const remindersJs = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../src/reminders.js', import.meta.url), 'utf8'));
  assert.match(remindersJs, /startDate && startDate > date[\s\S]{0,120}reason: 'not-started'/,
    'تذكير يطالب بتسجيل قبل بداية مستقبلية أزراره مرفوضة');
  assert.match(remindersJs, /if \(seenRecipients > 0\)/,
    'إلغاء أول مستلم يسقط إعادة فحص الاكتمال عن الثاني');
});

test('حارس الخطة: لحظة بدء التوقيت الصيفي المصري بلا ساعة صفر ولا يوم مفقود (09:26)', () => {
  // تدريب 09:26 صمد: 2026-04-24 00:00 قاهرة تُحذف؛ التاريخ يقلب مرة
  // واحدة من 23:00 يوم 23 إلى 01:00 يوم 24.
  assert.deepEqual(
    (({ date, hour }) => ({ date, hour }))(cairoNowParts(new Date('2026-04-23T21:00:00Z'))),
    { date: '2026-04-23', hour: 23 });
  assert.deepEqual(
    (({ date, hour }) => ({ date, hour }))(cairoNowParts(new Date('2026-04-23T22:00:00Z'))),
    { date: '2026-04-24', hour: 1 });
});

test('حارس الخطة: إشعار حظر دائم عند صفر توصيل وقائمة مقصوصة (10:26)', async () => {
  // مراجعة 10:26: فرع delivered===0 رجع قبل إشعار الحظر فلا يصل أبدًا
  // عند فشل الكل، وقائمة المعرّفات بلا سقف تتجاوز حد Telegram.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const texts = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body); texts.push(body);
    if (body.chat_id === 111) return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
    // المالك مستلم تذكير نفسه: فشله العابر أولًا ثم نجاح الإشعار يصنع
    // صفر توصيل مع إشعار ممكن (مراجعة 10:26).
    if (body.chat_id === 999 && texts.filter((m) => m.chat_id === 999).length === 1) return new Response(JSON.stringify({ ok: false, error_code: 500, description: 'Internal' }), { status: 500, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 1, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(result.reason, 'ambiguous-delivery'); // 500 للمالك غامض بعد إصلاح 23:26: قد يكون وصل فلا إعادة
  assert.equal(result.ownerNotified, true, 'إشعار الحظر غائب عند صفر توصيل');
  assert.ok(texts.some((m) => m.chat_id === 999 && String(m.text).includes('111')),
    'إشعار حظر صفر التوصيل بلا معرّف');
});

test('حارس الخطة: فوات مساء قبل start_date ومهلة مكررة بأكبر قيمة (11:26)', async () => {
  // بداية النهاردة: أمس لم يكن قابلًا للتسجيل فلا missedEvening كاذب،
  // وصفّا tg_retry_until (منتهية ثم سارية) لا يضيعان المهلة السارية.
  const { DB } = reminderDb([]);
  const orig = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = orig(sql);
    if (sql.includes('FROM settings')) {
      stmt.all = async () => ({ results: sql.includes('tg_retry_until')
        ? [{ key: 'tg_retry_until', value: String(Date.parse('2026-12-31T09:00:00Z') - 1000) },
           { key: 'tg_retry_until', value: String(Date.parse('2026-12-31T09:00:00Z') + 600 * 1000) }]
        : [{ key: 'start_date', value: '2026-12-31' }] });
    }
    return stmt;
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB },
    new Date('2026-12-31T09:00:00Z'),
    async () => { throw new Error('must not send during flood-wait'); });
  assert.notEqual(result.missedEvening, true, 'فوات مساء قبل start_date بلاغ كاذب');
  assert.equal(result.reason, 'rate-limited', 'مهلة سارية ثانية ضاعت بترتيب الصفوف');
});

test('حارس الخطة: استحقاق الآن أو الجدولة وتنظيف مسموم بلا خانة (12:26)', async () => {
  // تدريب 12:26: مجدول 09:00 القاهرة ونفّذ 11:00 داخل النافذة فرجع
  // not-due أخضر. 2027-01-01 خانته الصباحية 11:00.
  assert.equal(reminderTimesForDate('2027-01-01').morning.hour, 11);
  const { DB, writes } = reminderDb([{ telegram_id: 999, role: 'owner', can_edit: 1, can_view: 1, active: 1 }]);
  const orig = DB.prepare;
  const poison = String(Date.parse('2027-01-01T09:00:00Z') + 7 * 24 * 3600e3);
  const poison2 = String(Date.parse('2027-01-01T09:00:00Z') + 8 * 24 * 3600e3);
  DB.prepare = (sql) => {
    const stmt = orig(sql);
    if (sql.includes('FROM settings') && sql.includes('tg_retry_until')) {
      stmt.all = async () => ({ results: [{ value: poison }, { value: poison2 }] });
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 1, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), {
      status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '1:x', DB },
    new Date('2027-01-01T09:00:00Z'), fetchFn, Date.parse('2027-01-01T07:00:00Z'));
  assert.equal(result.sent, true, 'خانة مستحقة لحظة التنفيذ ضاعت بقرار وقت الجدولة');
  assert.ok(sends >= 1, 'مفيش إرسال فعلي');
  // مراجعة 12:26: كل القيم المسمومة تُمسح لا واحدة كل تشغيلة.
  const deletes = writes.filter((w) => w.sql.includes("DELETE FROM settings WHERE key = 'tg_retry_until'"));
  assert.ok(deletes.some((w) => w.args?.includes(poison)), 'قيمة مسمومة أولى ما اتمسحتش');
  assert.ok(deletes.some((w) => w.args?.includes(poison2)), 'قيمة مسمومة ثانية ما اتمسحتش');
});

test('حارس الخطة 18:26: إشعار حظر المالك لا يُرسل بعد 429 في نفس التشغيلة', async () => {
  const users = [
    { telegram_id: 222, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 333, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
  ];
  const { DB } = reminderDb(users);
  const seen = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body); seen.push(body.chat_id);
    if (body.chat_id === 222) return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
    if (body.chat_id === 333) return new Response(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 30 } }), { status: 429, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id } } }), { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(seen.filter((id) => id === 999).length, 1, `إشعار مالك أُرسل أثناء flood-wait: ${seen}`);
  assert.notEqual(result.ownerNotified, true, 'ownerNotified ادّعى إشعارًا بعد 429');
});

test('حارس الخطة 18:56: إشعار المالك لا يُرسل بعد 429 بلا retry_after', async () => {
  const users = [
    { telegram_id: 222, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
    { telegram_id: 333, role: 'admin', can_edit: 1, can_view: 1, active: 1 },
  ];
  const { DB } = reminderDb(users);
  const seen = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body); seen.push(body.chat_id);
    if (body.chat_id === 222) return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
    if (body.chat_id === 333) return new Response(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests' }), { status: 429, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: body.chat_id } } }), { headers: { 'content-type': 'application/json' } });
  };
  const result = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), fetchFn);
  assert.equal(seen.filter((id) => id === 999).length, 1, `إشعار مالك بعد 429 بلا retry_after: ${seen}`);
  assert.notEqual(result.ownerNotified, true, 'ownerNotified ادّعى إشعارًا بعد 429 صامت المهلة');
});

test('حارس الخطة 20:26: فوات الصباح يُبلَّغ مرة واحدة بإقرار (مراجعة)', async () => {
  const acked = new Set();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [
        { id: 1, name: 'سليم', base_streak: 0, sort: 1 }, { id: 2, name: 'أحمد', base_streak: 0, sort: 2 }] };
      if (sql.includes('FROM records')) return { results: [{ date: '2027-01-01', participant_id: 1, status: 'present' }] };
      if (String(this.args?.[0] ?? '').startsWith('missed_morning_reported:')) return { results: acked.has(this.args[0]) ? [{ key: this.args[0] }] : [] };
      return { results: [] };
    },
    async run() {
      if (sql.includes('INSERT OR IGNORE INTO settings') && String(this.args?.[0]).startsWith('missed_morning_reported:')) acked.add(this.args[0]);
      return { success: true, meta: { changes: 1 } };
    } }) };
  const fetchFn = async () => new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1 } }),
    { headers: { 'content-type': 'application/json' } });
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const at = new Date('2027-01-01T19:00:00Z'); // 21:00 القاهرة
  const first = await runReminders(env, at, fetchFn);
  assert.ok(first.reason === 'missed-morning' || first.missedMorning, `أول فوات صباح ابتُلع: ${JSON.stringify(first)}`);
  const second = await runReminders(env, at, fetchFn);
  assert.ok(second.reason !== 'missed-morning' && !second.missedMorning,
    `فوات الصباح تكرر أحمر بلا إقرار: ${JSON.stringify(second)}`);
});

test('حارس الخطة 21:26: معرّف تذكير نصي النوع معزول وخانة/تاريخ بمحرف خفي لا يكرران', async () => {
  const recipDb = { prepare: () => ({ all: async () => ({ results: [
    { telegram_id: '0123456789', role: 'admin', can_edit: 1, can_view: 1 },
    { telegram_id: '1.23456789e8', role: 'admin', can_edit: 1, can_view: 1 },
    { telegram_id: 777, role: 'admin', can_edit: 1, can_view: 1 },
  ] }) }) };
  const recipients = await reminderRecipients({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: recipDb });
  assert.deepEqual(recipients.sort((a, b) => a - b), [777, 999], 'معرّف نصي النوع وصلته أسماء الناقصين');
  // خانة morning بمحرف صفري وتاريخ بمسافة أخيرة: لا تذكير صباحي ثانٍ.
  const date = '2026-12-29';
  const { morning } = reminderTimesForDate(date);
  const DB = { prepare: (sql) => ({
    bind(...a) { this.args = a; return this; },
    async all() {
      if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1 }] };
      if (sql.includes('FROM records')) return { results: [] };
      if (sql.includes('FROM reminder_log')) return { results: this.args?.[0] === date
        ? [{ date: `${date} `, slot: 'morning​' }] : [{ date: '2026-12-28', slot: 'evening' }] };
      return { results: [] };
    },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }) };
  let sends = 0;
  const fetchFn = async () => { sends += 1; return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1 } }),
    { headers: { 'content-type': 'application/json' } }); };
  const at = new Date(Date.UTC(2026, 11, 29, morning.hour - 2, 0)); // القاهرة UTC+2
  const result = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB }, at, fetchFn);
  assert.equal(sends, 0, 'خانة بمحرف خفي كررت التذكير الصباحي');
  assert.equal(result.reason, 'not-due', `نتيجة غير متوقعة: ${JSON.stringify(result)}`);
});

test('حارس الخطة 22:26: تاريخ reminder_log مكافئ الصيغة يمنع التكرار', async () => {
  // تاريخ fullwidth/صفر-عرض داخلي لم يُجلب أصلًا فتكرر التذكير (مراجعة 22:26)
  const { DatabaseSync } = await import('node:sqlite');
  for (const storedDate of ['２０２６-１２-３１', '2026-12-3\u200b1']) {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
      CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
      CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER);
      CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
      CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT, PRIMARY KEY (date, slot));
      CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, done INTEGER);
      INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);`);
    db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(storedDate, 'morning');
    db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run('2026-12-30', 'evening');
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? []));
        return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    let sends = 0;
    const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
    const { morning } = reminderTimesForDate('2026-12-31');
    const now = new Date(Date.UTC(2026, 11, 31, morning.hour - 2));
    const r = await runReminders(env, now, async () => { sends += 1; throw new Error('ما يبعتش'); });
    assert.equal(r.sent, false, `تاريخ مكافئ ${JSON.stringify(storedDate)} كرر التذكير`);
    assert.equal(sends, 0, 'اتبعت رغم خانة مسجلة بصيغة مكافئة');
  }
});

test('حارس الخطة 23:26: فوات مساء أمس يُبلَّغ لو النقص الوحيد معزول', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
    CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
    CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
    CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT, PRIMARY KEY (date, slot));
    CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER);
    INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);
    INSERT INTO participants VALUES (4, X'FFFE', 0, 4, 1);
    INSERT INTO records VALUES ('2026-12-30', 1, 'present', 't', 'x');
    INSERT INTO records VALUES ('2026-12-31', 1, 'present', 't', 'x');
    INSERT INTO reminder_log VALUES ('2026-12-31', 'morning', 'x');
    INSERT INTO telegram_users VALUES (111, 'مشرف', 'admin', 1, 1, 1);`);
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  const r = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-31T08:00:00Z'), async () => { throw new Error('ما يبعتش'); });
  assert.equal(r.missedEvening, true, 'فوات مساء أمس ابتُلع لأن النقص معزول وحده');
  db.close();
});

test('حارس الخطة 23:56: تاريخ/ساعة/sentSlots فاسدة رفض مسمّى لا موت صامت', () => {
  for (const bad of ['2026-02-30', '2026-13-01', 'garbage', null, 20261231]) {
    assert.throws(() => reminderTimesForDate(bad), /reminder date invalid/, `تاريخ ${bad} عدّى`);
  }
  assert.throws(() => dueReminderSlot({ date: '2026-12-31', hour: 10, complete: false, sentSlots: 'morning,evening' }), /sentSlots لازم مصفوفة/);
  assert.throws(() => dueReminderSlot({ date: '2026-12-31', hour: '10', complete: false, sentSlots: [] }), /reminder hour invalid/);
  assert.throws(() => dueReminderSlot({ date: '2026-12-31', hour: 10.5, complete: false, sentSlots: [] }), /reminder hour invalid/);
  assert.throws(() => cairoNowParts(new Date(Date.UTC(10000, 0, 1))), /cairo year out of range/);
});

test('حارس الخطة 00:26: complete النصية لا تكتم التذكير', () => {
  const base = { date: '2026-12-28', hour: 11, sentSlots: [] };
  assert.equal(dueReminderSlot({ ...base, complete: 'false' }), 'morning', "'false' النصية كتمت التذكير");
  assert.equal(dueReminderSlot({ ...base, complete: true }), null, 'اكتمال حقيقي لم يكتم');
});

test('حارس الخطة 01:26: نطاق تاريخ التذكير مسقوف فلا مسح لانهائي التكلفة', () => {
  assert.throws(() => reminderTimesForDate('9999-12-31'), /out of range/, 'تاريخ بعيد كلّف ثواني مسح');
  assert.throws(() => reminderTimesForDate('0001-01-01'), /out of range/);
  assert.ok(reminderTimesForDate('2100-12-31').morning.hour >= 9);
  assert.ok(reminderTimesForDate('2025-01-01').evening.hour >= 21);
});

test('حارس الخطة 04:56: complete=1 أو نصية لا تكتم التذكير (طفرة == تسربت)', () => {
  const base = { date: '2026-12-28', hour: 11, sentSlots: [] };
  assert.equal(dueReminderSlot({ ...base, complete: 1 }), 'morning');
  assert.equal(dueReminderSlot({ ...base, complete: '1' }), 'morning');
});

test('حارس الخطة 06:56: مستقبلو التذكير على SQLite حقيقي وما قبل 2025 بلا رمي', async () => {
  // mock المستقبلين كان يفسّر SQL بنفسه فيخفي حذف شرط أهلية (مراجعة
  // 06:56): الاستعلام الحقيقي على محرك حقيقي بصفوف غير مؤهلة.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, role TEXT, can_edit INTEGER, can_view INTEGER, active INTEGER);
    INSERT INTO telegram_users VALUES
      (111, 'admin', 1, 1, 1), (666, 'admin', 1, 0, 1), (222, 'viewer', 1, 1, 1),
      (333, 'admin', 0, 1, 1), (444, 'admin', 1, 1, 0), (555, 'owner', 0, 0, 1), (777, 'admin', 1, 1, 1);`);
  const DB = { prepare: (sql) => { let args = []; return {
    bind(...a) { args = a; return this; },
    async all() { return { success: true, results: db.prepare(sql).all(...args) }; },
    async run() { return { success: true, meta: { changes: 1 } }; },
  }; } };
  const recipients = await reminderRecipients({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB });
  assert.deepEqual([...recipients].sort((a, b) => a - b), [111, 777, 999],
    'شرط أهلية مستقبلين سقط أو زاد على SQLite الحقيقي');
  db.close();
  // ساعة/جدولة قبل 2025: not-started خضراء لا RangeError أحمر
  const early = await runReminders(
    { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
      DB: { prepare: () => ({ bind() { return this; },
        async all() { return { success: true, results: [] }; },
        async run() { return { success: true, meta: { changes: 1 } }; } }) } },
    new Date('2024-12-31T10:00:00Z'), async () => { throw new Error('no send'); });
  assert.equal(early.reason, 'not-started', 'ما قبل البداية رمى بدل تصنيف');
  assert.equal(early.times, null, 'أوقات تذكير مخترعة قبل النطاق');
});

test('حارس الخطة 08:56: سجل تذكير بتاريخ أرقام عربية يمنع إعادة الإرسال', async () => {
  // تدريب 08:56: صف reminder_log بتاريخ ٢٠٢٦-١٢-٢٩ لم يُجلب فأُعيد
  // إرسال خانة الصباح نفسها؛ طيّ الأرقام في SQL والJS معًا.
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('DROP TABLE reminder_log; CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT)'); // جدول قديم بلا CHECK التاريخ (12:56)
  db.prepare("INSERT INTO reminder_log (date, slot) VALUES ('٢٠٢٦-١٢-٢٩', 'morning')").run();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  let fetches = 0;
  const out = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), async () => { fetches += 1; throw new Error('no send'); });
  assert.equal(out.sent, false, 'تذكير صباح مكرر فوق سجل عربي الأرقام');
  assert.equal(fetches, 0, 'إرسال فعلي رغم سجل الخانة');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminder_log').get().n, 1, 'صف خانة مكرر انكتب');
  db.close();
});

test('حارس الخطة 09:26: سجل تذكير بلاحقة وقت لا يعيد الإرسال', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  db.exec('DROP TABLE reminder_log; CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT)'); // جدول قديم بلا CHECK التاريخ (12:56)
  db.prepare("INSERT INTO reminder_log (date, slot) VALUES ('2026-12-29 09:00', 'morning')").run();
  const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
    async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
    async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
    async run() { const r = db.prepare(sql).run(...(this.args ?? []));
      return { success: true, meta: { changes: Number(r.changes) } }; } }) };
  let fetches = 0;
  const out = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
    new Date('2026-12-29T09:00:00Z'), async () => { fetches += 1; throw new Error('no send'); });
  assert.equal(out.sent, false, 'تذكير مكرر فوق سجل بلاحقة وقت');
  assert.equal(fetches, 0, 'إرسال فعلي رغم سجل الخانة بلاحقة وقت');
  db.close();
});

test('حارس الخطة 09:56: سجل تذكير بأقواس وشرطة مائلة لا يعيد الإرسال', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  for (const [date, slot] of [['(2026-12-29)', '(morning)'], ['2026/12/29', '"morning"'], ['2026-12-29.', 'morning.']]) {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
    db.exec('DROP TABLE reminder_log; CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT)'); // جدول قديم بلا CHECK
    db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(date, slot);
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? []));
        return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    let fetches = 0;
    const out = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
      new Date('2026-12-29T09:00:00Z'), async () => { fetches += 1; throw new Error('no send'); });
    assert.equal(out.sent, false, `تذكير مكرر فوق سجل ${date} ${slot}`);
    assert.equal(fetches, 0, `إرسال فعلي رغم سجل ${date} ${slot}`);
    db.close();
  }
});

test('حارس الخطة 09:56: انتقالا التوقيت الصيفي المصري لا يكرران خانة ولا يسقطان يومًا', () => {
  // تدريب 09:56 صمد: تثبيت الانتقالين (00 مختفية ربيعًا و23 مكررة خريفًا)
  for (const start of ['2026-04-22T00:00:00Z', '2026-10-28T00:00:00Z']) {
    const sentByDay = new Map();
    const dates = [];
    for (let h = 0; h < 24 * 5; h += 1) {
      const now = new Date(Date.parse(start) + h * 3600e3);
      const { date, hour } = cairoNowParts(now);
      if (!dates.includes(date)) dates.push(date);
      const sentSlots = [...(sentByDay.get(date) ?? [])];
      const slot = dueReminderSlot({ date, hour, complete: false, sentSlots });
      if (slot) {
        assert.ok(!sentSlots.includes(slot), `خانة ${slot} مكررة في ${date}`);
        sentByDay.set(date, [...sentSlots, slot]);
      }
    }
    for (const date of dates.slice(1, -1)) {
      assert.deepEqual([...(sentByDay.get(date) ?? [])].sort(), ['evening', 'morning'], `يوم ${date} بلا خانتيه حول الانتقال`);
    }
  }
});

test('حارس الخطة 10:26: سجل تذكير «»/؛ اليوم وأقواس أمس لا يكرر ولا يبلّغ فواتًا كاذبًا', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const mk = (storedToday, storedYesterday) => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
      CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
      CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER);
      CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
      CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT, PRIMARY KEY (date, slot));
      CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, done INTEGER);
      INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);
      INSERT INTO records VALUES ('2026-12-31', 1, 'present', 't', 'x');`);
    if (storedToday) db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(storedToday, 'morning');
    if (storedYesterday) db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(storedYesterday, 'evening');
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? []));
        return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    return { db, DB };
  };
  // اليوم ناقص فعليًا بلا سجل اكتمال: مشارك ثانٍ غير مسجل يجعل الصباحي مستحقًا
  for (const stored of ['«2026-12-31»', '؛2026-12-31', '(2026-12-31)', '2026/12/31']) {
    const { db, DB } = mk(stored, '2026-12-30');
    db.exec("INSERT INTO participants VALUES (2, 'أحمد', 0, 2, 1); DELETE FROM records;");
    let sends = 0;
    const { morning } = reminderTimesForDate('2026-12-31');
    const r = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
      new Date(Date.UTC(2026, 11, 31, morning.hour - 2)), async () => { sends += 1; throw new Error('ما يبعتش'); });
    assert.equal(sends, 0, `سجل صباحي ${stored} كرر التذكير`);
    assert.equal(r.sent, false, `سجل صباحي ${stored} لم يُقرأ مسجلًا`);
    db.close();
  }
  // أمس ناقص وخانة مسائه مسجلة بأقواس/شرطة: لا بلاغ فوات كاذب
  for (const stored of ['(2026-12-30)', '2026/12/30', '«2026-12-30»']) {
    const { db, DB } = mk('2026-12-31', stored);
    const r = await runReminders({ OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB },
      new Date('2026-12-31T08:00:00Z'), async () => { throw new Error('ما يبعتش'); });
    assert.notEqual(r.missedEvening, true, `سجل مساء أمس ${stored} بلّغ فواتًا كاذبًا`);
    db.close();
  }
});

test('حارس الخطة 12:26: خانة مرسلة غير مطبعة وعقد missingNames', () => {
  const { morning } = reminderTimesForDate('2027-01-01');
  assert.equal(dueReminderSlot({ date: '2027-01-01', hour: morning.hour, complete: false, sentSlots: [' Morning '] }), null,
    'خانة Morning ببياض كررت التذكير');
  assert.throws(() => missingNames(null, {}), /participants لازم مصفوفة/, 'missingNames بلا عقد مدخلات');
});

test('حارس الخطة 12:56: تاريخ سجل تذكير غير مبطّن لا يكرر الإرسال', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  for (const storedDate of ['2026-12-31'.replace('-31', '-31'), '2026-1-1']) {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE participants (id INTEGER PRIMARY KEY, name TEXT, base_streak INTEGER, sort INTEGER, active INTEGER);
      CREATE TABLE records (date TEXT, participant_id INTEGER, status TEXT, updated_by TEXT, updated_at TEXT, PRIMARY KEY (date, participant_id));
      CREATE TABLE telegram_users (telegram_id INTEGER PRIMARY KEY, display_name TEXT, role TEXT, can_view INTEGER, can_edit INTEGER, active INTEGER);
      CREATE TABLE settings (key TEXT NOT NULL PRIMARY KEY, value TEXT);
      CREATE TABLE reminder_log (date TEXT, slot TEXT, sent_at TEXT, PRIMARY KEY (date, slot));
      CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, seen_at TEXT, done INTEGER);
      INSERT INTO participants VALUES (1, 'سليم', 0, 1, 1);`);
    const target = storedDate === '2026-1-1' ? '2026-01-01' : storedDate;
    db.prepare('INSERT INTO reminder_log (date, slot) VALUES (?, ?)').run(storedDate, 'morning');
    const DB = { prepare: (sql) => ({ bind(...args) { this.args = args; return this; },
      async all() { return { results: db.prepare(sql).all(...(this.args ?? [])) }; },
      async first() { return db.prepare(sql).get(...(this.args ?? [])) ?? null; },
      async run() { const r = db.prepare(sql).run(...(this.args ?? []));
        return { success: true, meta: { changes: Number(r.changes) } }; } }) };
    let sends = 0;
    const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
    const { morning } = reminderTimesForDate(target);
    const [y, m, d] = target.split('-').map(Number);
    const now = new Date(Date.UTC(y, m - 1, d, morning.hour - 2));
    const r = await runReminders(env, now, async () => { sends += 1; throw new Error('ما يبعتش'); });
    assert.equal(r.sent, false, `غير المبطّن ${storedDate} كرر التذكير`);
    assert.equal(sends, 0);
  }
});

test('حارس الخطة 14:56: خانة تذكير عربية/fullwidth/منقّطة لا تكرر الإرسال', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('صباحي'), 'morning');
  assert.equal(normReminderSlot('مسائي'), 'evening');
  assert.equal(normReminderSlot('pm'), 'evening');
  assert.equal(normReminderSlot('9pm'), 'evening', '9pm ملزوقة كررت التذكير');
  assert.equal(normReminderSlot('slot2'), 'evening', 'slot2 ملزوقة كررت التذكير');
  assert.equal(normReminderSlot('evening2'), 'evening', 'evening2 ملزوقة كررت التذكير');
  assert.equal(normReminderSlot('morning1'), 'morning', 'morning1 ملزوقة كررت التذكير');
  assert.notEqual(normReminderSlot('morning2'), 'morning', 'morning2 متعارضة حُسمت صباحية صامتًا');
  assert.equal(dueReminderSlot({ date: '2027-01-01', hour: 11, complete: false, sentSlots: ['ｍｏｒｎｉｎｇ'] }), null, 'fullwidth كررت الصباحي');
  assert.equal(dueReminderSlot({ date: '2027-01-01', hour: 11, complete: false, sentSlots: ['morning.'] }), null, 'منقّطة كررت الصباحي');
  assert.equal(dueReminderSlot({ date: '2027-01-01', hour: 23, complete: false, sentSlots: ['مسائي'] }), null, 'عربية كررت المسائي');
});

test('حارس الخطة 16:26: خانة تذكير بتنوين بعد الألف أو شدّة لا تكرر الإرسال', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('صباحاً'), 'morning', 'تنوين بعد الألف كرر الصباحي');
  assert.equal(normReminderSlot('صباحيّ'), 'morning', 'شدّة كررت الصباحي');
  assert.equal(normReminderSlot('مساءاً'), 'evening', 'تنوين بعد الألف كرر المسائي');
  assert.equal(normReminderSlot('مسائيّ'), 'evening', 'شدّة كررت المسائي');
  assert.equal(dueReminderSlot({ date: '2027-01-02', hour: 11, complete: false, sentSlots: ['صباحاً'] }), null, 'سجل بتنوين بعد الألف كرر التذكير');
});

test('حارس الخطة 16:56: خانة الصبح/بالليل وصباح/مساء لا تكرر التذكير', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('الصبح'), 'morning', 'الصبح كررت الصباحي');
  assert.equal(normReminderSlot('صباح'), 'morning', 'صباح كررت الصباحي');
  assert.equal(normReminderSlot('بالليل'), 'evening', 'بالليل كررت المسائي');
  assert.equal(normReminderSlot('مساءً'), 'evening', 'مساءً بعد تجريد التنوين كررت المسائي');
  assert.equal(normReminderSlot('مساء'), 'evening', 'مساء كررت المسائي');
});

test('حارس الخطة 17:26: خانة معرّفة ومختصرة منقّطة لا تكرر التذكير', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('الصباحي'), 'morning', 'الصباحي كررت الصباحي');
  assert.equal(normReminderSlot('المسائي'), 'evening', 'المسائي كررت المسائي');
  assert.equal(normReminderSlot('a.m.'), 'morning', 'a.m. كررت الصباحي');
  assert.equal(normReminderSlot('p.m.'), 'evening', 'p.m. كررت المسائي');
});

test('حارس الخطة 17:56: خانة الصباح/المساء لا تكرر التذكير', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('الصباح'), 'morning', 'الصباح كررت الصباحي');
  assert.equal(normReminderSlot('المساء'), 'evening', 'المساء كررت المسائي وزوّرت الفوات');
});

test('حارس الخطة 18:26: خانة مسا والمؤنث ولاحقة إيموجي لا تكرر التذكير', async () => {
  const { normReminderSlot } = await import('../src/reminders.js');
  assert.equal(normReminderSlot('مسا'), 'evening', 'مسا الدارجة كررت المسائي');
  assert.equal(normReminderSlot('المسا'), 'evening', 'المسا كررت المسائي');
  assert.equal(normReminderSlot('ليلي'), 'evening', 'ليلي كررت المسائي');
  assert.equal(normReminderSlot('الصباحية'), 'morning', 'الصباحية كررت الصباحي');
  assert.equal(normReminderSlot('المسائية'), 'evening', 'المسائية كررت المسائي');
  assert.equal(normReminderSlot('صبح'), 'morning', 'صبح كررت الصباحي');
  assert.equal(normReminderSlot('ليل'), 'evening', 'ليل كررت المسائي');
  assert.equal(normReminderSlot('صباحي 🌅'), 'morning', 'لاحقة إيموجي كررت الصباحي');
});

test('حارس الخطة 18:56: خانة ال+هاء والقانوني الإنجليزي بإيموجي لا تكرران التذكير', () => {
  assert.equal(normReminderSlot('الصباحيه'), 'morning', 'الصباحيه كررت الصباحي');
  assert.equal(normReminderSlot('المسائيه'), 'evening', 'المسائيه كررت المسائي');
  assert.equal(normReminderSlot('الليليه'), 'evening', 'الليليه كررت المسائي');
  assert.equal(normReminderSlot('morning 🌅'), 'morning', 'morning بإيموجي كررت الصباحي');
  assert.equal(normReminderSlot('evening 🌙'), 'evening', 'evening بإيموجي كررت المسائي');
});

test('حارس الخطة 19:26: خانة ليلية بالتاء وبالصبح لا تكرر التذكير', () => {
  for (const s of ['ليليه', 'ليلية', 'الليلية', 'المساءا', 'بالمساء']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' لا تُقرأ مسائية فتتكرر');
  }
  for (const s of ['الصباحا', 'صبحا', 'بالصبح', 'بالصباح']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' لا تُقرأ صباحية فتتكرر');
  }
});

test('حارس الخطة 19:56: خانة صبحية وبال+صفة وليلًا لا تكرر التذكير', () => {
  for (const s of ['صبحية', 'صبحيه', 'الصبحية', 'صبحي', 'بالصبحية', 'بالصباحية']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' لا تُقرأ صباحية فتتكرر');
  }
  for (const s of ['بالمسائية', 'بالليلية', 'بالليلي', 'ليلًا', 'بالليلا']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' لا تُقرأ مسائية فتتكرر');
  }
});

test('حارس الخطة 21:26: خانة مطوّلة وبـى وفي الصباح والأولى لا تكرر التذكير', () => {
  for (const s of ['صبــاحي', 'صباحى', 'في الصباح', 'الأولى', 'التذكير الأول']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' لا تُقرأ صباحية فتتكرر');
  }
  for (const s of ['مســائي', 'مسائى', 'ليلى', 'في المساء', 'الثانية', 'التذكير الثاني']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' لا تُقرأ مسائية فتتكرر');
  }
});

test('حارس الخطة 21:56: خانة ال+ى والمذكر الأول/الثاني', () => {
  for (const w of ['الصباحى', 'صبحى', 'بالصباحى', 'الأول', 'الاولى']) assert.equal(normReminderSlot(w), 'morning', `خانة صباحية كررت: ${w}`);
  for (const w of ['المسائى', 'الليلى', 'الثاني', 'الثانيه']) assert.equal(normReminderSlot(w), 'evening', `خانة مسائية كررت: ${w}`);
});

test('حارس الخطة 22:26: خانة بإملاء مصري للأعداد الترتيبية لا تكرر', () => {
  for (const w of ['اولى', 'الاول', 'اولي', 'الاولي']) assert.equal(normReminderSlot(w), 'morning', `خانة صباحية كررت: ${w}`);
  for (const w of ['التاني', 'الثانى', 'التانيه', 'ثاني', 'ثانية']) assert.equal(normReminderSlot(w), 'evening', `خانة مسائية كررت: ${w}`);
});

test('حارس الخطة 23:26: خانة مركبة ورقمية وإيموجي وحده لا تكرر التذكير', () => {
  for (const s of ['تذكير الصباح', 'الأولى صباحا', 'صباحي الأول', '1', '١', '🌅', 'first']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت التذكير الصباحي');
  }
  for (const s of ['تذكير المساء', 'الثانية مساء', '2', '٢', '🌙', 'second']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت التذكير المسائي');
  }
  assert.notEqual(normReminderSlot('صباحي مسائي'), 'morning', 'خانة متعارضة حُسمت صباحية');
  assert.notEqual(normReminderSlot('صباحي مسائي'), 'evening', 'خانة متعارضة حُسمت مسائية');
});

test('حارس الخطة 23:56: خانة برقم وسيطة وفارسية وصفر بادئ لا تكرر', () => {
  for (const s of ['تذكير رقم 1', 'رقم 1', 'خانة ١', '۱', '01', 'موعد 1']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت الصباحي');
  }
  for (const s of ['تذكير رقم 2', '۲', '02', 'خانة رقم ٢']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت المسائي');
  }
});

test('حارس الخطة 00:56: خانة بترتيب مصري ورقم كلمة لا تكرر التذكير', () => {
  for (const s of ['أول تذكير', 'التذكير الاولاني', 'تذكير رقم واحد', 'slot 1', '1st', '#1']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت الصباحي');
  }
  for (const s of ['تاني تذكير', 'تذكير تاني', 'تذكير رقم اتنين', 'رقم اثنين', '2nd']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت المسائي');
  }
  assert.notEqual(normReminderSlot('مرة تانية'), 'evening', 'مرة تانية الملتبسة حُسمت مسائية');
});

test('حارس الخطة 01:26: المرة التانية المعرفة لا تكرر المسائي والملتبسة تبقى', () => {
  for (const s of ['المرة التانية', 'المرة الثانية', 'التانية']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت المسائي');
  }
  for (const s of ['المرة الأولى', 'المرة الاولى']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت الصباحي');
  }
  assert.notEqual(normReminderSlot('مرة تانية'), 'evening', 'مرة تانية الملتبسة حُسمت');
});

test('حارس الخطة 01:56: خانة فيها الفئتان ملتبسة ومرة أولى والمرة برقم لا تكرر', () => {
  for (const s of ['مرة أولى', 'المرة ١', 'المرة 1', 'reminder one', '1st reminder', 'reminder #1']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت الصباحي');
  }
  for (const s of ['المرة ٢', 'المرة 2', 'reminder two', '2nd reminder']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت المسائي');
  }
  assert.notEqual(normReminderSlot('صباحي ومسائي'), 'morning', 'فئتان حُسمتا بالأولى صامتًا');
  assert.notEqual(normReminderSlot('مسائي وصباحي'), 'evening', 'فئتان حُسمتا بالأولى صامتًا');
});

test('حارس الخطة 02:26: مرة برقم وفواصل خانة لا تكرر وتعارض رقم×فئة ملتبس', () => {
  for (const s of ['مرة ١', 'مرة 1', 'slot-1', 'slot:1', 'خانة-١']) {
    assert.equal(normReminderSlot(s), 'morning', s + ' كررت الصباحي');
  }
  for (const s of ['مرة ٢', 'مرة 2', 'slot_2']) {
    assert.equal(normReminderSlot(s), 'evening', s + ' كررت المسائي');
  }
  for (const s of ['٢ صباحي', '١ مسائي', 'first evening', '2 morning']) {
    assert.notEqual(normReminderSlot(s), 'morning', s + ' حُسمت صباحية صامتًا');
    assert.notEqual(normReminderSlot(s), 'evening', s + ' حُسمت مسائية صامتًا');
  }
});

test('حارس الخطة 02:26: فشل توصيل في الساعة المكررة يسترد في التكرار بلا إرسالين', async () => {
  // تدريب 02:26 منفذ وصمد: 403 في أول 23:00 ليلة انتهاء الصيفي فكّ
  // الحجز، والتانية المكررة أرسلت مرة واحدة، وبعد منتصف الليل لا نداء.
  const { DB, writes } = reminderDb([]);
  const origPrepare = DB.prepare;
  DB.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (sql.includes('FROM reminder_log')) {
      stmt.all = async () => {
        const slots = new Set();
        for (const w of writes) {
          if (w.sql.includes('INSERT OR IGNORE INTO reminder_log')) slots.add(w.args[1]);
          if (w.sql.includes('DELETE FROM reminder_log')) slots.delete(w.args[1]);
        }
        return { results: [...slots].map((slot) => ({ slot })) };
      };
    }
    return stmt;
  };
  let sends = 0;
  const fetchFn = async (url, init) => {
    sends += 1;
    if (sends === 1) {
      return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }),
        { status: 403, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1, text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } } }), { headers: { 'content-type': 'application/json' } });
  };
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const first = await runReminders(env, new Date('2027-10-28T20:00:00Z'), fetchFn);
  assert.equal(first.sent, false, 'فشل التوصيل أُعلن إرسالًا');
  const second = await runReminders(env, new Date('2027-10-28T21:00:00Z'), fetchFn);
  assert.equal(second.sent, true, 'الساعة المكررة ما استردتش بعد فشل التوصيل');
  const third = await runReminders(env, new Date('2027-10-28T22:00:00Z'), fetchFn);
  assert.equal(third.sent, false, 'بعد منتصف الليل أرسل تاني');
  assert.equal(sends, 2, 'نداءات الإرسال مش اتنين');
});
test('حارس الخطة 02:56: خانة واحدة المؤنثة صباحية ومرة واحدة ملتبسة', () => {
  assert.equal(normReminderSlot('واحدة'), 'morning', 'واحدة كررت الصباحي');
  assert.equal(normReminderSlot('الواحدة'), 'morning', 'الواحدة كررت الصباحي');
  assert.equal(normReminderSlot('المرة الواحدة'), 'morning', 'المرة الواحدة كررت الصباحي');
  assert.equal(normReminderSlot('مرة واحدة'), 'مرة واحدة', 'مرة واحدة الملتبسة حُسمت صباحية');
});
test('حارس الخطة 03:26: مرة واحدة بس ملتبسة وخانات مجاورة وsecond one مسائية', () => {
  assert.equal(normReminderSlot('مرة واحدة بس'), 'مرة واحدة بس', 'مرة واحدة بس كتمت الصباحي');
  assert.equal(normReminderSlot('second one'), 'evening', 'second one سقطت ملتبسة');
  assert.equal(normReminderSlot('evening one'), 'evening', 'evening one سقطت ملتبسة');
  assert.equal(normReminderSlot('أولى'), 'morning', 'أولى كررت الصباحي');
  assert.equal(normReminderSlot('الأولانية'), 'morning', 'الأولانية كررت الصباحي');
  assert.equal(normReminderSlot('night'), 'evening', 'night كررت المسائي');
  assert.equal(normReminderSlot('🌄'), 'morning', '🌄 كررت الصباحي');
  assert.equal(normReminderSlot('🌇'), 'evening', '🌇 كررت المسائي');
});
test('حارس الخطة 03:56: مرة وحدة ملتبسة ومرة واحدة بخانة صريحة تحسم', () => {
  assert.equal(normReminderSlot('مرة وحدة'), 'مرة وحدة', 'مرة وحدة حُسمت صباحية');
  assert.equal(normReminderSlot('مرة وحده'), 'مرة وحده', 'مرة وحده حُسمت صباحية');
  assert.equal(normReminderSlot('مرة واحدة صباحي'), 'morning', 'مرة واحدة صباحي بقيت ملتبسة فتكرر');
  assert.equal(normReminderSlot('مرة واحدة مسائي'), 'evening', 'مرة واحدة مسائي بقيت ملتبسة فتكرر');
  assert.equal(normReminderSlot('مرة وحدة مسائي'), 'evening', 'مرة وحدة مسائي بقيت ملتبسة');
  assert.equal(normReminderSlot('مرة واحدة بس'), 'مرة واحدة بس', 'مرة واحدة بس حُسمت');
});

test('حارس الخطة 04:26: تبكير cron ثوانٍ عند آخر النافذة لا يضيّع التذكير', async () => {
  // تدريب 04:26 منفذ: تشغيلة 10:59:50 قاهرة مجدولة 11:00 (ساعة
  // 2027-01-01 الصباحية) صُنفت not-due وضاع التذكير بلا تعويض.
  const { DB } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB };
  const okFetch = async (url, init) => new Response(JSON.stringify({
    ok: true, result: { from: { id: 424242424, is_bot: true }, date: Math.floor(Date.now() / 1000), message_id: 1,
      text: JSON.parse(init?.body ?? '{}').text, chat: { id: JSON.parse(init?.body ?? '{}').chat_id ?? 999 } },
  }), { headers: { 'content-type': 'application/json' } });
  const early = await runReminders(env, new Date('2027-01-01T08:59:50Z'), okFetch, Date.parse('2027-01-01T09:00:00Z'));
  assert.equal(early.hour, 11, 'تبكير 10 ثوانٍ لم يُحسب بساعة الجدولة');
  assert.equal(early.sent, true, 'تذكير آخر النافذة ضاع بتبكير ثوانٍ');
  const { DB: DB2 } = reminderDb([{ telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1, active: 1 }]);
  const far = await runReminders({ ...env, DB: DB2 }, new Date('2027-01-01T08:00:00Z'), okFetch, Date.parse('2027-01-01T09:00:00Z'));
  assert.equal(far.hour, 10, 'جدولة مستقبلية بعيدة قُبلت كوقت فعّال');
});

test('حارس الخطة 04:56: خانة كساعة وميزانية أسماء 3500', async () => {
  assert.equal(normReminderSlot('10'), 'morning');
  assert.equal(normReminderSlot('21:00'), 'evening');
  assert.equal(normReminderSlot('٩'), 'morning');
  assert.equal(normReminderSlot('12'), '12', 'خارج النافذتين تبقى مجهولة');
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/reminders.js', import.meta.url), 'utf8');
  assert.match(src, /used \+ name\.length \+ 2 > 3500/, 'ميزانية أسماء التذكير مش 3500');
});

test('حارس الخطة 05:26: انتقال توقيت مصر 2027 وبياض BOARD_URL', async () => {
  const { safeBoardUrl } = await import('../src/bot.js');
  const env = { BOARD_URL: ' https://wewe00220033.github.io/fajr-board/\n', ALLOWED_ORIGIN: 'https://wewe00220033.github.io' };
  assert.equal(safeBoardUrl(env), 'https://wewe00220033.github.io/fajr-board/', 'بياض طرفي كسر زر اللوحة');
  // ساعة محذوفة 2027-04-30 وساعة مكررة 2027-10-28 (تدريب 05:26 صمد): تثبيت انحدار.
  const hoursOn = (date) => {
    const seen = [];
    const start = Date.parse(`${date}T00:00:00Z`) - 12 * 3600000;
    for (let h = 0; h < 48; h++) {
      const p = cairoNowParts(new Date(start + h * 3600000));
      if (p.date === date) seen.push(p.hour);
    }
    return seen;
  };
  assert.equal(hoursOn('2027-04-30').length, 23, 'يوم الساعة المحذوفة مش 23 ساعة قاهرة');
  const repeated = hoursOn('2027-10-28');
  assert.equal(repeated.length, 25, 'يوم الساعة المكررة مش 25 ساعة قاهرة');
  assert.equal(repeated.filter((h) => h === 23).length, 2, 'ساعة 23 مش مكررة في نهاية التوقيت الصيفي');
});

test('حارس الخطة 05:56: حدود ساعة التذكير ونافذة الساعة المكررة', () => {
  // طفرة 05:56 تسربت: إرخاء hour>23 إلى >24 عدّى أخضر لأن حدي النطاق
  // 24 و-1 غير مثبتين؛ الرفض الصريح عقد يكشف خطأ توقيت/منطقة.
  assert.throws(() => dueReminderSlot({ date: '2026-12-31', hour: 24, complete: false, sentSlots: [] }), /reminder hour invalid/, 'ساعة 24 اتقبلت');
  assert.throws(() => dueReminderSlot({ date: '2026-12-31', hour: -1, complete: false, sentSlots: [] }), /reminder hour invalid/, 'ساعة -1 اتقبلت');
  // تدريب 05:56 منفذ: اكتمال عند 23 الأولى ثم حذف قبل 23 المكررة يُلتقط
  // لأن النافذة المسائية تتمدد ساعة حقيقية يوم نهاية التوقيت الصيفي.
  assert.equal(dueReminderSlot({ date: '2027-10-28', hour: 23, complete: true, sentSlots: [] }), null, 'يوم مكتمل عند 23 الأولى استحق تذكيرًا');
  assert.equal(dueReminderSlot({ date: '2027-10-28', hour: 23, complete: false, sentSlots: [] }), 'evening', 'حذف بين 23 المكررتين لم يُلتقط');
});

test('حارس الخطة 07:26: توزيع ساعات التذكير شبه منتظم وسقف معرّف المستلمين', async () => {
  // تدريب 07:26 صمد: صفر تكرار متتالٍ لا يثبت انتظام التوزيع، فيُثبَّت عدّيًا.
  const counts = { morning: [0, 0, 0], evening: [0, 0, 0] };
  let prev = null;
  for (let i = 0; i < 3653; i++) {
    const d = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
    const t = reminderTimesForDate(d);
    counts.morning[t.morning.hour - 9] += 1;
    counts.evening[t.evening.hour - 21] += 1;
    if (prev) {
      assert.notEqual(t.morning.hour, prev.morning.hour, `تكرار صباحي متتالٍ ${d}`);
      assert.notEqual(t.evening.hour, prev.evening.hour, `تكرار مسائي متتالٍ ${d}`);
    }
    prev = t;
  }
  for (const slot of ['morning', 'evening']) {
    for (const c of counts[slot]) assert.ok(c > 3653 * 0.30 && c < 3653 * 0.37, `انحياز توزيع ${slot}: ${counts[slot]}`);
  }
  const cap = 4503599627370495;
  const env = { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x',
    DB: { prepare: () => ({ async all() { return { results: [
      { telegram_id: 111, role: 'admin', can_edit: 1, can_view: 1 },
      { telegram_id: cap + 1, role: 'admin', can_edit: 1, can_view: 1 },
    ] }; } }) } };
  assert.deepEqual(await reminderRecipients(env), [999, 111], 'مستلم فوق سقف 52 بت دخل التذكير');
});

test('حارس الخطة 08:26: يتيم اليوم يمنع الاكتمال وخانة am/pm خارج النوافذ مجهولة', async () => {
  // تدريب 08:26: سجل يتيم اليوم مع كل المرئيين حاضرين رجع complete
  // صامتًا، و3pm كتمت مسائيًا لم يُرسل عكس 15 المجهولة.
  for (const s of ['3pm', '3am', '12pm', '12am']) assert.equal(normReminderSlot(s), s, `${s} خارج النوافذ كتمت خانة`);
  assert.equal(normReminderSlot('9pm'), 'evening');
  assert.equal(normReminderSlot('11am'), 'morning');
  const mkEnv = (orphanDate) => {
    const prepare = (sql) => ({
      bind() { return this; },
      async all() {
        if (sql.includes('FROM participants')) return { results: [{ id: 1, name: 'سليم', base_streak: 0, sort: 1, active: 1 }] };
        if (sql.includes('FROM records')) return { results: [
          { date: '2027-01-02', participant_id: 1, raw_participant_id: 1, status: 'present' },
          { date: '2027-01-01', participant_id: 1, raw_participant_id: 1, status: 'present' },
          { date: orphanDate, participant_id: null, raw_participant_id: 99, status: 'present' },
        ] };
        if (sql.includes('FROM telegram_users')) return { results: [{ telegram_id: 111 }] };
        return { results: [] };
      },
      async run() { return { success: true, meta: { changes: 1 } }; },
    });
    return { OWNER_TELEGRAM_ID: '999', BOT_TOKEN: '424242424:x', DB: { prepare } };
  };
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { 'content-type': 'application/json' } });
  };
  // 08:00 UTC شتاءً = 10:00 القاهرة، خانة الصباح مستحقة على الأقل بفواتها
  const today = await runReminders(mkEnv('2027-01-02'), new Date('2027-01-02T08:00:00Z'), fetchFn);
  assert.notEqual(today.reason, 'complete', 'يتيم اليوم أعلن اكتمالًا صامتًا');
  assert.ok(sent.some((m) => String(m.text).includes('يتيم')), 'التذكير بلا تفسير اليتيم');
  const old = await runReminders(mkEnv('2026-12-30'), new Date('2027-01-02T08:00:00Z'), fetchFn);
  assert.equal(old.reason, 'complete', 'يتيم قديم حبس اكتمال اليوم للأبد');
});

test('حارس الخطة 08:26: محاكاة انتقالي DST المصري 2027 خانة واحدة لكل تاريخ', () => {
  // تدريب 08:26 صمد: أول DST منذ النشر يُثبَّت قبل حدوثه لا بعده.
  for (const [from, to] of [['2027-04-29', '2027-05-01'], ['2027-10-27', '2027-10-30']]) {
    const got = new Map();
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T23:00:00Z`); t += 3600e3) {
      const p = cairoNowParts(new Date(t));
      const slot = dueReminderSlot({ date: p.date, hour: p.hour, complete: false, sentSlots: [...(got.get(p.date) ?? [])] });
      if (slot) { if (!got.has(p.date)) got.set(p.date, new Set()); got.get(p.date).add(slot); }
    }
    for (const [date, slots] of got) assert.deepEqual([...slots].sort(), ['evening', 'morning'], `${date} خانات DST: ${[...slots]}`);
  }
});

test('حارس الخطة 08:56: خانة بثوانٍ SQLite ونقطة أوروبية لا تكرر التذكير', () => {
  // تدريب 08:56: HH:MM:SS هي صيغة time() في SQLite فأرجح خانة يدوية.
  assert.equal(normReminderSlot('21:00:00'), 'evening');
  assert.equal(normReminderSlot('09:00:00'), 'morning');
  assert.equal(normReminderSlot('9.00'), 'morning');
  assert.equal(normReminderSlot('21.30'), 'evening');
  assert.equal(normReminderSlot('15:00:00'), '15:00:00', 'خارج النوافذ تبقى مجهولة بنفس البوابة');
  assert.equal(normReminderSlot('3.00pm'), '3.00pm', '3pm خارج النافذة لا تكتم مسائيًا');
});

test('حارس الخطة 09:26: خانة ملزوقة برقم عربي و9ص/٩م لا تكرر التذكير', () => {
  // مراجعة 09:26 بتنفيذ: slot١/خانة٢/صباحي١ و9ص/٩م كانت مجهولة فتكرر.
  assert.equal(normReminderSlot('slot١'), 'morning');
  assert.equal(normReminderSlot('خانة٢'), 'evening');
  assert.equal(normReminderSlot('الخانة١'), 'morning');
  assert.equal(normReminderSlot('صباحي١'), 'morning');
  assert.equal(normReminderSlot('مسائي٢'), 'evening');
  assert.equal(normReminderSlot('صباحي٢'), 'صباحي٢', 'تعارض كلمة×رقم ملتبس يبقى');
  assert.equal(normReminderSlot('9ص'), 'morning');
  assert.equal(normReminderSlot('٩م'), 'evening');
  assert.equal(normReminderSlot('3م'), '3م', 'خارج النوافذ تبقى مجهولة بنفس البوابة');
  assert.equal(normReminderSlot('12ص'), '12ص', '12ص خارج النافذة لا تكتم صباحيًا');
});

test('حارس الخطة 09:56: مدى نافذة وقبل الضهر/بعد العشا خانات معروفة', () => {
  assert.equal(normReminderSlot('9-11'), 'morning');
  assert.equal(normReminderSlot('21-23'), 'evening');
  assert.equal(normReminderSlot('٩-١١'), 'morning');
  assert.equal(normReminderSlot('قبل الضهر'), 'morning');
  assert.equal(normReminderSlot('قبل الظهر'), 'morning');
  assert.equal(normReminderSlot('بعد العشا'), 'evening');
  assert.equal(normReminderSlot('before noon'), 'morning');
  assert.equal(normReminderSlot('9-21'), '9-21', 'مدى عابر للنافذتين حُسم وهو ملتبس');
  assert.equal(normReminderSlot('1-2'), '1-2', 'مدى بره النوافذ حُسم خانة');
});

test('حارس الخطة 10:26: تنوين ظرفي خانة معروفة', () => {
  assert.equal(normReminderSlot('ليليًا'), 'evening');
  assert.equal(normReminderSlot('صباحيًا'), 'morning');
  assert.equal(normReminderSlot('مسائيًا'), 'evening');
  assert.equal(normReminderSlot('الليليا'), 'evening');
});

test('حارس الخطة 11:26: خانة constructor/__proto__ مجهولة لا قيمة موروثة', () => {
  assert.equal(normReminderSlot('constructor'), 'constructor');
  assert.equal(normReminderSlot('__proto__'), '__proto__');
  assert.equal(normReminderSlot('صباحي'), 'morning');
});

test('حارس الخطة 12:26: ساعات تذكير أيام بعينها مثبّتة بالمرساة', () => {
  assert.deepEqual(reminderTimesForDate('2026-01-01'), { morning: { slot: 'morning', hour: 9 }, evening: { slot: 'evening', hour: 23 } });
  assert.deepEqual(reminderTimesForDate('2026-06-15'), { morning: { slot: 'morning', hour: 11 }, evening: { slot: 'evening', hour: 23 } });
  assert.deepEqual(reminderTimesForDate('2025-12-31'), { morning: { slot: 'morning', hour: 11 }, evening: { slot: 'evening', hour: 21 } });
});
