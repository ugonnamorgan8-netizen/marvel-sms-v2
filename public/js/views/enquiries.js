// Online "apply to enrol" enquiries → call back → register as a student.
import { html, icon, get, post, dateTime, ago, badge, acts, toast, empty, cap } from '../core.js';
import { go } from '../state.js';

export async function enquiries(ctx) {
  const status = ctx.query.status || 'open';
  const all = await get('/enquiries');
  if (!ctx.isCurrent()) return;
  const rows = all.filter((e) => (status === 'open' ? ['new', 'contacted'].includes(e.status) : e.status === status));
  const count = (s) => all.filter((e) => (s === 'open' ? ['new', 'contacted'].includes(e.status) : e.status === s)).length;
  const T = (k, l) => html`<a href="#/enquiries?status=${k}" class="${status === k ? 'on' : ''}">${l} (${count(k)})</a>`;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Enquiries</h1><p>People who applied online. Call them, then register them as students.</p></div></div>
    <div class="tabs">${T('open', 'To follow up')}${T('converted', 'Registered')}${T('closed', 'Closed')}</div>
    ${rows.length ? html`<div class="stack">${rows.map((e) => html`<div class="card stack tight">
      <div class="row between"><div class="row" style="gap:12px"><span class="avatar">${e.full_name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
        <div><b>${e.full_name}</b><div class="small muted">${e.course_name || 'Course not chosen'} · ${cap(e.preferred || 'any')} · ${ago(e.created_at)}</div></div></div>${badge(e.status === 'new' ? 'pending' : e.status === 'converted' ? 'completed' : e.status === 'closed' ? 'cancelled' : 'scheduled', cap(e.status))}</div>
      ${e.message ? html`<p class="small" style="margin-top:6px">“${e.message}”</p>` : ''}
      <div class="row wrap" style="margin-top:8px">
        <a class="btn sm" href="tel:${e.phone.replace(/[^\d+]/g, '')}">${icon('phone', 'sm')} ${e.phone}</a>
        ${e.email ? html`<a class="btn sm ghost" href="mailto:${e.email}">${icon('mail', 'sm')} Email</a>` : ''}
        ${e.status === 'new' ? html`<button class="btn sm" data-act="set" data-id="${e.id}" data-s="contacted">${icon('check', 'sm')} Mark contacted</button>` : ''}
        ${['new', 'contacted'].includes(e.status) ? html`<button class="btn sm primary" data-act="convert" data-id="${e.id}">${icon('userplus', 'sm')} Register</button>
          <button class="btn sm ghost" data-act="set" data-id="${e.id}" data-s="closed">Close</button>` : ''}
        ${e.student_id ? html`<a class="btn sm ghost" href="#/students/${e.student_id}">${icon('user', 'sm')} View student</a>` : ''}
      </div>
      ${e.handled_by_name ? html`<div class="tiny muted">Handled by ${e.handled_by_name} · ${dateTime(e.updated_at)}</div>` : ''}
    </div>`)}</div>` : empty(status === 'open' ? 'No new enquiries' : 'Nothing here', status === 'open' ? 'Applications from the sign-in page appear here.' : '', 'inbox')}`);
  acts(ctx.el, {
    set: async (t) => { await post(`/enquiries/${t.dataset.id}/status`, { status: t.dataset.s }); toast('Updated', 'ok'); ctx.reload(); },
    convert: async (t) => {
      const e = all.find((x) => x.id === +t.dataset.id);
      const { newStudent } = await import('./students.js');
      const sid = await newStudent({ full_name: e.full_name, phone: e.phone, email: e.email, course_id: e.course_id });
      if (sid) { await post(`/enquiries/${e.id}/status`, { status: 'converted', student_id: sid }); go(`/students/${sid}`); }
    },
  });
}
