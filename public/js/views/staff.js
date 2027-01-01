import { html, icon, get, post, put, qs, dateShort, dateTime, timeF, ago, badge, table, field, modal, acts, toast, initials, cap, confirmBox, showCredentials, todayISO, avatar } from '../core.js';
import { S, can, go } from '../state.js';

const LABEL = { developer: 'Developer', ceo: 'CEO / Supervisor', admin: 'Admin', receptionist: 'Receptionist', instructor: 'Instructor' };
const CREATABLE = { developer: ['developer', 'ceo', 'admin', 'receptionist', 'instructor'], ceo: ['admin', 'receptionist', 'instructor'], admin: ['receptionist', 'instructor'] };

export async function list(ctx) {
  const tab = ctx.query.tab || 'people';
  const T = html`<div class="tabs"><a href="#/staff" class="${tab === 'people' ? 'on' : ''}">People</a>${can('attendance.view') ? html`<a href="#/staff?tab=attendance" class="${tab === 'attendance' ? 'on' : ''}">Attendance</a>` : ''}</div>`;
  if (tab === 'attendance') return attendance(ctx, T);
  const rows = await get('/staff');
  const givers = S.me.role === 'ceo' ? await get('/discount-access', { fresh: true }) : null;
  const confirmers = S.me.role === 'ceo' ? await get('/confirm-access', { fresh: true }) : null;
  if (!ctx.isCurrent()) return;
  const canAdd = (CREATABLE[S.me.role] || []).length && can('staff.manage');
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>${S.me.role === 'developer' ? 'Accounts' : 'Staff'}</h1><p>${rows.length} account${rows.length === 1 ? '' : 's'}</p></div>
      <div class="row wrap" style="gap:8px">${S.me.role === 'ceo' ? html`<a class="btn danger" href="#/delete-accounts">${icon('trash')} Delete accounts</a>` : ''}${canAdd ? html`<button class="btn primary" data-act="new">${icon('plus')} Add staff</button>` : ''}</div></div>${T}
    <div class="card pad0">${table([
      { label: 'Name', primary: true, render: (u) => html`<div class="row">${avatar(u, 'sm')}<div><b>${u.full_name}</b><div class="tiny muted">@${u.username}</div></div></div>` },
      { label: 'Role', render: (u) => html`<span class="badge ${u.role === 'ceo' ? 'brand' : u.role === 'developer' ? 'warn' : 'info'}">${LABEL[u.role]}</span>` },
      { label: 'Today', render: (u) => (u.clock_in ? `In ${timeF(u.clock_in)}${u.clock_out ? ' · out ' + timeF(u.clock_out) : ''}` : html`<span class="muted">—</span>`) },
      { label: 'Last seen', render: (u) => ago(u.last_seen_at) },
      { label: 'Students', render: (u) => (u.role === 'instructor' ? u.active_students : '—') },
      { label: 'Status', render: (u) => html`${badge(u.status)}${u.is_test ? html` <span class="badge warn">Test</span>` : ''}` },
    ], rows, { onRow: 'open' })}</div>
    ${confirmers ? html`<div class="card pad0" style="margin-top:14px"><div class="card-head" style="padding:14px 16px 0"><h3>${icon('wallet', 'sm')} Who can confirm payments</h3><span class="small muted">You always can</span></div>
      <p class="small muted" style="padding:0 16px">Everyone is off unless you switch them on. They can't confirm payments they recorded themselves, or payments above your large payment limit.</p>
      ${confirmers.length ? html`<div class="list">${confirmers.map((u) => html`<label class="item" style="cursor:pointer"><div class="grow"><div class="t">${u.full_name}</div><div class="s tiny">${cap(u.role)} · @${u.username}</div></div>
        <input type="checkbox" data-conf-access="${u.id}" ${u.can_confirm_payments ? 'checked' : ''} style="width:22px;height:22px"></label>`)}</div>` : html`<p class="small muted" style="padding:0 16px 14px">No admins or receptionists yet.</p>`}</div>` : ''}
    ${givers ? html`<div class="card pad0" style="margin-top:14px"><div class="card-head" style="padding:14px 16px 0"><h3>${icon('receipt', 'sm')} Who can give discounts</h3><span class="small muted">You always can</span></div>
      <p class="small muted" style="padding:0 16px">Switched on, they can add a discount when approving a registration or on a student's page. You're notified of each one.</p>
      ${givers.length ? html`<div class="list">${givers.map((u) => html`<label class="item" style="cursor:pointer"><div class="grow"><div class="t">${u.full_name}</div><div class="s tiny">${cap(u.role)} · @${u.username}</div></div>
        <input type="checkbox" data-disc-access="${u.id}" ${u.can_give_discount ? 'checked' : ''} style="width:22px;height:22px"></label>`)}</div>` : html`<p class="small muted" style="padding:0 16px 14px">No admins or receptionists yet.</p>`}</div>` : ''}`);
  ctx.el.addEventListener('change', async (ev) => {
    const conf = ev.target.closest('[data-conf-access]');
    if (conf) {
      try { await put(`/confirm-access/${conf.dataset.confAccess}`, { allowed: conf.checked }, { noQueue: true }); toast(conf.checked ? 'Can now confirm payments' : 'Can no longer confirm payments', 'ok'); }
      catch (e) { conf.checked = !conf.checked; toast(e.message, 'bad'); }
      return;
    }
    const box = ev.target.closest('[data-disc-access]');
    if (!box) return;
    try { await put(`/discount-access/${box.dataset.discAccess}`, { allowed: box.checked }); toast(box.checked ? 'Can now give discounts' : 'Discount permission removed', 'ok'); }
    catch (e) { box.checked = !box.checked; toast(e.message, 'bad'); }
  });
  acts(ctx.el, {
    open: (t) => go(`/staff/${t.dataset.id}`),
    new: async () => {
      const r = await modal({
        title: 'Add staff member', submit: 'Create account',
        body: html`<div class="form">
          ${field('Full name', 'full_name', { required: true, attrs: 'minlength="3"' })}
          <div class="two">${field('Username', 'username', { required: true, hint: 'Letters, numbers, dot or dash', attrs: 'autocapitalize="off" pattern="[A-Za-z0-9._-]+"' })}
          ${field('Role', 'role', { type: 'select', required: true, value: 'receptionist', options: CREATABLE[S.me.role].map((r) => [r, LABEL[r]]) })}</div>
          <div class="two">${field('Phone', 'phone', { type: 'tel' })}${field('Email', 'email', { type: 'email' })}</div>
          ${S.me.role !== 'ceo' ? html`<p class="small muted">The CEO is notified whenever a staff account is created.</p>` : ''}</div>`,
        onSubmit: async (d, _f, close) => close(await post('/staff', d)),
      });
      if (r) { await showCredentials('Staff account created', r.username, r.temp_password); go(`/staff/${r.id}`); }
    },
  });
}

async function attendance(ctx, T) {
  const from = ctx.query.from || new Date(Date.now() - 13 * 864e5).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
  const to = ctx.query.to || todayISO();
  const [data, rules] = await Promise.all([get('/attendance' + qs({ from, to }), { fresh: true }), get('/attendance/settings', { fresh: true })]);
  if (!ctx.isCurrent()) return;
  const rows = data.rows;
  const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const checks = (r) => {
    if (!r.checks) return html`<span class="tiny muted">—</span>`;
    return html`<span class="tiny">${r.on_site}/${r.checks} confirmed</span>${r.missed ? html` <span class="badge warn">${r.missed} missed</span>` : ''}${r.off_site ? html` <span class="badge bad">${r.off_site} away</span>` : ''}`;
  };
  const where = (m, net) => (m == null ? html`<span class="tiny muted">—</span>` : html`<span class="tiny">${m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m'}${net ? ' · office Wi-Fi' : ''}</span>`);
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>Staff</h1><p>Attendance ${dateShort(from)} – ${dateShort(to)}</p></div></div>${T}
    <div class="card stack tight">
      <div class="row between wrap" style="gap:8px"><div><b>${icon('clock', 'sm')} Work hours ${rules.work_start} – ${rules.work_end}</b>
        <div class="small muted">${rules.work_days.map((d) => DAYS[d]).join(', ')} · late after ${rules.grace_min} min · ${rules.checks_per_day} spot check${rules.checks_per_day === 1 ? '' : 's'} a day (${rules.check_roles.map(cap).join(', ') || 'nobody'})</div></div>
        ${rules.editable ? html`<button class="btn sm" data-act="rules">${icon('settings', 'sm')} Change</button>` : html`<span class="tiny muted">Set by the CEO</span>`}</div>
      ${rules.office ? html`<div class="small">${icon('mappin', 'sm')} Office: <b>${rules.office.label}</b> · staff must be within ${rules.radius_m} m to clock in, clock out and answer spot checks.</div>`
        : html`<div class="callout warn">${icon('alert')}<div><b>Office location not set.</b> Until the CEO sets it, clock-in works anywhere and there are no spot checks.${rules.editable ? ' Tap Change while you are at the office.' : ''}</div></div>`}
    </div>
    <div class="card pad0" style="margin-top:14px">${table([
      { label: 'Staff', primary: true, render: (r) => html`<b>${r.full_name}</b> <span class="tiny muted">${cap(r.role)}</span>` },
      { label: 'Day', render: (r) => dateShort(r.day) },
      { label: 'In', render: (r) => html`${timeF(r.clock_in)} ${r.late ? html`<span class="badge warn">Late</span>` : ''}` },
      { label: 'Out', render: (r) => (r.auto_closed ? html`<span class="badge warn">Never clocked out</span>` : r.clock_out ? html`${timeF(r.clock_out)} ${r.left_early ? html`<span class="badge warn">Left early</span>` : ''}` : html`<span class="badge info">On duty</span>`) },
      { label: 'Hours', cls: 'num', render: (r) => r.hours },
      { label: 'Spot checks', render: checks },
      { label: 'From office', render: (r) => where(r.in_distance_m, r.in_office_net) },
    ], rows, { emptyMsg: 'No attendance records' })}</div>`);
  acts(ctx.el, { rules: () => editRules(ctx, rules) });
}

async function editRules(ctx, r) {
  const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
  const box = (name, v, label, on) => html`<label class="row" style="gap:6px;font-size:14px"><input type="checkbox" name="${name}" value="${v}" ${on ? 'checked' : ''}> ${label}</label>`;
  let office = r.office;
  const ok = await modal({
    title: 'Work hours and office', submit: 'Save', wide: true,
    body: html`<div class="form">
      <div class="two">${field('Start time', 'work_start', { type: 'time', required: true, value: r.work_start })}${field('Closing time', 'work_end', { type: 'time', required: true, value: r.work_end })}</div>
      <div><div class="small" style="margin-bottom:6px"><b>Work days</b></div><div class="row wrap" style="gap:12px">${DAYS.map(([d, l]) => box('work_days', d, l, r.work_days.includes(d)))}</div></div>
      <div class="two">${field('Late after (minutes)', 'grace_min', { type: 'number', min: 0, max: 120, value: r.grace_min })}${field('Office radius (metres)', 'radius_m', { type: 'number', min: 30, max: 2000, value: r.radius_m, hint: 'How far from the office still counts as at work' })}</div>
      <div class="card stack tight" style="background:var(--surface-2)">
        <b>${icon('mappin', 'sm')} Office location</b>
        <div class="small" id="office-now">${office ? `${office.label} (${office.lat.toFixed(5)}, ${office.lng.toFixed(5)})` : 'Not set'}</div>
        ${field('Office name', 'office_label', { value: office?.label || 'Main office' })}
        <button type="button" class="btn sm" data-act="here">${icon('mappin', 'sm')} Use my current location as the office</button>
        <p class="tiny muted">Do this while you're standing inside the office.</p>
      </div>
      <h4 class="form-sec">Spot checks (catch clock-in and walk away)</h4>
      <div class="two">${field('Spot checks per day', 'checks_per_day', { type: 'number', min: 0, max: 8, value: r.checks_per_day, hint: 'At random times during work hours' })}${field('Minutes to answer', 'check_window_min', { type: 'number', min: 5, max: 60, value: r.check_window_min })}</div>
      <div><div class="small" style="margin-bottom:6px"><b>Who gets spot checks</b></div><div class="row wrap" style="gap:12px">${[['admin', 'Admins'], ['receptionist', 'Receptionists'], ['instructor', 'Instructors']].map(([v, l]) => box('check_roles', v, l, r.check_roles.includes(v)))}</div>
        <p class="tiny muted">Instructors are never checked during their booked lessons.</p></div>
      <div class="card stack tight" style="background:var(--surface-2)"><b>${icon('globe', 'sm')} Office Wi-Fi (optional extra proof)</b>
        <div class="small">${r.office_ips.length ? `${r.office_ips.length} network${r.office_ips.length > 1 ? 's' : ''} saved. Clock-ins from it are marked “office Wi-Fi”.` : 'None saved.'}</div>
        <label class="row" style="gap:6px;font-size:14px"><input type="checkbox" name="office_ip_add"> I'm on the office Wi-Fi now: save this network</label>
        ${r.office_ips.length ? html`<label class="row" style="gap:6px;font-size:14px"><input type="checkbox" name="office_ip_clear"> Forget saved networks</label>` : ''}</div>
    </div>`,
    acts: {
      here: async (_t, _e, _close, ov) => {
        const { locate } = await import('../geo.js');
        const loc = await locate();
        office = { lat: loc.lat, lng: loc.lng, label: ov.querySelector('[name=office_label]').value || 'Main office' };
        ov.querySelector('#office-now').textContent = `New: ${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)} (accurate to about ${loc.accuracy} m)`;
        toast(loc.accuracy > 60 ? 'Location saved, but it is rough. Try again near a window for a better fix.' : 'Office location captured. Tap Save.', loc.accuracy > 60 ? '' : 'ok');
      },
    },
    onSubmit: async (d, f, close) => {
      const all = (n) => [...f.querySelectorAll(`[name=${n}]:checked`)].map((x) => x.value);
      await put('/attendance/settings', {
        work_start: d.work_start, work_end: d.work_end, work_days: all('work_days').map(Number), grace_min: d.grace_min, radius_m: d.radius_m,
        checks_per_day: d.checks_per_day, check_window_min: d.check_window_min, check_roles: all('check_roles'),
        office: office ? { ...office, label: d.office_label || office.label } : undefined,
        office_ip: f.querySelector('[name=office_ip_clear]')?.checked ? 'clear' : f.querySelector('[name=office_ip_add]')?.checked ? 'add' : undefined,
      }, { noQueue: true });
      close(true);
    },
  });
  if (ok) { toast('Attendance rules saved', 'ok'); ctx.reload(); }
}

export async function detail(ctx) {
  const d = await get(`/staff/${ctx.params.id}/activity`);
  if (!ctx.isCurrent()) return;
  const u = d.user;
  ctx.setTitle(u.full_name);
  const manage = can('staff.manage') && (CREATABLE[S.me.role] || []).includes(u.role) && u.id !== S.me.id;
  ctx.el.innerHTML = String(html`
    <div class="card" style="margin-bottom:14px"><div class="row wrap" style="gap:14px">${avatar(u, 'lg')}
      <div class="grow"><h1 style="font-size:21px">${u.full_name}</h1><div class="small muted">@${u.username} · ${LABEL[u.role]}</div>
        <div class="row wrap" style="gap:6px;margin-top:8px">${badge(u.status)}<span class="badge">Last sign-in ${ago(u.last_login_at)}</span><span class="badge">Seen ${ago(u.last_seen_at)}</span></div></div>
      ${manage ? html`<div class="row wrap"><button class="btn sm" data-act="edit">${icon('settings')} Edit</button><button class="btn sm" data-act="reset">${icon('key')} Reset password</button>
        <button class="btn sm" data-act="logout">${icon('logout')} Sign out everywhere</button>
        ${u.status === 'active' ? html`<button class="btn sm danger" data-act="suspend">Suspend</button>` : html`<button class="btn sm ok" data-act="activate">Re-activate</button>`}</div>` : ''}</div></div>
    ${d.restricted ? html`<p class="small muted">Activity of the CEO and the developer is private.</p>` : ''}
    <div class="grid lg-g3">
      <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Recent actions</h3>${can('audit.view') ? html`<a class="small" href="#/audit?actor_id=${u.id}">Full history</a>` : ''}</div>
        <div class="list">${d.actions.length ? d.actions.slice(0, 40).map((a) => html`<div class="item"><div class="grow"><div class="t small">${a.action}</div><div class="s tiny">${dateTime(a.at)}${a.entity ? ` · ${a.entity} #${a.entity_id || ''}` : ''}</div></div></div>`) : html`<div class="empty small">No actions yet</div>`}</div></div>
      <div class="stack">
        <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Sign-ins</h3></div><div class="list">${d.logins.slice(0, 12).map((l) => html`<div class="item"><div class="lead ${l.success ? 'ok' : 'bad'}" style="width:30px;height:30px">${icon(l.success ? 'check' : 'x', 'sm')}</div>
          <div class="grow"><div class="t small">${dateTime(l.at)}</div><div class="s tiny ellipsis">${l.ip} · ${(l.user_agent || '').slice(0, 60)}</div></div></div>`)}</div></div>
        <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Attendance</h3></div><div class="list">${d.attendance.length ? d.attendance.slice(0, 10).map((a) => html`<div class="item"><div class="grow small">${dateShort(a.day)}</div><span class="small">${timeF(a.clock_in)} – ${a.clock_out ? timeF(a.clock_out) : '…'}</span></div>`) : html`<div class="empty small">No records</div>`}</div></div>
      </div></div>`);
  const action = async (a, msg) => {
    if (!(await confirmBox(cap(a.replace('-', ' ')) + '?', msg, { ok: 'Continue', tone: a === 'suspend' ? 'danger solid' : 'primary' }))) return;
    const r = await post(`/staff/${u.id}/${a}`);
    if (r.temp_password) await showCredentials('New temporary password', r.username, r.temp_password); else toast('Done', 'ok');
    ctx.reload();
  };
  acts(ctx.el, {
    reset: () => action('reset-password', `${u.full_name} will be signed out and must set a new password.`),
    logout: () => action('force-logout', `${u.full_name} will be signed out on every device.`),
    suspend: () => action('suspend', `${u.full_name} won't be able to sign in until re-activated. Their records stay intact.`),
    activate: () => action('activate', `${u.full_name} will be able to sign in again.`),
    edit: async () => {
      const ok = await modal({
        title: 'Edit staff', submit: 'Save',
        body: html`<div class="form">${field('Full name', 'full_name', { required: true, value: u.full_name })}
          ${field('Role', 'role', { type: 'select', value: u.role, options: CREATABLE[S.me.role].map((r) => [r, LABEL[r]]) })}
          <div class="two">${field('Phone', 'phone', { type: 'tel', value: u.phone })}${field('Email', 'email', { type: 'email', value: u.email })}</div></div>`,
        onSubmit: async (v, _f, close) => { await put(`/staff/${u.id}`, v); close(true); },
      });
      if (ok) { toast('Saved', 'ok'); ctx.reload(); }
    },
  });
}
