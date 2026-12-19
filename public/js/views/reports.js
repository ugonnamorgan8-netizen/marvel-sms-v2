import { html, icon, field, forms, openDoc, todayISO } from '../core.js';
import { can } from '../state.js';

export async function reports(ctx) {
  const t = todayISO();
  const monthStart = t.slice(0, 8) + '01';
  const full = can('reports.view');
  const card = (id, ic, title, text, body, btn = 'Download PDF') => html`<form class="card stack" data-form="${id}">
    <div class="row"><div class="lead brand" style="width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:var(--brand-soft);color:var(--brand)">${icon(ic)}</div>
    <div><h3>${title}</h3><p class="small muted">${text}</p></div></div>${body || ''}<button class="btn primary" type="submit">${icon('download')} ${btn}</button></form>`;
  const range = html`<div class="two" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">${field('From', 'from', { type: 'date', value: monthStart })}${field('To', 'to', { type: 'date', value: t })}</div>`;
  ctx.el.innerHTML = String(html`
    <div class="page-head"><div><h1>Reports</h1><p>Downloadable PDF reports and data exports</p></div></div>
    <div class="grid md-g2">
      ${full ? card('fin', 'wallet', 'Financial report', 'Income by method, approved expenses, net position and every confirmed receipt.', range) : ''}
      ${full ? card('stu', 'users', 'Student report', 'Master list with course, instructor, lesson progress, CBT and balance.',
        field('Status', 'status', { type: 'select', options: [['', 'All students'], ['enrolled', 'Enrolled'], ['in_training', 'In training'], ['completed', 'Completed'], ['certified', 'Certified'], ['withdrawn', 'Withdrawn']] })) : ''}
      ${card('out', 'flag', 'Outstanding balances', 'Every student who still owes, with phone numbers for follow-up.')}
      ${card('day', 'receipt', 'Daily closing report', 'All payments recorded or confirmed on a day, and by whom. Print at close of business.', field('Date', 'date', { type: 'date', value: t }))}
      ${full ? card('ses', 'calendar', 'Training report', 'Lessons per instructor: completed, verified by students, missed and disputed.', range) : ''}
      ${full ? card('certs', 'award', 'Certificate names', 'The compiled list of names as they will be printed on certificates.') : ''}
      ${full ? card('csv', 'database', 'DSSP / student data export', 'All student records as a spreadsheet (CSV) for DSSP/FRSC submissions or Excel.', '', 'Download CSV') : ''}
      ${full ? card('paycsv', 'file', 'Payments export', 'Every payment in a date range as a spreadsheet (CSV), including flags and who confirmed it.', range, 'Download CSV') : ''}
    </div>`);
  const q = (o) => '?' + new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString();
  forms(ctx.el, {
    fin: (d) => openDoc('/reports/financial.pdf' + q(d)),
    stu: (d) => openDoc('/reports/students.pdf' + q(d)),
    out: () => openDoc('/reports/outstanding.pdf'),
    day: (d) => openDoc('/reports/day-close.pdf' + q(d)),
    ses: (d) => openDoc('/reports/sessions.pdf' + q(d)),
    certs: () => openDoc('/certificates/names.pdf'),
    csv: () => openDoc('/reports/students.csv'),
    paycsv: (d) => openDoc('/reports/payments.csv' + q(d)),
  });
}
