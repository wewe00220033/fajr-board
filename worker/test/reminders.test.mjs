import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REMINDER_WINDOWS,
  dueReminderSlot,
  missingNames,
  reminderTimesForDate,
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
