const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const { requirePerm, can } = require('../auth');
const { notify, getSettings, setSetting } = require('../services');
const { h, str, num, money, oneOf, date, id, bad, forbidden, notFound } = require('../util');

// ───────────────────────── Courses (price list is CEO-only) ─────────────────────────
router.get('/courses', h(async (req, res) => {
  res.json(await db.many(`SELECT c.*, (SELECT count(*) FROM student_profiles sp WHERE sp.course_id=c.id) AS students FROM courses c ORDER BY active DESC, name`));
}));
function courseFields(b) {
  return {
    name: str(b.name, 'Name', { required: true, max: 100 }),
    description: str(b.description, 'Description', { max: 500 }),
    fee: money(b.fee, 'Fee', { required: true, min: 0 }),
    sessions_required: num(b.sessions_required, 'Lessons required', { required: true, int: true, min: 1, max: 200 }),
    duration_days: num(b.duration_days, 'Duration (days)', { required: true, int: true, min: 1, max: 730 }),
    transmission_mode: oneOf(b.transmission_mode || 'choose', 'Transmission', ['both', 'choose']),
    active: b.active !== false,
  };
}
router.post('/courses', requirePerm('settings.business'), h(async (req, res) => {
  const f = courseFields(req.body);
  const r = await db.one(`INSERT INTO courses (name, description, fee, sessions_required, duration_days, active, transmission_mode) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [f.name, f.description, f.fee, f.sessions_required, f.duration_days, f.active, f.transmission_mode]);
  await audit.log(req, 'course.created', 'course', r.id, f);
  res.status(201).json(r);
}));
router.put('/courses/:id', requirePerm('settings.business'), h(async (req, res) => {
  const cid = id(req.params.id);
  const f = courseFields(req.body);
  const before = await db.one('SELECT * FROM courses WHERE id=$1', [cid]);
  if (!before) throw notFound('Course');
  await db.query(`UPDATE courses SET name=$2, description=$3, fee=$4, sessions_required=$5, duration_days=$6, active=$7, transmission_mode=$8 WHERE id=$1`,
    [cid, f.name, f.description, f.fee, f.sessions_required, f.duration_days, f.active, f.transmission_mode]);
  await audit.log(req, 'course.updated', 'course', cid, { before, after: f });
  res.json({ ok: true });
}));

// ───────────────────────── Vehicles ─────────────────────────
router.get('/vehicles', requirePerm('sessions.view', 'expenses.record', 'fleet.manage'), h(async (req, res) => {
  res.json(await db.many(
    `SELECT v.*,
            (SELECT count(*) FROM training_sessions t WHERE t.vehicle_id=v.id AND t.status='completed') AS lessons,
            (SELECT COALESCE(sum(amount),0) FROM expenses e WHERE e.vehicle_id=v.id AND e.status='approved') AS spend
       FROM vehicles v ORDER BY status, name`));
}));
function vehicleFields(b) {
  return {
    name: str(b.name, 'Name', { required: true, max: 80 }),
    plate: str(b.plate, 'Plate number', { max: 20 }),
    transmission: oneOf(b.transmission || 'manual', 'Transmission', ['manual', 'automatic']),
    status: oneOf(b.status || 'active', 'Status', ['active', 'maintenance', 'retired']),
    notes: str(b.notes, 'Notes', { max: 300 }),
  };
}
router.post('/vehicles', requirePerm('fleet.manage'), h(async (req, res) => {
  const f = vehicleFields(req.body);
  const r = await db.one(`INSERT INTO vehicles (name, plate, transmission, status, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [f.name, f.plate, f.transmission, f.status, f.notes]);
  await audit.log(req, 'vehicle.created', 'vehicle', r.id, f);
  res.status(201).json(r);
}));
router.put('/vehicles/:id', requirePerm('fleet.manage'), h(async (req, res) => {
  const vid = id(req.params.id);
  const f = vehicleFields(req.body);
  await db.query(`UPDATE vehicles SET name=$2, plate=$3, transmission=$4, status=$5, notes=$6 WHERE id=$1`, [vid, f.name, f.plate, f.transmission, f.status, f.notes]);
  await audit.log(req, 'vehicle.updated', 'vehicle', vid, f);
  res.json({ ok: true });
}));

// ───────────────────────── Lessons ─────────────────────────
const SESSION_SELECT = `
  SELECT t.*, to_char(t.scheduled_at AT TIME ZONE '${db.TZ}', 'YYYY-MM-DD"T"HH24:MI') AS local_time,
         s.full_name AS student_name, sp.student_code, i.full_name AS instructor_name, v.name AS vehicle_name, v.plate
    FROM training_sessions t
    JOIN users s ON s.id = t.student_id
    JOIN student_profiles sp ON sp.user_id = t.student_id
    LEFT JOIN users i ON i.id = t.instructor_id
    LEFT JOIN vehicles v ON v.id = t.vehicle_id`;

router.get('/sessions', h(async (req, res) => {
  const w = [];
  const p = [];
  const add = (sql, v) => { p.push(v); w.push(sql.replaceAll('?', `$${p.length}`)); };
  if (req.user.role === 'student') add('t.student_id = ?', req.user.id);
  else if (req.user.role === 'instructor') add('t.instructor_id = ?', req.user.id);
  else if (!can(req.user, 'sessions.view')) throw forbidden();
  if (req.query.student_id) add('t.student_id = ?', id(req.query.student_id, 'Student'));
  if (req.query.instructor_id) add('t.instructor_id = ?', id(req.query.instructor_id, 'Instructor'));
  if (req.query.status) add('t.status = ?', req.query.status);
  if (req.query.from) add(`(t.scheduled_at AT TIME ZONE '${db.TZ}')::date >= ?`, date(req.query.from, 'From'));
  if (req.query.to) add(`(t.scheduled_at AT TIME ZONE '${db.TZ}')::date <= ?`, date(req.query.to, 'To'));
  if (req.query.unconfirmed === '1') w.push(`t.status='completed' AND t.student_confirmed_at IS NULL`);
  const order = req.query.order === 'desc' ? 'DESC' : 'ASC';
  res.json(await db.many(`${SESSION_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY t.scheduled_at ${order} LIMIT 500`, p));
}));

// ───── Lesson plan (Settings → Lesson plan) ─────
const lessonplan = require('../lessonplan');
const planOf = async () => (await getSettings()).lesson_plan || lessonplan.DEFAULT_PLAN;

/** The student's next lessons in the plan that aren't scheduled or done yet. */
async function nextPlanNos(c, student_id, count, planLen, excludeId = 0) {
  const used = new Set((await c.many(
    `SELECT plan_no FROM training_sessions WHERE student_id=$1 AND plan_no IS NOT NULL AND status IN ('scheduled','completed') AND id <> $2`,
    [student_id, excludeId])).map((r) => r.plan_no));
  const out = [];
  for (let n = 1; n <= planLen && out.length < count; n++) if (!used.has(n)) out.push(n);
  return out;
}
/** Reads a plan_no choice: undefined = leave as is, 'auto' = next in plan, '' = none, or a lesson number. */
function planChoice(v, planLen) {
  if (v === undefined) return undefined;
  if (v === 'auto') return 'auto';
  if (v === '' || v === null || v === 'none') return null;
  return num(v, 'Lesson in the plan', { int: true, min: 1, max: planLen });
}

// The CEO always may edit the plan; admins, receptionists and instructors only when the CEO has switched it on for them.
const PLAN_EDITOR_ROLES = ['admin', 'receptionist', 'instructor'];
const canEditPlan = (u) => !!u && !u.is_test && (u.role === 'ceo' || (!!u.can_edit_plan && PLAN_EDITOR_ROLES.includes(u.role)));

router.get('/lesson-plan', h(async (req, res) => {
  res.json({ plan: await planOf(), modules: lessonplan.MODULES, default_plan: lessonplan.DEFAULT_PLAN, can_edit: canEditPlan(req.user) });
}));

/** Who else may edit the lesson plan (CEO only). */
router.get('/lesson-plan-access', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  res.json(await db.many(`SELECT id, full_name, username, role, can_edit_plan FROM users WHERE role = ANY($1) AND status='active' AND NOT is_test ORDER BY array_position($1, role), full_name`, [PLAN_EDITOR_ROLES]));
}));
router.put('/lesson-plan-access/:id', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  const uid = id(req.params.id);
  const allowed = req.body.allowed === true;
  const u = await db.one(`UPDATE users SET can_edit_plan=$2 WHERE id=$1 AND role = ANY($3) AND status='active' AND NOT is_test RETURNING id`, [uid, allowed, PLAN_EDITOR_ROLES]);
  if (!u) throw notFound('Staff member');
  await audit.log(req, allowed ? 'lesson_plan_access.granted' : 'lesson_plan_access.removed', 'user', uid, {});
  await notify({ user: uid }, allowed
    ? { title: 'You can now edit the lesson plan', body: 'The CEO has allowed you to edit the school\'s lesson plan. Open Lessons → Edit lesson plan.', kind: 'info', link: '#/lesson-plan' }
    : { title: 'Lesson plan permission removed', body: 'The CEO has removed your permission to edit the lesson plan.', kind: 'info' });
  res.json({ ok: true });
}));

router.put('/lesson-plan', h(async (req, res) => {
  if (!canEditPlan(req.user)) throw forbidden('Only the CEO, or staff the CEO has allowed, can change the lesson plan');
  let plan;
  try { plan = req.body.reset === true ? lessonplan.DEFAULT_PLAN : lessonplan.clean(req.body.plan); } catch (e) { throw bad(e.message); }
  await setSetting('lesson_plan', plan, req.user.id);
  await audit.log(req, 'settings.lesson_plan', 'settings', 'lesson_plan', { lessons: plan.length, reset: req.body.reset === true });
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Lesson plan changed', body: `${req.user.full_name} ${req.body.reset === true ? 'reset the lesson plan to the original 26 lessons' : `saved the lesson plan (${plan.length} lessons)`}.`, kind: 'info', link: '#/lesson-plan', by: req.user.id });
  }
  res.json({ plan });
}));

async function conflicts(c, { instructor_id, vehicle_id, local, duration_min }, excludeId = 0) {
  const r = await c.one(
    `SELECT
       (SELECT count(*) FROM training_sessions WHERE instructor_id=$1 AND status='scheduled' AND id<>$5
          AND tstzrange(scheduled_at, scheduled_at + make_interval(mins => duration_min)) &&
              tstzrange($3::timestamp AT TIME ZONE '${db.TZ}', ($3::timestamp AT TIME ZONE '${db.TZ}') + make_interval(mins => $4))) AS ins,
       (SELECT count(*) FROM training_sessions WHERE vehicle_id=$2 AND status='scheduled' AND id<>$5
          AND tstzrange(scheduled_at, scheduled_at + make_interval(mins => duration_min)) &&
              tstzrange($3::timestamp AT TIME ZONE '${db.TZ}', ($3::timestamp AT TIME ZONE '${db.TZ}') + make_interval(mins => $4))) AS veh`,
    [instructor_id || 0, vehicle_id || 0, local, duration_min, excludeId]);
  if (r.ins > 0) throw bad(`Instructor already has a lesson at ${local.replace('T', ' ')}`);
  if (r.veh > 0) throw bad(`That vehicle is already booked at ${local.replace('T', ' ')}`);
}

async function assertInstructor(c, uid) {
  if (!(await c.one(`SELECT 1 FROM users WHERE id=$1 AND role='instructor'`, [uid]))) throw bad('Selected instructor is not an instructor');
}

function addWeeks(local, n) {
  const d = new Date(local + ':00Z');
  d.setUTCDate(d.getUTCDate() + 7 * n);
  return d.toISOString().slice(0, 16);
}

router.post('/sessions', requirePerm('sessions.schedule'), h(async (req, res) => {
  const student_id = id(req.body.student_id, 'Student');
  const local = str(req.body.scheduled_at, 'Date & time', { required: true, max: 16 });
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw bad('Date & time is invalid');
  const duration_min = num(req.body.duration_min || 60, 'Duration', { int: true, min: 15, max: 480 });
  const topic = str(req.body.topic, 'Topic', { max: 150 });
  const vehicle_id = num(req.body.vehicle_id, 'Vehicle', { int: true, min: 1 });
  const repeat = num(req.body.repeat_weeks || 1, 'Repeat', { int: true, min: 1, max: 12 });
  const plan = await planOf();
  const choice = planChoice(req.body.plan_no ?? 'auto', plan.length);
  const created = await db.tx(async (c) => {
    const st = await c.one(`SELECT u.full_name, sp.instructor_id, u.status FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1`, [student_id]);
    if (!st) throw notFound('Student');
    if (st.status !== 'active') throw bad('Student account is suspended');
    const instructor_id = num(req.body.instructor_id, 'Instructor', { int: true, min: 1 }) || st.instructor_id;
    if (!instructor_id) throw bad('Assign an instructor first');
    await assertInstructor(c, instructor_id);
    // Lesson numbers: the chosen one (or the next free one) first, then the next free ones for repeats.
    let nos = [];
    if (choice === 'auto') nos = await nextPlanNos(c, student_id, repeat, plan.length);
    else if (typeof choice === 'number') nos = [choice, ...(await nextPlanNos(c, student_id, repeat, plan.length)).filter((n) => n !== choice)].slice(0, repeat);
    const out = [];
    for (let i = 0; i < repeat; i++) {
      const when = addWeeks(local, i);
      await conflicts(c, { instructor_id, vehicle_id, local: when, duration_min });
      const no = nos[i] || null;
      out.push(await c.one(
        `INSERT INTO training_sessions (student_id, instructor_id, vehicle_id, scheduled_at, duration_min, topic, created_by, plan_no, plan_title)
         VALUES ($1,$2,$3,$4::timestamp AT TIME ZONE '${db.TZ}',$5,$6,$7,$8,$9) RETURNING id, plan_no`,
        [student_id, instructor_id, vehicle_id, when, duration_min, topic, req.user.id, no, no ? plan[no - 1].title : null]));
    }
    await audit.log(req, 'session.scheduled', 'session', out[0].id, { student_id, instructor_id, at: local, count: repeat }, c);
    const when = local.replace('T', ' at ');
    await notify({ user: student_id }, { title: 'Lesson scheduled', body: `${repeat > 1 ? repeat + ' weekly lessons starting ' : 'Lesson on '}${when}.`, kind: 'session', link: '#/sessions' }, c);
    await notify({ user: instructor_id }, { title: 'Lesson scheduled', body: `${st.full_name}: ${when}${repeat > 1 ? ` (+${repeat - 1} weekly)` : ''}.`, kind: 'session', link: '#/sessions' }, c);
    return out;
  });
  res.status(201).json({ created: created.length, lessons: created.map((r) => r.plan_no).filter(Boolean) });
}));

router.put('/sessions/:id', requirePerm('sessions.schedule'), h(async (req, res) => {
  const sid = id(req.params.id);
  const local = str(req.body.scheduled_at, 'Date & time', { required: true, max: 16 });
  const duration_min = num(req.body.duration_min || 60, 'Duration', { int: true, min: 15, max: 480 });
  const plan = await planOf();
  const choice = planChoice(req.body.plan_no, plan.length);
  await db.tx(async (c) => {
    const t = await c.one(`SELECT * FROM training_sessions WHERE id=$1 FOR UPDATE`, [sid]);
    if (!t || t.status !== 'scheduled') throw bad('Only scheduled lessons can be changed');
    if (choice !== undefined) {
      const no = choice === 'auto' ? (await nextPlanNos(c, t.student_id, 1, plan.length, sid))[0] || null : choice;
      await c.query(`UPDATE training_sessions SET plan_no=$2, plan_title=$3 WHERE id=$1`, [sid, no, no ? plan[no - 1].title : null]);
    }
    const instructor_id = num(req.body.instructor_id, 'Instructor', { int: true, min: 1 }) || t.instructor_id;
    if (instructor_id !== t.instructor_id) await assertInstructor(c, instructor_id);
    const vehicle_id = num(req.body.vehicle_id, 'Vehicle', { int: true, min: 1 });
    await conflicts(c, { instructor_id, vehicle_id, local, duration_min }, sid);
    await c.query(`UPDATE training_sessions SET scheduled_at=$2::timestamp AT TIME ZONE '${db.TZ}', duration_min=$3, instructor_id=$4, vehicle_id=$5, topic=$6 WHERE id=$1`,
      [sid, local, duration_min, instructor_id, vehicle_id, str(req.body.topic, 'Topic', { max: 150 })]);
    await audit.log(req, 'session.rescheduled', 'session', sid, { to: local }, c);
    await notify({ user: t.student_id }, { title: 'Lesson rescheduled', body: `Your lesson is now on ${local.replace('T', ' at ')}.`, kind: 'session', link: '#/sessions' }, c);
  });
  res.json({ ok: true });
}));

router.post('/sessions/:id/cancel', requirePerm('sessions.schedule'), h(async (req, res) => {
  const sid = id(req.params.id);
  const reason = str(req.body.reason, 'Reason', { required: true, max: 200 });
  const t = await db.one(`UPDATE training_sessions SET status='cancelled', instructor_notes=COALESCE(instructor_notes,'') || $2 WHERE id=$1 AND status='scheduled' RETURNING *`,
    [sid, `[Cancelled: ${reason}]`]);
  if (!t) throw bad('Only scheduled lessons can be cancelled');
  await audit.log(req, 'session.cancelled', 'session', sid, { reason });
  await notify({ user: t.student_id }, { title: 'Lesson cancelled', body: reason, kind: 'session', link: '#/sessions' });
  res.json({ ok: true });
}));

/** Instructor marks a lesson done. It only counts once the student confirms it too. */
router.post('/sessions/:id/complete', h(async (req, res) => {
  const sid = id(req.params.id);
  const notes = str(req.body.notes, 'Lesson notes', { required: true, min: 5, max: 1000 });
  const skill_rating = num(req.body.skill_rating, 'Skill rating', { required: true, int: true, min: 1, max: 5 });
  const plan = await planOf();
  const choice = planChoice(req.body.plan_no, plan.length);
  await db.tx(async (c) => {
    const t = await c.one(`SELECT * FROM training_sessions WHERE id=$1 FOR UPDATE`, [sid]);
    if (!t) throw notFound('Lesson');
    const mine = req.user.role === 'instructor' && t.instructor_id === req.user.id;
    if (!mine && !['ceo', 'admin'].includes(req.user.role)) throw forbidden('Only the assigned instructor can complete this lesson');
    if (!['scheduled', 'missed'].includes(t.status)) throw bad(`Lesson is already ${t.status}`);
    if (new Date(t.scheduled_at) > new Date(Date.now() + 15 * 60_000)) throw bad('You can only complete a lesson after it has started');
    await c.query(`UPDATE training_sessions SET status='completed', completed_at=now(), instructor_notes=$2, skill_rating=$3 WHERE id=$1`, [sid, notes, skill_rating]);
    // The instructor says which lesson of the plan was actually taught.
    if (typeof choice === 'number' || choice === null) await c.query(`UPDATE training_sessions SET plan_no=$2, plan_title=$3 WHERE id=$1`, [sid, choice, choice ? plan[choice - 1].title : null]);
    await audit.log(req, 'session.completed', 'session', sid, { student_id: t.student_id, skill_rating }, c);
    await notify({ user: t.student_id }, { title: 'Confirm your lesson', body: 'Your instructor marked today\'s lesson as complete. Please confirm it took place so it counts toward your progress.', kind: 'session', link: '#/sessions' }, c);
  });
  res.json({ ok: true });
}));

router.post('/sessions/:id/confirm', h(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const sid = id(req.params.id);
  const happened = req.body.happened !== false;
  const rating = num(req.body.rating, 'Rating', { int: true, min: 1, max: 5 });
  const feedback = str(req.body.feedback, 'Feedback', { max: 500 });
  await db.tx(async (c) => {
    const t = await c.one(`SELECT * FROM training_sessions WHERE id=$1 AND student_id=$2 FOR UPDATE`, [sid, req.user.id]);
    if (!t) throw notFound('Lesson');
    if (t.status !== 'completed' || t.student_confirmed_at || t.disputed) throw bad('This lesson is not waiting for your confirmation');
    if (happened) {
      await c.query(`UPDATE training_sessions SET student_confirmed_at=now(), student_rating=$2, student_feedback=$3 WHERE id=$1`, [sid, rating, feedback]);
      await audit.log(req, 'session.confirmed_by_student', 'session', sid, { rating }, c);
      const p = await c.one(
        `SELECT c.sessions_required, (SELECT count(*) FROM training_sessions WHERE student_id=$1 AND status='completed' AND student_confirmed_at IS NOT NULL) AS done
           FROM student_profiles sp JOIN courses c ON c.id=sp.course_id WHERE sp.user_id=$1`, [req.user.id]);
      if (p && p.done >= p.sessions_required) {
        await c.query(`UPDATE student_profiles SET training_status='completed', completed_at=now() WHERE user_id=$1 AND training_status IN ('enrolled','in_training')`, [req.user.id]);
        await notify({ user: req.user.id }, { title: 'Training complete', body: 'You have completed all required lessons. Pass the final CBT exam to qualify for your certificate.', kind: 'info', link: '#/cbt' }, c);
        await notify({ roles: ['admin', 'ceo'] }, { title: 'Student finished lessons', body: `${req.user.full_name} has completed all required lessons.`, kind: 'info', link: `#/students/${req.user.id}` }, c);
      }
    } else {
      await c.query(`UPDATE training_sessions SET disputed=true, student_feedback=$2 WHERE id=$1`, [sid, feedback || 'Student says this lesson did not take place']);
      await audit.log(req, 'session.disputed', 'session', sid, { feedback }, c);
      await notify({ role: 'ceo' }, { title: 'Lesson disputed', body: `${req.user.full_name} says a lesson marked complete by the instructor did not take place.`, kind: 'alert', link: '#/oversight' }, c);
    }
  });
  if (happened) await require('../certs').autoIssue(req.user.id);
  res.json({ ok: true });
}));

module.exports = { router };
