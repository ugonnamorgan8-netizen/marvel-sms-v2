// Details needed to register a student for a driver's licence. Everyone fills them in at registration,
// whether or not they pay for the licence straight away. Shared by the public form and the office form.
import { html, field, icon, cap } from './core.js';

export const STATES = ['Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno', 'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu',
  'FCT Abuja', 'Gombe', 'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos', 'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo',
  'Plateau', 'Rivers', 'Sokoto', 'Taraba', 'Yobe', 'Zamfara', 'Not Nigerian'];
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
export function licenceSection(s = {}, { required = true, contact = true } = {}) {
  const L = { ...(s.licence || {}), ...namesFrom(s) };
  const r = required;
  return html`<div class="lic-sec">
    <h4 class="form-sec">Details for your driver's licence</h4>
    <div class="callout small">${icon('info')}<div>These extra details are needed to register you for your <b>driver's licence</b>. Everyone must fill them in, even if you are not paying for the licence yet.</div></div>
    <div class="two">${field('Surname', 'surname', { required: r, value: L.surname, attrs: 'autocomplete="family-name"' })}${field('First name', 'first_name', { required: r, value: L.first_name, attrs: 'autocomplete="given-name"' })}</div>
    <div class="two">${field('Middle name', 'middle_name', { value: L.middle_name, attrs: 'autocomplete="additional-name"' })}${field("Mother's maiden name", 'mothers_maiden_name', { required: r, value: L.mothers_maiden_name })}</div>
    <div class="two">${field('Gender', 'gender', { type: 'select', required: r, value: s.gender, options: [['', 'Select'], ['male', 'Male'], ['female', 'Female']] })}
    ${field('Date of birth', 'dob', { type: 'date', required: r, value: s.dob })}</div>
    <div class="two">${field('Blood group', 'blood_group', { type: 'select', required: r, value: L.blood_group, options: [['', 'Select'], ...BLOOD.map((b) => [b, b])] })}
    ${field('Height', 'height', { required: r, value: L.height, placeholder: "e.g. 5ft 8in or 173cm" })}</div>
    <div class="two">${field('Do you wear glasses?', 'glasses', { type: 'select', required: r, value: L.glasses, options: YN })}
    ${field('Facial mark?', 'facial_mark', { type: 'select', required: r, value: L.facial_mark, options: YN })}</div>
    ${field('Disability', 'disability', { required: r, value: L.disability, placeholder: 'Write "None" if you have none' })}
    ${field('Next of kin number', 'next_of_kin_phone', { type: 'tel', required: r, value: s.next_of_kin_phone, attrs: 'inputmode="tel"' })}
    <div class="two">${field('State of origin', 'state_of_origin', { type: 'select', required: r, value: L.state_of_origin, options: [['', 'Select'], ...STATES.map((x) => [x, x])] })}
    ${field('Local government (LGA)', 'lga', { required: r, value: L.lga })}</div>
    ${field('Contact address', 'address', { required: r, value: s.address, attrs: 'autocomplete="street-address"' })}
    ${contact ? html`<div class="two">${field('Your phone number', 'phone', { type: 'tel', required: r, value: s.phone, placeholder: '080…', attrs: 'autocomplete="tel" inputmode="tel"' })}
    ${field('Email address', 'email', { type: 'email', required: r, value: s.email, attrs: 'autocomplete="email"' })}</div>` : ''}
    <div class="two">${field('City of residence', 'city', { required: r, value: L.city })}${field('Country of residence', 'country', { required: r, value: L.country || 'Nigeria' })}</div>
  </div>`;
}

/** Read-only view of the licence details for staff (and the student's own profile). */
export function licenceView(s) {
  const L = s.licence;
  if (!L) return html`<p class="small muted">No licence details yet. Use Edit to add them.</p>`;
  const yn = (v) => (v ? cap(v) : '—');
  const rows = [['Surname', L.surname], ['First name', L.first_name], ['Middle name', L.middle_name], ["Mother's maiden name", L.mothers_maiden_name],
    ['Gender', cap(s.gender || '')], ['Date of birth', s.dob], ['Blood group', L.blood_group], ['Height', L.height], ['Glasses', yn(L.glasses)], ['Facial mark', yn(L.facial_mark)],
    ['Disability', L.disability], ['Next of kin number', s.next_of_kin_phone], ['State of origin', L.state_of_origin], ['Local government', L.lga],
    ['Contact address', s.address], ['Phone', s.phone], ['Email', s.email], ['City of residence', L.city], ['Country of residence', L.country]];
  return html`<div class="kv k3">${rows.map(([k, v]) => html`<div><span>${k}</span><b>${v || '—'}</b></div>`)}</div>`;
}
