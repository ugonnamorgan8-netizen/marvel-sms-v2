import { html, raw, icon, get, post, qs, naira, dateF, dateShort, dateTime, ago, badge, flags, FLAG_LABEL, table, field, fileField, wireUploads, modal, acts, forms, toast, empty, cap, todayISO, askReason, confirmBox, openDoc } from '../core.js';
import { S, can, go } from '../state.js';

const FLAG_HELP = {
  cash: 'Paid in cash — confirm the cash is physically in the school safe or banked.',
  no_proof: 'No receipt or bank alert was attached.',
  large: 'Above the large-payment limit — CEO must confirm.',
  backdated: 'Payment date is much older than when it was recorded.',
  future_date: 'Payment date is in the future.',
  duplicate_reference: 'Another payment already uses this bank reference.',
  duplicate_proof: 'The exact same receipt image was used for another payment.',
  overpayment: 'Amount is more than the student owes.',
  after_hours: 'Confirmed outside working hours.',
  not_on_statement: 'Confirmed from a bank alert, but this transaction is not on the bank statement that was imported. Check it in the bank app.',
  amount_from_receipt: 'The amount typed did not match the receipt, so the amount on the receipt was recorded.',
  receipt_unread: "The receipt couldn't be read automatically. Check the amount on it yourself.",
  corrected: 'The CEO corrected the amount of an earlier receipt.',
};

/** What the automatic receipt check found, in words staff can act on. */
function receiptNote(p) {
  if (!p.proof_id) return '';
  const read = ['labelled', 'headline', 'only'].includes(p.receipt_read);
  if (read && p.claimed_amount != null && Math.abs(p.claimed_amount - p.amount) >= 0.01) {
    return html`<div class="callout warn">${icon('scan')}<div><b>Receipt shows ${naira(p.receipt_amount)}.</b> The student typed ${naira(p.claimed_amount)}, so ${naira(p.amount)} was recorded. Look at the receipt below before confirming.</div></div>`;
  }
  if (read) return html`<div class="callout ok small">${icon('check')}<div>Receipt check: the receipt shows ${naira(p.receipt_amount)}, which matches.</div></div>`;
  if (p.receipt_read === 'unreadable') return html`<div class="callout warn small">${icon('alert')}<div>The receipt couldn't be read automatically. Check the amount on it yourself before confirming.</div></div>`;
  if (p.receipt_read === 'not_image') return html`<div class="callout small">${icon('info')}<div>PDF receipt: check the amount on it yourself before confirming.</div></div>`;
  if (p.status === 'pending') return html`<div class="callout small">${icon('info')}<div>Reading the receipt… reopen this payment in a moment to see what it shows.</div></div>`;
  return '';
}

// ═════════ Staff: payments queue ═════════
const VIEWS = [['pending', 'To verify'], ['confirmed', 'Confirmed'], ['flagged', 'Flagged'], ['unreconciled', 'Unreconciled'], ['all', 'All']];

export async function list(ctx) {
  const q = ctx.query;
  if (q.tab === 'bank') return bankFeed(ctx);
  const v = q.unreconciled ? 'unreconciled' : q.flagged ? 'flagged' : q.status || (q.open ? 'all' : 'pending');
  const filter = v === 'unreconciled' ? { unreconciled: 1 } : v === 'flagged' ? { flagged: 1 } : v === 'all' ? {} : { status: v };
  const rows = await get('/payments' + qs({ ...filter, q: q.q }));
  if (!ctx.isCurrent()) return;
  const ceo = can('payments.reconcile');
  const reconciling = v === 'unreconciled' && ceo;
  const total = rows.reduce((a, p) => a + (['confirmed', 'pending'].includes(p.status) ? p.amount : 0), 0);
  const link = (k) => (k === 'unreconciled' ? '#/payments?unreconciled=1' : k === 'flagged' ? '#/payments?flagged=1' : `#/payments?status=${k}`);

  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Payments</h1><p>${rows.length} payment${rows.length === 1 ? '' : 's'} · ${naira(total)}</p></div>
      <div class="row">${can('payments.view') ? html`<button class="btn sm" data-act="dayclose">${icon('file')} Day close</button>` : ''}
      ${can('payments.record') ? html`<button class="btn primary" data-act="record">${icon('plus')} Record payment</button>` : ''}</div></div>
    <form class="filters" data-form="search"><div class="search">${icon('search')}<input class="input" name="q" value="${q.q || ''}" placeholder="Student, receipt no. or bank reference"></div>
      <div class="seg">${VIEWS.filter(([k]) => k !== 'unreconciled' || ceo).map(([k, l]) => html`<a href="${link(k)}" class="${v === k ? 'on' : ''}">${l}</a>`)}<a href="#/payments?tab=bank">${icon('zap', 'sm')} Bank feed</a></div></form>
    ${reconciling ? html`<div class="callout brand" style="margin-bottom:14px">${icon('bank')}<div class="grow"><b>Bank reconciliation.</b> Open your bank app, find each payment below in the statement, tick it, then press “Mark as matched”. Anything you cannot find in the bank is a red flag.
      <div class="row wrap" style="margin-top:10px"><button class="btn sm primary" data-act="reconcile" disabled id="recbtn">Mark as matched</button><span class="small" id="recsum"></span></div></div></div>` : ''}
    <div class="card pad0">${table([
      ...(reconciling ? [{ label: '', render: (p) => html`<input type="checkbox" class="rec" value="${p.id}" data-amt="${p.amount}" style="width:20px;height:20px;accent-color:var(--brand)">` }] : []),
      { label: 'Student', primary: true, render: (p) => html`<div><div style="font-weight:600">${p.student_name}</div><div class="tiny muted">${p.student_code}</div></div>` },
      { label: 'Amount', cls: 'num', render: (p) => html`<b>${naira(p.amount)}</b>` },
      { label: 'Method', render: (p) => cap(p.method) },
      { label: 'Paid on', render: (p) => dateShort(p.paid_on) },
      { label: 'Reference', render: (p) => p.bank_reference || p.receipt_no || '—' },
      { label: 'Status', render: (p) => html`<div class="row wrap" style="gap:4px;justify-content:flex-end">${badge(p.status)}${p.status === 'confirmed' && !p.reconciled_at ? html`<span class="badge">Unmatched</span>` : ''}${flags(p.flags)}</div>` },
      { label: '', render: (p) => html`<button class="btn xs ghost" data-act="open" data-id="${p.id}">View</button>` },
    ], rows, { emptyMsg: v === 'pending' ? 'Nothing to verify' : 'No payments', emptyText: v === 'pending' ? 'New student payments will appear here.' : '' })}</div>`);

  if (reconciling) {
    ctx.el.addEventListener('change', () => {
      const ticks = [...ctx.el.querySelectorAll('.rec:checked')];
      ctx.el.querySelector('#recbtn').disabled = !ticks.length;
      ctx.el.querySelector('#recsum').textContent = ticks.length ? `${ticks.length} selected · ${naira(ticks.reduce((a, t) => a + +t.dataset.amt, 0))}` : '';
    });
  }
  acts(ctx.el, {
    open: async (t) => { if (await paymentDetail(+t.dataset.id)) ctx.reload(); },
    record: async () => { if (await recordPayment()) ctx.reload(); },
    dayclose: () => openDoc('/reports/day-close.pdf'),
    reconcile: async () => {
      const ids = [...ctx.el.querySelectorAll('.rec:checked')].map((x) => +x.value);
      if (!(await confirmBox('Mark as matched?', `You confirm ${ids.length} payment(s) appear in the school bank statement.`, { ok: 'Yes, matched' }))) return;
      const r = await post('/payments/reconcile', { ids });
      toast(`${r.reconciled} payment(s) reconciled`, 'ok');
      ctx.reload();
    },
  });
  forms(ctx.el, { search: (d) => go('/payments' + qs({ q: d.q, status: q.status, flagged: q.flagged, unreconciled: q.unreconciled })) });
  if (q.open) { const changed = await paymentDetail(+q.open); history.replaceState(null, '', '#/payments' + qs({ status: q.status })); if (changed) ctx.reload(); }
}

export async function paymentDetail(id) {
  const p = await get(`/payments/${id}`);
  const s = S.me;
  const pending = p.status === 'pending';
  const mineSubmitted = p.submitted_by === s.id && s.role !== 'ceo';
  const canConfirm = can('payments.confirm') && pending && !mineSubmitted;
  let changed = false;
  await modal({
    title: `${naira(p.amount)} · ${p.student_name}`, wide: true,
    body: html`<div class="stack">
      <div class="row wrap" style="gap:6px">${badge(p.status)}${p.receipt_no ? html`<span class="badge brand">${p.receipt_no}</span>` : ''}${p.reconciled_at ? html`<span class="badge ok">Matched to bank by ${p.reconciled_by_name}</span>` : ''}${p.payment_type === 'part' ? html`<span class="badge info">Part payment</span>` : ''}</div>
      ${receiptNote(p)}
      ${p.flags.length ? html`<div class="callout warn">${icon('flag')}<div class="stack tight">${p.flags.map((f) => html`<div><b>${FLAG_LABEL[f] || f}:</b> ${FLAG_HELP[f] || ''}</div>`)}</div></div>` : ''}
      ${mineSubmitted && pending ? html`<div class="callout">${icon('info')}<div>You recorded this payment, so someone else must confirm it (segregation of duties).</div></div>` : ''}
      ${pending && !mineSubmitted && can('payments.record') && !can('payments.confirm') ? html`<div class="callout">${icon('info')}<div>Waiting for the CEO, or someone the CEO has chosen, to confirm this payment.</div></div>` : ''}
      <div class="kv k3">
        ${[['Student', `${p.student_name} (${p.student_code})`], ['Amount', naira(p.amount, 2)], ['Method', cap(p.method)], ['Paid on', dateF(p.paid_on)], ['Name on transfer', p.payer_name], ['Bank reference', p.bank_reference],
          ['Purpose', p.purpose], ['Submitted', `${p.submitted_via === 'student' ? 'By student' : 'By ' + (p.submitted_by_name || 'staff')} · ${dateTime(p.created_at)}`], [p.status === 'rejected' ? 'Rejected by' : 'Confirmed by', p.confirmed_by_name ? `${p.confirmed_by_name} · ${dateTime(p.confirmed_at)}` : '—']]
          .concat(p.claimed_amount != null && Math.abs(p.claimed_amount - p.amount) >= 0.01 ? [['Amount the student typed', naira(p.claimed_amount, 2)]] : [])
          .map(([k, v]) => html`<div><span>${k}</span><b>${v || '—'}</b></div>`)}</div>
      ${p.note ? html`<p class="small muted">Note: ${p.note}</p>` : ''}
      ${p.reject_reason ? html`<div class="callout bad">${icon('x')}<div>Rejected: ${p.reject_reason}</div></div>` : ''}
      ${p.void_reason ? html`<div class="callout bad">${icon('x')}<div>Voided: ${p.void_reason}</div></div>` : ''}
      ${p.proof_id ? html`<div><div class="small muted" style="margin-bottom:6px">Receipt / proof</div>${p.proof_mime === 'application/pdf'
        ? html`<a class="btn sm" href="/api/uploads/${p.proof_id}" target="_blank">${icon('file')} Open attached PDF</a>`
        : html`<a href="/api/uploads/${p.proof_id}" target="_blank"><img src="/api/uploads/${p.proof_id}" alt="Payment proof" style="max-width:100%;max-height:420px;border-radius:12px;border:1px solid var(--border)"></a>`}</div>` : ''}
      ${p.history?.length ? html`<div><div class="small muted" style="margin-bottom:6px">History</div><div class="stack tight small">${p.history.map((h) => html`<div class="row"><span class="faint tiny" style="width:110px">${dateTime(h.at)}</span><span><b>${h.actor_name}</b> ${h.action.replace('payment.', '')}</span></div>`)}</div></div>` : ''}
    </div>`,
    foot: html`<div class="modal-foot" style="flex-wrap:wrap">
      ${p.status === 'confirmed' ? html`<button type="button" class="btn" data-act="receipt">${icon('download')} Receipt</button>` : ''}
      ${p.status === 'confirmed' && s.role === 'ceo' ? html`<button type="button" class="btn" data-act="correct">${icon('pen')} Correct amount</button>` : ''}
      ${p.status === 'confirmed' && can('payments.record') ? html`<button type="button" class="btn danger" data-act="void">Void</button>` : ''}
      ${canConfirm ? html`<button type="button" class="btn danger" data-act="reject">Reject</button><button type="button" class="btn ok" data-act="confirm">${icon('check')} Confirm received</button>` : ''}
      ${!canConfirm && p.status !== 'confirmed' ? html`<button type="button" class="btn" data-act="__close">Close</button>` : ''}</div>`,
    acts: {
      receipt: () => openDoc(`/payments/${id}/receipt`),
      confirm: async (_t, _e, close) => {
        const msg = p.method === 'cash' ? 'Confirm you have physically received this cash.' : `Confirm ${naira(p.amount)} has arrived in the school bank account. Check your bank app or alert first.`;
        const extra = s.role === 'ceo' ? html`<label class="check" style="margin-top:12px"><input type="checkbox" name="rec" checked> I've also matched it to the bank statement</label>` : '';
        const r = await modal({ title: 'Confirm payment', submit: 'Confirm', tone: 'ok', body: html`<p class="muted">${msg}</p>
          ${field('Amount received (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01', value: p.amount, hint: 'Change it if the receipt or the bank shows a different amount. Anything less than what is owed is recorded as a part payment.' })}${extra}`, onSubmit: (d, _f, c) => c(d) });
        if (!r) return;
        const out = await post(`/payments/${id}/confirm`, { reconciled: !!r.rec, amount: Number(r.amount) });
        toast(`Confirmed ${naira(out.amount)} · receipt ${out.receipt_no}`, 'ok');
        changed = true; close();
      },
      reject: async (_t, _e, close) => {
        const reason = await askReason('Reject payment', 'The student will see this reason.', { ok: 'Reject' });
        if (!reason) return;
        await post(`/payments/${id}/reject`, { reason });
        toast('Payment rejected', 'ok'); changed = true; close();
      },
      correct: async (_t, _e, close) => {
        const r = await modal({ title: 'Correct the amount', submit: 'Issue corrected receipt', body: html`<p class="small muted">Confirmed receipts can't be edited. Receipt ${p.receipt_no} (${naira(p.amount)}) will be voided and a new receipt issued for the correct amount. The student is told their new balance.</p>
          ${field('Correct amount (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01', value: p.receipt_amount || '' })}
          ${field('Reason', 'reason', { required: true, placeholder: 'e.g. Receipt shows ₦40,000, not ₦90,000' })}`, onSubmit: (d, _f, c) => c(d) });
        if (!r) return;
        const out = await post(`/payments/${id}/correct`, { amount: Number(r.amount), reason: r.reason });
        toast(`Corrected · new receipt ${out.receipt_no} for ${naira(out.amount)}`, 'ok'); changed = true; close();
      },
      void: async (_t, _e, close) => {
        const reason = await askReason('Void receipt', s.role === 'ceo' ? 'This cancels the receipt and adds the amount back to the balance.' : 'This request goes to the CEO for approval.', { ok: s.role === 'ceo' ? 'Void' : 'Request void' });
        if (!reason) return;
        const r = await post(`/payments/${id}/void`, { reason });
        toast(r.pending ? 'Sent to CEO for approval' : 'Receipt voided', 'ok'); changed = true; close();
      },
    },
  });
  return changed;
}

export async function recordPayment(pre = {}) {
  const students = (await get('/students')).filter((s) => s.status === 'active');
  const st = await get('/settings');
  return modal({
    title: 'Record payment', submit: 'Record', wide: true,
    body: html`<div class="form">
      <div class="callout small">${icon('info')}<div>Recorded payments stay <b>pending</b> until a different staff member (or the CEO) confirms the money arrived. The student is notified immediately.</div></div>
      ${field('Student', 'student_id', { type: 'select', required: true, value: pre.student_id, options: [['', 'Select student'], ...students.map((s) => [s.id, `${s.full_name} · ${s.student_code} · owes ${naira(Math.max(0, s.balance))}`])] })}
      <div class="two">${field('Amount (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01' })}
      ${field('Method', 'method', { type: 'select', required: true, value: 'transfer', options: [['transfer', 'Bank transfer'], ['pos', 'POS / card'], ...(st.policy?.allow_cash ? [['cash', 'Cash (flagged for CEO)']] : [])] })}</div>
      <div class="two">${field('Date paid', 'paid_on', { type: 'date', required: true, value: todayISO(), max: todayISO() })}
      ${field('Bank / POS reference', 'bank_reference', { placeholder: 'Session ID or reference' })}</div>
      <div class="two">${field('Payer name', 'payer_name', { placeholder: 'Name on the transfer' })}${field('Purpose', 'purpose', { placeholder: 'e.g. Course fee, licence' })}</div>
      ${fileField('Receipt / bank alert', 'proof_id', { hint: 'Strongly recommended — payments without proof are flagged.' })}
      ${field('Note', 'note', { placeholder: 'Optional' })}</div>`,
    onOpen: (ov) => wireUploads(ov),
    onSubmit: async (d, _f, close) => { const r = await post('/payments', d); if (!r.queued) toast('Payment recorded — awaiting confirmation', 'ok'); close(true); },
  });
}

// ═════════ Staff: bank feed (credits that arrived in the school account) ═════════
const BF_VIEWS = [['unmatched', 'Needs a student'], ['matched', 'Confirmed'], ['', 'All'], ['ignored', 'Ignored'], ['rejected', 'Rejected']];
const BF_SRC = { sms: ['phone', 'SMS'], email: ['mail', 'Email'], statement: ['file', 'Statement'], manual: ['pen', 'Pasted'] };

async function bankFeed(ctx) {
  const q = ctx.query;
  const st = q.status ?? 'unmatched';
  const d = await get('/bank-feed' + qs({ status: st || undefined }), { fresh: true });
  if (!ctx.isCurrent()) return;
  const { rows, stats, feed } = d;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Bank feed</h1><p>Money that arrived in the school account, read from the bank's own alerts</p></div>
      <div class="row">${can('bankfeed.import') ? html`<button class="btn sm" data-act="import">${icon('upload')} Import alerts / statement</button>` : ''}
      <a class="btn sm ghost" href="#/payments">${icon('back')} Payments</a></div></div>
    ${!feed.enabled ? html`<div class="callout warn" style="margin-bottom:14px">${icon('alert')}<div class="grow"><b>Automatic confirmation is off.</b> Payments are still confirmed by hand.
      ${can('bankfeed.setup') ? html` <a href="#/settings?tab=bankfeed">Set it up in two minutes →</a>` : ' Ask the CEO to switch it on in Settings.'}</div></div>` : ''}
    <div class="grid g3" style="margin-bottom:14px">
      <div class="stat ${+stats.unmatched ? 'alert' : ''}"><div class="lbl">Needs a student</div><div class="val">${stats.unmatched}</div><div class="sub">${naira(stats.unmatched_amount)}</div></div>
      <div class="stat"><div class="lbl">Auto-confirmed (7 days)</div><div class="val">${stats.matched_week}</div><div class="sub">${naira(stats.matched_week_amount)}</div></div>
      <div class="stat"><div class="lbl">Last alert</div><div class="val" style="font-size:1.15rem">${stats.last_alert_at ? ago(stats.last_alert_at) : 'None yet'}</div><div class="sub">${feed.enabled ? (feed.auto_confirm ? 'Auto-confirm on' : 'Matched, staff confirm') : 'Feed off'}</div></div>
    </div>
    <div class="filters"><div class="seg">${BF_VIEWS.map(([k, l]) => html`<a href="#/payments?tab=bank&status=${k}" class="${st === k ? 'on' : ''}">${l}</a>`)}</div></div>
    <div class="card pad0">${table([
      { label: 'Amount', primary: true, render: (a) => html`<div><b>${naira(a.amount)}</b><div class="tiny muted">${a.payer || '—'}</div></div>` },
      { label: 'Narration', render: (a) => html`<div class="small" style="max-width:280px;overflow-wrap:anywhere">${a.narration || '—'}${a.student_code ? html` <span class="badge info">${a.student_code}</span>` : ''}</div>` },
      { label: 'When', render: (a) => html`<span title="${dateTime(a.received_at)}">${dateTime(a.txn_at || a.received_at)}</span>` },
      { label: 'From', render: (a) => html`<span class="row" style="gap:4px">${icon((BF_SRC[a.source] || BF_SRC.manual)[0], 'sm')} ${(BF_SRC[a.source] || BF_SRC.manual)[1]}</span>` },
      { label: 'Result', render: (a) => html`<div style="text-align:right">${a.status === 'matched' ? html`<span class="badge ok">${a.receipt_no || 'Confirmed'}</span><div class="tiny muted">${a.student_name || ''}</div>`
          : a.status === 'unmatched' ? html`<span class="badge warn">Needs a student</span>${a.student_name ? html`<div class="tiny muted">Suggested: ${a.student_name}</div>` : ''}`
          : html`${badge(a.status === 'rejected' ? 'rejected' : '', cap(a.status))}`}${a.note ? html`<div class="tiny muted" style="max-width:220px;margin-left:auto">${a.note}</div>` : ''}</div>` },
      { label: '', render: (a) => (a.status === 'unmatched' && can('payments.confirm') ? html`<div class="row" style="gap:6px;justify-content:flex-end"><button class="btn xs primary" data-act="assign" data-id="${a.id}">Assign</button><button class="btn xs ghost" data-act="ignore" data-id="${a.id}">Ignore</button></div>` : html`<button class="btn xs ghost" data-act="raw" data-id="${a.id}">View</button>`) },
    ], rows, { emptyMsg: st === 'unmatched' ? 'All caught up' : 'No alerts here', emptyText: st === 'unmatched' ? 'Every credit that arrived has been matched to a student.' : '' })}</div>`);

  acts(ctx.el, {
    assign: async (t) => { if (await assignAlert(+t.dataset.id)) ctx.reload(); },
    ignore: async (t) => {
      const reason = await askReason('Not a student payment?', 'Say what this money is (e.g. "Rent refund from landlord"). The CEO can see this.', { ok: 'Ignore', label: 'What is it?' });
      if (!reason) return;
      await post(`/bank-feed/${t.dataset.id}/ignore`, { reason }, { noQueue: true });
      toast('Marked as not a student payment', 'ok'); ctx.reload();
    },
    raw: async (t) => {
      const a = await get(`/bank-feed/${t.dataset.id}`, { fresh: true });
      await modal({ title: 'Bank alert', wide: true, body: html`<div class="stack">
        <div class="two"><div><div class="tiny muted">Amount</div><b>${naira(a.amount)}</b></div><div><div class="tiny muted">Status</div>${cap(a.status)}${a.note ? html` · <span class="small">${a.note}</span>` : ''}</div></div>
        <div class="two"><div><div class="tiny muted">Payer</div>${a.payer || '—'}</div><div><div class="tiny muted">Reference</div><span style="overflow-wrap:anywhere">${a.reference || '—'}</span></div></div>
        <div><div class="tiny muted">Exactly as received (${a.source}${a.sender ? ' from ' + a.sender : ''}, ${dateTime(a.received_at)})</div><pre class="rawtext">${a.raw}</pre></div></div>`, cancel: 'Close', submit: null });
    },
    import: async () => { const r = await importAlerts(); if (r) ctx.reload(); },
  });
}

async function assignAlert(id) {
  const a = await get(`/bank-feed/${id}`, { fresh: true });
  const pick = (list) => list.map((s) => html`<label class="pickrow"><input type="radio" name="student_id" value="${s.id}" required>
    <span class="grow"><b>${s.full_name}</b> <span class="tiny muted">${s.student_code}</span>${s.has_pending ? html` <span class="badge info">Reported ${naira(a.amount)}</span>` : ''}</span>
    <span class="tiny muted">${s.balance != null ? 'Owes ' + naira(Math.max(0, s.balance)) : ''}</span></label>`);
  return modal({
    title: `Who paid ${naira(a.amount)}?`, submit: 'Confirm payment', wide: true,
    body: html`<div class="stack">
      <div class="callout small">${icon('bank')}<div><b>${a.payer || 'Unknown sender'}</b> · ${dateTime(a.txn_at || a.received_at)}<div class="tiny muted" style="overflow-wrap:anywhere">${a.narration || ''}</div></div></div>
      <div class="search">${icon('search')}<input class="input" id="bfq" placeholder="Search student name or ID" autocomplete="off"></div>
      <div id="bfpick" class="picklist">${a.suggestions.length ? pick(a.suggestions) : html`<p class="small muted">No obvious match. Search for the student above.</p>`}</div>
      <p class="tiny muted">The bank alert is the proof. A receipt is issued straight away, the student is notified, and the CEO sees who assigned it.</p></div>`,
    onOpen: (ov) => {
      let timer;
      ov.querySelector('#bfq').addEventListener('input', (e) => {
        clearTimeout(timer);
        const v = e.target.value.trim();
        timer = setTimeout(async () => {
          if (v.length < 2) return;
          const rows = await get('/students' + qs({ q: v }), { quiet: true }).catch(() => []);
          ov.querySelector('#bfpick').innerHTML = String(rows.length ? html`${pick(rows.slice(0, 10).map((r) => ({ id: r.id, full_name: r.full_name, student_code: r.student_code, balance: r.balance })))}` : html`<p class="small muted">No student found.</p>`);
        }, 250);
      });
    },
    onSubmit: async (d, _f, close) => {
      const r = await post(`/bank-feed/${id}/assign`, { student_id: +d.student_id }, { noQueue: true });
      toast(`Confirmed · receipt ${r.payment.receipt_no}`, 'ok'); close(true);
    },
  });
}

async function importAlerts() {
  return modal({
    title: 'Import bank alerts or a statement', submit: 'Import', wide: true,
    body: html`<div class="form">
      ${field('What are you pasting?', 'kind', { type: 'select', options: [['alerts', 'Alert messages (SMS or email text)'], ['statement', 'Bank statement (CSV)']] })}
      ${field('Paste here', 'text', { type: 'textarea', rows: 10, required: true, placeholder: 'Paste one or more alerts, with a blank line between each.\nFor a statement, export CSV from your bank app or internet banking and paste it, or choose the file below.' })}
      <label class="field"><span>…or choose a CSV file</span><input class="input" type="file" accept=".csv,text/csv,text/plain" id="bfcsv"></label>
      <p class="tiny muted">Anything already received is skipped automatically, so importing twice is safe. Importing a statement also checks that every auto-confirmed payment really appears in it.</p></div>`,
    onOpen: (ov) => ov.querySelector('#bfcsv').addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 1_000_000) return toast('File too large — export one month at a time', 'bad');
      ov.querySelector('[name=text]').value = await f.text();
      ov.querySelector('[name=kind]').value = 'statement';
    }),
    onSubmit: async (d, _f, close) => {
      const r = await post('/bank-feed/import', d, { noQueue: true });
      const parts = [`${r.total} read`, r.matched && `${r.matched} confirmed`, r.unmatched && `${r.unmatched} waiting to be checked`, r.duplicate && `${r.duplicate} already had`, r.ignored && `${r.ignored} not credits`];
      toast(parts.filter(Boolean).join(' · '), 'ok');
      if (r.not_on_statement) toast(`${r.not_on_statement} auto-confirmed payment(s) are NOT on this statement — check them now`, 'bad');
      close(true);
    },
  });
}

// ═════════ Student: pay & history ═════════
export async function studentPay(ctx) {
  const [me, pays] = await Promise.all([get('/students/me'), get('/payments/mine')]);
  if (!ctx.isCurrent()) return;
  const s = me.student;
  const b = S.bank || {};
  const pendingTotal = pays.filter((p) => p.status === 'pending').reduce((a, p) => a + p.amount, 0);
  const auto = !!S.autoConfirm;
  const code = S.me.student?.student_code || S.me.username;
  const hasLicense = me.charges.some((c) => c.kind === 'license' && c.status !== 'void');
  const licFee = Number(me.license_fee || 0);
  // What each purpose costs right now (the student can still pay part of it).
  const licCharged = me.charges.filter((c) => c.kind === 'license' && c.status !== 'void').reduce((a, c) => a + c.amount, 0);
  // Payments still waiting for confirmation already cover part of the bill (same rule as the server).
  const owed = Math.max(0, s.balance - pendingTotal);
  const trainingDue = Math.max(0, owed - (hasLicense ? licCharged : 0));
  const licenceDue = hasLicense ? Math.min(owed, licCharged) : licFee;
  // Discounts on licence services lower the licence part; training discounts are already inside the balance.
  const disc = me.charges.filter((c) => c.kind === 'discount' && c.status === 'active');
  const discOf = (t) => disc.filter((c) => (c.applies_to || 'training') === t).reduce((a, c) => a - c.amount, 0);
  const licDisc = discOf('license');
  const due = { training: trainingDue, license: hasLicense ? licenceDue : Math.max(0, licenceDue - licDisc), both: 0 };
  due.both = due.training + due.license;
  const courseFee = me.charges.filter((c) => c.kind === 'course' && c.status === 'active').reduce((a, c) => a + c.amount, 0);
  const PURPOSES = [
    ['training', 'Training', 'Your driving course fee', 'car'],
    ['license', 'License services', "Driver's licence processing", 'badgecheck'],
    ['both', 'Both', 'Training and license services', 'wallet'],
  ];
  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><h1>Payments</h1><p>Choose what you are paying for, then pay into the school account.</p></div></div>
    <div class="grid g3">
      <div class="stat ${s.balance > 0 ? 'alert' : ''}"><div class="lbl">Balance due</div><div class="val">${naira(Math.max(0, s.balance))}</div></div>
      <div class="stat"><div class="lbl">Paid</div><div class="val">${naira(s.total_paid)}</div><div class="sub">of ${naira(s.total_charged)}</div></div>
      <div class="stat"><div class="lbl">Awaiting confirmation</div><div class="val">${naira(pendingTotal)}</div></div>
    </div>
    ${disc.length ? html`<div class="card discount-card"><div class="row" style="gap:12px">${icon('sparkles')}<div class="grow"><b>You have a discount</b>
      ${discOf('training') ? html`<div class="small">Training: course fee <s class="muted">${naira(courseFee)}</s> → <b>${naira(Math.max(0, courseFee - discOf('training')))}</b> (${naira(discOf('training'))} off)</div>` : ''}
      ${licDisc ? html`<div class="small">Licence services: ${naira(licDisc)} off</div>` : ''}
      <div class="tiny muted">${disc.map((c) => c.description).join(' · ')}</div></div></div></div>` : ''}
    <div class="card"><div class="card-head"><h3>${icon('wallet')} What are you paying for?</h3></div>
      <div class="purpose-grid">${PURPOSES.map(([v, l, sub, ic]) => html`<button type="button" class="purpose-card" data-act="purpose" data-v="${v}" aria-pressed="false">
        ${icon(ic)}<b>${l}</b><span class="small muted">${sub}</span>${due[v] ? html`<span class="purpose-amt">${naira(due[v])}</span>` : ''}</button>`)}</div></div>
    <div id="paybox" class="stack" hidden>
      ${b.account_number ? html`<div class="bank">
        <div class="row between"><span class="muted small">${b.bank_name}</span>${icon('bank')}</div>
        <div class="paying-for small">Paying for: <b id="pf-label">—</b> · <b id="pf-amt"></b></div>
        <div class="acct">${b.account_number}</div><div style="font-weight:600">${b.account_name}</div>
        <div class="muted small" style="margin-top:8px">Narration / remark: <b style="color:#fff">${code}</b>${b.instructions ? ' · ' + b.instructions : ''}</div>
        <div class="row wrap" style="margin-top:14px;gap:8px"><button class="btn sm" data-act="copy">${icon('copy')} Copy account number</button><button class="btn sm" data-act="copycode">${icon('copy')} Copy Student ID</button></div></div>
        ${auto ? html`<div class="callout ok small">${icon('zap')}<div><b>Automatic confirmation.</b> Type <b>${code}</b> in the transfer narration (remark). When the money lands, the school's bank alert confirms it and your receipt appears here, usually within minutes. No need to upload anything.</div></div>` : ''}
        <div class="callout warn small">${icon('shield')}<div><b>Only pay into the account above.</b> Never give cash or transfer to a staff member's personal account. If anyone asks you to, report it to the school management.</div></div>`
      : html`<div class="callout warn">${icon('alert')}<div>The school has not set up its payment account yet. Please contact the office.</div></div>`}
      <div class="card"><div class="card-head"><h3>${icon('upload')} ${auto ? 'Forgot the Student ID in the narration?' : "I've made a payment"}</h3></div>
        ${auto ? html`<p class="small muted" style="margin:-4px 0 12px">Tell us about the transfer and it will be matched to you as soon as the bank alert arrives.</p>` : html`<p class="small muted" style="margin:-4px 0 12px">After transferring, fill this in and upload your receipt.</p>`}
        <form class="form" data-form="submit">
          <input type="hidden" name="purpose_kind" value="">
          <div class="field"><label>Are you paying all of it?</label>
            <div class="row wrap" style="gap:16px">
              <label class="check"><input type="radio" name="payment_type" value="full" checked> Full payment</label>
              <label class="check"><input type="radio" name="payment_type" value="part"> Part payment (instalment)</label></div>
            <div class="hint" id="pt-left"></div></div>
          <div class="two">${field('Amount paid (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01' })}
          ${field('Date of transfer', 'paid_on', { type: 'date', required: true, value: todayISO(), max: todayISO() })}</div>
          <div class="two">${field('Name on the transfer', 'payer_name', { required: true, value: S.me.full_name })}
          ${field('Transaction reference', 'bank_reference', { placeholder: 'From your bank receipt' })}</div>
          ${field('Note (optional)', 'purpose', { placeholder: 'e.g. First instalment' })}
          ${fileField(auto ? 'Receipt / screenshot (optional)' : 'Upload receipt / screenshot', 'proof_id', { required: !auto })}
          <button class="btn primary lg" type="submit">${icon('send')} ${auto ? 'Match my transfer' : 'Submit for confirmation'}</button>
        </form></div>
    </div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>My payments</h3></div>
      ${table([
        { label: 'Amount', primary: true, render: (p) => html`<b>${naira(p.amount)}</b>${p.payment_type === 'part' ? html` <span class="badge info">Part payment</span>` : ''}${p.purpose ? html`<div class="tiny muted">${p.purpose}</div>` : ''}
          ${p.claimed_amount != null && Math.abs(p.claimed_amount - p.amount) >= 0.01 ? html`<div class="tiny" style="color:var(--warn)">You entered ${naira(p.claimed_amount)}; ${p.receipt_amount ? `the receipt shows ${naira(p.receipt_amount)}` : 'corrected by the school'}</div>` : ''}` },
        { label: 'Date', render: (p) => dateF(p.paid_on) },
        { label: 'Status', render: (p) => html`${badge(p.status)}${p.reject_reason ? html`<div class="tiny" style="color:var(--bad)">${p.reject_reason}</div>` : ''}` },
        { label: 'Receipt', render: (p) => (p.status === 'confirmed' ? html`<button class="btn xs" data-act="receipt" data-id="${p.id}">${icon('download', 'sm')} ${p.receipt_no}</button>` : '—') },
      ], pays, { emptyMsg: 'No payments yet' })}</div>
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>What you're paying for</h3></div>
      ${table([{ label: 'Item', primary: true, key: 'description' }, { label: 'Status', render: (c) => badge(c.status) }, { label: 'Amount', cls: 'num', render: (c) => naira(c.amount) }], me.charges.filter((c) => c.status !== 'void'))}</div>
  </div>`);
  wireUploads(ctx.el);
  const box = ctx.el.querySelector('#paybox');
  // Full payment fills in what is owed for the chosen purpose; part payment leaves the amount to the student
  // and shows what will still be owed. Typing less than what is owed switches to part payment.
  let cur = null;
  const amt = box.querySelector('input[name="amount"]');
  const radio = (t) => box.querySelector(`input[name="payment_type"][value="${t}"]`);
  const left = box.querySelector('#pt-left');
  const showLeft = () => {
    const owe = due[cur] || 0, a = Number(amt.value) || 0;
    if (!cur || !owe) { left.textContent = ''; return; }
    if (a > 0 && a < owe) { radio('part').checked = true; left.textContent = `Balance after this payment: ${naira(owe - a)}. You can pay the rest later.`; }
    else if (a >= owe) { radio('full').checked = true; left.textContent = `This clears the ${naira(owe)} you owe for this.`; }
    else left.textContent = radio('part').checked ? `You owe ${naira(owe)} for this. Enter the amount you paid.` : '';
  };
  const syncType = (fill) => {
    const owe = due[cur] || 0;
    if (radio('full').checked) { if (fill && owe) amt.value = owe; }
    else if (fill) { amt.value = ''; }
    showLeft();
  };
  box.querySelectorAll('input[name="payment_type"]').forEach((r) => r.addEventListener('change', () => { syncType(true); if (radio('part').checked) amt.focus(); }));
  amt.addEventListener('input', showLeft);
  acts(ctx.el, {
    // Picking a purpose reveals the account to pay into, with the amount for that purpose filled in.
    purpose: (t) => {
      const v = t.dataset.v;
      ctx.el.querySelectorAll('.purpose-card').forEach((c) => { const on = c === t; c.classList.toggle('on', on); c.setAttribute('aria-pressed', String(on)); });
      box.hidden = false;
      box.querySelector('input[name="purpose_kind"]').value = v;
      const label = PURPOSES.find((p) => p[0] === v)[1];
      const lab = box.querySelector('#pf-label'); if (lab) lab.textContent = label;
      const amt = box.querySelector('#pf-amt'); if (amt) amt.textContent = due[v] ? naira(due[v]) : '';
      cur = v; syncType(true);
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    copy: async () => { await navigator.clipboard?.writeText(b.account_number); toast('Account number copied', 'ok'); },
    copycode: async () => { await navigator.clipboard?.writeText(code); toast('Student ID copied', 'ok'); },
    receipt: (t) => openDoc(`/payments/${t.dataset.id}/receipt`),
  });
  forms(ctx.el, {
    submit: async (d) => {
      if (!d.purpose_kind) throw new Error('Choose what you are paying for first');
      if (!d.proof_id && !auto) throw new Error('Please upload your receipt first');
      if (!d.proof_id) delete d.proof_id;
      const r = await post('/payments/submit', d);
      if (r.auto_confirmed) toast(`Found it! Payment confirmed · receipt ${r.receipt_no}`, 'ok');
      else if (!r.queued) toast(auto ? "Got it. It will be confirmed the moment the bank alert arrives." : "Submitted! You'll be notified once the school confirms it.", 'ok');
      ctx.reload();
    },
  });
}

// ═════════ Expenses ═════════
const CATS = ['Fuel', 'Vehicle maintenance', 'Vehicle repairs', 'Salaries', 'Rent', 'Utilities', 'Licensing & fees', 'Marketing', 'Office supplies', 'Other'];

export async function expenses(ctx) {
  const rows = await get('/expenses');
  if (!ctx.isCurrent()) return;
  const ceo = can('approvals.decide');
  const pending = rows.filter((e) => e.status === 'pending');
  const approvedMonth = rows.filter((e) => e.status === 'approved' && e.spent_on.slice(0, 7) === todayISO().slice(0, 7)).reduce((a, e) => a + e.amount, 0);
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Expenses</h1><p>${can('expenses.view') ? `${naira(approvedMonth)} approved this month` : 'Expenses you have recorded'}</p></div>
      <button class="btn primary" data-act="new">${icon('plus')} Record expense</button></div>
    ${pending.length ? html`<div class="callout warn" style="margin-bottom:14px">${icon('clock')}<div>${pending.length} expense${pending.length > 1 ? 's' : ''} waiting for CEO approval · ${naira(pending.reduce((a, e) => a + e.amount, 0))}</div></div>` : ''}
    <div class="card pad0">${table([
      { label: 'Expense', primary: true, render: (e) => html`<div><div style="font-weight:600">${e.category}</div><div class="tiny muted">${e.description}</div></div>` },
      { label: 'Amount', cls: 'num', render: (e) => html`<b>${naira(e.amount)}</b>` },
      { label: 'Date', render: (e) => dateShort(e.spent_on) },
      { label: 'Vehicle', render: (e) => e.vehicle_name || '—' },
      { label: 'Recorded by', render: (e) => e.recorded_by_name },
      { label: 'Receipt', render: (e) => (e.proof_id ? html`<a href="/api/uploads/${e.proof_id}" target="_blank" class="btn xs">${icon('file', 'sm')} View</a>` : html`<span class="badge warn">None</span>`) },
      { label: 'Status', render: (e) => html`${badge(e.status)}${e.decision_note ? html`<div class="tiny muted">${e.decision_note}</div>` : ''}` },
      ...(ceo ? [{ label: '', render: (e) => (e.status === 'pending' ? html`<div class="row" style="gap:4px"><button class="btn xs ok" data-act="approve" data-id="${e.id}">Approve</button><button class="btn xs danger" data-act="reject" data-id="${e.id}">Reject</button></div>` : '') }] : []),
    ], rows, { emptyMsg: 'No expenses recorded' })}</div>`);
  acts(ctx.el, {
    new: async () => {
      const vehicles = await get('/vehicles').catch(() => []);
      const ok = await modal({
        title: 'Record expense', submit: 'Submit',
        body: html`<div class="form">
          ${field('Category', 'category', { type: 'select', required: true, options: CATS.map((c) => [c, c]) })}
          ${field('Description', 'description', { required: true, placeholder: 'What was it for?' })}
          <div class="two">${field('Amount (₦)', 'amount', { type: 'number', required: true, min: 1, step: '0.01' })}${field('Date', 'spent_on', { type: 'date', required: true, value: todayISO(), max: todayISO() })}</div>
          ${vehicles.length ? field('Vehicle (if applicable)', 'vehicle_id', { type: 'select', options: [['', '—'], ...vehicles.map((v) => [v.id, v.name])] }) : ''}
          ${fileField('Receipt', 'proof_id', { hint: 'Expenses without receipts are highlighted to the CEO.' })}
          ${!ceo ? html`<p class="small muted">The CEO must approve this expense before it counts in the books.</p>` : ''}</div>`,
        onOpen: (ov) => wireUploads(ov),
        onSubmit: async (d, _f, close) => { await post('/expenses', d); toast(ceo ? 'Expense recorded' : 'Sent to CEO for approval', 'ok'); close(true); },
      });
      if (ok) ctx.reload();
    },
    approve: async (t) => { await post(`/expenses/${t.dataset.id}/decide`, { decision: 'approved' }); toast('Approved', 'ok'); ctx.reload(); },
    reject: async (t) => {
      const note = await askReason('Reject expense', '', { ok: 'Reject', label: 'Reason', min: 3 });
      if (!note) return;
      await post(`/expenses/${t.dataset.id}/decide`, { decision: 'rejected', note });
      toast('Rejected', 'ok'); ctx.reload();
    },
  });
}
