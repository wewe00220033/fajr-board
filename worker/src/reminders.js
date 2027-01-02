// تذكيرات تسجيل اليوم: مرتين في اليوم (صباحي ومسائي) في وقت مختلف كل يوم.
//
// آلية الوقت: الـ cron بيشتغل كل ساعة (wrangler.toml)، وكل يوم بيختار حتميًا
// من التاريخ ساعة صباحية جوه نافذة 9–11 وساعة مسائية جوه نافذة 21–23
// بتوقيت Africa/Cairo، فالتذكير مش بييجي في نفس الساعة كل يوم لكنه قابل
// لإعادة الحساب والاختبار. لو ساعة التذكير فاتت من غير إرسال (عطل/إعادة نشر)
// بيتبعت في أول ساعة بعدها جوه نفس النافذة، وreminder_log بيمنع التكرار.
// ولو تسجيل النهاردة اكتمل قبل التذكير، ما بيتبعتش أصلًا — وبيقف نهائيًا
// لليوم ده لأنه في كل مرة بيتفحص الاكتمال من جديد.

import { INITIATIVE_START, SQL_WS, TG_RETRY_CAP_SECONDS, assertD1Read, cairoNowParts, dbText, displayLabels, getBoardData, roleOf, roleSql, safeBoardUrl, safeName, sendMessage } from './bot.js';
import { dayCompleteness } from '../../shared/streaks.js';

export const REMINDER_WINDOWS = Object.freeze({
  morning: Object.freeze({ startHour: 9, endHour: 11 }),
  evening: Object.freeze({ startHour: 21, endHour: 23 }),
});

// مطبّع خانة واحد لقرار الاستحقاق وقارئ السجل: dueReminderSlot كان أضيق
// من normSlot فخانة fullwidth/منقّطة/عربية كررت التذكير (مراجعة 14:56).
export const normReminderSlot = (v) => {
  // تنوين بعد الألف/شدّة أفلتا فتكرر التذكير (تدريب 16:26): تجريد \p{M} كله.
  const s = (dbText(v) ?? '').normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}]/gu, '').replace(/[\p{M}\u0640]/gu, '').trim().toLowerCase().replace(/^[.!؟?،,؛;:…()\[\]{}<>«»\x22\x27]+|[.!؟?،,؛;:…()\[\]{}<>«»\x22\x27]+$/gu, '');
  // تركيب ال+هاء (الصباحيه) والقانوني الإنجليزي بإيموجي (morning 🌅) كررا التذكير (تدريب+مراجعة 18:56)
  const t = s.replace(/\p{Extended_Pictographic}/gu, '').trim(); // لاحقة إيموجي خانة كررت التذكير (مراجعة 18:26)
  const SLOT_TABLE = Object.assign(Object.create(null), { 'صباحي': 'morning', 'صباحية': 'morning', 'الصباحية': 'morning', 'صباحيه': 'morning', 'الصباحيه': 'morning', 'الصبحيه': 'morning', 'المسائيه': 'evening', 'الليليه': 'evening', morning: 'morning', evening: 'evening', 'صبح': 'morning', 'الصبحي': 'morning', 'مسائية': 'evening', 'المسائية': 'evening', 'مسائيه': 'evening', 'مسا': 'evening', 'المسا': 'evening', 'ليلي': 'evening', 'الليلي': 'evening', 'ليل': 'evening', 'الصباحي': 'morning', 'صباحا': 'morning', 'صباح': 'morning', 'الصباح': 'morning', 'الصبح': 'morning', am: 'morning', 'a.m': 'morning', 'مسائي': 'evening', 'المسائي': 'evening', 'مساءا': 'evening', 'مساء': 'evening', 'المساء': 'evening', 'بالليل': 'evening', 'الليل': 'evening', 'ليليه': 'evening', 'ليلية': 'evening', 'الليلية': 'evening', 'الصباحا': 'morning', 'المساءا': 'evening', 'صبحا': 'morning', 'بالصبح': 'morning', 'بالصباح': 'morning', 'بالمساء': 'evening', 'صبحية': 'morning', 'صبحيه': 'morning', 'الصبحية': 'morning', 'صبحي': 'morning', 'بالصبحية': 'morning', 'بالصباحية': 'morning', 'بالمسائية': 'evening', 'بالليلية': 'evening', 'بالليلي': 'evening', 'ليلا': 'evening', 'بالليلا': 'evening', pm: 'evening', 'p.m': 'evening', 'صباحى': 'morning', 'مسائى': 'evening', 'ليلى': 'evening', 'في الصباح': 'morning', 'في المساء': 'evening', 'الأولى': 'morning', 'الثانية': 'evening', 'التذكير الأول': 'morning', 'التذكير الثاني': 'evening', 'الصباحى': 'morning', 'المسائى': 'evening', 'الليلى': 'evening', 'صبحى': 'morning', 'بالصباحى': 'morning', 'الأول': 'morning', 'الثاني': 'evening', 'الاولى': 'morning', 'الثانيه': 'evening', 'اولى': 'morning', 'الاول': 'morning', 'اولي': 'morning', 'الاولي': 'morning', 'التاني': 'evening', 'الثانى': 'evening', 'التانيه': 'evening', 'ثاني': 'evening', 'ثانية': 'evening', 'أول': 'morning', 'اول': 'morning', 'تاني': 'evening', 'الاولاني': 'morning', 'اولاني': 'morning', 'واحد': 'morning', 'اتنين': 'evening', 'اثنين': 'evening', 'إثنين': 'evening', 'التانية': 'evening', 'المرة التانية': 'evening', 'المرة الثانية': 'evening', 'المرة الأولى': 'morning', 'المرة الاولى': 'morning', 'المرة الأولانية': 'morning', 'مرة أولى': 'morning', 'مرة اولى': 'morning', 'المرة ١': 'morning', 'المرة ٢': 'evening', 'المرة 1': 'morning', 'المرة 2': 'evening', 'مرة ١': 'morning', 'مرة ٢': 'evening', 'مرة 1': 'morning', 'مرة 2': 'evening', one: 'morning', two: 'evening', 'واحدة': 'morning', 'الواحدة': 'morning', 'المرة الواحدة': 'morning', 'أولى': 'morning', 'أولاني': 'morning', 'الأولانية': 'morning', 'الواحد': 'morning', 'الاثنين': 'evening', 'الاتنين': 'evening', 'وحدة': 'morning', night: 'evening', 'قبل الضهر': 'morning', 'قبل الظهر': 'morning', 'بعد العشا': 'evening', 'بعد العشاء': 'evening', 'before noon': 'morning', 'after isha': 'evening', 'ليليا': 'evening', 'صباحيا': 'morning', 'مسائيا': 'evening', 'الليليا': 'evening', 'الصباحيا': 'morning', 'المسائيا': 'evening' }); // constructor/__proto__ خانة موروثة كررت التذكير (مراجعة 11:26) // تنوين ظرفي ليليًا كرر التذكير (مراجعة 10:26) // قبل الضهر/بعد العشا كررتا التذكير (مراجعة 09:56) // خانات مجاورة كررت التذكير (مراجعة 03:26) // مؤنث واحدة كرر الصباحي (مراجعة 02:56) // مرة أولى/المرة+رقم كررتا (مراجعة 01:56) // «المرة التانية» المعرفة كررت المسائي و«مرة تانية» الملتبسة تبقى (مراجعة 01:26) // ترتيب مصري معكوس ورقم كلمة كررا التذكير (تدريب+مراجعة 00:56)
  if (SLOT_TABLE[t]) return SLOT_TABLE[t];
  // مدى نافذة مكتوب كما في التعليقات («9-11»/«21-23»/«٩-١١») كرر
  // التذكير (مراجعة 09:56): طرفان داخل نافذة واحدة يحسمان، والعابر
  // للنافذتين ملتبس يبقى مجهولًا.
  const range = t.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)).match(/^(\d{1,2})\s*[-–—]\s*(\d{1,2})$/);
  if (range) { const [a, b] = [Number(range[1]), Number(range[2])]; if (a >= 9 && a <= 11 && b >= 9 && b <= 11) return 'morning'; if (a >= 21 && a <= 23 && b >= 21 && b <= 23) return 'evening'; return s; }
  // خانة مركّبة/رقمية/إيموجي وحده («تذكير الصباح»/«1»/«🌅») كررت
  // التذكير رغم تسجيلها مرسلة (تدريب 23:26): فك تركيبي لا تعداد.
  if (s === '🌅' || s === '☀️' || s === '☀' || s === '🌄') return 'morning';
  if (s === '🌙' || s === '🌃' || s === '🌇') return 'evening'; // 🌄/🌇 كررا التذكير (مراجعة 03:26)
  // كلمة وسيطة محايدة («تذكير رقم 1») كسرت الفك فتكرر التذكير (تدريب
  // 23:56): تُحذف كلمات النوع أينما وقعت، لا التجاور وحده.
  const bare = t.replace(/[-_:]+/g, ' ') /* slot-1/خانة-١ كررتا (مراجعة 02:26) */.replace(/^(?:التذكير|تذكير)\s+/, '')
    .split(/\s+/).filter((w) => !['رقم', 'الرقم', 'خانة', 'الخانة', 'موعد', 'الموعد', 'slot', 'reminder'].includes(w) /* reminder one/#1 كررا (مراجعة 01:56) */).join(' ');
  if (SLOT_TABLE[bare]) return SLOT_TABLE[bare];
  // فارسية ۱/۲ وصفر بادئ 01 كررا التذكير (مراجعة 23:56): طيّ النظامين وقبول أصفار بادئة.
  const digits = bare.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)).replace(/^#/, '').replace(/([12])(?:st|nd)$/, '$1'); // #1/1st كررا التذكير (مراجعة 00:56)
  // خانة مكتوبة كساعة («10»/«21:00»/«٩») كررت التذكير (تدريب 04:56):
  // ساعة داخل نافذة معروفة غير ملتبسة، وخارجها تبقى مجهولة.
  const gluedBare = bare.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)); // slot١/خانة٢ ملزوقة برقم عربي كررت التذكير (مراجعة 09:26)
  const glued = gluedBare.match(/^(?:slot|reminder|خانة|الخانة)([12])$/) ?? gluedBare.match(/^(morning|evening|صباحي|صباحية|مسائي|مسائية)([12])$/); // slot2/evening2 وصباحي١ ملزوقة كررت التذكير (مراجعة 07:56/09:26)
  if (glued) { const byNum = glued[glued.length - 1] === '1' ? 'morning' : 'evening'; const byWord = { morning: 'morning', evening: 'evening', 'صباحي': 'morning', 'صباحية': 'morning', 'مسائي': 'evening', 'مسائية': 'evening' }[glued[1]]; if (glued.length === 2 || byWord === byNum) return byNum; return s; } // morning2 متعارضة ملتبسة
  const hourMatch = t.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)).match(/^(\d{1,2})(?:[:.][0-5]\d(?::[0-5]\d)?)?$/); // صيغة SQLite HH:MM:SS والنقطة الأوروبية كررتا التذكير (تدريب 08:56)
  if (hourMatch) { const h = Number(hourMatch[1]); if (h >= 9 && h <= 11) return 'morning'; if (h >= 21 && h <= 23) return 'evening'; }
  const ampm = t.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)).match(/^(\d{1,2})(?:[:.][0-5]\d(?::[0-5]\d)?)?\s*(am|pm|a\.m|p\.m|ص|م)$/); // 9pm و9ص/٩م ملزوقة كررت التذكير (مراجعة 07:56/09:26)
  if (ampm) { const h12 = Number(ampm[1]); if (h12 >= 1 && h12 <= 12) { const h = (h12 % 12) + ((ampm[2].startsWith('p') || ampm[2] === 'م') ? 12 : 0); if (h >= 9 && h <= 11) return 'morning'; if (h >= 21 && h <= 23) return 'evening'; } } // 3pm/12am خارج النوافذ كتمتا خانة لم تُرسل، عكس 15/3 المجهولتين (تدريب 08:26): صيغتان مكافئتان بنفس البوابة
  if (/^0*1$/.test(digits) || digits === 'first') return 'morning';
  if (/^0*2$/.test(digits) || digits === 'second') return 'evening';
  // «مرة وحدة» دارجة «مرة واحدة» الملتبسة حُسمت صباحية عبر وحدة
  // (مراجعة 03:56 منفذة)، و«مرة واحدة صباحي» الصريحة بقيت ملتبسة
  // فتكرر: الملتبس بلا خانة صريحة، والصريحة بعده تحسم.
  if (bare === 'مرة وحدة' || bare === 'مرة وحده' || bare.startsWith('مرة وحدة ') || bare.startsWith('مرة وحده ')) {
    const rest = bare.split(/\s+/).slice(2).join(' ');
    return SLOT_TABLE[rest] ?? s;
  }
  if (bare === 'مرة واحدة' || bare.startsWith('مرة واحدة ')) {
    const rest = bare.split(/\s+/).slice(2).join(' ');
    return SLOT_TABLE[rest] ?? s; // «مرة واحدة بس» ملتبسة و«مرة واحدة صباحي» صريحة (03:26/03:56)
  }
  if (/^(?:second|evening|two) one$/.test(bare)) return 'evening'; // one بعد فئة مسائية قلبتها ملتبسة (مراجعة 03:26)
  if (/^(?:first|morning) one$/.test(bare)) return 'morning';
  const found = [...new Set(bare.split(/\s+/).map((w) => SLOT_TABLE[w] ?? SLOT_TABLE[w.replace(/^و(?=\S)/, '')]).filter(Boolean))]; // «صباحي ومسائي» حُسمت بالأولى صامتًا: الفئتان معًا ملتبسة (مراجعة 01:56)
  // تعارض رقم/ترتيبي×فئة («٢ صباحي»/«first evening») حُسم بالفئة
  // صامتًا بينما العربي الترتيبي ملتبس (مراجعة 02:26): ملتبس كله.
  const digitSlot = bare.split(/\s+/).map((w) => {
    const d = w.replace(/[٠-٩۰-۹]/g, (c) => String(c.codePointAt(0) % 16)).replace(/^#/, '').replace(/([12])(?:st|nd)$/, '$1');
    return /^0*1$/.test(d) || d === 'first' ? 'morning' : /^0*2$/.test(d) || d === 'second' ? 'evening' : null;
  }).find(Boolean);
  if (found.length === 1 && digitSlot && digitSlot !== found[0]) return s;
  if (found.length === 1) return found[0];
  return s; // إملاء مصري بلا همزة/ثاء→تاء كرّر التذكير (تدريب 22:26) // مسا الدارجة والمؤنث الصباحية/المسائية كررا التذكير (تدريب+مراجعة 18:26) // دارجة الصبح/بالليل ومساء بعد تجريد التنوين كررت التذكير (تدريب+مراجعة 16:56)
};

// هاش بسيط حتمي (FNV-1a) — نفس التاريخ يدي نفس النتيجة دايمًا،
// وتواريخ مختلفة تتوزع على ساعات النافذة.
function hashString(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * ساعتا تذكير يوم معين (بتوقيت القاهرة)، مختارتين حتميًا من التاريخ.
 * @param {string} dateStr YYYY-MM-DD
 * @returns {{morning:{slot:string,hour:number}, evening:{slot:string,hour:number}}}
 */
export function reminderTimesForDate(dateStr) {
  // تاريخ فاسد (2026-02-30/نص/رقم) تدحرج أو أعاد NaN فمات التذكير
  // صامتًا (تدريب 23:56): رفض مسمّى بدل ساعة وهمية.
  const m = typeof dateStr === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const t = m ? Date.parse(`${dateStr}T00:00:00Z`) : NaN;
  if (!m || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== dateStr) {
    throw new RangeError(`reminder date invalid: ${String(dateStr)}`);
  }
  // المسح من المرساة خطي في الأيام: 9999 كلّف 6.5 ثانية وكل سنة
  // تضيف تكلفة بلا تغيير كود (تدريب+مراجعة 01:26): نطاق معلن مسقوف.
  if (dateStr < '2025-01-01' || dateStr > '2100-12-31') {
    throw new RangeError(`reminder date out of range: ${dateStr}`);
  }
  // «وقت مختلف كل يوم» حرفيًا: هاش اليوم وحده كرر ساعة أمس في 35% من
  // الأيام (تدريب 00:56 منفذ على 365 يومًا). الاختيار يمشي من مرساة
  // ثابتة ويزحزح عند مساواة اليوم السابق، فلا تتكرر خانة يومين ورا بعض.
  const ANCHOR = '2026-01-01';
  const dayMs = 86400000;
  const toMs = (d) => Date.parse(`${d}T00:00:00Z`);
  const toStr = (ms) => new Date(ms).toISOString().slice(0, 10);
  const pick = (slot) => {
    const { startHour, endHour } = REMINDER_WINDOWS[slot];
    const span = endHour - startHour + 1;
    const raw = (d) => hashString(`${d}:${slot}`) % span;
    let offset;
    if (dateStr >= ANCHOR) {
      let prev = null;
      for (let ms = toMs(ANCHOR); ms <= toMs(dateStr); ms += dayMs) {
        offset = raw(toStr(ms));
        if (offset === prev) offset = (offset + 1) % span;
        prev = offset;
      }
    } else {
      // حد المرساة نفسه جزء من السلسلة: بدء next بـnull كرر ساعة
      // 2025-12-31 مع يوم المرساة (مراجعة 01:26 منفذة).
      let next = raw(ANCHOR);
      for (let ms = toMs(ANCHOR) - dayMs; ms >= toMs(dateStr); ms -= dayMs) {
        offset = raw(toStr(ms));
        if (offset === next) offset = (offset + 1) % span;
        next = offset;
      }
    }
    return { slot, hour: startHour + offset };
  };
  return { morning: pick('morning'), evening: pick('evening') };
}

/**
 * قرار نقي: هل التذكير مستحق دلوقتي؟
 * @param {{date:string, hour:number, complete:boolean, sentSlots:string[]}} input
 *   date/hour بتوقيت القاهرة، complete = تسجيل اليوم كامل،
 *   sentSlots = اللي اتبعت فعلًا النهاردة من reminder_log.
 * @returns {'morning'|'evening'|null}
 */
export function dueReminderSlot({ date, hour, complete, sentSlots }) {
  // sentSlots نصًا كتم الخانتين بـincludes النصية، وساعة نصية/كسرية
  // قُبلت كرقم (تدريب 23:56): عقد مدخلات صريح.
  if (sentSlots != null && !Array.isArray(sentSlots)) throw new TypeError('sentSlots لازم مصفوفة');
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new RangeError(`reminder hour invalid: ${String(hour)}`);
  if (complete === true) return null; // 'false' النصية truthy كتمت التذكير (تدريب 00:26): الاكتمال true فقط
  const times = reminderTimesForDate(date);
  for (const slot of ['morning', 'evening']) {
    const { startHour, endHour } = REMINDER_WINDOWS[slot];
    if (hour < startHour || hour > endHour) continue;
    if (sentSlots?.some((s) => normReminderSlot(s) === slot)) continue; // خانة Morning/بياض من سجل يدوي كررت التذكير (مراجعة 12:26)
    if (hour >= times[slot].hour) return slot;
  }
  return null;
}

/** أسماء اللي لسه ما اتسجلوش النهاردة. */
export function missingNames(participants, dayRecords) {
  // participants غير مصفوفة رمى TypeError خامًا من map داخلية (تدريب 12:26)
  if (!Array.isArray(participants)) throw new TypeError('missingNames: participants لازم مصفوفة');
  const { missingIds } = dayCompleteness(participants, dayRecords);
  // اسم خام بسطر جديد زوّر سطر «تسجيل كامل» في التذكير واسم 5000 حرف
  // كسر حد Telegram كل ساعة (مراجعة 16:56 منفذة): تعقيم safeName نفسه.
  // اسم مزوّر «أحمد (#1)» اتهم حاضرًا في التذكير (مراجعة 18:56):
  // نفس نظام التمييز على كل المشاركين.
  const byId = displayLabels(participants);
  return missingIds.map((id) => byId.get(String(id)) ?? String(id));
}

function reminderText(date, missing, isolatedCount = 0, lateDay = false, hasBoard = true, orphanCount = 0) {
  // أسماء الناقصين بلا سقف تجاوزت حد Telegram 4096 عند النمو فمات
  // التذكير حتميًا كل ساعة (تدريب 17:14 منفذ): قصّ معلن بعدد الباقي.
  const shown = [];
  let used = 0;
  for (const name of missing) {
    if (used + name.length + 2 > 3500) break;
    shown.push(name); used += name.length + 2;
  }
  const rest = missing.length - shown.length;
  return [
    '🌙 تذكير مبادرة رجال الفجر',
    `تسجيل ${lateDay ? 'يوم' : 'النهاردة'} (${date}) لسه مش كامل.`, // متأخر عبر منتصف الليل سمّى أمس النهاردة (مراجعة 12:56)
    missing.length ? `اللي لسه ما اتسجلوش (${missing.length}): ${shown.join('، ')}${rest > 0 ? ` … و${rest} تانيين` : ''}` : 'كل المرئيين مسجلين.',
    // معزول هوية كان يطلع «(0): » بفراغ وأزرار لا تصلحه (مراجعة 11:26)
    ...(isolatedCount ? [`⚠️ وفيه ${isolatedCount} مشارك معزول لتعارض هوية في القاعدة — محتاج إصلاح من المالك.`] : []),
    ...(orphanCount ? [`⚠️ وفيه ${orphanCount} سجل يتيم بتاريخ اليوم بلا صف مشارك — محتاج إصلاح من المالك.`] : []), // يتيم اليوم بلا سطر تفسير تذكير بلا سبب ظاهر (تدريب 08:26)
    hasBoard ? 'سجّلهم من الزراير تحت أو من اللوحة.' : 'سجّلهم من الزراير تحت. ⚠️ زر اللوحة غايب: BOARD_URL مكسور أو غير مضبوط — محتاج إصلاح من المالك.', // نص وعد بلوحة بلا زر وكسر إعداد صامت في قناة التذكير (تدريب 05:26)
  ].join('\n');
}

function reminderMarkup(env, date) {
  const rows = [[{ text: '✅ الكل حاضر', callback_data: `all:${date}` }]];
  rows.push([{ text: '✍️ تسجيل واحد واحد', callback_data: `rec:${date}` }]);
  const boardUrl = safeBoardUrl(env);
  if (boardUrl) rows.push([{ text: '🌐 فتح اللوحة', url: boardUrl }]);
  return { inline_keyboard: rows };
}

/**
 * مستقبلو التذكير: المالك (من env دايمًا) + الـ admins النشطين اللي can_edit.
 * المشاهدون والـ admins من غير can_edit ما يوصلهمش تذكير تسجيل.
 */
export async function reminderRecipients(env) {
  const ids = new Set();
  const ownerRaw = String(env.OWNER_TELEGRAM_ID ?? '').trim();
  const ownerId = /^[1-9]\d{0,15}$/.test(ownerRaw) && Number(ownerRaw) <= 4503599627370495 ? Number(ownerRaw) : NaN; // حتى 52 بت (مراجعة 06:26) // صيغة علمية/صفر بادئ لا يمنح غريبًا تذكير المالك (تدريب 12:56/13:56)
  const botIdEarly = Number(String(env.BOT_TOKEN ?? '').split(':')[0]);
  if (Number.isSafeInteger(ownerId) && ownerId > 0 && ownerId !== botIdEarly) ids.add(ownerId);
  const results = assertD1Read(await env.DB.prepare(
    `SELECT telegram_id, role, can_edit, can_view FROM telegram_users
      WHERE active = 1 AND (${roleSql('role')} = 'owner' OR (${roleSql('role')} = 'admin' AND can_edit = 1 AND can_view = 1)) AND (SELECT COUNT(*) FROM telegram_users dup WHERE dup.telegram_id = telegram_users.telegram_id) = 1 ORDER BY telegram_id`, // fullwidth/منقّط/خفي ومكرر الهوية (مراجعة+تدريب 10:26)
  ).all(), 'reminder-recipients'); // فشل قراءة كان يسقط مشرفًا ويستهلك الخانة (تدريب 15:26)
  const botId = Number(String(env.BOT_TOKEN ?? '').split(':')[0]);
  for (const row of results) {
    // معرّف نصي النوع ('0123…' أو صيغة علمية) حوّله Number لشخص قد يكون
    // آخر بينما البوت يرفضه (مراجعة 21:26): النوع الرقمي شرط هوية.
    if (typeof row.telegram_id !== 'number') { console.error('reminder recipient non-numeric id type dropped'); continue; }
    const id = row.telegram_id;
    // مالك قاعدة قديم بعد نقل env لا يبقى مستلمًا بصلاحية مالك
    // (تدريب 19:56): يدخل فقط لو admin فعليًا بـcan_edit.
    const staleOwner = roleOf(row.role) === 'owner' && id !== ownerId; // مالك قديم fullwidth (مراجعة 10:26) // دور BLOB أرسل التذكير لمالك قديم مقفول (مراجعة 03:26) // env فاسدة/غائبة لا تُحيي مالك قاعدة في التذكير (تدريب 21:56)
    // مالك قديم يسجّل كـadmin في البوت لكنه مستبعد من التذكير كليًا
    // فسطحا صلاحية متناقضان (مراجعة 22:26 منفذة): التخفيض كامل — يدخل
    // التذكير كـadmin بأعلامه، لا بصلاحية مالك.
    // معرّف فوق 2^53 يُقرَّب عند القراءة فيروح التذكير لشخص آخر
    // صامتًا (تدريب 04:00 منفذ): بوابة عدد آمن عند حد القراءة.
    if (!Number.isSafeInteger(id) || id > 4503599627370495) { console.error('reminder recipient unsafe id dropped'); continue; } // فوق سقف Telegram 52 بت (مراجعة 07:26)
    if (id > 0 && id !== botId && (!staleOwner || (row.can_edit === 1 && row.can_view === 1))) ids.add(id);
  }
  return [...ids];
}

/**
 * تشغيلة التذكير (بيندهها الـ cron كل ساعة). بترجع ملخصًا للسجلات/الاختبارات
 * وما بترميش أخطاء: فشل إرسال لشخص ما يوقفش الباقيين.
 */
export async function runReminders(env, now = new Date(), fetchFn = fetch, scheduledTime = null) {
  const result = await runRemindersInner(env, now, fetchFn, scheduledTime);
  // إقرار فوات مساء أمس كان يُكتب قبل اكتمال المسار فموت/رمي بعده أكل
  // البلاغ، ورمي الإقرار نفسه أوقف تذكير اليوم (مراجعة+تدريب 23:26
  // منفذان): الإقرار بعد رجوع النتيجة كاملة، أفضل-جهد لا يمنع شيئًا،
  // وصفوف الإقرار القديمة تُنظّف فلا تتراكم في settings للأبد.
  // فوات الصباح بلا إقرار كرّر الأحمر كل ساعة (مراجعة 20:26): إقرار
  // مرة واحدة لليوم كمساء أمس، يُكتب بعد النتيجة ويُنظّف بعد 8 أيام.
  if ((result?.missedMorning || result?.reason === 'missed-morning') && result.date) {
    try {
      await env.DB.prepare(
        'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
      ).bind(`missed_morning_reported:${result.date}`, result.date).run();
      const oldM = new Date(`${result.date}T00:00:00Z`); oldM.setUTCDate(oldM.getUTCDate() - 8);
      await env.DB.prepare(
        "DELETE FROM settings WHERE substr(key, 1, 24) = 'missed_morning_reported:' AND key < ?",
      ).bind(`missed_morning_reported:${oldM.toISOString().slice(0, 10)}`).run();
    } catch (err) { console.error('missed-morning ack failed:', err); }
  }
  if (result?.missedEvening && result.date) {
    try {
      const y = new Date(`${result.date}T00:00:00Z`); y.setUTCDate(y.getUTCDate() - 1);
      const yesterday = y.toISOString().slice(0, 10);
      await env.DB.prepare(
        'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
      ).bind(`missed_evening_reported:${yesterday}`, result.date).run();
      const old = new Date(`${result.date}T00:00:00Z`); old.setUTCDate(old.getUTCDate() - 8);
      await env.DB.prepare(
        "DELETE FROM settings WHERE substr(key, 1, 24) = 'missed_evening_reported:' AND key < ?" // _ في LIKE wildcard (مراجعة 16:56),
      ).bind(`missed_evening_reported:${old.toISOString().slice(0, 10)}`).run();
    } catch (err) { console.error('missed-evening ack failed:', err); }
  }
  return result;
}

async function runRemindersInner(env, now = new Date(), fetchFn = fetch, scheduledTime = null) {
  // تأخير منصة بعد نافذة التذكير أضاعه رغم جدولة داخلها وscheduledTime
  // يُتجاهل (تدريب 10:56 منفذ): سماح ساعتين بقرار وقت الجدولة،
  // والاكتمال يُقرأ لحظة التنفيذ فلا إرسال بعد اكتمال فعلي.
  const schedMs = typeof scheduledTime === 'number' ? scheduledTime : Date.parse(scheduledTime ?? '');
  // تبكير ثوانٍ عند آخر النافذة ضيّع التذكير بلا تعويض (تدريب 04:26):
  // سماح انحراف 5 دقائق للأمام، وأبعد من كده جدولة مستقبلية تُتجاهل.
  const effectiveNow = Number.isFinite(schedMs) && now.getTime() - schedMs >= -5 * 60e3 && now.getTime() - schedMs <= 2 * 3600e3
    ? new Date(schedMs) : now;
  const { date, hour } = cairoNowParts(effectiveNow);
  // سماح التأخير رجع بقرار الاستحقاق لوقت الجدولة فضيّع خانة مستحقة
  // لحظة التنفيذ نفسها (تدريب 12:26 منفذ): الاستحقاق الآن أو وقت
  // الجدولة لنفس اليوم، والحجز يمنع التكرار.
  const actualParts = cairoNowParts(now);
  const actualHour = actualParts.date === date ? actualParts.hour : hour;
  const dueEither = (complete, sentSlots) =>
    dueReminderSlot({ date, hour: actualHour, complete, sentSlots })
    || dueReminderSlot({ date, hour, complete, sentSlots });
  // قبل بداية المبادرة التذكير كان يطلب تسجيل يوم ممنوع تسجيله وأزراره
  // ترد «تاريخ غير صالح» (تدريب 03:56 منفذ): حالة «لسه ما بدأناش» صريحة
  // قبل الحجز والإرسال، وثابت البداية حد في التذكير كما في التسجيل.
  // التنظيف قبل أي رجوع/قراءة لوحة: كان محبوسًا خلفهما فشاخت القيمة
  // المسمومة أثناء عطل D1 حتى حجبت تذكيرًا (مراجعة 12:56).
  // تنظيف مهلة flood المسمومة كان محبوسًا خلف خانة مستحقة وقيمة واحدة
  // فشاخت حتى دخلت نطاق السقف وحجبت تذكيرًا (مراجعة 12:26): كل القيم
  // فوق السقف تُمسح في كل تشغيلة قبل أي بوابة، أفضل-جهد بلا إيقاف.
  try {
    const poisonRows = assertD1Read(await env.DB.prepare(
      "SELECT value FROM settings WHERE key = 'tg_retry_until'",
    ).all(), 'tg-retry-until-poison');
    for (const value of new Set(poisonRows.map((r) => r?.value))) {
      // فشل حذف قيمة أوقف تنظيف الباقي (مراجعة 12:56): عزل لكل قيمة.
      try {
        if (Number(dbText(value) ?? NaN) > now.getTime() + TG_RETRY_CAP_SECONDS * 1000) {
          await env.DB.prepare("DELETE FROM settings WHERE key = 'tg_retry_until' AND value = ?").bind(value).run();
        }
      } catch (err) { console.error('tg_retry_until poison delete failed:', err); }
    }
  } catch (err) { console.error('tg_retry_until poison cleanup failed:', err); }
  if (date < INITIATIVE_START) {
    return { sent: false, date, hour, reason: 'not-started', times: date >= '2025-01-01' && date <= '2100-12-31' ? reminderTimesForDate(date) : null }; // قبل 2025 رمي بدل not-started (مراجعة 06:56)
  }
  const { participants, records, startDate, isolatedParticipantIds = [], isolatedCount = isolatedParticipantIds.length, orphanRecordDates = {} } = await getBoardData(env);
  const orphanOn = (d) => orphanRecordDates[d] ?? 0; // يتيم النهاردة أعلن complete صامتًا (تدريب 08:26)
  // start_date مستقبلي بغلطة سنة: التذكير طالب بتسجيل أزراره مرفوضة
  // before-start مرتين يوميًا وcron أخضر (تدريب 07:26 منفذ). «يوم
  // قابل للتسجيل» محمول واحد: بداية مستقبلية = لسه ما بدأناش.
  if (startDate && startDate > date) {
    return { sent: false, date, hour, reason: 'not-started', times: date >= '2025-01-01' && date <= '2100-12-31' ? reminderTimesForDate(date) : null }; // قبل 2025 رمي بدل not-started (مراجعة 06:56)
  }
  // تاريخ بصفر-عرض داخلي أو أرقام fullwidth لم يُجلب أصلًا فتكرر التذكير
  // رغم تطبيع ما وصل (مراجعة 22:26 منفذة): الترشيح نفسه مطبَّع في SQL.
  const normDateSql = (col) => [...'０１２３４５６７８９٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'].reduce( // عربية مشرقية/فارسية: تاريخ يدوي بها كرر التذكير (تدريب 08:56)
    (e, ch, i) => `replace(${e}, '${ch}', '${i % 10}')`,
    // Cf إضافية (U+2061/U+202A/U+180E/U+0600) في تاريخ سجل كانت تمنع
    // الجلب فيتكرر التذكير (مراجعة 05:56)؛ العمق محدود ضد parser stack
    ['8203', '8204', '8205', '65279', '8288', '173', '8206', '8207', '1564',
      '8289', '8290', '8291', '8298', '8300', '6158', '8234', '8235', '8236', '8237', '8238', '1536']
      .reduce((e, c) => `replace(${e}, char(${c}), '')`, col));
  // مجموعة تجريد SQL أضيق من normLogDate («»/؛ بادئة) فالصف لا يُجلب
  // أصلًا ويتكرر التذكير (مراجعة 10:26): مجموعة واحدة مطابقة حرفيًا
  // لJS، وتُستعمل لليوم وأمس معًا فلا يتخلف استعلام عن إصلاح أخيه.
  const logTrim = `${SQL_WS} || char(40,41,91,93,123,125,60,62,171,187,34,39,46,33,1567,63,1548,44,1563,59,58,8230)`;
  const logFetch = `substr(date, 1, 10) = ? OR trim(date, ${logTrim}) = ? OR trim(replace(${normDateSql('date')}, '/', '-'), ${logTrim}) = ? OR trim(replace(${normDateSql('date')}, '.', '-'), ${logTrim}) = ? OR trim(${normDateSql('date')}, ${logTrim}) = replace(?, '-', '') OR substr(trim(replace(replace(${normDateSql('date')}, '/', '-'), '.', '-'), ${logTrim}), 7, 4) || '-' || substr(trim(replace(replace(${normDateSql('date')}, '/', '-'), '.', '-'), ${logTrim}), 4, 2) || '-' || substr(trim(replace(replace(${normDateSql('date')}, '/', '-'), '.', '-'), ${logTrim}), 1, 2) = ? OR date LIKE substr(?, 1, 4) || '%' OR substr(date, 7, 4) = substr(?, 1, 4)`; // عربي/فارسي DMY/مضغوط/منقّط لا يُجلب أصلًا فتكرر رغم تطبيع JS (مراجعة 23:56) // DMY لا يُجلب أصلًا فلا ينفع تطبيعه (مراجعة 14:56) // غير المبطّن 2027-1-1 لا يطابق أي ترشيح فيتكرر (تدريب 12:56)
  const sentRows = assertD1Read(await env.DB.prepare(
    `SELECT date, slot FROM reminder_log WHERE ${logFetch}`,
  ).bind(date, date, date, date, date, date, date, date).all(), 'reminder-log');
  // خانة بصيغة Morning من جدول أقدم من CHECK أرسلت تذكيرًا ثانيًا
  // (تدريب 20:56 منفذ)، وبمحرف صفري أو تاريخ بمسافة أخيرة كررت
  // التذكير وزوّرت الفوات (مراجعة 21:26): تطبيع واحد للخانة والتاريخ.
  // خانة fullwidth (ｍｏｒｎｉｎｇ) بلا NFKC أرسلت تذكيرًا مكررًا (مراجعة 21:56)
  const normSlot = normReminderSlot; // سجل BLOB كرر التذكير (مراجعة 03:26)؛ ترقيم طرفي morning. كرره (مراجعة 09:26)
  const normLogDate = (v) => (dbText(v) ?? '').normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-') // شرطة مطبعية en-dash في تاريخ سجل كررت التذكير (مراجعة 07:56)
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.codePointAt(0) % 16)) // أرقام عربية/فارسية كـnormDateSql (تدريب 08:56)
    .replace(/[\p{Default_Ignorable_Code_Point}]/gu, '').trim()
    .replace(/^[\s()\[\]{}<>«»\x22\x27.!؟?،,؛;:…]+|[\s()\[\]{}<>«»\x22\x27.!؟?،,؛;:…]+$/gu, '') // (2027-01-01) كرر التذكير (مراجعة 09:56)
    .replace(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})/, (m, y, mo, d) => `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`) // منقّط 2027.01.01 كرر التذكير (مراجعة 14:56)
    .replace(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/, (m, d, mo, y) => `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`) // DMY مصري 01/01/2027 كرر التذكير (مراجعة 14:56) // فاصل / وغير مبطّن كررا التذكير (مراجعة 09:56، تدريب 12:56)
    .replace(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[ T])/, (m, y, mo, d) => `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`)
    .replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') // تاريخ مضغوط 20270101 كرر التذكير (مراجعة 17:56)
    .replace(/^(\d{4}-\d{2}-\d{2})[ T].*$/, '$1'); // substr في SQL يجلب لاحقة وقت ثم الترشيح كان يرفضها فيتكرر التذكير (مراجعة 09:26)
  const sentSlots = sentRows.filter((r) => r.date === undefined || normLogDate(r.date) === date)
    .map((r) => normSlot(r.slot)).filter((s) => s === 'morning' || s === 'evening');
  // صفر مشاركين اكتمال فراغي (every على []) كان يوقف التذكير بصمت
  // كأنه يوم مكتمل (تدريب 01:26 منفذ): حالة مستقلة تُبلَّغ لا نجاح.
  // والخانات المرسلة فعلًا تُقرأ قبل التصنيف: تعطيل الكل بعد إرسال
  // الخانة كان يحوّل بقية النافذة لفشل cron كاذب (مراجعة 02:26).
  // فوات مساء أمس كان يُفحص قبل 9 صباحًا بس، فأول تشغيلة 11:00 أرسلت
  // الصباحي أخضر بلا إشارة واكتمال اليوم محاه (مراجعة 22:26 منفذة):
  // العلم يُحسب أي ساعة ويُرفق بكل نتيجة، وscheduled يرمي به. وحسابه
  // قبل رجوع صفر المشاركين ومعزول بخطئه: صفر مشاركين ابتلعه، ورمي
  // كتابة إقراره أوقف تذكير اليوم (مراجعة 23:26 منفذة).
  let missedEveningFlag = false;
  let missedEveningCheckFailed = false;
  try {
    const y = new Date(`${date}T00:00:00Z`); y.setUTCDate(y.getUTCDate() - 1);
    const yesterday = y.toISOString().slice(0, 10);
    // صفر مشاركين اكتماله فراغي فيبتلع العلم (مراجعة 23:26): بلا
    // مشاركين، غياب أي سجل أمس هو غياب دليل اكتمال لا اكتمال.
    // اكتمال أمس بلا خصم المعزول بلّغ «مفيش فوات» رغم أن تذكير المساء
    // كان مستحقًا بسببه وحده (مراجعة 23:26 بتنفيذ): نفس دلالة اليوم.
    const yesterdayComplete = participants.length
      ? dayCompleteness(participants, records[yesterday]).complete && !isolatedCount && !orphanOn(yesterday)
      : Object.keys(records[yesterday] ?? {}).length > 0;
    // أمس قبل start_date المضبوط كان مكبوتًا not-started فبلاغ فوته
    // كاذب وcron أحمر عن يوم غير قابل للتسجيل (مراجعة 11:26)
    if (yesterday >= INITIATIVE_START && !(startDate && yesterday < startDate) && !yesterdayComplete) {
      const yRows = assertD1Read(await env.DB.prepare(
        `SELECT date, slot FROM reminder_log WHERE ${logFetch}`, // أمس لم يصله إصلاح أقواس/شرطة اليوم فبلاغ فوات كاذب (مراجعة 10:26)
      ).bind(yesterday, yesterday, yesterday, yesterday, yesterday, yesterday, yesterday, yesterday).all(), 'reminder-log-yesterday');
      missedEveningFlag = !yRows.some((r) => (r.date === undefined || normLogDate(r.date) === yesterday) && normSlot(r.slot) === 'evening');
      if (missedEveningFlag) {
        // بلا إقرار تكرر البلاغ أحمر كل ساعة طول اليوم فغرق فشل جديد
        // (مراجعة 22:56 منفذة): إقرار مرة واحدة لكل أمس يُقرأ هنا
        // ويُكتب في الغلاف بعد رجوع النتيجة (تدريب 23:26).
        const ackRows = assertD1Read(await env.DB.prepare(
          'SELECT key FROM settings WHERE key = ?',
        ).bind(`missed_evening_reported:${yesterday}`).all(), 'missed-evening-ack');
        if (ackRows.length) missedEveningFlag = false;
      }
    }
  } catch (err) {
    // فشل الفحص نفسه كان يرجع complete أخضر (مراجعة 23:56 منفذة):
    // علم صريح يرمي به scheduled، بلا إقرار وبلا إيقاف تذكير اليوم.
    missedEveningCheckFailed = true;
    console.error('missed-evening check failed:', err);
  }
  const missedEveningPart = {
    ...(missedEveningFlag ? { missedEvening: true } : {}),
    ...(missedEveningCheckFailed ? { missedEveningCheckFailed: true } : {}),
  };
  if (!participants.length) {
    // برّه نوافذ التذكير ده مش فشل cron كل ساعة (مراجعة 01:56):
    // التصنيف الأحمر جوه النافذة المستحقة بس.
    const due = dueEither(false, sentSlots);
    return { sent: false, date, hour, reason: due ? 'no-participants' : 'not-due', ...missedEveningPart, times: reminderTimesForDate(date) };
  }
  const { complete: completeVisible } = dayCompleteness(participants, records[date]);
  const complete = completeVisible && !isolatedCount && !orphanOn(date); // معزول هوية أوقف التذكير باكتمال كاذب (مراجعة 10:56) ويتيم اليوم مثله مقيّدًا بتاريخه لا كل التاريخ (تدريب 08:26)

  const slot = dueEither(complete, sentSlots);
  // إقرار فوات صباح اليوم: بلاغ واحد لا أحمر كل ساعة (مراجعة 20:26)
  let missedMorningAcked = false;
  if (!complete && !sentSlots.includes('morning')) {
    try {
      const ackM = assertD1Read(await env.DB.prepare(
        'SELECT key FROM settings WHERE key = ?',
      ).bind(`missed_morning_reported:${date}`).all(), 'missed-morning-ack');
      missedMorningAcked = ackM.length > 0;
    } catch (err) { console.error('missed-morning ack read failed:', err); }
  }
  const missedMorningFlag = slot === 'evening' && !complete && !sentSlots.includes('morning') && !missedMorningAcked;
  if (!slot) {
    // فوات نافذة الصباح كلها بعطل cron كان يتصنف «مش مستحق» أخضر
    // (تدريب 09:56 منفذ): أول ساعة بعد النافذة بلاغ أحمر مرة واحدة.
    // بلاغ الفوات نفسه كان له نافذة ساعة واحدة والمساء بلا بلاغ
    // (تدريب 10:26 منفذ): عطل 9-13 أو مسائي كامل رجع not-due أخضر.
    // التصنيف حالة ممتدة لحد النافذة التالية، ومساء أمس يُفحص قبل
    // صباح النهاردة ما دام اليوم لسه ناقصًا وخانته ما اتبعتتش.
    // فوات الصباح كان يختفي داخل نافذة المساء قبل خانته (مراجعة
    // 17:26 منفذة): التصنيف لآخر اليوم لا لبداية المساء.
    const missedMorning = !complete && Math.max(hour, actualHour) > REMINDER_WINDOWS.morning.endHour // جدولة متأخرة التنفيذ فاتتها النافذة فعليًا (مراجعة 15:26)
      && !sentSlots.includes('morning') && !missedMorningAcked;
    const missedEvening = missedEveningFlag;
    return {
      sent: false,
      date,
      hour,
      reason: complete && !missedEvening ? 'complete'
        : missedMorning ? 'missed-morning' : missedEvening ? 'missed-evening' : 'not-due',
      ...missedEveningPart,
      times: reminderTimesForDate(date),
    };
  }

  // مهلة 429 لا تعيش داخل تشغيلة واحدة: تشغيلة الساعة التالية ضربت
  // الحظر من جديد ففاقمته (تدريب 17:56 منفذ). المهلة محفوظة في
  // settings وتُفحص قبل الحجز، والوقوف معلن بسبب rate-limited.
  const retryRows = assertD1Read(await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key = 'tg_retry_until'",
  ).all(), 'tg-retry-until');
  // صفوف مكررة: أكبر قيمة صالحة ضمن السقف، لا أول صف (مراجعة 11:26)
  const retryVals = retryRows.map((r) => Number(dbText(r?.value) ?? NaN)) // مهلة BLOB (مراجعة 03:26)
    .filter((v) => Number.isFinite(v) && v <= now.getTime() + TG_RETRY_CAP_SECONDS * 1000);
  const retryUntil = retryVals.length ? Math.max(...retryVals) : NaN;
  const retryRow = retryRows.find((r) => Number(dbText(r?.value) ?? NaN) > now.getTime() + TG_RETRY_CAP_SECONDS * 1000);
  // قيمة أبعد من سقف الحفظ فساد/قيمة شاذة قبل السقف: تجاهلها بدل قفل
  // التذكيرات لسنين (مراجعة 18:26).
  // قيمة فوق السقف تُتجاهل لكنها بقيت في settings فدخلت النطاق بعد
  // يوم وحجبت خانة كأنها حظر حقيقي (مراجعة 20:56 منفذة بتشغيلتين):
  // الفاسد يُمسح عند اكتشافه أفضل-جهد قبل الحجز — وقبل رجوع
  // rate-limited أيضًا، فالرجوع المبكر كان يتجاوز التنظيف (مراجعة 11:56).
  if (retryRow) {
    try {
      // مسح غير مشروط قد يمسح مهلة 429 صالحة حُفظت بين القراءة
      // والمسح (مراجعة 03:26): المسح مقيد بالقيمة المسمومة المقروءة.
      await env.DB.prepare("DELETE FROM settings WHERE key = 'tg_retry_until' AND value = ?").bind(retryRow.value).run();
    } catch { console.error('tg_retry_until poisoned cleanup failed'); }
  }
  if (Number.isFinite(retryUntil) && retryUntil > now.getTime()
    && retryUntil <= now.getTime() + TG_RETRY_CAP_SECONDS * 1000) {
    return { sent: false, date, hour, slot, reason: 'rate-limited', retryUntil, ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }

  // حجز التذكير في السجل قبل الإرسال عشان تشغيلتين متزامنتين ما يكرروش.
  const claim = await env.DB.prepare(
    'INSERT OR IGNORE INTO reminder_log (date, slot) VALUES (?, ?)',
  )
    .bind(date, slot)
    .run();
  // فشل إدراج الحجز نفسه كان يتصنف already-sent أخضر فيضيع التذكير
  // بلا إشارة (مراجعة 18:26): خسارة السباق changes=0 وحدها already،
  // وsuccess:false/غياب meta فشل صريح يدخل رمي scheduled.
  if (!claim || claim.success === false || !claim.meta) {
    return { sent: false, date, hour, slot, reason: 'claim-failed', ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  // changes نصية '0' truthy فأرسلت رغم خسارة الحجز (مراجعة 03:26)
  if (!Number.isSafeInteger(claim.meta.changes) || claim.meta.changes < 0) {
    return { sent: false, date, hour, slot, reason: 'claim-failed', ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  if (!claim.meta.changes) {
    return { sent: false, date, hour, slot, reason: 'already-sent', ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }

  // فك الحجز نفسه قد يرمي فيجمّد الخانة ويخفي سبب الفشل الأصلي
  // (مراجعة 06:26 بمحاكاة): أفضل جهد مع علم يبقي cron أحمر.
  let releaseFailed = false;
  const releaseClaim = async () => {
    try {
      const released = await env.DB.prepare('DELETE FROM reminder_log WHERE date = ? AND slot = ?')
        .bind(date, slot).run();
      if (released?.success === false) releaseFailed = true; // success:false بلا رمي كان يجمّد الخانة خضراء (مراجعة 13:56)
    } catch { releaseFailed = true; }
  };
  // اكتمال اليوم أثناء التشغيلة بعد اللقطة كان لا يوقف الإرسال
  // (تدريب 06:26 منفذ، مهمة 67): إعادة قراءة بعد الحجز قبل الإرسال.
  // عطل D1 عابر في القراءة الطازجة بعد الحجز جمّد الخانة بلا إرسال ولا
  // إعادة محاولة (تدريب 09:26 منفذ): كل await بعد الحجز وقبل أول أثر
  // خارجي جوه نطاق فك الحجز، لا نقطة واحدة ممثلة للباقي.
  let fresh;
  try {
    fresh = await getBoardData(env);
  } catch (err) {
    await releaseClaim();
    throw err;
  }
  // صفر مشاركين في القراءة الطازجة كان يتصنف «complete» فراغيًا ويفك
  // الحجز بهدوء (مراجعة 06:56 منفذة): لا هدف أصلًا تصنيف مستقل أحمر.
  if (!fresh.participants.length) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'no-participants', releaseFailed, ...missedEveningPart };
  }
  if (dayCompleteness(fresh.participants, fresh.records[date]).complete && !(fresh.isolatedCount ?? fresh.isolatedParticipantIds?.length) && !(fresh.orphanRecordDates?.[date] ?? 0)) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'complete', releaseFailed, ...missedEveningPart };
  }

  let delivered = 0;
  const failures = [];
  let recipients;
  try {
    recipients = await reminderRecipients(env);
  } catch (err) {
    // استثناء بعد الحجز وقبل أي إرسال جمّد الخانة (تدريب 01:56):
    // فك الحجز على كل مخارج الفشل قبل أول أثر خارجي.
    await releaseClaim();
    throw err;
  }
  // اكتمال أثناء جلب المستلمين كان يبعت تذكيرًا يتهم مسجَّلين
  // (تدريب 17:26 منفذ): إعادة الفحص آخر خطوة قبل الأثر الخارجي،
  // وأي await بعدها يعيد فتح السباق.
  try {
    fresh = await getBoardData(env);
  } catch (err) {
    await releaseClaim();
    throw err;
  }
  if (!fresh.participants.length) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'no-participants', releaseFailed, ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  if (dayCompleteness(fresh.participants, fresh.records[date]).complete && !(fresh.isolatedCount ?? fresh.isolatedParticipantIds?.length) && !(fresh.orphanRecordDates?.[date] ?? 0)) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'complete', releaseFailed, ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  // النص من القراءة الطازجة لا لقطة ما قبل الحجز: تسجيل جزئي أثناء
  // التشغيلة كان يخلي التذكير يطالب بشخص اتسجل فعلًا (تدريب ومراجعة
  // 06:56 منفذان).
  // صفر مستلمين (مالك فاسد الإعداد ولا مشرف مؤهل) اتصنف no-delivery
  // بفشل فارغ فدارت إعادة المحاولة على سبب لا يعالجه الانتظار
  // (تدريب 03:26 منفذ): سبب مسمّى يسمّي كسر الإعداد، والحجز يُفك
  // فإصلاح الإعداد داخل النافذة يلحق الخانة.
  if (!recipients.length) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'no-recipients', recipients, failures: [], releaseFailed, ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  let text = reminderText(date, missingNames(fresh.participants, fresh.records[date]), fresh.isolatedCount ?? fresh.isolatedParticipantIds?.length ?? 0, actualParts.date !== date, !!safeBoardUrl(env), fresh.orphanRecordDates?.[date] ?? 0);
  const markup = reminderMarkup(env, date);
  let retryAfter = null;
  let saw429 = false; // 429 بلا retry_after حظر قائم برضه (مراجعة 18:56)
  let completedDuringDelivery = false;
  let revokedDuringDelivery = 0;
  let seenRecipients = 0; // الملغي يُعدّ: إلغاء الأول أسقط إعادة فحص الثاني (مراجعة 07:26)
  let recheckFailed = false;
  let noParticipantsDuringDelivery = false;
  for (const chatId of recipients) {
    // نص لقطة واحدة تقادم أثناء الإرسال التسلسلي: اكتمال اليوم بعد
    // أول مستلم كان يبعت لباقيهم اتهامًا لمسجَّلين (تدريب 01:56 منفذ).
    // إعادة فحص قبل كل أثر خارجي، والنص يُبنى من أحدث ناقصين.
    if (seenRecipients > 0) { // متخطّى ملغي لا يعيد فتح باب بلا فحص لمن بعده
      seenRecipients += 1;
      const nowFresh = await getBoardData(env).catch(() => null);
      if (!nowFresh) {
        // فشل قراءة إعادة الفحص كان fail-open: نص قديم يتهم مسجَّلين
        // بعد اكتمال اليوم بلا علم (مراجعة 02:26). النص غير موثوق
        // فالوقوف عن باقي المستلمين وعلم صريح في النتيجة.
        recheckFailed = true;
        break;
      }
      if (!nowFresh.participants.length) {
        // صفر مشاركين أثناء الإرسال اكتمال فراغي يخفي انهيار القائمة
        // (مراجعة 02:26): وقوف بتصنيفه الأحمر لا «اكتمل».
        noParticipantsDuringDelivery = true;
        break;
      }
      if (dayCompleteness(nowFresh.participants, nowFresh.records[date]).complete && !(nowFresh.isolatedCount ?? nowFresh.isolatedParticipantIds?.length) && !(nowFresh.orphanRecordDates?.[date] ?? 0)) {
        completedDuringDelivery = true;
        break;
      }
      text = reminderText(date, missingNames(nowFresh.participants, nowFresh.records[date]), nowFresh.isolatedCount ?? nowFresh.isolatedParticipantIds?.length ?? 0, actualParts.date !== date, !!safeBoardUrl(env), nowFresh.orphanRecordDates?.[date] ?? 0);
    } else {
      seenRecipients += 1;
    }
    // أهلية المستلم لقطة واحدة: مشرف أُلغيت صلاحيته بعد أول إرسال وصله
    // التذكير (تدريب 06:26)، وإلغاء أول مستلم أثناء قراءة اللوحة
    // الطازجة قبل أول إرسال كان خارج الفحص أصلًا (مراجعة 06:56 منفذة):
    // إعادة فحص «لمن» قبل كل إرسال بما فيه الأول، وفشل قراءتها يقف
    // مغلقًا كفشل إعادة فحص الاكتمال.
    {
      const eligibleNow = await reminderRecipients(env).catch(() => null);
      if (!eligibleNow) { recheckFailed = true; break; }
      if (!eligibleNow.includes(chatId)) { revokedDuringDelivery += 1; continue; }
    }
    // فحص الأهلية await بعد فحص الاكتمال أعاد فتح سباق اتهام مسجَّلين
    // (مراجعة 14:56): اكتمال أخير بعد الأهلية وقبل الإرسال مباشرة،
    // ونافذة إلغاء الأهلية الباقية أصغر وموثقة هنا.
    {
      const lastFresh = await getBoardData(env).catch(() => null);
      if (!lastFresh) { recheckFailed = true; break; }
      if (!lastFresh.participants.length) { noParticipantsDuringDelivery = true; break; }
      if (dayCompleteness(lastFresh.participants, lastFresh.records[date]).complete && !(lastFresh.isolatedCount ?? lastFresh.isolatedParticipantIds?.length) && !(lastFresh.orphanRecordDates?.[date] ?? 0)) {
        completedDuringDelivery = true; break;
      }
      text = reminderText(date, missingNames(lastFresh.participants, lastFresh.records[date]), lastFresh.isolatedCount ?? lastFresh.isolatedParticipantIds?.length ?? 0, actualParts.date !== date, !!safeBoardUrl(env), lastFresh.orphanRecordDates?.[date] ?? 0);
    }
    try {
      await sendMessage(env, chatId, text, markup, fetchFn);
      delivered += 1;
    } catch (err) {
      const permanent = err?.errorCode === 403 || /chat not found/i.test(String(err?.message ?? ''));
      failures.push({ chatId, error: String(err?.message ?? err), ...(permanent ? { permanent: true } : {}), ...(err?.ambiguous ? { ambiguous: true } : {}), ...(err?.retryAfter !== undefined ? { retryAfter: err.retryAfter } : {}) });
      // 429 حظر على البوت كله لا مستلم واحد: الوقوف فورًا بدل تفاقمه
      // بباقي المحاولات (تدريب 17:14 منفذ)، والمهلة تظهر في النتيجة.
      if (err?.errorCode === 429) {
        saw429 = true;
        retryAfter = err.retryAfter ?? null;
        if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
          // سقف وفحص نجاح: قيمة شاذة قفلت سنين وsuccess:false ابتُلع
          // (مراجعة 18:26). tg() بيحفظ مركزيًا كمان؛ ده تأكيد بوقت التشغيلة.
          const capped = Math.min(Math.max(0, Number(retryAfter)), TG_RETRY_CAP_SECONDS);
          const saved = await env.DB.prepare(
            "INSERT INTO settings (key, value) VALUES ('tg_retry_until', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(excluded.value AS INTEGER) > CAST(settings.value AS INTEGER) OR CAST(settings.value AS INTEGER) > ?",
          ).bind(String(now.getTime() + capped * 1000), String(now.getTime() + TG_RETRY_CAP_SECONDS * 1000)).run() // الأكبر يكسب في SQL فحفظ tg() المركزي بلحظة الـ429 لا يُقصَّر (مراجعة 18:56)
            .catch((e) => { console.error('reminder retry_until save failed:', e); return null; });
          if (saved?.success === false) console.error('reminder retry_until save success:false');
        }
        break;
      }
    }
  }

  // إشعار الحظر الدائم كان بعد فرع صفر التوصيل فلا يصل أبدًا عند فشل
  // الكل، وقائمته بلا سقف تتجاوز 4096 فتُبتلع (مراجعة 10:26): الإشعار
  // قبل الفرع وبقائمة مقصوصة معلنة العدد.
  const permanent = failures.filter((f) => f.permanent);
  const ambiguous = failures.filter((f) => f.ambiguous); // غامض بلا إشعار مالك صمت رغم بقاء الحجز (تدريب 09:26)
  let ownerNotified = false;
  // إشعار مالك بعد 429 رسالة إضافية أثناء flood-wait تفاقم الحظر
  // (مراجعة 18:26 منفذة): يُتخطى في نفس التشغيلة والفشل باقٍ بالنتيجة.
  if ((permanent.length || ambiguous.length) && !saw429 && retryAfter === null && !failures.some((f) => f.retryAfter !== undefined)) {
    const ownerRaw2 = String(env.OWNER_TELEGRAM_ID ?? '').trim();
    const ownerId2 = /^[1-9]\d{0,15}$/.test(ownerRaw2) && Number(ownerRaw2) <= 4503599627370495 ? Number(ownerRaw2) : NaN;
    if (Number.isSafeInteger(ownerId2) && [...permanent, ...ambiguous].some((f) => f.chatId !== ownerId2)) { // مالك غامض نفسه لا يحجب إشعاره عن محظور آخر (09:26)
      try {
        const shown = permanent.slice(0, 10).map((f) => f.chatId).join('، ');
        const shownAmb = ambiguous.slice(0, 10).map((f) => f.chatId).join('، ');
        await sendMessage(env, ownerId2,
          [permanent.length ? `⚠️ التذكير ما وصلش لـ${shown}${permanent.length > 10 ? ` و${permanent.length - 10} تانيين` : ''}: غالبًا حظر البوت أو لسه ما بعتش /start. خليه يفك الحظر ويبعت /start.` : '',
            ambiguous.length ? `⚠️ توصيل التذكير غامض لـ${shownAmb}${ambiguous.length > 10 ? ` و${ambiguous.length - 10} تانيين` : ''}: ممكن يكون وصل فعلًا (نتيجة Telegram غير مؤكدة/انحراف تاريخ)، فالحجز باقي ومفيش إعادة في نفس الخانة.` : ''].filter(Boolean).join('\n'),
          undefined, fetchFn);
        ownerNotified = true;
      } catch { /* الإشعار أفضل جهد؛ الفشل نفسه في failures ويُرمى في scheduled */ }
    }
  }

  // اكتمال أثناء الإرسال مع صفر توصيل صُنّف no-delivery أحمر رغم اكتمال
  // اليوم (مراجعة 13:56): نفس تصنيف فرع التوصيل الجزئي، بلا فشل حقيقي.
  if (delivered === 0 && completedDuringDelivery && !failures.length) {
    await releaseClaim();
    return { sent: false, date, hour, slot, reason: 'complete', completedDuringDelivery: true, recipients, failures, releaseFailed, ...(revokedDuringDelivery ? { revokedDuringDelivery } : {}), ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
  }
  if (delivered === 0) {
    // نتيجة غامضة (200 بجسم فاسد) قد تكون وصلت: فك الحجز كرّر التذكير
    // في نفس الخانة (تدريب 19:56 منفذ) فالحجز يبقى والسبب معلن.
    if (failures.some((f) => f.ambiguous)) {
      return { sent: false, date, hour, slot, reason: 'ambiguous-delivery', recipients, failures, releaseFailed: false, ...(ownerNotified ? { ownerNotified } : {}), ...(revokedDuringDelivery ? { revokedDuringDelivery } : {}), ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart };
    }
    // محدش وصله حاجة: فك الحجز عشان الساعة الجاية جوه النافذة تحاول تاني.
    await releaseClaim();
    // إلغاء الكل أثناء الإرسال صُنّف no-delivery بفشل فارغ وضاع عدد
    // الملغيين (مراجعة 13:26): سبب مميز والعدد في كل مخرج صفر توصيل.
    const allRevoked = !failures.length && !recheckFailed && !noParticipantsDuringDelivery
      && revokedDuringDelivery === recipients.length;
    return { sent: false, date, hour, slot, reason: allRevoked ? 'all-revoked' : 'no-delivery', recipients, failures, releaseFailed, ...(revokedDuringDelivery ? { revokedDuringDelivery } : {}), ...(recheckFailed ? { recheckFailed: true } : {}), ...(noParticipantsDuringDelivery ? { noParticipantsDuringDelivery: true } : {}), ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart, ...(retryAfter !== null ? { retryAfter } : {}), ...(ownerNotified ? { ownerNotified } : {}) };
  }

  return { sent: true, date, hour, slot, recipients, delivered, failures, ...(revokedDuringDelivery ? { revokedDuringDelivery } : {}), ...(completedDuringDelivery ? { completedDuringDelivery: true } : {}), ...(recheckFailed ? { recheckFailed: true } : {}), ...(noParticipantsDuringDelivery ? { noParticipantsDuringDelivery: true } : {}), ...(ownerNotified ? { ownerNotified } : {}), ...(missedMorningFlag ? { missedMorning: true } : {}), ...missedEveningPart, ...(retryAfter !== null ? { retryAfter } : {}) };
}
