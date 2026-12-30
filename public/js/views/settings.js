import { html, raw, icon, get, post, put, naira, badge, table, field, modal, acts, forms, toast, cap, num, ago, dateTime, confirmBox } from '../core.js';
import { S, can, go } from '../state.js';

export async function settings(ctx) {
  if (!can('settings.business') && !can('fleet.manage')) return go('/system');
  const biz = can('settings.business');
  const tabs = [...(biz ? [['school', 'School'], ['bank', 'Payment account'], ['policy', 'Controls'], ['courses', 'Courses'], ['plan', 'Lesson plan'], ['prices', 'Price list']] : []), ...(can('bankfeed.setup') ? [['bankfeed', 'Bank feed']] : []), ...(biz || can('fleet.manage') ? [['fleet', 'Fleet']] : [])];
  const tab = tabs.some(([k]) => k === ctx.query.tab) ? ctx.query.tab : tabs[0][0];
  const [st, courses, vehicles, feed, lp] = await Promise.all([biz ? get('/settings') : {}, biz && tab === 'courses' ? get('/courses') : [], tab === 'fleet' ? get('/vehicles') : [],
    tab === 'bankfeed' ? get('/bank-feed-setup', { fresh: true }) : null, tab === 'plan' ? get('/lesson-plan', { fresh: true }) : null]);
  if (!ctx.isCurrent()) return;
  const save = async (key, body, msg = 'Saved') => { await put(`/settings/${key}`, body); toast(msg, 'ok'); if (key === 'bank') S.bank = body; if (key === 'school') S.school = body; ctx.reload(); };
  const p = st?.policy || {};
  const KINDS = [['theory', 'Theory'], ['practical', 'Practical'], ['both', 'Theory + practical']];
  const planRow = (l, i) => html`<div class="plan-row row" style="gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--border)">
    <span class="plan-no" style="width:26px;text-align:center;font-weight:650">${i + 1}</span>
    <input class="input grow" style="min-width:220px" data-f="title" required maxlength="150" value="${l.title}">
    <select class="input" style="max-width:230px" data-f="module"><option value="">No module</option>${Object.entries(lp.modules).map(([k, v]) => html`<option value="${k}" ${+k === l.module ? 'selected' : ''}>${k}. ${v}</option>`)}</select>
    <select class="input" style="max-width:170px" data-f="kind">${KINDS.map(([k, v]) => html`<option value="${k}" ${k === l.kind ? 'selected' : ''}>${v}</option>`)}</select>
    <button type="button" class="btn xs ghost" data-act="dellesson" aria-label="Remove lesson">${icon('x', 'sm')}</button></div>`;
  const body = {
    plan: () => html`<div class="stack" style="max-width:920px">
      <p class="small muted">The school's lesson plan, built on the 21 modules of the FRSC DSSP driver education curriculum (modules 12 and 19–21 are for executive, motorcycle, tanker and earthmoving courses, so they're left out). New lessons are booked in this order, and instructors confirm which lesson they taught. Changing a title only affects lessons booked afterwards.</p>
      <form class="card form" data-form="plan"><div id="lp">${lp.plan.map((l, i) => planRow(l, i))}</div>
        <div class="row wrap" style="gap:8px;margin-top:12px"><button type="button" class="btn sm" data-act="addlesson">${icon('plus', 'sm')} Lesson</button>
          <button type="button" class="btn sm ghost" data-act="resetplan">Reset to the original 26 lessons</button><span class="grow"></span>
          <button class="btn primary" type="submit">Save lesson plan</button></div></form></div>`,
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
        { label: 'Fee', cls: 'num', render: (c) => naira(c.fee) }, { label: 'Lessons', key: 'sessions_required' }, { label: 'Duration', render: (c) => `${c.duration_days} days` }, { label: 'Transmission', render: (c) => (c.transmission_mode === 'both' ? 'Automatic + manual' : 'Student chooses') },
        { label: 'Students', key: 'students' }, { label: 'Status', render: (c) => badge(c.active ? 'active' : 'retired', c.active ? 'Active' : 'Hidden') },
      ], courses, { onRow: 'course' })}</div>`,
    prices: () => html`<form class="card form" data-form="prices" style="max-width:720px"><p class="small muted">Standard extra charges staff can add with one tap (licence, permit, test fees…). Set 0 to hide.</p>
      <div id="pl">${(st.price_list || []).map((it, i) => priceRow(it, i))}</div>
      <div class="row"><button type="button" class="btn sm" data-act="addprice">${icon('plus')} Add item</button><button class="btn primary" type="submit">Save price list</button></div></form>`,
    bankfeed: () => bankFeedSetup(feed),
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
    plan: async () => {
      const plan = [...ctx.el.querySelectorAll('#lp .plan-row')].map((r) => ({ title: r.querySelector('[data-f=title]').value.trim(), module: +r.querySelector('[data-f=module]').value || null, kind: r.querySelector('[data-f=kind]').value }));
      await put('/lesson-plan', { plan }); toast(`Lesson plan saved (${plan.length} lessons)`, 'ok'); ctx.reload();
    },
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
    cpcode: async (t) => { await navigator.clipboard?.writeText(ctx.el.querySelector('#' + t.dataset.for).textContent); toast('Copied', 'ok'); },
    addlesson: () => {
      const box = ctx.el.querySelector('#lp');
      box.insertAdjacentHTML('beforeend', String(planRow({ title: '', module: null, kind: 'practical' }, box.children.length)));
      box.lastElementChild.querySelector('input').focus();
    },
    dellesson: (t) => {
      t.closest('.plan-row').remove();
      ctx.el.querySelectorAll('#lp .plan-no').forEach((n, i) => { n.textContent = i + 1; });
    },
    resetplan: async () => {
      if (!(await confirmBox('Reset the lesson plan?', 'Your edits are replaced by the original 26 lessons. Lessons already booked keep their topics.', { ok: 'Reset' }))) return;
      await put('/lesson-plan', { reset: true }); toast('Lesson plan reset', 'ok'); ctx.reload();
    },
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
          <div class="two">${field('Duration (days)', 'duration_days', { type: 'number', required: true, min: 1, value: c.duration_days, hint: 'Used for the training countdown.' })}
          ${field('Transmission', 'transmission_mode', { type: 'select', value: c.transmission_mode || 'choose', options: [['both', 'Includes automatic and manual'], ['choose', 'Student chooses automatic or manual']] })}</div>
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
