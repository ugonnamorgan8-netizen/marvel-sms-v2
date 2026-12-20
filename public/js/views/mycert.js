// Student's own certificate: a locked preview until the school approves it, then view & download.
import { html, icon, get, badge, dateF } from '../core.js';
import { S, go } from '../state.js';

export async function mycert(ctx) {
  if (S.me.role !== 'student') return go('/certificates');
  const d = await get('/dashboard');
  if (!ctx.isCurrent()) return;
  const s = d.student, c = d.cert;
  const state = !c ? 'training' : c.status === 'pending' ? 'pending' : 'ready';
  const name = c?.name_on_certificate || s.certificate_name || S.me.full_name;
  const req = s.sessions_required || 0, done = s.sessions_verified || 0;
  const steps = [
    { ok: req > 0 && done >= req, label: 'Training lessons', sub: `${done} of ${req || '—'} lessons confirmed` },
    { ok: !!s.cbt_passed, label: 'Final CBT exam', sub: s.cbt_passed ? 'Passed' : s.best_score != null ? `Best score so far: ${s.best_score}%` : 'Not taken yet' },
    { ok: !(s.balance > 0), label: 'Fees fully paid', sub: s.balance > 0 ? 'There is still a balance to pay' : 'Nothing outstanding' },
    { ok: !!c, label: 'Certificate prepared', sub: c ? `No. ${c.certificate_no}` : 'Done automatically when you finish' },
    { ok: state === 'ready', label: 'Approved by the school', sub: state === 'ready' ? (c.approved_at ? `Approved ${dateF(c.approved_at)}` : 'Approved') : state === 'pending' ? 'Waiting for approval. You will be notified.' : 'After your certificate is prepared' },
  ];
  const head = {
    training: ['Locked', 'Your certificate is prepared automatically when you finish training, then unlocks once the school approves it.'],
    pending: ['Waiting for approval', "Your certificate is ready. The school will check your details and approve it; you'll get a notification the moment you can download it."],
    ready: ['Ready to download', 'Congratulations! Your certificate has been approved.'],
  }[state];

  ctx.el.innerHTML = String(html`<div class="stack">
    <div class="page-head" style="margin-bottom:0"><div><h1>My certificate</h1><p>${head[1]}</p></div>${c ? badge(c.status) : badge('pending', 'Locked')}</div>
    <div class="card" style="padding:12px">
      <div class="mycert ${state === 'ready' ? '' : 'locked'}">
        <img src="/certificates/merit.jpg" alt="" loading="lazy" decoding="async">
        <div class="mycert-name">${name}</div>
        ${state !== 'ready' ? html`<div class="mycert-lock"><div class="mycert-pad">${icon('lock')}</div><b>${head[0]}</b><span class="small">${state === 'pending' ? 'Awaiting the school’s approval' : 'Finish your training to unlock'}</span></div>` : ''}
      </div>
      ${state === 'ready' ? html`<a class="btn primary block" style="margin-top:12px" href="/api/certificates/${c.id}/pdf" target="_blank" rel="noopener">${icon('download')} Download your certificate (PDF)</a>` : ''}
    </div>
    <div class="card"><div class="card-head"><h3>${icon('award')} Your progress to certificate</h3></div>
      <div class="stack tight">${steps.map((x) => html`<div class="row" style="gap:12px;align-items:flex-start">
        <span style="flex:none;width:26px;height:26px;border-radius:50%;display:grid;place-items:center;${x.ok ? 'background:var(--ok);color:#fff' : 'background:var(--line,rgba(127,127,127,.2));color:var(--muted)'}">${icon(x.ok ? 'check' : 'clock', 'sm')}</span>
        <div class="grow"><b>${x.label}</b><div class="small muted">${x.sub}</div></div></div>`)}</div>
      <div class="divider"></div>
      <div class="small muted">Name on certificate: <b style="color:var(--text)">${name}</b>${state === 'ready' ? '' : '. If this is spelt wrong, tell the office before it is approved.'}</div>
    </div>
  </div>`);
}
