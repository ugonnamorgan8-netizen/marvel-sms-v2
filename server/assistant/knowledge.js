// What the built-in assistant knows about the app: everyday questions, in many wordings, with answers.
// Answers come from how the app actually works (the user guide and the code). Where a live figure matters
// (prices, courses, the school's contacts, CBT pass marks) the answer reads it from the app, as the person.
//
// Each entry: id, label (shown on buttons), q (ways people ask), who (optional: which accounts it is for),
// a (the answer: text, or a function that returns { text, open, choices }), open (optional page to open).
const { can } = require('../auth');

const TZ = 'Africa/Lagos';
const naira = (n) => '₦' + Math.round(Number(n) || 0).toLocaleString('en-NG');
const plural = (n, w, many = w + 's') => `${n} ${n === 1 ? w : many}`;
const role = (...r) => (u) => r.includes(u.role);
const staff = (u) => u.role !== 'student';
const office = role('receptionist', 'admin', 'ceo');
const tryGet = async (ctx, p) => { try { return await ctx.get(p); } catch { return null; } };

async function courses(ctx) {
  const info = await tryGet(ctx, '/public/info');
  return (info?.courses || []).filter((c) => c.fee > 0 || !/test/i.test(c.name));
}
async function priceList(ctx) {
  const st = await tryGet(ctx, '/settings');
  return (st?.price_list || []).filter((p) => Number(p.amount) > 0);
}
const TRANS = { both: 'automatic and manual both included', choose: 'you choose automatic or manual', automatic: 'automatic', manual: 'manual' };

module.exports = [
  // ───────── Prices, courses, fees ─────────
  { id: 'k_prices', label: 'Price list', q: ['price list', 'pricelist', 'what is the price list', 'show me the price list', 'how much is the course', 'how much are your fees',
    'what are the prices', 'course fees', 'how much is driving school', 'how much does it cost', 'cost of the course', 'how much is the 1 month course', 'how much is the refresher',
    'fees for driving lessons', 'school fees', 'your charges', 'how much do you charge', 'tuition', 'how much is training', 'how much is it', 'prices of courses', 'what courses do you have', 'which courses do you offer', 'do you have a refresher course', 'price of the refresher', 'list of courses'],
    async a(ctx) {
      const [cs, extra] = await Promise.all([courses(ctx), priceList(ctx)]);
      if (!cs.length && !extra.length) return { text: "I couldn't load the price list right now. Please try again in a moment." };
      const lines = cs.map((c) => `- **${c.name}**: ${naira(c.fee)}, ${plural(c.sessions_required, 'lesson')} over ${plural(c.duration_days, 'day')}${TRANS[c.transmission_mode] ? ` (${TRANS[c.transmission_mode]})` : ''}`);
      const more = extra.map((p) => `- ${p.description}: ${naira(p.amount)}`);
      return {
        text: `**Courses**\n${lines.join('\n')}${more.length ? `\n\n**Other charges** (only if you need them)\n${more.join('\n')}` : ''}${ctx.user.role === 'student' ? '\n\nTo see what you still owe, ask "how much do I owe?"' : ''}`,
        choices: ctx.user.role === 'student' ? [{ label: 'How much do I still owe?', intent: 'my_balance' }, { label: 'How do I pay?', intent: 'pay_how' }] : [],
      };
    } },
  { id: 'k_course_length', label: 'How long is the course?', q: ['how long is the course', 'how many lessons', 'how many lessons are there', 'duration of the training', 'how many weeks', 'how long does training take',
    'how many days is the course', 'how many days is training', 'how many classes will i have', 'how long will it take me to finish'],
    async a(ctx) {
      const cs = await courses(ctx);
      return { text: cs.length ? `${cs.map((c) => `- **${c.name}**: ${plural(c.sessions_required, 'lesson')} over about ${plural(c.duration_days, 'day')}`).join('\n')}\n\nYour home page shows your own training countdown.` : 'Each course has a set number of lessons and days. Your home page shows your own countdown.' };
    } },
  { id: 'k_transmission', label: 'Automatic or manual?', q: ['automatic or manual', 'do you teach manual', 'do you teach automatic', 'transmission', 'can i learn manual car', 'can i learn automatic', 'stick shift', 'gear car', 'do you teach stick'],
    async a(ctx) {
      const cs = await courses(ctx);
      return { text: cs.length ? cs.map((c) => `- **${c.name}**: ${TRANS[c.transmission_mode] || c.transmission_mode}`).join('\n') : 'Some courses include both automatic and manual; on others you choose one when you register.' };
    } },
  { id: 'k_licence_fee', label: 'Licence and permit fees', q: ['how much is the licence', 'drivers licence fee', 'licence processing fee', 'learners permit price', 'how much is the permit', 'do you process licence', 'license fee', 'road test fee'],
    async a(ctx) {
      const extra = await priceList(ctx);
      return { text: extra.length ? `${extra.map((p) => `- ${p.description}: **${naira(p.amount)}**`).join('\n')}\n\nThese are added to your account only if you ask the school to handle them. On the Payments page you can pay for Training, Licence services, or both.` : "The school hasn't listed licence or permit prices in the app. Ask the office." };
    } },
  { id: 'k_change_course', label: 'Change my course', q: ['change my course', 'switch to the refresher', 'change course', 'move to another course', 'i want a different course', 'upgrade my course'],
    a: (ctx) => ({ text: ctx.user.role === 'student' ? 'Only an admin or the CEO can change your course. Ask the office. Your fee is re-billed for the new course.' : 'Open the student → **Edit student** and pick the new course. Only an admin or the CEO can change a course; it re-bills the fee and the CEO is told.' }) },
  { id: 'k_set_fees', label: 'Change course fees or prices', q: ['change course fee', 'change the price', 'set fees', 'add a new course', 'edit price list', 'update course price', 'hide a course'], who: staff,
    a: (ctx) => (ctx.user.role === 'ceo' ? { text: 'Fees are set in **Settings → Courses** (course name, fee, lessons, length, transmission, active/hidden) and **Settings → Price list** (licence, permit and other extras; set 0 to hide one). Staff always charge the set price.', open: '/settings?tab=courses' } : { text: 'Only the CEO sets fees and the price list (Settings → Courses and Price list). Staff charge the set price.' }) },
  { id: 'k_refund', label: 'Refunds', q: ['refund', 'can i get my money back', 'i want a refund', 'return my money', 'i paid twice', 'overpaid'],
    a: 'The app does not pay refunds. Speak to the school management. If a payment was recorded by mistake, staff ask the CEO to void it (payments are never deleted, only voided with a reason).' },

  // ───────── Paying ─────────
  { id: 'k_narration', label: 'What to write as the narration', q: ['what should i write as narration', 'narration', 'remark for transfer', 'transfer description', 'what reference should i use', 'what do i put in the description'],
    a: 'Write your **Student ID** (for example MDS26-0004) in the narration/remark. Then the bank alert can be matched to you, and your payment may confirm itself.' },
  { id: 'k_not_showing', label: "I paid but it doesn't show", q: ['i paid but it doesnt show', 'payment not showing', 'payment not reflecting', 'my transfer is not confirmed', 'i have paid but balance is the same', 'payment pending for long', 'still pending', 'my payment is still pending', 'money not reflected', 'my transfer has not reflected', 'i transferred but my balance did not change'],
    a: (ctx) => ({ text: "If you put your Student ID in the narration, wait a few minutes for the bank alert. Otherwise tap **I've made a payment** on the Payments page and upload your receipt; staff confirm it after checking the bank. Payments waiting to be confirmed don't reduce your balance yet.", open: ctx.user.role === 'student' ? '/pay' : null }) },
  { id: 'k_confirm_time', label: 'How long does confirmation take?', q: ['how long does confirmation take', 'when will my payment be confirmed', 'how long to confirm payment', 'how fast is confirmation'],
    a: 'If the school bank feed is on and your narration has your Student ID, usually within minutes. Otherwise staff confirm it after checking the bank, normally the same working day.' },
  { id: 'k_receipt', label: 'Download my receipt', q: ['download my receipt', 'get my receipt', 'where is my receipt', 'print receipt', 'receipt pdf'],
    a: (ctx) => ({ text: ctx.user.role === 'student' ? 'Open **Payments**, then a confirmed payment, and tap **Receipt** to download the PDF.' : 'Open **Payments**, then the confirmed payment, and tap **Receipt**.', open: ctx.user.role === 'student' ? '/pay' : '/payments' }) },
  { id: 'k_cash', label: 'Can I pay cash?', q: ['can i pay cash', 'cash payment', 'pay in cash', 'can i give the money to staff', 'pay at the office'],
    a: 'Only pay into the school account shown in the app. If the school allows cash at the desk, staff record it and it is flagged for the CEO to check. **Never** pay into a staff member\'s personal account.' },
  { id: 'k_scam', label: 'Someone asked me to pay them', q: ['staff asked me to pay to their account', 'someone asked me for money', 'pay to personal account', 'is this account correct', 'fraud', 'scam'],
    a: 'Only pay into the account shown on your Payments page. Never give cash or transfer to a staff member\'s personal account. If anyone asks you to, report it to the school management.' },
  { id: 'k_part', label: 'Paying in parts', q: ['can i pay in parts', 'pay in instalments', 'installment', 'part payment', 'pay half now', 'pay small small', 'pay the rest later'],
    a: (ctx) => ({ text: "Yes. Pay any amount into the school account, then tap **I've made a payment** and choose **Part payment**. Each part reduces your balance once it is confirmed.", open: ctx.user.role === 'student' ? '/pay' : null }) },
  { id: 'k_discount_student', label: 'Can I get a discount?', q: ['can i get a discount', 'do you give discounts', 'discount for me', 'reduce my fee', 'any promo', 'my discount'], who: role('student'),
    a: 'Discounts are given by the school when you are approved (or later). If you got one, a green **You have a discount** card shows on your Payments page and your balance is already reduced. Ask the office about offers.' },

  // ───────── Staff: payments, charges, approvals ─────────
  { id: 'k_confirm_payment', label: 'How do I confirm a payment?', who: (u) => can(u, 'payments.confirm'), q: ['how do i confirm a payment', 'confirm payment', 'how to confirm a receipt', 'approve a payment', 'verify a payment'],
    a: { text: "Open **Payments**, open the payment, check it against the bank, then tap **Confirm payment**. A numbered receipt is created and the balance updates.\n- Only the CEO, and staff the CEO has chosen (**Staff → Who can confirm payments**), can do this.\n- Chosen staff can't confirm a payment they recorded themselves, or one above the large-payment limit.", open: '/payments' } },
  { id: 'k_cant_confirm', label: "I can't confirm a payment", who: (u) => can(u, 'payments.record'), q: ['i cant confirm a payment', 'confirm button missing', 'why cant i confirm', 'confirm payment not working', 'the confirm button is not showing'],
    a: "Only the CEO, and staff the CEO has chosen under **Staff → Who can confirm payments**, can confirm. If you were chosen: either you recorded it yourself (someone else must confirm it), or it's above the large-payment limit (only the CEO can confirm those)." },
  { id: 'k_void', label: 'Cancel (void) a payment', who: staff, q: ['void a payment', 'cancel a receipt', 'cancel a payment', 'delete a payment', 'wrong payment recorded', 'remove a payment', 'reverse payment', 'wrong amount'],
    a: (ctx) => ({ text: ctx.user.role === 'ceo' ? 'Open the payment → **Void** with a reason (it is cancelled at once). For a wrong amount on a confirmed receipt use **Correct amount**: the old receipt is voided and a new one issued.' : 'Payments are never deleted. Open the payment → **Void** and give a reason; it goes to the CEO for approval.' }) },
  { id: 'k_flags', label: 'Why is a payment flagged?', who: staff, q: ['why is payment flagged', 'what do the flags mean', 'red flag on payment', 'flagged payment', 'no proof flag', 'what does no proof mean'],
    a: 'Flags mark payments to check: cash, no proof attached, duplicate reference, back-dated, oversized, or larger than the balance. Flagged payments not yet matched to the bank show in the CEO\'s Oversight.' },
  { id: 'k_large_limit', label: 'Large-payment limit', who: staff, q: ['large payment limit', 'payment limit', 'big payment', 'who confirms large payments'],
    async a(ctx) {
      const st = await tryGet(ctx, '/settings');
      const lim = st?.policy?.large_payment_threshold;
      return { text: `Payments above ${lim ? `**${naira(lim)}**` : 'the large-payment limit'} can only be confirmed by the CEO.${ctx.user.role === 'ceo' ? ' Change it in Settings → Controls.' : ''}` };
    } },
  { id: 'k_charges', label: 'Add or remove a charge', who: (u) => can(u, 'charges.manage'), q: ['add a charge', 'charge a student', 'add licence fee to student', 'remove a charge', 'bill a student', 'extra charge'],
    a: 'Open the student → **Add charge**, pick the kind (licence, permit, test…) and the standard price is filled in. Removing a charge: the CEO voids it at once; staff removals go to the CEO for approval. Charges are never deleted.' },
  { id: 'k_give_discount', label: 'How do I give a discount?', who: staff, q: ['how do i give a discount', 'give discount', 'add discount', 'discount a student', 'apply a discount'],
    a: (ctx) => ({ text: `${ctx.user.role === 'ceo' || ctx.user.can_give_discount ? 'At approval: enter the discount amount and reason in the approve form. Later: open the student → **Add charge** → kind **Discount**, choose Training or Licence services, enter amount and reason.' : "You haven't been allowed to give discounts. The CEO switches it on per person under Staff → Who can give discounts."}\nA discount can't be more than what's left of that fee, it applies at once, and only that student sees it.` }) },
  { id: 'k_who_discount', label: 'Who can give discounts?', who: staff, q: ['who can give discounts', 'discount permission', 'allow staff to give discount', 'let staff give discounts', 'i cant see the discount box', 'discount refused'],
    a: (ctx) => ({ text: `The CEO always can. Admins and receptionists can only after the CEO ticks their name under **Staff → Who can give discounts** (they're notified; they may need to sign out and in). A discount bigger than what's left of the fee is refused.${ctx.user.role === 'ceo' ? '' : ''}`, open: ctx.user.role === 'ceo' ? '/staff' : null }) },
  { id: 'k_approvals_what', label: 'What needs CEO approval?', who: staff, q: ['what needs ceo approval', 'what goes to approvals', 'how do approvals work', 'approval request', 'my request status'],
    a: 'Voiding a payment, removing a charge, and expenses go to the CEO in **Approvals** with your reason. The CEO approves or rejects, and you are notified. You can see your own requests on the Approvals page. Discounts no longer need approval.' },
  { id: 'k_expense_approve', label: 'Expenses and approval', who: staff, q: ['how do expenses work', 'approve an expense', 'expense receipt', 'expense rejected'],
    a: 'Record it in **Expenses → Record expense** with the receipt. The CEO approves or rejects each one; only approved expenses count in income vs expenses. Expenses without receipts are highlighted to the CEO.' },
  { id: 'k_bank_feed', label: 'How does the bank feed work?', who: staff, q: ['how does the bank feed work', 'bank feed', 'bank alerts', 'automatic confirmation', 'import bank statement', 'unmatched money', 'who paid'],
    a: 'The bank feed reads the school bank\'s own credit alerts, so payments are proven by the bank. An alert whose narration has a Student ID is matched (and can confirm automatically). Admin/CEO can paste alerts or a statement under Payments → Bank feed. For an alert with no Student ID, tap it ("Who paid ₦…?") and choose the student.' },
  { id: 'k_reconcile', label: 'Reconcile payments', who: role('ceo'), q: ['reconcile payments', 'mark as matched', 'unreconciled payments', 'match payments to bank'],
    a: 'In Payments, tick off each confirmed payment against the bank with **Mark as matched**. Anything you can\'t find in the bank is a red flag.' },

  // ───────── Registration, students, staff ─────────
  { id: 'k_register_self', label: 'How do I register?', q: ['how do i register', 'how to sign up', 'how can i join', 'register as a student', 'how do new students register', 'enrol in the school', 'admission'],
    a: 'On the sign-in page tap **Register as a student**, fill in every part (personal, contact, next of kin and licence details), choose your course and a username and password, then send. You can sign in once the school approves you; you\'ll be notified.' },
  { id: 'k_reg_waiting', label: "Registered but can't sign in", q: ['i registered but cant sign in', 'registration not approved', 'how long does approval take', 'waiting for approval', 'my account is not approved'],
    a: "Your registration is waiting for the office to approve it. You'll get a notification once approved, then sign in with the username and password you chose. Ask the office if it's taking long." },
  { id: 'k_approve_reg', label: 'How do I approve a registration?', who: (u) => can(u, 'enquiries.manage'), q: ['how do i approve a registration', 'approve registration', 'approve a student', 'assign instructor', 'accept an application', 'accept a new registration'],
    a: { text: 'Open **Registrations**, find the person, tap **Assign instructor & approve**, choose the instructor and start date (add a discount if you\'re allowed), then **Approve registration**. The account is created, the fee is billed and the student is told they can sign in.', open: '/enquiries' } },
  { id: 'k_edit_reg', label: 'Edit a registration', who: staff, q: ['edit a registration', 'correct registration details', 'student typed wrong details', 'fix licence details before approval'],
    a: (ctx) => ({ text: ['admin', 'ceo'].includes(ctx.user.role) ? 'Open **Registrations** → the person → **Edit details**, correct anything (including licence details), then approve. For an approved student, open the student → **Edit student**.' : 'Ask an admin or the CEO: they can correct a registration (Registrations → Edit details) or a student\'s record (Edit student).' }) },
  { id: 'k_temp_password', label: 'Temporary passwords', q: ['temporary password', 'what is my temporary password', 'first time password', 'the office gave me a password'],
    a: 'A temporary password is shown once to the staff member who created or reset the account; they give it to you. When you sign in with it, the app asks you to choose your own (at least 8 characters, letters and numbers).' },
  { id: 'k_reset_other', label: "Reset someone's password", who: (u) => can(u, 'students.manage') || can(u, 'staff.manage'), q: ['reset password for a student', 'student forgot password', 'reset staff password', 'someone cant login', 'student cant sign in'],
    a: 'Open the student (Students) or staff member (Staff) → **Reset password**. A temporary password is shown once; give it to them and they choose their own when they sign in.' },
  { id: 'k_status', label: 'Student status', who: staff, q: ['change student status', 'withdraw a student', 'mark student completed', 'student status meaning', 'stop a student signing in'],
    a: 'Status goes Enrolled → In training → Completed → Certified, or Withdrawn. Change it on the student\'s page (Edit). To stop someone signing in, withdraw and suspend them.' },
  { id: 'k_add_staff', label: 'Add a staff member', who: (u) => can(u, 'staff.manage'), q: ['add a staff member', 'create staff account', 'new instructor account', 'add receptionist', 'employ new staff', 'add a new instructor', 'add staff'],
    a: { text: 'Open **Staff → Add staff member**, enter the name, phone, role and username. A temporary password is shown once; give it to the person. The CEO is notified of every new staff account.', open: '/staff' } },
  { id: 'k_suspend', label: 'Suspend a staff member', who: (u) => can(u, 'staff.manage'), q: ['suspend a staff', 'block a staff', 'deactivate account', 'staff left the job', 'reactivate staff'],
    a: 'Open the staff member → **Suspend** (they can\'t sign in) or **Reactivate**. Use **Sign out everywhere** if they lost their phone.' },
  { id: 'k_delete_account', label: 'Delete an account', who: role('ceo', 'developer'), q: ['how do i delete an account', 'delete a student', 'delete pin', 'remove an account permanently'],
    a: { text: 'Open **Delete accounts**, choose the account and enter your 4-digit delete PIN (created the first time). Accounts with no history are removed; accounts with payments or training are erased (personal details wiped, records kept). 5 wrong PINs lock deleting for 15 minutes.', open: '/delete-accounts' } },
  { id: 'k_roles', label: 'Account types', q: ['what are the account types', 'what roles are there', 'difference between admin and receptionist', 'what does an admin do', 'what does the ceo do', 'types of users'], re: /\bwhat\s+(does|do|can)\s+(an?\s+|the\s+)?(admin|ceo|developer|receptionist|instructor)s?\s+(do|see)\b/i,
    a: '- **Student**: own lessons, payments, CBT, certificate\n- **Instructor**: teaches, marks lessons done, CBT questions, clocks in\n- **Receptionist**: registrations, students, lessons, payments, expenses\n- **Admin**: all of that plus staff, reports, vehicles, bank feed, DSSP\n- **CEO**: everything, approvals, fees and rules, Oversight\n- **Developer**: technical maintenance; everything they do is visible to the CEO' },
  { id: 'k_my_powers', label: 'What can my account do?', q: ['what can my account do', 'what am i allowed to do', 'my permissions', 'what can i do in this app', 'what is my access'],
    a: (ctx) => ({ text: ({
      student: 'You can see your lessons (and confirm them), pay fees and see receipts, take CBT exams and download your certificate.',
      instructor: 'You see your own students and schedule, mark lessons complete, manage CBT questions, and clock in and out.',
      receptionist: 'You approve registrations, register students, schedule lessons, record and confirm payments, record expenses and clock in.',
      admin: 'Everything a receptionist does, plus staff accounts, reports, vehicles, bank feed import, DSSP enrolment and attendance.',
      ceo: 'Everything: approvals, fees and rules, discounts and link permissions, Oversight, audit trail, attendance rules and deleting accounts.',
      developer: 'Technical maintenance: System console, accounts and deleting accounts with your PIN. Everything you do is visible to the CEO.',
    })[ctx.user.role] || 'Ask the CEO what your account can do.' }) },

  // ───────── Lessons ─────────
  { id: 'k_confirm_lesson', label: 'How do I confirm my lesson?', who: role('student'), q: ['how do i confirm my lesson', 'confirm lesson', 'confirm my class', 'yes it happened', 'lesson waiting for confirmation', 'say a lesson happened', 'mark my lesson as done'],
    a: { text: 'Open **Lessons**, tap **Confirm your lesson**, then **Yes, it happened** (add a comment if you like). Only confirmed lessons count toward your certificate.', open: '/sessions?view=awaiting' } },
  { id: 'k_dispute', label: "My lesson didn't happen", who: role('student'), q: ['lesson didnt happen', 'lesson did not hold', 'instructor did not come', 'dispute a lesson', 'i did not have the lesson', 'wrong lesson marked complete'],
    a: { text: 'Open the lesson in **Lessons** and choose **No, this lesson did not happen**. Your answer goes straight to management.', open: '/sessions' } },
  { id: 'k_miss_lesson', label: 'Missing or moving a lesson', q: ['what if i miss a lesson', 'reschedule my lesson', 'i cant make my lesson', 'change my lesson time', 'postpone lesson', 'i cant make it to my lesson'], re: /\bcan'?t\s+(make|come|attend)\b.*\b(lesson|class|training)\b|\b(miss|missed|missing)\s+(my\s+|a\s+)?(lesson|class)\b/i,
    a: (ctx) => ({ text: ctx.user.role === 'student' ? 'Lessons are booked by the office. Call or message them as early as you can to move a lesson. A missed lesson does not count toward your progress.' : 'Open the lesson in **Lessons** to edit or cancel it, then schedule a new time.' }) },
  { id: 'k_not_counting', label: "A lesson doesn't count", q: ['lesson doesnt count', 'progress not updating', 'my lessons are not counting', 'why is my progress low'],
    a: "A lesson counts only after the instructor marks it complete **and** the student confirms it. Disputed or unconfirmed lessons don't count." },
  { id: 'k_confirm_window', label: 'How long to confirm a lesson?', q: ['how long do i have to confirm a lesson', 'confirm lesson deadline', 'lesson confirmation time', 'what if i dont confirm'],
    async a(ctx) {
      const st = await tryGet(ctx, '/settings');
      const h = st?.policy?.session_confirm_hours;
      return { text: `Confirm within ${h ? `**${h} hours**` : 'the time the school sets'} after the instructor marks it complete. Lessons not confirmed in time are reported to the CEO.` };
    } },
  { id: 'k_complete_lesson', label: 'How do I mark a lesson done?', who: role('instructor'), q: ['how do i mark a lesson done', 'complete a lesson', 'mark lesson complete', 'finish a lesson', 'lesson notes', 'record what we covered'],
    a: { text: 'After the lesson, open it in **Lessons** and tap **Complete lesson**. Write what you covered and how the student did. The student is then asked to confirm it.', open: '/sessions' } },
  { id: 'k_clash', label: 'Lesson clashes', who: (u) => can(u, 'sessions.schedule'), q: ['lesson clashes', 'cant schedule lesson', 'scheduling error', 'instructor already booked', 'car already booked'],
    a: 'The instructor or the vehicle is already booked at that time. Choose another time, instructor or vehicle. Only active vehicles can be booked.' },
  { id: 'k_cancel_lesson', label: 'Cancel or edit a lesson', who: (u) => can(u, 'sessions.schedule'), q: ['cancel a lesson', 'edit a lesson', 'delete a lesson', 'change lesson instructor'],
    a: { text: 'Open the lesson in **Lessons** to edit or cancel it.', open: '/sessions' } },
  { id: 'k_my_instructor', label: 'Who is my instructor?', who: role('student'), q: ['who is my instructor', 'my instructor name', 'who teaches me', 'instructor contact'],
    async a(ctx) {
      const d = await tryGet(ctx, '/dashboard');
      const name = d?.student?.instructor_name || d?.next?.instructor_name || (d?.sessions || []).find((s) => s.instructor_name)?.instructor_name;
      return { text: name ? `Your instructor is **${name}**.` : "You haven't been given an instructor yet. The office assigns one when you're approved." };
    } },
  { id: 'k_vehicles', label: 'Vehicles', q: ['which car will i use', 'vehicles', 'add a vehicle', 'car in maintenance', 'fleet'],
    a: (ctx) => (can(ctx.user, 'fleet.manage') ? { text: 'Vehicles are in **Settings → Fleet**: add them and mark active, in maintenance or retired. Only active vehicles can be booked.', open: '/settings?tab=fleet' } : { text: 'The office picks the vehicle when booking each lesson; it shows on the lesson.' }) },

  // ───────── CBT ─────────
  { id: 'k_cbt_how', label: 'How does the CBT work?', q: ['how does the cbt work', 'what is the pass mark', 'what score do i need to pass', 'how many attempts', 'how many questions', 'cbt time limit', 'theory exam rules', 'how is cbt marked'],
    async a(ctx) {
      const ex = await tryGet(ctx, '/cbt/exams');
      const list = Array.isArray(ex) ? ex.filter((e, i, a) => a.findIndex((x) => x.title === e.title) === i).slice(0, 4) : [];
      return { text: `Timed theory tests: questions are picked at random, your score shows when you finish, with explanations. Each exam shows how many attempts you have left. The **final** exam must be passed for a certificate.${list.length ? `\n${list.map((e) => `- **${e.title}**: ${plural(e.question_count, 'question')}, ${e.duration_min} min, pass mark ${e.pass_mark}%`).join('\n')}` : ''}` };
    } },
  { id: 'k_cbt_failed', label: 'I failed the CBT', who: role('student'), q: ['i failed the cbt', 'retake exam', 'failed the test', 'try the exam again', 'write the exam again', 'no attempts left', 'i did not pass the exam'],
    a: { text: 'Read the explanations after each attempt, practise, then try again if you have attempts left (shown on the exam). If none are left, ask the office.', open: '/cbt' } },
  { id: 'k_cbt_manage', label: 'Add CBT questions or exams', who: (u) => can(u, 'cbt.manage'), q: ['add questions', 'bulk import questions', 'create an exam', 'question bank', 'set pass mark', 'cbt results'],
    a: { text: 'In **CBT**: add questions one by one, use the starter pack, or **Bulk import** (Category | Question | A | B | C | D | Correct letter | Explanation per line). Build exams with number of questions, time limit, pass mark, attempts and categories; tick **Final exam** for the one that counts.', open: '/cbt' } },

  // ───────── Certificates ─────────
  { id: 'k_cert_req', label: 'How do I get my certificate?', q: ['how do i get my certificate', 'certificate requirements', 'when will i get my certificate', 'am i eligible for certificate', 'why no certificate yet', 'certificate not showing', 'when will my certificate be ready'],
    async a(ctx) {
      const base = 'You get a certificate when all three are true: every required lesson is done **and confirmed**, the **final CBT** is passed, and your balance is **₦0**. It is then made automatically (and may wait for approval).';
      if (ctx.user.role !== 'student') return { text: base + ' The student\'s page shows Eligible, or what is missing.' };
      const d = await tryGet(ctx, '/dashboard');
      const s = d?.student;
      if (!s) return { text: base, open: '/my-certificate' };
      if (s.certificate_status) return { text: `Your certificate is **${s.certificate_status === 'issued' ? 'ready' : s.certificate_status.replace(/_/g, ' ')}**${s.certificate_no ? ` (no. ${s.certificate_no})` : ''}.`, open: '/my-certificate' };
      const tick = (ok) => (ok ? '✓' : '✗');
      return { text: `${base}\n\nWhere you are:\n- ${tick(s.sessions_verified >= s.sessions_required)} Lessons confirmed: ${s.sessions_verified || 0} of ${s.sessions_required || '?'}\n- ${tick(s.cbt_passed)} Final CBT: ${s.cbt_passed ? 'passed' : 'not passed yet'}\n- ${tick(!(s.balance > 0))} Balance: ${s.balance > 0 ? naira(s.balance) + ' left' : 'paid in full'}`, open: '/my-certificate' };
    } },
  { id: 'k_cert_name', label: 'Name on my certificate', q: ['name on certificate is wrong', 'change name on certificate', 'certificate spelling', 'certificate name'],
    a: (ctx) => ({ text: ctx.user.role === 'student' ? 'Your certificate name is on your profile. If it is spelt wrong, tell the office **before** the certificate is approved.' : 'Edit the student\'s **Name on certificate**, or correct it on the Certificates page before approving.' }) },
  { id: 'k_cert_verify', label: 'Check a certificate is genuine', q: ['verify a certificate', 'is this certificate genuine', 'qr code on certificate', 'check certificate', 'fake certificate'],
    a: 'Scan the QR code on the certificate, or enter its code on the verification page. It shows whether the certificate is genuine.' },
  { id: 'k_cert_approve', label: 'Approve or issue certificates', who: (u) => can(u, 'certificates.approve'), q: ['approve certificate', 'issue certificate', 'certificates waiting', 'generate certificate', 'certificate design'],
    a: { text: 'Certificates are made automatically when a student becomes eligible. If automatic issue is off, they wait on the **Certificates** page: check the name, then approve. The CEO or developer sets the design in Certificate design.', open: '/certificates' } },

  // ───────── DSSP / enrolment links ─────────
  { id: 'k_dssp_what', label: 'What is DSSP?', q: ['what is dssp', 'what is frsc dssp', 'driving school standardisation', 'dssp meaning', 'frsc portal'],
    a: "DSSP is the FRSC's Driving School Standardisation Programme portal, where driving schools enrol their trainees. Marvel SMS can enrol students on DSSP for you, using the licence details from their registration." },
  { id: 'k_dssp_enrol', label: 'Enrol a student on DSSP', who: staff, q: ['how do i enrol a student on dssp', 'dssp enrolment', 'enrol on frsc', 'dssp failed', 'fix these before enrolling'],
    a: (ctx) => (can(ctx.user, 'dssp.enrol') ? "Open the student's page → **Enrol on DSSP**. If something is missing or in the wrong format, it's listed under *Fix these before enrolling on DSSP*: edit the student and try again. Choose the licence class (B for a private car) and confirm." : 'An admin or the CEO enrols students on DSSP from the student\'s page. You can share an enrolment link instead, if the CEO allows you (ask me "I need an enrolment link").') },
  { id: 'k_links_what', label: 'How do enrolment links work?', who: staff, q: ['what is an enrolment link', 'how do enrolment links work', 'who can share links', 'revoke a link', 'retry failed enrolment', 'enrolment link failed'],
    a: 'An enrolment link lets someone who isn\'t a Marvel student fill in the DSSP form on their phone and be enrolled automatically. Make one (or ask me: "I need an enrolment link"), share it, and watch each enrolment on the Enrolment links page; **Retry** a failed one, **Revoke** to stop a link. The CEO always can share links and switches it on for other staff.' },

  // ───────── Attendance ─────────
  { id: 'k_clock_refused', label: 'Clock in is refused', who: (u) => can(u, 'attendance.clock'), q: ['clock in refused', 'cant clock in', 'location error', 'clock in not working', 'too far from office', 'gps problem'],
    a: "Turn on location (GPS) and allow the app to use it. Make sure you're inside or very near the office (or on the saved office Wi-Fi); stand near a window for a better signal." },
  { id: 'k_spot', label: 'Spot checks', who: staff, q: ['what is a spot check', 'missed spot check', 'are you at work notification', 'im here button', 'spot check', 'what does im here mean'],
    a: 'A few times during work hours you may get "Are you at work?". Open it and tap **I\'m here** within the time allowed; it checks your location once. Unanswered or away-from-office checks are recorded as missed. Instructors are never checked during booked lessons.' },
  { id: 'k_tracking', label: 'Is the app tracking me?', who: staff, q: ['is the app tracking me', 'does the ceo see my location', 'location privacy', 'gps tracking', 'background location', 'does the ceo see where i am', 'can my boss see my location'],
    a: 'No background tracking. The app takes your location only when you tap Clock in, Clock out or I\'m here, after your phone asks. The CEO sees whether you were at the office and how far away, not a map of your movements.' },
  { id: 'k_forgot_clockout', label: 'Forgot to clock out', who: (u) => can(u, 'attendance.clock'), q: ['forgot to clock out', 'didnt clock out', 'auto clock out'],
    a: 'The day is closed automatically and marked as such. Try to clock out when you leave.' },
  { id: 'k_attendance_rules', label: 'Set work hours and spot checks', who: role('ceo'), q: ['set office location', 'set where the office is', 'work hours', 'spot check settings', 'set attendance rules', 'lateness grace', 'office wifi'],
    a: { text: 'Staff → Attendance → **Work hours and office**: stand in the office to capture its location, then set the allowed distance, work days and hours, grace minutes, spot checks per day, answer window and who is checked. You can also save the office Wi-Fi.', open: '/staff' } },

  // ───────── Accounts, sign-in, phone ─────────
  { id: 'k_signin', label: 'How do I sign in?', q: ['how do i sign in', 'how to login', 'i cant login', 'login problem', 'what is my username', 'sign in with student id'],
    a: 'Open marvel-sms.pages.dev, enter your username (students can use their Student ID, like MDS26-0004) and password, then **Sign in**. After 5 wrong passwords the account locks for a short time.' },
  { id: 'k_locked', label: 'My account is locked', q: ['my account is locked', 'too many wrong passwords', 'account locked', 'locked out'],
    a: 'Too many wrong passwords. Wait a few minutes, then try again carefully, or ask the office to reset your password.' },
  { id: 'k_forgot', label: 'I forgot my password', q: ['i forgot my password', 'forgot password', 'cant remember my password', 'reset my password', 'lost password'],
    a: 'On the sign-in page tap **Forgot your password?** and enter your username or Student ID. If your account has an email, a reset link is sent; otherwise the office is told and resets it for you.' },
  { id: 'k_auto_signout', label: 'Why was I signed out?', q: ['why was i signed out', 'it signed me out by itself', 'app keeps logging me out', 'automatic sign out', 'session timeout', 'my session ended'],
    a: 'To keep your account safe, the app signs you out after **5 minutes away** from it, or after **15 minutes** open without being touched. Just sign in again. Your phone notifications keep coming.' },
  { id: 'k_lost_phone', label: 'I lost my phone', q: ['lost my phone', 'sign out everywhere', 'someone used my account', 'phone stolen', 'log out other devices', 'someone is using my account', 'my account was hacked'],
    a: { text: 'Open **My profile → Sign out of all devices**, then change your password. Staff can also sign you out everywhere from your account page.', open: '/profile' } },
  { id: 'k_passport', label: 'Upload my passport photo', who: role('student'), q: ['upload passport photo', 'passport photograph', 'where do i upload my passport', 'add my photo for licence'],
    a: { text: 'Upload it from your **Home** page (the passport reminder card). You don\'t need it to register.', open: '/' } },
  { id: 'k_notif_trouble', label: "Notifications aren't working", q: ['not getting notifications', 'notifications not working', 'no notifications on iphone', 'not receiving alerts', 'push not working'],
    a: { text: 'Turn them on in My profile → Phone notifications and allow them when asked. On iPhone, add the app to your Home Screen first and open it from that icon. Check they aren\'t blocked in phone settings, then use **Send test**.', choices: [{ label: 'Turn on notifications', intent: 'notif_on' }, { label: 'Send me a test notification', intent: 'notif_test' }] } },
  { id: 'k_offline', label: 'Weak or no internet', q: ['no internet', 'app says offline', 'network is bad', 'sync label', 'working offline', 'connection problem', 'the app is not loading', 'app is slow', 'page is not loading'],
    a: 'Keep working. Changes are saved on the phone and sent when the connection returns (a sync label shows while waiting; tap it to retry). Don\'t enter the same thing twice.' },
  { id: 'k_not_available', label: '"Page not available"', q: ['page not available', 'i dont have access', 'access denied', 'cant open this page', 'permission denied'],
    a: "Your account type can't use that page. Ask the CEO if you think you should have access." },
  { id: 'k_maintenance', label: 'Everyone was signed out', q: ['everyone signed out', 'maintenance mode', 'app is under maintenance', 'the app is down', 'turn on maintenance mode'],
    a: (ctx) => ({ text: ctx.user.role === 'developer' ? 'Maintenance mode is switched in System; while on, everyone but developers is signed out and sees your message. The CEO is notified.' : 'The developer has turned on maintenance mode. Try again later.' }) },
  { id: 'k_contact', label: "School's contacts", q: ['school phone number', 'school address', 'where is the school located', 'where is your office', 'contact the school', 'office email', 'how do i reach you', 'how can i contact you', 'give me your number', 'your phone number', 'location of the office'],
    async a(ctx) {
      const s = (await tryGet(ctx, '/public/info'))?.school || {};
      const L = [s.address && `- Address: **${s.address}**`, s.phone && `- Phone: **${s.phone}**`, s.email && `- Email: ${s.email}`].filter(Boolean);
      return { text: L.length ? `**${s.name || 'Marvel Driving School'}**\n${L.join('\n')}` : "The school's contacts aren't set in the app yet. Ask at the office." };
    } },
  { id: 'k_hours', label: 'Opening hours', re: /\bwhat\s+time\s+(do|does|will)\s+(you|the\s+(school|office))\b|\b(are|is)\s+(you|the\s+(school|office))\s+(open|opened|working)\b/i, q: ['working hours', 'opening hours', 'what time do you open', 'what time do you close', 'office hours'],
    async a(ctx) {
      const st = await tryGet(ctx, '/settings');
      const at = st?.policy ? null : await tryGet(ctx, '/attendance/me');
      const p = st?.policy || at?.rules;
      return { text: p?.work_start ? `The office works from **${p.work_start} to ${p.work_end}**. Call the office to check before you come on a weekend or public holiday.` : 'Please call the office for opening hours.' };
    } },
  { id: 'k_what_app', label: 'What is this app?', q: ['what is marvel sms', 'what is this app', 'what does this app do', 'about the app'],
    a: 'Marvel SMS is Marvel Driving School\'s app: registration, lessons, payments and receipts, CBT exams, certificates, DSSP enrolment, staff attendance and the CEO\'s checks, in one place.' },
  { id: 'k_menu', label: 'Where are the pages?', q: ['where is the menu', 'i cant find a page', 'where is the more button', 'how do i move around the app', 'where is the bell'],
    a: 'On a phone the main pages are in the bar at the bottom; everything else is under **More**. On a computer, all pages are in the menu on the left. The bell opens notifications; your picture opens My profile. Or just ask me to open a page.' },
  { id: 'k_test_account', label: 'Test accounts', q: ['what is a test account', 'test account', 'test data'],
    a: "Test accounts are for trying the app. Test staff accounts can't change anything, and test accounts never count in the school's figures." },
  { id: 'k_assistant_private', label: 'Is this chat private?', q: ['is this chat private', 'who can see my chats', 'does the ceo see my messages', 'privacy of assistant', 'is my data safe'],
    a: 'Your conversations and what I learn from you are private to your account. I can only see and do what your own account can, and every change I make is recorded under your name like any other. The built-in assistant sends nothing outside the app.' },

  // ───────── CEO / dev oversight ─────────
  { id: 'k_oversight', label: 'What is Oversight?', who: role('ceo'), q: ['what is oversight', 'fraud checks', 'red flags', 'disputed lessons', 'after hours actions'],
    a: { text: 'Oversight lists what could signal mistakes or fraud: flagged payments, staff activity, disputed and never-confirmed lessons, voided/rejected payments, discounts (60 days), after-hours actions and failed sign-ins. Each says Clear when there\'s nothing to check.', open: '/oversight' } },
  { id: 'k_audit', label: 'What is the audit trail?', who: (u) => can(u, 'audit.view'), q: ['what is the audit trail', 'who changed this', 'history of changes', 'see what staff did', 'activity log'],
    a: { text: 'The audit trail records every change by everyone (including the developer): who, what, which record and when. Entries can\'t be edited or deleted. Filter by person, action or date.', open: '/audit' } },
  { id: 'k_reports_list', label: 'Which reports are there?', same: 'reports', who: (u) => can(u, 'reports.view') || can(u, 'payments.view'), q: ['what reports are there', 'daily cash up', 'financial summary', 'student list export', 'instructor report', 'csv for frsc'],
    a: { text: '- Financial summary\n- Student list\n- Outstanding balances (with phone numbers)\n- Daily cash-up\n- Instructor lessons\n- Certificate names\n- Students and payments spreadsheets (CSV)', open: '/reports' } },
  { id: 'k_daily_report', label: 'Write my daily report', who: (u) => can(u, 'dailyreport.write'), q: ['write my daily report', 'daily report', 'report my day', 'how do i report what i did today', 'send my report to the ceo', 'end of day report', 'submit my report'],
    a: { text: 'Open **Daily report**: say how your day was, what you achieved, any challenges and your plan for the next day. It goes to the CEO. You can change it until the end of the next day.', open: '/daily-reports' } },
  { id: 'k_daily_reports_ceo', label: 'Read staff daily reports', who: (u) => can(u, 'dailyreport.view'), q: ['staff daily reports', 'daily reports', 'what did my staff do today', 'who has not sent a report', 'read staff reports', 'how was my staff day'],
    a: { text: '**Daily reports** shows what each admin, receptionist and instructor wrote for a day, and who has not sent one. Use the date box to look at earlier days.', open: '/daily-reports' } },
  { id: 'k_review', label: 'Leave a review', who: (u) => can(u, 'reviews.write'), q: ['leave a review', 'drop a review', 'write a review', 'rate my instructor', 'review the school', 'give feedback', 'how do i review'],
    a: { text: 'Open **Reviews**, choose what it is about, pick your stars and write your review. You can send one at any time. It goes to the CEO with your name on it.', open: '/reviews' } },
  { id: 'k_reviews_ceo', label: 'Read student reviews', who: (u) => can(u, 'reviews.view'), q: ['student reviews', 'what are students saying', 'read reviews', 'ratings from students', 'student feedback'],
    a: { text: '**Reviews** shows every student review with the average rating. Use the tabs to see one subject, such as instructors or the car.', open: '/reviews' } },
  { id: 'k_controls', label: 'School controls', who: role('ceo'), q: ['school controls', 'allow cash', 'auto issue certificates', 'backdated payments', 'change bank account', 'payment account settings', 'set the bank account', 'turn off cash payments', 'stop cash payments'],
    a: { text: 'Settings → **Controls**: cash payments, large-payment limit, back-dated payment flag, lesson confirmation hours, automatic certificates and working hours. Settings → **Payment account**: the bank account students pay into.', open: '/settings?tab=policy' } },
  { id: 'k_send_message', label: 'Send a message or announcement', who: (u) => can(u, 'notifications.send'), q: ['send a message to students', 'announcement', 'notify all students', 'broadcast message', 'message a staff'],
    a: { text: 'Open **Inbox** (the bell) and send a message to a person or a group. You can also see messages you sent.', open: '/inbox' } },
  { id: 'k_db_edit', label: 'Edit a record (developer)', who: role('developer'), q: ['how do i edit a record', 'database edit', 'run a query', 'fix data', 'maintenance commands', 'edit a table'],
    a: { text: 'System → **Database**: browse tables, edit records in safe tables (each save needs your PIN; the CEO is told), or run read-only queries. System → **Commands** runs maintenance tasks.', open: '/system?tab=db' } },
];
