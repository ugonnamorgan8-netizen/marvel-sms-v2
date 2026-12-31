import { html, icon, get, post, put, qs, dateF, timeF, weekday, badge, field, modal, acts, toast, empty, askReason, todayISO, stars, ratingField, progressBar } from '../core.js';
import { S, can, go } from '../state.js';

const VIEWS = [['upcoming', 'Upcoming'], ['past', 'Past'], ['unconfirmed', 'Awaiting student'], ['missed', 'Missed']];

export async function list(ctx) {
  const v = ctx.query.view || 'upcoming';
  const today = todayISO();
  const params = v === 'upcoming' ? { from: today, status: 'scheduled' }
    : v === 'past' ? { to: today, order: 'desc' }
    : v === 'unconfirmed' ? { unconfirmed: 1, order: 'desc' }
    : { status: 'missed', order: 'desc' };
  const student = S.me.role === 'student';
  const [rows, planData, allMine] = await Promise.all([get('/sessions' + qs(params)), student ? get('/lesson-plan') : null, student ? get('/sessions?order=asc') : null]);
  if (!ctx.isCurrent()) return;
  // Draw in batches: hundreds of rows at once make low-end phones stall.
  let lim = 60;
  const paint = () => {
  const byDay = {};
  for (const t of rows.slice(0, lim)) (byDay[t.local_time.slice(0, 10)] = byDay[t.local_time.slice(0, 10)] || []).push(t);

  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Lessons</h1><p>${student ? 'Your driving lessons' : S.me.role === 'instructor' ? 'Your teaching schedule' : 'All scheduled lessons'}</p></div>
      <div class="row wrap" style="gap:8px">${!student && (S.me.role === 'ceo' || S.me.can_edit_plan) ? html`<a class="btn" href="#/lesson-plan">${icon('layers')} Edit lesson plan</a>` : ''}
      ${can('sessions.schedule') ? html`<button class="btn primary" data-act="new">${icon('plus')} Schedule lesson</button>` : ''}</div></div>
    <div class="filters"><div class="seg">${VIEWS.map(([k, l]) => html`<a href="#/sessions?view=${k}" class="${v === k ? 'on' : ''}">${l}</a>`)}</div></div>
    ${student ? planCard(planData.plan, allMine, { open: false }) : ''}
    ${student && v === 'upcoming' ? html`<div class="callout small" style="margin-bottom:14px">${icon('info')}<div>After each lesson, your instructor marks it complete and you <b>confirm it took place</b>. Only confirmed lessons count toward your progress.</div></div>` : ''}
    ${rows.length ? Object.entries(byDay).map(([day, list]) => html`
      <div style="margin-bottom:16px"><div class="small muted" style="font-weight:650;margin:0 4px 8px">${day === today ? 'Today' : weekday(day + 'T12:00:00')}</div>
      <div class="card pad0"><div class="list">${list.map((t) => row(t, student))}</div></div></div>`)
    : html`<div class="card">${empty(v === 'upcoming' ? 'No upcoming lessons' : 'Nothing here', v === 'upcoming' && can('sessions.schedule') ? 'Schedule one with the button above.' : '', 'calendar')}</div>`}
    ${rows.length > lim ? html`<div style="text-align:center;margin:4px 0 16px"><button class="btn" data-act="more">Show more (${rows.length - lim} more)</button></div>` : ''}`);
  };
  paint();

  acts(ctx.el, {
    more: () => { lim += 120; paint(); },
    new: async () => { if (await scheduleLesson()) ctx.reload(); },
    complete: async (t) => { if (await completeLesson(+t.dataset.id)) ctx.reload(); },
    confirm: async (t) => { if (await confirmLesson(+t.dataset.id)) ctx.reload(); },
    resched: async (t) => { if (await reschedule(rows.find((x) => x.id === +t.dataset.id))) ctx.reload(); },
    cancel: async (t) => {
      const reason = await askReason('Cancel lesson', 'The student will be notified.', { ok: 'Cancel lesson' });
      if (!reason) return;
      await post(`/sessions/${t.dataset.id}/cancel`, { reason });
      toast('Lesson cancelled', 'ok');
      ctx.reload();
    },
  });
}

function row(t, student) {
  const isMine = S.me.role === 'instructor' && t.instructor_id === S.me.id;
  const canComplete = (isMine || ['ceo', 'admin'].includes(S.me.role)) && ['scheduled', 'missed'].includes(t.status) && new Date(t.scheduled_at) < new Date(Date.now() + 15 * 60_000);
  const verify = t.status === 'completed'
    ? t.disputed ? html`<span class="badge bad">Disputed</span>` : t.student_confirmed_at ? html`<span class="badge ok">Verified</span>` : html`<span class="badge warn">Awaiting student</span>`
    : badge(t.status);
  return html`<div class="item">
    <div class="lead brand" style="display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.15;width:56px;height:auto;min-height:48px;padding:6px 0"><b style="font-size:14px">${t.local_time.slice(11)}</b><span class="tiny">${t.duration_min}m</span></div>
    <div class="grow">
      <div class="t ellipsis">${student ? lessonName(t) : html`<a href="#/students/${t.student_id}" style="color:inherit">${t.student_name}</a>`}</div>
      ${!student && t.plan_no ? html`<div class="s ellipsis">${lessonName(t)}</div>` : ''}
      <div class="s ellipsis">${[student || S.me.role !== 'instructor' ? t.instructor_name : null, t.vehicle_name && `${t.vehicle_name}${t.plate ? ' (' + t.plate + ')' : ''}`, (!student || t.plan_no) && t.topic].filter(Boolean).join(' · ') || '—'}</div>
      ${t.instructor_notes && t.status === 'completed' ? html`<div class="s" style="margin-top:4px">“${t.instructor_notes}” ${t.skill_rating ? stars(t.skill_rating) : ''}</div>` : ''}
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-end">
      ${verify}
      ${canComplete ? html`<button class="btn xs primary" data-act="complete" data-id="${t.id}">Complete</button>` : ''}
      ${student && t.status === 'completed' && !t.student_confirmed_at && !t.disputed ? html`<button class="btn xs primary" data-act="confirm" data-id="${t.id}">Confirm</button>` : ''}
      ${can('sessions.schedule') && t.status === 'scheduled' ? html`<button class="btn xs ghost" data-act="resched" data-id="${t.id}">Edit</button><button class="btn xs ghost" data-act="cancel" data-id="${t.id}">${icon('x', 'sm')}</button>` : ''}
    </div></div>`;
}

async function lookups() {
  const [students, staff, vehicles, pd] = await Promise.all([get('/students'), get('/staff'), get('/vehicles').catch(() => []), get('/lesson-plan')]);
  return {
    plan: pd.plan,
    students: students.filter((s) => s.status === 'active' && !['withdrawn', 'certified'].includes(s.training_status)),
    instructors: staff.filter((s) => s.role === 'instructor' && (s.status || 'active') === 'active'),
    vehicles: vehicles.filter((v) => v.status === 'active'),
  };
}
const defaultTime = () => { const d = new Date(Date.now() + 864e5); return d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }) + 'T09:00'; };

export async function scheduleLesson(pre = {}) {
  const lk = await lookups();
  return modal({
    title: 'Schedule lesson', submit: 'Schedule',
    body: html`<div class="form">
      ${field('Student', 'student_id', { type: 'select', required: true, value: pre.student_id, options: [['', 'Select student'], ...lk.students.map((s) => [s.id, `${s.full_name} · ${s.student_code}`])] })}
      ${field('Instructor', 'instructor_id', { type: 'select', options: [['', "Student's assigned instructor"], ...lk.instructors.map((i) => [i.id, i.full_name])] })}
      <div class="two">${field('Date & time', 'scheduled_at', { type: 'datetime-local', required: true, value: defaultTime() })}
      ${field('Duration', 'duration_min', { type: 'select', value: 60, options: [[30, '30 min'], [45, '45 min'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours']] })}</div>
      ${field('Vehicle', 'vehicle_id', { type: 'select', options: [['', 'No vehicle / not set'], ...lk.vehicles.map((v) => [v.id, `${v.name}${v.plate ? ' · ' + v.plate : ''} (${v.transmission})`])] })}
      ${field('Lesson in the plan', 'plan_no', { type: 'select', value: 'auto', options: planOptions(lk.plan, true), hint: "“Next lesson” picks the student's first lesson that isn't done or booked yet. Weekly repeats take the lessons after it." })}
      ${field('Extra note (optional)', 'topic', { placeholder: 'e.g. Focus on mirror checks' })}
      ${field('Repeat weekly', 'repeat_weeks', { type: 'select', value: 1, options: [[1, 'Just once'], [2, '2 weeks'], [4, '4 weeks'], [6, '6 weeks'], [8, '8 weeks'], [12, '12 weeks']] })}
      <p class="small muted">Clashes with the instructor's or vehicle's other lessons are blocked automatically.</p></div>`,
    onSubmit: async (d, _f, close) => { const r = await post('/sessions', d); if (!r.queued) toast(`${r.created} lesson${r.created > 1 ? 's' : ''} scheduled${r.lessons?.length ? ` (plan lesson${r.lessons.length > 1 ? 's' : ''} ${r.lessons.join(', ')})` : ''}`, 'ok'); close(true); },
  });
}

async function reschedule(t) {
  const lk = await lookups();
  return modal({
    title: `Edit lesson · ${t.student_name}`, submit: 'Save',
    body: html`<div class="form">
      <div class="two">${field('Date & time', 'scheduled_at', { type: 'datetime-local', required: true, value: t.local_time })}
      ${field('Duration (min)', 'duration_min', { type: 'number', value: t.duration_min, min: 15, max: 480 })}</div>
      ${field('Instructor', 'instructor_id', { type: 'select', value: t.instructor_id, options: lk.instructors.map((i) => [i.id, i.full_name]) })}
      ${field('Vehicle', 'vehicle_id', { type: 'select', value: t.vehicle_id, options: [['', 'None'], ...lk.vehicles.map((v) => [v.id, v.name])] })}
      ${field('Lesson in the plan', 'plan_no', { type: 'select', value: t.plan_no ?? '', options: planOptions(lk.plan, false) })}
      ${field('Extra note (optional)', 'topic', { value: t.topic })}</div>`,
    onSubmit: async (d, _f, close) => { await put(`/sessions/${t.id}`, d); toast('Lesson updated', 'ok'); close(true); },
  });
}

export async function completeLesson(id) {
  const [t, pd] = await Promise.all([get(`/sessions?status=scheduled`).then((r) => r.find((x) => x.id === id)).catch(() => null), get('/lesson-plan')]);
  return modal({
    title: 'Complete lesson', submit: 'Mark complete',
    body: html`<div class="form">
      <div class="callout small">${icon('info')}<div>The student will be asked to confirm the lesson took place. Unconfirmed or disputed lessons are reported to the CEO.</div></div>
      ${field('Lesson taught', 'plan_no', { type: 'select', value: t?.plan_no ?? '', options: planOptions(pd.plan, false), hint: 'Change it if you taught a different lesson from the plan.' })}
      ${field('What did you cover? How did they do?', 'notes', { type: 'textarea', required: true, attrs: 'minlength="5"', placeholder: 'e.g. Clutch control and hill starts. Good progress, needs work on mirrors.' })}
      ${ratingField('Skill rating', 'skill_rating', { value: 3, labels: ['', 'Beginner', 'Developing', 'Competent', 'Confident', 'Test-ready'] })}</div>`,
    onSubmit: async (d, _f, close) => { const r = await post(`/sessions/${id}/complete`, d); if (!r.queued) toast('Lesson completed — waiting for student confirmation', 'ok'); close(true); },
  });
}

// ───── Lesson plan helpers ─────
const KIND = { theory: 'Theory', practical: 'Practical', both: 'Theory + practical' };
export const lessonName = (t) => (t.plan_no ? `Lesson ${t.plan_no}: ${t.plan_title || ''}` : t.topic || 'Driving lesson');
function planOptions(plan, withAuto) {
  return [...(withAuto ? [['auto', 'Next lesson in the plan']] : []), ['', 'Not part of the plan'], ...plan.map((l, i) => [i + 1, `${i + 1}. ${l.title} (${KIND[l.kind] || ''})`])];
}

/**
 * Progress through the school's lesson plan for one student: done (student confirmed), awaiting confirmation,
 * booked, or still to do. sessions = that student's lessons (any status).
 */
export function planCard(plan, sessions, { open = false } = {}) {
  const by = {};
  for (const t of sessions || []) {
    if (!t.plan_no || ['cancelled', 'missed'].includes(t.status)) continue;
    const st = t.status === 'completed' ? (t.disputed ? 'disputed' : t.student_confirmed_at ? 'done' : 'waiting') : 'booked';
    const rank = { done: 4, waiting: 3, disputed: 2, booked: 1 };
    if (!by[t.plan_no] || rank[st] > rank[by[t.plan_no].st]) by[t.plan_no] = { st, t };
  }
  const done = Object.values(by).filter((x) => x.st === 'done').length;
  const pct = plan.length ? Math.round((100 * done) / plan.length) : 0;
  const mark = { done: ['check', 'ok', 'Done'], waiting: ['clock', 'warn', 'Awaiting confirmation'], disputed: ['alert', 'bad', 'Disputed'], booked: ['calendar', 'info', 'Booked'] };
  return html`<details class="card plan-card" ${open ? 'open' : ''} style="margin-bottom:14px">
    <summary class="row between" style="cursor:pointer;gap:10px"><div><b>Lesson plan</b> <span class="muted small">· ${done} of ${plan.length} lessons done</span></div><span class="small muted">${pct}%</span></summary>
    <div style="margin:10px 0">${progressBar(pct)}</div>
    <ol class="plan-list">${plan.map((l, i) => { const x = by[i + 1]; const m = x && mark[x.st];
      return html`<li class="${x ? x.st : 'todo'}"><span class="plan-no">${i + 1}</span><div class="grow"><div class="small">${l.title}</div><div class="tiny muted">${KIND[l.kind] || ''}${x?.t?.scheduled_at ? ` · ${dateF(x.t.scheduled_at)}` : ''}</div></div>${m ? html`<span class="badge ${m[1]}">${icon(m[0], 'sm')} ${m[2]}</span>` : ''}</li>`; })}</ol>
    <p class="tiny muted" style="margin:8px 0 0">Based on the FRSC DSSP driver education curriculum. Each lesson is at least one hour.</p>
  </details>`;
}

export function confirmLesson(id) {
  return modal({
    title: 'Confirm your lesson', submit: 'Submit',
    body: html`<div class="form">
      <div class="field"><span>Did this lesson take place?</span>
        <label class="check"><input type="radio" name="happened" value="yes" checked> Yes, I had this lesson</label>
        <label class="check"><input type="radio" name="happened" value="no"> No, this lesson did not happen</label></div>
      ${ratingField('Rate your lesson', 'rating', { value: 5, labels: ['', 'Very poor', 'Poor', 'Okay', 'Good', 'Excellent'] })}
      ${field('Feedback (optional)', 'feedback', { type: 'textarea', rows: 2, placeholder: 'Anything the school should know?' })}
      <p class="small muted">Your answer goes straight to management and helps keep training honest.</p></div>`,
    onSubmit: async (d, _f, close) => {
      await post(`/sessions/${id}/confirm`, { happened: d.happened === 'yes', rating: d.rating, feedback: d.feedback });
      toast(d.happened === 'yes' ? 'Thanks! Lesson confirmed.' : 'Reported to management. Thank you.', 'ok');
      close(true);
    },
  });
}
