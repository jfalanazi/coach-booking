// أدوات مشتركة لصفحات الحجز (المتدرّب والمدرّب)
// القيم من app/config.js
const API = CONFIG.api;
const COACH_WA = CONFIG.whatsapp;
const BOOK_URL = new URL('book/', CONFIG.site).href;
const ME_URL = new URL('me/', CONFIG.site).href;

const DAYS = {
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const DAYS_SHORT = { ar: DAYS.ar, en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] };
const MONTHS = {
  ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (opts.key) headers['X-Key'] = opts.key;
  let res;
  try {
    res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  } catch (e) {
    return { ok: false, error: 'network' };
  }
  try { return await res.json(); } catch (e) { return { ok: false, error: 'server' }; }
}

// "18:30" → "6:30 مساءً" / "6:30 PM"
function fmtTime(t, lang) {
  let [h, m] = t.split(':').map(Number);
  const mm = m ? ':' + String(m).padStart(2, '0') : '';
  if (lang === 'en') return `${h % 12 || 12}${mm} ${h < 12 ? 'AM' : 'PM'}`;
  const part = h < 12 ? 'صباحًا' : h < 14 ? 'ظهرًا' : h < 17 ? 'عصرًا' : 'مساءً';
  return `${h % 12 || 12}${mm} ${part}`;
}
function ymdParts(ymd) { const [y, mo, d] = ymd.split('-').map(Number); return { y, mo, d, wd: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() }; }
function addDays(ymd, n) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
// "2026-12-21" → "الاثنين 21 ديسمبر" / "غدًا"
function fmtDate(ymd, lang, today) {
  if (today) {
    if (ymd === today) return lang === 'en' ? 'Today' : 'اليوم';
    if (ymd === addDays(today, 1)) return lang === 'en' ? 'Tomorrow' : 'غدًا';
  }
  const p = ymdParts(ymd);
  return lang === 'en' ? `${DAYS_SHORT.en[p.wd]} ${p.d} ${MONTHS.en[p.mo - 1]}` : `${DAYS.ar[p.wd]} ${p.d} ${MONTHS.ar[p.mo - 1]}`;
}
function fmtAt(at, lang, today) { return fmtDate(at.slice(0, 10), lang, today) + (lang === 'en' ? ', ' : '، ') + fmtTime(at.slice(11), lang); }
function slotText(s, lang) { return `${DAYS[lang][s.wd]} ${fmtTime(s.time, lang)}`; }
function waLink(phone, text) { return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`; }
function $(sel, root = document) { return root.querySelector(sel); }
function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg, undo) {
  let t = $('#toast');
  if (!t) { t = el('<div id="toast" role="status"></div>'); document.body.appendChild(t); }
  t.innerHTML = `<span>${esc(msg)}</span>` + (undo ? '<button type="button">تراجع</button>' : '');
  t.classList.add('show');
  if (undo) t.querySelector('button').onclick = () => { t.classList.remove('show'); undo(); };
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), undo ? 10000 : 3500);
}

// مناطق المدينة بإحداثيات تقريبية لتقدير المسافة بين موعدين. استبدلها بمناطق مدينتك.
// Areas with rough coordinates, used to estimate travel between sessions. Replace with your city.
const AREAS = {
  'Downtown': [25.1972, 55.2744], 'Marina': [25.0805, 55.1403], 'Jumeirah': [25.2048, 55.2416],
  'Deira': [25.2697, 55.3095], 'Al Barsha': [25.1130, 55.2000], 'Business Bay': [25.1850, 55.2650],
};
function areaKm(a, b) {
  const p = AREAS[a], q = AREAS[b]; if (!p || !q) return null;
  const R = 6371, r = x => x * Math.PI / 180;
  const dLat = r(q[0] - p[0]), dLng = r(q[1] - p[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(p[0])) * Math.cos(r(q[0])) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.3 * 10) / 10; // ×1.3 لأن الطريق ليس خطًا مستقيمًا
}
// تقدير وقت القيادة مع الزحام: 10 دقائق + 4 دقائق لكل كم. تقدير تقريبي وليس خريطة.
function driveMin(km) { return km == null ? null : Math.round(10 + km * 4); }
const SESSION_MIN = 60;
const toMin = at => { const [h, m] = at.slice(11).split(':').map(Number); return h * 60 + m; };
// تحذير بين جلستين في اليوم نفسه: تداخل، أو عدم وجود وقت كافٍ للتنقّل
function pairWarn(a, b) {
  const gap = toMin(b.starts_at) - (toMin(a.starts_at) + SESSION_MIN);
  if (gap < 0) return { kind: 'clash', text: 'تداخل مع جلسة أخرى' };
  if (!a.area || !b.area || a.area === b.area) return null;
  const km = areaKm(a.area, b.area), need = driveMin(km);
  if (need == null) return gap < 30 ? { kind: 'far', text: `${a.area} ← ${b.area}، والفاصل بينهما ${gap} دقيقة فقط` } : null;
  if (gap < need) return { kind: 'far', text: `${a.area} ← ${b.area} تقريبًا ${km} كم (~${need} دقيقة قيادة)، والفاصل بينهما ${gap} دقيقة فقط` };
  return null;
}
function areaOptions(sel) {
  return `<option value="">المنطقة…</option>` + Object.keys(AREAS).map(a => `<option ${a === sel ? 'selected' : ''}>${a}</option>`).join('') + (sel && !AREAS[sel] ? `<option selected>${esc(sel)}</option>` : '') + `<option value="__other">منطقة أخرى (اكتبها)</option>`;
}
