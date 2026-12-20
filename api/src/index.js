// واجهة نظام مواعيد المدرب (Cloudflare Worker + D1)
// الأوقات كلها بتوقيت المدرب (TIMEZONE) ومخزنة كنص محلي "YYYY-MM-DD HH:MM".
// الإعداد من متغيرات wrangler.jsonc (vars)، والباقات من PLANS تحت.

const PLANS = {
  1: { sessions: 1, perWeek: 1, price: 0, validDays: 14, trial: true }, // جلسة تقييم أولى مجانية، مرة وحدة لكل رقم
  8: { sessions: 8, perWeek: 2, price: 99, validDays: 35 },
  12: { sessions: 12, perWeek: 3, price: 149, validDays: 40 },
};
const LATE_CANCEL_HOURS = 12;
const DEFAULT_HOURS = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00']; // default: 8 AM to 8 PM every day (last session starts 19:00); override in D1 settings.hours
// تُضبط من env في setup() عند كل طلب
let ALLOWED_ORIGINS = ['http://localhost:8788'];
let TIMEZONE = 'UTC';
let COUNTRY_CODE = '1';
let LOCAL_MIN = 7, LOCAL_MAX = 10;
let COACH_PHONE = '';
function setup(env) {
  if (env.ALLOWED_ORIGINS) ALLOWED_ORIGINS = env.ALLOWED_ORIGINS.split(',').map(x => x.trim()).filter(Boolean);
  if (env.TIMEZONE) TIMEZONE = env.TIMEZONE;
  if (env.COUNTRY_CODE) COUNTRY_CODE = String(env.COUNTRY_CODE).replace(/\D/g, '');
  if (env.LOCAL_MIN) LOCAL_MIN = Number(env.LOCAL_MIN);
  if (env.LOCAL_MAX) LOCAL_MAX = Number(env.LOCAL_MAX);
  if (env.COACH_PHONE) COACH_PHONE = String(env.COACH_PHONE).replace(/\D/g, '');
}
const COUNTED = ['noshow', 'late_cancel'];

// ---------- مساعدات الوقت ----------
function localNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
const dOnly = s => s.slice(0, 10);
const toDate = ymd => new Date(ymd + 'T00:00:00Z');
const fmt = d => d.toISOString().slice(0, 10);
const addDays = (ymd, n) => { const d = toDate(ymd); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
const weekday = ymd => toDate(ymd).getUTCDay(); // 0=الأحد
const minutesBetween = (a, b) => (Date.parse(b.replace(' ', 'T') + 'Z') - Date.parse(a.replace(' ', 'T') + 'Z')) / 60000;
const isTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const isDateStr = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

// ---------- مساعدات عامة ----------
function randomToken(len = 32) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const b = new Uint8Array(len); crypto.getRandomValues(b);
  return Array.from(b, x => abc[x % abc.length]).join('');
}
async function sha256(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), x => x.toString(16).padStart(2, '0')).join('');
}
function normPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith(COUNTRY_CODE)) d = d.slice(COUNTRY_CODE.length);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length < LOCAL_MIN || d.length > LOCAL_MAX) return null;
  return COUNTRY_CODE + d;
}
const clean = (s, max) => String(s || '').replace(/[<>]/g, '').trim().slice(0, max);

function cors(req) {
  const o = req.headers.get('Origin') || '';
  const allow = ALLOWED_ORIGINS.includes(o) || /^http:\/\/localhost(:\d+)?$/.test(o) ? o : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (req, data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req) },
});
const fail = (req, code, status = 400) => json(req, { ok: false, error: code }, status);

// ---------- الإعدادات ----------
async function getSetting(db, k, dflt) {
  const r = await db.prepare('SELECT v FROM settings WHERE k=?').bind(k).first();
  return r ? JSON.parse(r.v) : dflt;
}
async function workHours(db) {
  // {"0":[...], "1":[...], ...} لكل يوم من أيام الأسبوع
  const h = await getSetting(db, 'hours', null);
  if (h) return h;
  const all = {}; for (let i = 0; i < 7; i++) all[i] = DEFAULT_HOURS; return all;
}

// ---------- منطق الجلسات ----------
// يولّد جلسات حسب الأيام والأوقات المختارة، يبدأ من startDate
function generate(startDate, slots, count) {
  const out = []; let day = startDate;
  for (let i = 0; out.length < count && i < 400; i++, day = addDays(day, 1)) {
    const wd = weekday(day);
    for (const s of slots.filter(x => Number(x.wd) === wd).sort((a, b) => a.time.localeCompare(b.time))) {
      if (out.length < count) out.push(`${day} ${s.time}`);
    }
  }
  return out;
}
function validSlots(slots, perWeek, hours) {
  if (!Array.isArray(slots) || slots.length !== perWeek) return false;
  const days = new Set();
  for (const s of slots) {
    const wd = Number(s.wd);
    if (!(wd >= 0 && wd <= 6) || !isTime(s.time) || days.has(wd)) return false;
    if (!(hours[wd] || []).includes(s.time)) return false;
    days.add(wd);
  }
  return true;
}
async function packageStats(db, pkgId, now) {
  const rows = (await db.prepare('SELECT id, starts_at, status, gym FROM sessions WHERE package_id=? ORDER BY starts_at').bind(pkgId).all()).results;
  let used = 0; const upcoming = [];
  for (const r of rows) {
    if (COUNTED.includes(r.status)) used++;
    else if (r.status === 'scheduled') { if (r.starts_at < now) used++; else upcoming.push(r); }
  }
  return { used, upcoming, all: rows };
}
// جلسة تعويض بعد آخر جلسة، على نفس نمط الأيام والأوقات
async function appendMakeup(db, pkg, gym) {
  const req = await db.prepare("SELECT slots, proposal, status FROM requests WHERE package_id=? AND status='accepted' ORDER BY id DESC LIMIT 1").bind(pkg.id).first();
  if (!req) return null;
  const slots = JSON.parse(req.proposal || req.slots);
  const last = await db.prepare("SELECT MAX(starts_at) m FROM sessions WHERE package_id=?").bind(pkg.id).first();
  const from = addDays(dOnly(last.m || localNow()), 1);
  const [at] = generate(from, slots, 1);
  if (!at) return null;
  const prev = await db.prepare('SELECT area FROM sessions WHERE package_id=? ORDER BY starts_at DESC LIMIT 1').bind(pkg.id).first();
  await db.prepare('INSERT INTO sessions (package_id, client_id, starts_at, gym, area, status, updated_at) VALUES (?,?,?,?,?,?,?)')
    .bind(pkg.id, pkg.client_id, at, gym, (prev && prev.area) || '', 'scheduled', localNow()).run();
  return at;
}
async function takenSlots(db, now) {
  const until = addDays(dOnly(now), 42);
  const rows = (await db.prepare("SELECT starts_at FROM sessions WHERE status='scheduled' AND starts_at>=? AND starts_at<=?").bind(now, until + ' 23:59').all()).results;
  const set = new Set(rows.map(r => `${weekday(dOnly(r.starts_at))}|${r.starts_at.slice(11)}`));
  const reqs = (await db.prepare("SELECT slots, proposal FROM requests WHERE status IN ('pending','proposed')").all()).results;
  for (const r of reqs) for (const s of JSON.parse(r.proposal || r.slots)) set.add(`${s.wd}|${s.time}`);
  return set;
}
async function acceptWith(db, request, slots, startDate) {
  const pkg = await db.prepare('SELECT * FROM packages WHERE id=?').bind(request.package_id).first();
  const now = localNow();
  const start = startDate || addDays(dOnly(now), 1);
  const cl = await db.prepare('SELECT area FROM clients WHERE id=?').bind(pkg.client_id).first();
  const area = request.area || (cl && cl.area) || '';
  const times = generate(start, slots, pkg.sessions_total);
  const first = dOnly(times[0]);
  const stmts = times.map(t => db.prepare('INSERT INTO sessions (package_id, client_id, starts_at, gym, area, status, updated_at) VALUES (?,?,?,?,?,?,?)')
    .bind(pkg.id, pkg.client_id, t, request.gym, area, 'scheduled', now));
  stmts.push(db.prepare("UPDATE packages SET status='active', start_date=?, expires_on=? WHERE id=?").bind(first, addDays(first, pkg.valid_days), pkg.id));
  stmts.push(db.prepare("UPDATE requests SET status='accepted', proposal=?, updated_at=? WHERE id=?").bind(JSON.stringify(slots), now, request.id));
  await db.batch(stmts);
  return times;
}

// ---------- المسارات العامة (الزبون) ----------
async function publicConfig(req, db) {
  const now = localNow();
  const hours = await workHours(db);
  const taken = await takenSlots(db, now);
  const slots = {};
  for (let wd = 0; wd < 7; wd++) slots[wd] = (hours[wd] || []).map(t => ({ time: t, free: !taken.has(`${wd}|${t}`) }));
  return json(req, { ok: true, plans: PLANS, slots, lateCancelHours: LATE_CANCEL_HOURS, coachPhone: COACH_PHONE });
}

async function createRequest(req, db) {
  const b = await req.json().catch(() => ({}));
  const plan = PLANS[b.plan];
  const name = clean(b.name, 60);
  const gym = clean(b.gym, 80);
  const phone = normPhone(b.phone);
  if (b.website) return fail(req, 'spam');
  if (!plan) return fail(req, 'plan');
  if (!name) return fail(req, 'name');
  if (!phone) return fail(req, 'phone');
  if (!gym) return fail(req, 'gym');
  if (!b.consent) return fail(req, 'consent');
  const hours = await workHours(db);
  if (!validSlots(b.slots, plan.perWeek, hours)) return fail(req, 'slots');
  const now = localNow();
  const taken = await takenSlots(db, now);
  if (b.slots.some(s => taken.has(`${s.wd}|${s.time}`))) return fail(req, 'taken', 409);

  let client = await db.prepare('SELECT * FROM clients WHERE phone=?').bind(phone).first();
  if (client) {
    const open = await db.prepare("SELECT id FROM requests WHERE client_id=? AND status IN ('pending','proposed')").bind(client.id).first();
    if (open) return json(req, { ok: true, token: client.token, requestId: open.id, existing: true });
    if (plan.trial) {
      const had = await db.prepare('SELECT id FROM packages WHERE client_id=? AND plan=1').bind(client.id).first();
      if (had) return fail(req, 'trial_used', 409);
    }
    await db.prepare('UPDATE clients SET name=?, lang=?, consent_at=?, gym=? WHERE id=?').bind(name, b.lang === 'en' ? 'en' : 'ar', now, gym, client.id).run();
  } else {
    const token = randomToken();
    await db.prepare('INSERT INTO clients (name, phone, token, lang, gym, consent_at, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(name, phone, token, b.lang === 'en' ? 'en' : 'ar', gym, now, now).run();
    client = await db.prepare('SELECT * FROM clients WHERE phone=?').bind(phone).first();
  }
  const pk = await db.prepare('INSERT INTO packages (client_id, plan, sessions_total, price, valid_days, paid, pay_method, status, created_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id')
    .bind(client.id, Number(b.plan), plan.sessions, plan.price, plan.validDays, plan.price === 0 ? 1 : 0, plan.price === 0 ? 'free' : null, 'pending', now).first();
  const slots = b.slots.map(s => ({ wd: Number(s.wd), time: s.time }));
  const rq = await db.prepare('INSERT INTO requests (client_id, package_id, gym, slots, status, created_at) VALUES (?,?,?,?,?,?) RETURNING id')
    .bind(client.id, pk.id, gym, JSON.stringify(slots), 'pending', now).first();
  return json(req, { ok: true, token: client.token, requestId: rq.id });
}

async function clientByToken(db, t) {
  if (!t || t.length < 20) return null;
  return db.prepare('SELECT * FROM clients WHERE token=?').bind(t).first();
}

async function me(req, db, t) {
  const c = await clientByToken(db, t);
  if (!c) return fail(req, 'link', 404);
  const now = localNow();
  const pkg = await db.prepare("SELECT * FROM packages WHERE client_id=? AND status IN ('active','pending') ORDER BY id DESC LIMIT 1").bind(c.id).first();
  const request = await db.prepare("SELECT id, gym, slots, proposal, status FROM requests WHERE client_id=? ORDER BY id DESC LIMIT 1").bind(c.id).first();
  let stats = null;
  if (pkg && pkg.status === 'active') {
    const s = await packageStats(db, pkg.id, now);
    stats = { used: s.used, remaining: Math.max(0, pkg.sessions_total - s.used), upcoming: s.upcoming.slice(0, 8) };
  }
  return json(req, {
    ok: true, now, lateCancelHours: LATE_CANCEL_HOURS, coachPhone: COACH_PHONE,
    client: { name: c.name, lang: c.lang },
    package: pkg ? { plan: pkg.plan, total: pkg.sessions_total, price: pkg.price, status: pkg.status, start: pkg.start_date, expires: pkg.expires_on, paid: !!pkg.paid } : null,
    stats,
    request: request ? { id: request.id, gym: request.gym, status: request.status, slots: JSON.parse(request.slots), proposal: request.proposal ? JSON.parse(request.proposal) : null } : null,
  });
}

async function meAccept(req, db) {
  const b = await req.json().catch(() => ({}));
  const c = await clientByToken(db, b.t);
  if (!c) return fail(req, 'link', 404);
  const r = await db.prepare("SELECT * FROM requests WHERE id=? AND client_id=? AND status='proposed'").bind(Number(b.requestId), c.id).first();
  if (!r) return fail(req, 'state', 409);
  const times = await acceptWith(db, r, JSON.parse(r.proposal));
  return json(req, { ok: true, first: times[0] });
}

async function meCancel(req, db) {
  const b = await req.json().catch(() => ({}));
  const c = await clientByToken(db, b.t);
  if (!c) return fail(req, 'link', 404);
  const s = await db.prepare("SELECT * FROM sessions WHERE id=? AND client_id=? AND status='scheduled'").bind(Number(b.sessionId), c.id).first();
  const now = localNow();
  if (!s || s.starts_at < now) return fail(req, 'state', 409);
  const late = minutesBetween(now, s.starts_at) < LATE_CANCEL_HOURS * 60;
  await db.prepare('UPDATE sessions SET status=?, updated_at=? WHERE id=?').bind(late ? 'late_cancel' : 'cancelled', now, s.id).run();
  let makeup = null;
  if (!late) {
    const pkg = await db.prepare('SELECT * FROM packages WHERE id=?').bind(s.package_id).first();
    makeup = await appendMakeup(db, pkg, s.gym);
  }
  return json(req, { ok: true, late, makeup });
}

// ---------- مسارات المدرب ----------
async function isAdmin(req, db) {
  const k = req.headers.get('X-Key') || '';
  if (k.length < 20) return false;
  const h = await getSetting(db, 'admin_key_hash', null);
  return !!h && h === await sha256(k);
}

async function adminDay(req, db, url) {
  const day = url.searchParams.get('date') || dOnly(localNow());
  if (!isDateStr(day)) return fail(req, 'date');
  const rows = (await db.prepare(`SELECT s.id, s.starts_at, s.gym, s.area, s.status, s.package_id, s.client_id, c.name, c.phone, c.lang, p.sessions_total, p.plan
    FROM sessions s JOIN clients c ON c.id=s.client_id JOIN packages p ON p.id=s.package_id
    WHERE s.starts_at>=? AND s.starts_at<=? ORDER BY s.starts_at`).bind(day + ' 00:00', day + ' 23:59').all()).results;
  const now = localNow();
  const cache = {};
  for (const r of rows) {
    if (!(r.package_id in cache)) cache[r.package_id] = (await packageStats(db, r.package_id, now)).used;
    r.remaining = Math.max(0, r.sessions_total - cache[r.package_id]);
  }
  return json(req, { ok: true, date: day, now, sessions: rows });
}

// أسبوع كامل: كل الجلسات من يوم البداية لـ7 أيام
async function adminWeek(req, db, url) {
  const now = localNow();
  const start = url.searchParams.get('start') || dOnly(now);
  if (!isDateStr(start)) return fail(req, 'date');
  const end = addDays(start, 6);
  const rows = (await db.prepare(`SELECT s.id, s.starts_at, s.gym, s.area, s.status, s.package_id, s.client_id, c.name, c.phone, c.lang
    FROM sessions s JOIN clients c ON c.id=s.client_id
    WHERE s.starts_at>=? AND s.starts_at<=? AND s.status!='cancelled' ORDER BY s.starts_at`).bind(start + ' 00:00', end + ' 23:59').all()).results;
  return json(req, { ok: true, now, start, sessions: rows });
}

// المدرب يضيف زبون وباقته ومواعيده بنفسه (اللي اتفقوا عليها بالواتساب)
async function adminAddClient(req, db) {
  const b = await req.json().catch(() => ({}));
  const plan = PLANS[b.plan];
  const name = clean(b.name, 60), gym = clean(b.gym, 80), area = clean(b.area, 40);
  const phone = normPhone(b.phone);
  if (!plan) return fail(req, 'plan');
  if (!name) return fail(req, 'name');
  if (!phone) return fail(req, 'phone');
  if (!gym) return fail(req, 'gym');
  if (!Array.isArray(b.slots) || b.slots.length !== plan.perWeek) return fail(req, 'slots');
  const slots = b.slots.map(s => ({ wd: Number(s.wd), time: s.time }));
  if (slots.some(s => !(s.wd >= 0 && s.wd <= 6) || !isTime(s.time)) || new Set(slots.map(s => s.wd)).size !== slots.length) return fail(req, 'slots');
  const now = localNow();
  const start = isDateStr(b.start) ? b.start : addDays(dOnly(now), 1);
  const lang = b.lang === 'en' ? 'en' : 'ar';
  let client = await db.prepare('SELECT * FROM clients WHERE phone=?').bind(phone).first();
  if (client) {
    await db.prepare('UPDATE clients SET name=?, lang=?, gym=?, area=? WHERE id=?').bind(name, lang, gym, area, client.id).run();
  } else {
    await db.prepare('INSERT INTO clients (name, phone, token, lang, gym, area, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(name, phone, randomToken(), lang, gym, area, now).run();
    client = await db.prepare('SELECT * FROM clients WHERE phone=?').bind(phone).first();
  }
  const paid = b.paid && plan.price > 0 ? 1 : plan.price === 0 ? 1 : 0;
  const method = plan.price === 0 ? 'free' : (paid ? (['cash', 'whish', 'omt', 'other'].includes(b.method) ? b.method : 'cash') : null);
  const pk = await db.prepare('INSERT INTO packages (client_id, plan, sessions_total, price, valid_days, paid, pay_method, status, created_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id')
    .bind(client.id, Number(b.plan), plan.sessions, plan.price, plan.validDays, paid, method, 'pending', now).first();
  const rq = await db.prepare('INSERT INTO requests (client_id, package_id, gym, slots, status, created_at) VALUES (?,?,?,?,?,?) RETURNING id')
    .bind(client.id, pk.id, gym, JSON.stringify(slots), 'pending', now).first();
  const times = await acceptWith(db, { id: rq.id, package_id: pk.id, gym, area }, slots, start);
  return json(req, { ok: true, client_id: client.id, pkg_id: pk.id, first: times[0], times });
}

// جلسة وحدة زيادة لباقة موجودة
async function adminAddSession(req, db) {
  const b = await req.json().catch(() => ({}));
  const pkg = await db.prepare("SELECT * FROM packages WHERE id=? AND status='active'").bind(Number(b.pkg_id)).first();
  if (!pkg) return fail(req, 'state', 404);
  if (!isDateStr(b.date) || !isTime(b.time)) return fail(req, 'move');
  const c = await db.prepare('SELECT * FROM clients WHERE id=?').bind(pkg.client_id).first();
  const at = `${b.date} ${b.time}`;
  await db.prepare('INSERT INTO sessions (package_id, client_id, starts_at, gym, area, status, updated_at) VALUES (?,?,?,?,?,?,?)')
    .bind(pkg.id, pkg.client_id, at, clean(b.gym, 80) || c.gym || '', clean(b.area, 40) || c.area || '', 'scheduled', localNow()).run();
  return json(req, { ok: true, at });
}

// تعديل نادي ومنطقة الزبون، وبينطبق على جلساته الجاية
async function adminEditClient(req, db, id) {
  const b = await req.json().catch(() => ({}));
  const gym = clean(b.gym, 80), area = clean(b.area, 40);
  if (!gym) return fail(req, 'gym');
  const now = localNow();
  await db.batch([
    db.prepare('UPDATE clients SET gym=?, area=? WHERE id=?').bind(gym, area, id),
    db.prepare("UPDATE sessions SET gym=?, area=?, updated_at=? WHERE client_id=? AND status='scheduled' AND starts_at>=?").bind(gym, area, now, id, now),
  ]);
  return json(req, { ok: true });
}

async function adminRequests(req, db) {
  const rows = (await db.prepare(`SELECT r.id, r.gym, r.slots, r.proposal, r.status, r.created_at, c.name, c.phone, c.lang, c.token, p.plan, p.price
    FROM requests r JOIN clients c ON c.id=r.client_id JOIN packages p ON p.id=r.package_id
    WHERE r.status IN ('pending','proposed') ORDER BY r.id`).all()).results;
  const now = localNow();
  const taken = await takenSlots(db, now);
  const hours = await workHours(db);
  for (const r of rows) {
    r.slots = JSON.parse(r.slots); r.proposal = r.proposal ? JSON.parse(r.proposal) : null;
    // تعارض مع جلسات مثبتة لزباين ثانيين
    const own = new Set((r.proposal || r.slots).map(s => `${s.wd}|${s.time}`));
    r.conflicts = r.slots.filter(s => {
      const k = `${s.wd}|${s.time}`;
      return taken.has(k) && !own.has(k) ? true : false;
    }).map(s => `${s.wd}|${s.time}`);
  }
  return json(req, { ok: true, requests: rows, hours, taken: [...taken] });
}

async function adminRequestAction(req, db, id, action) {
  const b = await req.json().catch(() => ({}));
  const r = await db.prepare("SELECT * FROM requests WHERE id=? AND status IN ('pending','proposed')").bind(id).first();
  if (!r) return fail(req, 'state', 409);
  const now = localNow();
  if (action === 'accept') {
    const times = await acceptWith(db, r, JSON.parse(r.slots));
    return json(req, { ok: true, first: times[0] });
  }
  if (action === 'propose') {
    const pkg = await db.prepare('SELECT * FROM packages WHERE id=?').bind(r.package_id).first();
    const hours = await workHours(db);
    if (!validSlots(b.slots, PLANS[pkg.plan].perWeek, hours)) return fail(req, 'slots');
    const slots = b.slots.map(s => ({ wd: Number(s.wd), time: s.time }));
    const own = new Set(JSON.parse(r.proposal || r.slots).map(s => `${s.wd}|${s.time}`));
    const taken = await takenSlots(db, now);
    if (slots.some(s => taken.has(`${s.wd}|${s.time}`) && !own.has(`${s.wd}|${s.time}`))) return fail(req, 'taken', 409);
    await db.prepare("UPDATE requests SET status='proposed', proposal=?, updated_at=? WHERE id=?").bind(JSON.stringify(slots), now, id).run();
    return json(req, { ok: true });
  }
  if (action === 'decline') {
    await db.batch([
      db.prepare("UPDATE requests SET status='declined', updated_at=? WHERE id=?").bind(now, id),
      db.prepare("UPDATE packages SET status='cancelled' WHERE id=?").bind(r.package_id),
    ]);
    return json(req, { ok: true });
  }
  return fail(req, 'action');
}

async function adminSessionAction(req, db, id) {
  const b = await req.json().catch(() => ({}));
  const s = await db.prepare('SELECT * FROM sessions WHERE id=?').bind(id).first();
  if (!s) return fail(req, 'state', 404);
  const now = localNow();
  const pkg = await db.prepare('SELECT * FROM packages WHERE id=?').bind(s.package_id).first();
  const set = st => db.prepare('UPDATE sessions SET status=?, updated_at=? WHERE id=?').bind(st, now, id).run();
  switch (b.action) {
    case 'noshow': await set('noshow'); return json(req, { ok: true });
    case 'undo': await set('scheduled'); return json(req, { ok: true });
    case 'cancel': { // إلغاء من المدرب: ما بتنحسب، ومنضيف جلسة تعويض
      if (s.status !== 'scheduled') return fail(req, 'state', 409);
      await set('cancelled');
      return json(req, { ok: true, makeup: await appendMakeup(db, pkg, s.gym) });
    }
    case 'forgive': { // سماح: غياب أو إلغاء متأخر بيصير مش محسوب
      if (!COUNTED.includes(s.status)) return fail(req, 'state', 409);
      await set('cancelled');
      return json(req, { ok: true, makeup: await appendMakeup(db, pkg, s.gym) });
    }
    case 'move': {
      if (s.status !== 'scheduled' || !isDateStr(b.date) || !isTime(b.time)) return fail(req, 'move');
      await db.prepare('UPDATE sessions SET starts_at=?, gym=COALESCE(NULLIF(?,\'\'),gym), area=COALESCE(NULLIF(?,\'\'),area), updated_at=? WHERE id=?').bind(`${b.date} ${b.time}`, clean(b.gym, 80), clean(b.area, 40), now, id).run();
      return json(req, { ok: true, at: `${b.date} ${b.time}` });
    }
  }
  return fail(req, 'action');
}

async function adminClients(req, db) {
  const now = localNow();
  const rows = (await db.prepare(`SELECT p.id pkg_id, p.plan, p.sessions_total, p.price, p.start_date, p.expires_on, p.paid, p.pay_method, p.status,
    c.id client_id, c.name, c.phone, c.lang, c.token, c.gym, c.area FROM packages p JOIN clients c ON c.id=p.client_id
    WHERE p.status='active' ORDER BY c.name`).all()).results;
  for (const r of rows) {
    const s = await packageStats(db, r.pkg_id, now);
    r.remaining = Math.max(0, r.sessions_total - s.used);
    r.next = s.upcoming[0] ? s.upcoming[0].starts_at : null;
    r.used = s.used;
    r.sessions = s.all.map(x => ({ at: x.starts_at, status: x.status, done: COUNTED.includes(x.status) || (x.status === 'scheduled' && x.starts_at < now) }));
  }
  return json(req, { ok: true, now, clients: rows });
}

async function adminPackageAction(req, db, id) {
  const b = await req.json().catch(() => ({}));
  if (b.action === 'paid') {
    const m = ['cash', 'whish', 'omt', 'other', 'free'].includes(b.method) ? b.method : 'cash';
    await db.prepare('UPDATE packages SET paid=1, pay_method=? WHERE id=?').bind(m, id).run();
    return json(req, { ok: true });
  }
  if (b.action === 'unpaid') { await db.prepare('UPDATE packages SET paid=0, pay_method=NULL WHERE id=?').bind(id).run(); return json(req, { ok: true }); }
  if (b.action === 'close') {
    await db.batch([
      db.prepare("UPDATE packages SET status='done' WHERE id=?").bind(id),
      db.prepare("UPDATE sessions SET status='cancelled', updated_at=? WHERE package_id=? AND status='scheduled' AND starts_at>=?").bind(localNow(), id, localNow()),
    ]);
    return json(req, { ok: true });
  }
  return fail(req, 'action');
}

async function adminNewLink(req, db, clientId) {
  const token = randomToken();
  await db.prepare('UPDATE clients SET token=? WHERE id=?').bind(token, clientId).run();
  return json(req, { ok: true, token });
}

// ---------- الموجّه ----------
export default {
  async fetch(req, env) {
    setup(env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    const db = env.DB;
    try {
      if (req.method === 'GET' && p === '/api/config') return await publicConfig(req, db);
      if (req.method === 'POST' && p === '/api/request') return await createRequest(req, db);
      if (req.method === 'GET' && p === '/api/me') return await me(req, db, url.searchParams.get('t'));
      if (req.method === 'POST' && p === '/api/me/accept') return await meAccept(req, db);
      if (req.method === 'POST' && p === '/api/me/cancel') return await meCancel(req, db);

      if (p.startsWith('/api/admin')) {
        if (!(await isAdmin(req, db))) return fail(req, 'auth', 401);
        if (req.method === 'GET' && p === '/api/admin/ping') return json(req, { ok: true, now: localNow() });
        if (req.method === 'GET' && p === '/api/admin/day') return await adminDay(req, db, url);
        if (req.method === 'GET' && p === '/api/admin/requests') return await adminRequests(req, db);
        if (req.method === 'GET' && p === '/api/admin/clients') return await adminClients(req, db);
        if (req.method === 'GET' && p === '/api/admin/week') return await adminWeek(req, db, url);
        if (req.method === 'POST' && p === '/api/admin/clients') return await adminAddClient(req, db);
        if (req.method === 'POST' && p === '/api/admin/sessions') return await adminAddSession(req, db);
        let m;
        if (req.method === 'POST' && (m = p.match(/^\/api\/admin\/requests\/(\d+)\/(accept|propose|decline)$/))) return await adminRequestAction(req, db, Number(m[1]), m[2]);
        if (req.method === 'POST' && (m = p.match(/^\/api\/admin\/sessions\/(\d+)$/))) return await adminSessionAction(req, db, Number(m[1]));
        if (req.method === 'POST' && (m = p.match(/^\/api\/admin\/packages\/(\d+)$/))) return await adminPackageAction(req, db, Number(m[1]));
        if (req.method === 'POST' && (m = p.match(/^\/api\/admin\/clients\/(\d+)\/newlink$/))) return await adminNewLink(req, db, Number(m[1]));
        if (req.method === 'POST' && (m = p.match(/^\/api\/admin\/clients\/(\d+)$/))) return await adminEditClient(req, db, Number(m[1]));
      }
      if (p === '' || p === '/api') return json(req, { ok: true, service: 'coach-api' });
      return fail(req, 'not_found', 404);
    } catch (e) {
      console.error(e);
      return fail(req, 'server', 500);
    }
  },
};

export const _test = { generate, normPhone, validSlots, addDays, weekday, minutesBetween };
