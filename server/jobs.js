// Daily housekeeping. Runs at most once per day (Lagos time), triggered lazily by traffic and an
// hourly timer — this works on free hosting where the process sleeps, and avoids keeping Neon awake.
const db = require('./db');
const { getSettings, setSetting, notify, studentSummaries, eligibility } = require('./services');
const audit = require('./audit');

let running = false;

async function today() {
  return (await db.one(`SELECT (now() AT TIME ZONE $1)::date AS d`, [db.TZ])).d;
}

async function maybeRunDaily() {
  if (running) return;
  running = true;
  try {
    const s = await getSettings();
    const d = await today();
    if (s.jobs?.last_daily_run === d) return;
    // claim the run first so a concurrent instance doesn't double-send
    await setSetting('jobs', { last_daily_run: d }, null);
    await runDaily(d);
  } catch (e) {
    console.error('[jobs] daily run failed', e);
    db.query('INSERT INTO error_log (method, path, message, stack) VALUES ($1,$2,$3,$4)',
      ['JOB', 'daily', e.message, e.stack]).catch(() => {});
  } finally {
    running = false;
  }
}

async function runDaily(d) {
  const s = await getSettings();
  const out = {};

  // 0. Housekeeping: idempotency keys only need to outlive offline replays.
  // Safety net: any student who has met every requirement but has no certificate yet gets one prepared now.
  const ready = await studentSummaries(`sp.training_status NOT IN ('withdrawn','certified') AND NOT EXISTS (SELECT 1 FROM certificates x WHERE x.student_id = u.id)`);
  out.certificates_prepared = 0;
  for (const s of ready) if (eligibility(s).eligible && (await require('./certs').autoIssue(s.id))) out.certificates_prepared++;
  out.messages_pruned = (await db.query(`UPDATE outbound_messages SET body='', title='' WHERE created_at < now() - interval '90 days' AND body <> ''`)).rowCount;
  out.rate_limits_pruned = (await db.query(`DELETE FROM rate_limits WHERE reset_at < now() - interval '1 day'`)).rowCount;
  out.idempotency_pruned = (await db.query(`DELETE FROM idempotency_keys WHERE created_at < now() - interval '14 days'`)).rowCount;
  // A session lasts 12 hours at most, so older rows are already dead.
  await db.query(`DELETE FROM sign_ins WHERE created_at < now() - interval '2 days'`);

  // 0a. Server errors in the last day: a short summary for the developer (each first error also alerts straight away).
  const errs = await db.one(`SELECT count(*)::int AS n FROM error_log WHERE at > now() - interval '24 hours'`);
  out.errors_24h = errs.n;
  if (errs.n) await notify({ role: 'developer' }, { title: 'Server errors yesterday', body: `${errs.n} request(s) failed on the server in the last 24 hours. Open System → Errors for details.`, kind: 'alert', link: '#/system' });

  // 0b. Bank feed health: if automatic confirmation is on but nothing has arrived for 3 days, the forwarder is
  //     probably broken (phone off, app killed, Gmail script stopped) — say so before payments pile up.
  if (s.bank_feed?.enabled) {
    const last = await db.one(`SELECT max(received_at) AS at FROM bank_alerts WHERE source IN ('sms','email')`);
    const since = await db.one(`SELECT $1::timestamptz < now() - interval '3 days' AS stale`, [last.at || s.bank_feed.token_created_at || new Date(0)]);
    if (since.stale) {
      await notify({ roles: ['ceo', 'developer'] }, { title: 'Bank feed is silent', body: 'No bank alert has reached the app for 3 days. Check the office phone forwarder or the Gmail script, or the school may have had no transfers.', kind: 'alert', link: '#/settings?tab=bankfeed' });
      out.bank_feed_stale = true;
    }
    const waiting = await db.one(`SELECT count(*)::int AS n, coalesce(sum(amount),0) AS total FROM real_payments WHERE status='pending' AND method='transfer' AND created_at < now() - interval '24 hours'`);
    if (waiting.n) await notify({ roles: ['receptionist', 'admin'] }, { title: 'Transfers not yet seen by the bank feed', body: `${waiting.n} reported transfer(s) are still unconfirmed after a day. Check the bank feed tab or confirm them by hand.`, kind: 'payment', link: '#/payments' });
    out.transfers_waiting = waiting.n;
  }

  // 1. Lessons scheduled for tomorrow → remind student + instructor
  const tomorrow = await db.many(
    `SELECT t.id, t.student_id, t.instructor_id, to_char(t.scheduled_at AT TIME ZONE $1, 'HH12:MI AM') AS time
       FROM training_sessions t
      WHERE t.status = 'scheduled' AND (t.scheduled_at AT TIME ZONE $1)::date = $2::date + 1`,
    [db.TZ, d]
  );
  for (const t of tomorrow) {
    await notify({ user: t.student_id }, { title: 'Lesson tomorrow', body: `You have a driving lesson tomorrow at ${t.time}. Please be on time.`, kind: 'session', link: '#/sessions' });
    if (t.instructor_id) await notify({ user: t.instructor_id }, { title: 'Lesson tomorrow', body: `You have a lesson tomorrow at ${t.time}.`, kind: 'session', link: '#/sessions' });
  }
  out.reminders = tomorrow.length;

  // 2. Lessons still "scheduled" more than 24h after their time → missed
  const missed = await db.many(
    `UPDATE training_sessions SET status = 'missed'
      WHERE status = 'scheduled' AND scheduled_at < now() - interval '24 hours'
      RETURNING id, student_id`
  );
  for (const m of missed) {
    await notify({ user: m.student_id }, { title: 'Missed lesson', body: 'A scheduled lesson was marked as missed. Contact the office to reschedule.', kind: 'alert', link: '#/sessions' });
  }
  if (missed.length) await notify({ roles: ['admin', 'receptionist'] }, { title: 'Missed lessons', body: `${missed.length} lesson(s) were automatically marked as missed.`, kind: 'alert', link: '#/sessions' });
  out.missed = missed.length;

  // 3. Course end countdown (7 days and 1 day)
  const ending = await db.many(
    `SELECT user_id, expected_end_date - $1::date AS days FROM student_profiles
      WHERE training_status IN ('enrolled','in_training') AND expected_end_date - $1::date IN (7, 1)`,
    [d]
  );
  for (const e of ending) {
    await notify({ user: e.user_id }, { title: `${e.days} day${e.days > 1 ? 's' : ''} left`, body: `Your training period ends in ${e.days} day${e.days > 1 ? 's' : ''}. Make sure your lessons and CBT exam are complete.`, kind: 'session', link: '#/' });
  }

  // 4. Weekly (Mondays) balance reminders
  const dow = new Date(d + 'T12:00:00Z').getUTCDay();
  if (dow === 1) {
    const owing = await db.many(
      `SELECT b.student_id, b.balance FROM real_balances b JOIN users u ON u.id = b.student_id
        WHERE b.balance > 0 AND u.status = 'active'`
    );
    for (const o of owing) {
      await notify({ user: o.student_id }, { title: 'Balance reminder', body: `You have an outstanding balance of ₦${Number(o.balance).toLocaleString()}. Pay to ${s.bank.bank_name || 'the school account'} and upload your receipt.`, kind: 'payment', link: '#/pay' });
    }
    out.balance_reminders = owing.length;
  }

  // 5. Fraud watch: student-submitted payments waiting > 24h, lessons unconfirmed beyond window
  const stale = await db.one(`SELECT count(*) AS n FROM real_payments WHERE status = 'pending' AND created_at < now() - interval '24 hours'`);
  if (stale.n > 0) await notify({ role: 'ceo' }, { title: 'Payments awaiting confirmation', body: `${stale.n} payment(s) have been pending for over 24 hours.`, kind: 'alert', link: '#/payments?status=pending' });
  const unconfirmed = await db.one(
    `SELECT count(*) AS n FROM training_sessions WHERE status = 'completed' AND student_confirmed_at IS NULL
        AND completed_at < now() - make_interval(hours => $1)`,
    [s.policy.session_confirm_hours || 48]
  );
  if (unconfirmed.n > 0) await notify({ role: 'ceo' }, { title: 'Unverified lessons', body: `${unconfirmed.n} lesson(s) marked complete by instructors were never confirmed by the student.`, kind: 'alert', link: '#/oversight' });

  // 6. Auto clock-out staff who forgot
  await db.query(`UPDATE staff_attendance SET clock_out = clock_in + interval '9 hours', auto_closed = true WHERE clock_out IS NULL AND day < $1::date`, [d]);
  // Yesterday's attendance problems, in one message to the CEO.
  try { await require('./routes/attendance').dailySummary(new Date(new Date(`${d}T12:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10)); }
  catch (e) { console.error('[jobs] attendance summary failed', e.message); }

  await audit.log(null, 'system.daily_jobs', 'system', null, out);
}

function start() {
  setInterval(maybeRunDaily, 60 * 60_000).unref();
  // Long-running servers also sweep the WhatsApp/SMS queue (retries, quiet-hours releases) every minute.
}

module.exports = { maybeRunDaily, start };
