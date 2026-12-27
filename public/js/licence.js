// Details needed to register a student for a driver's licence. Everyone fills them in at registration,
// whether or not they pay for the licence straight away. Shared by the public form and the office form.
import { html, field, icon, cap } from './core.js';
import { PLACES, lgasOf } from './places.js';

export const STATES = PLACES.map((p) => p[0]);
const lgaOptions = (state) => [['', state ? 'Select LGA' : 'Choose the state first'], ...lgasOf(state).map((l) => [l, l])];

// The LGA list follows the chosen state of origin (lists are exactly DSSP's, so enrolment matches).
document.addEventListener('change', (e) => {
  const st = e.target.closest?.('.lic-sec select[name="state_of_origin"]');
  if (!st) return;
  const lga = st.closest('.lic-sec').querySelector('select[name="lga"]');
  lga.innerHTML = lgaOptions(st.value).map(([v, l]) => `<option value="${v.replace(/"/g, '&quot;')}">${l}</option>`).join('');
});
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const YN = [['', 'Select'], ['no', 'No'], ['yes', 'Yes']];

/** Splits an older record's single full name so the office form can prefill the name fields. */
function namesFrom(s) {
  const L = s.licence || {};
  if (L.surname || L.first_name) return L;
  const parts = String(s.full_name || '').trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? { first_name: parts[0], middle_name: parts.slice(1, -1).join(' '), surname: parts[parts.length - 1] } : { first_name: parts[0] || '' };
}

/**
 * The licence section. s = existing student/applicant values (top-level gender, dob, address, phone, email,
 * next_of_kin_phone; licence fields inside s.licence). required marks every field compulsory.
 */
export function licenceSection(s = {}, { required = true, contact = true, intro = true } = {}) {
  const L = { ...(s.licence || {}), ...namesFrom(s) };
  const r = required;
  return html`<div class="lic-sec">
    <h4 class="form-sec">${intro ? "Details for your driver's licence" : 'Your details'}</h4>
    ${intro ? html`<div class="callout small">${icon('info')}<div>These extra details are needed to register you for your <b>driver's licence</b>. Everyone must fill them in, even if you are not paying for the licence yet.</div></div>` : ''}
    <div class="two">${field('Surname', 'surname', { required: r, value: L.surname, attrs: 'autocomplete="family-name"' })}${field('First name', 'first_name', { required: r, value: L.first_name, attrs: 'autocomplete="given-name"' })}</div>
    <div class="two">${field('Middle name', 'middle_name', { value: L.middle_name, attrs: 'autocomplete="additional-name"' })}${field("Mother's maiden name", 'mothers_maiden_name', { required: r, value: L.mothers_maiden_name })}</div>
    <div class="two">${field('Gender', 'gender', { type: 'select', required: r, value: s.gender, options: [['', 'Select'], ['male', 'Male'], ['female', 'Female']] })}
    ${field('Date of birth', 'dob', { type: 'date', required: r, value: s.dob })}</div>
    <div class="two">${field('Blood group', 'blood_group', { type: 'select', required: r, value: L.blood_group, options: [['', 'Select'], ...BLOOD.map((b) => [b, b])] })}
    ${field('Height (cm)', 'height', { type: 'number', required: r, value: /^\d+$/.test(L.height || '') ? L.height : '', min: 50, max: 250, placeholder: 'e.g. 170', hint: '5ft = 152 · 5ft 6in = 168 · 6ft = 183' })}</div>
    <div class="two">${field('Do you wear glasses?', 'glasses', { type: 'select', required: r, value: L.glasses, options: YN })}
    ${field('Facial mark?', 'facial_mark', { type: 'select', required: r, value: L.facial_mark, options: YN })}</div>
    ${field('Any disability?', 'disability', { type: 'select', required: r, value: ['yes', 'no'].includes(L.disability) ? L.disability : (L.disability && !/^none$/i.test(L.disability) ? 'yes' : L.disability ? 'no' : ''), options: YN })}
    ${field('Next of kin number', 'next_of_kin_phone', { type: 'tel', required: r, value: s.next_of_kin_phone, attrs: 'inputmode="tel"' })}
    <div class="two">${field('State of origin', 'state_of_origin', { type: 'select', required: r, value: L.state_of_origin, options: [['', 'Select'], ...STATES.map((x) => [x, x])] })}
    ${field('LGA of origin', 'lga', { type: 'select', required: r, value: L.lga, options: lgaOptions(L.state_of_origin) })}</div>
    ${field('Contact address', 'address', { required: r, value: s.address, attrs: 'autocomplete="street-address"' })}
    ${contact ? html`<div class="two">${field('Your phone number', 'phone', { type: 'tel', required: r, value: s.phone, placeholder: '080…', attrs: 'autocomplete="tel" inputmode="tel"' })}
    ${field('Email address', 'email', { type: 'email', required: r, value: s.email, attrs: 'autocomplete="email"' })}</div>` : ''}
    <div class="two">${field('City of residence', 'city', { required: r, value: L.city })}${field('State of residence', 'state_of_residence', { type: 'select', required: r, value: L.state_of_residence, options: [['', 'Select'], ...STATES.filter((x) => x !== 'Not Nigerian').map((x) => [x, x])] })}</div>
    ${field('Country of residence', 'country', { required: r, value: L.country || 'Nigeria' })}
  </div>`;
}

/** Read-only view of the licence details for staff (and the student's own profile). */
export function licenceView(s) {
  const L = s.licence;
  if (!L) return html`<p class="small muted">No licence details yet. Use Edit to add them.</p>`;
  const yn = (v) => (v ? cap(v) : '—');
  const rows = [['Surname', L.surname], ['First name', L.first_name], ['Middle name', L.middle_name], ["Mother's maiden name", L.mothers_maiden_name],
    ['Gender', cap(s.gender || '')], ['Date of birth', s.dob], ['Blood group', L.blood_group], ['Height', L.height ? (/^\d+$/.test(L.height) ? L.height + ' cm' : L.height) : ''], ['Glasses', yn(L.glasses)], ['Facial mark', yn(L.facial_mark)],
    ['Disability', yn(L.disability)], ['Next of kin number', s.next_of_kin_phone], ['State of origin', L.state_of_origin], ['LGA of origin', L.lga],
    ['Contact address', s.address], ['Phone', s.phone], ['Email', s.email], ['City of residence', L.city], ['State of residence', L.state_of_residence], ['Country of residence', L.country]];
  return html`<div class="kv k3">${rows.map(([k, v]) => html`<div><span>${k}</span><b>${v || '—'}</b></div>`)}</div>`;
}
