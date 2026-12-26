// Details the school needs to register a student for a driver's licence. Every student fills these in,
// whether or not they pay for the licence straight away. Stored as one JSON object on the student profile.
const { str, oneOf, bad } = require('./util');

const STATES = ['Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue', 'Borno', 'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu',
  'FCT Abuja', 'Gombe', 'Imo', 'Jigawa', 'Kaduna', 'Kano', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos', 'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo',
  'Plateau', 'Rivers', 'Sokoto', 'Taraba', 'Yobe', 'Zamfara', 'Not Nigerian'];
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
    height: str(b.height, 'Height', { ...r, max: 20 }),
    glasses: oneOf(b.glasses, 'Glasses', ['yes', 'no'], r),
    facial_mark: oneOf(b.facial_mark, 'Facial mark', ['yes', 'no'], r),
    disability: str(b.disability, 'Disability', { ...r, max: 120 }),
    state_of_origin: oneOf(b.state_of_origin, 'State of origin', STATES, r),
    lga: str(b.lga, 'Local government', { ...r, max: 60 }),
    city: str(b.city, 'City of residence', { ...r, max: 60 }),
    country: str(b.country, 'Country of residence', { ...r, max: 60 }),
  };
  const any = Object.values(L).some((v) => v != null && v !== '');
  if (!any) return null;
  if (L.surname && L.surname.length < 2) throw bad('Enter your full surname');
  return L;
}

/** "First Middle Surname", the name used across the app. */
const fullNameOf = (L) => [L.first_name, L.middle_name, L.surname].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

module.exports = { licenceFields, fullNameOf, STATES, BLOOD };
