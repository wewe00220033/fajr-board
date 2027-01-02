# إعداد ونشر مبادرة رجال الفجر

## إيه اللي خلص وإيه اللي واقف عليك

**خلص في الكود (لا يحتاج منك تعديلًا):**

- واجهة PWA عربي RTL (`index.html` / `styles.css` / `app.js` /
  `manifest.webmanifest` / `sw.js`) جاهزة للنشر على GitHub Pages.
- باك إند Cloudflare Worker + D1 في `worker/` وهو مصدر البيانات الواحد
  للموقع وبوت Telegram: الـ API، أوامر البوت (مستخدمين وadmins وصلاحيات
  مشاهدة/تعديل وإظهار/إخفاء عناصر وتسجيل حضور)، وwebhook البوت، ومهمة
  cron للتذكير مرتين يوميًا (نوافذ 9–11 و21–23 بتوقيت `Africa/Cairo`،
  بوقت مختلف كل يوم، ويقف لو اليوم اتسجّل).
- `config.example.js` كمثال للإعدادات، و`.gitignore` يستثني الأسرار
  و`config.js` من الرفع على Git.

**واقف على حساباتك وتوكناتك فقط (الخطوات تحت، بالترتيب):**

إنشاء بوت Telegram، حساب Cloudflare وإنشاء D1 ونشر الـ Worker وضبط
الأسرار والـ webhook، مستودع GitHub وتفعيل Pages وملف `config.js`،
ضبط تاريخ بداية المبادرة وتأكيد يوم 27، وإضافة المستخدمين من البوت.

> لا توجد أي حسابات أو توكنات جاهزة مكتوبة في المشروع، ولن تُنشأ نيابة
> عنك. كل قيمة بين `<...>` تحت تستبدلها بقيمتك أنت، ولا تشارك التوكنات
> مع أي حد ولا ترفعها على Git.

## الأسرار المطلوبة (env للـ Worker)

| الاسم | معناه | منين ييجي |
|---|---|---|
| `BOT_TOKEN` | توكن بوت Telegram | من BotFather (خطوة 1) |
| `ADMIN_TOKEN` | توكن إدارة الـ API | تولّده أنت عشوائيًا وطويلًا |
| `VIEW_TOKEN` | توكن المشاهدة للرابط الخاص | تولّده أنت عشوائيًا وطويلًا |
| `OWNER_TELEGRAM_ID` | رقم حسابك على Telegram | من البوت نفسه أو بوت معرفة الـ ID |
| `WEBHOOK_SECRET` | سر التحقق من webhook البوت | تولّده أنت عشوائيًا وطويلًا |
| `BOARD_URL` | رابط اللوحة المنشورة | رابط GitHub Pages (خطوة 4) |
| `ALLOWED_ORIGIN` | أصل الموقع المسموح له يكلم الـ Worker | نفس أصل رابط GitHub Pages |
| `BOT_USERNAME` | اسم مستخدم البوت من غير `@` لقبول الأوامر الموجّهة له (`/start@اسم_البوت`) | من BotFather (خطوة 1) |

`BOARD_URL` و`ALLOWED_ORIGIN` و`BOT_USERNAME` ليست أسرارًا: مصدرها الواحد
بلوك `[vars]` في `worker/wrangler.toml`، عدّلها هناك وأعد النشر — لا تضبطها
بـ`npx wrangler secret put` فيصير للاسم مصدران لا يُعرف أيّهما يكسب.

توليد توكن عشوائي طويل (مثال): `openssl rand -hex 32`

---

## الخطوات بالترتيب

### 1) إنشاء بوت Telegram من BotFather

1. افتح Telegram وكلم **@BotFather**.
2. ابعت `/newbot` واختر اسمًا واسم مستخدم ينتهي بـ `bot`.
3. احفظ الـ **token** اللي هيديهولك — ده `BOT_TOKEN`. لا تشاركه مع حد.
4. اضبط إعدادات البوت المنصّية في BotFather (غيابها كان انحرافًا لا
   يراه أي اختبار — مراجعة 17:56): `/setjoingroups` ثم Disable عشان
   البوت الخاص ما يتضافش لمجموعات، وتأكد إن Privacy Mode شغال
   (`/setprivacy` = Enable)، وحط وصفًا ونبذة (`/setdescription` و
   `/setabouttext`). بعد النشر تحقق بـ`getMe` إن `can_join_groups`
   بـfalse و`can_read_all_group_messages` بـfalse.
5. اعرف رقم حسابك `OWNER_TELEGRAM_ID` (ابعت أي رسالة لبوت معرفة ID
   موثوق، أو من أول رسالة للبوت بعد النشر). البوت خاص بيكم فقط؛ المالك
   هو من يضيف المستخدمين، ومحدش يقدر يستخدمه من بره.

### 2) حساب Cloudflare وإنشاء قاعدة D1

1. اعمل حساب على Cloudflare لو معندكش.
2. ثبّت أداة النشر وسجّل دخولك:

   ```bash
   cd worker
   npm install
   npx wrangler login
   ```

   (نسخة wrangler المحلية المثبتة في `worker/package.json` هي المعتمدة؛
   تثبيت عالمي بأحدث نسخة قد يكسر النشر بلا اختبار يمسكه — مراجعة 20:56.
   كل أوامر `wrangler` تحت تتنفذ من مجلد `worker/` بـ`npx wrangler`.)

3. من مجلد `worker/` أنشئ قاعدة البيانات:

   ```bash
   npx wrangler d1 create fajr-board
   ```

4. حط معرّف القاعدة اللي هيظهر لك في إعدادات الـ Worker
   (`wrangler.toml` داخل `worker/`) في مكان ربط D1 المخصص له،
   وحدّث `[vars] DATABASE_ID` في نفس الملف بنفس القيمة حرفيًا
   (بوابة النشر ترفض اختلافهما؛ وتثبيت المعرّف الحالي في اختبار
   الاتفاق حدث مراجعة صريح يُحدّث قصدًا عند تغيير القاعدة —
   مراجعة 02:56).
5. طبّق مخطط القاعدة من `worker/schema.sql` (الأمر جاهز في `worker/package.json`: `npm run db:schema:remote`)
   بأمر `npx wrangler d1 execute` على القاعدة اللي أنشأتها، حسب اسم الملف
   الموجود فعليًا في المجلد.

### 3) ضبط أسرار الـ Worker ونشره وربط الـ webhook

1. اضبط كل سر من جدول الأسرار فوق (هيطلب منك القيمة وانت بتكتبها،
   فمش هتظهر في أي ملف):

   ```bash
   npx wrangler secret put BOT_TOKEN
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put VIEW_TOKEN
   npx wrangler secret put OWNER_TELEGRAM_ID
   npx wrangler secret put WEBHOOK_SECRET
   ```

   ملحوظة: `BOARD_URL` و`ALLOWED_ORIGIN` و`BOT_USERNAME` في بلوك `[vars]`
   بملف `worker/wrangler.toml` (قيمتها النهائية تتحدد بعد خطوة GitHub
   Pages)؛ حدّثها هناك ثم أعد النشر.

2. انشر الـ Worker (من مجلد `worker/`؛ الأمر ده بيشغّل اختبارات
   الـworker والاتفاق الأول، والنشر بيقف لو أي اختبار وقع — ما تستخدمش
   `npx wrangler deploy` مباشرة عشان ما تتخطاش البوابة):

   ```bash
   npm run deploy
   ```

   احفظ رابط الـ Worker اللي هيظهر — هتحتاجه في `config.js` والـ webhook.

3. اربط webhook البوت برابط الـ Worker. الأسرار لا تدخل سطر الأمر نفسه
   (تظهر في سجل الشل وقائمة العمليات — مراجعة 20:56): اقرأها صامتًا
   ومرّر جسم الطلب من stdin، ونفّذ بنفسك:

   ```bash
   read -rsp 'BOT_TOKEN: ' BOT_TOKEN; echo
   read -rsp 'WEBHOOK_SECRET: ' WEBHOOK_SECRET; echo
   { printf 'url = "https://api.telegram.org/bot%s/setWebhook"\n' "$BOT_TOKEN"
     printf 'data = "url=<WORKER_URL>/telegram/webhook"\n'
     printf 'data = "allowed_updates=[\"message\",\"edited_message\",\"callback_query\"]"\n'
     printf 'data-urlencode = "secret_token=%s"\n' "$WEBHOOK_SECRET"
   } | curl -s -K -
   unset BOT_TOKEN WEBHOOK_SECRET
   ```

   لو نفّذت الصيغة القديمة اللي فيها السر في سطر الأمر، امسح سجل الشل
   وعامل السر كمسرب ودوّره.

   لو مسار الـ webhook في كود الـ Worker مختلف عن `/webhook`، استخدم
   المسار المكتوب في الكود. تأكد أن الرد فيه `"ok":true`.

4. ابعت `/start` للبوت من حسابك؛ المفروض يتعرف عليك كمالك
   (`OWNER_TELEGRAM_ID`) ويعرض أوامر التحكم.

### 4) مستودع GitHub وتفعيل Pages وملف config.js

1. اعمل مستودع GitHub جديد اسمه `fajr-board` بالظبط وارفع ملفات المشروع إليه (مراجعة 13:26: زر اللوحة في البوت يثبّت مسار `/fajr-board/`، فاسم تاني يخفي الزرين بلا سبب ظاهر). تأكد قبل الرفع أن
   `config.js` وأي ملف أسرار **مش** ضمن الملفات المرفوعة
   (`.gitignore` بيستثنيهم، بس راجع بنفسك مرة).
2. من إعدادات المستودع: **Settings → Pages**، واختر المصدر
   **GitHub Actions** (الـ workflow جاهز في `.github/workflows/pages.yml`)، واحفظ. هيظهر لك رابط اللوحة — ده `BOARD_URL`،
   وأصله (الدومين) هو `ALLOWED_ORIGIN`. حدّث القيمتين في `[vars]` بالـ Worker (ليستا سرّين، مراجعة 16:56)
   وأعد `npm run deploy` من مجلد `worker/` لو كنت نشرته قبل ما تعرف الرابط.
3. في المستودع: **Settings → Secrets and variables → Actions** وضيف
   سرّين: `FAJR_API_BASE` (رابط الـ Worker) و`FAJR_VIEW_TOKEN`
   (نفس `VIEW_TOKEN`). الـ workflow بيولّد `config.js` وقت النشر من
   السرّين دول، فمفيش ملف إعدادات بيترفع على Git. توكن المشاهدة
   للعرض فقط، وتوكن الإدارة والبوت ما يتحطوش في الواجهة أبدًا.
   للتشغيل المحلي بس: `cp config.example.js config.js` واملأه.

### 5) ضبط تاريخ البداية وتأكيد يوم 27

1. تاريخ بداية المبادرة ثابت في الكود **2026-12-22**، ولا توجد واجهة
   بوت/لوحة لضبطه حاليًا (مراجعة 16:56؛ واجهة الضبط مهمة مفتوحة).
   إعداد `start_date` الاختياري في قاعدة البيانات يُضبط يدويًا بـSQL
   فقط إن احتجته، واللوحة والبوت يحسبان على نفس المرساة.
2. تأكد أن حالة يوم 27 مسجلة «حاضر» للثلاثة، وأن السلاسل ظاهرة كده:

   | الاسم | الأساس قبل يوم 27 | بعد يوم 27 |
   |---|---|---|
   | سليم | 17 | **18** |
   | أحمد | 15 | **16** |
   | كارما | 15 | **16** |

3. أي أيام سابقة غير مسجلة هتظهر «؟» — سجّلها بنفسك من الأقدم للأحدث
   لحد النهاردة؛ هي مش غياب تلقائي ومحدش هيحسبها مكانك.

### 6) إضافة المستخدمين من البوت

1. من أوامر البوت كمالك، ضيف كل مستخدم برقم حسابه على Telegram.
2. حدد لكل واحد: **مشاهدة فقط** ولا **admin** (يقدر يعدّل ويسجّل).
3. اظهر/اخفي العناصر اللي تحبها من إعدادات البوت.
4. جرّب: سجّل حضور يوم من البوت وشوفه ظهر في الموقع، وجرّب حساب
   مشاهدة وتأكد إنه مش قادر يعدّل، وتأكد أن تذكير النهاردة وقف بعد
   ما سجلت اليوم.

---

## بعد النشر

- رابط اللوحة خاص بالمجموعة؛ لا تنشره علنًا، لأن المشاهدة من غير حساب
  للزائر تعتمد على سرية الرابط وتوكن المشاهدة.
- لو أي توكن اتسرب: غيّره فورًا وأكمل خطوات سطحه كلها، لا خطوة واحدة:
  - `BOT_TOKEN`: `/revoke` في BotFather ثم `npx wrangler secret put BOT_TOKEN`
    وإعادة نشر وربط الـ webhook بالتوكن الجديد.
  - `WEBHOOK_SECRET`: `npx wrangler secret put WEBHOOK_SECRET` ثم إعادة ربط
    الـ webhook بنفس القيمة الجديدة.
  - `ADMIN_TOKEN`: `npx wrangler secret put ADMIN_TOKEN` ثم رابط مشرف جديد
    لكل مشرف (القديم يموت فورًا).
  - `VIEW_TOKEN`: `npx wrangler secret put VIEW_TOKEN` **و** تحديث سرّ
    GitHub Actions الذي يولّد `config.js` وقت النشر ثم إعادة نشر Pages —
    تدوير سرّ الـworker وحده يترك الموقع المنشور بالتوكن القديم المرفوض
    والمشاهدين في التجريبي.
- التذكير شغال تلقائيًا مرتين يوميًا في نوافذ 9–11 و21–23
  `Africa/Cairo` بوقت مختلف كل يوم، وبيقف لو اليوم اتسجّل؛ لا يحتاج
  أي تشغيل يدوي منك.
