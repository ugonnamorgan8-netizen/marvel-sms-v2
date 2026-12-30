import { html, raw, icon, get, post, put, qs, naira, dateF, dateShort, timeF, ago, badge, flags, table, field, modal, acts, forms, toast, progressBar, empty, initials, cap, todayISO, askReason, showCredentials, confirmBox, openDoc, stars, avatar } from '../core.js';
import { licenceSection, licenceView } from '../licence.js';
import { planCard as planCardFn } from './sessions.js';
import { S, can, go } from '../state.js';

const STATUSES = [['', 'All'], ['enrolled', 'Enrolled'], ['in_training', 'In training'], ['completed', 'Completed'], ['certified', 'Certified'], ['withdrawn', 'Withdrawn']];

export async function list(ctx) {
  const q = ctx.query;
  const rows = await get('/students' + qs({ q: q.q, status: q.status }));
  if (!ctx.isCurrent()) return;
  const mine = S.me.role === 'instructor';
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>${mine ? 'My students' : 'Students'}</h1><p>${rows.length} student${rows.length === 1 ? '' : 's'}${q.status ? ' · ' + cap(q.status) : ''}</p></div>
      <div class="row">${can('reports.view') ? html`<button class="btn sm" data-act="csv">${icon('download')} Export</button>` : ''}
      ${can('students.manage') ? html`<button class="btn primary" data-act="new">${icon('plus')} New student</button>` : ''}</div></div>
    <form class="filters" data-form="search"><div class="search">${icon('search')}<input class="input" name="q" value="${q.q || ''}" placeholder="Search name, ID or phone"></div>
      <div class="seg">${STATUSES.map(([v, l]) => html`<a href="#/students${qs({ q: q.q, status: v })}" class="${(q.status || '') === v ? 'on' : ''}">${l}</a>`)}</div></form>
    <div class="card pad0">${table([
      { label: 'Student', primary: true, render: (s) => html`<div class="row">${avatar(s, 'sm')}<div><div style="font-weight:600">${s.full_name}</div><div class="tiny muted">${s.student_code}${s.is_test ? html` · <span class="badge warn">Test</span>` : ''}</div></div></div>` },
      { label: 'Course', render: (s) => s.course_name || '—' },
      ...(mine ? [] : [{ label: 'Instructor', render: (s) => s.instructor_name || html`<span class="muted">Unassigned</span>` }]),
      { label: 'Lessons', render: (s) => html`<div style="min-width:110px"><div class="tiny muted">${s.sessions_verified}/${s.sessions_required || '—'}</div>${progressBar(s.progress)}</div>` },
      { label: 'Days left', render: (s) => (s.days_left == null ? '—' : s.days_left < 0 ? html`<span class="badge bad">Ended</span>` : s.days_left) },
      ...(mine ? [] : [{ label: 'Balance', cls: 'num', render: (s) => (s.balance > 0 ? html`<b style="color:var(--bad)">${naira(s.balance)}</b>` : html`<span class="badge ok">Paid</span>`) }]),
      { label: 'Status', render: (s) => html`${badge(s.training_status)} ${s.status === 'suspended' ? badge('suspended') : ''}` },
    ], rows, { onRow: 'open', emptyMsg: q.q ? 'No matches' : 'No students yet', emptyText: can('students.manage') ? 'Register your first student with “New student”.' : '' })}</div>`);
  acts(ctx.el, {
    open: (t) => go(`/students/${t.dataset.id}`),
    new: async () => { const id = await newStudent(); if (id) go(`/students/${id}`); },
    csv: () => openDoc('/reports/students.csv'),
  });
  forms(ctx.el, { search: (d) => go('/students' + qs({ q: d.q, status: q.status })) });
}

async function lookups() {
  const [courses, staff] = await Promise.all([get('/courses'), get('/staff')]);
  return { courses: courses.filter((c) => c.active), instructors: staff.filter((s) => s.role === 'instructor' && (s.status || 'active') === 'active') };
}

function studentForm(s = {}, { courses, instructors }, isNew) {
  const canCourse = isNew || ['ceo', 'admin'].includes(S.me.role);
  return html`<div class="form">
    ${licenceSection(s, { required: isNew })}
    <div class="two">${field('Name on certificate', 'certificate_name', { value: s.certificate_name, hint: 'Exactly as it should be printed. Defaults to the name above.' })}
    ${field('Next of kin name (optional)', 'next_of_kin', { value: s.next_of_kin })}</div>
    <div class="divider"></div>
    <div class="two">${field('Course', 'course_id', { type: 'select', required: true, value: s.course_id, attrs: canCourse ? '' : 'disabled', options: [['', 'Select course'], ...courses.map((c) => [c.id, `${c.name} — ${naira(c.fee)}`])],
      hint: canCourse ? (isNew ? 'The course fee is billed automatically.' : 'Changing course re-bills the fee and alerts the CEO.') : 'Only an admin or the CEO can change the course.' })}
    ${field('Instructor', 'instructor_id', { type: 'select', value: s.instructor_id, options: [['', 'Assign later'], ...instructors.map((i) => [i.id, `${i.full_name}${i.active_students != null ? ` (${i.active_students} active)` : ''}`])] })}</div>
    ${field('Transmission', 'transmission', { type: 'select', value: s.transmission, options: [['', 'Set by course'], ['automatic', 'Automatic'], ['manual', 'Manual']], hint: "The 1 Month Beginner's course includes both. For the 2 Weeks Refresher, pick one." })}
    <div class="two">${field('Start date', 'start_date', { type: 'date', value: s.start_date || (isNew ? todayISO() : '') })}
    ${field('Licence class', 'license_class', { value: s.license_class, placeholder: 'e.g. B' })}</div>
    ${field('DSSP / FRSC reference', 'dssp_ref', { value: s.dssp_ref, hint: 'Optional — for Drivers Standardisation (DSSP) records.' })}
    ${field('Notes', 'notes', { type: 'textarea', value: s.notes, rows: 2 })}
  </div>`;
}

export async function newStudent(prefill = {}) {
  const lk = await lookups();
  if (!lk.courses.length) { toast('Create a course first in Settings, then Courses', 'bad'); return null; }
  return modal({
    title: 'Register student', submit: 'Create account', wide: true, body: studentForm(prefill, lk, true),
    onSubmit: async (d, _f, close) => {
      const r = await post('/students', d);
      if (r.queued) return close(null); // credentials are shown once it syncs
      close(r.id);
      await showCredentials('Student account created', r.username, r.temp_password);
    },
  });
}

export async function detail(ctx) {
  const sid = ctx.params.id;
  const tab = ctx.query.tab || 'overview';
  const [d, pd] = await Promise.all([get(`/students/${sid}`), get('/lesson-plan').catch(() => null)]);
  if (!ctx.isCurrent()) return;
  d.plan = pd?.plan || [];
  const s = d.student;
  ctx.setTitle(s.full_name);
  const manage = can('students.manage');
  const tabLink = (k, l) => html`<a href="#/students/${sid}?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`;
  ctx.el.innerHTML = String(html`
    <div class="card" style="margin-bottom:14px"><div class="row wrap" style="gap:14px">
      ${avatar(s, 'lg')}
      <div class="grow"><h1 style="font-size:21px">${s.full_name}</h1>
        <div class="row wrap small muted" style="gap:8px;margin-top:4px"><span class="mono">${s.student_code}</span>·<span>${s.course_name || 'No course'}${s.transmission ? ` (${({ automatic: 'Automatic', manual: 'Manual', both: 'Automatic + manual' })[s.transmission]})` : ''}</span>${s.phone ? html`·<a href="tel:${s.phone}">${s.phone}</a>` : ''}</div>
        <div class="row wrap" style="gap:6px;margin-top:8px">${badge(s.training_status)}${s.status === 'suspended' ? badge('suspended') : ''}${s.certificate_status ? badge(s.certificate_status, 'Certificate ' + s.certificate_status) : ''}<span class="badge">Last seen ${ago(s.last_seen_at)}</span></div></div>
      <div class="row wrap">
        ${manage ? html`<button class="btn sm" data-act="edit">${icon('settings')} Edit</button>` : ''}
        <button class="btn sm" data-act="statement">${icon('file')} Statement</button>
        ${can('dssp.enrol') ? (s.dssp_status === 'enrolled' ? html`<span class="badge ok">${icon('badgecheck', 'sm')} On DSSP</span>` : html`<button class="btn sm primary" data-act="dssp">${icon('send')} Enrol on DSSP</button>`) : ''}
        ${manage ? html`<button class="btn sm" data-act="more">${icon('menu')} More</button>` : ''}
        ${can('notifications.send') ? html`<button class="btn sm" data-act="msg">${icon('send')} Message</button>` : ''}
      </div></div></div>
    <div class="tabs">${tabLink('overview', 'Overview')}${tabLink('lessons', `Lessons (${d.sessions.length})`)}${S.me.role !== 'instructor' ? tabLink('money', 'Payments') : ''}${tabLink('exams', `CBT (${d.attempts.length})`)}</div>
    <div id="tab">${({ overview, lessons, money, exams })[tab](d)}</div>`);

  acts(ctx.el, {
    edit: async () => {
      const lk = await lookups();
      await modal({ title: 'Edit student', submit: 'Save changes', wide: true, body: studentForm(s, lk, false),
        onSubmit: async (data, _f, close) => { await put(`/students/${sid}`, data); toast('Saved', 'ok'); close(); ctx.reload(); } });
    },
    statement: () => openDoc(`/reports/statement/${sid}.pdf`),
    dssp: async () => { if (await enrolOnDssp(s)) ctx.reload(); },
    msg: async () => { const { compose } = await import('./inbox.js'); compose({ audience: 'user', target_user_id: sid, name: s.full_name }); },
    more: () => modal({
      title: 'Student actions', body: html`<div class="stack tight">
        <button type="button" class="btn block" data-act="pay">${icon('wallet')} Record payment</button>
        <button type="button" class="btn block" data-act="charge">${icon('receipt')} Add charge / discount</button>
        <button type="button" class="btn block" data-act="lesson">${icon('calendar')} Schedule lesson</button>
        <button type="button" class="btn block" data-act="status">${icon('flag')} Change status</button>
        <button type="button" class="btn block" data-act="reset">${icon('key')} Reset password</button></div>`,
      acts: {
        pay: async (_t, _e, close) => { close(); const m = await import('./payments.js'); if (await m.recordPayment({ student_id: sid })) ctx.reload(); },
        charge: async (_t, _e, close) => { close(); if (await addCharge(sid, s.full_name)) ctx.reload(); },
        lesson: async (_t, _e, close) => { close(); const m = await import('./sessions.js'); if (await m.scheduleLesson({ student_id: sid })) ctx.reload(); },
        status: async (_t, _e, close) => { close(); if (await changeStatus(s)) ctx.reload(); },
        reset: async (_t, _e, close) => {
          close();
          if (!(await confirmBox('Reset password?', `${s.full_name} will be signed out everywhere and get a new temporary password.`, { ok: 'Reset' }))) return;
          const r = await post(`/students/${sid}/reset-password`);
          showCredentials('New temporary password', r.username, r.temp_password);
        },
      },
    }),
    voidcharge: async (t) => {
      const reason = await askReason('Remove charge', S.me.role === 'ceo' ? 'This charge will be voided immediately.' : 'This needs CEO approval before it takes effect.');
      if (!reason) return;
      const r = await post(`/charges/${t.dataset.id}/void`, { reason });
      toast(r.pending ? 'Sent to the CEO for approval' : 'Charge removed', 'ok');
      ctx.reload();
    },
    receipt: (t) => openDoc(`/payments/${t.dataset.id}/receipt`),
    complete: async (t) => { const m = await import('./sessions.js'); if (await m.completeLesson(+t.dataset.id)) ctx.reload(); },
  });
}

function overview(d) {
  const s = d.student;
  const req = s.sessions_required || 0;
  return html`<div class="stack">
    <div class="grid g4">
      <div class="stat"><div class="lbl">Verified lessons</div><div class="val">${s.sessions_verified}<span class="muted" style="font-size:15px"> / ${req || '—'}</span></div>${progressBar(s.progress)}
        <div class="sub">${s.sessions_completed - s.sessions_verified > 0 ? `${s.sessions_completed - s.sessions_verified} awaiting student confirmation` : `${s.sessions_missed} missed`}</div></div>
      <div class="stat"><div class="lbl">Countdown</div><div class="val">${s.days_left == null ? '—' : s.days_left < 0 ? 'Ended' : s.days_left + ' days'}</div><div class="sub">Ends ${dateF(s.expected_end_date)}</div></div>
      ${S.me.role !== 'instructor' ? html`<div class="stat ${s.balance > 0 ? 'alert' : ''}"><div class="lbl">Balance</div><div class="val">${naira(Math.max(0, s.balance))}</div><div class="sub">${naira(s.total_paid)} paid of ${naira(s.total_charged)}</div></div>` : ''}
      <div class="stat"><div class="lbl">CBT</div><div class="val">${s.cbt_passed ? 'Passed' : s.best_score != null ? s.best_score + '%' : '—'}</div><div class="sub">${s.cbt_passed ? 'Final exam passed' : 'Best score'}</div></div>
    </div>
    <div class="card"><div class="card-head"><h3>Certificate eligibility</h3>${s.eligible ? badge('approved', 'Eligible') : badge('pending', 'Not yet')}</div>
      ${s.eligible ? html`<p class="small">All requirements met. Certificate name: <b>${s.certificate_name}</b></p>` : html`<div class="stack tight small">${s.reasons.map((r) => html`<div class="row muted">${icon('x', 'sm')} ${r}</div>`)}</div>`}</div>
    <div class="card"><div class="card-head"><h3>Licence registration details</h3>${s.licence ? badge('approved', 'Complete') : badge('pending', 'Missing')}</div>
      <div class="row wrap" style="gap:16px;align-items:flex-start">
        ${s.passport_upload_id ? html`<a href="/api/uploads/${s.passport_upload_id}" target="_blank" rel="noopener"><img src="/api/uploads/${s.passport_upload_id}" alt="Passport photograph" class="passport"></a>`
          : html`<div class="passport empty small muted">No passport photo yet. The student uploads it from their home page.</div>`}
        <div class="grow">${licenceView(s)}</div></div>
      ${s.dssp_status === 'enrolled' ? html`<div class="callout ok small" style="margin-top:12px">${icon('badgecheck')}<div>Enrolled on DSSP${s.dssp_trainee_id ? html` · trainee ID <b>${s.dssp_trainee_id}</b>` : ''} · ${dateF(s.dssp_enrolled_at)}${s.dssp_enrolled_by_name ? ` by ${s.dssp_enrolled_by_name}` : ''}</div></div>`
        : s.dssp_status === 'failed' && can('dssp.enrol') ? html`<div class="callout warn small" style="margin-top:12px">${icon('alert')}<div><b>Last DSSP enrolment failed.</b> ${s.dssp_error || ''}</div></div>` : ''}</div>
    <div class="card"><div class="card-head"><h3>Profile</h3></div><div class="kv k3">
      ${[['Instructor', s.instructor_name], ['Start date', dateF(s.start_date)], ['Expected end', dateF(s.expected_end_date)], ['Email', s.email], ['Gender', cap(s.gender)], ['Date of birth', dateF(s.dob)],
        ['Address', s.address], ['Next of kin', [s.next_of_kin, s.next_of_kin_phone].filter(Boolean).join(' · ')], ['Licence class', s.license_class], ['DSSP / FRSC ref', s.dssp_ref], ['Certificate name', s.certificate_name], ['Registered', dateF(s.created_at)]]
        .map(([k, v]) => html`<div><span>${k}</span><b>${v || '—'}</b></div>`)}</div>
      ${s.notes ? html`<div class="divider" style="margin:14px 0"></div><p class="small muted">${s.notes}</p>` : ''}</div>
  </div>`;
}

/** CEO/admin: enrol the student on the FRSC DSSP portal with the details they gave at registration. */
async function enrolOnDssp(s) {
  const sid = s.id;
  let info;
  try { info = await get(`/students/${sid}/dssp`, { fresh: true }); }
  catch (e) { toast(e.message, 'bad'); return false; }
  if (info.status === 'enrolled') { toast('Already enrolled on DSSP', 'ok'); return true; }
  if (info.missing.length) {
    await modal({
      title: 'Fix these before enrolling on DSSP', submit: 'Edit student',
      body: html`<div class="stack tight"><p class="small">DSSP needs every licence detail. These are missing or not in the format DSSP accepts:</p>
        <ul class="small">${info.missing.map((m) => html`<li>${m}</li>`)}</ul>
        <p class="small muted">Tap <b>Edit student</b>, fill them in, then try again.</p></div>`,
      onSubmit: (_d, _f, close) => { close(true); document.querySelector('[data-act="edit"]')?.click(); },
    });
    return false;
  }
  const pickLt = (info.licenceTypes.find((t) => t.text === (s.license_class || 'B')) || info.licenceTypes.find((t) => t.text === 'B') || {}).value;
  const pickCourse = (info.courses.find((c) => /learner driver/i.test(c.text)) || info.courses[0] || {}).value;
  return modal({
    title: 'Enrol on DSSP', submit: info.existing_trainee_id ? 'Link DSSP record' : 'Enrol now', wide: true,
    body: html`<div class="form">
      ${info.existing_trainee_id ? html`<div class="callout small">${icon('info')}<div>This student is <b>already on DSSP</b> (trainee ID ${info.existing_trainee_id}). Continuing links that record here; nothing new is submitted.</div></div>`
        : html`<p class="small muted">${s.full_name}'s registration details are sent to the FRSC DSSP portal under the school's account. The student is notified once it succeeds.</p>`}
      <div class="two">${field('DSSP course', 'course_id', { type: 'select', required: true, value: pickCourse, options: info.courses.map((c) => [c.value, c.text]) })}
      ${field('Licence type', 'licence_type_id', { type: 'select', required: true, value: pickLt, options: info.licenceTypes.map((t) => [t.value, t.text]), hint: 'B for a private car.' })}</div>
      <div class="two">${field('NIN (optional)', 'nin', { attrs: 'inputmode="numeric" maxlength="11" pattern="\\d{11}"' })}${field('TIN (optional)', 'tin' )}</div>
      <details class="lic-details"><summary class="small"><b>Details that will be sent</b></summary>${licenceView(s)}</details>
      <div id="dssp-err"></div>
    </div>`,
    onSubmit: async (d, f, close) => {
      d.licence_type_label = info.licenceTypes.find((t) => t.value === d.licence_type_id)?.text;
      try {
        const r = await post(`/students/${sid}/dssp/enrol`, d, { noQueue: true });
        toast(r.already ? 'Linked to the existing DSSP record' : `Enrolled on DSSP${r.trainee_id ? ' · trainee ID ' + r.trainee_id : ''}. The student has been notified.`, 'ok');
        close(true);
      } catch (e) {
        f.querySelector('#dssp-err').innerHTML = String(html`<div class="callout bad small">${icon('alert')}<div><b>${e.message}</b>${e.details?.length ? html`<ul>${e.details.map((x) => html`<li>${x}</li>`)}</ul>` : ''}</div></div>`);
      }
    },
  });
}

function lessons(d) {
  return html`${d.plan.length ? planCardFn(d.plan, d.sessions, { open: true }) : ''}<div class="card pad0">${table([
    { label: 'Date', primary: true, render: (t) => html`${dateShort(t.scheduled_at)} · ${timeF(t.scheduled_at)}` },
    { label: 'Instructor', render: (t) => t.instructor_name || '—' },
    { label: 'Lesson', render: (t) => (t.plan_no ? `${t.plan_no}. ${t.plan_title || ''}` : t.topic || '—') },
    { label: 'Skill', render: (t) => (t.skill_rating ? stars(t.skill_rating) : '—') },
    { label: 'Status', render: (t) => html`${badge(t.status)} ${t.status === 'completed' ? (t.disputed ? html`<span class="badge bad">Disputed</span>` : t.student_confirmed_at ? html`<span class="badge ok">Verified</span>` : html`<span class="badge warn">Unconfirmed</span>`) : ''}` },
    { label: '', render: (t) => (t.status === 'scheduled' && (S.me.role === 'instructor' || ['ceo', 'admin'].includes(S.me.role)) ? html`<button class="btn xs" data-act="complete" data-id="${t.id}">Complete</button>` : '') },
  ], d.sessions, { emptyMsg: 'No lessons yet' })}</div>
  ${d.sessions.filter((t) => t.instructor_notes).slice(0, 5).map((t) => html`<div class="card flat" style="margin-top:10px"><div class="small muted">${dateF(t.scheduled_at)} · ${t.instructor_name}</div><p class="small" style="margin-top:4px">${t.instructor_notes}</p>${t.student_feedback ? html`<p class="small muted" style="margin-top:4px">Student: “${t.student_feedback}”</p>` : ''}</div>`)}`;
}

function money(d) {
  const s = d.student;
  return html`<div class="stack">
    <div class="grid g3"><div class="stat"><div class="lbl">Charged</div><div class="val">${naira(s.total_charged)}</div></div>
      <div class="stat"><div class="lbl">Paid (confirmed)</div><div class="val">${naira(s.total_paid)}</div></div>
      <div class="stat ${s.balance > 0 ? 'alert' : ''}"><div class="lbl">Balance</div><div class="val">${naira(s.balance)}</div></div></div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Charges</h3></div>${table([
      { label: 'Description', primary: true, key: 'description' },
      { label: 'Date', render: (c) => dateShort(c.created_at) },
      { label: 'By', render: (c) => c.created_by_name || '—' },
      { label: 'Status', render: (c) => badge(c.status) },
      { label: 'Amount', cls: 'num', render: (c) => html`<span style="${c.amount < 0 ? 'color:var(--ok)' : ''}${c.status !== 'active' ? ';text-decoration:line-through;opacity:.6' : ''}">${naira(c.amount)}</span>` },
      { label: '', render: (c) => (c.status === 'active' && can('charges.manage') ? html`<button class="btn xs ghost" data-act="voidcharge" data-id="${c.id}">Remove</button>` : '') },
    ], d.charges)}</div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Payments</h3></div>${table([
      { label: 'Amount', primary: true, render: (p) => html`<b class="mono">${naira(p.amount)}</b>` },
      { label: 'Paid on', render: (p) => dateF(p.paid_on) },
      { label: 'Method', render: (p) => cap(p.method) },
      { label: 'Receipt', render: (p) => p.receipt_no || '—' },
      { label: 'Status', render: (p) => html`${badge(p.status)} ${flags(p.flags)}` },
      { label: '', render: (p) => (p.status === 'confirmed' ? html`<button class="btn xs" data-act="receipt" data-id="${p.id}">${icon('download', 'sm')} Receipt</button>` : html`<a class="btn xs ghost" href="#/payments?open=${p.id}">View</a>`) },
    ], d.payments, { emptyMsg: 'No payments yet' })}</div></div>`;
}

function exams(d) {
  return html`<div class="card pad0">${table([
    { label: 'Exam', primary: true, key: 'title' },
    { label: 'Date', render: (a) => dateTime2(a.submitted_at || a.started_at) },
    { label: 'Score', render: (a) => (a.submitted_at ? `${a.score}/${a.total} (${a.percent}%)` : 'In progress') },
    { label: 'Result', render: (a) => (a.submitted_at ? badge(a.passed ? 'passed' : 'failed', a.passed ? 'Pass' : 'Fail') : badge('pending', 'Ongoing')) },
    { label: '', render: (a) => (a.submitted_at ? html`<a class="btn xs ghost" href="#/cbt/attempt/${a.id}">Review</a>` : '') },
  ], d.attempts, { emptyMsg: 'No CBT attempts yet' })}</div>`;
}
const dateTime2 = (d) => `${dateShort(d)} ${timeF(d)}`;

async function addCharge(sid, name) {
  const settings = await get('/settings');
  const pl = (settings.price_list || []).filter((p) => p.amount > 0);
  return modal({
    title: `Add charge · ${name}`, submit: 'Add',
    body: html`<div class="form">
      ${pl.length ? html`<div class="field"><span>Quick pick</span><div class="row wrap">${pl.map((p, i) => html`<button type="button" class="btn xs" data-act="pick" data-i="${i}">${p.description} · ${naira(p.amount)}</button>`)}</div></div>` : ''}
      ${field('Type', 'kind', { type: 'select', required: true, options: [['license', "Driver's licence"], ['permit', "Learner's permit"], ['test', 'Test fee'], ['materials', 'Materials'], ['other', 'Other'], ...(can('discount.give') ? [['discount', 'Discount (reduces what they pay)']] : [])] })}
      <div data-disc hidden>${field('Discount applies to', 'applies_to', { type: 'select', options: [['training', 'Training (course fee)'], ['license', 'Licence services']] })}</div>
      ${field('Description', 'description', { required: true })}
      ${field('Amount (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01' })}
      ${can('discount.give') ? html`<div class="callout small" data-disc hidden>${icon('info')}<div>The discount applies at once and only this student sees it, on their Payments page.${S.me.role === 'ceo' ? '' : ' The CEO is notified.'}</div></div>` : ''}</div>`,
    onOpen: (ov) => {
      const f = ov.querySelector('form');
      const sync = () => ov.querySelectorAll('[data-disc]').forEach((e) => { e.hidden = f.kind.value !== 'discount'; });
      f.kind.addEventListener('change', sync); sync();
    },
    acts: { pick: (t, _e, _c, ov) => { const p = pl[+t.dataset.i]; const f = ov.querySelector('form'); f.kind.value = p.kind; f.description.value = p.description; f.amount.value = p.amount; } },
    onSubmit: async (d, _f, close) => {
      const r = await post('/charges', { ...d, student_id: sid });
      toast(d.kind === 'discount' ? 'Discount applied' : 'Charge added', 'ok');
      close(true);
    },
  });
}

async function changeStatus(s) {
  return modal({
    title: 'Change status', submit: 'Save',
    body: html`<div class="form">
      ${field('Training status', 'training_status', { type: 'select', value: s.training_status, options: [['enrolled', 'Enrolled'], ['in_training', 'In training'], ['completed', 'Completed'], ['withdrawn', 'Withdrawn']] })}
      ${field('Account', 'account', { type: 'select', value: s.status, options: [['active', 'Active — can sign in'], ['suspended', 'Suspended — cannot sign in']] })}
      <p class="small muted">Records are never deleted. Withdraw and suspend a student instead.</p></div>`,
    onSubmit: async (d, _f, close) => { await post(`/students/${s.id}/status`, d); toast('Status updated', 'ok'); close(true); },
  });
}
