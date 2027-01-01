const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const pdf = require('../pdf');
const jobs = require('../jobs');
const { requirePerm, can, ROLE_LABEL } = require('../auth');
const { getSettings, setSetting, notify, studentSummaries, progressOf, eligibility } = require('../services');
const { assertStudentAccess, studentDetail } = require('./people');
const { h, str, num, money, date, id, bad, forbidden, oneOf, email: emailOk } = require('../util');

const TZ = db.TZ;
const TODAY = `(now() AT TIME ZONE '${TZ}')::date`;
const LOCAL_DAY = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const bootedAt = Date.now();

// ═════════════════════════ Dashboards ═════════════════════════
router.get('/dashboard', h(async (req, res) => {
  const u = req.user;
  const fn = { student, instructor, receptionist, admin, ceo, developer }[u.role];
  const [out, enq, sent] = await Promise.all([fn(u),
    can(u, 'enquiries.manage') ? db.one(`SELECT count(*)::int AS n FROM enquiries WHERE status = 'new'`) : null,
    can(u, 'dailyreport.write') ? reportSent(u.id) : null]);
  if (enq) out.enquiries_new = enq.n; // new online applications waiting for the office
  if (sent !== null) out.report_sent = sent;
  res.json(out);
}));

async function todaysSessions(where = 'TRUE', params = []) {
  return db.many(
    `SELECT t.id, t.status, t.topic, t.duration_min, to_char(t.scheduled_at AT TIME ZONE '${TZ}', 'HH24:MI') AS time,
            s.full_name AS student_name, t.student_id, i.full_name AS instructor_name, v.name AS vehicle_name
       FROM training_sessions t JOIN users s ON s.id=t.student_id LEFT JOIN users i ON i.id=t.instructor_id LEFT JOIN vehicles v ON v.id=t.vehicle_id
      WHERE ${LOCAL_DAY('t.scheduled_at')} = ${TODAY} AND t.status <> 'cancelled' AND ${where}
      ORDER BY t.scheduled_at`, params);
}
const reportSent = async (uid) => !!(await db.one(`SELECT 1 FROM staff_reports WHERE user_id=$1 AND day=${TODAY}`, [uid]));
const attendance = (uid) => db.one(`SELECT clock_in, clock_out FROM staff_attendance WHERE user_id=$1 AND day=${TODAY}`, [uid]);

async function student(u) {
  const [d, s, exams, cert] = await Promise.all([
    studentDetail(u.id), getSettings(),
    db.many(`SELECT id, title, question_count, duration_min, pass_mark, is_final FROM cbt_exams WHERE active ORDER BY is_final DESC, id`),
    db.one(`SELECT id, certificate_no, status, name_on_certificate, completed_on, approved_at, course_name FROM certificates WHERE student_id=$1`, [u.id]),
  ]);
  const next = d.sessions.filter((t) => t.status === 'scheduled' && new Date(t.scheduled_at) > new Date()).sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))[0] || null;
  const toConfirm = d.sessions.filter((t) => t.status === 'completed' && !t.student_confirmed_at && !t.disputed);
  return { role: 'student', ...d, next, toConfirm, exams, cert, bank: s.bank };
}

async function instructor(u) {
  const [today, students, awaiting, week, att] = await Promise.all([
    todaysSessions('t.instructor_id = $1', [u.id]),
    studentSummaries(`sp.instructor_id = $1 AND sp.training_status IN ('enrolled','in_training','completed')`, [u.id]),
    db.one(`SELECT count(*) AS n FROM training_sessions WHERE instructor_id=$1 AND status='completed' AND student_confirmed_at IS NULL AND NOT disputed`, [u.id]),
    db.one(`SELECT count(*) FILTER (WHERE status='completed') AS done, count(*) FILTER (WHERE status='scheduled') AS upcoming
              FROM training_sessions WHERE instructor_id=$1 AND scheduled_at >= date_trunc('week', now()) AND scheduled_at < date_trunc('week', now()) + interval '7 days'`, [u.id]),
    attendance(u.id),
  ]);
  return { role: 'instructor', today, students: students.map((s) => ({ id: s.id, full_name: s.full_name, student_code: s.student_code,
    progress: progressOf(s), sessions_verified: s.sessions_verified, sessions_required: s.sessions_required, days_left: s.days_left, cbt_passed: s.cbt_passed })),
    awaiting: awaiting.n, week, attendance: att };
}

async function receptionist(u) {
  const [today, pending, mine, counts, att, bank, certs] = await Promise.all([
    todaysSessions(),
    db.many(`SELECT p.id, p.amount, p.method, p.created_at, p.flags, p.submitted_by, u.full_name AS student_name FROM real_payments p JOIN users u ON u.id=p.student_id WHERE p.status='pending' ORDER BY p.created_at LIMIT 8`),
    db.one(`SELECT count(*) AS n, COALESCE(sum(amount),0) AS total FROM real_payments WHERE submitted_by=$1 AND ${LOCAL_DAY('created_at')} = ${TODAY}`, [u.id]),
    db.one(`SELECT count(*) FILTER (WHERE sp.training_status IN ('enrolled','in_training')) AS active,
                   count(*) FILTER (WHERE ${LOCAL_DAY('u.created_at')} = ${TODAY}) AS new_today
              FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.status <> 'deleted' AND NOT u.is_test`),
    attendance(u.id),
    db.one(`SELECT count(*)::int AS n, COALESCE(sum(amount),0) AS total FROM bank_alerts WHERE status='unmatched'`),
    db.one(`SELECT count(*)::int AS n FROM certificates WHERE status='pending'`),
  ]);
  return { role: 'receptionist', today, pending, mine, counts, attendance: att, bank, pending_certs: certs.n };
}

async function opsNumbers() {
  return db.one(`
    SELECT
      (SELECT count(*) FROM student_profiles sp JOIN users ru ON ru.id=sp.user_id AND NOT ru.is_test AND ru.status <> 'deleted' WHERE sp.training_status IN ('enrolled','in_training')) AS active_students,
      (SELECT count(*) FROM student_profiles sp JOIN users ru ON ru.id=sp.user_id AND NOT ru.is_test AND ru.status <> 'deleted' WHERE sp.training_status='completed') AS awaiting_cert,
      (SELECT count(*) FROM users WHERE role='student' AND NOT is_test AND status <> 'deleted' AND date_trunc('month', created_at) = date_trunc('month', now())) AS new_this_month,
      (SELECT count(*) FROM training_sessions WHERE status='scheduled' AND scheduled_at BETWEEN now() AND now() + interval '7 days') AS lessons_next_7,
      (SELECT count(*) FROM training_sessions WHERE status='completed' AND completed_at > now() - interval '7 days') AS lessons_done_7,
      (SELECT count(*) FROM real_payments WHERE status='pending') AS pending_payments,
      (SELECT count(*) FROM real_expenses WHERE status='pending') AS pending_expenses,
      (SELECT count(*) FROM certificates WHERE status='pending') AS pending_certs,
      (SELECT round(100.0 * count(*) FILTER (WHERE passed) / NULLIF(count(*),0)) FROM cbt_attempts WHERE submitted_at IS NOT NULL) AS cbt_pass_rate,
      (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND date_trunc('month', paid_on) = date_trunc('month', ${TODAY})) AS revenue_month,
      (SELECT COALESCE(sum(balance),0) FROM real_balances WHERE balance > 0) AS outstanding,
      (SELECT count(DISTINCT d.user_id) FROM daily_activity d JOIN users u ON u.id=d.user_id WHERE d.day=${TODAY} AND u.role='student') AS students_active_today,
      (SELECT count(DISTINCT d.user_id) FROM daily_activity d JOIN users u ON u.id=d.user_id WHERE d.day=${TODAY} AND u.role NOT IN ('student','developer')) AS staff_active_today`);
}

async function admin(u) {
  const [n, today, att] = await Promise.all([opsNumbers(), todaysSessions(), attendance(u.id)]);
  return { role: 'admin', n, today, attendance: att };
}

/** Ids of everything waiting for the CEO: pending approvals, flagged payments, disputed lessons. */
const attentionIds = async () => (await db.one(`SELECT
    ARRAY(SELECT id FROM approvals WHERE status='pending') AS approvals,
    ARRAY(SELECT id FROM real_payments WHERE cardinality(flags) > 0 AND status IN ('pending','confirmed') AND reconciled_at IS NULL) AS flags,
    ARRAY(SELECT id FROM training_sessions WHERE disputed) AS disputes`));
/** The CEO opened the Home page alert: those items stop showing there. New ones still will. */
router.post('/attention/seen', requirePerm('oversight.view'), h(async (req, res) => {
  const given = (k) => (Array.isArray(req.body[k]) ? req.body[k].map(Number) : []);
  const now = await attentionIds();
  await db.tx(async (c) => {
    const seen = (await c.one('SELECT attention_seen AS s FROM users WHERE id=$1 FOR UPDATE', [req.user.id])).s;
    // Only items still waiting are kept, so the list never grows without end.
    const next = Object.fromEntries(Object.entries(now).map(([k, ids]) => { const ok = new Set([...(seen[k] || []), ...given(k)]); return [k, ids.filter((i) => ok.has(i))]; }));
    await c.query('UPDATE users SET attention_seen=$2 WHERE id=$1', [req.user.id, JSON.stringify(next)]);
  });
  res.json({ ok: true });
}));

async function ceo(u) {
  const [n, money, series, staff, waiting, me, logins] = await Promise.all([
    opsNumbers(),
    db.one(`SELECT
        (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND date_trunc('month', paid_on) = date_trunc('month', ${TODAY}) - interval '1 month') AS revenue_last_month,
        ${[['quarter', '3 months'], ['year', '1 year']].map(([p, back]) => `(SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND date_trunc('${p}', paid_on) = date_trunc('${p}', ${TODAY})) AS revenue_${p},
        (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND date_trunc('${p}', paid_on) = date_trunc('${p}', ${TODAY}) - interval '${back}') AS revenue_last_${p},`).join('\n        ')}
        (SELECT COALESCE(sum(amount),0) FROM real_expenses WHERE status='approved' AND date_trunc('month', spent_on) = date_trunc('month', ${TODAY})) AS expenses_month,
        (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND reconciled_at IS NULL) AS unreconciled_total,
        (SELECT count(*) FROM real_payments WHERE status='confirmed' AND reconciled_at IS NULL) AS unreconciled_count,
        (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND method='cash' AND date_trunc('month', paid_on) = date_trunc('month', ${TODAY})) AS cash_month,
        (SELECT COALESCE(sum(-amount),0) FROM real_charges WHERE kind='discount' AND status='active' AND date_trunc('month', created_at) = date_trunc('month', now())) AS discounts_month`),
    db.many(`WITH m AS (SELECT generate_series(date_trunc('month', ${TODAY}) - interval '5 months', date_trunc('month', ${TODAY}), interval '1 month')::date AS month)
             SELECT to_char(m.month, 'Mon') AS label,
                    (SELECT COALESCE(sum(amount),0) FROM real_payments WHERE status='confirmed' AND date_trunc('month', paid_on) = m.month) AS income,
                    (SELECT COALESCE(sum(amount),0) FROM real_expenses WHERE status='approved' AND date_trunc('month', spent_on) = m.month) AS expenses
               FROM m ORDER BY m.month`),
    db.many(`SELECT u.id, u.full_name, u.role, u.last_seen_at, a.clock_in, a.clock_out,
                    (SELECT count(*) FROM audit_log l WHERE l.actor_id=u.id AND ${LOCAL_DAY('l.at')} = ${TODAY}) AS actions_today
               FROM users u LEFT JOIN staff_attendance a ON a.user_id=u.id AND a.day=${TODAY}
              WHERE u.role IN ('admin','receptionist','instructor') AND u.status='active' AND NOT u.is_test ORDER BY actions_today DESC, u.full_name`),
    attentionIds(),
    db.one('SELECT attention_seen AS s FROM users WHERE id=$1', [u.id]),
    db.one(`SELECT count(*) AS n FROM login_events WHERE NOT success AND at > now() - interval '24 hours'`),
  ]);
  const attention = Object.fromEntries(Object.entries(waiting).map(([k, ids]) => { const seen = new Set(me.s[k] || []); return [k, ids.filter((i) => !seen.has(i))]; }));
  return { role: 'ceo', n, money, series, staff, approvals: waiting.approvals.length, attention, failed_logins: logins.n };
}

async function health() {
  const t0 = Date.now();
  await db.one('SELECT 1');
  const latency = Date.now() - t0;
  const [size, tables, errors, audits, fails, s] = await Promise.all([
    db.one(`SELECT pg_database_size(current_database()) AS bytes`),
    db.many(`SELECT relname AS table, n_live_tup AS rows, pg_total_relation_size(relid) AS bytes FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC`),
    db.one(`SELECT count(*) AS n FROM error_log WHERE at > now() - interval '24 hours'`),
    db.one(`SELECT count(*) AS n FROM audit_log`),
    db.one(`SELECT count(*) AS n FROM login_events WHERE NOT success AND at > now() - interval '24 hours'`),
    getSettings(),
  ]);
  const mem = process.memoryUsage();
  return {
    db_latency_ms: latency, db_bytes: size.bytes, db_limit_bytes: 512 * 1024 * 1024, tables,
    errors_24h: errors.n, audit_entries: audits.n, failed_logins_24h: fails.n,
    uptime_sec: Math.round((Date.now() - bootedAt) / 1000), node: process.version, rss_mb: Math.round(mem.rss / 1048576),
    maintenance: s.maintenance, last_daily_run: s.jobs?.last_daily_run, env: process.env.NODE_ENV || 'development',
  };
}

async function developer() {
  const [hl, errors] = await Promise.all([health(), db.many(`SELECT id, at, method, path, message FROM error_log ORDER BY id DESC LIMIT 8`)]);
  return { role: 'developer', health: hl, errors };
}

// ═════════════════════════ Reports ═════════════════════════
function range(req) {
  const to = date(req.query.to, 'To') || new Date().toISOString().slice(0, 10);
  const from = date(req.query.from, 'From') || to.slice(0, 8) + '01';
  if (from > to) throw bad('"From" must be before "To"');
  return { from, to };
}
const fmtD = pdf.fmtDate;
const ngn = pdf.ngn;

router.get('/reports/financial.pdf', requirePerm('reports.view'), h(async (req, res) => {
  const { from, to } = range(req);
  const [pays, exps, byMethod, byCat, outstanding] = await Promise.all([
    db.many(`SELECT p.receipt_no, p.paid_on, u.full_name, p.method, p.amount, cb.full_name AS confirmed_by, (p.reconciled_at IS NOT NULL) AS reconciled
               FROM real_payments p JOIN users u ON u.id=p.student_id LEFT JOIN users cb ON cb.id=p.confirmed_by
              WHERE p.status='confirmed' AND p.paid_on BETWEEN $1 AND $2 ORDER BY p.paid_on, p.receipt_no`, [from, to]),
    db.many(`SELECT e.spent_on, e.category, e.description, e.amount, r.full_name AS recorded_by
               FROM real_expenses e LEFT JOIN users r ON r.id=e.recorded_by WHERE e.status='approved' AND e.spent_on BETWEEN $1 AND $2 ORDER BY e.spent_on`, [from, to]),
    db.many(`SELECT method, count(*) AS n, sum(amount) AS total FROM real_payments WHERE status='confirmed' AND paid_on BETWEEN $1 AND $2 GROUP BY method`, [from, to]),
    db.many(`SELECT category, count(*) AS n, sum(amount) AS total FROM real_expenses WHERE status='approved' AND spent_on BETWEEN $1 AND $2 GROUP BY category ORDER BY total DESC`, [from, to]),
    db.one(`SELECT COALESCE(sum(balance),0) AS total FROM real_balances WHERE balance > 0`),
  ]);
  const income = pays.reduce((a, p) => a + p.amount, 0);
  const spend = exps.reduce((a, e) => a + e.amount, 0);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Financial Report', subtitle: `${fmtD(from)} – ${fmtD(to)}`,
    summary: [['Income', ngn(income)], ['Expenses', ngn(spend)], ['Net', ngn(income - spend)],
      ['Payments', pays.length], ['Unreconciled', pays.filter((p) => !p.reconciled).length], ['Outstanding (all time)', ngn(outstanding.total)]],
    sections: [
      { title: 'Income by method', columns: [{ label: 'Method', key: 'method', width: 200 }, { label: 'Count', key: 'n', width: 100 }, { label: 'Total', key: 'total', width: 200, align: 'right', fmt: ngn }], rows: byMethod },
      { title: 'Expenses by category', columns: [{ label: 'Category', key: 'category', width: 200 }, { label: 'Count', key: 'n', width: 100 }, { label: 'Total', key: 'total', width: 200, align: 'right', fmt: ngn }], rows: byCat },
      { title: 'Confirmed payments', columns: [
        { label: 'Date', key: 'paid_on', width: 70, fmt: fmtD }, { label: 'Receipt', key: 'receipt_no', width: 80 }, { label: 'Student', key: 'full_name', width: 130 },
        { label: 'Method', key: 'method', width: 55 }, { label: 'Confirmed by', key: 'confirmed_by', width: 100 }, { label: 'Rec.', key: 'reconciled', width: 35, fmt: (v) => (v ? 'Yes' : '') },
        { label: 'Amount', key: 'amount', width: 90, align: 'right', fmt: ngn }], rows: pays },
      { title: 'Approved expenses', columns: [
        { label: 'Date', key: 'spent_on', width: 70, fmt: fmtD }, { label: 'Category', key: 'category', width: 90 }, { label: 'Description', key: 'description', width: 170 },
        { label: 'Recorded by', key: 'recorded_by', width: 100 }, { label: 'Amount', key: 'amount', width: 90, align: 'right', fmt: ngn }], rows: exps },
    ],
  });
  await audit.log(req, 'report.downloaded', 'report', 'financial', { from, to });
}));

router.get('/reports/students.pdf', requirePerm('reports.view'), h(async (req, res) => {
  const status = req.query.status || null;
  const rows = await studentSummaries(status ? 'sp.training_status = $1 AND NOT u.is_test' : 'NOT u.is_test', status ? [status] : []);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Student Report', subtitle: `${rows.length} student(s)${status ? ' · ' + status : ''}`,
    summary: [['Students', rows.length], ['Total billed', ngn(rows.reduce((a, r) => a + (r.total_charged || 0), 0))], ['Total outstanding', ngn(rows.reduce((a, r) => a + Math.max(0, r.balance || 0), 0))]],
    sections: [{ title: 'Students', columns: [
      { label: 'ID', key: 'student_code', width: 70 }, { label: 'Name', key: 'full_name', width: 120 }, { label: 'Course', key: 'course_name', width: 90 },
      { label: 'Instructor', key: 'instructor_name', width: 90 }, { label: 'Lessons', key: 'lessons', width: 50 }, { label: 'CBT', key: 'cbt', width: 40 },
      { label: 'Status', key: 'training_status', width: 65 }, { label: 'Balance', key: 'balance', width: 75, align: 'right', fmt: ngn }],
      rows: rows.map((r) => ({ ...r, lessons: `${r.sessions_verified}/${r.sessions_required || '—'}`, cbt: r.cbt_passed ? 'Pass' : r.best_score != null ? r.best_score + '%' : '—' })) }],
  });
  await audit.log(req, 'report.downloaded', 'report', 'students', { status });
}));

router.get('/reports/outstanding.pdf', requirePerm('reports.view', 'payments.view'), h(async (req, res) => {
  const rows = (await studentSummaries('b.balance > 0 AND NOT u.is_test')).sort((a, b) => b.balance - a.balance);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Outstanding Balances', subtitle: `${rows.length} student(s) owing`,
    summary: [['Total outstanding', ngn(rows.reduce((a, r) => a + r.balance, 0))], ['Students owing', rows.length]],
    sections: [{ title: 'Students with a balance', columns: [
      { label: 'ID', key: 'student_code', width: 70 }, { label: 'Name', key: 'full_name', width: 140 }, { label: 'Phone', key: 'phone', width: 90 },
      { label: 'Charged', key: 'total_charged', width: 80, align: 'right', fmt: ngn }, { label: 'Paid', key: 'total_paid', width: 80, align: 'right', fmt: ngn },
      { label: 'Balance', key: 'balance', width: 80, align: 'right', fmt: ngn }], rows }],
  });
}));

router.get('/reports/sessions.pdf', requirePerm('reports.view'), h(async (req, res) => {
  const { from, to } = range(req);
  const [rows, byIns] = await Promise.all([
    db.many(`SELECT t.scheduled_at, s.full_name AS student, i.full_name AS instructor, t.status, t.student_confirmed_at, t.disputed, t.skill_rating
               FROM training_sessions t JOIN users s ON s.id=t.student_id LEFT JOIN users i ON i.id=t.instructor_id
              WHERE ${LOCAL_DAY('t.scheduled_at')} BETWEEN $1 AND $2 ORDER BY t.scheduled_at`, [from, to]),
    db.many(`SELECT i.full_name AS instructor, count(*) FILTER (WHERE t.status='completed') AS completed,
                    count(*) FILTER (WHERE t.student_confirmed_at IS NOT NULL) AS verified, count(*) FILTER (WHERE t.status='missed') AS missed,
                    count(*) FILTER (WHERE t.disputed) AS disputed, round(avg(t.student_rating),1)::float AS rating
               FROM training_sessions t JOIN users i ON i.id=t.instructor_id
              WHERE ${LOCAL_DAY('t.scheduled_at')} BETWEEN $1 AND $2 GROUP BY i.full_name ORDER BY completed DESC`, [from, to]),
  ]);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Training Report', subtitle: `${fmtD(from)} – ${fmtD(to)}`,
    sections: [
      { title: 'Instructor performance', columns: [{ label: 'Instructor', key: 'instructor', width: 160 }, { label: 'Completed', key: 'completed', width: 70 },
        { label: 'Verified by student', key: 'verified', width: 90 }, { label: 'Missed', key: 'missed', width: 60 }, { label: 'Disputed', key: 'disputed', width: 60 }, { label: 'Avg rating', key: 'rating', width: 70 }], rows: byIns },
      { title: 'Lessons', columns: [{ label: 'Date', key: 'scheduled_at', width: 70, fmt: fmtD }, { label: 'Student', key: 'student', width: 130 }, { label: 'Instructor', key: 'instructor', width: 120 },
        { label: 'Status', key: 'status', width: 70 }, { label: 'Verified', key: 'student_confirmed_at', width: 55, fmt: (v, r) => (r.disputed ? 'DISPUTED' : v ? 'Yes' : 'No') }, { label: 'Skill', key: 'skill_rating', width: 40 }], rows },
    ],
  });
}));

router.get('/reports/day-close.pdf', requirePerm('payments.view'), h(async (req, res) => {
  const day = date(req.query.date, 'Date') || (await db.one(`SELECT ${TODAY} AS d`)).d;
  const rows = await db.many(
    `SELECT p.created_at, p.receipt_no, u.full_name AS student, p.method, p.status, p.amount, sb.full_name AS recorded_by, cb.full_name AS confirmed_by
       FROM real_payments p JOIN users u ON u.id=p.student_id LEFT JOIN users sb ON sb.id=p.submitted_by LEFT JOIN users cb ON cb.id=p.confirmed_by
      WHERE ${LOCAL_DAY('p.created_at')} = $1 OR ${LOCAL_DAY('p.confirmed_at')} = $1 ORDER BY p.created_at`, [day]);
  const sum = (f) => rows.filter(f).reduce((a, r) => a + r.amount, 0);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Daily Closing Report', subtitle: fmtD(day),
    summary: [['Confirmed', ngn(sum((r) => r.status === 'confirmed'))], ['Cash confirmed', ngn(sum((r) => r.status === 'confirmed' && r.method === 'cash'))], ['Pending', ngn(sum((r) => r.status === 'pending'))]],
    sections: [{ title: 'Payments touched today', columns: [
      { label: 'Receipt', key: 'receipt_no', width: 75 }, { label: 'Student', key: 'student', width: 120 }, { label: 'Method', key: 'method', width: 55 },
      { label: 'Status', key: 'status', width: 65 }, { label: 'Recorded by', key: 'recorded_by', width: 95 }, { label: 'Confirmed by', key: 'confirmed_by', width: 95 },
      { label: 'Amount', key: 'amount', width: 80, align: 'right', fmt: ngn }], rows }],
  });
}));

router.get('/reports/statement/:id.pdf', h(async (req, res) => {
  const sid = id(req.params.id);
  await assertStudentAccess(req.user, sid);
  const d = await studentDetail(sid);
  const s = await getSettings();
  pdf.statement(res, { school: s.school, s: d.student, charges: d.charges, payments: d.payments, sessions: d.sessions, attempts: d.attempts.filter((a) => a.submitted_at) });
}));

function csv(res, name, cols, rows) {
  const esc = (v) => {
    let t = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
    // Text starting like a formula would run when the file is opened in Excel; a leading ' keeps it as text. Plain numbers and phones are left alone.
    if (/^\s*[=@+\-\t\r]/.test(t) && !/^[+-]?\d[\d .]*$/.test(t)) t = `'${t}`;
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send('﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n'));
}

/** DSSP/FRSC-friendly export of student records. */
router.get('/reports/students.csv', requirePerm('reports.view'), h(async (req, res) => {
  const rows = await studentSummaries('NOT u.is_test');
  csv(res, 'students-dssp-export.csv',
    ['student_code', 'dssp_ref', 'certificate_name', 'full_name', 'gender', 'dob', 'phone', 'email', 'address', 'license_class', 'course_name',
      'start_date', 'expected_end_date', 'training_status', 'sessions_verified', 'sessions_required', 'cbt_passed', 'best_score', 'certificate_no', 'balance'], rows);
  await audit.log(req, 'report.exported', 'report', 'students.csv', {});
}));
router.get('/reports/payments.csv', requirePerm('reports.view'), h(async (req, res) => {
  const { from, to } = range(req);
  const rows = await db.many(
    `SELECT p.id, p.receipt_no, p.paid_on, sp.student_code, u.full_name AS student, p.amount, p.method, p.status, p.bank_reference, p.payer_name,
            array_to_string(p.flags, ' ') AS flags, sb.full_name AS recorded_by, cb.full_name AS confirmed_by, p.confirmed_at, p.reconciled_at
       FROM real_payments p JOIN users u ON u.id=p.student_id JOIN student_profiles sp ON sp.user_id=p.student_id
       LEFT JOIN users sb ON sb.id=p.submitted_by LEFT JOIN users cb ON cb.id=p.confirmed_by
      WHERE p.paid_on BETWEEN $1 AND $2 ORDER BY p.paid_on`, [from, to]);
  csv(res, `payments-${from}-to-${to}.csv`, Object.keys(rows[0] || { id: 0 }), rows);
  await audit.log(req, 'report.exported', 'report', 'payments.csv', { from, to });
}));

// ═════════════════════════ Oversight (CEO) & audit ═════════════════════════
router.get('/oversight', requirePerm('oversight.view'), h(async (req, res) => {
  const s = await getSettings();
  const [flagged, voids, disputes, unverified, afterHours, staffActivity, failedLogins, discounts, bankChanges] = await Promise.all([
    db.many(`SELECT p.id, p.amount, p.method, p.status, p.flags, p.paid_on, u.full_name AS student_name, sb.full_name AS submitted_by_name, cb.full_name AS confirmed_by_name
               FROM real_payments p JOIN users u ON u.id=p.student_id LEFT JOIN users sb ON sb.id=p.submitted_by LEFT JOIN users cb ON cb.id=p.confirmed_by
              WHERE cardinality(p.flags) > 0 AND p.status IN ('pending','confirmed') AND p.reconciled_at IS NULL ORDER BY p.created_at DESC LIMIT 50`),
    db.many(`SELECT p.id, p.receipt_no, p.amount, p.status, COALESCE(p.void_reason, p.reject_reason) AS reason, u.full_name AS student_name, cb.full_name AS by_name, p.confirmed_at
               FROM real_payments p JOIN users u ON u.id=p.student_id LEFT JOIN users cb ON cb.id=p.confirmed_by
              WHERE p.status IN ('voided','rejected') AND p.created_at > now() - interval '60 days' ORDER BY p.created_at DESC LIMIT 30`),
    db.many(`SELECT t.id, t.scheduled_at, t.student_feedback, s.full_name AS student_name, i.full_name AS instructor_name
               FROM training_sessions t JOIN users s ON s.id=t.student_id LEFT JOIN users i ON i.id=t.instructor_id WHERE t.disputed ORDER BY t.scheduled_at DESC LIMIT 30`),
    db.many(`SELECT t.id, t.completed_at, s.full_name AS student_name, i.full_name AS instructor_name
               FROM training_sessions t JOIN users s ON s.id=t.student_id LEFT JOIN users i ON i.id=t.instructor_id
              WHERE t.status='completed' AND t.student_confirmed_at IS NULL AND NOT t.disputed AND t.completed_at < now() - make_interval(hours => $1)
              ORDER BY t.completed_at DESC LIMIT 30`, [s.policy.session_confirm_hours || 48]),
    db.many(`SELECT l.at, l.actor_name, l.actor_role, l.action, l.entity, l.entity_id FROM audit_log l
              WHERE l.at > now() - interval '7 days' AND l.actor_role IN ('admin','receptionist','instructor','developer')
                AND NOT EXISTS (SELECT 1 FROM users tu WHERE tu.id = l.actor_id AND tu.is_test)
                AND (to_char(l.at AT TIME ZONE '${TZ}', 'HH24:MI') < $1 OR to_char(l.at AT TIME ZONE '${TZ}', 'HH24:MI') > $2)
                AND l.action NOT LIKE 'attendance.%' AND l.action NOT LIKE 'daily_report.%' ORDER BY l.id DESC LIMIT 40`, [s.policy.work_start, s.policy.work_end]),
    db.many(`SELECT actor_name, actor_role, count(*) AS actions,
                    count(*) FILTER (WHERE action LIKE 'payment.%') AS payment_actions,
                    count(*) FILTER (WHERE action IN ('payment.rejected','payment.voided','charge.discount','charge.voided')) AS sensitive
               FROM audit_log l WHERE at > now() - interval '7 days' AND actor_role IN ('admin','receptionist','instructor','developer')
                AND NOT EXISTS (SELECT 1 FROM users tu WHERE tu.id = l.actor_id AND tu.is_test)
              GROUP BY actor_name, actor_role ORDER BY sensitive DESC, actions DESC`),
    db.many(`SELECT username, ip, at, reason FROM login_events WHERE NOT success AND at > now() - interval '7 days' ORDER BY at DESC LIMIT 30`),
    db.many(`SELECT c.amount, c.description, c.status, c.created_at, u.full_name AS student_name, cb.full_name AS by_name
               FROM real_charges c JOIN users u ON u.id=c.student_id LEFT JOIN users cb ON cb.id=c.created_by
              WHERE c.kind='discount' AND c.created_at > now() - interval '60 days' ORDER BY c.created_at DESC LIMIT 30`),
    db.many(`SELECT at, actor_name, actor_role, details FROM audit_log WHERE action='settings.bank_changed' ORDER BY id DESC LIMIT 10`),
  ]);
  res.json({ flagged, voids, disputes, unverified, afterHours, staffActivity, failedLogins, discounts, bankChanges });
}));

router.get('/audit', requirePerm('audit.view'), h(async (req, res) => {
  const w = [];
  const p = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replaceAll('?', `$${p.length}`)); };
  if (req.query.actor_id) add('actor_id = ?', id(req.query.actor_id, 'Staff member'));
  if (req.query.entity) add('entity = ?', req.query.entity);
  if (req.query.entity_id) add('entity_id = ?', String(req.query.entity_id));
  if (req.query.q) add('(action ILIKE ? OR actor_name ILIKE ? OR details::text ILIKE ?)', `%${req.query.q}%`);
  if (req.query.from) add(`${LOCAL_DAY('at')} >= ?`, date(req.query.from, 'From'));
  if (req.query.to) add(`${LOCAL_DAY('at')} <= ?`, date(req.query.to, 'To'));
  const before = num(req.query.before, 'before', { int: true });
  if (before) add('id < ?', before);
  res.json(await db.many(`SELECT id, at, actor_id, actor_role, actor_name, action, entity, entity_id, details, ip, hash
                            FROM audit_log ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT 100`, p));
}));
router.get('/audit/verify', requirePerm('audit.view'), h(async (req, res) => {
  res.json(await audit.verify());
}));

// ═════════════════════════ Settings ═════════════════════════
router.get('/settings', h(async (req, res) => {
  const s = await getSettings();
  const out = { school: s.school, bank: s.bank, price_list: s.price_list, auto_confirm: !!s.bank_feed?.enabled };
  if (req.user.role !== 'student') out.policy = s.policy;
  if (['ceo', 'developer'].includes(req.user.role)) out.maintenance = s.maintenance;
  res.json(out);
}));

router.put('/settings/:key', h(async (req, res) => {
  const key = oneOf(req.params.key, 'Setting', ['school', 'bank', 'policy', 'price_list', 'maintenance'], { required: true });
  if (key === 'maintenance' ? !can(req.user, 'system.manage') : !can(req.user, 'settings.business')) throw forbidden();
  const s = await getSettings();
  const b = req.body || {};
  let v;
  if (key === 'school') v = { name: str(b.name, 'School name', { required: true, max: 120 }), tagline: str(b.tagline, 'Tagline', { max: 160 }),
    address: str(b.address, 'Address', { max: 300 }), phone: str(b.phone, 'Phone', { max: 60 }), email: emailOk(b.email, 'Email') };
  if (key === 'bank') {
    v = { bank_name: str(b.bank_name, 'Bank name', { required: true, max: 80 }), account_name: str(b.account_name, 'Account name', { required: true, max: 120 }),
      account_number: str(b.account_number, 'Account number', { required: true, max: 20 }), instructions: str(b.instructions, 'Instructions', { max: 300 }) };
    if (!/^\d{10}$/.test(v.account_number)) throw bad('Account number must be 10 digits (NUBAN)');
  }
  if (key === 'policy') v = {
    allow_cash: !!b.allow_cash,
    large_payment_threshold: money(b.large_payment_threshold, 'Large payment threshold', { required: true }),
    discount_needs_approval: b.discount_needs_approval !== false,
    certificate_auto_approve: !!b.certificate_auto_approve,
    backdate_days_flag: num(b.backdate_days_flag, 'Backdate days', { required: true, int: true, min: 1, max: 90 }),
    session_confirm_hours: num(b.session_confirm_hours, 'Lesson confirm window', { required: true, int: true, min: 6, max: 336 }),
    work_start: /^\d{2}:\d{2}$/.test(b.work_start) ? b.work_start : bad('Work start must be HH:MM') && null,
    work_end: /^\d{2}:\d{2}$/.test(b.work_end) ? b.work_end : bad('Work end must be HH:MM') && null,
  };
  if (key === 'policy' && (!v.work_start || !v.work_end)) throw bad('Work hours must be HH:MM');
  if (key === 'price_list') {
    const items = Array.isArray(b.items) ? b.items : [];
    v = items.slice(0, 30).map((it) => ({
      kind: oneOf(it.kind, 'Type', ['license', 'permit', 'test', 'materials', 'other'], { required: true }),
      description: str(it.description, 'Description', { required: true, max: 120 }),
      amount: num(it.amount, 'Amount', { required: true, min: 0, max: 1e8 }),
    }));
  }
  if (key === 'maintenance') v = { on: !!b.on, message: str(b.message, 'Message', { max: 300 }) || s.maintenance.message };
  await setSetting(key, v, req.user.id);
  const action = key === 'bank' ? 'settings.bank_changed' : `settings.${key}_changed`;
  await audit.log(req, action, 'settings', key, { before: s[key], after: v });
  if (key === 'bank') {
    await notify({ roles: ['ceo', 'admin'] }, { title: 'Bank details changed', body: `${req.user.full_name} changed the school's payment account to ${v.bank_name} ${v.account_number} (${v.account_name}). If this wasn't expected, act immediately.`, kind: 'alert', link: '#/settings', by: req.user.id });
  }
  if (key === 'maintenance') {
    await notify({ role: 'ceo' }, { title: v.on ? 'Maintenance mode ON' : 'Maintenance mode OFF', body: `${req.user.full_name} ${v.on ? 'enabled' : 'disabled'} maintenance mode.`, kind: 'system', by: req.user.id });
  }
  res.json({ ok: true });
}));

// ═════════════════════════ System (developer) ═════════════════════════
router.get('/system/health', requirePerm('system.manage'), h(async (req, res) => res.json(await health())));
router.get('/system/errors', requirePerm('system.manage'), h(async (req, res) => {
  res.json(await db.many(`SELECT * FROM error_log ORDER BY id DESC LIMIT 100`));
}));
router.get('/system/logins', requirePerm('system.manage', 'oversight.view'), h(async (req, res) => {
  res.json(await db.many(`SELECT l.*, u.full_name, u.role FROM login_events l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 200`));
}));
router.get('/system/activity', requirePerm('system.manage', 'oversight.view'), h(async (req, res) => {
  res.json(await db.many(
    `SELECT d.day, count(*) FILTER (WHERE u.role='student') AS students, count(*) FILTER (WHERE u.role NOT IN ('student','developer')) AS staff
       FROM daily_activity d JOIN users u ON u.id=d.user_id WHERE d.day > ${TODAY} - 30 GROUP BY d.day ORDER BY d.day`));
}));
router.post('/system/run-jobs', requirePerm('system.manage'), h(async (req, res) => {
  await setSetting('jobs', { last_daily_run: null }, req.user.id);
  await jobs.maybeRunDaily();
  await audit.log(req, 'system.jobs_run_manually', 'system', null, {});
  res.json({ ok: true });
}));

/** Full data export (no file blobs). The CEO is always told when this happens. */
router.get('/system/backup', requirePerm('system.manage', 'settings.business'), h(async (req, res) => {
  const tables = ['settings', 'users', 'student_profiles', 'courses', 'vehicles', 'charges', 'payments', 'expenses', 'training_sessions',
    'cbt_questions', 'cbt_exams', 'cbt_attempts', 'certificates', 'notifications', 'approvals', 'staff_attendance', 'staff_reports', 'student_reviews', 'audit_log'];
  const out = { exported_at: new Date().toISOString(), by: req.user.username, tables: {} };
  for (const t of tables) {
    const rows = await db.many(`SELECT * FROM ${t} ORDER BY 1`);
    out.tables[t] = t === 'users' ? rows.map(({ password_hash, delete_pin_hash, ...r }) => r) : rows;
  }
  out.tables.uploads = await db.many('SELECT id, owner_id, mime, size, sha256, created_at FROM uploads ORDER BY id');
  await audit.log(req, 'system.backup_downloaded', 'system', null, {});
  if (req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Data backup downloaded', body: `${req.user.full_name} (${ROLE_LABEL[req.user.role]}) downloaded a full data backup.`, kind: 'alert', by: req.user.id });
  res.setHeader('Content-Disposition', `attachment; filename="marvel-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(out);
}));

module.exports = { router };
