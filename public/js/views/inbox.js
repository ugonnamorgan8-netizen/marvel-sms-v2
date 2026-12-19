import { html, icon, get, post, ago, dateTime, field, modal, acts, toast, empty, cap } from '../core.js';
import { S, can, go } from '../state.js';
import { updateBadges } from '../app.js';

const KIND_ICON = { payment: ['wallet', 'ok'], session: ['calendar', 'brand'], exam: ['exam', 'brand'], certificate: ['award', 'ok'], alert: ['alert', 'bad'], system: ['code', 'warn'], info: ['bell', ''] };

export async function inbox(ctx) {
  const tab = ctx.query.tab || 'inbox';
  const sender = can('notifications.send');
  const rows = tab === 'sent' ? await get('/notifications/sent') : await get('/notifications');
  if (!ctx.isCurrent()) return;
  const unread = tab === 'inbox' ? rows.filter((n) => !n.read).length : 0;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Notifications</h1><p>${tab === 'inbox' ? `${unread} unread` : 'Messages you have sent'}</p></div>
      <div class="row">${unread ? html`<button class="btn sm" data-act="readall">${icon('check')} Mark all read</button>` : ''}${sender ? html`<button class="btn primary" data-act="compose">${icon('send')} New message</button>` : ''}</div></div>
    ${sender ? html`<div class="tabs"><a href="#/inbox" class="${tab === 'inbox' ? 'on' : ''}">Inbox</a><a href="#/inbox?tab=sent" class="${tab === 'sent' ? 'on' : ''}">Sent</a></div>` : ''}
    <div class="card pad0"><div class="list">${rows.length ? rows.map((n) => tab === 'sent' ? html`<div class="item"><div class="lead brand">${icon('send')}</div>
        <div class="grow"><div class="t">${n.title}</div><div class="s">${n.body}</div>
        <div class="tiny faint" style="margin-top:4px">To ${n.audience === 'all' ? 'everyone' : n.audience === 'role' ? cap(n.target_role) + 's' : n.target_name} · ${dateTime(n.created_at)} · ${n.reads} read${S.me.role === 'ceo' && n.from_name ? ' · from ' + n.from_name : ''}</div></div></div>`
      : (() => { const [ic, tone] = KIND_ICON[n.kind] || KIND_ICON.info; return html`<a class="item ${n.read ? '' : 'unread'}" href="${n.link || '#/inbox'}" data-act="open" data-id="${n.id}" data-link="${n.link || ''}">
        <div class="lead ${tone}">${icon(ic)}</div><div class="grow"><div class="row between"><span class="t">${n.title}</span><span class="tiny faint">${ago(n.created_at)}</span></div>
        <div class="s">${n.body}</div>${n.from_name ? html`<div class="tiny faint" style="margin-top:2px">From ${n.from_name}</div>` : ''}</div>${n.read ? '' : html`<span class="pill" style="min-width:10px;height:10px;padding:0"></span>`}</a>`; })())
    : empty(tab === 'sent' ? 'Nothing sent yet' : 'No notifications', tab === 'sent' ? '' : "You're all caught up.", 'bell')}</div></div>`);
  acts(ctx.el, {
    open: async (t) => {
      await post('/notifications/read', { ids: [+t.dataset.id] }).catch(() => {});
      S.unread = Math.max(0, S.unread - (t.classList.contains('unread') ? 1 : 0));
      updateBadges();
      if (t.dataset.link && t.dataset.link !== '#/inbox') location.hash = t.dataset.link; else ctx.reload();
    },
    readall: async () => { await post('/notifications/read', { all: true }); S.unread = 0; updateBadges(); ctx.reload(); },
    compose: async () => { if (await compose()) ctx.reload(); },
  });
}

export async function compose(pre = {}) {
  const instructor = S.me.role === 'instructor';
  let students = [];
  if (!pre.target_user_id) students = await get('/students').catch(() => []);
  const audiences = instructor ? [['my_students', 'All my students'], ['user', 'One student']]
    : [['all', 'Everyone'], ['role', 'A group (role)'], ['user', 'One student']];
  const r = await modal({
    title: pre.name ? `Message ${pre.name}` : 'New message', submit: 'Send',
    body: html`<div class="form">
      ${pre.target_user_id ? html`<input type="hidden" name="audience" value="user"><input type="hidden" name="target_user_id" value="${pre.target_user_id}">`
        : html`${field('Send to', 'audience', { type: 'select', options: audiences })}
        <div id="role-f" class="hide">${field('Group', 'target_role', { type: 'select', options: [['student', 'All students'], ['instructor', 'Instructors'], ['receptionist', 'Receptionists'], ['admin', 'Admins'], ['ceo', 'CEO']] })}</div>
        <div id="user-f" class="hide">${field('Student', 'target_user_id', { type: 'select', options: students.map((s) => [s.id, `${s.full_name} · ${s.student_code}`]) })}</div>`}
      ${field('Title', 'title', { required: true, placeholder: 'e.g. School closed on Monday' })}
      ${field('Message', 'body', { type: 'textarea', required: true, rows: 4 })}</div>`,
    onOpen: (ov) => {
      const sel = ov.querySelector('select[name=audience]');
      if (!sel) return;
      const sync = () => { ov.querySelector('#role-f').classList.toggle('hide', sel.value !== 'role'); ov.querySelector('#user-f').classList.toggle('hide', sel.value !== 'user'); };
      sel.onchange = sync; sync();
    },
    onSubmit: async (d, _f, close) => { await post('/notifications', d); toast('Message sent', 'ok'); close(true); },
  });
  return r;
}
