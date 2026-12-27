// FRSC DSSP portal connector: enrols a student as a trainee on dssp.frsc.gov.ng from their registration details.
// The portal is a plain ASP.NET site (form posts with an anti-forgery token, no browser or captcha needed).
// Sign-in uses DSSP_USERNAME / DSSP_PASSWORD from the environment; nothing about the login is stored or logged.
const PLACES = require('./dssp-places.json');

const BASE = process.env.DSSP_BASE_URL || 'https://dssp.frsc.gov.ng';
const TIMEOUT = 20_000;

const BLOOD = { 'O-': 1, 'O+': 2, 'A-': 3, 'A+': 4, 'B-': 5, 'B+': 6, 'AB-': 8, 'AB+': 9 };
const YESNO = { yes: 'True', no: 'False' };

const configured = () => !!(process.env.DSSP_USERNAME && process.env.DSSP_PASSWORD);

class DsspError extends Error {
  constructor(message, details) { super(message); this.details = details; }
}

/** A tiny browser-like session: keeps cookies across requests and follows redirects itself. */
function session() {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function req(path, { method = 'GET', form, ajax = false } = {}, hops = 0) {
    const url = path.startsWith('http') ? path : BASE + path;
    let res;
    try {
      res = await fetch(url, {
        method, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT),
        headers: {
          'User-Agent': 'Mozilla/5.0 (MarvelSMS)', cookie: cookie(),
          ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
          ...(ajax ? { 'X-Requested-With': 'XMLHttpRequest' } : {}),
        },
        body: form ? new URLSearchParams(form) : undefined,
      });
    } catch (e) {
      throw new DsspError(e.name === 'TimeoutError' ? 'The DSSP portal took too long to answer. Try again in a few minutes.' : 'Could not reach the DSSP portal. Check the internet connection and try again.');
    }
    for (const c of res.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc && hops < 8) return req(new URL(loc, url).href, {}, hops + 1);
    return { url, status: res.status, text: await res.text() };
  }
  return { req };
}

const tokenOf = (h) => (h.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/i) || [])[1] || '';
const clean = (s) => String(s || '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const optionsOf = (h, name) => {
  const sel = h.match(new RegExp(`<select[^>]*name="${name}"[^>]*>([\\s\\S]*?)</select>`, 'i'));
  return sel ? [...sel[1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)].map((m) => ({ value: m[1], text: clean(m[2]) })).filter((o) => o.value) : [];
};

async function login() {
  if (!configured()) throw new DsspError('DSSP sign-in is not set up yet. Add DSSP_USERNAME and DSSP_PASSWORD in the hosting settings.');
  const s = session();
  const page = await s.req('/Account/Login');
  const token = tokenOf(page.text);
  if (!token) throw new DsspError('The DSSP sign-in page did not load properly. Try again later.');
  const r = await s.req('/Account/Login', { method: 'POST', form: { __RequestVerificationToken: token, Email: process.env.DSSP_USERNAME, Password: process.env.DSSP_PASSWORD, RememberMe: 'false' } });
  if (/account\/login/i.test(r.url) || /Use a local account to log in/i.test(r.text)) throw new DsspError('DSSP rejected the school\'s sign-in. Check DSSP_USERNAME and DSSP_PASSWORD.');
  return s;
}

/** The live enrol form: anti-forgery token and the choices DSSP currently offers. */
async function enrolForm(s) {
  const r = await s.req('/Trainee/Enroll');
  const token = tokenOf(r.text);
  if (r.status !== 200 || !token || !/name="CourseOfferedId"/.test(r.text)) throw new DsspError('Could not open the DSSP enrolment page. The portal may have changed or be down.');
  return { token, courses: optionsOf(r.text, 'CourseOfferedId'), licenceTypes: optionsOf(r.text, 'LicenceTypeId') };
}

/** "+234 803 123 4567" → "08031234567" (DSSP uses local 11-digit numbers). */
function localPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('234') && d.length === 13) d = '0' + d.slice(3);
  if (d.length === 10 && /^[789]/.test(d)) d = '0' + d;
  return d;
}
const stateId = (name) => PLACES.states.find((x) => x.name === name)?.id;
const lgaId = (state, lga) => (PLACES.states.find((x) => x.name === state)?.lgas || []).find((l) => l[1].toLowerCase() === String(lga || '').trim().toLowerCase())?.[0];

/**
 * Turns a student (profile + licence details) into the DSSP enrol form.
 * Returns { fields, missing }: missing lists, in plain words, anything the office must fix first.
 */
function buildFields(st, { course_id, licence_type_id, nin, tin } = {}) {
  const L = st.licence || {};
  const missing = [];
  const need = (v, label) => { if (v == null || v === '') missing.push(label); return v ?? ''; };
  const nigerian = L.state_of_origin && L.state_of_origin !== 'Not Nigerian';
  const fields = {
    CourseOfferedId: need(course_id, 'DSSP course'),
    NationalIdentityNumber: nin || '',
    FirstName: need(L.first_name, 'First name'),
    Surname: need(L.surname, 'Surname'),
    OtherName: L.middle_name || '',
    PhoneNumber: need(localPhone(st.phone) || null, 'Phone number'),
    EMailAddress: need(st.email, 'Email address'),
    MotherMaidenName: need(L.mothers_maiden_name, "Mother's maiden name"),
    Gender: need({ male: 'M', female: 'F' }[st.gender], 'Gender'),
    DateOfBirth: need(st.dob ? String(st.dob).slice(0, 10) : null, 'Date of birth'),
    LicenceTypeId: need(licence_type_id, 'Licence type'),
    BloodGroup: need(BLOOD[L.blood_group], 'Blood group'),
    FacialMark: need(YESNO[L.facial_mark], 'Facial mark'),
    Glasses: need(YESNO[L.glasses], 'Glasses'),
    Height: need(/^\d{2,3}$/.test(L.height || '') ? L.height : null, 'Height in centimetres'),
    Disabilities: need(YESNO[L.disability] || (L.disability ? (/^none$/i.test(L.disability) ? 'False' : 'True') : null), 'Disability (yes/no)'),
    TIN: tin || '',
    NOKPhoneNumber: need(localPhone(st.next_of_kin_phone) || null, 'Next of kin phone number'),
    Country: nigerian ? '1' : need(null, 'Country of origin (student is not Nigerian — enrol manually)'),
    StateOfOrigin: need(stateId(L.state_of_origin), 'State of origin'),
    LGAOfOrigin: need(nigerian ? lgaId(L.state_of_origin, L.lga) : null, 'LGA of origin (pick it from the list)'),
    Address: need(st.address, 'Contact address'),
    City: need(L.city, 'City of residence'),
    StateOfResidence: need(stateId(L.state_of_residence), 'State of residence'),
  };
  if (fields.PhoneNumber && fields.PhoneNumber.length !== 11) missing.push('Phone number (must be 11 digits, e.g. 08031234567)');
  if (fields.NOKPhoneNumber && fields.NOKPhoneNumber.length !== 11) missing.push('Next of kin phone number (must be 11 digits)');
  return { fields, missing };
}

/**
 * Finds a trainee on the portal. DSSP's search only matches a single name word, so this searches by surname
 * (then first name) and picks the row whose phone number or email matches the student's exactly.
 */
async function findTrainee(s, { surname, first_name, email, phone }) {
  const want = { email: String(email || '').toLowerCase(), phone: localPhone(phone) };
  if (!want.email && !want.phone) return null;
  for (const kw of [surname, first_name].filter((x) => x && x.length >= 2)) {
    const r = await s.req(`/Trainee?keywords=${encodeURIComponent(kw.trim().split(/\s+/)[0])}&page=1&pgsize=100`);
    for (const row of r.text.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []) {
      const idm = row.match(/TraineeId=(\d+)/i);
      if (!idm) continue;
      const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => clean(m[1]));
      if (cells.some((c) => (want.email && c.toLowerCase() === want.email) || (want.phone && localPhone(c) === want.phone))) return idm[1];
    }
  }
  return null;
}

/** Checks the portal before enrolling: already there? which courses / licence types does it offer? */
async function prepare(st) {
  const s = await login();
  const form = await enrolForm(s);
  const L = st.licence || {};
  const existing = await findTrainee(s, { surname: L.surname, first_name: L.first_name, email: st.email, phone: st.phone });
  return { courses: form.courses, licenceTypes: form.licenceTypes, existing_trainee_id: existing };
}

/** The courses and licence types DSSP offers, for the public enrolment form. Cached for an hour so opening the
 * form doesn't sign in to the portal every time; falls back to the last known list if the portal is slow or down. */
const FALLBACK = {
  courses: [{ value: '3483', text: 'Basic Learner Driver Course' }, { value: '4289', text: 'Rider' }],
  licenceTypes: [{ value: '1', text: 'A' }, { value: '2', text: 'B' }, { value: '3', text: 'D' }, { value: '4', text: 'J' }, { value: '5', text: 'G' }],
};
let choicesCache = null;
async function choices() {
  if (choicesCache && Date.now() - choicesCache.at < 3600_000) return choicesCache.value;
  try {
    const form = await enrolForm(await login());
    const value = { courses: form.courses.filter((c) => c.value), licenceTypes: form.licenceTypes.filter((t) => t.value) };
    if (value.courses.length && value.licenceTypes.length) { choicesCache = { at: Date.now(), value }; return value; }
  } catch (e) { if (!(e instanceof DsspError)) console.error('[dssp] choices failed', e.message); }
  return choicesCache?.value || FALLBACK;
}

/** Enrols the student. Resolves { trainee_id } or throws DsspError with the portal's own error messages. */
async function enrol(st, choices) {
  const { fields, missing } = buildFields(st, choices);
  if (missing.length) throw new DsspError('Some details are missing or need fixing before enrolling.', missing);
  const s = await login();
  const who = { surname: fields.Surname, first_name: fields.FirstName, email: st.email, phone: fields.PhoneNumber };
  const already = await findTrainee(s, who);
  if (already) return { trainee_id: already, already: true };
  const form = await enrolForm(s);
  if (!form.courses.some((c) => c.value === String(fields.CourseOfferedId))) throw new DsspError('That DSSP course is no longer offered. Reopen the enrol window and pick again.');
  const r = await s.req('/Trainee/Enroll', { method: 'POST', form: { __RequestVerificationToken: form.token, ...fields, submit: 'Submit' } });
  // Still on the form = DSSP refused it: collect its validation messages.
  const errors = [...r.text.matchAll(/class="[^"]*(?:field-validation-error|validation-summary-errors|alert-danger)[^"]*"[^>]*>([\s\S]*?)<\/(?:span|div|ul)>/gi)].map((m) => clean(m[1])).filter(Boolean);
  const stillOnForm = /\/Trainee\/Enroll/i.test(r.url) && /name="CourseOfferedId"/.test(r.text);
  if (stillOnForm || errors.length) throw new DsspError('DSSP did not accept the enrolment.', errors.length ? [...new Set(errors)].slice(0, 8) : ['The portal returned the form again without saying why. Check the details on DSSP directly.']);
  const trainee_id = (r.url.match(/TraineeId=(\d+)/i) || [])[1] || await findTrainee(s, who);
  return { trainee_id, already: false };
}

module.exports = { configured, prepare, enrol, choices, buildFields, localPhone, DsspError };
