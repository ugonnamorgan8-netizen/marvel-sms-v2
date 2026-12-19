// Shared business services: settings, notifications, student progress & balances.
const db = require('./db');

const DEFAULT_SETTINGS = {
  school: {
    name: 'Marvel Driving School',
    tagline: 'Drive with confidence',
    address: '',
    phone: '',
    email: '',
  },
  bank: { bank_name: '', account_name: '', account_number: '', instructions: 'Use your Student ID as the transfer narration.' },
  policy: {
    allow_cash: true,              // cash is allowed but always flagged for CEO review
    large_payment_threshold: 200000, // payments above this need CEO confirmation
    discount_needs_approval: true,
    backdate_days_flag: 7,         // payments dated older than this get flagged
    session_confirm_hours: 48,     // student must confirm a lesson within this window
    work_start: '07:00',
    work_end: '19:00',
    certificate_auto_approve: false, // false: certificates are generated automatically but the CEO approves them
  },
  price_list: [
    { kind: 'license', description: "Driver's licence processing", amount: 0 },
    { kind: 'permit', description: "Learner's permit", amount: 0 },
    { kind: 'test', description: 'Road test fee', amount: 0 },
    { kind: 'materials', description: 'Course materials', amount: 0 },
  ],
  // Automatic payment confirmation from the school's bank alerts (SMS/email forwarded to the app).
  messaging: { enabled: false, mode: 'whatsapp_then_sms', kinds: { payment: true, session: true, exam: true, alert: true, info: true }, daily_limit: 300, quiet: { start: '21:00', end: '07:00' } },
  bank_feed: { enabled: false, auto_confirm: true, token_hash: null, token_hint: null, token_created_at: null, allowed_senders: [] },
  maintenance: { on: false, message: 'We are performing scheduled maintenance. Please check back shortly.' },
  jobs: { last_daily_run: null },
};

let cache = null;
let cacheAt = 0;
async function getSettings() {
  if (cache && Date.now() - cacheAt < 30_000) return cache;
  const rows = await db.many('SELECT key, value FROM settings');
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const r of rows) {
    out[r.key] = Array.isArray(r.value) ? r.value : { ...(out[r.key] || {}), ...r.value };
  }
  cache = out;
  cacheAt = Date.now();
  return out;
}
async function setSetting(key, value, userId, client = db) {
  await client.query(
    `INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), userId || null]
  );
  cache = null;
}

/**
 * Send a notification.
 *   to: { all: true } | { role: 'ceo' } | { user: 12 } | { roles: ['ceo','admin'] }
 */
async function notify(to, { title, body, kind = 'info', link = null, by = null }, client = db, { noMessaging = false } = {}) {
  const s = noMessaging ? null : await getSettings();
  const ins = async (audience, role, user, msgTo) => {
    const r = await client.query(
      `INSERT INTO notifications (title, body, kind, audience, target_role, target_user_id, link, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [title, body, kind, audience, role, user, link, by]
    );
    // Also queue WhatsApp/SMS copies (same transaction, so a rolled-back action sends nothing).
    if (s?.messaging?.enabled) {
      const c = client.many ? client : db;
      await require('./messaging').enqueue(c, msgTo, { id: r.rows[0].id, title, body, kind, link, by }, s);
    }
  };
  if (to.all) return ins('all', null, null, { all: true });
  if (to.user) return ins('user', null, to.user, { user: to.user });
  if (to.role) return ins('role', to.role, null, { role: to.role });
  if (to.roles) for (const r of to.roles) await ins('role', r, null, { role: r });
}

/** Progress + balance snapshot for one or many students. */
async function studentSummaries(whereSql = 'TRUE', params = []) {
  return db.many(
    `SELECT u.id, u.full_name, u.username, u.phone, u.email, u.status, u.last_seen_at, u.created_at,
            CASE WHEN u.avatar_upload_id IS NOT NULL THEN 'up:' || u.avatar_upload_id ELSE u.avatar_preset END AS avatar,
            sp.student_code, sp.certificate_name, sp.training_status, sp.start_date, sp.expected_end_date,
            sp.instructor_id, sp.course_id, sp.license_class, sp.dssp_ref, sp.gender, sp.dob, sp.address,
            sp.next_of_kin, sp.next_of_kin_phone, sp.notes,
            c.name AS course_name, c.sessions_required, c.fee AS course_fee,
            i.full_name AS instructor_name,
            b.total_charged, b.total_paid, b.balance,
            (SELECT count(*) FROM training_sessions t WHERE t.student_id = u.id AND t.status = 'completed' AND t.student_confirmed_at IS NOT NULL) AS sessions_verified,
            (SELECT count(*) FROM training_sessions t WHERE t.student_id = u.id AND t.status = 'completed') AS sessions_completed,
            (SELECT count(*) FROM training_sessions t WHERE t.student_id = u.id AND t.status = 'missed') AS sessions_missed,
            (SELECT bool_or(a.passed) FROM cbt_attempts a JOIN cbt_exams e ON e.id = a.exam_id
               WHERE a.student_id = u.id AND e.is_final) AS cbt_passed,
            (SELECT max(a.percent) FROM cbt_attempts a WHERE a.student_id = u.id AND a.submitted_at IS NOT NULL) AS best_score,
            (sp.expected_end_date - (now() AT TIME ZONE '${db.TZ}')::date) AS days_left,
            cert.status AS certificate_status, cert.certificate_no
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN courses c ON c.id = sp.course_id
       LEFT JOIN users i ON i.id = sp.instructor_id
       LEFT JOIN student_balances b ON b.student_id = u.id
       LEFT JOIN certificates cert ON cert.student_id = u.id
      WHERE u.role = 'student' AND ${whereSql}
      ORDER BY u.full_name`,
    params
  );
}

function progressOf(s) {
  const req = s.sessions_required || 0;
  const done = s.sessions_verified || 0;
  return req ? Math.min(100, Math.round((done / req) * 100)) : 0;
}
function eligibility(s) {
  const reasons = [];
  if ((s.sessions_verified || 0) < (s.sessions_required || Infinity)) reasons.push('Training sessions not complete');
  if (!s.cbt_passed) reasons.push('Final CBT exam not passed');
  if ((s.balance || 0) > 0) reasons.push('Outstanding balance');
  return { eligible: reasons.length === 0, reasons };
}

module.exports = { DEFAULT_SETTINGS, getSettings, setSetting, notify, studentSummaries, progressOf, eligibility };
