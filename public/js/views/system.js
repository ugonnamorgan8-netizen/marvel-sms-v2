import { html, icon, get, post, put, dateTime, ago, badge, table, field, modal, acts, forms, toast, num, cap, confirmBox, openDoc, progressBar } from '../core.js';
import { can } from '../state.js';

export async function system(ctx) {
  const tab = ctx.query.tab || 'health';
  const T = html`<div class="tabs">${[['health', 'Health'], ['errors', 'Errors'], ['logins', 'Sign-ins'], ['activity', 'Daily activity']].map(([k, l]) => html`<a href="#/system?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`)}</div>`;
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
