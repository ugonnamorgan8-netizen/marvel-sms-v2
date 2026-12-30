// The school's lesson plan editor. The CEO reaches it from Settings → Lesson plan; staff the CEO has allowed
// reach it from Lessons → Edit lesson plan. The CEO also chooses here who else may edit it.
import { html, icon, get, put, acts, forms, toast, cap, confirmBox } from '../core.js';
import { S, go } from '../state.js';

const KINDS = [['theory', 'Theory'], ['practical', 'Practical'], ['both', 'Theory + practical']];

/** Standalone page: #/lesson-plan */
export async function lessonPlanPage(ctx) {
  return renderPlanEditor(ctx, html`<div class="page-head"><div><h1>Lesson plan</h1><p>The order lessons are taught in</p></div>
    <div class="row wrap" style="gap:8px"><a class="btn" href="#/sessions">${icon('calendar')} Lessons</a></div></div>`);
}

/** Renders the editor under `top` (page head, and tabs when shown inside Settings). */
export async function renderPlanEditor(ctx, top) {
  const isCeo = S.me.role === 'ceo';
  const [lp, editors] = await Promise.all([get('/lesson-plan', { fresh: true }), isCeo ? get('/lesson-plan-access', { fresh: true }) : null]);
  if (!ctx.isCurrent()) return;
  if (!lp.can_edit) return go('/sessions');
  const planRow = (l, i) => html`<div class="plan-row row" style="gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--border)">
    <span class="plan-no" style="width:26px;text-align:center;font-weight:650">${i + 1}</span>
    <input class="input grow" style="min-width:220px" data-f="title" required maxlength="150" value="${l.title}" aria-label="Lesson ${i + 1} title">
    <select class="input" style="max-width:230px" data-f="module" aria-label="Module"><option value="">No module</option>${Object.entries(lp.modules).map(([k, v]) => html`<option value="${k}" ${+k === l.module ? 'selected' : ''}>${k}. ${v}</option>`)}</select>
    <select class="input" style="max-width:170px" data-f="kind" aria-label="Type">${KINDS.map(([k, v]) => html`<option value="${k}" ${k === l.kind ? 'selected' : ''}>${v}</option>`)}</select>
    <button type="button" class="btn xs ghost" data-act="dellesson" aria-label="Remove lesson">${icon('x', 'sm')}</button></div>`;

  ctx.el.innerHTML = String(html`${top}<div class="stack" style="max-width:920px">
    <p class="small muted">The school's lesson plan, built on the 21 modules of the FRSC DSSP driver education curriculum (modules 12 and 19–21 are for executive, motorcycle, tanker and earthmoving courses, so they're left out). New lessons are booked in this order, and instructors confirm which lesson they taught. Changing a title only affects lessons booked afterwards.${isCeo ? '' : ' The CEO is told whenever you save changes.'}</p>
    <form class="card form" data-form="plan"><div id="lp">${lp.plan.map((l, i) => planRow(l, i))}</div>
      <div class="row wrap" style="gap:8px;margin-top:12px"><button type="button" class="btn sm" data-act="addlesson">${icon('plus', 'sm')} Lesson</button>
        <button type="button" class="btn sm ghost" data-act="resetplan">Reset to the original 26 lessons</button><span class="grow"></span>
        <button class="btn primary" type="submit">Save lesson plan</button></div></form>
    ${editors ? html`<div class="card pad0"><div class="card-head" style="padding:14px 16px 0"><h3>${icon('users', 'sm')} Who else can edit the lesson plan</h3><span class="small muted">You always can</span></div>
      <p class="small muted" style="padding:0 16px">Switched on, they can change the plan from their Lessons page. You're notified each time they save.</p>
      ${editors.length ? html`<div class="list">${editors.map((u) => html`<label class="item" style="cursor:pointer"><div class="grow"><div class="t">${u.full_name}</div><div class="s tiny">${cap(u.role)} · @${u.username}</div></div>
        <input type="checkbox" data-plan-access="${u.id}" ${u.can_edit_plan ? 'checked' : ''} style="width:22px;height:22px" aria-label="Let ${u.full_name} edit the lesson plan"></label>`)}</div>`
        : html`<p class="small muted" style="padding:0 16px 14px">No admins, receptionists or instructors yet.</p>`}</div>` : ''}</div>`);

  ctx.el.addEventListener('change', async (ev) => {
    const box = ev.target.closest('[data-plan-access]');
    if (!box) return;
    try { await put(`/lesson-plan-access/${box.dataset.planAccess}`, { allowed: box.checked }); toast(box.checked ? 'Can now edit the lesson plan' : 'Lesson plan permission removed', 'ok'); }
    catch (e) { box.checked = !box.checked; toast(e.message, 'bad'); }
  });
  forms(ctx.el, {
    plan: async () => {
      const plan = [...ctx.el.querySelectorAll('#lp .plan-row')].map((r) => ({ title: r.querySelector('[data-f=title]').value.trim(), module: +r.querySelector('[data-f=module]').value || null, kind: r.querySelector('[data-f=kind]').value }));
      await put('/lesson-plan', { plan }); toast(`Lesson plan saved (${plan.length} lessons)`, 'ok'); ctx.reload();
    },
  });
  acts(ctx.el, {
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
  });
}
