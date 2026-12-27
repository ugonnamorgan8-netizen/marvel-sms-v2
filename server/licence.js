// Details the school needs to register a student for a driver's licence. Every student fills these in,
// whether or not they pay for the licence straight away. Stored as one JSON object on the student profile.
const { str, oneOf, bad } = require('./util');

// States and LGAs exactly as the FRSC DSSP portal lists them, so enrolment on DSSP needs no re-typing.
const PLACES = require('./dssp-places.json');
const STATES = PLACES.states.map((x) => x.name);
const lgaNames = (state) => (PLACES.states.find((x) => x.name === state)?.lgas || []).map((l) => l[1]);
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

/** Parses the licence section. With required, every field except middle name must be filled. */
function licenceFields(b, { required = false } = {}) {
  const r = { required };
  const L = {
    surname: str(b.surname, 'Surname', { ...r, max: 60 }),
    first_name: str(b.first_name, 'First name', { ...r, max: 60 }),
    middle_name: str(b.middle_name, 'Middle name', { max: 60 }),
    mothers_maiden_name: str(b.mothers_maiden_name, "Mother's maiden name", { ...r, max: 60 }),
    blood_group: oneOf(b.blood_group, 'Blood group', BLOOD, r),
    height: str(b.height, 'Height (cm)', { ...r, max: 3 }),
    glasses: oneOf(b.glasses, 'Glasses', ['yes', 'no'], r),
    facial_mark: oneOf(b.facial_mark, 'Facial mark', ['yes', 'no'], r),
    disability: oneOf(b.disability, 'Disability', ['yes', 'no'], r),
    state_of_origin: oneOf(b.state_of_origin, 'State of origin', STATES, r),
    lga: str(b.lga, 'Local government', { ...r, max: 60 }),
    state_of_residence: oneOf(b.state_of_residence, 'State of residence', STATES, r),
    city: str(b.city, 'City of residence', { ...r, max: 60 }),
    country: str(b.country, 'Country of residence', { ...r, max: 60 }),
  };
  const any = Object.values(L).some((v) => v != null && v !== '');
  if (!any) return null;
  if (L.surname && L.surname.length < 2) throw bad('Enter your full surname');
  if (L.first_name && L.first_name.length < 2) throw bad('Enter your full first name');
  if (L.mothers_maiden_name && L.mothers_maiden_name.length < 3) throw bad("Mother's maiden name must be at least 3 letters");
  if (L.height && !(/^\d{2,3}$/.test(L.height) && +L.height >= 50 && +L.height <= 250)) throw bad('Enter height in centimetres, e.g. 170');
  if (L.lga && L.state_of_origin && !lgaNames(L.state_of_origin).includes(L.lga)) throw bad(`Choose the LGA of origin from the list for ${L.state_of_origin}`);
  return L;
}

/** "First Middle Surname", the name used across the app. */
const fullNameOf = (L) => [L.first_name, L.middle_name, L.surname].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

module.exports = { licenceFields, fullNameOf, STATES, BLOOD, PLACES };
