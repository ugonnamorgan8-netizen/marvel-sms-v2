// Developer tools on the System page: Commands (backend jobs without a code editor) and Database
// (browse, search and edit records; read-only query box). Changes need the developer's 4-digit PIN,
// are written to the audit trail and the CEO is told.
import { html, icon, get, post, put, badge, table, field, modal, acts, forms, toast, num, dateTime, openDoc, confirmBox } from '../core.js';

const pinField = () => field('Your 4-digit PIN', 'pin', { type: 'password', required: true, attrs: 'inputmode="numeric" pattern="[0-9]{4}" maxlength="4" minlength="4" autocomplete="off"', placeholder: '••••', hint: 'The same PIN you use to delete accounts (System → Accounts).' });
const short = (v, n = 60) => {
  if (v === null || v === undefined) return html`<span class="muted">—</span>`;
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
};
const asText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));

// ───────────────────────── Commands ─────────────────────────
export async function commands(ctx, top) {
  const s = await get('/dev/tools', { fresh: true });
  if (!ctx.isCurrent()) return;
  const CMDS = [
    { cmd: 'migrate', icon: 'database', title: 'Update database structure', pin: true, off: !s.can_migrate,
      text: 'Applies the latest database structure (safe to repeat) and refreshes database permissions. Every deploy already does this; use it if a deploy\'s build step failed or after restoring a database branch.',
      note: s.last_migrate ? `Last run ${dateTime(s.last_migrate.at)} by ${s.last_migrate.actor_name}` : 'Not run from here yet' },
    { cmd: 'jobs', icon: 'refresh', title: 'Run daily jobs', text: 'Overdue reminders, lesson follow-ups, auto-closing forgotten clock-outs and clean-up. Normally runs every morning.' },
    { cmd: 'attendance', icon: 'mappin', title: 'Send due spot checks now', count: s.due_checks, text: 'Sends any attendance spot checks that are due. Normally sent every 5 minutes by the scheduler.' },
    { cmd: 'receipts', icon: 'scan', title: 'Re-read unread receipts', count: s.unread_receipts, text: 'Reads the amount on pending receipts that weren\'t read yet (up to 8 at a time).' },
    { cmd: 'unlock', icon: 'lock', title: 'Clear sign-in lockouts', count: s.locked_accounts + s.rate_limits, text: `Unlocks accounts locked by wrong passwords (${s.locked_accounts} now) and clears too-many-requests blocks (${s.rate_limits} now).` },
    { cmd: 'testpush', icon: 'bell', title: 'Send me a test notification', text: 'Checks that push notifications reach your phone.' },
    { cmd: 'backup', icon: 'download', title: 'Download backup', text: 'All records as one file (no password hashes or uploaded files). The CEO is notified.' },
  ];
  ctx.el.innerHTML = String(html`${top}<p class="small muted" style="margin:0 0 12px">Backend jobs you'd otherwise run from the code editor. Each run is written to the audit trail. Maintenance mode is on the Health tab.</p>
    <div class="grid md-g2">${CMDS.map((c) => html`<div class="card stack">
      <div class="card-head" style="margin:0"><h3>${icon(c.icon)} ${c.title}</h3>${c.count ? badge('pending', String(c.count)) : ''}</div>
      <p class="small muted" style="margin:0">${c.text}</p>${c.note ? html`<p class="tiny muted" style="margin:0">${c.note}</p>` : ''}
      ${c.off ? html`<p class="tiny muted">Not available: MIGRATE_DATABASE_URL isn't set for the running app.</p>` : html`<div><button class="btn sm ${c.pin ? 'danger' : ''}" data-act="run" data-cmd="${c.cmd}">${c.pin ? icon('key', 'sm') : icon('zap', 'sm')} Run</button></div>`}
    </div>`)}</div>`);
  acts(ctx.el, {
    run: async (t) => {
      const c = CMDS.find((x) => x.cmd === t.dataset.cmd);
      if (c.cmd === 'backup') return openDoc('/system/backup');
      if (c.cmd === 'jobs') { await post('/system/run-jobs', {}, { noQueue: true }); toast('Daily jobs completed', 'ok'); return ctx.reload(); }
      let body = {};
      if (c.pin) {
        const d = await modal({ title: c.title, submit: 'Run', tone: 'danger solid', body: html`<div class="form"><p class="small muted">${c.text}</p>${pinField()}</div>`, onSubmit: (d, _f, close) => close(d) });
        if (!d) return;
        body = d;
      }
      t.disabled = true;
      try { const r = await post(`/dev/tools/${c.cmd}`, body, { noQueue: true }); toast(r.message, 'ok'); ctx.reload(); }
      finally { t.disabled = false; }
    },
  });
}

// ───────────────────────── Database ─────────────────────────
export async function database(ctx, top) {
  const tbl = ctx.query.table;
  if (tbl) return tableView(ctx, top, tbl);
  const tables = await get('/dev/db/tables', { fresh: true });
  if (!ctx.isCurrent()) return;
  ctx.el.innerHTML = String(html`${top}<div class="stack">
    <div class="card stack"><h3>${icon('code')} Read-only query</h3>
      <p class="small muted" style="margin:0">Runs one SELECT query (up to 500 rows, 8 seconds). It can't change anything, and secret columns (password and PIN hashes, tokens, push keys, file bytes) can't be read. Queries are written to the audit trail.</p>
      <form class="form" data-form="sql">${field('SQL', 'sql', { type: 'textarea', rows: 4, required: true, value: sessionStorage.getItem('devSql') || 'SELECT id, full_name, role, status FROM users ORDER BY id', attrs: 'spellcheck="false" style="font-family:ui-monospace,Consolas,monospace;font-size:13px"' })}
        <div><button class="btn primary sm" type="submit">${icon('zap', 'sm')} Run query</button></div></form>
      <div id="sqlres"></div></div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>${icon('database')} Tables</h3><span class="small muted">Open a table to search or edit it</span></div>${table([
      { label: 'Table', primary: true, render: (x) => html`<b>${x.t.table}</b>` },
      { label: 'Rows', cls: 'num', render: (x) => (x.t.rows == null ? '—' : num(x.t.rows)) },
      { label: 'Editing', render: (x) => (x.t.editable ? badge('active', 'Editable') : html`<span class="badge">View only</span>`) },
    ], tables.map((t, i) => ({ id: i, t })), { onRow: 'open' })}</div></div>`);
  forms(ctx.el, {
    sql: async (d) => {
      sessionStorage.setItem('devSql', d.sql);
      const box = ctx.el.querySelector('#sqlres');
      const r = await post('/dev/db/query', { sql: d.sql }, { noQueue: true });
      box.innerHTML = String(html`<p class="tiny muted">${r.rows.length} row${r.rows.length === 1 ? '' : 's'}${r.truncated ? ' (first 500 shown)' : ''} · ${r.ms} ms</p>
        ${r.rows.length ? html`<div class="scroll-x"><table class="tbl"><thead><tr>${r.columns.map((c) => html`<th>${c}</th>`)}</tr></thead>
          <tbody>${r.rows.map((row) => html`<tr>${row.map((v) => html`<td style="white-space:nowrap">${short(v, 80)}</td>`)}</tr>`)}</tbody></table></div>` : ''}`);
    },
  });
  acts(ctx.el, { open: (t) => { location.hash = `#/system?tab=db&table=${encodeURIComponent(tables[+t.dataset.id].table)}`; } });
}

async function tableView(ctx, top, name) {
  const q = ctx.query.q || '';
  const offset = +ctx.query.offset || 0;
  const t = await get(`/dev/db/rows/${encodeURIComponent(name)}?limit=50&offset=${offset}${q ? '&q=' + encodeURIComponent(q) : ''}`, { fresh: true });
  if (!ctx.isCurrent()) return;
  const shown = t.columns.filter((c) => !c.hidden);
  const link = (o) => `#/system?tab=db&table=${encodeURIComponent(name)}${q ? '&q=' + encodeURIComponent(q) : ''}${o ? '&offset=' + o : ''}`;
  ctx.el.innerHTML = String(html`${top}<div class="stack">
    <div class="row wrap" style="gap:8px;align-items:center"><a class="btn sm" href="#/system?tab=db">${icon('back', 'sm')} Tables</a>
      <h2 style="margin:0">${t.name}</h2>${t.editable ? badge('active', 'Editable') : html`<span class="badge">View only</span>`}<span class="small muted">${num(t.total)} row${t.total === 1 ? '' : 's'}</span></div>
    ${t.editable ? html`<p class="small muted" style="margin:0">Tap a row to edit it. Grey fields are kept by the app and can't be edited. Saving needs your PIN; the CEO is told and the change goes in the audit trail.</p>`
      : html`<div class="callout info">${icon('info')}<div>${t.why_readonly}</div></div>`}
    <form class="row wrap" data-form="search" style="gap:8px"><input class="input grow" name="q" value="${q}" placeholder="Search every column" aria-label="Search">
      <button class="btn sm" type="submit">${icon('search', 'sm')} Search</button>${q ? html`<a class="btn sm ghost" href="${link(0)}">Clear</a>` : ''}</form>
    <div class="card pad0">${t.rows.length ? html`<div class="scroll-x"><table class="tbl"><thead><tr>${shown.map((c) => html`<th>${c.name}</th>`)}</tr></thead>
      <tbody>${t.rows.map((r, i) => html`<tr class="click" data-act="row" data-i="${i}">${shown.map((c) => html`<td style="white-space:nowrap">${short(r[c.name], 40)}</td>`)}</tr>`)}</tbody></table></div>`
      : html`<p class="small muted" style="padding:16px">${q ? 'Nothing matches that search.' : 'This table is empty.'}</p>`}</div>
    <div class="row between">${offset > 0 ? html`<a class="btn sm" href="${link(Math.max(0, offset - t.limit))}">${icon('back', 'sm')} Newer</a>` : html`<span></span>`}
      <span class="small muted">${t.rows.length ? `${offset + 1}–${offset + t.rows.length} of ${num(t.total)}` : ''}</span>
      ${t.more ? html`<a class="btn sm" href="${link(offset + t.limit)}">Older ${icon('chevron', 'sm')}</a>` : html`<span></span>`}</div></div>`);
  forms(ctx.el, { search: (d) => { location.hash = `#/system?tab=db&table=${encodeURIComponent(name)}${d.q ? '&q=' + encodeURIComponent(d.q) : ''}`; } });
  acts(ctx.el, { row: (el) => editRow(ctx, t, t.rows[+el.dataset.i]) });
}

async function editRow(ctx, t, row) {
  const long = (c) => ['jsonb', 'json'].includes(c.type) || (typeof row[c.name] === 'string' && row[c.name].length > 70) || ['text'].includes(c.type) && /notes|message|body|description|stack|raw|explanation|feedback/.test(c.name);
  const input = (c) => {
    const v = asText(row[c.name]);
    const label = html`${c.name} <span class="tiny muted">${c.type}${c.nullable ? ', can be empty' : ''}</span>`;
    if (c.hidden) return html`<label class="field"><span>${label}</span><input class="input" value="•••• hidden" readonly disabled></label>`;
    if (c.locked) return html`<label class="field"><span>${label}</span>${long(c) ? html`<textarea class="input" rows="3" readonly disabled>${v}</textarea>` : html`<input class="input" value="${v}" readonly disabled>`}</label>`;
    if (c.type === 'bool') return html`<label class="field"><span>${label}</span><select class="input" name="${c.name}">${['true', 'false'].map((o) => html`<option value="${o}" ${v === o ? 'selected' : ''}>${o}</option>`)}${c.nullable ? html`<option value="" ${v === '' ? 'selected' : ''}>(empty)</option>` : ''}</select></label>`;
    return html`<label class="field"><span>${label}</span>${long(c) ? html`<textarea class="input" name="${c.name}" rows="${['jsonb', 'json'].includes(c.type) ? 6 : 3}" spellcheck="false">${v}</textarea>` : html`<input class="input" name="${c.name}" value="${v}">`}</label>`;
  };
  await modal({
    title: `${t.name} #${row[t.pk]}`, wide: true, submit: t.editable ? 'Save changes' : undefined, tone: 'danger solid', cancel: t.editable ? 'Cancel' : 'Close',
    foot: t.editable ? undefined : html`<div class="modal-foot"><button type="button" class="btn" data-act="__close">Close</button></div>`,
    body: html`<div class="form">${t.columns.map(input)}${t.editable ? pinField() : ''}</div>`,
    onSubmit: async (d, _f, close) => {
      const changes = {};
      for (const c of t.columns) {
        if (c.locked || c.hidden || !(c.name in d)) continue;
        const was = asText(row[c.name]);
        if (d[c.name] === was) continue;
        if (['jsonb', 'json'].includes(c.type) && d[c.name] && was) { try { if (JSON.stringify(JSON.parse(d[c.name])) === JSON.stringify(JSON.parse(was))) continue; } catch { /* server reports bad JSON */ } }
        changes[c.name] = d[c.name] === '' && c.nullable ? null : d[c.name];
      }
      if (!Object.keys(changes).length) { toast('Nothing changed'); return close(false); }
      if (!(await confirmBox('Save this change?', `${Object.keys(changes).join(', ')} in ${t.name} #${row[t.pk]} will be changed. The CEO is told.`, { ok: 'Save', tone: 'danger solid' }))) return;
      await put(`/dev/db/rows/${encodeURIComponent(t.name)}/${encodeURIComponent(row[t.pk])}`, { pin: d.pin, changes }, { noQueue: true });
      toast('Record saved', 'ok'); close(true); ctx.reload();
    },
  });
}
