const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const audit = require('../audit');
const { requirePerm, can, MANAGEABLE, ROLE_LABEL } = require('../auth');
const { notify, studentSummaries, progressOf, eligibility, getSettings } = require('../services');
const { h, str, num, date, id, oneOf, bad, forbidden, notFound, tempPassword, ipOf, phone: phoneOk, email: emailOk } = require('../util');
const { licenceFields, fullNameOf } = require('../licence');

// ───────────────────────── Students ─────────────────────────
const TRAINING = ['enrolled', 'in_training', 'completed', 'certified', 'withdrawn'];

function decorate(s) {
  return { ...s, progress: progressOf(s), ...eligibility(s) };
}

async function assertStudentAccess(user, studentId) {
  if (user.role === 'student') {
    if (user.id !== studentId) throw forbidden();
    return;
  }
  if (user.role === 'instructor') {
    const ok = await db.one('SELECT 1 FROM student_profiles WHERE user_id = $1 AND instructor_id = $2', [studentId, user.id]);
    if (!ok) throw forbidden('This student is not assigned to you');
    return;
  }
  if (!can(user, 'students.view')) throw forbidden();
}

router.get('/students', requirePerm('students.view'), h(async (req, res) => {
  const where = [];
  const params = [];
  if (req.user.role === 'instructor') { params.push(req.user.id); where.push(`sp.instructor_id = $${params.length}`); }
  if (req.query.status) { params.push(req.query.status); where.push(`sp.training_status = $${params.length}`); }
  if (req.query.q) {
    params.push(`%${String(req.query.q).toLowerCase()}%`);
    where.push(`(lower(u.full_name) LIKE $${params.length} OR lower(sp.student_code) LIKE $${params.length} OR u.phone LIKE $${params.length})`);
  }
  const rows = await studentSummaries(where.join(' AND ') || 'TRUE', params);
  res.json(rows.map(decorate));
}));

async function studentDetail(sid) {
  const [s] = await studentSummaries('u.id = $1', [sid]);
  if (!s) throw notFound('Student');
  const [charges, payments, sessions, attempts] = await Promise.all([
    db.many(`SELECT c.*, u.full_name AS created_by_name FROM charges c LEFT JOIN users u ON u.id = c.created_by
              WHERE student_id = $1 ORDER BY created_at`, [sid]),
    db.many(`SELECT p.id, p.receipt_no, p.amount, p.method, p.paid_on, p.status, p.bank_reference, p.purpose, p.flags,
                    p.created_at, p.confirmed_at, p.reject_reason, p.proof_id, cu.full_name AS confirmed_by_name
               FROM payments p LEFT JOIN users cu ON cu.id = p.confirmed_by
              WHERE student_id = $1 ORDER BY created_at DESC`, [sid]),
    db.many(`SELECT t.*, i.full_name AS instructor_name, v.name AS vehicle_name
               FROM training_sessions t LEFT JOIN users i ON i.id = t.instructor_id LEFT JOIN vehicles v ON v.id = t.vehicle_id
              WHERE student_id = $1 ORDER BY scheduled_at DESC`, [sid]),
    db.many(`SELECT a.id, a.exam_id, e.title, a.started_at, a.submitted_at, a.score, a.total, a.percent, a.passed
               FROM cbt_attempts a JOIN cbt_exams e ON e.id = a.exam_id
              WHERE student_id = $1 ORDER BY started_at DESC`, [sid]),
  ]);
  return { student: decorate(s), charges, payments, sessions, attempts };
}

router.get('/students/me', h(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const d = await studentDetail(req.user.id);
  const prices = (await getSettings()).price_list || [];
  d.license_fee = Number(prices.find((p) => p.kind === 'license')?.amount || 0);
  res.json(d);
}));

// ───── Enrolment on the FRSC DSSP portal (CEO and admins only) ─────
const dssp = require('../dssp');
const DSSP_NOTE = "DSSP (Driver's Skill Standardisation Programme) is FRSC's official record of your driving-school training. "
  + "Being enrolled means your lessons count officially, and it's required before you can get your driver's licence.";

/** Before enrolling: what's missing, and what DSSP offers (courses, licence types). Signs in to DSSP live. */
router.get('/students/:id/dssp', requirePerm('dssp.enrol'), h(async (req, res) => {
  const sid = id(req.params.id);
  const d = await studentDetail(sid);
  const st = d.student;
  const local = dssp.buildFields(st, { course_id: 'x', licence_type_id: 'x' }).missing;
  if (st.dssp_status === 'enrolled') return res.json({ status: 'enrolled', trainee_id: st.dssp_trainee_id, missing: [] });
  try {
    const live = await dssp.prepare(st);
    res.json({ status: st.dssp_status, missing: local, ...live, license_class: st.license_class });
  } catch (e) {
    if (e instanceof dssp.DsspError) return res.status(502).json({ error: e.message });
    throw e;
  }
}));

router.post('/students/:id/dssp/enrol', requirePerm('dssp.enrol'), h(async (req, res) => {
  const sid = id(req.params.id);
  const choices = {
    course_id: str(req.body.course_id, 'DSSP course', { required: true, max: 10 }),
    licence_type_id: str(req.body.licence_type_id, 'Licence type', { required: true, max: 10 }),
    nin: str(req.body.nin, 'NIN', { max: 11 }), tin: str(req.body.tin, 'TIN', { max: 20 }),
  };
  if (choices.nin && !/^\d{11}$/.test(choices.nin)) throw bad('NIN must be 11 digits');
  // One enrolment at a time per student: a double tap or a second admin can never enrol twice.
  const claim = await db.one(
    `UPDATE student_profiles SET dssp_status='enrolling', dssp_attempt_at=now(), dssp_error=NULL
      WHERE user_id=$1 AND (dssp_status IS NULL OR dssp_status='failed' OR (dssp_status='enrolling' AND dssp_attempt_at < now() - interval '3 minutes'))
      RETURNING user_id`, [sid]);
  if (!claim) {
    const cur = await db.one('SELECT dssp_status FROM student_profiles WHERE user_id=$1', [sid]);
    if (!cur) throw notFound('Student');
    throw bad(cur.dssp_status === 'enrolled' ? 'This student is already enrolled on DSSP' : 'An enrolment for this student is already in progress. Wait a minute and refresh.');
  }
  const st = (await studentDetail(sid)).student;
  try {
    const r = await dssp.enrol(st, choices);
    const lt = req.body.licence_type_label ? str(req.body.licence_type_label, 'Licence type', { max: 5 }) : null;
    await db.tx(async (c) => {
      await c.query(`UPDATE student_profiles SET dssp_status='enrolled', dssp_trainee_id=$2, dssp_enrolled_at=now(), dssp_enrolled_by=$3,
                       dssp_ref=COALESCE(NULLIF(dssp_ref,''), $2), license_class=COALESCE(NULLIF(license_class,''), $4) WHERE user_id=$1`,
        [sid, r.trainee_id, req.user.id, lt]);
      await audit.log(req, 'student.dssp_enrolled', 'student', sid, { trainee_id: r.trainee_id, already_on_portal: r.already, course_id: choices.course_id }, c);
      await notify({ user: sid }, { title: "You're enrolled on DSSP", body: DSSP_NOTE, kind: 'dssp', link: '#/' }, c);
    });
    res.json({ ok: true, trainee_id: r.trainee_id, already: r.already });
  } catch (e) {
    const msg = e instanceof dssp.DsspError ? e.message : 'Something went wrong while enrolling on DSSP.';
    await db.query(`UPDATE student_profiles SET dssp_status='failed', dssp_error=$2 WHERE user_id=$1`, [sid, [msg, ...(e.details || [])].join(' · ').slice(0, 1000)]);
    await audit.log(req, 'student.dssp_failed', 'student', sid, { error: msg, details: e.details || null });
    if (!(e instanceof dssp.DsspError)) console.error('[dssp] enrol failed', e);
    res.status(e instanceof dssp.DsspError ? 422 : 500).json({ error: msg, details: e.details || [] });
  }
}));

/** The student uploads their passport photograph after registration (needed for the licence). */
router.post('/students/me/passport', h(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const upId = id(req.body.upload_id, 'Photo');
  const up = await db.one(`SELECT id FROM uploads WHERE id=$1 AND owner_id=$2 AND mime LIKE 'image/%'`, [upId, req.user.id]);
  if (!up) throw bad('Upload a JPG, PNG or WEBP photo');
  await db.query('UPDATE student_profiles SET passport_upload_id=$2 WHERE user_id=$1', [req.user.id, upId]);
  await audit.log(req, 'student.passport', 'student', req.user.id, { upload_id: upId });
  res.json({ ok: true });
}));

router.get('/students/:id', h(async (req, res) => {
  const sid = id(req.params.id);
  await assertStudentAccess(req.user, sid);
  res.json(await studentDetail(sid));
}));

/** licenceRequired: new registrations must include every licence detail (surname, blood group, state of origin…). */
function studentFields(b, { licenceRequired = false } = {}) {
  // Callers that send one full name (older app versions, imports) get it split into first / middle / surname.
  if (!b.surname && !b.first_name && b.full_name) {
    const p = String(b.full_name).trim().split(/\s+/);
    if (p.length > 1) b = { ...b, first_name: p[0], middle_name: p.slice(1, -1).join(' ') || null, surname: p[p.length - 1] };
  }
  const licence = licenceFields(b, { required: licenceRequired });
  return {
    licence,
    full_name: str(licence?.first_name && licence?.surname ? fullNameOf(licence) : b.full_name, 'Full name', { required: true, max: 120, min: 3 }),
    certificate_name: str(b.certificate_name, 'Name on certificate', { max: 120 }),
    phone: phoneOk(b.phone, 'Phone'),
    email: emailOk(b.email, 'Email'),
    gender: oneOf(b.gender, 'Gender', ['male', 'female']),
    dob: date(b.dob, 'Date of birth'),
    address: str(b.address, 'Address', { max: 300 }),
    next_of_kin: str(b.next_of_kin, 'Next of kin', { max: 120 }),
    next_of_kin_phone: phoneOk(b.next_of_kin_phone, 'Next of kin phone'),
    license_class: str(b.license_class, 'Licence class', { max: 20 }),
    dssp_ref: str(b.dssp_ref, 'DSSP / FRSC reference', { max: 60 }),
    instructor_id: num(b.instructor_id, 'Instructor', { int: true, min: 1 }),
    course_id: num(b.course_id, 'Course', { int: true, min: 1 }),
    start_date: date(b.start_date, 'Start date'),
    transmission: oneOf(b.transmission, 'Transmission', ['manual', 'automatic', 'both']),
    notes: str(b.notes, 'Notes', { max: 1000 }),
  };
}

async function checkInstructor(c, iid) {
  if (!iid) return;
  const i = await c.one(`SELECT 1 FROM users WHERE id = $1 AND role = 'instructor' AND status = 'active'`, [iid]);
  if (!i) throw bad('Selected instructor is not an active instructor');
}

/** A course with transmission_mode 'both' covers both; otherwise the student must pick automatic or manual. */
function transmissionFor(course, chosen) {
  if (course.transmission_mode === 'both') return 'both';
  if (!['manual', 'automatic'].includes(chosen)) throw bad(`Choose automatic or manual transmission for ${course.name}`);
  return chosen;
}

/**
 * Creates the student account, profile and course charge inside transaction c.
 * Used by the office ("Register student") and by approving an online self-registration.
 */
async function createStudent(c, req, f, { hash, username } = {}) {
  if (!f.course_id) throw bad('Course is required');
  const course = await c.one('SELECT * FROM courses WHERE id = $1 AND active', [f.course_id]);
  if (!course) throw bad('Course not found or inactive');
  const transmission = transmissionFor(course, f.transmission);
  await checkInstructor(c, f.instructor_id);
  const seq = (await c.one(`SELECT nextval('student_code_seq') AS n`)).n;
  const year = new Date().getFullYear().toString().slice(2);
  const code = `MDS${year}-${String(seq).padStart(4, '0')}`;
  const login = username || code;
  if (username && await c.one('SELECT 1 FROM users WHERE lower(username) = lower($1)', [username])) throw bad(`The username "${username}" is already taken`);
  const u = await c.one(
    `INSERT INTO users (username, password_hash, role, full_name, phone, email, created_by, must_change_password)
     VALUES ($1,$2,'student',$3,$4,$5,$6,$7) RETURNING id`,
    [login, hash, f.full_name, f.phone, f.email, req.user.id, !username]); // a self-registered student chose their own password
  const start = f.start_date || new Date().toISOString().slice(0, 10);
  await c.query(
    `INSERT INTO student_profiles (user_id, student_code, certificate_name, gender, dob, address, next_of_kin,
       next_of_kin_phone, license_class, dssp_ref, course_id, instructor_id, start_date, expected_end_date, notes, transmission, licence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::date,$13::date + $14::int,$15,$16,$17)`,
    [u.id, code, f.certificate_name || f.full_name, f.gender, f.dob, f.address, f.next_of_kin, f.next_of_kin_phone,
     f.license_class, f.dssp_ref, f.course_id, f.instructor_id, start, course.duration_days, f.notes, transmission, f.licence]);
  await c.query(
    `INSERT INTO charges (student_id, kind, description, amount, created_by, approved_by)
     VALUES ($1,'course',$2,$3,$4,$4)`, [u.id, `${course.name} — course fee`, course.fee, req.user.id]);
  await audit.log(req, 'student.created', 'student', u.id, { code, full_name: f.full_name, course: course.name, fee: course.fee, transmission }, c);
  if (username) {
    // Self-registered: the student sees this as a pop-up the moment they sign in.
    await notify({ user: u.id }, { title: 'Your registration is approved', body: `Welcome to Marvel Driving School! You're enrolled on ${course.name}. Use ${code} as the narration when you pay.`, kind: 'approved', link: '#/' }, c);
  } else {
    await notify({ user: u.id }, { title: 'Welcome to Marvel Driving School', body: `Your student ID is ${code}. Track your lessons, payments and exams here.`, kind: 'info', link: '#/' }, c);
  }
  if (f.instructor_id) await notify({ user: f.instructor_id }, { title: 'New student assigned', body: `${f.full_name} (${code}) has been assigned to you.`, kind: 'info', link: `#/students/${u.id}` }, c);
  return { id: u.id, username: login, student_code: code };
}

router.post('/students', requirePerm('students.manage'), h(async (req, res) => {
  const f = studentFields(req.body, { licenceRequired: true });
  if (!f.course_id) throw bad('Course is required');
  const pw = tempPassword();
  const hash = await bcrypt.hash(pw, 11);
  const out = await db.tx((c) => createStudent(c, req, f, { hash }));
  res.status(201).json({ ...out, temp_password: pw });
}));

router.put('/students/:id', requirePerm('students.manage'), h(async (req, res) => {
  const sid = id(req.params.id);
  const f = studentFields(req.body);
  const result = await db.tx(async (c) => {
    const before = await c.one(`SELECT u.full_name, u.phone, u.email, sp.* FROM users u JOIN student_profiles sp ON sp.user_id = u.id WHERE u.id = $1 FOR UPDATE`, [sid]);
    if (!before) throw notFound('Student');
    await checkInstructor(c, f.instructor_id);
    const courseChanged = f.course_id && f.course_id !== before.course_id;
    if (courseChanged && !['ceo', 'admin'].includes(req.user.role)) throw forbidden('Only an admin or the CEO can change a student\'s course');
    const newCourse = await c.one('SELECT * FROM courses WHERE id = $1', [f.course_id || before.course_id]);
    // Older records may have no transmission yet; editing them never fails because of it.
    const transmission = newCourse?.transmission_mode === 'both' ? 'both'
      : ['manual', 'automatic'].includes(f.transmission) ? f.transmission : (before.transmission === 'both' ? null : before.transmission);
    await c.query('UPDATE student_profiles SET transmission=$2, licence=COALESCE($3, licence) WHERE user_id=$1', [sid, transmission, f.licence]);
    await c.query('UPDATE users SET full_name=$2, phone=$3, email=$4 WHERE id=$1', [sid, f.full_name, f.phone, f.email]);
    await c.query(
      `UPDATE student_profiles SET certificate_name=$2, gender=$3, dob=$4, address=$5, next_of_kin=$6, next_of_kin_phone=$7,
         license_class=$8, dssp_ref=$9, instructor_id=$10, notes=$11, start_date=COALESCE($12::date, start_date)
       WHERE user_id=$1`,
      [sid, f.certificate_name || f.full_name, f.gender, f.dob, f.address, f.next_of_kin, f.next_of_kin_phone,
       f.license_class, f.dssp_ref, f.instructor_id, f.notes, f.start_date]);
    // A certificate still waiting for approval always shows the student's current registered name.
    await c.query(`UPDATE certificates SET name_on_certificate=$2 WHERE student_id=$1 AND status='pending'`, [sid, f.certificate_name || f.full_name]);
    if (courseChanged) {
      const course = await c.one('SELECT * FROM courses WHERE id = $1', [f.course_id]);
      if (!course) throw bad('Course not found');
      await c.query(`UPDATE charges SET status='void', void_reason='Course changed' WHERE student_id=$1 AND kind='course' AND status='active'`, [sid]);
      await c.query(`INSERT INTO charges (student_id, kind, description, amount, created_by, approved_by) VALUES ($1,'course',$2,$3,$4,$4)`,
        [sid, `${course.name} — course fee`, course.fee, req.user.id]);
      await c.query(`UPDATE student_profiles SET course_id=$2, expected_end_date = start_date + $3::int WHERE user_id=$1`, [sid, course.id, course.duration_days]);
    } else if (f.start_date && f.start_date !== before.start_date) {
      await c.query(`UPDATE student_profiles sp SET expected_end_date = sp.start_date + c.duration_days FROM courses c WHERE c.id = sp.course_id AND sp.user_id=$1`, [sid]);
    }
    const changed = {};
    for (const k of Object.keys(f)) if (f[k] !== undefined && String(f[k] ?? '') !== String(before[k] ?? '')) changed[k] = { from: before[k], to: f[k] };
    await audit.log(req, 'student.updated', 'student', sid, changed, c);
    if (f.instructor_id && f.instructor_id !== before.instructor_id) {
      await notify({ user: f.instructor_id }, { title: 'New student assigned', body: `${f.full_name} has been assigned to you.`, link: `#/students/${sid}` }, c);
    }
    if (courseChanged) await notify({ role: 'ceo' }, { title: 'Course changed', body: `${req.user.full_name} changed ${f.full_name}'s course. Fees were re-billed.`, kind: 'alert', link: `#/students/${sid}`, by: req.user.id }, c);
    return { ok: true };
  });
  res.json(result);
}));

router.post('/students/:id/status', requirePerm('students.manage'), h(async (req, res) => {
  const sid = id(req.params.id);
  const training_status = oneOf(req.body.training_status, 'Training status', TRAINING);
  const account = oneOf(req.body.account, 'Account status', ['active', 'suspended']);
  if (training_status === 'certified') throw bad('Students become certified when their certificate is approved');
  await db.tx(async (c) => {
    if (training_status) {
      await c.query(`UPDATE student_profiles SET training_status = $2,
                       completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END WHERE user_id = $1`, [sid, training_status]);
    }
    if (account) await c.query(`UPDATE users SET status = $2, token_version = token_version + 1 WHERE id = $1 AND role = 'student'`, [sid, account]);
    await audit.log(req, 'student.status_changed', 'student', sid, { training_status, account }, c);
  });
  if (training_status === 'completed') await require('../certs').autoIssue(sid);
  res.json({ ok: true });
}));

router.post('/students/:id/reset-password', requirePerm('students.manage'), h(async (req, res) => {
  const sid = id(req.params.id);
  const pw = tempPassword();
  const r = await db.one(
    `UPDATE users SET password_hash=$2, must_change_password=true, token_version=token_version+1, failed_logins=0, locked_until=NULL
      WHERE id=$1 AND role='student' RETURNING username`, [sid, await bcrypt.hash(pw, 11)]);
  if (!r) throw notFound('Student');
  await audit.log(req, 'student.password_reset', 'student', sid);
  res.json({ username: r.username, temp_password: pw });
}));

// ───────────────────────── Staff ─────────────────────────
router.get('/staff', requirePerm('staff.view', 'students.manage', 'sessions.schedule'), h(async (req, res) => {
  const full = can(req.user, 'staff.view');
  const rows = await db.many(
    `SELECT u.id, u.username, u.role, u.full_name, u.phone, u.email, u.status, u.last_login_at, u.last_seen_at, u.created_at,
            a.clock_in, a.clock_out, CASE WHEN u.avatar_upload_id IS NOT NULL THEN 'up:' || u.avatar_upload_id ELSE u.avatar_preset END AS avatar,
            (SELECT count(*) FROM student_profiles sp WHERE sp.instructor_id = u.id AND sp.training_status IN ('enrolled','in_training')) AS active_students
       FROM users u
       LEFT JOIN staff_attendance a ON a.user_id = u.id AND a.day = (now() AT TIME ZONE $1)::date
      WHERE u.role <> 'student' AND u.status <> 'deleted' ${req.user.role === 'developer' ? '' : "AND u.role <> 'developer'"}
      ORDER BY array_position(ARRAY['developer','ceo','admin','receptionist','instructor'], u.role), u.full_name`, [db.TZ]);
  res.json(full ? rows : rows.filter((r) => r.role === 'instructor' && r.status === 'active')
    .map(({ id, full_name, role, active_students }) => ({ id, full_name, role, active_students })));
}));

function assertCanManage(actor, role) {
  if (!(MANAGEABLE[actor.role] || []).includes(role)) throw forbidden(`You cannot manage ${ROLE_LABEL[role] || role} accounts`);
}

router.post('/staff', requirePerm('staff.manage'), h(async (req, res) => {
  const role = oneOf(req.body.role, 'Role', ['developer', 'ceo', 'admin', 'receptionist', 'instructor'], { required: true });
  assertCanManage(req.user, role);
  const full_name = str(req.body.full_name, 'Full name', { required: true, min: 3, max: 120 });
  const username = str(req.body.username, 'Username', { required: true, min: 3, max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(username)) throw bad('Username may only contain letters, numbers, dot, dash and underscore');
  const phone = phoneOk(req.body.phone, 'Phone');
  const email = emailOk(req.body.email, 'Email');
  const exists = await db.one('SELECT 1 FROM users WHERE lower(username) = $1', [username]);
  if (exists) throw bad('That username is taken');
  const pw = tempPassword();
  const u = await db.one(
    `INSERT INTO users (username, password_hash, role, full_name, phone, email, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [username, await bcrypt.hash(pw, 11), role, full_name, phone, email, req.user.id]);
  await audit.log(req, 'staff.created', 'user', u.id, { username, role, full_name });
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'New staff account', body: `${req.user.full_name} created a ${ROLE_LABEL[role]} account for ${full_name}.`, kind: 'alert', link: '#/staff', by: req.user.id });
  }
  res.status(201).json({ id: u.id, username, temp_password: pw });
}));

router.put('/staff/:id', requirePerm('staff.manage'), h(async (req, res) => {
  const uid = id(req.params.id);
  const target = await db.one(`SELECT * FROM users WHERE id = $1 AND role <> 'student'`, [uid]);
  if (!target) throw notFound('Staff member');
  assertCanManage(req.user, target.role);
  const role = oneOf(req.body.role, 'Role', ['developer', 'ceo', 'admin', 'receptionist', 'instructor']) || target.role;
  assertCanManage(req.user, role);
  if (uid === req.user.id && role !== target.role) throw bad('You cannot change your own role');
  const full_name = str(req.body.full_name, 'Full name', { required: true, min: 3, max: 120 });
  const phone = phoneOk(req.body.phone, 'Phone');
  const email = emailOk(req.body.email, 'Email');
  await db.query(`UPDATE users SET full_name=$2, phone=$3, email=$4, role=$5,
                    token_version = token_version + CASE WHEN role <> $5 THEN 1 ELSE 0 END WHERE id=$1`,
    [uid, full_name, phone, email, role]);
  await audit.log(req, 'staff.updated', 'user', uid, { role: role !== target.role ? { from: target.role, to: role } : undefined, full_name });
  if (role !== target.role && req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Staff role changed', body: `${req.user.full_name} changed ${full_name}'s role from ${ROLE_LABEL[target.role]} to ${ROLE_LABEL[role]}.`, kind: 'alert', link: '#/staff', by: req.user.id });
  }
  res.json({ ok: true });
}));

router.post('/staff/:id/:action', requirePerm('staff.manage'), h(async (req, res) => {
  const uid = id(req.params.id);
  oneOf(req.params.action, 'Action', ['suspend', 'activate', 'reset-password', 'force-logout'], { required: true });
  const target = await db.one(`SELECT * FROM users WHERE id = $1 AND role <> 'student'`, [uid]);
  if (!target) throw notFound('Staff member');
  assertCanManage(req.user, target.role);
  if (uid === req.user.id) throw bad('Use your profile page to manage your own account');
  const a = req.params.action;
  let out = { ok: true };
  if (a === 'suspend') await db.query(`UPDATE users SET status='suspended', token_version=token_version+1 WHERE id=$1`, [uid]);
  if (a === 'activate') await db.query(`UPDATE users SET status='active', failed_logins=0, locked_until=NULL WHERE id=$1`, [uid]);
  if (a === 'force-logout') await db.query(`UPDATE users SET token_version=token_version+1 WHERE id=$1`, [uid]);
  if (a === 'reset-password') {
    const pw = tempPassword();
    await db.query(`UPDATE users SET password_hash=$2, must_change_password=true, token_version=token_version+1, failed_logins=0, locked_until=NULL WHERE id=$1`,
      [uid, await bcrypt.hash(pw, 11)]);
    out = { username: target.username, temp_password: pw };
  }
  await audit.log(req, `staff.${a.replace('-', '_')}`, 'user', uid, { username: target.username, role: target.role });
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Staff account action', body: `${req.user.full_name} performed "${a}" on ${target.full_name} (${ROLE_LABEL[target.role]}).`, kind: 'alert', link: '#/staff', by: req.user.id });
  }
  res.json(out);
}));

router.get('/staff/:id/activity', requirePerm('staff.view'), h(async (req, res) => {
  const uid = id(req.params.id);
  const [user, actions, logins, attendance] = await Promise.all([
    db.one(`SELECT id, username, role, full_name, phone, email, status, last_login_at, last_seen_at, CASE WHEN avatar_upload_id IS NOT NULL THEN 'up:' || avatar_upload_id ELSE avatar_preset END AS avatar FROM users WHERE id=$1`, [uid]),
    db.many('SELECT id, at, action, entity, entity_id, details, ip FROM audit_log WHERE actor_id=$1 ORDER BY id DESC LIMIT 100', [uid]),
    db.many('SELECT at, success, reason, ip, user_agent FROM login_events WHERE user_id=$1 ORDER BY id DESC LIMIT 30', [uid]),
    db.many('SELECT day, clock_in, clock_out, ip_in FROM staff_attendance WHERE user_id=$1 ORDER BY day DESC LIMIT 31', [uid]),
  ]);
  if (!user) throw notFound('User');
  res.json({ user, actions, logins, attendance });
}));

// ───────────────────────── Attendance ─────────────────────────
router.get('/attendance/me', h(async (req, res) => {
  res.json(await db.one(`SELECT * FROM staff_attendance WHERE user_id=$1 AND day=(now() AT TIME ZONE $2)::date`, [req.user.id, db.TZ]));
}));
router.post('/attendance/clock-in', requirePerm('attendance.clock'), h(async (req, res) => {
  const r = await db.one(
    `INSERT INTO staff_attendance (user_id, day, ip_in) VALUES ($1, (now() AT TIME ZONE $2)::date, $3)
     ON CONFLICT (user_id, day) DO NOTHING RETURNING *`, [req.user.id, db.TZ, ipOf(req)]);
  if (!r) throw bad('You have already clocked in today');
  await audit.log(req, 'attendance.clock_in', 'user', req.user.id);
  res.json(r);
}));
router.post('/attendance/clock-out', requirePerm('attendance.clock'), h(async (req, res) => {
  const r = await db.one(
    `UPDATE staff_attendance SET clock_out=now(), ip_out=$3 WHERE user_id=$1 AND day=(now() AT TIME ZONE $2)::date AND clock_out IS NULL RETURNING *`,
    [req.user.id, db.TZ, ipOf(req)]);
  if (!r) throw bad('You are not clocked in');
  await audit.log(req, 'attendance.clock_out', 'user', req.user.id);
  res.json(r);
}));
router.get('/attendance', requirePerm('attendance.view'), h(async (req, res) => {
  const from = date(req.query.from, 'From') || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const to = date(req.query.to, 'To') || new Date().toISOString().slice(0, 10);
  res.json(await db.many(
    `SELECT a.*, u.full_name, u.role, round(extract(epoch FROM (COALESCE(a.clock_out, now()) - a.clock_in))/3600, 1)::float AS hours
       FROM staff_attendance a JOIN users u ON u.id = a.user_id
      WHERE a.day BETWEEN $1 AND $2 ORDER BY a.day DESC, u.full_name`, [from, to]));
}));

module.exports = { router, assertStudentAccess, studentDetail, studentFields, createStudent };
