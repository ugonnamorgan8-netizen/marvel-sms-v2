import { html, raw, icon, get, post, qs, naira, dateShort, dateTime, ago, badge, flags, table, field, modal, acts, forms, toast, empty, cap, askReason } from '../core.js';
import { S, can, go } from '../state.js';
import { refreshBadges } from '../app.js';

// ═════════ Approvals ═════════
const TYPE = { charge_discount: 'Discount', charge_void: 'Remove charge', payment_void: 'Void receipt' };

export async function approvals(ctx) {
  const rows = await get('/approvals');
  if (!ctx.isCurrent()) return;
  const decide = can('approvals.decide');
  const pending = rows.filter((a) => a.status === 'pending');
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Approvals</h1><p>${decide ? 'Sensitive actions staff have asked you to approve' : 'Requests you have sent to the CEO'}</p></div></div>
    <div class="callout small" style="margin-bottom:14px">${icon('shield')}<div>Discounts, removing charges and voiding receipts can't be done by staff alone — they wait here for the CEO. Every decision is permanently logged.</div></div>
    ${pending.length ? html`<h3 style="margin:4px 4px 10px">Waiting (${pending.length})</h3><div class="stack" style="margin-bottom:20px">${pending.map((a) => html`<div class="card stack">
      <div class="row between"><span class="badge warn">${TYPE[a.type] || cap(a.type)}</span><span class="tiny muted">${ago(a.created_at)}</span></div>
      <b>${a.summary}</b><div class="small"><span class="muted">Reason:</span> ${a.reason || '—'}</div>
      <div class="small muted">Requested by ${a.requested_by_name} (${cap(a.requested_by_role)})</div>
      ${decide ? html`<div class="row"><button class="btn sm danger" data-act="reject" data-id="${a.id}">Reject</button><button class="btn sm ok" data-act="approve" data-id="${a.id}">${icon('check')} Approve</button></div>` : ''}</div>`)}</div>` : html`<div class="card" style="margin-bottom:20px">${empty('Nothing waiting', '', 'check2')}</div>`}
    <h3 style="margin:4px 4px 10px">History</h3>
    <div class="card pad0">${table([
      { label: 'Request', primary: true, render: (a) => html`<div><b>${a.summary}</b><div class="tiny muted">${TYPE[a.type] || a.type} · ${a.reason || ''}</div></div>` },
      { label: 'By', render: (a) => a.requested_by_name },
      { label: 'Date', render: (a) => dateShort(a.created_at) },
      { label: 'Decision', render: (a) => html`${badge(a.status)}${a.decided_by_name ? html`<div class="tiny muted">${a.decided_by_name}${a.decision_note ? ': ' + a.decision_note : ''}</div>` : ''}` },
    ], rows.filter((a) => a.status !== 'pending'), { emptyMsg: 'No decisions yet' })}</div>`);
  const go2 = async (id, decision, note) => { await post(`/approvals/${id}/decide`, { decision, note }); toast(decision === 'approved' ? 'Approved' : 'Rejected', 'ok'); refreshBadges(); ctx.reload(); };
  acts(ctx.el, {
    approve: (t) => go2(t.dataset.id, 'approved'),
    reject: async (t) => { const note = await askReason('Reject request', '', { ok: 'Reject', label: 'Note to staff', min: 2 }); if (note) go2(t.dataset.id, 'rejected', note); },
  });
}

// ═════════ Oversight (CEO anti-fraud console) ═════════
export async function oversight(ctx) {
  const d = await get('/oversight');
  if (!ctx.isCurrent()) return;
  const section = (title, ic, tone, count, body, help) => html`<div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>${icon(ic)} ${title}</h3>${count ? html`<span class="badge ${tone}">${count}</span>` : html`<span class="badge ok">Clear</span>`}</div>
    ${help ? html`<p class="small muted" style="padding:0 16px 10px">${help}</p>` : ''}${body}</div>`;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Oversight</h1><p>Everything that could signal mistakes or fraud, in one place.</p></div>
      <div class="row"><a class="btn sm" href="#/audit">${icon('eye')} Full audit trail</a><a class="btn sm primary" href="#/payments?unreconciled=1">${icon('bank')} Reconcile bank</a></div></div>
    <div class="grid g4" style="margin-bottom:14px">
      <a class="stat ${d.flagged.length ? 'alert' : ''}" href="#/payments?flagged=1"><div class="lbl">Flagged payments</div><div class="val">${d.flagged.length}</div></a>
      <div class="stat ${d.disputes.length ? 'alert' : ''}"><div class="lbl">Disputed lessons</div><div class="val">${d.disputes.length}</div></div>
      <div class="stat ${d.unverified.length ? 'alert' : ''}"><div class="lbl">Unverified lessons</div><div class="val">${d.unverified.length}</div></div>
      <div class="stat"><div class="lbl">Voids & rejections (60d)</div><div class="val">${d.voids.length}</div></div>
    </div>
    ${d.bankChanges.length ? html`<div class="callout warn" style="margin-bottom:14px">${icon('bank')}<div><b>Bank details last changed ${ago(d.bankChanges[0].at)}</b> by ${d.bankChanges[0].actor_name}. Now: ${d.bankChanges[0].details?.after?.bank_name} ${d.bankChanges[0].details?.after?.account_number}. If you didn't do this, change it back and suspend that account.</div></div>` : ''}
    <div class="grid md-g2">
      ${section('Flagged payments', 'flag', 'bad', d.flagged.length, d.flagged.length ? html`<div class="list">${d.flagged.map((p) => html`<a class="item" href="#/payments?open=${p.id}">
        <div class="grow"><div class="row between"><span class="t">${p.student_name}</span><b class="mono">${naira(p.amount)}</b></div>
        <div class="s">${cap(p.method)} · ${p.status} · by ${p.submitted_by_name || 'student'}${p.confirmed_by_name ? ' · confirmed by ' + p.confirmed_by_name : ''}</div>
        <div class="row wrap" style="gap:4px;margin-top:4px">${flags(p.flags)}</div></div></a>`)}</div>` : '', 'Cash, duplicate receipts or references, back-dated or oversized payments that are not yet matched to the bank.')}
      ${section('Staff activity (7 days)', 'users', 'info', d.staffActivity.length, d.staffActivity.length ? table([
        { label: 'Staff', primary: true, render: (r) => html`<b>${r.actor_name}</b> <span class="tiny muted">${cap(r.actor_role)}</span>` },
        { label: 'Actions', cls: 'num', key: 'actions' },
        { label: 'Payment actions', cls: 'num', key: 'payment_actions' },
        { label: 'Sensitive', cls: 'num', render: (r) => (r.sensitive ? html`<span class="badge warn">${r.sensitive}</span>` : '0') },
      ], d.staffActivity) : '', 'Sensitive = rejections, voids, discounts and removed charges.')}
      ${section('Disputed lessons', 'alert', 'bad', d.disputes.length, d.disputes.length ? html`<div class="list">${d.disputes.map((t) => html`<div class="item"><div class="grow"><div class="t">${t.student_name} <span class="muted small">vs ${t.instructor_name}</span></div>
        <div class="s">${dateShort(t.scheduled_at)} · “${t.student_feedback}”</div></div></div>`)}</div>` : '', 'The student says a lesson the instructor marked complete never happened.')}
      ${section('Lessons never confirmed by student', 'clock', 'warn', d.unverified.length, d.unverified.length ? html`<div class="list">${d.unverified.map((t) => html`<div class="item"><div class="grow"><div class="t">${t.student_name}</div><div class="s">Instructor ${t.instructor_name} · completed ${dateShort(t.completed_at)}</div></div></div>`)}</div>` : '', 'A pattern here can mean lessons are being logged that did not take place.')}
      ${section('Voided & rejected payments', 'x', 'warn', d.voids.length, d.voids.length ? table([
        { label: 'Student', primary: true, key: 'student_name' }, { label: 'Amount', cls: 'num', render: (p) => naira(p.amount) },
        { label: 'Status', render: (p) => badge(p.status) }, { label: 'By', render: (p) => p.by_name || '—' }, { label: 'Reason', render: (p) => html`<span class="small">${p.reason}</span>` },
      ], d.voids) : '')}
      ${section('Discounts (60 days)', 'receipt', 'info', d.discounts.length, d.discounts.length ? table([
        { label: 'Student', primary: true, key: 'student_name' }, { label: 'Amount', cls: 'num', render: (c) => naira(-c.amount) },
        { label: 'By', key: 'by_name' }, { label: 'Status', render: (c) => badge(c.status) },
      ], d.discounts) : '')}
      ${section('After-hours staff actions', 'moon', 'warn', d.afterHours.length, d.afterHours.length ? html`<div class="list">${d.afterHours.map((a) => html`<div class="item"><div class="grow"><div class="t small">${a.actor_name} · ${a.action}</div><div class="s tiny">${dateTime(a.at)} · ${a.entity || ''} ${a.entity_id || ''}</div></div></div>`)}</div>` : '', 'Actions by staff outside the working hours set in Settings.')}
      ${section('Failed sign-ins (7 days)', 'lock', 'warn', d.failedLogins.length, d.failedLogins.length ? html`<div class="list">${d.failedLogins.map((l) => html`<div class="item"><div class="grow"><div class="t small">${l.username}</div><div class="s tiny">${dateTime(l.at)} · ${cap(l.reason)} · ${l.ip}</div></div></div>`)}</div>` : '', 'Repeated failures on one account can mean someone is guessing a password. Accounts lock after 5 attempts.')}
    </div>`);
}

// ═════════ Audit trail ═════════
export async function auditTrail(ctx) {
  const q = ctx.query;
  const rows = await get('/audit' + qs({ q: q.q, from: q.from, to: q.to, actor_id: q.actor_id }));
  if (!ctx.isCurrent()) return;
  let all = rows;
  const render = () => html`${all.map((r) => html`<div class="item" style="align-items:flex-start">
      <div class="lead ${/void|reject|discount|bank|suspend|backup|maintenance|disput/.test(r.action) ? 'bad' : /confirm|approved|created/.test(r.action) ? 'ok' : ''}" style="width:34px;height:34px">${icon(r.action.startsWith('payment') ? 'wallet' : r.action.startsWith('session') ? 'calendar' : r.action.startsWith('student') ? 'user' : r.action.startsWith('staff') ? 'users' : r.action.startsWith('settings') ? 'settings' : 'eye', 'sm')}</div>
      <div class="grow"><div class="row between wrap"><span class="t small">${r.action}</span><span class="tiny faint">${dateTime(r.at)}</span></div>
      <div class="s tiny">${r.actor_name} (${cap(r.actor_role)})${r.entity ? ` · ${r.entity} #${r.entity_id || ''}` : ''}${r.ip ? ' · ' + r.ip : ''}</div>
      ${r.details && Object.keys(r.details).length ? html`<details class="tiny" style="margin-top:4px"><summary class="muted" style="cursor:pointer">Details</summary><pre style="white-space:pre-wrap;word-break:break-word;background:var(--surface-2);padding:8px;border-radius:8px;margin:6px 0 0">${JSON.stringify(r.details, null, 2)}</pre></details>` : ''}
      <div class="tiny faint mono" style="margin-top:2px">#${r.id} · ${r.hash.slice(0, 16)}…</div></div></div>`)}`;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Audit trail</h1><p>Every change, by everyone — including the developer. Entries can't be edited or deleted.</p></div>
      <button class="btn" data-act="verify">${icon('shield')} Verify integrity</button></div>
    <div id="verify"></div>
    <form class="filters" data-form="f"><div class="search">${icon('search')}<input class="input" name="q" value="${q.q || ''}" placeholder="Search action, person or details"></div>
      <input class="input" type="date" name="from" value="${q.from || ''}"><input class="input" type="date" name="to" value="${q.to || ''}"><button class="btn sm" type="submit">Filter</button></form>
    <div class="card pad0"><div class="list" id="rows">${rows.length ? render() : empty('No entries')}</div></div>
    ${rows.length === 100 ? html`<button class="btn block" style="margin-top:12px" data-act="more">Load older</button>` : ''}`);
  forms(ctx.el, { f: (d) => go('/audit' + qs(d)) });
  acts(ctx.el, {
    verify: async (t) => {
      const r = await get('/audit/verify');
      ctx.el.querySelector('#verify').innerHTML = String(r.ok
        ? html`<div class="callout ok" style="margin-bottom:14px">${icon('shield')}<div><b>Audit trail intact.</b> All ${r.checked} entries verified — nothing has been altered or removed.</div></div>`
        : html`<div class="callout bad" style="margin-bottom:14px">${icon('alert')}<div><b>Tampering detected at entry #${r.brokenAt}.</b> The audit log was modified outside the app. Contact your developer and preserve a database backup immediately.</div></div>`);
    },
    more: async (t) => {
      const older = await get('/audit' + qs({ q: q.q, from: q.from, to: q.to, actor_id: q.actor_id, before: all[all.length - 1].id }));
      all = all.concat(older);
      ctx.el.querySelector('#rows').innerHTML = String(render());
      if (older.length < 100) t.remove();
    },
  });
}
