// Discounts: who may give them, and how one is recorded.
// The CEO always may. Admins and receptionists may only when the CEO has switched it on for them (users.can_give_discount),
// and the CEO can switch it off again at any time. A discount is recorded as a negative charge against the package the
// student chose: their training (the course fee) or licence services. Only that student sees it, on their Payments page.
const audit = require('./audit');
const { notify, getSettings } = require('./services');
const { bad, forbidden, notFound, money, oneOf, str } = require('./util');

const GIVER_ROLES = ['admin', 'receptionist'];
const canDiscount = (u) => !!u && (u.role === 'ceo' || (!!u.can_give_discount && GIVER_ROLES.includes(u.role)));
const ngn = (n) => '₦' + Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 });

/** Records a discount inside transaction `c`. Returns the charge row. */
async function addDiscount(c, req, { student_id, amount, applies_to = 'training', reason = null }) {
  if (!canDiscount(req.user)) throw forbidden('Only the CEO, or staff the CEO has allowed, can give discounts');
  const amt = money(amount, 'Discount amount', { required: true });
  if (!(amt > 0)) throw bad('Enter a discount amount above ₦0');
  const target = oneOf(applies_to, 'Discount applies to', ['training', 'license'], { required: true });
  const note = str(reason, 'Reason', { max: 160 });
  const st = await c.one(`SELECT u.full_name, co.name AS course_name FROM users u JOIN student_profiles sp ON sp.user_id = u.id
                            LEFT JOIN courses co ON co.id = sp.course_id WHERE u.id=$1 AND u.role='student' FOR UPDATE OF u`, [student_id]); // one discount at a time per student, so two can't both use the same room
  if (!st) throw notFound('Student');
  // A discount can never be more than what is left of that package's price after earlier discounts.
  const kinds = target === 'training' ? ['course'] : ['license'];
  const sums = await c.one(
    `SELECT COALESCE(sum(amount) FILTER (WHERE kind = ANY($2) AND status='active'), 0) AS price,
            COALESCE(-sum(amount) FILTER (WHERE kind='discount' AND status IN ('active','pending_approval') AND COALESCE(applies_to,'training') = $3), 0) AS given
       FROM charges WHERE student_id=$1`, [student_id, kinds, target]);
  let price = Number(sums.price);
  if (target === 'license' && !price) price = Number(((await getSettings(c)).price_list || []).find((p) => p.kind === 'license')?.amount || 0);
  const room = Math.max(0, price - Number(sums.given));
  if (!price) throw bad(target === 'training' ? 'This student has no course fee to discount' : 'There is no licence fee to discount yet');
  if (amt > room) throw bad(`The discount can't be more than ${ngn(room)} (what is left of the ${target === 'training' ? 'course fee' : 'licence fee'})`);
  const label = target === 'training' ? (st.course_name || 'Training') : 'Licence services';
  const description = `Discount on ${label}${note ? ' — ' + note : ''}`;
  const ch = await c.one(
    `INSERT INTO charges (student_id, kind, description, amount, status, created_by, approved_by, applies_to)
     VALUES ($1,'discount',$2,$3,'active',$4,$4,$5) RETURNING *`, [student_id, description, -amt, req.user.id, target]);
  await audit.log(req, 'charge.discount', 'charge', ch.id, { student_id, amount: -amt, applies_to: target, reason: note }, c);
  await notify({ user: student_id }, { title: 'You have a discount', body: `${ngn(amt)} off ${label}. Your Payments page shows the new amount to pay.`, kind: 'payment', link: '#/pay' }, c);
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Discount given', body: `${req.user.full_name} gave ${st.full_name} ${ngn(amt)} off ${label}${note ? ` (${note})` : ''}.`, kind: 'alert', link: '#/oversight', by: req.user.id }, c);
  }
  return ch;
}

module.exports = { canDiscount, addDiscount, GIVER_ROLES };
