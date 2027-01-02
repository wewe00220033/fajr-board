-- مبادرة رجال الفجر — مخطط D1 (مصدر بيانات واحد للموقع وبوت Telegram)
-- التطبيق: wrangler d1 execute fajr-board --file=schema.sql  (أو --remote للإنتاج)
-- إعادة التشغيل لا تمسح سجلات ولا تُحيي محذوفًا، لكنها ليست ترحيلًا:
-- قيد/عمود أُضيف لاحقًا لا يصل لجدول قائم بـIF NOT EXISTS (تدريب 19:26).

PRAGMA foreign_keys = ON;

-- المشاركون في اللوحة. base_streak = السلسلة قبل أول يوم مسجل في records.
CREATE TABLE IF NOT EXISTS participants (
  id          INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0), -- صفر مستورد كان مانع اكتمال أبدي (تدريب 20:26)
  name        TEXT    NOT NULL,
  base_streak INTEGER NOT NULL DEFAULT 0 CHECK (base_streak >= 0),
  sort        INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- تسجيل يوم لمشارك. الحالة present/absent فقط؛ غياب الصف نفسه هو «؟/ناقص»
-- (يوم لسه ما اتسجلش)، فلا تُحفظ حالة missing هنا أبدًا.
CREATE TABLE IF NOT EXISTS records (
  date           TEXT    NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date),  -- مبطّن وممكن تقويميًا؛ 2026-12-99 عدّى الشكل واختفى من كل الأسطح (تدريب 17:56)
  participant_id INTEGER NOT NULL REFERENCES participants (id),
  status         TEXT    NOT NULL CHECK (status IN ('present', 'absent')),
  updated_by     TEXT,              -- مين سجّل: web-admin أو telegram:<id>
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, participant_id)
);
CREATE INDEX IF NOT EXISTS idx_records_date ON records (date);

-- مستخدمو بوت Telegram. المالك نفسه معروف من env (OWNER_TELEGRAM_ID) ولا يحتاج
-- صفًا هنا، لكن وجود صف له لا يضر. أي شخص غير مسجل هنا وغير المالك يُرفض.
CREATE TABLE IF NOT EXISTS telegram_users (
  telegram_id  INTEGER PRIMARY KEY CHECK (telegram_id > 0), -- سالب/صفر صف لا تديره أي شاشة (مراجعة 05:56)
  display_name TEXT    NOT NULL DEFAULT '',
  role         TEXT    NOT NULL DEFAULT 'viewer'
               CHECK (role IN ('owner', 'admin', 'viewer')),
  can_view     INTEGER NOT NULL DEFAULT 1 CHECK (can_view IN (0, 1)),
  can_edit     INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0, 1)),
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- إعدادات اللوحة (مفاتيح نصية). show* قيمها '1'/'0' وتتحكم في إظهار عناصر الموقع.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT NOT NULL PRIMARY KEY, -- NULL متعدد بلا تشخيص (مراجعة 23:56); قاعدة قائمة تحتاج ترحيلًا/تنظيفًا
  value TEXT NOT NULL DEFAULT ''
);
-- استعلام الإعدادات المطوي (حالة/بياض) كان مسحًا كاملًا يكبر مع صفوف
-- ugen:* المتراكمة (مراجعة 19:26 قياسًا): فهرس تعبيري بنفس صيغة
-- الاستعلام في bot.js. قاعدة قائمة لا يصلها إلا بإعادة تطبيق المخطط.
CREATE INDEX IF NOT EXISTS idx_settings_folded_key
  ON settings (lower(trim(key, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))));

-- سجل التذكيرات المرسلة، عشان التذكير الواحد (صباحي/مسائي) لا يتكرر في نفس اليوم.
CREATE TABLE IF NOT EXISTS reminder_log (
  date    TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(date) IS NOT NULL AND date(date) = date),  -- YYYY-MM-DD مبطّن كـrecords: غير المبطّن كرر التذكير (تدريب 12:56)
  slot    TEXT NOT NULL CHECK (slot IN ('morning', 'evening')),
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, slot)
);

-- تحديثات Telegram المنفذة: إعادة تسليم تحديث لم يصله تأكيده لا تعيد
-- تنفيذ أمر منح/كتابة (يُنشأ أيضًا كسولًا في bot.js لقواعد قائمة).
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
  claim_token TEXT, -- nonce ملكية الحجز: seen_at بدقة ثانية مسح حجز مالك أحدث (تدريب 23:26)
  done      INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)) -- قيمة شاذة سمّمت الحجز للأبد (مراجعة 00:56)  -- 1 = متمم وseen_at لحظة انتهاء احتفاظ 48 ساعة (مراجعة 17:56)
);

-- ── البذرة ────────────────────────────────────────────────────────────────
-- المشاركون الحقيقيون وسلاسلهم الأساسية قبل يوم 27:
-- سليم 17، أحمد 15، كارما 15 — فإذا سُجّل يوم 27 «حاضر» للكل طلعت السلاسل
-- 18 / 16 / 16 على الترتيب (وهي الأرقام المعروفة من الورقة).
-- تاريخ بداية التسجيل على اللوحة إعداد يضبطه المالك بنفسه (settings.start_date)
-- ولم يُخترع له تاريخ هنا؛ قيمته الابتدائية فارغة وتعني «كل السجلات الموجودة».
-- البذرة عند فراغ الجدول فقط: INSERT OR IGNORE بالمعرّفات كان يُحيي
-- مشاركًا حذفه المالك عند إعادة تشغيل المخطط (تدريب 19:26 منفذ).
-- «الجدول فارغ» لا يثبت «لم يُبذر»: حذف الكل ثم إعادة تطبيق المخطط
-- أحيا البذرة بسلاسلها (تدريب 11:26 منفذ). شاهد بذر دائم في settings
-- يبقى بعد حذف الكيانات، ويُكتب عند أول تطبيق فيه مشاركون أو بذرة.
INSERT INTO participants (id, name, base_streak, sort, active)
SELECT * FROM (VALUES
  (1, 'سليم',  17, 1, 1),
  (2, 'أحمد',  15, 2, 1),
  (3, 'كارما', 15, 3, 1))
WHERE NOT EXISTS (SELECT 1 FROM participants)
  AND NOT EXISTS (SELECT 1 FROM settings WHERE lower(trim(key, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) = 'participants_seeded'); -- شاهد مطوي الحالة/البياض لم يُرَ فأُحييت البذرة بعد حذف الكل (مراجعة 03:56)
INSERT OR IGNORE INTO settings (key, value)
SELECT 'participants_seeded', '1' WHERE EXISTS (SELECT 1 FROM participants);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('title',          'مبادرة رجال الفجر'),
  ('showStreaks',    '1'),
  ('showTable',      '1'),
  ('showRecordCard', '1'),
  ('start_date',     '');
