import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.js';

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
