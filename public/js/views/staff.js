import { html, icon, get, post, put, qs, dateShort, dateTime, timeF, ago, badge, table, field, modal, acts, toast, initials, cap, confirmBox, showCredentials, todayISO, avatar } from '../core.js';
import { S, can, go } from '../state.js';

const LABEL = { developer: 'Developer', ceo: 'CEO / Supervisor', admin: 'Admin', receptionist: 'Receptionist', instructor: 'Instructor' };
const CREATABLE = { developer: ['developer', 'ceo', 'admin', 'receptionist', 'instructor'], ceo: ['admin', 'receptionist', 'instructor'], admin: ['receptionist', 'instructor'] };

export async function list(ctx) {
  const tab = ctx.query.tab || 'people';
  const T = html`<div class="tabs"><a href="#/staff" class="${tab === 'people' ? 'on' : ''}">People</a>${can('attendance.view') ? html`<a href="#/staff?tab=attendance" class="${tab === 'attendance' ? 'on' : ''}">Attendance</a>` : ''}</div>`;
  if (tab === 'attendance') return attendance(ctx, T);
  const rows = await get('/staff');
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
      { label: 'Status', render: (u) => badge(u.status) },
    ], rows, { onRow: 'open' })}</div>`);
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
  const rows = await get('/attendance' + qs({ from, to }));
  if (!ctx.isCurrent()) return;
  const late = (r) => timeF(r.clock_in) > '08:30';
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>Staff</h1><p>Clock-in records ${dateShort(from)} – ${dateShort(to)}</p></div></div>${T}
    <div class="card pad0">${table([
      { label: 'Staff', primary: true, render: (r) => html`<b>${r.full_name}</b> <span class="tiny muted">${cap(r.role)}</span>` },
      { label: 'Day', render: (r) => dateShort(r.day) },
      { label: 'In', render: (r) => html`${timeF(r.clock_in)} ${late(r) ? html`<span class="badge warn">Late</span>` : ''}` },
      { label: 'Out', render: (r) => (r.clock_out ? timeF(r.clock_out) : html`<span class="badge info">On duty</span>`) },
      { label: 'Hours', cls: 'num', render: (r) => r.hours },
      { label: 'IP', render: (r) => html`<span class="tiny muted">${r.ip_in || '—'}</span>` },
    ], rows, { emptyMsg: 'No attendance records' })}</div>`);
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
