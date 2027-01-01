import { html, raw, icon, get, post, naira, num, dateF, dateShort, timeF, ago, badge, flags, ring, progressBar, empty, acts, toast, cap, weekday, uploadFile, modal } from '../core.js';
import { S, can, go, installInfo } from '../state.js';

const greet = () => { const h = +new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Lagos' }); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const first = (n) => String(n || '').split(' ')[0];

export async function home(ctx) {
  const d = await get('/dashboard');
  if (!ctx.isCurrent()) return;
  ctx.setTitle('Home');
  ({ student, instructor, receptionist, admin, ceo, developer })[d.role](ctx, d);
  applicationsBanner(ctx, d);
  pushNudge(ctx);
}

/** New online applications waiting for the office: shown at the top of the CEO, admin and front-desk dashboards. */
function applicationsBanner(ctx, d) {
  const n = d.enquiries_new;
  const anchor = ctx.el.querySelector('.card, .stat');
  if (!n || !anchor) return;
  const a = document.createElement('a');
  a.className = 'callout app-banner';
  a.href = '#/enquiries';
  a.innerHTML = String(html`${icon('userplus')}<div class="grow"><b>${n} new student registration${n === 1 ? "" : "s"} waiting</b><div class="small">Assign an instructor and approve. Tap to review.</div></div>${icon('chevron')}`);
  (anchor.closest('.grid, .g2, .g3, .g4') || anchor).before(a);
}

/** One-time card offering phone notifications (only where they can work and the person hasn't decided yet). */
async function pushNudge(ctx) {
  if (localStorage.getItem('pushNudgeHidden') || !('Notification' in window) || Notification.permission !== 'default') return;
  const { pushStatus, enablePush } = await import('../push.js');
  if ((await pushStatus()) !== 'off' || !ctx.isCurrent()) return;
  const anchor = ctx.el.querySelector('.card');
  if (!anchor) return;
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = String(html`<div class="row between" style="align-items:flex-start"><div class="row" style="align-items:flex-start">${icon('bell')}<div><b>Get alerts on your phone</b>
      <div class="small muted">Lesson reminders, payment confirmations and school news, even when the app is closed.</div>
      <button class="btn sm primary" style="margin-top:10px" data-n="on">${icon('bell', 'sm')} Turn on</button></div></div>
    <button class="btn xs ghost" data-n="no" aria-label="Not now">${icon('x', 'sm')}</button></div>`);
  anchor.before(card);
  card.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    if (b.dataset.n === 'on') { try { await enablePush(); toast('Notifications turned on', 'ok'); } catch (ex) { toast(ex.message, 'bad'); } }
    localStorage.setItem('pushNudgeHidden', '1');
    card.remove();
  });
}

function installCard() {
  const inst = installInfo();
  if (inst.standalone) return '';
  if (inst.ios && !S.installEvt) {
    if (localStorage.getItem('iosInstallHidden')) return '';
    return html`<div class="card"><div class="row between" style="align-items:flex-start"><div class="row" style="align-items:flex-start">${icon('install')}<div><b>Install the app on your ${inst.ipad ? 'iPad' : 'iPhone'}</b>
      ${inst.inApp ? html`<div class="small muted">Open this page in <b>Safari</b> first (tap ••• or the compass icon and choose <b>Open in Safari</b>), then add it to your Home Screen.</div>`
        : html`<ol class="small muted" style="margin:6px 0 0;padding-left:18px;line-height:1.7"><li>Tap the <b>Share</b> button ${icon('share', 'sm')} in the browser bar (on newer iOS, tap <b>•••</b> first)</li><li>Scroll down and tap <b>Add to Home Screen</b></li><li>Tap <b>Add</b>. Marvel SMS then opens like a normal app.</li></ol>`}</div></div>
      <button class="btn xs ghost" data-act="iosHide" aria-label="Hide">${icon('x', 'sm')}</button></div></div>`;
  }
  if (!S.installEvt) return '';
  return html`<div class="card row between"><div class="row">${icon('install')}<div><b>Install the app</b><div class="small muted">Add Marvel SMS to your home screen for quick access.</div></div></div><button class="btn sm primary" data-act="install">Install</button></div>`;
}
const commonActs = {
  newlink: async () => { const m = await import('./extenrol.js'); await m.newLink(() => go('/enrol-links')); },
  iosHide: () => { localStorage.setItem('iosInstallHidden', '1'); go('/'); },
  install: async () => { if (!S.installEvt) return; S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; go('/'); },
  clockin: async () => {
    const r = await withLocation('/attendance/clock-in');
    toast(r.late ? 'Clocked in (late)' : 'Clocked in', r.late ? '' : 'ok'); go('/');
  },
  clockout: async () => {
    await withLocation('/attendance/clock-out'); toast('Clocked out', 'ok'); go('/');
  },
};
/** Sends the phone's location with a clock-in / clock-out. If the location can't be read, the server decides
 * (it only insists once the CEO has set the office) and the location problem is what the person is told. */
async function withLocation(path) {
  const { locate } = await import('../geo.js');
  let loc = {}, locErr = null;
  try { loc = await locate(); } catch (e) { locErr = e; }
  try { return await post(path, loc, { noQueue: true }); }
  catch (e) { throw locErr && /location/i.test(e.message) ? locErr : e; }
}
/** Share a DSSP enrolment link (the CEO, and staff the CEO has allowed). */
function enrolCard() {
  if (!can('enrol.share')) return '';
  return html`<div class="card stack tight"><div class="row between wrap" style="gap:8px"><div class="row" style="gap:10px">${icon('share')}<div><b>Share enrolment link</b>
    <div class="small muted">Send a link: the person fills in the DSSP form and is enrolled on DSSP automatically.</div></div></div>
    <div class="row wrap" style="gap:6px"><button class="btn sm primary" data-act="newlink">${icon('plus', 'sm')} New link</button><a class="btn sm" href="#/enrol-links">Links &amp; enrolments</a></div></div></div>`;
}
function clockCard(att) {
  if (!can('attendance.clock')) return '';
  const status = !att ? 'Not clocked in' : att.clock_out ? `Done · ${timeF(att.clock_in)} – ${timeF(att.clock_out)}` : `On duty since ${timeF(att.clock_in)}`;
  return html`<div class="card row between"><div class="row"><div class="lead ${att && !att.clock_out ? 'ok' : ''}" style="width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:var(--surface-2)">${icon('clock')}</div>
    <div><b>Attendance</b><div class="small muted">${status}</div></div></div>
    ${!att ? html`<button class="btn sm primary" data-act="clockin">Clock in</button>` : !att.clock_out ? html`<button class="btn sm" data-act="clockout">Clock out</button>` : badge('completed', 'Done')}</div>`;
}
/** Today's report to the CEO: what they achieved and how the day went. */
const reportCard = (sent) => (can('dailyreport.write') ? html`<div class="card row between"><div class="row">${icon('pen')}<div><b>Daily report</b><div class="small muted">${sent ? "Today's report is sent" : 'Tell the CEO how today went'}</div></div></div>
  <a class="btn sm ${sent ? '' : 'primary'}" href="#/daily-reports">${sent ? 'View' : 'Write report'}</a></div>` : '');
const stat = (label, value, { sub, ic, href, tone = '' } = {}) => html`<${raw(href ? 'a' : 'div')} class="stat ${tone}" ${href ? raw(`href="#${href}"`) : ''}>
  ${ic ? html`<span class="ico">${icon(ic, 'sm')}</span>` : ''}<div class="lbl">${label}</div><div class="val">${value}</div>${sub ? html`<div class="sub">${sub}</div>` : ''}</${raw(href ? 'a' : 'div')}>`;
function lessonRow(t, { showStudent = true, showInstructor = false, action } = {}) {
  return html`<div class="item"><div class="lead brand" style="display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.15;width:56px;height:auto;min-height:48px;padding:6px 0"><b style="font-size:13px">${t.time || timeF(t.scheduled_at)}</b></div>
    <div class="grow"><div class="t ellipsis">${showStudent ? t.student_name : t.topic || 'Driving lesson'}</div>
    <div class="s ellipsis">${[showInstructor && t.instructor_name, t.vehicle_name, t.duration_min && t.duration_min + ' min', showStudent && t.topic].filter(Boolean).join(' · ')}</div></div>
    ${action || badge(t.status)}</div>`;
}

// ═════════ Student ═════════
function student(ctx, d) {
  const s = d.student;
  const req = s.sessions_required || 0;
  const done = s.sessions_verified || 0;
  const days = s.days_left;
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>${first(S.me.full_name)}</h1></div>${badge(s.training_status)}</div>
    ${installCard()}
    ${s.passport_upload_id ? '' : html`<div class="callout brand passport-card">${icon('user')}<div class="grow"><b>Upload your passport photograph</b>
      <div class="small">Needed to register you for your driver's licence. Use a clear, recent photo of your face on a plain background.</div>
      <label class="btn sm primary" style="margin-top:10px">${icon('upload', 'sm')} Upload photo<input type="file" accept="image/jpeg,image/png,image/webp" hidden data-passport></label></div></div>`}
    ${d.toConfirm.length ? html`<div class="callout brand">${icon('check2')}<div class="grow"><b>${d.toConfirm.length} lesson${d.toConfirm.length > 1 ? 's' : ''} to confirm.</b> Your instructor marked ${d.toConfirm.length > 1 ? 'them' : 'it'} complete — confirm so ${d.toConfirm.length > 1 ? 'they count' : 'it counts'} toward your progress.
      <div style="margin-top:8px">${d.toConfirm.map((t) => html`<button class="btn xs primary" data-act="confirm" data-id="${t.id}" style="margin:2px">${dateShort(t.scheduled_at)}</button>`)}</div></div></div>` : ''}
    <div class="hero-card">
      <div class="row" style="gap:18px;align-items:center">
        ${ring(req ? (done / req) * 100 : 0, `${done}/${req}`, 'lessons')}
        <div class="grow stack tight">
          <span class="muted small">${s.course_name || 'No course assigned'}</span>
          <div style="font-size:30px;font-weight:780;line-height:1">${days == null ? '—' : days < 0 ? 'Ended' : days}</div>
          <span class="muted small">${days == null ? 'Start date not set' : days < 0 ? `Course period ended ${dateF(s.expected_end_date)}` : `day${days === 1 ? '' : 's'} left · ends ${dateF(s.expected_end_date)}`}</span>
          <span class="small" style="margin-top:4px">${icon('user', 'sm')} ${s.instructor_name || 'Instructor not assigned yet'}</span>
        </div>
      </div>
    </div>
    <div class="grid g2">
      ${stat('Balance due', naira(Math.max(0, s.balance)), { sub: `${naira(s.total_paid)} paid of ${naira(s.total_charged)}`, ic: 'wallet', href: '/pay', tone: s.balance > 0 ? 'alert' : '' })}
      ${stat('CBT', s.cbt_passed ? 'Passed' : s.best_score != null ? `${s.best_score}%` : 'Not taken', { sub: s.cbt_passed ? 'Final exam passed' : 'Best score', ic: 'exam', href: '/cbt' })}
    </div>
    <div class="card"><div class="card-head"><h3>${icon('calendar')} Next lesson</h3><a class="small" href="#/sessions">All lessons</a></div>
      ${d.next ? html`<div class="row"><div class="grow"><b>${weekday(d.next.scheduled_at)} · ${timeF(d.next.scheduled_at)}</b><div class="small muted">${[d.next.instructor_name, d.next.vehicle_name, d.next.topic].filter(Boolean).join(' · ')}</div></div>${badge('scheduled')}</div>`
        : html`<p class="muted small">No upcoming lesson. The office will schedule your next one.</p>`}</div>
    ${s.balance > 0 ? html`<a class="card row" href="#/pay" style="color:inherit"><div class="lead brand" style="width:44px;height:44px;border-radius:12px;display:grid;place-items:center;background:var(--brand-soft);color:var(--brand)">${icon('bank')}</div>
      <div class="grow"><b>Pay into the school account</b><div class="small muted">${S.bank?.account_number ? `${S.bank.bank_name} · ${S.bank.account_number}` : 'View account details'}</div></div>${icon('chevron')}</a>` : ''}
    <div class="card"><div class="card-head"><h3>${icon('award')} Certificate</h3><a class="small" href="#/my-certificate">View</a></div>
      ${d.cert ? html`<div class="row between"><div><b>${d.cert.name_on_certificate}</b><div class="small muted">${d.cert.certificate_no}</div></div>${badge(d.cert.status)}</div>
        ${d.cert.status !== 'pending' ? html`<a class="btn primary block" style="margin-top:12px" href="/api/certificates/${d.cert.id}/pdf" target="_blank" rel="noopener">${icon('download')} Download your certificate</a>`
          : html`<p class="small muted" style="margin-top:10px">${icon('lock', 'sm')} Your certificate is ready and waiting for the school's approval. You'll be notified the moment you can view and download it.</p>`}`
        : html`<div class="stack tight small">${s.reasons.length ? s.reasons.map((r) => html`<div class="row muted">${icon('x', 'sm')} ${r}</div>`) : html`<div class="row" style="color:var(--ok)">${icon('check', 'sm')} All requirements met. Your certificate is being prepared.</div>`}
          ${s.reasons.length ? html`<p class="tiny muted">${icon('lock', 'sm')} Your certificate is prepared automatically when you finish, and unlocks once the school approves it.</p>` : ''}
          <div class="divider"></div><div class="muted">Name on certificate: <b style="color:var(--text)">${s.certificate_name}</b></div></div>`}</div>
  </div>`);
  approvedPopup(ctx);
  ctx.el.querySelector('[data-passport]')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const label = e.target.closest('label');
    label.classList.add('loading');
    try {
      const up = await uploadFile(file, { maxDim: 900, quality: 0.85 });
      if (String(up).startsWith('local:')) { toast('You are offline. Try again when you have a connection.', 'bad'); return; }
      await post('/students/me/passport', { upload_id: up }, { noQueue: true });
      toast('Passport photograph uploaded', 'ok');
      ctx.reload();
    } finally { label.classList.remove('loading'); }
  });
  acts(ctx.el, {
    ...commonActs,
    confirm: async (t) => { const { confirmLesson } = await import('./sessions.js'); if (await confirmLesson(+t.dataset.id)) ctx.reload(); },
  });
}

/** First sign-in after the office approves a self-registration: a one-time "you're approved" pop-up. */
async function approvedPopup(ctx) {
  const list = await get('/notifications', { fresh: true, quiet: true }).catch(() => []);
  // Oldest first, so "approved" comes before "enrolled on DSSP" if both are waiting.
  const n = list.filter((x) => ['approved', 'dssp'].includes(x.kind) && !x.read && !shownNotices.has(x.id)).pop();
  if (!n || approvedShowing) return;
  // A new student may get the first-run tour at the same moment: show this once the tour or any dialog is closed.
  for (let i = 0; i < 600 && document.querySelector('.overlay, .tour'); i++) await new Promise((r) => setTimeout(r, 1000));
  if (!ctx.isCurrent() || approvedShowing || document.querySelector('.overlay, .tour')) return;
  approvedShowing = true;
  shownNotices.add(n.id); // never twice, even if the page redraws while it is open
  // Marked read only once the student has seen and closed it, so a reload or re-draw can never swallow it.
  await modal(n.kind === 'dssp' ? {
    title: "✅ You're enrolled on DSSP", submit: 'Got it',
    body: html`<div class="stack tight"><p class="small">${n.body}</p></div>`,
    onSubmit: (_d, _f, close) => close(true),
  } : {
    title: '🎉 You\'re approved!', submit: 'Get started',
    body: html`<div class="stack tight"><p><b>${n.title}.</b></p><p class="small">${n.body}</p>
      <p class="small muted">Next: make your first payment from <b>Payments</b>, and upload your passport photograph for your driver's licence.</p></div>`,
    onSubmit: (_d, _f, close) => close(true),
  });
  approvedShowing = false;
  await post('/notifications/read', { ids: [n.id] }, { noQueue: true }).catch(() => {});
  if (ctx.isCurrent()) approvedPopup(ctx); // another notice may be waiting
}
let approvedShowing = false;
const shownNotices = new Set();

// ═════════ Instructor ═════════
function instructor(ctx, d) {
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>${first(S.me.full_name)}</h1></div></div>
    ${installCard()}${clockCard(d.attendance)}${reportCard(d.report_sent)}${enrolCard()}
    <div class="grid g3">
      ${stat("Today's lessons", d.today.length, { ic: 'calendar', href: '/sessions' })}
      ${stat('This week', `${d.week.done} done`, { sub: `${d.week.upcoming} upcoming`, ic: 'check2' })}
      ${stat('Awaiting student', d.awaiting, { sub: 'Not yet confirmed', ic: 'clock' })}
    </div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Today</h3><a class="small" href="#/sessions">Schedule</a></div>
      <div class="list">${d.today.length ? d.today.map((t) => lessonRow(t, { action: t.status === 'scheduled' ? html`<button class="btn xs primary" data-act="complete" data-id="${t.id}">Complete</button>` : null })) : empty('No lessons today', '', 'calendar')}</div></div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>My students</h3><a class="small" href="#/students">View all</a></div>
      <div class="list">${d.students.length ? d.students.map((s) => html`<a class="item" href="#/students/${s.id}"><span class="avatar sm">${s.full_name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>
        <div class="grow"><div class="row between"><span class="t ellipsis">${s.full_name}</span><span class="small muted">${s.sessions_verified}/${s.sessions_required}</span></div>${progressBar(s.progress)}
        <div class="s">${s.days_left != null ? (s.days_left >= 0 ? `${s.days_left} days left` : 'Period ended') : ''}${s.cbt_passed ? ' · CBT passed' : ''}</div></div></a>`) : empty('No students assigned yet')}</div></div>
  </div>`);
  acts(ctx.el, {
    ...commonActs,
    complete: async (t) => { const { completeLesson } = await import('./sessions.js'); if (await completeLesson(+t.dataset.id)) ctx.reload(); },
  });
}

// ═════════ Receptionist ═════════
function receptionist(ctx, d) {
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>${first(S.me.full_name)}</h1></div></div>
    ${installCard()}${clockCard(d.attendance)}${reportCard(d.report_sent)}${enrolCard()}
    <div class="quick">
      <button class="btn lg primary" data-act="newStudent">${icon('plus')} New student</button>
      <button class="btn lg" data-act="recordPayment">${icon('wallet')} Record payment</button>
      <button class="btn lg" data-act="schedule">${icon('calendar')} Schedule lesson</button>
    </div>
    <div class="grid g3">
      ${stat('Active students', d.counts.active, { sub: `${d.counts.new_today} registered today`, ic: 'users', href: '/students' })}
      ${stat('Payments to verify', d.pending.length, { ic: 'wallet', href: '/payments?status=pending', tone: d.pending.length ? 'alert' : '' })}
      ${stat('Recorded by me today', naira(d.mine.total), { sub: `${d.mine.n} entr${d.mine.n === 1 ? 'y' : 'ies'}`, ic: 'receipt' })}
    </div>
    ${certBanner(d.pending_certs)}
    ${d.bank?.n ? html`<a class="callout warn" href="#/payments?tab=bank" style="text-decoration:none">${icon('bank')}<div class="grow"><b>${d.bank.n} bank credit${d.bank.n === 1 ? '' : 's'} (${naira(d.bank.total)}) arrived without a Student ID.</b> Tap to assign ${d.bank.n === 1 ? 'it' : 'them'} to the right student.</div></a>` : ''}
    <div class="grid lg-g3">
      <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Payments awaiting confirmation</h3><a class="small" href="#/payments?status=pending">All</a></div>
        <div class="list">${d.pending.length ? d.pending.map((p) => html`<a class="item" href="#/payments?open=${p.id}"><div class="lead warn">${icon('wallet')}</div>
          <div class="grow"><div class="t">${p.student_name}</div><div class="s">${cap(p.method)} · ${ago(p.created_at)} ${p.submitted_by === S.me.id ? '· recorded by you' : ''}</div><div class="row wrap" style="gap:4px;margin-top:4px">${flags(p.flags)}</div></div>
          <b class="mono">${naira(p.amount)}</b></a>`) : empty('All caught up', 'No payments waiting.', 'check2')}</div></div>
      <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Today's lessons</h3></div>
        <div class="list">${d.today.length ? d.today.map((t) => lessonRow(t, { showInstructor: true })) : empty('No lessons today', '', 'calendar')}</div></div>
    </div>
  </div>`);
  acts(ctx.el, { ...commonActs, ...quickActs(ctx) });
}
const quickActs = (ctx) => ({
  newStudent: async () => { const m = await import('./students.js'); const id = await m.newStudent(); if (id) go(`/students/${id}`); },
  recordPayment: async () => { const m = await import('./payments.js'); if (await m.recordPayment()) ctx.reload(); },
  schedule: async () => { const m = await import('./sessions.js'); if (await m.scheduleLesson()) ctx.reload(); },
});

/** Prompt for staff who can approve: certificates of students who finished training. */
const certBanner = (n) => (+n && can('certificates.approve') ? html`<a class="callout ok" href="#/certificates?tab=pending" style="text-decoration:none">${icon('award')}<div class="grow"><b>${n} certificate${+n === 1 ? '' : 's'} ready for approval.</b> ${+n === 1 ? 'A student has' : 'Students have'} finished training. Check the name and approve so they can download it.</div>${icon('chevron')}</a>` : '');

// ═════════ Admin ═════════
function opsStats(n) {
  return html`<div class="grid g4">
    ${stat('Active students', n.active_students, { sub: `${n.new_this_month} new this month`, ic: 'users', href: '/students' })}
    ${stat('Lessons next 7 days', n.lessons_next_7, { sub: `${n.lessons_done_7} done last 7 days`, ic: 'calendar', href: '/sessions' })}
    ${stat('Payments to verify', n.pending_payments, { ic: 'wallet', href: '/payments?status=pending', tone: n.pending_payments ? 'alert' : '' })}
    ${stat('CBT pass rate', n.cbt_pass_rate == null ? '—' : n.cbt_pass_rate + '%', { ic: 'exam', href: '/cbt' })}
    ${stat('Awaiting certificate', n.awaiting_cert, { sub: `${n.pending_certs} pending approval`, ic: 'award', href: '/certificates' })}
    ${stat('Expenses pending', n.pending_expenses, { ic: 'receipt', href: '/expenses' })}
    ${stat('Outstanding fees', naira(n.outstanding), { ic: 'flag', href: '/reports' })}
    ${stat('Active today', n.students_active_today, { sub: `students · ${n.staff_active_today} staff`, ic: 'eye' })}
  </div>`;
}
function admin(ctx, d) {
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>${first(S.me.full_name)}</h1></div></div>
    ${installCard()}${clockCard(d.attendance)}${reportCard(d.report_sent)}${enrolCard()}
    <div class="quick">
      <button class="btn lg primary" data-act="newStudent">${icon('plus')} New student</button>
      <button class="btn lg" data-act="recordPayment">${icon('wallet')} Record payment</button>
      <button class="btn lg" data-act="schedule">${icon('calendar')} Schedule lesson</button>
    </div>
    ${certBanner(d.n.pending_certs)}
    ${opsStats(d.n)}
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Today's lessons</h3><a class="small" href="#/sessions">Schedule</a></div>
      <div class="list">${d.today.length ? d.today.map((t) => lessonRow(t, { showInstructor: true })) : empty('No lessons today', '', 'calendar')}</div></div>
  </div>`);
  acts(ctx.el, { ...commonActs, ...quickActs(ctx) });
}

// ═════════ CEO ═════════
let revOpen = false; // closed when the app opens; kept while the page refreshes itself with new payments
function ceo(ctx, d) {
  const { n, money } = d;
  const change = money.revenue_last_month ? Math.round(((n.revenue_month - money.revenue_last_month) / money.revenue_last_month) * 100) : null;
  const max = Math.max(1, ...d.series.flatMap((m) => [m.income, m.expenses]));
  // Only what the CEO hasn't opened yet. Each alert leads to the page that lists its items, and goes away once opened.
  const needs = (page, ic, kinds) => {
    const parts = kinds.map(([k, label]) => [d.attention?.[k]?.length, label]).filter(([c]) => c);
    return parts.length ? html`<a class="callout bad" href="#/${page}" data-act="seen" data-kinds="${kinds.map(([k]) => k).join(',')}">${icon(ic)}<div class="grow"><b>Needs your attention:</b> ${parts.map(([c, l]) => `${c} ${l}${c > 1 ? 's' : ''}`).join(' · ')}</div>${icon('chevron')}</a>` : '';
  };
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>${S.me.full_name}</h1></div>
      <div class="row wrap" style="gap:6px;justify-content:flex-end"><a class="btn sm" href="#/reports">${icon('download')} Reports</a><a class="btn sm danger" href="#/delete-accounts">${icon('trash', 'sm')} Delete accounts</a></div></div>
    ${installCard()}
    ${certBanner(n.pending_certs)}
    ${needs('oversight', 'shield', [['flags', 'flagged payment'], ['disputes', 'disputed lesson']])}
    ${needs('approvals', 'check2', [['approvals', 'approval']])}
    ${n.pending_payments ? html`<a class="callout warn" href="#/payments?status=pending" style="text-decoration:none">${icon('wallet')}<div class="grow"><b>${n.pending_payments} payment${n.pending_payments === 1 ? '' : 's'} waiting to be confirmed.</b> Check the bank, then confirm.</div>${icon('chevron')}</a>` : ''}
    <div class="grid md-g2">
      <div class="stat hero"><span class="ico">${icon('wallet', 'sm')}</span><div class="lbl">Revenue this month</div><div class="val" style="font-size:30px">${naira(n.revenue_month)}</div>
        <div class="rev-last"><span>Last month</span><b>${naira(money.revenue_last_month)}</b>${change == null ? '' : html`<em>${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}%</em>`}
          <button type="button" class="rev-toggle" data-act="revmore" aria-expanded="${String(revOpen)}" aria-controls="rev-extra" aria-label="Quarter, year and expenses">${icon('chevron')}</button></div>
        <div id="rev-extra" class="${revOpen ? '' : 'hide'}">${money.revenue_year == null ? '' : html`<div class="rev-more">${[['quarter', 'This quarter', 'Last quarter'], ['year', 'This year', 'Last year']].map(([k, now, before]) => html`<div><span>${now}</span><b>${naira(money['revenue_' + k])}</b><span>${before} <strong>${naira(money['revenue_last_' + k])}</strong></span></div>`)}</div>`}
        <div class="sub" style="margin-top:8px">Expenses ${naira(money.expenses_month)} · Net <b style="color:#fff">${naira(n.revenue_month - money.expenses_month)}</b></div></div></div>
      <a class="stat ${money.unreconciled_count ? 'alert' : ''}" href="#/payments?unreconciled=1"><span class="ico">${icon('bank', 'sm')}</span><div class="lbl">Not yet matched to bank statement</div>
        <div class="val">${naira(money.unreconciled_total)}</div><div class="sub">${money.unreconciled_count} confirmed payment${money.unreconciled_count === 1 ? '' : 's'} — tick them off against your bank app</div></a>
    </div>
    <div class="grid g4">
      ${stat('Outstanding fees', naira(n.outstanding), { ic: 'flag', href: '/reports' })}
      ${stat('Approvals', d.approvals, { ic: 'check2', href: '/approvals', tone: d.approvals ? 'alert' : '' })}
      ${stat('Cash this month', naira(money.cash_month), { sub: 'Should be rare', ic: 'wallet' })}
      ${stat('Discounts this month', naira(money.discounts_month), { ic: 'receipt' })}
      ${stat('Active students', n.active_students, { sub: `${n.new_this_month} new this month`, ic: 'users', href: '/students' })}
      ${stat('Active today', n.students_active_today, { sub: `students · ${n.staff_active_today} staff online`, ic: 'eye' })}
      ${stat('CBT pass rate', n.cbt_pass_rate == null ? '—' : n.cbt_pass_rate + '%', { ic: 'exam' })}
      ${stat('Failed sign-ins (24h)', d.failed_logins, { ic: 'lock', tone: d.failed_logins > 5 ? 'alert' : '' })}
    </div>
    <div class="grid lg-g3">
      <div class="card"><div class="card-head"><h3>Income vs expenses</h3><div class="legend"><span><i></i>Income</span><span><i class="e"></i>Expenses</span></div></div>
        <div class="chart">${d.series.map((m) => html`<div class="col" title="${m.label}: ${naira(m.income)} in / ${naira(m.expenses)} out"><div class="bars"><i style="height:${(m.income / max) * 100}%"></i><i class="e" style="height:${(m.expenses / max) * 100}%"></i></div><span>${m.label}</span></div>`)}</div></div>
      <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Staff today</h3><a class="small" href="#/staff">All staff</a></div>
        <div class="list">${d.staff.length ? d.staff.map((s) => html`<a class="item" href="#/staff/${s.id}"><span class="avatar sm">${s.full_name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>
          <div class="grow"><div class="t small">${s.full_name}</div><div class="s tiny">${cap(s.role)} · ${s.clock_in ? `in ${timeF(s.clock_in)}${s.clock_out ? ` – out ${timeF(s.clock_out)}` : ''}` : 'not clocked in'}</div></div>
          <span class="badge ${s.actions_today ? 'info' : ''}">${s.actions_today} actions</span></a>`) : empty('No staff yet', 'Add staff from the Staff page.')}</div></div>
    </div>
  </div>`);
  acts(ctx.el, {
    ...commonActs,
    revmore: (t) => { revOpen = !revOpen; t.setAttribute('aria-expanded', String(revOpen)); ctx.el.querySelector('#rev-extra').classList.toggle('hide', !revOpen); },
    seen: async (t) => {
      const ids = Object.fromEntries(t.dataset.kinds.split(',').map((k) => [k, d.attention[k]]));
      t.remove();
      go(t.getAttribute('href').slice(1));
      await post('/attention/seen', ids, { noQueue: true }).catch(() => {}); // not saved: it simply shows again
    },
  });
}

// ═════════ Developer ═════════
function developer(ctx, d) {
  const h = d.health;
  const pct = Math.round((h.db_bytes / h.db_limit_bytes) * 100);
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><p class="muted" style="margin:0">${greet()},</p><h1>System status</h1></div><a class="btn sm" href="#/system">${icon('code')} Open console</a></div>
    ${h.maintenance?.on ? html`<div class="callout warn">${icon('tool')}<div><b>Maintenance mode is ON.</b> Only developers can sign in.</div></div>` : ''}
    <div class="grid g4">
      ${stat('Database latency', h.db_latency_ms + ' ms', { ic: 'database', tone: h.db_latency_ms > 800 ? 'alert' : '' })}
      ${stat('Errors (24h)', h.errors_24h, { ic: 'alert', href: '/system', tone: h.errors_24h ? 'alert' : '' })}
      ${stat('Uptime', Math.floor(h.uptime_sec / 3600) + 'h ' + Math.floor((h.uptime_sec % 3600) / 60) + 'm', { sub: `${h.node} · ${h.rss_mb} MB`, ic: 'clock' })}
      ${stat('Failed sign-ins (24h)', h.failed_logins_24h, { ic: 'lock' })}
    </div>
    <div class="card"><div class="card-head"><h3>${icon('database')} Neon storage</h3><span class="small muted">${(h.db_bytes / 1048576).toFixed(1)} MB of ${h.db_limit_bytes / 1048576} MB</span></div>
      ${progressBar(pct, pct < 70 ? 'ok' : '')}<p class="small muted" style="margin-top:8px">Last daily jobs run: ${h.last_daily_run || 'never'} · ${num(h.audit_entries)} audit entries</p></div>
    <div class="card row between wrap" style="gap:10px"><div class="row" style="gap:10px">${icon('trash')}<div><b>Delete an account</b><div class="small muted">Remove a user or erase their personal details. Confirmed with your 4-digit delete PIN.</div></div></div><a class="btn sm danger" href="#/system?tab=accounts">${icon('users', 'sm')} Manage accounts</a></div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Recent errors</h3><a class="small" href="#/system">All</a></div>
      <div class="list">${d.errors.length ? d.errors.map((e) => html`<div class="item"><div class="lead bad">${icon('alert')}</div><div class="grow"><div class="t small ellipsis">${e.message}</div><div class="s tiny">${e.method} ${e.path} · ${ago(e.at)}</div></div></div>`) : empty('No errors', 'Everything is running smoothly.', 'check2')}</div></div>
  </div>`);
  acts(ctx.el, commonActs);
}
