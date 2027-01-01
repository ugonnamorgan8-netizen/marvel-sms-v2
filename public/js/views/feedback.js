// Staff daily reports and student reviews. Staff and students write them; the CEO reads them.
import { html, icon, get, post, qs, field, forms, acts, toast, empty, avatar, cap, badge, ago, dateF, timeF, stars, ratingField } from '../core.js';
import { can, go } from '../state.js';

const MOOD = ['', 'Very hard', 'Difficult', 'Okay', 'Good', 'Great'];
const MOOD_TONE = ['', 'suspended', 'pending', 'scheduled', 'completed', 'completed'];
const moodBadge = (m) => badge(MOOD_TONE[m], MOOD[m] + ' day');
const text = (label, v) => (v ? html`<div><div class="tiny muted">${label}</div><div class="fb-text">${v}</div></div>` : '');
const reportBody = (r) => html`${text('Achieved', r.achievements)}${text('Challenges', r.challenges)}${text('Plan for the next day', r.plans)}`;
const edited = (r) => new Date(r.updated_at) - new Date(r.created_at) > 1000;

// ═════════ Daily reports ═════════
export async function dailyReports(ctx) {
  return can('dailyreport.view') ? allReports(ctx) : myReport(ctx);
}

async function myReport(ctx) {
  const d = await get('/daily-reports/mine', { fresh: true });
  if (!ctx.isCurrent()) return;
  const day = ctx.query.day === d.yesterday ? d.yesterday : d.today;
  const r = d.reports.find((x) => x.day === day);
  const past = d.reports.filter((x) => x.day !== day);
  const T = (k, l) => html`<a href="#/daily-reports?day=${k}" class="${day === k ? 'on' : ''}">${l}</a>`;
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:760px">
    <div class="page-head" style="margin-bottom:0"><div><h1>Daily report</h1><p>Tell the CEO what you achieved and how your day went</p></div></div>
    <div class="tabs" style="margin-bottom:0">${T(d.today, 'Today')}${T(d.yesterday, 'Yesterday')}</div>
    <form class="card form" data-form="report">
      <div class="row between"><b>${dateF(day)}</b>${r ? badge('completed', 'Sent') : badge('pending', 'Not sent yet')}</div>
      ${ratingField('How was your day?', 'mood', { value: r?.mood || 4, labels: MOOD })}
      ${field('What did you achieve?', 'achievements', { type: 'textarea', rows: 5, required: true, value: r?.achievements, attrs: 'maxlength="3000"', placeholder: 'e.g. Taught 3 lessons, registered 2 students' })}
      ${field('Any challenges? (optional)', 'challenges', { type: 'textarea', rows: 3, value: r?.challenges, attrs: 'maxlength="2000"', placeholder: 'Anything that slowed you down or needs attention' })}
      ${field('Plan for the next day (optional)', 'plans', { type: 'textarea', rows: 2, value: r?.plans, attrs: 'maxlength="2000"' })}
      <p class="tiny muted">You can change a report until the end of the next day.</p>
      <button class="btn primary" type="submit">${icon('send')} ${r ? 'Save changes' : 'Send report'}</button>
    </form>
    <h3>Earlier reports</h3>
    ${past.length ? past.map((p) => html`<div class="card stack tight"><div class="row between"><b>${dateF(p.day)}</b>${moodBadge(p.mood)}</div>${reportBody(p)}</div>`)
      : html`<div class="card">${empty('No earlier reports', 'Reports you send are kept here.', 'file')}</div>`}
  </div>`);
  forms(ctx.el, {
    report: async (v) => {
      const res = await post('/daily-reports', { ...v, day });
      if (res.queued) return;
      toast(r ? 'Report updated' : 'Report sent to the CEO', 'ok');
      ctx.reload();
    },
  });
}

async function allReports(ctx) {
  const d = await get('/daily-reports' + qs({ day: ctx.query.day }), { fresh: true });
  if (!ctx.isCurrent()) return;
  const shift = (n) => new Date(Date.parse(d.day + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:860px">
    <div class="page-head" style="margin-bottom:0"><div><h1>Daily reports</h1><p>What your staff achieved and how their day went</p></div></div>
    <div class="row wrap" style="gap:8px"><a class="btn sm" href="#/daily-reports?day=${shift(-1)}" aria-label="Previous day">${icon('back', 'sm')} Previous</a>
      <input class="input" type="date" id="fb-day" value="${d.day}" max="${d.today}" aria-label="Day" style="width:auto">
      ${d.day < d.today ? html`<a class="btn sm" href="#/daily-reports?day=${shift(1)}">Next ${icon('chevron', 'sm')}</a>` : ''}</div>
    <p class="small muted">${d.day === d.today ? 'Today' : dateF(d.day)}: ${d.reports.length} sent, ${d.missing.length} not sent</p>
    ${d.reports.length ? d.reports.map((r) => html`<div class="card stack tight">
      <div class="row between"><div class="row">${avatar(r, 'sm')}<div><b>${r.full_name}</b><div class="tiny muted">${cap(r.role)} · sent ${ago(r.created_at)}${edited(r) ? ' · edited' : ''}</div></div></div>${moodBadge(r.mood)}</div>
      ${reportBody(r)}</div>`) : html`<div class="card">${empty('No reports for this day', 'Reports appear here as your staff send them.', 'file')}</div>`}
    ${d.missing.length ? html`<div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Not sent</h3></div><div class="list">${d.missing.map((u) => html`<a class="item" href="#/staff/${u.user_id}">${avatar(u, 'sm')}
      <div class="grow"><div class="t small">${u.full_name}</div><div class="s tiny">${cap(u.role)} · ${u.clock_in ? `clocked in ${timeF(u.clock_in)}` : 'did not clock in'}</div></div></a>`)}</div></div>` : ''}
  </div>`);
  ctx.el.querySelector('#fb-day').addEventListener('change', (e) => { if (e.target.value) go('/daily-reports?day=' + e.target.value); });
}

// ═════════ Student reviews ═════════
const ABOUT = { school: 'The school', instructor: 'My instructor', lessons: 'Lessons', vehicle: 'The car', office: 'Office and staff', app: 'This app' };
const ABOUT_CEO = { ...ABOUT, instructor: 'Instructor' };
const STAR_CAPS = ['', 'Very poor', 'Poor', 'Okay', 'Good', 'Excellent'];

export async function reviews(ctx) {
  return can('reviews.view') ? allReviews(ctx) : myReviews(ctx);
}

async function myReviews(ctx) {
  const d = await get('/reviews', { fresh: true });
  if (!ctx.isCurrent()) return;
  const about = Object.entries(ABOUT).filter(([k]) => k !== 'instructor' || d.instructor_name)
    .map(([k, l]) => [k, k === 'instructor' ? `${l} (${d.instructor_name})` : l]);
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:760px">
    <div class="page-head" style="margin-bottom:0"><div><h1>Reviews</h1><p>Tell the school how things are going, as often as you like</p></div></div>
    <form class="card form" data-form="review">
      ${field('What is it about?', 'about', { type: 'select', options: about })}
      ${ratingField('Your rating', 'rating', { value: 5, labels: STAR_CAPS })}
      ${field('Your review', 'comment', { type: 'textarea', rows: 4, required: true, attrs: 'minlength="3" maxlength="2000"', placeholder: 'What went well? What could be better?' })}
      <p class="tiny muted">Your review goes to the CEO with your name on it. Your instructor is not shown it.</p>
      <button class="btn primary" type="submit">${icon('send')} Send review</button>
    </form>
    <h3>Your reviews</h3>
    ${d.reviews.length ? d.reviews.map((r) => html`<div class="card stack tight"><div class="row between"><b>${ABOUT[r.about]}${r.instructor_name ? ` (${r.instructor_name})` : ''}</b>${stars(r.rating)}</div>
      <div class="fb-text">${r.comment}</div><div class="tiny muted">${ago(r.created_at)}</div></div>`) : html`<div class="card">${empty('No reviews yet', 'Reviews you send are kept here.', 'star')}</div>`}
  </div>`);
  forms(ctx.el, {
    review: async (v, f) => {
      const res = await post('/reviews', v);
      if (res.queued) return f.reset();
      toast('Thank you. Your review was sent.', 'ok');
      ctx.reload();
    },
  });
}

async function allReviews(ctx) {
  const about = ABOUT_CEO[ctx.query.about] ? ctx.query.about : '';
  const d = await get('/reviews' + qs({ about }), { fresh: true });
  if (!ctx.isCurrent()) return;
  const sum = d.summary.filter((s) => !about || s.about === about);
  const total = sum.reduce((a, s) => a + s.n, 0);
  const avg = total ? sum.reduce((a, s) => a + s.n * s.rating, 0) / total : 0;
  const count = (k) => d.summary.filter((s) => !k || s.about === k).reduce((a, s) => a + s.n, 0);
  const T = (k, l) => html`<a href="#/reviews${k ? '?about=' + k : ''}" class="${about === k ? 'on' : ''}">${l} (${count(k)})</a>`;
  const card = (r) => html`<div class="card stack tight"><div class="row between"><div class="row">${avatar(r, 'sm')}<div>
      ${r.student_status === 'deleted' ? html`<b>${r.full_name}</b>` : html`<a href="#/students/${r.student_id}"><b>${r.full_name}</b></a>`}
      <div class="tiny muted">${ABOUT_CEO[r.about]}${r.instructor_name ? `: ${r.instructor_name}` : ''} · ${ago(r.created_at)}</div></div></div>${stars(r.rating)}</div>
    <div class="fb-text">${r.comment}</div></div>`;
  ctx.el.innerHTML = String(html`<div class="stack" style="max-width:860px">
    <div class="page-head" style="margin-bottom:0"><div><h1>Student reviews</h1><p>What students say about the school</p></div></div>
    <div class="tabs" style="margin-bottom:0">${T('', 'All')}${Object.entries(ABOUT_CEO).map(([k, l]) => T(k, l))}</div>
    ${total ? html`<div class="card row" style="gap:14px"><div style="font-size:30px;font-weight:780;line-height:1">${avg.toFixed(1)}</div><div>${stars(Math.round(avg))}<div class="small muted">Average of ${total} review${total === 1 ? '' : 's'}</div></div></div>` : ''}
    ${d.reviews.length ? html`<div class="stack" id="fb-list">${d.reviews.map(card)}</div>` : html`<div class="card">${empty('No reviews yet', 'Reviews from students appear here.', 'star')}</div>`}
    ${d.more ? html`<button class="btn" data-act="more">Show older reviews</button>` : ''}
  </div>`);
  let last = d.reviews.at(-1)?.id;
  acts(ctx.el, {
    more: async (t) => {
      t.disabled = true;
      try {
        const m = await get('/reviews' + qs({ about, before: last }), { fresh: true });
        ctx.el.querySelector('#fb-list').insertAdjacentHTML('beforeend', m.reviews.map((r) => String(card(r))).join(''));
        last = m.reviews.at(-1)?.id || last;
        if (!m.more) t.remove();
      } finally { t.disabled = false; }
    },
  });
}
