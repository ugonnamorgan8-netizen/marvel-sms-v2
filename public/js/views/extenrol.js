// DSSP enrolment by shareable link: the staff page (create / share / switch off links, see results, give access)
// and the public form that opens from the link.
import { html, icon, get, post, put, dateTime, ago, badge, table, field, modal, acts, toast, empty, cap, confirmBox } from '../core.js';
import { S } from '../state.js';
import { licenceSection } from '../licence.js';

const linkUrl = (token) => `${location.origin}/enrol/${token}`;
async function share(token, label) {
  const url = linkUrl(token);
  if (navigator.share) {
    try { await navigator.share({ title: 'DSSP enrolment', text: `Fill in this form to be enrolled on DSSP by ${S.school?.name || 'Marvel Driving School'}${label ? ` (${label})` : ''}:`, url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied. Paste it into WhatsApp, SMS or email.', 'ok'); return; } catch { /* no clipboard: show it */ }
  await modal({ title: 'Enrolment link', body: html`<p class="small muted">Copy this link and send it:</p><input class="input mono" readonly value="${url}" data-sel>`, foot: '',
    onOpen: (ov) => { const i = ov.querySelector('[data-sel]'); i.addEventListener('focus', () => i.select()); } });
}
const STATUS = { submitted: ['pending', 'Received'], enrolling: ['scheduled', 'Enrolling…'], enrolled: ['completed', 'Enrolled on DSSP'], failed: ['failed', 'Needs attention'] };

export async function newLink(onDone) {
  const r = await modal({
    title: 'New enrolment link', submit: 'Create link',
    body: html`<div class="form"><p class="small muted">Anyone with the link can fill in the DSSP enrolment form. They are recorded here and enrolled on DSSP automatically.</p>
      ${field('Label (optional)', 'label', { placeholder: 'e.g. Church group, Lagos branch' })}
      <div class="two">${field('Expires after (days)', 'expires_days', { type: 'number', min: 1, max: 365, placeholder: 'Never' })}${field('Max people', 'max_uses', { type: 'number', min: 1, max: 1000, placeholder: 'No limit' })}</div></div>`,
    onSubmit: async (d, _f, close) => close(await post('/enrol-links', d, { noQueue: true })),
  });
  if (!r) return;
  await share(r.token, '');
  onDone?.();
}

export async function enrolLinks(ctx) {
  const isCeo = S.me.role === 'ceo';
  const [d, access] = await Promise.all([get('/enrol-links', { fresh: true }), isCeo ? get('/enrol-access', { fresh: true }) : null]);
  if (!ctx.isCurrent()) return;
  const live = d.links.filter((l) => l.live);
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Enrolment links</h1><p>Share a link: the person fills in the DSSP form and is enrolled on DSSP automatically.</p></div>
      <button class="btn primary" data-act="new">${icon('plus')} New link</button></div>
    ${d.dssp_ready ? '' : html`<div class="callout warn">${icon('alert')}<div>The DSSP sign-in is not set up on the server, so enrolments will be recorded but not sent to DSSP.</div></div>`}
    <div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>Links</h3><span class="small muted">${live.length} active</span></div>
      ${d.links.length ? html`<div class="list">${d.links.map((l) => html`<div class="item">
        <div class="lead ${l.live ? 'ok' : ''}">${icon('share', 'sm')}</div>
        <div class="grow"><div class="t">${l.label || 'Enrolment link'} ${l.live ? '' : html`<span class="badge">${l.revoked_at ? 'Switched off' : 'Expired'}</span>`}</div>
          <div class="s tiny">${l.uses}${l.max_uses ? ' of ' + l.max_uses : ''} used · ${l.expires_at ? (l.live ? 'expires ' : 'expired ') + dateTime(l.expires_at) : 'no expiry'}${isCeo ? ' · by ' + l.created_by_name : ''}</div></div>
        ${l.live ? html`<button class="btn sm" data-act="share" data-t="${l.token}" data-l="${l.label || ''}">${icon('share', 'sm')} Share</button>
          <button class="btn sm ghost" data-act="off" data-id="${l.id}">Switch off</button>` : ''}</div>`)}</div>` : empty('No links yet', 'Create a link and send it to the people you want to enrol.', 'share')}</div>
    <div class="card pad0" style="margin-top:14px"><div class="card-head" style="padding:14px 16px 0"><h3>People enrolled through links</h3></div>
      ${table([
        { label: 'Name', primary: true, render: (e) => html`<b>${e.full_name}</b><div class="tiny muted">${e.phone} · ${e.email}</div>` },
        { label: 'Course', render: (e) => html`${e.course_label || '—'} <span class="tiny muted">${e.licence_type_label ? 'Class ' + e.licence_type_label : ''}</span>` },
        { label: 'DSSP', render: (e) => html`${badge(...STATUS[e.status])}${e.dssp_trainee_id ? html`<div class="tiny muted">Trainee ID ${e.dssp_trainee_id}${e.already_on_portal ? ' (already on DSSP)' : ''}</div>` : ''}${e.status === 'failed' && e.dssp_error ? html`<div class="tiny bad">${e.dssp_error}</div>` : ''}` },
        { label: 'Received', render: (e) => html`${ago(e.created_at)}<div class="tiny muted">${e.link_label || 'Link'}${isCeo && e.link_owner ? ' · ' + e.link_owner : ''}</div>` },
        { label: '', render: (e) => html`<button class="btn sm ghost" data-act="view" data-id="${e.id}">View</button>${d.can_retry && e.status === 'failed' ? html` <button class="btn sm" data-act="retry" data-id="${e.id}">${icon('refresh', 'sm')} Retry</button>` : ''}` },
      ], d.enrolments, { emptyMsg: 'No enrolments yet' })}</div>
    ${isCeo ? html`<div class="card pad0" style="margin-top:14px"><div class="card-head" style="padding:14px 16px 0"><h3>Who can share links</h3><span class="small muted">You always can</span></div>
      ${access.length ? html`<div class="list">${access.map((u) => html`<label class="item" style="cursor:pointer">
        <div class="grow"><div class="t">${u.full_name}</div><div class="s tiny">${cap(u.role)} · @${u.username}</div></div>
        <input type="checkbox" data-access="${u.id}" ${u.can_share_enrol ? 'checked' : ''} style="width:22px;height:22px"></label>`)}</div>` : empty('No staff yet', '', 'users')}</div>` : ''}`);
  acts(ctx.el, {
    new: () => newLink(() => ctx.reload()),
    share: (t) => share(t.dataset.t, t.dataset.l),
    off: async (t) => {
      if (!(await confirmBox('Switch off this link?', 'Nobody will be able to use it any more. People already enrolled are not affected.', { ok: 'Switch off', tone: 'danger solid' }))) return;
      await post(`/enrol-links/${t.dataset.id}/revoke`); toast('Link switched off', 'ok'); ctx.reload();
    },
    retry: async (t) => {
      try { const r = await post(`/external-enrolments/${t.dataset.id}/retry`, {}, { noQueue: true }); toast(`Enrolled on DSSP${r.trainee_id ? ' (ID ' + r.trainee_id + ')' : ''}`, 'ok'); }
      catch (e) { toast(e.message + (e.details?.length ? ': ' + e.details.join('; ') : ''), 'bad'); }
      ctx.reload();
    },
    view: (t) => {
      const e = d.enrolments.find((x) => x.id === +t.dataset.id);
      const x = e.details || {}, L = x.licence || {};
      const rows = [['Surname', L.surname], ['First name', L.first_name], ['Middle name', L.middle_name], ["Mother's maiden name", L.mothers_maiden_name], ['Gender', cap(x.gender || '')], ['Date of birth', x.dob],
        ['Blood group', L.blood_group], ['Height', L.height && L.height + ' cm'], ['Glasses', cap(L.glasses || '')], ['Facial mark', cap(L.facial_mark || '')], ['Disability', cap(L.disability || '')],
        ['Phone', e.phone], ['Email', e.email], ['Next of kin number', x.next_of_kin_phone], ['State of origin', L.state_of_origin], ['LGA of origin', L.lga], ['Address', x.address],
        ['City of residence', L.city], ['State of residence', L.state_of_residence], ['Country', L.country], ['NIN', x.nin], ['DSSP course', e.course_label], ['Licence class', e.licence_type_label]];
      modal({ title: e.full_name, body: html`<div class="kv k3">${rows.map(([k, v]) => html`<div><span>${k}</span><b>${v || '—'}</b></div>`)}</div>`, foot: '' });
    },
  });
  ctx.el.addEventListener('change', async (ev) => {
    const box = ev.target.closest('[data-access]');
    if (!box) return;
    try { await put(`/enrol-access/${box.dataset.access}`, { allowed: box.checked }); toast(box.checked ? 'Access given' : 'Access removed', 'ok'); }
    catch (e) { box.checked = !box.checked; toast(e.message, 'bad'); }
  });
}

/** The public form behind a link (no sign-in). */
export async function enrolForm(app, token) {
  document.title = 'DSSP enrolment';
  const frame = (inner) => { app.innerHTML = String(html`<div class="verify"><div class="verify-card" style="max-width:640px">
    <a class="brandline" href="/"><img src="/icons/logo-128.jpg" alt="" width="36" height="36"><b>DSSP enrolment</b></a>${inner}</div></div>`); };
  frame(html`<div class="stack" style="padding:20px 0"><div class="skel" style="height:22px;width:60%"></div><div class="skel" style="height:200px"></div></div>`);
  let info;
  try { info = await get(`/public/enrol/${encodeURIComponent(token)}`, { fresh: true }); }
  catch (e) {
    return frame(html`<div class="verify-bad">${icon('alert')}<div><b>${e.status === 404 ? 'Link not found' : e.status === 410 ? 'Link no longer active' : 'Could not open the form'}</b><span>${e.status === 404 ? 'Check that you copied the whole link.' : e.message}</span></div></div>`);
  }
  const started = Date.now();
  frame(html`<p class="muted" style="margin-top:4px">${info.school}${info.label ? ' · ' + info.label : ''}. Fill in your details as they appear on your ID. They are sent to the school and used to enrol you on FRSC's DSSP (Driver's Skill Standardisation Programme).</p>
    <form class="form" id="ef" style="margin-top:12px">
      <div class="two">${field('DSSP course', 'dssp_course_id', { type: 'select', required: true, options: [['', 'Select course'], ...info.choices.courses.map((c) => [c.value, c.text])] })}
      ${field('Licence class', 'licence_type_id', { type: 'select', required: true, options: [['', 'Select class'], ...info.choices.licenceTypes.map((t) => [t.value, t.text === 'B' ? 'B (car)' : t.text === 'A' ? 'A (motorcycle)' : t.text])] })}</div>
      ${licenceSection({}, { required: true, intro: false })}
      ${field('NIN (optional)', 'nin', { attrs: 'inputmode="numeric" maxlength="11" pattern="[0-9]{11}"', hint: '11 digits' })}
      <input type="text" name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true">
      <button class="btn primary block" type="submit">${icon('check')} Enrol</button>
      <p class="tiny muted">By submitting, you agree that the school may use these details to enrol you on DSSP.</p>
    </form>`);
  app.querySelector('#ef').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = f.querySelector('[type=submit]');
    const data = Object.fromEntries(new FormData(f));
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try {
      const r = await post(`/public/enrol/${encodeURIComponent(token)}`, { ...data, elapsed_ms: Date.now() - started }, { noQueue: true });
      frame(html`<div class="verify-ok">${icon('badgecheck')}<div><b>Form submitted</b><span>${r.message}</span></div></div>
        ${r.emailed ? html`<p class="small muted" style="margin-top:12px">A copy of this message has been sent to your email.</p>` : ''}
        <p class="small muted" style="margin-top:12px">You can close this page.</p>`);
      window.scrollTo(0, 0);
    } catch (e) {
      btn.disabled = false; btn.innerHTML = String(html`${icon('check')} Enrol`);
      toast(e.message, 'bad');
    }
  });
}
