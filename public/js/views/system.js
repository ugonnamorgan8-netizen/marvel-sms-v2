import { html, icon, get, post, put, dateTime, ago, badge, table, field, modal, acts, forms, toast, num, cap, confirmBox, openDoc, progressBar } from '../core.js';
import { can, S } from '../state.js';

export async function system(ctx) {
  const tab = ctx.query.tab || 'health';
  const T = html`<div class="tabs">${[['health', 'Health'], ['tools', 'Commands'], ['db', 'Database'], ['errors', 'Errors'], ['logins', 'Sign-ins'], ['activity', 'Daily activity'], ['accounts', 'Accounts']].map(([k, l]) => html`<a href="#/system?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`)}</div>`;
  const head = html`<div class="page-head"><div><h1>System</h1><p>Developer maintenance console. Your actions here are audited and visible to the CEO.</p></div></div>`;
  if (tab === 'errors') {
    const rows = await get('/system/errors');
    if (!ctx.isCurrent()) return;
    ctx.el.innerHTML = String(html`${head}${T}<div class="card pad0"><div class="list">${rows.length ? rows.map((e) => html`<div class="item" style="align-items:flex-start"><div class="lead bad" style="width:32px;height:32px">${icon('alert', 'sm')}</div>
      <div class="grow"><div class="t small">${e.message}</div><div class="s tiny">${e.method} ${e.path} · ${dateTime(e.at)}${e.user_id ? ' · user #' + e.user_id : ''}</div>
      ${e.stack ? html`<details class="tiny"><summary class="muted" style="cursor:pointer">Stack</summary><pre style="white-space:pre-wrap;font-size:11px;background:var(--surface-2);padding:8px;border-radius:8px">${e.stack}</pre></details>` : ''}</div></div>`) : html`<div class="empty">No errors logged 🎉</div>`}</div></div>`);
    return;
  }
  if (tab === 'logins') {
    const rows = await get('/system/logins');
    if (!ctx.isCurrent()) return;
    ctx.el.innerHTML = String(html`${head}${T}<div class="card pad0">${table([
      { label: 'User', primary: true, render: (l) => html`<b>${l.full_name || l.username}</b> <span class="tiny muted">${l.role ? cap(l.role) : ''}</span>` },
      { label: 'When', render: (l) => dateTime(l.at) }, { label: 'Result', render: (l) => (l.success ? badge('active', 'Success') : badge('failed', cap(l.reason || 'failed'))) },
      { label: 'IP', render: (l) => html`<span class="tiny mono">${l.ip}</span>` }, { label: 'Device', render: (l) => html`<span class="tiny muted">${(l.user_agent || '').slice(0, 50)}</span>` },
    ], rows)}</div>`);
    return;
  }
  if (tab === 'accounts') return accounts(ctx, head, T);
  if (tab === 'tools') return (await import('./devtools.js')).commands(ctx, html`${head}${T}`);
  if (tab === 'db') return (await import('./devtools.js')).database(ctx, html`${head}${T}`);
  if (tab === 'activity') {
    const rows = await get('/system/activity');
    if (!ctx.isCurrent()) return;
    const max = Math.max(1, ...rows.map((r) => r.students + r.staff));
    ctx.el.innerHTML = String(html`${head}${T}<div class="card"><div class="card-head"><h3>Daily active users (30 days)</h3><div class="legend"><span><i></i>Students</span><span><i class="e"></i>Staff</span></div></div>
      <div class="chart" style="height:200px">${rows.map((r) => html`<div class="col" title="${r.day}: ${r.students} students, ${r.staff} staff"><div class="bars"><i style="height:${(r.students / max) * 100}%"></i><i class="e" style="height:${(r.staff / max) * 100}%"></i></div><span>${r.day.slice(8)}</span></div>`)}</div></div>`);
    return;
  }
  const h = await get('/system/health');
  if (!ctx.isCurrent()) return;
  const pct = Math.round((h.db_bytes / h.db_limit_bytes) * 100);
  ctx.el.innerHTML = String(html`${head}${T}<div class="grid md-g2">
    <div class="card stack"><div class="card-head" style="margin:0"><h3>${icon('tool')} Maintenance mode</h3>${h.maintenance.on ? badge('maintenance', 'ON') : badge('active', 'Off')}</div>
      <p class="small muted">When on, everyone except developers is signed out and sees your message. The CEO is notified.</p>
      <form class="form" data-form="maint">${field('Message', 'message', { type: 'textarea', rows: 2, value: h.maintenance.message })}
      <button class="btn ${h.maintenance.on ? 'ok' : 'danger solid'}" type="submit">${h.maintenance.on ? 'Turn maintenance OFF' : 'Turn maintenance ON'}</button></form></div>
    <div class="card stack"><h3>${icon('database')} Database (Neon)</h3>
      <div><div class="row between small"><span>${(h.db_bytes / 1048576).toFixed(1)} MB used</span><span class="muted">${h.db_limit_bytes / 1048576} MB free tier</span></div>${progressBar(pct, pct < 70 ? 'ok' : '')}</div>
      <div class="kv"><div><span>Latency</span><b>${h.db_latency_ms} ms</b></div><div><span>Audit entries</span><b>${num(h.audit_entries)}</b></div><div><span>Uptime</span><b>${Math.floor(h.uptime_sec / 3600)}h ${Math.floor((h.uptime_sec % 3600) / 60)}m</b></div><div><span>Runtime</span><b>${h.node} · ${h.rss_mb} MB · ${h.env}</b></div></div>
      <div class="row wrap"><button class="btn sm" data-act="backup">${icon('download')} Download backup</button><button class="btn sm" data-act="jobs">${icon('refresh')} Run daily jobs</button><a class="btn sm" href="#/audit">${icon('shield')} Audit trail</a></div>
      <p class="tiny muted">Daily jobs last ran: ${h.last_daily_run || 'never'}. Backups exclude password hashes and uploaded files; the CEO is notified.</p></div>
  </div>
  <div class="card pad0" style="margin-top:14px"><div class="card-head" style="padding:14px 16px 0"><h3>Tables</h3></div>${table([
    { label: 'Table', primary: true, key: 'table' }, { label: 'Rows', cls: 'num', render: (t) => num(t.rows) }, { label: 'Size', cls: 'num', render: (t) => `${(t.bytes / 1024).toFixed(0)} KB` },
  ], h.tables)}</div>`);
  forms(ctx.el, {
    maint: async (d) => {
      const on = !h.maintenance.on;
      if (!(await confirmBox(on ? 'Enable maintenance?' : 'Disable maintenance?', on ? 'All non-developer users will be locked out immediately.' : 'Everyone will be able to sign in again.', { ok: on ? 'Enable' : 'Disable', tone: on ? 'danger solid' : 'ok' }))) return;
      await put('/settings/maintenance', { on, message: d.message });
      toast(`Maintenance ${on ? 'enabled' : 'disabled'}`, 'ok'); ctx.reload();
    },
  });
  acts(ctx.el, {
    backup: () => openDoc('/system/backup'),
    jobs: async () => { await post('/system/run-jobs'); toast('Daily jobs completed', 'ok'); ctx.reload(); },
  });
}

// ───── Accounts: developer-only deletion, confirmed with the developer's 4-digit delete PIN ─────
const pinInput = (label, name) => field(label, name, { type: 'password', required: true, attrs: 'inputmode="numeric" pattern="[0-9]{4}" maxlength="4" minlength="4" autocomplete="off"', placeholder: '••••' });

export async function setDeletePin(isSet) {
  return modal({
    title: isSet ? 'Change delete PIN' : 'Create delete PIN',
    body: html`<p class="small muted">This 4-digit PIN confirms every account deletion. Only you should know it. Your account password is needed to ${isSet ? 'change' : 'create'} it, and the ${S.me?.role === 'ceo' ? 'developer' : 'CEO'} is told.</p>
      ${field('Your account password', 'password', { type: 'password', required: true, attrs: 'autocomplete="current-password"' })}
      ${pinInput('New 4-digit PIN', 'pin')}${pinInput('Type the PIN again', 'pin_confirm')}`,
    submit: isSet ? 'Change PIN' : 'Create PIN',
    onSubmit: async (d, _f, close) => { await post('/dev/delete-pin', d); toast(`Delete PIN ${isSet ? 'changed' : 'created'}`, 'ok'); close(true); },
  });
}

export async function deleteAccount(a) {
  const what = a.student_code ? `${a.full_name} (${a.student_code})` : `${a.full_name} (@${a.username})`;
  return modal({
    title: 'Delete account?',
    tone: 'danger solid',
    body: html`<p><b>${what}</b> · ${cap(a.role)}</p>
      <div class="callout ${a.has_records ? 'warn' : 'bad'}">${icon('alert')}<div>${a.has_records
        ? html`This account has fees, payments, lessons, a certificate or sign-in history. Those records are kept for the school's books, so the person's <b>name, phone, email, licence details and photos are erased</b> and the account can never sign in again.`
        : html`This account has no fee, payment or training records. It will be <b>removed completely</b>.`} This cannot be undone.</div></div>
      ${pinInput('Your 4-digit delete PIN', 'pin')}`,
    submit: 'Delete account',
    onSubmit: async (d, _f, close) => {
      const r = await post(`/dev/accounts/${a.id}/delete`, d);
      toast(r.mode === 'removed' ? 'Account removed completely' : 'Account deleted. Personal details erased, records kept.', 'ok');
      close(true);
    },
  });
}

async function accounts(ctx, head, T) {
  const q = ctx.query.q || '';
  const [pin, rows] = await Promise.all([get('/dev/delete-pin', { fresh: true }), get('/dev/accounts' + (q ? '?q=' + encodeURIComponent(q) : ''), { fresh: true })]);
  if (!ctx.isCurrent()) return;
  ctx.el.innerHTML = String(html`${head}${T}
    <div class="card row between wrap" style="gap:10px">
      <div class="row" style="gap:10px">${icon('key')}<div><b>Delete PIN</b><div class="small muted">${pin.locked_until ? `Locked after wrong PINs until ${dateTime(pin.locked_until)}` : pin.set ? 'Set. Every deletion asks for it.' : 'Not set yet. Create one before you can delete accounts.'}</div></div></div>
      <button class="btn sm ${pin.set ? '' : 'primary'}" data-act="pin">${pin.set ? 'Change PIN' : 'Create PIN'}</button>
    </div>
    <form class="row" data-form="q" style="margin:14px 0;gap:8px"><input class="input grow" name="q" value="${q}" placeholder="Search name, username or student ID"><button class="btn" type="submit">${icon('search')}</button></form>
    <div class="card pad0">${table([
      { label: 'Account', primary: true, render: (a) => html`<b>${a.full_name}</b> <span class="tiny muted">${a.student_code || '@' + a.username}</span>` },
      { label: 'Role', render: (a) => cap(a.role) },
      { label: 'Status', render: (a) => badge(a.status, cap(a.status)) },
      { label: 'Joined', render: (a) => dateTime(a.created_at) },
      { label: '', render: (a) => html`<button class="btn sm danger" data-act="del" data-id="${a.id}">${icon('trash', 'sm')} Delete</button>` },
    ], rows, { emptyMsg: q ? 'No matching accounts' : 'No accounts' })}</div>
    <p class="tiny muted" style="margin-top:10px">Developer and CEO accounts can't be deleted here. Every deletion is in the audit trail and the ${S.me?.role === 'ceo' ? 'developer' : 'CEO'} is notified.</p>`);
  forms(ctx.el, { q: (d) => { location.hash = (T ? '#/system?tab=accounts' : '#/delete-accounts') + (d.q ? (T ? '&q=' : '?q=') + encodeURIComponent(d.q) : ''); } });
  acts(ctx.el, {
    pin: async () => { if (await setDeletePin(pin.set)) ctx.reload(); },
    del: async (b) => {
      if (!pin.set) { if (await setDeletePin(false)) ctx.reload(); return; }
      const a = rows.find((r) => String(r.id) === b.dataset.id);
      if (a && (await deleteAccount(a))) ctx.reload();
    },
  });
}

/** The CEO's page for deleting accounts (the developer uses System → Accounts). */
export async function deleteAccountsPage(ctx) {
  const head = html`<div class="page-head"><div><h1>Delete accounts</h1><p>Remove a student or staff account, or erase their personal details. Every deletion needs your 4-digit delete PIN.</p></div></div>`;
  return accounts(ctx, head, '');
}
