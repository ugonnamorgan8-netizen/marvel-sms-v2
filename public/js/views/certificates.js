import { html, raw, icon, get, post, put, naira, dateShort, badge, table, field, modal, acts, toast, empty, confirmBox, openDoc } from '../core.js';
import { S, can } from '../state.js';

export async function list(ctx) {
  const tab = ctx.query.tab || 'compile';
  const d = await get('/certificates');
  if (!ctx.isCurrent()) return;
  const eligible = d.candidates.filter((c) => c.eligible);
  const pending = d.certificates.filter((c) => c.status === 'pending');
  const ceo = can('certificates.approve');
  const T = (k, l) => html`<a href="#/certificates?tab=${k}" class="${tab === k ? 'on' : ''}">${l}</a>`;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Certificates</h1><p>${eligible.length} eligible · ${pending.length} awaiting approval · ${d.certificates.length} compiled</p></div>
      <div class="row wrap">${can('certificates.design') ? html`<a class="btn" href="#/certificates/design">${icon('palette')} Design</a>` : ''}<button class="btn" data-act="pdf">${icon('download')} Name list (PDF)</button></div></div>
    <div class="callout small">${icon('sparkles')}<div>Certificates are generated automatically the moment a student completes every requirement${ceo ? ' — you approve them here' : ''}. Use Compile only for students who finished before this was switched on.</div></div>
    <div class="tabs">${T('compile', `Compile (${eligible.length})`)}${T('issued', `Compiled (${d.certificates.length})`)}${T('progress', 'Not yet eligible')}</div>
    <div id="body">${tab === 'compile' ? compile(eligible) : tab === 'issued' ? issued(d.certificates, ceo) : progress(d.candidates.filter((c) => !c.eligible))}</div>`);

  const sel = () => [...ctx.el.querySelectorAll('.pick:checked')].map((x) => +x.value);
  ctx.el.addEventListener('change', (e) => {
    if (e.target.id === 'all') ctx.el.querySelectorAll('.pick').forEach((x) => (x.checked = e.target.checked));
    const b = ctx.el.querySelector('#compileBtn');
    if (b) { const n = sel().length; b.disabled = !n; b.textContent = n ? `Compile ${n} certificate${n > 1 ? 's' : ''}` : 'Select students'; }
  });
  acts(ctx.el, {
    pdf: () => openDoc('/certificates/names.pdf'),
    compile: async () => {
      const ids = sel();
      if (!(await confirmBox('Compile certificates?', `Certificate numbers will be issued for ${ids.length} student(s) using their "name on certificate". ${ceo ? '' : 'The CEO then approves them.'}`, { ok: 'Compile' }))) return;
      const r = await post('/certificates/compile', { student_ids: ids });
      toast(`${r.created} certificate(s) compiled`, 'ok');
      location.hash = '#/certificates?tab=issued';
    },
    rename: async (t) => {
      const c = d.certificates.find((x) => x.id === +t.dataset.id);
      const ok = await modal({ title: 'Name on certificate', submit: 'Save',
        body: html`<div class="form">${field('Name exactly as it should be printed', 'name_on_certificate', { required: true, value: c.name_on_certificate })}<p class="small muted">Double-check spelling with the student. This can't be changed after approval.</p></div>`,
        onSubmit: async (v, _f, close) => { await put(`/certificates/${c.id}`, v); close(true); } });
      if (ok) { toast('Name updated', 'ok'); ctx.reload(); }
    },
    approve: async (t) => {
      const c = d.certificates.find((x) => x.id === +t.dataset.id);
      if (!(await confirmBox('Approve certificate?', `${c.name_on_certificate} · ${c.certificate_no}. The student will be notified and marked as certified.`, { ok: 'Approve', tone: 'ok' }))) return;
      await post(`/certificates/${c.id}/approve`);
      toast('Approved', 'ok'); ctx.reload();
    },
    status: async (t) => { await post(`/certificates/${t.dataset.id}/status`, { status: t.dataset.s }); toast('Updated', 'ok'); ctx.reload(); },
    view: (t) => openDoc(`/certificates/${t.dataset.id}/pdf`),
  });
}

function compile(rows) {
  if (!rows.length) return html`<div class="card">${empty('Nobody eligible right now', 'Students become eligible when they finish all verified lessons, pass the final CBT and have no balance.', 'award')}</div>`;
  return html`<div class="card pad0">
    <div class="row between" style="padding:12px 16px;border-bottom:1px solid var(--border)"><label class="check"><input type="checkbox" id="all"> Select all</label><button class="btn sm primary" id="compileBtn" data-act="compile" disabled>Select students</button></div>
    ${table([
      { label: '', render: (s) => html`<input type="checkbox" class="pick" value="${s.id}" style="width:20px;height:20px;accent-color:var(--brand)">` },
      { label: 'Student', primary: true, render: (s) => html`<b>${s.full_name}</b> <span class="tiny muted">${s.student_code}</span>` },
      { label: 'Name on certificate', render: (s) => html`<b>${s.certificate_name}</b>` },
      { label: 'Course', render: (s) => s.course_name },
      { label: 'Lessons', render: (s) => `${s.sessions_verified}/${s.sessions_required}` },
    ], rows)}</div>`;
}

function issued(rows, ceo) {
  return html`<div class="card pad0">${table([
    { label: 'Certificate', primary: true, render: (c) => html`<div><b>${c.name_on_certificate}</b><div class="tiny muted">${c.certificate_no} · ${c.student_code}</div></div>` },
    { label: 'Course', render: (c) => c.course_name || '—' },
    { label: 'Compiled', render: (c) => `${dateShort(c.created_at)} · ${c.compiled_by_name || ''}` },
    { label: 'Status', render: (c) => html`${badge(c.status)}${c.approved_by_name ? html`<div class="tiny muted">by ${c.approved_by_name}</div>` : ''}` },
    { label: '', render: (c) => html`<div class="row wrap" style="gap:4px;justify-content:flex-end">
      ${c.status === 'pending' ? html`<button class="btn xs" data-act="rename" data-id="${c.id}">Edit name</button>${ceo ? html`<button class="btn xs ok" data-act="approve" data-id="${c.id}">Approve</button>` : html`<span class="tiny muted">Awaiting CEO</span>`}` : ''}
      <button class="btn xs" data-act="view" data-id="${c.id}">${icon(c.status === 'pending' ? 'eye' : 'download', 'sm')} ${c.status === 'pending' ? 'Preview' : 'PDF'}</button>
      ${c.status === 'approved' ? html`<button class="btn xs" data-act="status" data-s="printed" data-id="${c.id}">Mark printed</button>` : ''}
      ${['approved', 'printed'].includes(c.status) ? html`<button class="btn xs" data-act="status" data-s="collected" data-id="${c.id}">Collected</button>` : ''}</div>` },
  ], rows, { emptyMsg: 'No certificates compiled yet' })}</div>`;
}

function progress(rows) {
  return html`<div class="card pad0">${table([
    { label: 'Student', primary: true, render: (s) => html`<a href="#/students/${s.id}" style="color:inherit"><b>${s.full_name}</b></a>` },
    { label: 'Lessons', render: (s) => `${s.sessions_verified}/${s.sessions_required || '—'}` },
    { label: 'CBT', render: (s) => (s.cbt_passed ? badge('passed', 'Passed') : badge('pending', 'Not passed')) },
    { label: 'Balance', cls: 'num', render: (s) => (s.balance > 0 ? naira(s.balance) : '—') },
    { label: 'Missing', render: (s) => html`<span class="small muted">${s.reasons.join(' · ')}</span>` },
  ], rows, { emptyMsg: 'Everyone is eligible or certified' })}</div>`;
}
