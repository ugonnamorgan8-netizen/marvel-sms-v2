// Staff attendance, checked against the office location.
// Clock-in and clock-out only work at the office (within the radius the CEO sets). Clocking in and walking away is
// caught by spot checks: at random times during work hours the staff member is asked to confirm they are still at
// the office, and the phone's location answers. Missed or off-site answers are flagged for the CEO.
// Only the CEO sets the office location, the radius and the work hours.
const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const { requirePerm } = require('../auth');
const { notify, getSettings, setSetting } = require('../services');
const { h, str, num, date, id, bad, forbidden, ipOf } = require('../util');

const DEFAULTS = {
  office: null,              // { lat, lng, label }
  radius_m: 150,             // how far from the office still counts as "at work"
  max_accuracy_m: 100,       // a location fix less precise than this is refused (ask for GPS)
  work_days: [1, 2, 3, 4, 5, 6], // Monday = 1 … Sunday = 7
  work_start: '08:00',
  work_end: '17:00',
  grace_min: 15,             // clocking in later than start + grace = late
  early_min: 60,             // clock-in opens this long before work starts
  checks_per_day: 3,         // spot checks per person per day
  check_window_min: 15,      // time to answer a spot check
  check_roles: ['admin', 'receptionist'], // instructors are often out on lessons, so off by default
  office_ips: [],            // optional: the office Wi-Fi's public address, shown as extra evidence
};
const ROLES = ['admin', 'receptionist', 'instructor'];

async function config() {
  const s = await getSettings();
  return { ...DEFAULTS, ...(s.attendance || {}) };
}

/** Lagos wall-clock parts for a moment. */
function local(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: db.TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: (+p.hour % 24) * 60 + +p.minute, dow };
}
const mins = (hhmm) => { const [a, b] = String(hhmm).split(':').map(Number); return a * 60 + b; };
/** The moment `hhmm` happens on Lagos day `day` (Lagos has no daylight saving: UTC+1). */
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+01:00`);

/** Distance in metres between two points. */
function metres(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(x)));
}

function readLocation(b) {
  const lat = Number(b?.lat), lng = Number(b?.lng), accuracy = Number(b?.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng, accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 9999 };
}

/** Checks a location against the office. Throws a clear message when the person is not at work. */
function place(cfg, b, ip, what) {
  const office_net = (cfg.office_ips || []).includes(ip);
  if (!cfg.office) return { lat: null, lng: null, accuracy: null, distance_m: null, office_net, unchecked: true };
  const loc = readLocation(b);
  if (!loc) throw bad(`Your location is needed to ${what}. Allow location for this app and try again.`);
  if (loc.accuracy > cfg.max_accuracy_m) {
    throw bad(`Your phone's location is too rough right now (about ${Math.round(loc.accuracy)} m). Turn on GPS / precise location, move near a window or outside, and try again.`);
  }
  const distance_m = metres(loc, cfg.office);
  return { ...loc, distance_m, office_net, inside: distance_m <= cfg.radius_m + Math.min(loc.accuracy, 50) };
}
const far = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);

/** Random spot-check times for today, spread across the rest of the work day and away from the person's lessons. */
async function planChecks(c, userId, attId, cfg, now = new Date()) {
  const L = local(now);
  const startMs = Math.max(now.getTime() + 30 * 60_000, at(L.day, cfg.work_start).getTime() + 30 * 60_000);
  const endMs = at(L.day, cfg.work_end).getTime() - 20 * 60_000;
  const n = Math.max(0, Math.min(8, cfg.checks_per_day | 0));
  if (!n || endMs - startMs < 30 * 60_000) return 0;
  const lessons = await c.many(`SELECT scheduled_at, duration_min FROM training_sessions WHERE instructor_id=$1 AND status='scheduled'
                                 AND scheduled_at::date BETWEEN ($2::date - 1) AND ($2::date + 1)`, [userId, L.day]);
  const busy = (t) => lessons.some((s) => t >= new Date(s.scheduled_at).getTime() - 10 * 60_000 && t <= new Date(s.scheduled_at).getTime() + (s.duration_min + 10) * 60_000);
  // One random moment in each of n equal slices, so checks are unpredictable but never bunched together.
  const slice = (endMs - startMs) / n;
  const times = [];
  for (let i = 0; i < n; i++) {
    for (let tries = 0; tries < 6; tries++) {
      const t = startMs + slice * i + Math.random() * slice;
      if (!busy(t)) { times.push(new Date(t)); break; }
    }
  }
  for (const t of times) await c.query('INSERT INTO presence_checks (user_id, attendance_id, due_at) VALUES ($1,$2,$3)', [userId, attId, t]);
  return times.length;
}

/** The person's open spot check (due and still inside its answer window), if any. */
// The answer time counts from when the check reached the person (pushed_at), so a late scheduler never shortens it.
// A check that could not be delivered within 2 hours is cancelled, never counted as missed.
const OPEN_CHECK = `SELECT id, due_at FROM presence_checks WHERE user_id=$1 AND result IS NULL AND due_at <= now()
                     AND ((pushed_at IS NULL AND due_at > now() - interval '2 hours') OR pushed_at > now() - make_interval(mins => $2::int)) ORDER BY due_at LIMIT 1`;

router.get('/attendance/me', h(async (req, res) => {
  const cfg = await config();
  const [today, check] = await Promise.all([
    db.one(`SELECT * FROM staff_attendance WHERE user_id=$1 AND day=(now() AT TIME ZONE $2)::date`, [req.user.id, db.TZ]),
    db.one(OPEN_CHECK, [req.user.id, cfg.check_window_min]),
  ]);
  res.json({
    today, check,
    rules: { office_set: !!cfg.office, office_label: cfg.office?.label || null, radius_m: cfg.radius_m, work_start: cfg.work_start, work_end: cfg.work_end,
      work_days: cfg.work_days, check_window_min: cfg.check_window_min },
  });
}));

router.post('/attendance/clock-in', requirePerm('attendance.clock'), h(async (req, res) => {
  const cfg = await config();
  const now = new Date();
  const L = local(now);
  const ip = ipOf(req);
  const p = place(cfg, req.body, ip, 'clock in');
  if (!p.unchecked && !p.inside) {
    await audit.log(req, 'attendance.clock_in_refused', 'user', req.user.id, { distance_m: p.distance_m, accuracy: p.accuracy });
    throw bad(`You are about ${far(p.distance_m)} from the office. Clock in when you get to work.`);
  }
  if (cfg.office && L.minutes < mins(cfg.work_start) - cfg.early_min) throw bad(`Clock-in opens at ${String(Math.floor((mins(cfg.work_start) - cfg.early_min) / 60)).padStart(2, '0')}:${String((mins(cfg.work_start) - cfg.early_min) % 60).padStart(2, '0')}.`);
  if (cfg.office && L.minutes >= mins(cfg.work_end)) throw bad(`Work hours ended at ${cfg.work_end}. You can't clock in now.`);
  const out = await db.tx(async (c) => {
    const r = await c.one(
      `INSERT INTO staff_attendance (user_id, day, ip_in, in_lat, in_lng, in_accuracy, in_distance_m, in_office_net) VALUES ($1, (now() AT TIME ZONE $2)::date, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (user_id, day) DO NOTHING RETURNING *`, [req.user.id, db.TZ, ip, p.lat, p.lng, p.accuracy, p.distance_m, p.office_net]);
    if (!r) throw bad('You have already clocked in today');
    const workDay = cfg.work_days.includes(L.dow);
    const checks = cfg.office && workDay && cfg.check_roles.includes(req.user.role) ? await planChecks(c, req.user.id, r.id, cfg, now) : 0;
    await audit.log(req, 'attendance.clock_in', 'user', req.user.id, { distance_m: p.distance_m, office_net: p.office_net, spot_checks: checks }, c);
    return { ...r, spot_checks: checks, late: workDay && L.minutes > mins(cfg.work_start) + cfg.grace_min };
  });
  res.json(out);
}));

router.post('/attendance/clock-out', requirePerm('attendance.clock'), h(async (req, res) => {
  const cfg = await config();
  const ip = ipOf(req);
  const p = place(cfg, req.body, ip, 'clock out');
  if (!p.unchecked && !p.inside) {
    await audit.log(req, 'attendance.clock_out_refused', 'user', req.user.id, { distance_m: p.distance_m, accuracy: p.accuracy });
    throw bad(`You are about ${far(p.distance_m)} from the office. Clock out at the office before you leave.`);
  }
  const r = await db.tx(async (c) => {
    const row = await c.one(
      `UPDATE staff_attendance SET clock_out=now(), ip_out=$3, out_lat=$4, out_lng=$5, out_accuracy=$6, out_distance_m=$7, out_office_net=$8
        WHERE user_id=$1 AND day=(now() AT TIME ZONE $2)::date AND clock_out IS NULL RETURNING *`,
      [req.user.id, db.TZ, ip, p.lat, p.lng, p.accuracy, p.distance_m, p.office_net]);
    if (!row) throw bad('You are not clocked in');
    // Checks after clock-out no longer apply.
    await c.query(`UPDATE presence_checks SET result='cancelled' WHERE attendance_id=$1 AND result IS NULL AND (due_at > now() OR pushed_at IS NULL)`, [row.id]);
    await audit.log(req, 'attendance.clock_out', 'user', req.user.id, { distance_m: p.distance_m }, c);
    return row;
  });
  res.json(r);
}));

/** Answer a spot check with the phone's location. */
router.post('/attendance/checks/:id', requirePerm('attendance.clock'), h(async (req, res) => {
  const cid = id(req.params.id);
  const cfg = await config();
  const chk = await db.one('SELECT * FROM presence_checks WHERE id=$1 AND user_id=$2', [cid, req.user.id]);
  if (!chk) throw bad('Spot check not found');
  if (chk.result) throw bad('This spot check has already been answered');
  if (new Date(chk.due_at) > new Date()) throw bad('This spot check is not open yet');
  const from = chk.pushed_at ? new Date(chk.pushed_at).getTime() : null;
  if (from ? Date.now() > from + cfg.check_window_min * 60_000 : Date.now() > new Date(chk.due_at).getTime() + 2 * 3600_000) {
    throw bad(from ? 'This spot check has closed and counts as missed' : 'This spot check has expired');
  }
  const loc = readLocation(req.body);
  if (!loc) throw bad('Your location is needed to answer the spot check. Allow location for this app and try again.');
  if (loc.accuracy > cfg.max_accuracy_m) throw bad(`Your phone's location is too rough right now (about ${Math.round(loc.accuracy)} m). Turn on GPS / precise location and try again.`);
  const distance_m = cfg.office ? metres(loc, cfg.office) : null;
  const inside = !cfg.office || distance_m <= cfg.radius_m + Math.min(loc.accuracy, 50);
  const office_net = (cfg.office_ips || []).includes(ipOf(req));
  const r = await db.one(`UPDATE presence_checks SET responded_at=now(), lat=$2, lng=$3, accuracy=$4, distance_m=$5, office_net=$6, result=$7 WHERE id=$1 AND result IS NULL RETURNING id`,
    [cid, loc.lat, loc.lng, loc.accuracy, distance_m, office_net, inside ? 'on_site' : 'off_site']);
  if (!r) throw bad('This spot check has already been answered');
  await audit.log(req, inside ? 'attendance.check_on_site' : 'attendance.check_off_site', 'user', req.user.id, { check_id: cid, distance_m });
  if (!inside) {
    await notify({ role: 'ceo' }, { title: 'Staff away from the office', body: `${req.user.full_name} answered a spot check about ${far(distance_m)} from the office while clocked in.`, kind: 'alert', link: '#/staff?tab=attendance' });
  }
  res.json({ ok: true, on_site: inside, distance_m });
}));

router.get('/attendance', requirePerm('attendance.view'), h(async (req, res) => {
  const cfg = await config();
  const from = date(req.query.from, 'From') || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const to = date(req.query.to, 'To') || new Date().toISOString().slice(0, 10);
  const rows = await db.many(
    `SELECT a.id, a.user_id, a.day, a.clock_in, a.clock_out, a.ip_in, a.in_distance_m, a.out_distance_m, a.in_office_net, a.auto_closed, u.full_name, u.role,
            round(extract(epoch FROM (COALESCE(a.clock_out, now()) - a.clock_in))/3600, 1)::float AS hours,
            count(p.id) FILTER (WHERE p.result IS DISTINCT FROM 'cancelled' AND (p.result IS NOT NULL OR p.pushed_at < now() - make_interval(mins => $3::int)))::int AS checks,
            count(p.id) FILTER (WHERE p.result = 'on_site')::int AS on_site,
            count(p.id) FILTER (WHERE p.result = 'off_site')::int AS off_site,
            count(p.id) FILTER (WHERE p.result IS NULL AND p.pushed_at < now() - make_interval(mins => $3::int))::int AS missed
       FROM staff_attendance a JOIN users u ON u.id = a.user_id LEFT JOIN presence_checks p ON p.attendance_id = a.id
      WHERE a.day BETWEEN $1 AND $2 GROUP BY a.id, u.id ORDER BY a.day DESC, u.full_name`, [from, to, cfg.check_window_min]);
  res.json({
    rows: rows.map((r) => {
      const inMin = local(new Date(r.clock_in)).minutes;
      const outMin = r.clock_out ? local(new Date(r.clock_out)).minutes : null;
      return { ...r, late: inMin > mins(cfg.work_start) + cfg.grace_min, left_early: !r.auto_closed && outMin != null && outMin < mins(cfg.work_end) };
    }),
    rules: { work_start: cfg.work_start, work_end: cfg.work_end, grace_min: cfg.grace_min, office_set: !!cfg.office },
  });
}));

// ───── Rules: CEO only ─────
router.get('/attendance/settings', requirePerm('attendance.view'), h(async (req, res) => {
  res.json({ ...(await config()), your_ip: ipOf(req), editable: req.user.role === 'ceo' });
}));

router.put('/attendance/settings', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can change work hours and the office location');
  const cur = await config();
  const b = req.body || {};
  const hhmm = (v, name) => { const s = str(v, name, { required: true, max: 5 }); if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw bad(`${name} must look like 08:00`); return s; };
  const v = {
    ...cur,
    radius_m: num(b.radius_m, 'Office radius', { int: true, min: 30, max: 2000 }) ?? cur.radius_m,
    max_accuracy_m: num(b.max_accuracy_m, 'Location precision', { int: true, min: 20, max: 500 }) ?? cur.max_accuracy_m,
    work_start: b.work_start !== undefined ? hhmm(b.work_start, 'Start time') : cur.work_start,
    work_end: b.work_end !== undefined ? hhmm(b.work_end, 'Closing time') : cur.work_end,
    grace_min: num(b.grace_min, 'Grace period', { int: true, min: 0, max: 120 }) ?? cur.grace_min,
    checks_per_day: num(b.checks_per_day, 'Spot checks per day', { int: true, min: 0, max: 8 }) ?? cur.checks_per_day,
    check_window_min: num(b.check_window_min, 'Time to answer', { int: true, min: 5, max: 60 }) ?? cur.check_window_min,
  };
  if (Array.isArray(b.work_days)) v.work_days = [...new Set(b.work_days.map(Number).filter((d) => d >= 1 && d <= 7))].sort();
  if (Array.isArray(b.check_roles)) v.check_roles = b.check_roles.filter((r) => ROLES.includes(r));
  if (mins(v.work_end) <= mins(v.work_start)) throw bad('Closing time must be after the start time');
  if (b.office === null) v.office = null;
  else if (b.office) {
    const loc = readLocation(b.office);
    if (!loc) throw bad('That office location is not valid');
    v.office = { lat: +loc.lat.toFixed(6), lng: +loc.lng.toFixed(6), label: str(b.office.label, 'Office name', { max: 80 }) || 'Office' };
  }
  if (b.office_ip === 'add') v.office_ips = [...new Set([...(cur.office_ips || []), ipOf(req)])].slice(-5);
  if (b.office_ip === 'clear') v.office_ips = [];
  await setSetting('attendance', v, req.user.id);
  await audit.log(req, 'attendance.rules_changed', 'settings', 'attendance', { work_start: v.work_start, work_end: v.work_end, radius_m: v.radius_m, office_set: !!v.office, checks_per_day: v.checks_per_day });
  res.json(v);
}));

// ───── Sending spot checks ─────
let lastTick = 0;
/** Sends any spot checks that are due. Runs at most once a minute per server, piggy-backing on normal traffic
 * (and from /api/cron/tick if an outside scheduler calls it). Each check is claimed once, so none is sent twice. */
async function tick(force = false) {
  if (!force && Date.now() - lastTick < 60_000) return 0;
  lastTick = Date.now();
  const cfg = await config();
  const due = await db.many(
    `UPDATE presence_checks p SET pushed_at = now()
       FROM staff_attendance a
      WHERE p.attendance_id = a.id AND p.pushed_at IS NULL AND p.result IS NULL AND p.due_at <= now()
        AND p.due_at > now() - interval '2 hours' AND a.clock_out IS NULL
      RETURNING p.id, p.user_id`);
  // Never delivered (no traffic and no scheduler for 2 hours): not the person's fault, so it doesn't count.
  await db.query(`UPDATE presence_checks SET result='cancelled' WHERE pushed_at IS NULL AND result IS NULL AND due_at <= now() - interval '2 hours'`);
  for (const d of due) {
    await notify({ user: d.user_id }, { title: 'Spot check: are you at work?', body: `Open the app and tap "I'm here" within ${cfg.check_window_min} minutes. Your location confirms you're at the office.`, kind: 'presence', link: '#/' });
  }
  return due.length;
}
const tickMiddleware = (_req, _res, next) => {
  if (Date.now() - lastTick >= 60_000) {
    const p = tick().catch((e) => console.error('[attendance] tick failed', e.message));
    // Serverless: keep the instance awake until the tick finishes (a frozen instance would time out its DB connection).
    if (process.env.VERCEL) { try { require('@vercel/functions').waitUntil(p); } catch { /* not on Vercel */ } }
  }
  next();
};

/** For the daily job: yesterday's attendance problems, sent to the CEO in one message. */
async function dailySummary(day) {
  const cfg = await config();
  if (!cfg.office) return null;
  const L = local(new Date(`${day}T12:00:00+01:00`));
  if (!cfg.work_days.includes(L.dow)) return null;
  const rows = await db.many(
    `SELECT u.full_name, a.clock_in, a.clock_out, a.auto_closed,
            (SELECT count(*) FROM presence_checks p WHERE p.attendance_id = a.id AND p.result IS NULL AND p.pushed_at < now() - make_interval(mins => $3::int))::int AS missed,
            (SELECT count(*) FROM presence_checks p WHERE p.attendance_id = a.id AND p.result = 'off_site')::int AS off_site
       FROM users u LEFT JOIN staff_attendance a ON a.user_id = u.id AND a.day = $1::date
      WHERE u.role = ANY($2) AND u.status = 'active' AND NOT u.is_test`, [day, ROLES, cfg.check_window_min]);
  const absent = rows.filter((r) => !r.clock_in).length;
  const late = rows.filter((r) => r.clock_in && local(new Date(r.clock_in)).minutes > mins(cfg.work_start) + cfg.grace_min).length;
  const missed = rows.reduce((n, r) => n + (r.missed || 0), 0);
  const off = rows.reduce((n, r) => n + (r.off_site || 0), 0);
  const noOut = rows.filter((r) => r.auto_closed).length;
  if (!absent && !late && !missed && !off && !noOut) return null;
  const parts = [absent && `${absent} absent`, late && `${late} late`, missed && `${missed} missed spot check${missed > 1 ? 's' : ''}`, off && `${off} away from the office`, noOut && `${noOut} never clocked out`].filter(Boolean);
  await notify({ role: 'ceo' }, { title: `Attendance for ${day}`, body: parts.join(' · '), kind: 'alert', link: '#/staff?tab=attendance' });
  return parts;
}

module.exports = { router, tick, tickMiddleware, dailySummary, metres, DEFAULTS };
