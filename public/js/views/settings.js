import { html, raw, icon, get, post, put, naira, badge, table, field, modal, acts, forms, toast, cap, num, ago, dateTime, confirmBox } from '../core.js';
import { S, can, go } from '../state.js';

export async function settings(ctx) {
  if (!can('settings.business') && !can('fleet.manage') && !can('messaging.setup')) return go('/system');
  const biz = can('settings.business');
  const tabs = [...(biz ? [['school', 'School'], ['bank', 'Payment account'], ['policy', 'Controls'], ['courses', 'Courses'], ['prices', 'Price list']] : []), ...(can('bankfeed.setup') ? [['bankfeed', 'Bank feed']] : []),
    ...(can('messaging.setup') ? [['messaging', 'WhatsApp & SMS']] : []), ...(biz || can('fleet.manage') ? [['fleet', 'Fleet']] : [])];
  const tab = tabs.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : tabs[0][0];
  const [st, courses, vehicles, feed, msg] = await Promise.all([biz ? get('/settings') : {}, biz && tab === 'courses' ? get('/courses') : [], tab === 'fleet' ? get('/vehicles') : [],
    tab === 'bankfeed' ? get('/bank-feed-setup', { fresh: true }) : null, tab === 'messaging' ? get('/messaging-setup', { fresh: true }) : null]);
  if (!ctx.isCurrent()) return;
  const save = async (key, body, msg = 'Saved') => { await put(`/settings/${key}`, body); toast(msg, 'ok'); if (key === 'bank') S.bank = body; if (key === 'school') S.school = body; ctx.reload(); };
  const p = st?.policy || {};
  const body = {
    school: () => html`<form class="card form" data-form="school" style="max-width:640px">
      ${field('School name', 'name', { required: true, value: st.school.name })}${field('Tagline', 'tagline', { value: st.school.tagline })}
      ${field('Address', 'address', { value: st.school.address })}<div class="two">${field('Phone', 'phone', { value: st.school.phone })}${field('Email', 'email', { type: 'email', value: st.school.email })}</div>
      <p class="small muted">Shown on receipts, statements, reports and certificates.</p><button class="btn primary" type="submit">Save</button></form>`,
    bank: () => html`<div class="stack" style="max-width:640px"><div class="callout warn">${icon('shield')}<div>This is the <b>only</b> account students are told to pay into. Any change is logged and immediately alerted to the CEO and admins.</div></div>
      <form class="card form" data-form="bank">${field('Bank name', 'bank_name', { required: true, value: st.bank.bank_name, placeholder: 'e.g. Zenith Bank' })}
      ${field('Account name', 'account_name', { required: true, value: st.bank.account_name })}
      ${field('Account number (NUBAN)', 'account_number', { required: true, value: st.bank.account_number, attrs: 'inputmode="numeric" pattern="\\d{10}" maxlength="10"' })}
      ${field('Instructions for students', 'instructions', { type: 'textarea', rows: 2, value: st.bank.instructions })}<button class="btn primary" type="submit">Save account</button></form></div>`,
    policy: () => html`<form class="card form" data-form="policy" style="max-width:640px">
      <h3>Anti-fraud controls</h3>
      ${field('Allow cash payments (always flagged for review)', 'allow_cash', { type: 'checkbox', value: p.allow_cash })}
      ${field('Discounts need CEO approval', 'discount_needs_approval', { type: 'checkbox', value: p.discount_needs_approval })}
      ${field('Issue certificates automatically (skip CEO approval)', 'certificate_auto_approve', { type: 'checkbox', value: p.certificate_auto_approve })}
      <p class="tiny muted" style="margin-top:-6px">Certificates are always generated automatically the moment a student completes every requirement. Leave this off to approve each one yourself first.</p>
      <div class="two">${field('Large payment limit (₦)', 'large_payment_threshold', { type: 'number', required: true, value: p.large_payment_threshold, hint: 'Above this, only the CEO can confirm.' })}
      ${field('Flag back-dated payments older than (days)', 'backdate_days_flag', { type: 'number', required: true, min: 1, max: 90, value: p.backdate_days_flag })}</div>
      ${field('Student must confirm a lesson within (hours)', 'session_confirm_hours', { type: 'number', required: true, min: 6, max: 336, value: p.session_confirm_hours })}
      <div class="two">${field('Working hours start', 'work_start', { type: 'time', required: true, value: p.work_start })}${field('Working hours end', 'work_end', { type: 'time', required: true, value: p.work_end, hint: 'Staff actions outside these hours are highlighted in Oversight.' })}</div>
      <button class="btn primary" type="submit">Save controls</button></form>`,
    courses: () => html`<div class="row between" style="margin-bottom:12px"><p class="small muted">Only the CEO can set fees — staff can't charge more or less than the course price.</p><button class="btn primary sm" data-act="course">${icon('plus')} Course</button></div>
      <div class="card pad0">${table([
        { label: 'Course', primary: true, render: (c) => html`<div><b>${c.name}</b><div class="tiny muted">${c.description || ''}</div></div>` },
        { label: 'Fee', cls: 'num', render: (c) => naira(c.fee) }, { label: 'Lessons', key: 'sessions_required' }, { label: 'Duration', render: (c) => `${c.duration_days} days` },
        { label: 'Students', key: 'students' }, { label: 'Status', render: (c) => badge(c.active ? 'active' : 'retired', c.active ? 'Active' : 'Hidden') },
      ], courses, { onRow: 'course' })}</div>`,
    prices: () => html`<form class="card form" data-form="prices" style="max-width:720px"><p class="small muted">Standard extra charges staff can add with one tap (licence, permit, test fees…). Set 0 to hide.</p>
      <div id="pl">${(st.price_list || []).map((it, i) => priceRow(it, i))}</div>
      <div class="row"><button type="button" class="btn sm" data-act="addprice">${icon('plus')} Add item</button><button class="btn primary" type="submit">Save price list</button></div></form>`,
    bankfeed: () => bankFeedSetup(feed),
    messaging: () => messagingSetup(msg),
    fleet: () => html`<div class="row between" style="margin-bottom:12px"><p class="small muted">Vehicles used for lessons. Fuel and repair expenses can be linked to each car.</p>${can('fleet.manage') ? html`<button class="btn primary sm" data-act="vehicle">${icon('plus')} Vehicle</button>` : ''}</div>
      <div class="card pad0">${table([
        { label: 'Vehicle', primary: true, render: (v) => html`<div><b>${v.name}</b><div class="tiny muted">${v.plate || ''}</div></div>` },
        { label: 'Gearbox', render: (v) => cap(v.transmission) }, { label: 'Lessons', key: 'lessons' }, { label: 'Spend', cls: 'num', render: (v) => naira(v.spend) },
        { label: 'Status', render: (v) => badge(v.status) },
      ], vehicles, { onRow: can('fleet.manage') ? 'vehicle' : null, emptyMsg: 'No vehicles yet' })}</div>`,
  };
  ctx.el.innerHTML = String(html`<div class="page-head"><div><h1>Settings</h1><p>${biz ? 'Business configuration' : 'Phone notifications'}</p></div></div>
    <div class="tabs">${tabs.map(([k, l]) => html`<a href="#/settings?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`)}</div>${body[tab]()}`);

  const saveFeed = async (body, msg = 'Saved') => { const r = await put('/bank-feed-setup', body); toast(msg, 'ok'); S.autoConfirm = !!r.enabled; return r; };
  forms(ctx.el, {
    feed: async (d) => { await saveFeed({ enabled: d.enabled, auto_confirm: d.auto_confirm, allowed_senders: d.allowed_senders }, d.enabled ? 'Automatic confirmation is on' : 'Saved'); ctx.reload(); },
    feedtest: async (d) => {
      const r = await post('/bank-feed/parse-test', { text: d.text }, { noQueue: true });
      const row = (k, v) => html`<div class="row between small" style="padding:6px 0;border-bottom:1px solid var(--line)"><span class="muted">${k}</span><b style="text-align:right;overflow-wrap:anywhere">${v ?? '—'}</b></div>`;
      ctx.el.querySelector('#feedres').innerHTML = String(html`<div class="card" style="margin-top:10px">
        ${row('Direction', r.direction === 'credit' ? 'Money in (credit)' : r.direction === 'debit' ? 'Money out — ignored' : 'Not recognised')}
        ${row('Amount', r.amount ? naira(r.amount) : null)}${row('Student ID', r.student_code ? `${r.student_code}${r.student ? ' · ' + r.student.full_name : ' · no such student'}` : 'Not in narration (staff will assign)')}
        ${row('Payer', r.payer)}${row('Reference', r.reference)}${row('Account', r.account_hint ? `…${r.account_hint} ${r.account_ok ? '✓ school account' : '✗ NOT the school account'}` : null)}
        ${row('Narration', r.narration)}</div>`);
    },
    msg: async (d) => {
      const kinds = Object.fromEntries(['payment', 'session', 'exam', 'alert', 'info'].map((k) => [k, !!d['k_' + k]]));
      const r = await put('/messaging-setup', { enabled: d.enabled, mode: d.mode, kinds, daily_limit: d.daily_limit, quiet: { start: d.q_start, end: d.q_end } });
      S.messaging = { ...(S.messaging || {}), enabled: r.enabled };
      toast(r.enabled ? 'WhatsApp and SMS alerts are on' : 'Saved', 'ok'); ctx.reload();
    },
    msgtest: async (d) => { await post('/messaging/test', { channel: d.channel, phone: d.phone }, { noQueue: true }); toast('Test message sent. Check the phone.', 'ok'); },
    school: (d) => save('school', d),
    bank: (d) => save('bank', d, 'Payment account updated'),
    policy: (d) => save('policy', d),
    prices: (d) => {
      const items = [];
      for (let i = 0; d['k' + i] !== undefined || d['d' + i] !== undefined; i++) {
        if (d['d' + i]?.trim()) items.push({ kind: d['k' + i], description: d['d' + i], amount: +d['a' + i] || 0 });
      }
      return save('price_list', { items });
    },
  });
  acts(ctx.el, {
    feedkey: async () => {
      if (feed.has_token && !(await confirmBox('Replace the feed key?', 'The phone and Gmail script will stop working until you paste the new key into them.', { ok: 'Replace key', tone: 'danger solid' }))) return;
      const r = await saveFeed({ regenerate_token: true }, 'New key created');
      const url = `${location.origin}/api/bank-feed/ingest`;
      await modal({ title: 'Your bank feed key', submit: null, cancel: 'Done', body: html`<div class="stack">
        <div class="callout warn small">${icon('key')}<div>This key is shown <b>once</b>. Anyone who has it can send alerts to the app, so only paste it into the office phone app and the Gmail script. If it leaks, replace it here.</div></div>
        <label class="field"><span>Key</span><div class="row"><input class="input grow mono" readonly value="${r.token}" id="fk"><button type="button" class="btn sm" data-act="cp" data-v="${r.token}">${icon('copy')}</button></div></label>
        <label class="field"><span>Webhook address</span><div class="row"><input class="input grow mono" readonly value="${url}"><button type="button" class="btn sm" data-act="cp" data-v="${url}">${icon('copy')}</button></div></label></div>`,
        acts: { cp: async (t) => { await navigator.clipboard?.writeText(t.dataset.v); toast('Copied', 'ok'); } } });
      ctx.reload();
    },
    msgflush: async () => { const r = await post('/messaging/flush', {}, { noQueue: true }); toast(r.capped ? 'Daily limit reached' : `${r.sent || 0} sent`, 'ok'); ctx.reload(); },
    cpcode: async (t) => { await navigator.clipboard?.writeText(ctx.el.querySelector('#' + t.dataset.for).textContent); toast('Copied', 'ok'); },
    addprice: () => {
      const pl = ctx.el.querySelector('#pl');
      pl.insertAdjacentHTML('beforeend', String(priceRow({ kind: 'other', description: '', amount: 0 }, pl.children.length)));
    },
    course: async (t) => {
      const c = courses.find((x) => x.id === +t.dataset.id) || { sessions_required: 20, duration_days: 30, active: true };
      const ok = await modal({
        title: c.id ? 'Edit course' : 'New course', submit: 'Save',
        body: html`<div class="form">${field('Name', 'name', { required: true, value: c.name })}${field('Description', 'description', { value: c.description })}
          <div class="two">${field('Fee (₦)', 'fee', { type: 'number', required: true, min: 0, value: c.fee })}${field('Lessons required', 'sessions_required', { type: 'number', required: true, min: 1, value: c.sessions_required })}</div>
          ${field('Duration (days)', 'duration_days', { type: 'number', required: true, min: 1, value: c.duration_days, hint: 'Used for the training countdown.' })}
          ${field('Available for new students', 'active', { type: 'checkbox', value: c.active })}
          ${c.id ? html`<p class="small muted">Changing the fee affects new enrolments only.</p>` : ''}</div>`,
        onSubmit: async (d, _f, close) => { c.id ? await put(`/courses/${c.id}`, d) : await post('/courses', d); close(true); },
      });
      if (ok) { toast('Course saved', 'ok'); ctx.reload(); }
    },
    vehicle: async (t) => {
      const v = vehicles.find((x) => x.id === +t.dataset.id) || { transmission: 'manual', status: 'active' };
      const ok = await modal({
        title: v.id ? 'Edit vehicle' : 'Add vehicle', submit: 'Save',
        body: html`<div class="form"><div class="two">${field('Name', 'name', { required: true, value: v.name, placeholder: 'e.g. Toyota Corolla (Red)' })}${field('Plate number', 'plate', { value: v.plate })}</div>
          <div class="two">${field('Gearbox', 'transmission', { type: 'select', value: v.transmission, options: [['manual', 'Manual'], ['automatic', 'Automatic']] })}
          ${field('Status', 'status', { type: 'select', value: v.status, options: [['active', 'Active'], ['maintenance', 'In maintenance'], ['retired', 'Retired']] })}</div>
          ${field('Notes', 'notes', { type: 'textarea', rows: 2, value: v.notes })}</div>`,
        onSubmit: async (d, _f, close) => { v.id ? await put(`/vehicles/${v.id}`, d) : await post('/vehicles', d); close(true); },
      });
      if (ok) { toast('Vehicle saved', 'ok'); ctx.reload(); }
    },
  });
}

function priceRow(it, i) {
  return html`<div class="row wrap" style="gap:8px;margin-bottom:8px">
    <select class="input" name="k${i}" style="width:150px">${['license', 'permit', 'test', 'materials', 'other'].map((k) => html`<option value="${k}" ${it.kind === k ? raw('selected') : ''}>${cap(k)}</option>`)}</select>
    <input class="input grow" name="d${i}" value="${it.description}" placeholder="Description" style="min-width:160px">
    <input class="input" name="a${i}" type="number" min="0" value="${it.amount}" placeholder="₦" style="width:130px"></div>`;
}

const APPS_SCRIPT = (url) => `// Marvel SMS — forward bank credit alerts from this Gmail to the app.
// 1) Paste your feed key below.  2) Run setup() once and allow access.  Done.
const URL = '${url}';
const KEY = 'PASTE_YOUR_FEED_KEY_HERE';
// Only bank alert emails. Change the sender to your bank's alert address.
const QUERY = 'is:unread newer_than:3d from:(alerts OR gtbank OR zenithbank OR accessbankplc OR ubagroup OR firstbanknigeria) subject:(credit OR alert OR transaction)';

function forwardAlerts() {
  const msgs = [];
  GmailApp.search(QUERY, 0, 20).forEach(t => t.getMessages().forEach(m => {
    if (m.isUnread()) msgs.push(m);
  }));
  if (!msgs.length) return;
  const res = UrlFetchApp.fetch(URL, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + KEY },
    payload: JSON.stringify({ source: 'email', messages: msgs.map(m => ({ from: m.getFrom(), text: m.getBody() })) }),
  });
  if (res.getResponseCode() === 200) msgs.forEach(m => m.markRead());
  else console.log(res.getResponseCode(), res.getContentText());
}

function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('forwardAlerts').timeBased().everyMinutes(1).create();
  forwardAlerts();
}`;

function bankFeedSetup(f) {
  const url = `${location.origin}/api/bank-feed/ingest`;
  const live = f.enabled && f.last_alert_at && Date.now() - Date.parse(f.last_alert_at) < 3 * 864e5;
  return html`<div class="stack" style="max-width:820px">
    <div class="callout brand">${icon('zap')}<div><b>Confirm payments without checking the bank.</b> Your bank already sends a credit alert for every transfer into
      ${f.account_number ? html`<b>…${f.account_number.slice(-4)}</b>` : 'the school account'}. Forward those alerts here and each payment is matched to the student by the Student ID in the narration, confirmed, and receipted within a minute. No payment company, no fees.</div></div>

    <div class="grid g3">
      <div class="stat ${f.enabled ? '' : 'alert'}"><div class="lbl">Status</div><div class="val" style="font-size:1.15rem">${f.enabled ? (live ? 'Live' : 'On, waiting') : 'Off'}</div><div class="sub">${f.enabled ? (f.auto_confirm ? 'Auto-confirm' : 'Staff confirm matches') : 'Manual confirmation'}</div></div>
      <div class="stat"><div class="lbl">Last alert received</div><div class="val" style="font-size:1.15rem">${f.last_alert_at ? ago(f.last_alert_at) : 'Never'}</div><div class="sub">${f.alerts_received} received in total</div></div>
      <div class="stat"><div class="lbl">Feed key</div><div class="val" style="font-size:1.15rem">${f.has_token ? '••••' + f.token_hint : 'Not created'}</div><div class="sub">${f.token_created_at ? 'Created ' + dateTime(f.token_created_at) : 'Step 1 below'}</div></div>
    </div>

    <div class="card"><div class="card-head"><h3>${icon('key')} 1 · Create the feed key</h3></div>
      <p class="small muted">The key proves an alert really came from your phone or Gmail. It is stored scrambled; only its last 4 characters are shown after today.</p>
      <div class="row wrap" style="gap:8px"><button class="btn ${f.has_token ? '' : 'primary'}" data-act="feedkey">${icon(f.has_token ? 'refresh' : 'key')} ${f.has_token ? 'Replace key' : 'Create key'}</button>
      <code class="small mono" style="overflow-wrap:anywhere">${url}</code></div></div>

    <div class="card"><div class="card-head"><h3>${icon('phone')} 2a · Office phone (bank SMS alerts)</h3></div>
      <ol class="steps small">
        <li>On the Android phone that receives the school's bank SMS, install an <b>SMS-to-webhook forwarder</b> app (for example the free, open-source <i>SMS to URL Forwarder</i>).</li>
        <li>Add a forwarding rule. <b>Sender</b>: your bank's SMS name (e.g. <code>GTBank</code>, <code>ZENITHBANK</code>, <code>AccessBank</code>). <b>URL</b>: the webhook address above.</li>
        <li>Add a header <code>Authorization</code> = <code>Bearer YOUR_KEY</code>. If the app has no headers option, add <code>?token=YOUR_KEY</code> to the end of the URL instead.</li>
        <li>Message template: <code>{"from":"%from%","text":"%text%"}</code>. Save, then turn off battery optimisation for the app so Android doesn't stop it.</li>
      </ol></div>

    <div class="card"><div class="card-head"><h3>${icon('mail')} 2b · School Gmail (bank email alerts), recommended as a backup</h3></div>
      <ol class="steps small">
        <li>Signed in to the school Gmail, open <b>script.google.com</b> and choose <b>New project</b>.</li>
        <li>Replace everything with the code below, paste your key into <code>KEY</code>, and adjust the bank sender in <code>QUERY</code> if needed.</li>
        <li>Choose <b>setup</b> from the function list, press <b>Run</b>, and allow access. It now checks for new alerts every minute, free, even when every computer is off.</li>
      </ol>
      <div class="codebox"><button class="btn xs" data-act="cpcode" data-for="gas">${icon('copy', 'sm')} Copy</button><pre id="gas">${APPS_SCRIPT(url)}</pre></div>
      <p class="tiny muted">Use both: if the phone is off, Gmail still delivers. The same transfer arriving twice is recognised and counted once.</p></div>

    <form class="card form" data-form="feed"><div class="card-head"><h3>${icon('settings')} 3 · Switch it on</h3></div>
      ${field('Confirm payments automatically from bank alerts', 'enabled', { type: 'checkbox', value: f.enabled })}
      ${field('Confirm instantly when the Student ID matches (off = staff press confirm on each match)', 'auto_confirm', { type: 'checkbox', value: f.auto_confirm })}
      ${field('Only accept alerts from these senders (optional, one per line)', 'allowed_senders', { type: 'textarea', rows: 3, value: (f.allowed_senders || []).join('\n'), placeholder: 'GTBank\nalerts@gtbank.com' })}
      <p class="tiny muted">Safety: alerts for any other account number are rejected and you are alerted. Money out (debits) is ignored. Import your monthly bank statement on the Bank feed page and any auto-confirmed payment that is not on it is flagged to you.</p>
      <button class="btn primary" type="submit">Save</button></form>

    <form class="card form" data-form="feedtest"><div class="card-head"><h3>${icon('scan')} Test with a real alert</h3></div>
      ${field('Paste an alert SMS or email text', 'text', { type: 'textarea', rows: 4, required: true, placeholder: 'Acct:******5678\nAmt:NGN15,000.00 CR\nDesc:TRF FROM ADA OKAFOR/MDS26-0003\n...' })}
      <button class="btn" type="submit">${icon('search')} Check how it's read</button><div id="feedres"></div><p class="tiny muted">Nothing is saved by this test.</p></form>
  </div>`;
}

const MSG_MODES = [['whatsapp_then_sms', 'WhatsApp first, SMS if WhatsApp fails (recommended)'], ['both', 'WhatsApp and SMS (both)'], ['whatsapp', 'WhatsApp only'], ['sms', 'SMS only']];
const MSG_KINDS = [['payment', 'Payments and receipts'], ['session', 'Lessons (booked, moved, to confirm)'], ['exam', 'Exams, results and certificates'], ['alert', 'Security and fraud alerts (staff)'], ['info', 'General announcements']];
const ROLE_NAMES = { developer: 'Developer', ceo: 'CEO', admin: 'Admins', receptionist: 'Receptionists', instructor: 'Instructors', student: 'Students' };

function messagingSetup(m) {
  const s = m.settings || {};
  const pv = m.providers;
  const none = !pv.sms.configured && !pv.whatsapp.configured;
  const cnt = (ch, st) => m.today.filter((r) => (!ch || r.channel === ch) && (!st || st.includes(r.status))).reduce((a, r) => a + r.n, 0);
  const sentToday = cnt(null, ['sent']);
  const failed = cnt(null, ['failed']);
  const waiting = cnt(null, ['queued', 'sending']);
  const prov = (k, label, p, detail) => html`<div class="stat ${p.configured ? '' : 'alert'}"><div class="lbl">${icon(k === 'sms' ? 'message' : 'phone', 'sm')} ${label}</div>
    <div class="val" style="font-size:1.1rem">${p.configured ? 'Connected' : 'Not set up'}</div><div class="sub">${p.configured ? detail : 'Step 1 or 2 below'}</div></div>`;
  return html`<div class="stack" style="max-width:860px">
    <div class="callout brand">${icon('send')}<div><b>Reach everyone on their phone.</b> Every notification the app already sends (payment confirmed, lesson booked, exam result, certificate ready, fraud alerts) can also go out by WhatsApp, with SMS as the backup for phones without WhatsApp or data.</div></div>

    <div class="grid g4">
      <div class="stat ${s.enabled ? '' : 'alert'}"><div class="lbl">Status</div><div class="val" style="font-size:1.1rem">${s.enabled ? 'On' : 'Off'}</div><div class="sub">${s.enabled ? (MSG_MODES.find(([k]) => k === s.mode)?.[1].split(' (')[0] || s.mode) : 'In-app only'}</div></div>
      ${prov('whatsapp', 'WhatsApp', pv.whatsapp, `Template: ${pv.whatsapp.template}`)}
      ${prov('sms', 'SMS', pv.sms, `Sender: ${pv.sms.sender_id}`)}
      <div class="stat ${failed ? 'alert' : ''}"><div class="lbl">Today</div><div class="val" style="font-size:1.1rem">${sentToday} sent</div><div class="sub">${failed} failed · ${waiting} waiting · limit ${s.daily_limit}</div></div>
    </div>

    <div class="card"><div class="card-head"><h3>${icon('users')} Who can be reached</h3></div>
      <div class="grid g3">${m.coverage.map((c) => html`<div class="small"><b>${ROLE_NAMES[c.role] || c.role}</b><div class="muted">${c.with_phone} of ${c.total} have a phone number${c.opted_out ? ` · ${c.opted_out} opted out` : ''}</div>
        <div class="bar" style="margin-top:4px"><i style="width:${c.total ? Math.round((c.with_phone / c.total) * 100) : 0}%"></i></div></div>`)}</div>
      <p class="tiny muted" style="margin-top:8px">People without a phone number on their profile only get in-app notifications. Each person can turn WhatsApp or SMS off for themselves under Profile.</p></div>

    <form class="card form" data-form="msg"><div class="card-head"><h3>${icon('settings')} Switch it on</h3></div>
      ${none ? html`<div class="callout warn small">${icon('alert')}<div>Connect WhatsApp or SMS first (steps below). Until then this can't be switched on.</div></div>` : ''}
      ${field('Send notifications by WhatsApp / SMS', 'enabled', { type: 'checkbox', value: s.enabled, attrs: none ? 'disabled' : '' })}
      ${field('How to send', 'mode', { type: 'select', value: s.mode, options: MSG_MODES })}
      <div class="field"><span>What to send</span><div class="stack" style="gap:6px">${MSG_KINDS.map(([k, l]) => field(l, 'k_' + k, { type: 'checkbox', value: s.kinds?.[k] !== false }))}</div></div>
      <div class="grid g3">${field('Daily limit (messages)', 'daily_limit', { type: 'number', min: 10, max: 20000, required: true, value: s.daily_limit, hint: 'A cost ceiling. You are alerted if it is reached.' })}
        ${field('Quiet from', 'q_start', { type: 'time', value: s.quiet?.start || '21:00' })}${field('Quiet until', 'q_end', { type: 'time', value: s.quiet?.end || '07:00', hint: 'Only urgent alerts go out at night; the rest wait until morning.' })}</div>
      <button class="btn primary" type="submit">Save</button></form>

    <form class="card form" data-form="msgtest"><div class="card-head"><h3>${icon('send')} Send a test</h3></div>
      <div class="grid g3">${field('Channel', 'channel', { type: 'select', options: [['whatsapp', 'WhatsApp'], ['sms', 'SMS']], value: pv.whatsapp.configured ? 'whatsapp' : 'sms' })}
      ${field('Phone number', 'phone', { type: 'tel', required: true, placeholder: '08031234567', value: S.me.phone || '' })}
      <div class="field"><span>&nbsp;</span><button class="btn" type="submit" ${none ? raw('disabled') : ''}>${icon('send')} Send test</button></div></div>
      <p class="tiny muted">Up to 10 tests per 10 minutes. WhatsApp tests only reach numbers that have WhatsApp.</p></form>

    <div class="card pad0"><div class="card-head row between" style="padding:14px 16px 0"><h3>${icon('history')} Recent messages</h3>${waiting ? html`<button class="btn xs" data-act="msgflush">${icon('refresh', 'sm')} Send waiting now</button>` : ''}</div>
      ${table([
        { label: 'To', primary: true, render: (r) => html`<div><b>${r.full_name || 'Test'}</b><div class="tiny muted">${ROLE_NAMES[r.role] || ''} ${r.to_hint || ''}</div></div>` },
        { label: 'Message', render: (r) => html`<div class="small">${r.title}${r.error ? html`<div class="tiny" style="color:var(--bad)">${r.error}</div>` : ''}</div>` },
        { label: 'Via', render: (r) => html`${r.channel === 'sms' ? 'SMS' : 'WhatsApp'}${r.fallback_of ? html`<div class="tiny muted">backup</div>` : ''}` },
        { label: 'Status', render: (r) => badge(r.status === 'sent' ? 'active' : r.status === 'failed' ? 'rejected' : r.status === 'skipped' ? 'retired' : 'pending', cap(r.status)) },
        { label: 'When', render: (r) => html`<span class="tiny">${ago(r.sent_at || r.created_at)}</span>` },
      ], m.recent.slice(0, 20), { emptyMsg: 'Nothing sent yet' })}</div>

    <div class="card"><div class="card-head"><h3>${icon('phone')} 1 · Connect WhatsApp (Meta WhatsApp Cloud API)</h3></div>
      <ol class="steps small">
        <li>Go to <b>business.facebook.com</b>, create (or open) the school's Meta Business account, and verify the business.</li>
        <li>At <b>developers.facebook.com</b> create an app of type <b>Business</b>, add the <b>WhatsApp</b> product, and add the school's phone number (a number not already used on the WhatsApp app).</li>
        <li>In <b>WhatsApp Manager → Message templates</b> create a template named <code>school_update</code>, category <b>Utility</b>, language <b>English</b>, body:<br><code>Hello {{1}}, {{2}}</code><br>Wait for approval (usually minutes).</li>
        <li>Create a <b>System user</b> in Business Settings, give it the app with <i>whatsapp_business_messaging</i> permission, and generate a permanent token.</li>
        <li>Add these to the server's environment (Vercel → Project → Settings → Environment Variables), then redeploy:<br>
          <code>WHATSAPP_TOKEN</code> = the token · <code>WHATSAPP_PHONE_NUMBER_ID</code> = the Phone number ID from the WhatsApp API setup page</li>
      </ol></div>

    <div class="card"><div class="card-head"><h3>${icon('message')} 2 · Connect SMS (Termii)</h3></div>
      <ol class="steps small">
        <li>Sign up at <b>termii.com</b> and fund the wallet.</li>
        <li>Request a <b>Sender ID</b> (up to 11 letters, e.g. <code>MarvelDS</code>) and wait for approval. Ask Termii to enable the <b>DND route</b>, so messages reach numbers on Do-Not-Disturb (most Nigerian lines).</li>
        <li>Add to the server's environment, then redeploy:<br><code>TERMII_API_KEY</code> = your API key · <code>TERMII_SENDER_ID</code> = the approved sender ID</li>
      </ol>
      <p class="tiny muted">The keys are kept only on the server, never in the database or in backups, and are never shown in the app.</p></div>
  </div>`;
}
