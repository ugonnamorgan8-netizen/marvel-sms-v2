// Online registrations: the student filled in the whole form themselves. The office assigns an instructor and approves.
import { html, icon, get, post, put, dateTime, ago, badge, acts, toast, empty, cap, modal, field, todayISO, showCredentials } from '../core.js';
import { go, S, can } from '../state.js';
import { licenceView, licenceSection } from '../licence.js';

const TX = { automatic: 'Automatic', manual: 'Manual', both: 'Automatic + manual' };

export async function enquiries(ctx) {
  const status = ctx.query.status || 'open';
  const all = await get('/enquiries');
  if (!ctx.isCurrent()) return;
  const rows = all.filter((e) => (status === 'open' ? ['new', 'contacted'].includes(e.status) : e.status === status));
  const count = (s) => all.filter((e) => (s === 'open' ? ['new', 'contacted'].includes(e.status) : e.status === s)).length;
  const canEdit = ['ceo', 'admin'].includes(S.me?.role);
  const T = (k, l) => html`<a href="#/enquiries?status=${k}" class="${status === k ? 'on' : ''}">${l} (${count(k)})</a>`;
  const info = (e) => {
    const d = e.details || {};
    const items = [['Course', e.course_name || 'Not chosen'], ['Transmission', TX[e.transmission] || '—'], ['Username', e.username || '—']];
    if (d.licence) return html`<div class="kv small" style="margin-top:6px">${items.map(([k, v]) => html`<div><span>${k}</span>${v}</div>`)}</div>
      <details class="lic-details"><summary class="small"><b>Licence registration details</b></summary>${licenceView({ ...d, phone: e.phone, email: e.email })}</details>`;
    items.push(['Gender', cap(d.gender || '') || '—'], ['Date of birth', d.dob || '—'], ['Address', d.address || '—']);
    return html`<div class="kv small" style="margin-top:6px">${items.map(([k, v]) => html`<div><span>${k}</span>${v}</div>`)}</div>`;
  };
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Registrations</h1><p>Students register themselves online. Assign an instructor and approve — no need to fill the form again.</p></div></div>
    <div class="tabs">${T('open', 'Waiting for approval')}${T('converted', 'Approved')}${T('closed', 'Declined')}</div>
    ${rows.length ? html`<div class="stack">${rows.map((e) => html`<div class="card stack tight">
      <div class="row between"><div class="row" style="gap:12px"><span class="avatar">${e.full_name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
        <div><b>${e.full_name}</b><div class="small muted">${e.course_name || 'Course not chosen'} · ${cap(e.preferred || 'any')} · ${ago(e.created_at)}</div></div></div>${badge(e.status === 'new' ? 'pending' : e.status === 'converted' ? 'completed' : e.status === 'closed' ? 'cancelled' : 'scheduled', e.status === 'converted' ? 'Approved' : e.status === 'closed' ? 'Declined' : e.status === 'new' ? 'New' : 'Contacted')}</div>
      ${e.self_registered && ['new', 'contacted'].includes(e.status) ? info(e) : ''}
      ${e.message ? html`<p class="small" style="margin-top:6px">“${e.message}”</p>` : ''}
      <div class="row wrap" style="margin-top:8px">
        ${['new', 'contacted'].includes(e.status) ? html`<button class="btn sm primary" data-act="approve" data-id="${e.id}">${icon('check', 'sm')} Assign instructor &amp; approve</button>` : ''}
        <a class="btn sm" href="tel:${e.phone.replace(/[^\d+]/g, '')}">${icon('phone', 'sm')} ${e.phone}</a>
        ${e.email ? html`<a class="btn sm ghost" href="mailto:${e.email}">${icon('mail', 'sm')} Email</a>` : ''}
        ${canEdit && e.self_registered && ['new', 'contacted'].includes(e.status) ? html`<button class="btn sm" data-act="edit" data-id="${e.id}">${icon('pen', 'sm')} Edit details</button>` : ''}
        ${['new', 'contacted'].includes(e.status) ? html`<button class="btn sm ghost" data-act="set" data-id="${e.id}" data-s="closed">Decline</button>` : ''}
        ${e.student_id ? html`<a class="btn sm ghost" href="#/students/${e.student_id}">${icon('user', 'sm')} View student</a>` : ''}
      </div>
      ${e.handled_by_name ? html`<div class="tiny muted">Handled by ${e.handled_by_name} · ${dateTime(e.updated_at)}</div>` : ''}
    </div>`)}</div>` : empty(status === 'open' ? 'No registrations waiting' : 'Nothing here', status === 'open' ? 'New student registrations from the sign-in page appear here.' : '', 'inbox')}`);
  acts(ctx.el, {
    edit: async (t) => {
      const e = all.find((x) => x.id === +t.dataset.id);
      const d = e.details || {};
      const active = (await get('/courses')).filter((c) => c.active);
      const s = { ...d, full_name: e.full_name, phone: e.phone, email: e.email };
      const ok = await modal({
        title: `Edit registration: ${e.full_name}`, submit: 'Save changes', wide: true,
        body: html`<div class="form">
          <p class="small muted">Correct anything the student typed. Their username (“${e.username}”) and password stay as they chose.</p>
          <div class="two">${field('Course', 'course_id', { type: 'select', required: true, value: e.course_id, options: [['', 'Select course'], ...active.map((c) => [c.id, c.name])] })}
          ${field('Transmission', 'transmission', { type: 'select', value: ['automatic', 'manual'].includes(e.transmission) ? e.transmission : '', options: [['', 'Both (1 Month course)'], ['automatic', 'Automatic'], ['manual', 'Manual']], hint: 'Needed for the 2 Weeks Refresher' })}</div>
          ${field('Preferred time', 'preferred', { type: 'select', value: e.preferred || 'any', options: [['any', 'Any time'], ['morning', 'Morning'], ['afternoon', 'Afternoon'], ['weekend', 'Weekend']] })}
          ${licenceSection(s, { required: true })}
        </div>`,
        onSubmit: async (data, _f, close) => { await put(`/enquiries/${e.id}`, data, { noQueue: true }); close(true); },
      });
      if (ok) { toast('Registration updated', 'ok'); ctx.reload(); }
    },
    set: async (t) => { await post(`/enquiries/${t.dataset.id}/status`, { status: t.dataset.s }); toast('Updated', 'ok'); ctx.reload(); },
    approve: async (t) => {
      const e = all.find((x) => x.id === +t.dataset.id);
      const [courses, staff] = await Promise.all([get('/courses'), get('/staff')]);
      const active = courses.filter((c) => c.active);
      const instructors = staff.filter((s) => s.role === 'instructor' && (s.status || 'active') === 'active');
      const course = active.find((c) => c.id === e.course_id);
      const needTx = course && course.transmission_mode === 'choose' && !['automatic', 'manual'].includes(e.transmission);
      const r = await modal({
        title: `Approve ${e.full_name}`, submit: 'Approve registration',
        body: html`<div class="form">
          <p class="small muted">${e.self_registered ? `${e.full_name} filled in their own registration and chose a password. Approving creates their account; they sign in as “${e.username}”.` : 'This older application has no password yet. A temporary one is shown after approving.'}</p>
          ${course ? '' : field('Course', 'course_id', { type: 'select', required: true, options: [['', 'Select course'], ...active.map((c) => [c.id, c.name])] })}
          ${needTx || !course ? field('Transmission', 'transmission', { type: 'select', options: [['', 'Choose (if the course needs it)'], ['automatic', 'Automatic'], ['manual', 'Manual']] }) : ''}
          ${field('Instructor', 'instructor_id', { type: 'select', required: instructors.length > 0, options: [['', instructors.length ? 'Select instructor' : 'No instructors yet — assign later'], ...instructors.map((i) => [i.id, `${i.full_name}${i.active_students != null ? ` (${i.active_students} active)` : ''}`])] })}
          ${field('Start date', 'start_date', { type: 'date', value: todayISO() })}
          ${can('discount.give') ? html`<div class="card stack tight" style="background:var(--surface-2)">
            <b>${icon('receipt', 'sm')} Discount (optional)</b>
            <p class="tiny muted" style="margin:0">${course ? `Course fee: ₦${Number(course.fee).toLocaleString('en-NG')}. ` : ''}Leave empty for no discount. Only this student will see it, when they pay.</p>
            <div class="two">${field('Discount amount (₦)', 'discount_amount', { type: 'number', min: 0, step: '0.01', max: course ? course.fee : undefined, placeholder: 'No discount' })}
            ${field('Reason (optional)', 'discount_reason', { placeholder: 'e.g. Staff family, promo' })}</div></div>` : ''}
        </div>`,
        onSubmit: async (d, _f, close) => close(await post(`/enquiries/${e.id}/approve`, d, { noQueue: true })),
      });
      if (!r) return;
      // Self-registered students already have their own sign-in: nothing to hand over, they get an "approved" pop-up.
      if (r.temp_password) await showCredentials('Student account created', r.username, r.temp_password);
      else toast(`${e.full_name} is approved and has been notified`, 'ok');
      go(`/students/${r.id}`);
    },
  });
}
