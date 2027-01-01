// First-run walkthrough: spotlights the real menu items, bell and profile, with role-specific tips.
// Shown once per person per device (localStorage); can be replayed from Profile.
import { html, icon, esc } from './core.js';
import { S } from './state.js';

const KEY = () => `tour1:${S.me?.id}`;
export const tourDone = () => !!localStorage.getItem(KEY());
const markDone = () => localStorage.setItem(KEY(), String(Date.now()));

// Step kinds: { path } points at that menu item; { sel } at an element; neither is a centred card.
const STEPS = {
  student: [
    { path: '/sessions', title: 'Your lessons', text: 'See your upcoming driving lessons. After each lesson, come back and <b>confirm it took place</b>. Only confirmed lessons count toward your progress.' },
    { path: '/pay', title: 'Payments', text: 'Check your balance, see past payments and find how to pay the school.' },
    { path: '/cbt', title: 'CBT exams', text: 'Practise and take your theory (CBT) exams here.' },
    { path: '/reviews', title: 'Reviews', text: 'Tell the school how things are going, at any time. Your reviews go to the CEO.' },
    { path: '/my-certificate', title: 'Your certificate', text: 'Once you finish your training and it is approved, your certificate appears here to view and download.' },
  ],
  instructor: [
    { path: '/sessions', title: 'Your teaching schedule', text: 'All your lessons. After a lesson, tap <b>Complete</b> and add a short note and rating. The student then confirms it.' },
    { path: '/students', title: 'Your students', text: 'The students assigned to you, with their progress and lesson history.' },
    { path: '/cbt', title: 'CBT', text: 'Follow your students\u2019 theory exam results.' },
    { sel: '[data-act=clockin], [data-act=clockout]', title: 'Attendance', text: 'Clock in when you arrive and clock out when you leave.' },
    { path: '/daily-reports', title: 'Daily report', text: 'At the end of the day, tell the CEO what you achieved and how it went.' },
  ],
  receptionist: [
    { path: '/students', title: 'Students', text: 'Register new students, update their details and see their progress.' },
    { path: '/payments', title: 'Payments', text: 'Record payments as they come in. Each one is checked and confirmed before it counts.' },
    { path: '/sessions', title: 'Lessons', text: 'Schedule lessons and keep track of what is coming up.' },
    { path: '/enquiries', title: 'Registrations', text: 'Students register themselves online. Assign an instructor and approve them here.' },
    { sel: '[data-act=clockin], [data-act=clockout]', title: 'Attendance', text: 'Clock in when you arrive and clock out when you leave.' },
    { path: '/daily-reports', title: 'Daily report', text: 'At the end of the day, tell the CEO what you achieved and how it went.' },
  ],
  admin: [
    { path: '/students', title: 'Students', text: 'Register students, assign instructors and follow their training.' },
    { path: '/payments', title: 'Payments', text: 'Record, confirm and reconcile payments.' },
    { path: '/sessions', title: 'Lessons', text: 'Schedule lessons and see the whole timetable.' },
    { path: '/approvals', title: 'Approvals', text: 'Requests that need a decision, such as discounts or voided payments, wait here.' },
    { path: '/certificates', title: 'Certificates', text: 'Certificates are prepared automatically and are released only after approval.' },
    { path: '/daily-reports', title: 'Daily report', text: 'At the end of the day, tell the CEO what you achieved and how it went.' },
  ],
  ceo: [
    { path: '/oversight', title: 'Oversight', text: 'A watch on unusual activity: voided payments, rejections and staff patterns.' },
    { path: '/approvals', title: 'Approvals', text: 'Requests from staff that need your decision.' },
    { path: '/payments', title: 'Payments', text: 'Every payment, who recorded it and whether it is confirmed.' },
    { path: '/reports', title: 'Reports', text: 'Income, expenses and training figures for any period.' },
    { path: '/daily-reports', title: 'Daily reports', text: 'What each staff member achieved and how their day went.' },
    { path: '/reviews', title: 'Reviews', text: 'What students say about the school.' },
    { path: '/settings', title: 'Settings', text: 'School details, fees, bank details and vehicles.' },
  ],
  developer: [
    { path: '/system', title: 'System', text: 'Health checks, maintenance mode and error logs.' },
    { path: '/audit', title: 'Audit trail', text: 'A tamper-evident record of every important action.' },
    { path: '/staff', title: 'Accounts', text: 'Create and manage staff accounts and roles.' },
  ],
};
const COMMON_END = [
  { sel: '#topbar a[href="#/inbox"]', path: '/inbox', title: 'Notifications', text: 'Reminders and updates arrive here. A dot on the bell means something new.' },
  { sel: '#topbar a[href="#/profile"]', path: '/profile', title: 'Your profile', text: 'Change your password, phone number and picture, and install the app on your phone. You can replay this tour from here too.' },
];

const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
const first = (sel) => [...document.querySelectorAll(sel)].find(visible);

/** Work out what a step points at right now (layout differs between phone and desktop). */
function resolve(step) {
  let el = step.sel ? first(step.sel) : null;
  let note = '';
  if (!el && step.path) {
    el = first(`.tabbar a[data-path="${step.path}"]`) || first(`#sidenav a[data-path="${step.path}"]`);
    if (!el && document.querySelector(`#sidenav a[data-path="${step.path}"]`)) {
      el = first('.tabbar [data-act=more]');
      if (el) note = ' You\u2019ll find it under <b>More</b>.';
    }
  }
  return { el, note };
}
/** Keep only steps this person can actually use. */
function stepsFor() {
  const role = S.me.role;
  const name = (S.me.full_name || '').split(' ')[0];
  const list = [{ title: `Welcome${name ? ', ' + name : ''}!`, text: `Here is a quick look around ${esc(S.school?.name || 'Marvel SMS')}. It takes under a minute.` }];
  for (const s of [...(STEPS[role] || []), ...COMMON_END]) {
    const exists = s.sel ? document.querySelector(s.sel) : document.querySelector(`[data-path="${s.path}"]`);
    if (exists) list.push(s);
  }
  list.push({ title: 'You\u2019re all set', text: 'Use the menu to move around. If you get stuck, replay this tour from your <b>Profile</b>.' });
  return list;
}

let active = null;
export function startTour({ force = false } = {}) {
  if (!S.me || active || (!force && tourDone())) return;
  if (document.querySelector('.overlay')) return; // a dialog is open: try again on a later page change
  const steps = stepsFor();
  let i = 0;
  const root = document.createElement('div');
  root.className = 'tour';
  root.innerHTML = '<div class="tour-block"></div><div class="tour-spot"></div><div class="tour-pop" role="dialog" aria-modal="true" aria-labelledby="tour-t" aria-describedby="tour-x"></div>';
  document.body.append(root);
  const spot = root.querySelector('.tour-spot');
  const pop = root.querySelector('.tour-pop');
  const prevFocus = document.activeElement;
  let target = null;

  const place = () => {
    const pad = 6, gap = 12, vw = innerWidth, vh = innerHeight;
    const pw = Math.min(340, vw - 24);
    pop.style.width = pw + 'px';
    const ph = pop.offsetHeight;
    if (!target || !visible(target)) {
      spot.classList.add('none');
      pop.style.left = (vw - pw) / 2 + 'px'; pop.style.top = Math.max(12, (vh - ph) / 2) + 'px';
      return;
    }
    const r = target.getBoundingClientRect();
    spot.classList.remove('none');
    Object.assign(spot.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    const below = r.bottom + pad + gap, above = r.top - pad - gap - ph;
    const side = r.right + pad + gap; // desktop sidebar: room on the right
    let left, top;
    if (r.left < 300 && r.height < 80 && vw >= 960 && side + pw < vw) { left = side; top = r.top + r.height / 2 - ph / 2; }
    else { top = below + ph <= vh - 8 ? below : above >= 8 ? above : Math.max(8, vh - ph - 8); left = r.left + r.width / 2 - pw / 2; }
    pop.style.left = Math.min(Math.max(12, left), vw - pw - 12) + 'px';
    pop.style.top = Math.min(Math.max(8, top), vh - ph - 8) + 'px';
  };

  const show = () => {
    const step = steps[i];
    const { el, note } = resolve(step);
    target = el;
    if (target) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const last = i === steps.length - 1;
    pop.innerHTML = String(html`
      <div class="tour-head"><span class="tour-count">${i + 1} of ${steps.length}</span>
        ${last ? '' : html`<button class="tour-skip" data-t="skip">Skip tour</button>`}</div>
      <h3 id="tour-t">${step.title}</h3>
      <p id="tour-x"></p>
      <div class="tour-dots" aria-hidden="true">${steps.map((_, k) => html`<i class="${k === i ? 'on' : ''}"></i>`)}</div>
      <div class="tour-foot">
        ${i ? html`<button class="btn sm" data-t="back">${icon('back', 'sm')} Back</button>` : html`<span></span>`}
        <button class="btn sm primary" data-t="next">${last ? 'Get started' : i ? 'Next' : 'Show me around'}</button></div>`);
    // Step copy is fixed text written in this file (may contain <b>); the only outside value, the school name, is escaped.
    pop.querySelector('#tour-x').innerHTML = step.text + note;
    place();
    pop.querySelector('[data-t=next]').focus({ preventScroll: true });
  };
  const end = () => {
    markDone();
    removeEventListener('resize', place); removeEventListener('scroll', place, true); document.removeEventListener('keydown', key, true);
    root.classList.add('out');
    setTimeout(() => root.remove(), 180);
    active = null;
    if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true });
  };
  const go = (d) => { i = Math.min(Math.max(0, i + d), steps.length - 1); show(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); end(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (i === steps.length - 1) end(); else go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (e.key === 'Tab') { // keep focus inside the tour card
      const f = [...pop.querySelectorAll('button')]; if (!f.length) return;
      const at = f.indexOf(document.activeElement);
      e.preventDefault(); f[(at + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus();
    }
  };
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    if (b.dataset.t === 'skip') end();
    else if (b.dataset.t === 'back') go(-1);
    else if (i === steps.length - 1) end(); else go(1);
  });
  addEventListener('resize', place); addEventListener('scroll', place, true); document.addEventListener('keydown', key, true);
  active = { end };
  show();
}
export function stopTour() { active?.end(); }
