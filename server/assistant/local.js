// The built-in assistant: no outside AI service, nothing leaves the app, no cost.
//
// How it understands a message:
//  1. Words are normalised: lower case, common phrases joined ("clock in" → clockin, "turn off" → off),
//     synonyms mapped to one word (owe/outstanding/debt → balance), plurals trimmed, small typos corrected.
//  2. Every request it knows (an "intent") has example phrases. The message is scored against each one,
//     weighting rare words more (TF-IDF style). Pages the person can open are intents too.
//  3. "How do I…" questions are answered from the user guide (BM25 search over its sections and FAQ).
//  4. If it isn't sure, it offers the closest few as buttons. When the person taps one, it remembers that
//     wording → that request for THAT PERSON ONLY (assistant_memory), so next time it just does it.
//
// It acts exactly like the Claude version: it reads data and makes changes through the app's own API
// with the person's own sign-in, and changes still wait for "Do it". Each person's memory is private.
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { permsFor, ROLE_LABEL } = require('../auth');

// ───────────────────────── Words ─────────────────────────
const PHRASES = [
  [/\b(log|sign)\s*-?\s*out\b/g, ' signout '], [/\b(log|sign)\s*-?\s*in\b/g, ' signin '],
  [/\b(clock|check)\s*-?\s*me\s+in\b/g, ' clockin '], [/\b(clock|check)\s*-?\s*me\s+out\b/g, ' clockout '],
  [/\b(clock|check)\s*-?\s*in\b/g, ' clockin '], [/\b(clock|check)\s*-?\s*out\b/g, ' clockout '],
  [/\b(turn|switch|put)\s+(it\s+|them\s+|my\s+)?on\b|\benable\b|\bactivate\b/g, ' on '],
  [/\b(turn|switch|put)\s+(it\s+|them\s+|my\s+)?off\b|\bdisable\b|\bdeactivate\b|\bmute\b|\bsilence\b/g, ' off '],
  [/\bhome\s*screen\b/g, ' homescreen '], [/^\s*how\s+far\s*(boss|bro|sis|o+)?\s*[!?.]*\s*$/g, ' howfar '], [/\bwetin\b/g, ' what '],
  [/\b(dark|night)\s*mode\b/g, ' dark theme '], [/\b(light|day|bright)\s*mode\b/g, ' light theme '],
  [/\b(not|never|no\s+longer|isn'?t|aren'?t|doesn'?t|don'?t|didn'?t|won'?t|can'?t|cannot|couldn'?t|haven'?t|hasn'?t|wasn'?t)\s+(\w+\s+){0,2}?(work|working|show|showing|reflect|reflecting|come|coming|get|getting|receive|receiving|happen|happening|load|loading|open|opening|confirm|change|changed|count|counting|go|going|update|updating|see|find|sign|login|clock|clockin|reflected|attend|attended|pass|passed|accept|allow|let|send|sent|arrive|arrived|enter|load|loaded|play|ring|deliver|delivered|hold|held|approved|approve|reply|replied|respond)\b/g, (m) => ` problem ${m} `],
  [/\b(refused|rejecting|error|errors|wrong|broken|stuck|too\s+far|problem|issue|issues|trouble|failed|failing|hacked|stolen|nothing\s+(has\s+)?(changed|happened|showed|showing|reflected|came)|someone\s+(is\s+|has\s+been\s+)?(using|used|entered|in)\s+my)\b/g, (m) => ` problem ${m} `],
  [/\b(bank\s+)?account\s+(details|detail|number|no|num)\b|\bbank\s+account\b/g, ' bank number '], [/\bdownload\s+(the\s+|this\s+)?app\b/g, ' install app '],
  [/\bi\s*'?\s*a?m\s+here\b/g, ' imhere '], [/\b(did|do|have|has)\s+we\s+(make|made|earn|earned|collect|collected)\b/g, ' money '],
  [/\bsign(ed|ing)?\s*-?\s*up\b/g, ' register '], [/\b(go|going|dey\s+go|heading|off\s+to)\s+home\b/g, ' leave '],
  [/\b(which|what)\s+account\s+(do|should|can|will|to)\s+(i\s+)?(pay|send|transfer)/g, ' bank number pay '], [/\bhow\s+much\b/g, ' howmuch '], [/\bprice\s*-?\s*list\b/g, ' price list '],
];
const SYN = {
  notification: ['notification', 'notif', 'notifs', 'alert', 'push', 'reminder', 'ping'],
  enrol: ['enrol', 'enroll', 'enrolment', 'enrollment', 'enroling', 'enrolling', 'enrolled'],
  link: ['link', 'url'],
  lesson: ['lesson', 'class', 'session', 'training', 'drive', 'driving', 'learn', 'learning', 'lecture', 'attend', 'attended'],
  reflect: ['reflect', 'reflected', 'reflecting', 'reflection', 'credited', 'credit'],
  balance: ['balance', 'owe', 'owing', 'debt', 'debtor', 'outstanding', 'remaining', 'due', 'arrears', 'unpaid', 'left'],
  pay: ['pay', 'paying', 'payment', 'paid', 'transfer', 'transferred', 'deposit', 'send', 'sent'],
  part: ['instalment', 'installment', 'part', 'partial', 'half', 'once', 'full', 'fully', 'spread', 'split'],
  mark: ['mark', 'percentage', 'percent', 'score', 'scored'],
  again: ['again', 'retake', 'resit', 'repeat', 'retry', 'another'],
  database: ['database', 'db', 'table', 'sql', 'query'],
  history: ['history', 'record', 'records', 'list'],
  location: ['location', 'gps', 'whereabout', 'tracking', 'track', 'tracked'],
  contact: ['contact', 'reach', 'phone', 'address', 'office', 'located', 'call', 'email'],
  receipt: ['receipt', 'proof'],
  reject: ['rejected', 'reject', 'refused', 'declined', 'failed', 'bounced'],
  fee: ['fee', 'charge', 'tuition'],
  price: ['price', 'pricing', 'cost', 'costing', 'pricelist', 'tariff', 'rate'],
  course: ['course', 'package', 'programme', 'program', 'plan'],
  student: ['student', 'learner', 'trainee'],
  staff: ['staff', 'worker', 'employee', 'team'],
  register: ['registration', 'register', 'registered', 'application', 'applicant', 'enquiry', 'enquirie', 'signup'],
  exam: ['exam', 'cbt', 'quiz', 'theory'],
  test: ['test', 'testing'],
  certificate: ['certificate', 'cert', 'certified', 'certification', 'certify'],
  approve: ['approval', 'approve', 'approving', 'accept', 'accepting', 'admit'],
  dark: ['dark', 'night'], light: ['light', 'bright'],
  open: ['open', 'go', 'goto', 'take', 'navigate', 'show', 'view', 'see', 'display', 'where', 'find', 'search', 'lookup'],
  create: ['create', 'make', 'generate', 'new', 'produce', 'issue'],
  password: ['password', 'passcode', 'pwd'],
  photo: ['photo', 'picture', 'pic', 'avatar', 'dp', 'image'],
  today: ['today', 'todays', 'tonight'],
  week: ['week', 'weekly'],
  month: ['month', 'monthly'],
  money: ['revenue', 'income', 'sale', 'money', 'earning', 'profit'],
  report: ['report', 'statement', 'pdf', 'export', 'csv'],
  expense: ['expense', 'spending', 'spent', 'spend', 'fuel', 'diesel', 'petrol'],
  discount: ['discount', 'reduction', 'rebate'],
  next: ['next', 'upcoming', 'coming', 'future', 'tomorrow'],
  forget: ['forget', 'erase', 'clear', 'wipe', 'delete'],
  remember: ['remember', 'learned', 'learnt', 'memory', 'know'],
  install: ['install', 'homescreen'],
  tour: ['tour', 'walkthrough', 'onboarding', 'around'],
  hello: ['hi', 'hello', 'hey', 'howfar', 'morning', 'afternoon', 'evening', 'greeting'],
  thanks: ['thanks', 'thank', 'thx', 'tnx', 'appreciate', 'cheers'],
  progress: ['progress', 'ready', 'readiness', 'completed', 'finished', 'done', 'far'],
  schedule: ['schedule', 'book', 'booking', 'arrange'],
  bank: ['bank', 'banking'],
  attendance: ['attendance', 'clocked', 'duty', 'present', 'absent', 'late', 'shift'],
  inbox: ['inbox', 'message', 'unread', 'update'],
  vehicle: ['vehicle', 'car', 'fleet'],
  profile: ['profile', 'account'],
  help: ['help', 'assist', 'capable', 'able', 'feature'],
  summary: ['summary', 'overview', 'doing', 'performance', 'figure', 'stat', 'statistic', 'numbers', 'dashboard'],
  who: ['who', 'whom', 'which'],
  record: ['add', 'log', 'enter', 'capture'],
  arrive: ['arrived', 'arrive', 'reached', 'resume', 'start', 'starting', 'came', 'come'],
  leave: ['leaving', 'leave', 'going', 'close', 'closing', 'end', 'ending', 'finish'],
};
const STOP = new Set(('a an the to of and or is are am be been being i me my mine we us our you your it its this that these those '
  + 'please pls plz abeg kindly can could would will shall should do does did doing have has had for with from in at by as so just '
  + 'now want wants need needs like get got let tell give oga sir ma madam o oh ooo dey na make sure also any some there here about '
  + 'how what when why up into via than then them they their he she him her his hers ok okay yes no not dont don t can t s d ll re ve m '
  + 'very really much many all every each was were if happen happens happened work works working way does but haven hasn isn aren wasn weren didn doesn won wouldn couldn shouldn didnt doesnt isnt cant wont made out'.split(' ').join(' ')).split(/\s+/));
// Everyday words that are neither requests nor names (so they never get searched as a student's name).
const IGNORE = new Set(('monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october '
  + 'november december yesterday time people person group already still yet well good great fine one two three first last latest recent '
  + 'something anything everything someone anyone nothing thing things stuff matter matters way right quick quickly fast asap urgent boss bro sis guy guys').split(/\s+/));

const CANON = new Map();
for (const [c, list] of Object.entries(SYN)) for (const w of list) CANON.set(w, c);
const stem = (w) => (w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 4 && /(ss|sh|ch|x)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const canon = (w) => CANON.get(w) || CANON.get(stem(w)) || (w.length > 5 && w.endsWith('ed') && (CANON.get(w.slice(0, -2)) || CANON.get(w.slice(0, -1)))) || stem(w);

function rawWords(text) {
  let s = ' ' + String(text || '').toLowerCase().replace(/[’‘`]/g, "'") + ' ';
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  return s.replace(/'s\b/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
}
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// ───────────────────────── Formatting ─────────────────────────
const TZ = 'Africa/Lagos';
const naira = (n) => '₦' + Math.round(Number(n) || 0).toLocaleString('en-NG');
const lagosDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TZ });
const addDays = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }) : '');
function when(localTime) { // "2026-12-31T15:45" (already Lagos time)
  if (!localTime) return '';
  const [d, t = '00:00'] = String(localTime).split('T');
  const [hh, mm] = t.split(':').map(Number);
  const time = `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`;
  const today = lagosDay();
  if (d === today) return `today, ${time}`;
  if (d === addDays(today, 1)) return `tomorrow, ${time}`;
  const dt = new Date(d + 'T12:00:00Z');
  return `${dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}, ${time}`;
}
const plural = (n, w, many = w + 's') => `${n} ${n === 1 ? w : many}`;
const list = (rows, n = 6) => rows.slice(0, n).map((r) => `- ${r}`).join('\n') + (rows.length > n ? `\n- …and ${rows.length - n} more` : '');

// ───────────────────────── What it can do ─────────────────────────
// The person's permissions, including the ones the CEO switches on per person (enrolment links, discounts).
const permsOf = (u) => [...permsFor(u.role), ...(require('../routes/extenrol').canShare(u) ? ['enrol.share'] : []), ...(require('../discounts').canDiscount(u) ? ['discount.give'] : []), ...(require('../auth').mayConfirm(u) ? ['payments.confirm'] : [])];
const can = (u, p) => permsOf(u).includes(p);
const staff = (u) => u.role !== 'student';
const isRole = (...r) => (u) => r.includes(u.role);
const STATUS_WORD = { pending: 'waiting to be confirmed', confirmed: 'confirmed', rejected: 'rejected', void: 'voided', voided: 'voided' };

/** Finds students by the leftover words of the message (their name or code). */
async function findStudents(ctx) {
  const q = ctx.rest.join(' ').trim();
  if (!q) return { q, rows: [] };
  ctx.step(`Searched students for "${q}"`);
  const rows = await ctx.get(`/students?q=${encodeURIComponent(q)}`);
  return { q, rows: Array.isArray(rows) ? rows : [] };
}
/** One student, or a reply asking which (as buttons). */
async function oneStudent(ctx, intentId, what) {
  if (ctx.param) return { id: Number(ctx.param) };
  const { q, rows } = await findStudents(ctx);
  if (!q) return { reply: { text: `Which student? Say their name or student ID, e.g. "${what} Ada Okafor".` } };
  if (!rows.length) return { reply: { text: `I couldn't find a student matching "${q}".` } };
  if (rows.length === 1) return { id: rows[0].id, row: rows[0] };
  return {
    reply: {
      text: `I found ${plural(rows.length, 'student')} matching "${q}". Which one?`,
      choices: rows.slice(0, 5).map((s) => ({ label: `${s.full_name} · ${s.student_code || s.username}`, intent: `${intentId}#${s.id}` })),
    },
  };
}

const INTENTS = [
  // ── Conversation ──
  { id: 'greet', label: 'Hello', re: /^\s*(hi+|hello|hey|hiya|good\s+(morning|afternoon|evening|day)|how\s+far|howdy)\b[\s\w!,.]{0,12}$/i, ex: ['hi', 'hello', 'hey there', 'good morning', 'good afternoon', 'good evening', 'howfar'],
    run: (ctx) => ({ text: `Hi ${ctx.first}! What can I do for you? You can type in your own words, or tap one of these:`, choices: ctx.suggest() }) },
  { id: 'help', label: 'What can you do?', re: /\b(what\s+(can|do)\s+you\s+do|what\s+are\s+you|who\s+are\s+you|how\s+(do|can)\s+you\s+help|what\s+can\s+i\s+ask)\b/i, ex: ['what can you do', 'help', 'help me', 'how do you work', 'what are you able to do', 'what features'],
    run: (ctx) => ({
      text: `I'm the built-in assistant. I can:\n- **Do things** for you, like ${staff(ctx.user) ? 'making an enrolment link, ' : ''}turning on notifications${can(ctx.user, 'attendance.clock') ? ', clocking you in' : ''} (I always show a change before it happens)\n- **Find things**: ${ctx.user.role === 'student' ? 'your balance, your next lesson, your payments' : "today's lessons, a student's balance, payments to confirm"}\n- **Open any page** for you\n- **Answer "how do I…?"** from the app's guide\n\nI learn how *you* ask for things, privately to your account. Try one of these:`,
      choices: ctx.suggest(),
    }) },
  { id: 'thanks', label: 'Thanks', re: /^\s*(thanks?|thank\s+you|thx|tnx|ok(ay)?\s+thanks?)\b/i, ex: ['thank you', 'thanks a lot', 'ok thanks', 'great thanks', 'cheers'],
    run: () => ({ text: "You're welcome! Anything else?" }) },
  { id: 'whoami', label: 'Who am I signed in as?', re: /\bwho\s+am\s+i\b|\bwhich\s+account\b|\bmy\s+(role|account\s+type)\b/i, must: ['profile'], ex: ['who am i', 'which account is this', 'my role', 'what account am i using', 'my account type'],
    run: (ctx) => ({ text: `You're signed in as **${ctx.user.full_name}** (@${ctx.user.username}), a${/^[aeiou]/i.test(ROLE_LABEL[ctx.user.role] || '') ? 'n' : ''} ${ROLE_LABEL[ctx.user.role] || ctx.user.role}${ctx.user.is_test ? ' test account' : ''}.` }) },
  { id: 'date', label: "What's the date?", not: ['lesson', 'course', 'price', 'part'], ex: ['what is the date today', 'what day is it', 'today date'],
    run: () => ({ text: `Today is ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ })}.` }) },

  // ── This phone ──
  { id: 'notif_on', label: 'Turn on notifications', ex: ['on notifications', 'i want notifications on my phone', 'get phone alerts', 'push notifications', 'allow notifications'],
    must: ['notification'], not: ['off', 'test', 'inbox', 'unread'],
    run: () => ({ text: 'Tap the button below. When your phone asks, choose **Allow**.', feature: 'notifications_on' }),
    after: (ok, result) => (ok ? `${result} You'll now get lesson reminders, payment updates and school messages.` : null) },
  { id: 'notif_off', label: 'Turn off notifications', ex: ['off notifications', 'stop sending me alerts', 'no more notifications', 'turn off push'],
    must: ['notification'], also: ['off'],
    run: () => ({ text: 'Tap the button below to turn phone notifications off on this device.', feature: 'notifications_off' }) },
  { id: 'notif_test', label: 'Send me a test notification', ex: ['send a test notification', 'test notification', 'test my notifications', 'check if notifications work'],
    must: ['notification'], also: ['test'],
    run: () => ({ text: 'Sending a test notification to your devices…', feature: 'test_notification' }) },
  { id: 'theme_dark', label: 'Dark theme', ex: ['dark theme', 'switch to dark', 'make the screen dark'], must: ['dark'],
    run: () => ({ text: 'Dark theme is on.', feature: 'theme_dark' }) },
  { id: 'theme_light', label: 'Light theme', ex: ['light theme', 'switch to light', 'make the screen light'], must: ['light'],
    run: () => ({ text: 'Light theme is on.', feature: 'theme_light' }) },
  { id: 'tour', label: 'Show me around the app', ex: ['start the tour', 'show me around', 'app tour', 'walk me through the app', 'replay the welcome tour'], must: ['tour'],
    run: () => ({ text: 'Starting the tour.', feature: 'start_tour' }) },
  { id: 'install', label: 'Install the app', ex: ['install the app', 'add to homescreen', 'download the app', 'put the app on my phone'], must: ['install'], re: /\b(put|add|get|keep|save)\s+(the\s+|this\s+)?app\s+(on|to|in)\b/i,
    run: () => ({ text: 'Tap the button to install Marvel SMS on this phone. On iPhone: Safari → Share → **Add to Home Screen**.', feature: 'install_app' }) },
  { id: 'signout', label: 'Sign out', ex: ['signout', 'sign me out', 'logout of the app', 'exit my account'], must: ['signout'],
    run: () => ({ text: 'Tap the button to sign out.', feature: 'sign_out' }) },
  { id: 'clockin', label: 'Clock me in', ex: ['clockin', 'i have arrived at work', 'mark me present', 'start my shift', 'i am at the office'],
    who: (u) => can(u, 'attendance.clock'), not: ['clockout', 'leave'], act: true,
    run: () => ({ text: "Tap the button to clock in. It sends your phone's location once, to check you're at the office.", feature: 'clock_in' }) },
  { id: 'clockout', label: 'Clock me out', ex: ['clockout', 'i am leaving work', 'end my shift', 'going home now', 'close for the day'],
    who: (u) => can(u, 'attendance.clock'), act: true,
    run: () => ({ text: 'Tap the button to clock out. It sends your location once.', feature: 'clock_out' }) },
  { id: 'my_attendance', label: 'Did I clock in today?', ex: ['did i clockin today', 'my attendance', 'what time did i clockin', 'am i clocked in', 'have i clocked out'],
    who: (u) => can(u, 'attendance.clock'), ask: true,
    async run(ctx) {
      ctx.step('Checked your attendance');
      const d = await ctx.get('/attendance/me');
      const t = d.today;
      if (!t || !t.clock_in) return { text: "You haven't clocked in today.", choices: [{ label: 'Clock me in', intent: 'clockin' }] };
      return { text: `You clocked in at **${clock(t.clock_in)}**${t.late ? ' (late)' : ''}${t.clock_out ? ` and out at **${clock(t.clock_out)}**` : ". You haven't clocked out yet"}.` };
    } },

  // ── Students: their own things ──
  { id: 'my_balance', label: 'How much do I still owe?', ex: ['howmuch do i owe', 'my balance', 'what is left to pay', 'outstanding fees', 'howmuch have i paid', 'my fees', 'remaining balance'],
    who: isRole('student'), must: ['balance', 'fee', 'pay'], not: ['bank', 'number'], how: -0.3,
    async run(ctx) {
      ctx.step('Checked your account');
      const d = await ctx.get('/students/me');
      const s = d.student || {};
      const waiting = (d.payments || []).filter((p) => p.status === 'pending');
      const line = s.balance > 0 ? `You still owe **${naira(s.balance)}**. You've paid ${naira(s.total_paid)} of ${naira(s.total_charged)}.` : `You're fully paid up. You've paid ${naira(s.total_paid)} in all.`;
      const w = waiting.length ? `\n${plural(waiting.length, 'payment')} of ${naira(waiting.reduce((a, p) => a + Number(p.amount), 0))} ${waiting.length === 1 ? 'is' : 'are'} waiting to be confirmed, so ${waiting.length === 1 ? "it isn't" : "they aren't"} counted yet.` : '';
      return { text: line + w, choices: s.balance > 0 ? [{ label: 'How do I pay?', intent: 'pay_how' }] : [] };
    } },
  { id: 'my_payments', label: 'Has my payment been confirmed?', ex: ['my payments', 'did my payment go through', 'has my payment been confirmed', 'payment status', 'my receipts', 'my transfer received', 'why was my payment rejected', 'payment refused', 'payment history', 'show my payment history'],
    who: isRole('student'), must: ['pay', 'receipt'], not: ['balance', 'bank', 'number'], how: -0.3,
    async run(ctx) {
      ctx.step('Checked your payments');
      const rows = await ctx.get('/payments/mine');
      if (!rows.length) return { text: "You haven't recorded any payments yet.", choices: [{ label: 'How do I pay?', intent: 'pay_how' }] };
      return {
        text: `Your latest payments:\n${list(rows.map((p) => `${naira(p.amount)} on ${p.paid_on}: **${STATUS_WORD[p.status] || p.status}**${p.reject_reason ? ` (${p.reject_reason})` : ''}`), 4)}`,
        open: null,
      };
    } },
  { id: 'pay_how', label: 'How do I pay?', ex: ['how do i pay', 'bank details', 'account number', 'school bank account', 'where do i pay', 'pay my fees', 'i want to pay', 'where do i send the money', 'which account do i pay into'],
    who: isRole('student'), must: ['pay', 'fee', 'bank', 'number'], how: 0.15,
    async run(ctx) {
      const d = await ctx.get('/dashboard');
      const b = d.bank || {};
      return {
        text: `Pay by bank transfer to:\n- **${b.bank_name || 'the school bank'}**\n- Account number: **${b.account_number || '—'}**\n- Name: ${b.account_name || '—'}\n${b.instructions ? b.instructions + '\n' : ''}\nThen tap **I've made a payment** on the Pay page and upload your receipt. You can pay in parts: choose **Part payment** when you submit.`,
        open: '/pay',
      };
    } },
  { id: 'my_next_lesson', label: 'When is my next lesson?', ex: ['when is my next lesson', 'my next class', 'when is my class', 'upcoming lessons', 'when do i drive next', 'my lessons', 'lessons to confirm'],
    who: isRole('student'), must: ['lesson', 'next'],
    async run(ctx) {
      ctx.step('Checked your lessons');
      const d = await ctx.get('/dashboard');
      const n = d.next;
      const parts = [n ? `Your next lesson is **${when(n.local_time) || new Date(n.scheduled_at).toLocaleString('en-GB', { timeZone: TZ })}**${n.instructor_name ? ` with ${n.instructor_name}` : ''}${n.plan_no ? ` (lesson ${n.plan_no}: ${n.plan_title})` : n.topic ? ` (${n.topic})` : ''}.` : "You don't have a lesson booked yet. The office schedules them; you'll get a notification."];
      if (d.toConfirm?.length) parts.push(`You have ${plural(d.toConfirm.length, 'finished lesson')} to confirm. Confirmed lessons count towards your certificate.`);
      return { text: parts.join('\n'), open: d.toConfirm?.length ? '/sessions?view=awaiting' : null };
    } },
  { id: 'my_progress', label: 'How far am I in my training?', ex: ['my progress', 'how many lessons have i done', 'how far am i in training', 'lessons left', 'when will i finish'],
    who: isRole('student'), must: ['progress', 'lesson', 'certificate'],
    async run(ctx) {
      ctx.step('Checked your training');
      const d = await ctx.get('/dashboard');
      const done = (d.sessions || []).filter((t) => t.status === 'completed' && t.student_confirmed_at).length;
      const passed = (d.attempts || []).some((a) => a.passed);
      const s = d.student || {};
      return {
        text: `- Confirmed lessons: **${done}**${d.toConfirm?.length ? ` (+${d.toConfirm.length} waiting for you to confirm)` : ''}\n- Theory test (CBT): **${passed ? 'passed' : 'not passed yet'}**\n- Fees: **${s.balance > 0 ? naira(s.balance) + ' still to pay' : 'fully paid'}**\n- Certificate: **${d.cert ? 'issued' : 'not yet'}**${s.expected_end_date ? `\nYour course is planned to end on ${s.expected_end_date}.` : ''}`,
      };
    } },
  { id: 'cbt', label: 'Take a CBT exam', ex: ['take an exam', 'cbt', 'practice test', 'theory test', 'my exam results', 'write the exam'], must: ['exam'],
    async run(ctx) {
      if (ctx.user.role !== 'student') return { text: 'Opening CBT.', open: '/cbt' };
      const d = await ctx.get('/dashboard');
      const last = (d.attempts || []).find((a) => a.submitted_at);
      return { text: `${last ? `Your last result: **${last.percent}%** in ${last.title} (${last.passed ? 'passed' : 'not passed'}). ` : ''}Opening CBT. Pick an exam and tap Start when you're ready.`, open: '/cbt' };
    } },
  { id: 'my_certificate', label: 'My certificate', ex: ['my certificate', 'download my certificate', 'certificate status'],
    who: isRole('student'), must: ['certificate'],
    run: () => ({ text: 'Opening My certificate. It shows what you still need, or the download button once it is issued.', open: '/my-certificate' }) },

  // ── Everyone ──
  { id: 'inbox', label: 'Do I have new messages?', ex: ['my inbox', 'unread messages', 'do i have any messages', 'show my notifications', 'any updates for me', 'what did i miss'],
    must: ['inbox', 'notification'], not: ['on', 'off', 'test'],
    async run(ctx) {
      const d = await ctx.get('/notifications/unread-count');
      return { text: d.n ? `You have **${plural(d.n, 'unread message')}**. Opening your inbox.` : 'No unread messages. Opening your inbox.', open: '/inbox' };
    } },
  { id: 'password', label: 'Change my password', ex: ['change my password', 'reset my password', 'new password', 'update password'], must: ['password'],
    run: () => ({ text: "For your safety I never handle passwords. I've opened **My profile**: tap **Change password** there. (Changing it signs you out on your other devices.)", open: '/profile' }) },
  { id: 'photo', label: 'Change my profile picture', ex: ['change my profile picture', 'update my photo', 'change avatar', 'upload my picture'], must: ['photo'],
    run: () => ({ text: "Opening My profile. Tap your picture to upload a photo or choose an avatar.", open: '/profile' }) },
  { id: 'learned', label: 'What have you learned about me?', ex: ['what have you learned about me', 'what do you remember', 'what do you know about me', 'my assistant memory', 'show what you learned'],
    must: ['remember'], not: ['forget'],
    async run(ctx) {
      const rows = await db.many('SELECT phrase, intent, uses FROM assistant_memory WHERE user_id=$1 AND taught ORDER BY uses DESC, last_used DESC LIMIT 10', [ctx.user.id]);
      const used = (await db.one('SELECT count(DISTINCT intent)::int AS n FROM assistant_memory WHERE user_id=$1', [ctx.user.id])).n;
      if (!rows.length) return { text: `You haven't taught me any wordings yet. When I'm not sure what you mean and you tap an option, I remember it, only for your account.${used ? ` I also keep count of the ${plural(used, 'thing')} you ask for most, to suggest them first.` : ''}` };
      return {
        text: `Only you can see this. When you say these words, I know what you mean:\n${list(rows.map((r) => `"${r.phrase}" → ${ctx.labelOf(r.intent)}${r.uses > 1 ? ` (${r.uses}×)` : ''}`), 10)}`,
        choices: [{ label: 'Forget all of it', intent: 'forget' }],
      };
    } },
  { id: 'forget', label: 'Forget what you learned about me', ex: ['forget what you learned', 'clear your memory', 'reset what you know about me', 'delete my assistant data', 'forget me'],
    must: ['forget'], also: ['remember'],
    async run(ctx) {
      const n = (await db.one('SELECT count(*)::int AS n FROM assistant_memory WHERE user_id=$1', [ctx.user.id])).n;
      if (!n) return { text: "There's nothing to forget: I haven't learned anything from you yet." };
      return { text: 'Here is what I will do. Tap **Do it** to confirm.', action: { method: 'POST', path: '/assistant/memory/forget', body: {}, summary: 'Forget everything I have learned from you (your wordings and what you ask for most).' } };
    },
    done: () => "Done. I've forgotten everything I learned from you. I'll start learning afresh." },

  // ── Staff ──
  { id: 'enrol_link', label: 'I need an enrolment link', ex: ['i need an enrolment link', 'create an enrol link', 'generate enrolment link', 'new enrol link', 'share an enrolment link', 'make a dssp link', 'link for enrolment'],
    who: (u) => can(u, 'enrol.share'), must: ['link'], also: ['enrol'], not: ['who', 'show'], act: true, re: /\b(enrol+|enrol+ment|dssp)\s+link\b|\blink\s+for\s+(enrol+ment|dssp)\b/i,
    run(ctx) {
      const t = ctx.text;
      const quoted = /["“']([^"”']{2,60})["”']/.exec(t)?.[1];
      const named = /\b(?:called|named|labell?ed|label|for)\s+(?!\d)(?!the\s+next\b)([a-z][\w&' -]{1,50}?)(?=\s+(?:for|that|which|lasting|valid|expir\w*|with|and)\b|[.,!?]|$)/i.exec(t)?.[1];
      const label = (quoted || named || '').trim().replace(/\s+(group|people)$/i, (m) => m) || null;
      const dm = /(\d+)\s*(day|week|month)s?\b/i.exec(t) || (/\ba\s+(week|month)\b/i.exec(t) ? [null, '1', /\ba\s+(week|month)\b/i.exec(t)[1]] : null);
      const days = dm ? Number(dm[1]) * ({ day: 1, week: 7, month: 30 }[dm[2].toLowerCase()]) : 7;
      const um = /(\d+)\s*(people|persons?|uses?|students?|times|enrol\w*|users?|slots?)\b/i.exec(t);
      const uses = um ? Number(um[1]) : null;
      const body = { ...(label ? { label: label.slice(0, 80) } : {}), expires_days: Math.min(365, Math.max(1, days)), ...(uses ? { max_uses: Math.min(1000, uses) } : {}) };
      return {
        text: `Here's the link I'll make. Tap **Do it**.${label || uses ? '' : '\n(Tip: you can say e.g. "enrolment link for Church group, 14 days, 20 people".)'}`,
        action: { method: 'POST', path: '/enrol-links', body, summary: `Create an enrolment link${body.label ? ` called "${body.label}"` : ''} that lasts ${plural(body.expires_days, 'day')}${body.max_uses ? `, for up to ${plural(body.max_uses, 'person', 'people')}` : ''}.` },
      };
    },
    done: (data) => `Here's your enrolment link:\n${data.share_url}\nShare it on WhatsApp or SMS. Everyone who uses it shows up on the **Enrolment links** page.` },
  { id: 'enrol_links_page', label: 'Show my enrolment links', ex: ['my enrolment links', 'show enrol links', 'who used my link', 'enrolment links page', 'revoke a link'],
    who: (u) => can(u, 'enrol.share'), must: ['link'], also: ['open', 'who'],
    run: () => ({ text: 'Opening Enrolment links.', open: '/enrol-links' }) },
  { id: 'today_lessons', label: "What lessons are on today?", ex: ['lessons today', 'what is on today', 'today schedule', 'my lessons today', 'who is driving today', 'today'],
    who: (u) => can(u, 'sessions.view'), must: ['today', 'lesson'], not: ['clockin', 'attendance'],
    async run(ctx) {
      const t = lagosDay();
      ctx.step("Checked today's lessons");
      let rows = await ctx.get(`/sessions?from=${t}&to=${t}&order=asc`);
      if (ctx.user.role === 'instructor') rows = rows.filter((s) => s.instructor_id === ctx.user.id);
      rows = rows.filter((s) => s.status !== 'cancelled');
      if (!rows.length) return { text: 'No lessons today.', open: '/sessions' };
      return { text: `${plural(rows.length, 'lesson')} today:\n${list(rows.map((s) => `${when(s.local_time).replace('today, ', '')}: **${s.student_name}**${ctx.user.role === 'instructor' ? '' : ` with ${s.instructor_name}`}${s.status !== 'scheduled' ? ` (${s.status})` : ''}`), 8)}`, open: '/sessions' };
    } },
  { id: 'week_lessons', label: 'Lessons coming up this week', ex: ['upcoming lessons', 'lessons this week', 'next lessons', 'lessons coming up', 'tomorrow lessons'],
    who: (u) => can(u, 'sessions.view'), must: ['lesson'], also: ['next', 'week'],
    async run(ctx) {
      const t = lagosDay();
      ctx.step('Checked the coming lessons');
      let rows = await ctx.get(`/sessions?from=${t}&to=${addDays(t, 7)}&order=asc&status=scheduled`);
      if (ctx.user.role === 'instructor') rows = rows.filter((s) => s.instructor_id === ctx.user.id);
      if (!rows.length) return { text: 'No lessons booked for the next 7 days.', open: '/sessions' };
      return { text: `${plural(rows.length, 'lesson')} in the next 7 days:\n${list(rows.map((s) => `${when(s.local_time)}: **${s.student_name}**${ctx.user.role === 'instructor' ? '' : ` with ${s.instructor_name}`}`), 8)}`, open: '/sessions?view=upcoming' };
    } },
  { id: 'schedule_lesson', label: 'Schedule a lesson', ex: ['schedule a lesson', 'book a lesson', 'arrange a driving lesson', 'new lesson for a student', 'fix a class'],
    who: (u) => can(u, 'sessions.schedule'), must: ['schedule', 'lesson'], act: true,
    run: () => ({ text: "Opening Lessons. Tap **Schedule lesson**, pick the student, instructor, car and time. Leave the lesson plan on *Next in plan* to follow the 26-lesson plan. I'll be here if you get stuck.", open: '/sessions' }) },
  { id: 'book_student', label: 'Book a lesson', ex: ['schedule a lesson', 'book a lesson', 'i want a lesson', 'book my next class', 'change my lesson time'],
    who: isRole('student'), must: ['schedule', 'lesson'], also: ['schedule'],
    async run(ctx) {
      const d = await ctx.get('/dashboard');
      const n = d.next;
      return { text: `Lessons are booked by the school office, and you get a notification when one is set.${n ? ` Your next one is **${when(n.local_time)}**.` : ''} To ask for a lesson or change a time, call or message the office.` };
    } },
  { id: 'find_student', label: 'Find a student', ex: ['find student', 'search for a student', 'open student', 'look up student', 'student record', 'student details'],
    who: (u) => can(u, 'students.view'), must: ['student', 'open'], needRest: true,
    async run(ctx) {
      const one = await oneStudent(ctx, 'find_student', 'find');
      if (one.reply) return one.reply;
      const s = one.row || (await ctx.get(`/students/${one.id}`)).student;
      return { text: `Opening **${s.full_name}** (${s.student_code || s.username})${s.balance > 0 ? `: owes ${naira(s.balance)}` : ''}.`, open: `/students/${one.id}` };
    } },
  { id: 'student_balance', label: "A student's balance", ex: ['howmuch does owe', 'balance of student', 'what is outstanding for', 'fees left for', 'has paid', 'student owe'],
    who: (u) => can(u, 'payments.view'), must: ['balance', 'pay', 'fee'], needRest: true,
    async run(ctx) {
      const one = await oneStudent(ctx, 'student_balance', 'how much does … owe:');
      if (one.reply) return one.reply;
      ctx.step('Checked their account');
      const d = await ctx.get(`/students/${one.id}`);
      const s = d.student;
      const waiting = (d.payments || []).filter((p) => p.status === 'pending').length;
      return { text: `**${s.full_name}** (${s.student_code}): ${s.balance > 0 ? `owes **${naira(s.balance)}**` : 'fully paid'}. Paid ${naira(s.total_paid)} of ${naira(s.total_charged)}.${waiting ? ` ${plural(waiting, 'payment')} waiting to be confirmed.` : ''}`, choices: [{ label: `Open ${s.full_name}`, intent: `open:/students/${one.id}` }] };
    } },
  { id: 'student_lessons', label: "A student's lessons", ex: ['lessons of student', 'when is next lesson for', 'student schedule', 'how many lessons has done'],
    who: (u) => can(u, 'sessions.view'), must: ['lesson'], needRest: true,
    async run(ctx) {
      const one = await oneStudent(ctx, 'student_lessons', 'lessons for');
      if (one.reply) return one.reply;
      ctx.step('Checked their lessons');
      const rows = await ctx.get(`/sessions?student_id=${one.id}&order=asc`);
      const next = rows.find((s) => s.status === 'scheduled' && new Date(s.scheduled_at) > new Date());
      const done = rows.filter((s) => s.status === 'completed').length;
      const name = rows[0]?.student_name || one.row?.full_name || 'This student';
      return { text: `**${name}**: ${plural(done, 'lesson')} done. ${next ? `Next: **${when(next.local_time)}** with ${next.instructor_name}.` : 'Nothing booked next.'}`, choices: [{ label: `Open ${name}`, intent: `open:/students/${one.id}` }] };
    } },
  { id: 'pending_payments', label: 'Payments waiting to be confirmed', ex: ['payments to confirm', 'pending payments', 'unconfirmed receipts', 'receipts waiting', 'who has paid', 'new payments'],
    who: (u) => can(u, 'payments.confirm'), must: ['pay', 'receipt'], not: ['balance'], how: -0.3,
    async run(ctx) {
      ctx.step('Checked waiting payments');
      const rows = await ctx.get('/payments?status=pending');
      if (!rows.length) return { text: 'No payments are waiting to be confirmed.' };
      const total = rows.reduce((a, p) => a + Number(p.amount), 0);
      return { text: `**${plural(rows.length, 'payment')}** (${naira(total)}) waiting to be confirmed:\n${list(rows.map((p) => `${p.student_name}: ${naira(p.amount)} (${p.paid_on})`), 5)}\nOpen a payment to check the receipt and confirm it.`, open: '/payments' };
    } },
  { id: 'outstanding', label: 'Who still owes money?', ex: ['who owes money', 'who is owing', 'total outstanding', 'debtors list', 'unpaid fees', 'students with balance'],
    who: (u) => can(u, 'payments.view'), must: ['balance'], also: ['who'], noRest: true,
    async run(ctx) {
      ctx.step('Checked balances');
      const rows = (await ctx.get('/students')).filter((s) => s.status === 'active' && Number(s.balance) > 0).sort((a, b) => b.balance - a.balance);
      if (!rows.length) return { text: 'Nobody owes anything right now.' };
      const total = rows.reduce((a, s) => a + Number(s.balance), 0);
      return { text: `**${plural(rows.length, 'student')}** owe **${naira(total)}** in all. Highest:\n${list(rows.map((s) => `${s.full_name} (${s.student_code}): ${naira(s.balance)}`), 5)}\nThe Outstanding balances report on the Reports page lists everyone.`, choices: can(ctx.user, 'reports.view') ? [{ label: 'Open Reports', intent: 'open:/reports' }] : [] };
    } },
  { id: 'registrations', label: 'Show new registrations', ex: ['new registrations', 'pending registrations', 'who registered', 'new applications', 'applicants waiting', 'approve a registration'],
    who: (u) => can(u, 'enquiries.manage'), must: ['register'],
    async run(ctx) {
      ctx.step('Checked registrations');
      const rows = await ctx.get('/enquiries?status=new');
      if (!rows.length) return { text: 'No new registrations waiting.', open: '/enquiries' };
      return { text: `**${plural(rows.length, 'new registration')}**:\n${list(rows.map((e) => `${e.full_name}${e.course_name ? ` (${e.course_name})` : ''}`), 5)}\nOpen one to check the details and approve it.`, open: '/enquiries' };
    } },
  { id: 'approvals', label: 'Anything waiting for approval?', ex: ['pending approvals', 'anything to approve', 'approval requests', 'what needs my approval', 'my requests'],
    must: ['approve'], not: ['register'],
    async run(ctx) {
      const rows = await ctx.get('/approvals?status=pending');
      return { text: rows.length ? `**${plural(rows.length, 'request')}** waiting for approval. Opening Approvals.` : 'Nothing is waiting for approval.', open: '/approvals' };
    } },
  { id: 'summary', label: 'How are we doing this month?', ex: ['how are we doing', 'how are we doing this month', 'business summary', 'revenue this month', 'school summary', 'howmuch did we make', 'dashboard figures'],
    who: isRole('ceo', 'admin'), must: ['summary', 'money', 'month'],
    async run(ctx) {
      ctx.step('Checked the dashboard');
      const d = await ctx.get('/dashboard');
      const n = d.n || {};
      const L = [];
      if (n.revenue_month != null) L.push(`Income this month: **${naira(n.revenue_month)}**${d.money?.revenue_last_month ? ` (last month ${naira(d.money.revenue_last_month)})` : ''}`);
      if (d.money?.expenses_month != null) L.push(`Expenses this month: ${naira(d.money.expenses_month)}`);
      if (n.outstanding != null) L.push(`Owed by students: **${naira(n.outstanding)}**`);
      if (n.active_students != null) L.push(`Active students: ${n.active_students}${n.new_this_month != null ? ` (${n.new_this_month} new this month)` : ''}`);
      if (n.lessons_done_7 != null) L.push(`Lessons done in the last 7 days: ${n.lessons_done_7}; booked for the next 7: ${n.lessons_next_7 ?? '—'}`);
      if (n.pending_payments) L.push(`Payments waiting to be confirmed: ${n.pending_payments}`);
      if (d.enquiries_new) L.push(`New registrations: ${d.enquiries_new}`);
      if (n.cbt_pass_rate != null) L.push(`CBT pass rate: ${n.cbt_pass_rate}%`);
      return { text: L.length ? list(L, 10) : 'Opening your home page.', open: L.length ? null : '/' };
    } },
  { id: 'staff_today', label: 'Who has clocked in today?', ex: ['who clocked in today', 'who came to work today', 'staff on duty', 'who is at work', 'attendance today', 'who is late today', 'who is absent'],
    who: (u) => can(u, 'attendance.view'), must: ['attendance', 'staff', 'clockin', 'arrive'], also: ['who', 'today'],
    async run(ctx) {
      const t = lagosDay();
      ctx.step("Checked today's attendance");
      const d = await ctx.get(`/attendance?from=${t}&to=${t}`);
      const rows = d.rows || [];
      if (!rows.length) return { text: 'Nobody has clocked in yet today.', open: '/staff' };
      return { text: `${plural(rows.length, 'person', 'people')} clocked in today:\n${list(rows.map((r) => `${r.full_name}: in ${clock(r.clock_in)}${r.late ? ' (late)' : ''}${r.clock_out ? `, out ${clock(r.clock_out)}` : ''}`), 10)}`, open: '/staff' };
    } },
  { id: 'record_expense', label: 'Record an expense', ex: ['record an expense', 'add expense', 'i spent money on fuel', 'log an expense', 'bought fuel'],
    who: (u) => can(u, 'expenses.record'), must: ['expense'],
    run: () => ({ text: 'Opening Expenses. Tap **Record expense**, enter the amount and what it was for, and attach the receipt.', open: '/expenses' }) },
  { id: 'record_payment', label: 'Record a payment', ex: ['record a payment', 'student paid cash', 'add payment for student', 'enter a payment'],
    who: (u) => can(u, 'payments.record'), must: ['pay'], also: ['record'],
    run: () => ({ text: "Opening Payments. Tap **Record payment**, pick the student and enter the amount. Someone else confirms it (you can't confirm your own).", open: '/payments' }) },
  { id: 'new_student', label: 'Register a new student', ex: ['register a new student', 'add a student', 'new student', 'enrol a new student', 'create student account'],
    who: (u) => can(u, 'students.manage'), must: ['student'], also: ['create', 'register', 'record'], noRest: true, how: -0.1,
    run: () => ({ text: 'Opening Students. Tap **New student** and fill in their details. Their licence details are needed for DSSP.', open: '/students' }) },
  { id: 'reports', label: 'Download a report', ex: ['download a report', 'financial report', 'export students', 'day close report', 'monthly report'],
    who: (u) => can(u, 'reports.view') || can(u, 'payments.view'), must: ['report'], same: 'open:/reports',
    run: () => ({ text: 'Opening Reports. Each report downloads as a PDF or CSV.', open: '/reports' }) },
  { id: 'lesson_plan', label: 'The lesson plan', ex: ['lesson plan', 'edit lesson plan', 'what is lesson 5', 'the 26 lessons', 'what do we teach in lesson'],
    must: ['lesson', 'plan'], also: ['plan'], not: ['schedule'],
    async run(ctx) {
      const d = await ctx.get('/lesson-plan');
      const plan = Array.isArray(d.plan) ? d.plan : [];
      const m = /\blesson\s*(\d{1,2})\b/i.exec(ctx.text);
      if (m && plan[Number(m[1]) - 1]) { const l = plan[Number(m[1]) - 1]; return { text: `Lesson ${m[1]}: **${l.title}**${l.kind ? ` (${l.kind === 'both' ? 'theory and practical' : l.kind})` : ''}.` }; }
      if (d.can_edit) return { text: `The plan has ${plural(plan.length, 'lesson')}. Opening it so you can edit it.`, open: '/lesson-plan' };
      return { text: `The school's plan has ${plural(plan.length, 'lesson')}:\n${list(plan.map((l, i) => `${i + 1}. ${l.title}`), 8)}\nAsk "what is lesson 12?" for any one.` };
    } },
  { id: 'system', label: 'Is the system OK?', ex: ['server errors', 'system health', 'any errors today', 'is the system ok', 'clear signin lockouts', 'run maintenance'],
    who: (u) => can(u, 'system.manage'),
    run: (ctx) => (/lock|unlock|maint|command|migrat|tool/i.test(ctx.text)
      ? { text: 'Opening System → Commands. Each command shows what it does before it runs.', open: '/system?tab=tools' }
      : { text: 'Opening System → Errors.', open: '/system?tab=errors' }) },
];

// Everyday questions about how the app and the school work (knowledge.js), answered like any other request.
for (const k of require('./knowledge')) {
  INTENTS.push({ id: k.id, label: k.label, ex: k.q, who: k.who, re: k.re, same: k.same, kb: true,
    run: async (ctx) => { const r = typeof k.a === 'function' ? await k.a(ctx) : k.a; return typeof r === 'string' ? { text: r } : { ...r }; } });
}

// Pages, as intents of their own ("open settings", "where is the audit trail").
const PAGE_WORDS = {
  '/': ['home', 'home page', 'main page'], '/students': ['students list', 'all students', 'students page'], '/staff': ['staff list', 'staff page', 'all staff'],
  '/sessions': ['lessons page', 'all lessons', 'lessons list'], '/lesson-plan': ['edit lesson plan page'],
  '/pay': ['pay page', 'payment page'], '/payments': ['payments page', 'payments list'], '/expenses': ['expenses page'],
  '/cbt': ['cbt page', 'exams page'], '/certificates': ['certificates page', 'issue certificates'], '/my-certificate': ['my certificate page'],
  '/certificates/design': ['certificate design', 'design certificate template'], '/enquiries': ['registrations page'], '/inbox': ['inbox', 'notifications inbox'],
  '/daily-reports': ['daily reports page', 'daily report page'], '/reviews': ['reviews page'],
  '/reports': ['reports page'], '/approvals': ['approvals page'], '/oversight': ['oversight', 'oversight page', 'staff activity'], '/audit': ['audit trail', 'audit log', 'history of changes'],
  '/settings': ['settings', 'settings page'], '/system': ['system', 'system console', 'developer console'], '/enrol-links': ['enrolment links page'],
  '/delete-accounts': ['delete accounts', 'delete an account', 'remove account'], '/profile': ['my profile', 'profile page', 'account settings'],
  '/settings?tab=bank': ['bank settings', 'school bank account details'], '/settings?tab=courses': ['courses settings', 'course list', 'courses'],
  '/settings?tab=prices': ['price list settings', 'edit price list page'], '/settings?tab=fleet': ['vehicles', 'fleet', 'cars list'], '/settings?tab=plan': ['lesson plan settings'],
  '/settings?tab=school': ['school details', 'school settings'], '/settings?tab=policy': ['policy settings', 'rules settings'], '/settings?tab=bankfeed': ['bank feed settings'],
  '/system?tab=errors': ['server errors page'], '/system?tab=logins': ['sign in history', 'failed signin'], '/system?tab=db': ['database', 'database tables'],
  '/system?tab=tools': ['commands', 'maintenance commands'], '/system?tab=accounts': ['all accounts'], '/sessions?view=awaiting': ['lessons waiting for confirmation'],
};
const TAB_BASE = (p) => p.split('?')[0];

// ───────────────────────── Index ─────────────────────────
const prep = (phrase) => [...new Set(rawWords(phrase).filter((w) => !STOP.has(w) && !/^\d+$/.test(w)).map(canon))];
// The whole wording, small words included ("how does … work" vs "… now"), to break ties between close meanings.
const rawSet = (phrase) => new Set(rawWords(phrase).map(canon));
const jac = (x, y) => { let i = 0; for (const t of x) if (y.has(t)) i++; return i / ((x.size + y.size - i) || 1); };
const VOCAB = new Set();
const KNOWN_RAW = new Set();
const remember = (phrase) => { for (const w of rawWords(phrase)) if (!STOP.has(w) && !/^\d+$/.test(w)) { KNOWN_RAW.add(w); VOCAB.add(canon(w)); } };
for (const it of INTENTS) { it.exR = it.ex.map(rawSet); it.exT = it.ex.map(prep); it.ex.forEach(remember); for (const k of ['must', 'also', 'not']) (it[k] || []).forEach((w) => VOCAB.add(w)); }
for (const words of Object.values(PAGE_WORDS)) words.forEach(remember);
for (const [c, l] of Object.entries(SYN)) { VOCAB.add(c); l.forEach((w) => KNOWN_RAW.add(w)); }
const PAGE_EX = Object.fromEntries(Object.entries(PAGE_WORDS).map(([p, l]) => [p, l.map(prep)]));
const PAGE_RAW = Object.fromEntries(Object.entries(PAGE_WORDS).map(([p, l]) => [p, l.map(rawSet)]));

// Inverse document frequency over all example phrases: rare words count more.
const DF = new Map();
let NDOCS = 0;
for (const ex of [...INTENTS.flatMap((i) => i.exT), ...Object.values(PAGE_EX).flat()]) { NDOCS++; for (const t of ex) DF.set(t, (DF.get(t) || 0) + 1); }
const idf = (t) => Math.log(1 + NDOCS / (DF.get(t) || 0.5));

function fuzzy(w) {
  if (w.length < 4) return null;
  const max = w.length >= 7 ? 2 : 1;
  let best = null;
  let bd = max + 1;
  for (const k of KNOWN_RAW) {
    if (Math.abs(k.length - w.length) > max || (k[0] !== w[0] && (w.length < 6 || k[1] !== w[1]))) continue;
    const d = lev(w, k, max);
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}
/** Two known words written together ("pricelist", "clockin", "paymentlink"). */
function split(w) {
  if (w.length < 6) return null;
  for (let i = 3; i <= w.length - 3; i++) {
    const x = canon(w.slice(0, i)); const y = canon(w.slice(i));
    if (VOCAB.has(x) && VOCAB.has(y) && !STOP.has(w.slice(0, i)) && !STOP.has(w.slice(i))) return [x, y];
  }
  return null;
}
/** Reads a message: known words (canonical), the rest (names, labels) and whether it's a question. */
function analyse(text) {
  const toks = new Set();
  const rest = [];
  for (const w of rawWords(text)) {
    if (STOP.has(w) || IGNORE.has(w) || /^\d+$/.test(w)) continue;
    let c = canon(w);
    if (!VOCAB.has(c)) { const f = fuzzy(w); if (f) c = canon(f); }
    if (!VOCAB.has(c)) { const parts = split(w); if (parts) { parts.forEach((p) => toks.add(p)); continue; } }
    if (VOCAB.has(c)) toks.add(c); else rest.push(w);
  }
  const question = /\?\s*$/.test(text) || /^\s*(did|have|has|am|was|is|are|what|when|which|who|how|where|why|do|does|can|could|should)\b/i.test(text);
  const how = /^\s*(how|where)\b(?!\s+much|\s+many|\s+far)/i.test(text);
  return { text, toks: [...toks], rest, question, how, raw: rawSet(text), problem: toks.has('problem') };
}
const key = (a) => [...a.toks].sort().join(' ').slice(0, 200);

function scoreEx(a, ex) {
  const q = new Set(a.toks);
  let hit = 0; let exW = 0; let qW = 0;
  for (const t of ex) { const w = idf(t); exW += w; if (q.has(t)) hit += w; }
  for (const t of q) qW += idf(t);
  if (!exW || !qW) return 0;
  return 0.55 * (hit / exW) + 0.45 * (hit / qW);
}
function scoreIntent(it, a) {
  const q = new Set(a.toks);
  if (it.must && !it.must.some((t) => q.has(t)) && !(it.re && it.re.test(a.text))) return 0;
  if (it.not && it.not.some((t) => q.has(t))) return 0;
  if (it.needRest && !a.rest.length) return 0;
  let s = Math.max(...it.exT.map((ex, i) => scoreEx(a, ex) + 0.15 * jac(a.raw, it.exR[i])));
  if (it.re && it.re.test(a.text)) s = Math.max(s, it.kb ? 1.2 : 0.95);
  if (it.how && a.how) s += it.how;
  if (it.also && it.also.some((t) => q.has(t))) s += 0.08;
  if (it.noRest && a.rest.length) s -= 0.15;
  if (it.act && a.question) s -= 0.15;
  if (it.ask && !a.question) s -= 0.2;
  if (a.problem && !it.kb && !it.exT.some((ex) => ex.includes('problem'))) s -= 0.25; // "not working" is a question, not a request
  return s;
}

// ───────────────────────── The guide ─────────────────────────
const GUIDE = fs.readFileSync(path.join(__dirname, 'guide.md'), 'utf8');
const ROLE_SECTIONS = { 5: 'student', 6: 'instructor', 7: 'receptionist', 8: 'admin', 9: 'ceo', 10: 'developer' };
const DOCS = [];
(function buildGuide() {
  const parts = GUIDE.split(/\n(?=#{2,3} )/);
  for (const p of parts) {
    const m = /^(#{2,3}) (.+)\n([\s\S]*)$/.exec(p.trim());
    if (!m) continue;
    const head = m[2].trim();
    if (/^(Contents|Marvel SMS|1\. How to use)/.test(head)) continue;
    const num = Number(/^(\d+)/.exec(head)?.[1]);
    const body = m[3].replace(/\n{2,}/g, '\n').trim();
    if (/^12\. Troubleshooting/.test(head)) {
      for (const line of body.split('\n')) {
        const q = /^(.+?[.?!”"])(?=[A-Z“])(.+)$/.exec(line.trim());
        if (q && !/^ProblemWhat/.test(line)) DOCS.push({ head: q[1].replace(/[“”"]/g, '').trim(), body: q[2].trim(), faq: true, role: null });
      }
      continue;
    }
    if (body.length < 30 || /ActionStudentInstructor/.test(body)) continue;
    DOCS.push({ head, body, faq: false, role: ROLE_SECTIONS[num] || null });
  }
  for (const d of DOCS) {
    const tf = new Map();
    const add = (t, w) => tf.set(t, (tf.get(t) || 0) + w);
    for (const w of rawWords(d.head)) if (!STOP.has(w) && !/^\d+$/.test(w)) add(canon(w), 3);
    for (const w of rawWords(d.body)) if (!STOP.has(w) && !/^\d+$/.test(w)) add(canon(w), 1);
    d.tf = tf;
    d.headT = new Set(rawWords(d.head).map(canon));
    d.len = [...tf.values()].reduce((x, y) => x + y, 0);
  }
})();
const GDF = new Map();
for (const d of DOCS) for (const t of d.tf.keys()) GDF.set(t, (GDF.get(t) || 0) + 1);
const AVGLEN = DOCS.reduce((x, d) => x + d.len, 0) / Math.max(1, DOCS.length);
for (const d of DOCS) for (const t of d.tf.keys()) VOCAB.add(t); // guide words are known words too (not names)

function searchGuide(a, user) {
  const terms = a.toks.filter((t) => t !== 'on' && t !== 'off');
  if (!terms.length) return [];
  const N = DOCS.length;
  const out = [];
  for (let i = 0; i < DOCS.length; i++) {
    const d = DOCS[i];
    let s = 0; let hits = 0;
    for (const t of terms) {
      const f = d.tf.get(t);
      if (!f) continue;
      hits++;
      const df = GDF.get(t) || 0;
      const w = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      s += w * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.len / AVGLEN));
    }
    if (!s) continue;
    s *= 0.6 + 0.4 * (hits / terms.length);
    if (!d.faq && terms.some((t) => d.headT.has(t))) s *= 1.2;
    if (d.role) s *= d.role === user.role ? 1.25 : 0.75;
    out.push({ i, s });
  }
  return out.sort((x, y) => y.s - x.s).slice(0, 3);
}
function guideAnswer(i) {
  const d = DOCS[i];
  let body = d.body.replace(/^[^\n]{0,90}·[^\n]*\n/, (l) => (/\b(CEO|Admin|Receptionist|Instructor|Student|Developer|Everyone)\b/.test(l) && l.length < 110 ? '' : l));
  if (body.length > 700) body = body.slice(0, 700).replace(/\s+\S*$/, '') + '…';
  return d.faq ? `**${d.head}**\n${body}` : `From the guide, **${d.head.replace(/^[\d.]+\s*/, '')}**:\n${body}`;
}

// ───────────────────────── Memory (each person's own) ─────────────────────────
// Only what the person TAUGHT (by tapping an option) changes how their words are understood. Confident guesses
// are kept too, but only to suggest what they use most; a guess never overrides a taught meaning.
async function learn(userId, k, intent, { taught = false } = {}) {
  if (!k) return;
  const cur = await db.one('SELECT intent, taught FROM assistant_memory WHERE user_id=$1 AND phrase=$2', [userId, k]);
  if (!cur) return db.query('INSERT INTO assistant_memory (user_id, phrase, intent, taught) VALUES ($1,$2,$3,$4)', [userId, k, intent, taught]);
  if (cur.intent === intent) return db.query('UPDATE assistant_memory SET uses=uses+1, taught=taught OR $3, last_used=now() WHERE user_id=$1 AND phrase=$2', [userId, k, taught]);
  if (taught || !cur.taught) return db.query('UPDATE assistant_memory SET intent=$3, uses=1, taught=$4, last_used=now() WHERE user_id=$1 AND phrase=$2', [userId, k, intent, taught]);
}
const memoryOf = (userId) => db.many('SELECT phrase, intent, uses, taught FROM assistant_memory WHERE user_id=$1 ORDER BY last_used DESC LIMIT 300', [userId]);

// ───────────────────────── The person's options ─────────────────────────
function available(user, pagesFor) {
  const its = INTENTS.filter((it) => !it.who || it.who(user));
  const pages = pagesFor(user).filter(([p]) => !p.includes(':id'));
  const allowedBase = new Set(pages.map(([p]) => p));
  const pageIntents = Object.entries(PAGE_EX).filter(([p]) => allowedBase.has(TAB_BASE(p))).map(([p, exT]) => {
    const title = pages.find(([b]) => b === TAB_BASE(p))?.[1]?.replace(/\s*\(.*$/, '') || p;
    return { id: `open:${p}`, label: `Open ${PAGE_WORDS[p][0].replace(/\bpage\b/, '').trim() || title}`, exT, exR: PAGE_RAW[p], page: p };
  });
  return { its, pageIntents };
}
const DEFAULT_SUGGEST = {
  student: ['my_balance', 'my_next_lesson', 'pay_how', 'notif_on'],
  instructor: ['today_lessons', 'clockin', 'week_lessons', 'notif_on'],
  receptionist: ['registrations', 'pending_payments', 'enrol_link', 'clockin'],
  admin: ['summary', 'outstanding', 'enrol_link', 'clockin'],
  ceo: ['summary', 'enrol_link', 'outstanding', 'notif_on'],
  developer: ['system', 'learned', 'notif_on', 'help'],
};
async function suggestions(user, pagesFor) {
  const { its } = available(user, pagesFor);
  const ok = new Set(its.map((i) => i.id));
  const mine = (await db.many(`SELECT intent, sum(uses)::int AS n FROM assistant_memory WHERE user_id=$1 GROUP BY intent ORDER BY n DESC LIMIT 6`, [user.id]))
    .map((r) => r.intent).filter((i) => ok.has(i) && !['greet', 'thanks', 'help'].includes(i));
  const ids = [...new Set([...mine, ...(DEFAULT_SUGGEST[user.role] || DEFAULT_SUGGEST.student)])].filter((i) => ok.has(i)).slice(0, 4);
  return ids.map((i) => ({ label: INTENTS.find((x) => x.id === i).label, intent: i }));
}

// ───────────────────────── Thinking ─────────────────────────
const toolId = (intent) => `loc_${Buffer.from(intent).toString('base64url')}_${Math.random().toString(36).slice(2, 10)}`;
const intentOfTool = (tid) => { const m = /^loc_([\w-]+)_[a-z0-9]+$/.exec(tid || ''); try { return m ? Buffer.from(m[1], 'base64url').toString() : null; } catch { return null; } };

/** Builds the assistant message (same shape the Claude version stores) from what an intent decided. */
function toMessage(intentId, r, steps) {
  const content = [];
  for (const s of steps) content.push({ type: 'step', text: s });
  if (r.text) content.push({ type: 'text', text: r.text });
  if (r.open) content.push({ type: 'tool_use', id: toolId(intentId), name: 'open_page', input: { path: r.open } });
  if (r.feature) content.push({ type: 'tool_use', id: toolId(intentId), name: 'phone_feature', input: { feature: r.feature } });
  if (r.action) content.push({ type: 'tool_use', id: toolId(intentId), name: 'do_action', input: { method: r.action.method, path: r.action.path, body_json: JSON.stringify(r.action.body || {}), summary: r.action.summary } });
  if (r.choices?.length) content.push({ type: 'choices', options: r.choices });
  return { content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: null };
}

/**
 * Decides what a message means (no side effects): an intent, a guide section, a few choices, or nothing.
 * `mem` is the person's remembered wordings.
 */
function classify(a, text, user, { its, pageIntents, mem = [] }) {
  const qs = new Set(a.toks);
  const navBoost = qs.has('open') ? 0.1 : 0;
  const cands = [
    ...its.map((it) => ({ id: it.id, label: it.label, s: scoreIntent(it, a) })),
    ...pageIntents.map((p) => ({ id: p.id, label: p.label, s: Math.max(...p.exT.map((ex, i) => scoreEx(a, ex) + 0.15 * jac(a.raw, p.exR[i]))) * 0.92 + navBoost - (a.problem ? 0.25 : 0) })),
  ];
  // What this person usually means by similar words.
  const freq = {};
  for (const m of mem) {
    freq[m.intent] = (freq[m.intent] || 0) + m.uses;
    const mt = new Set(m.phrase.split(' '));
    const inter = a.toks.filter((t) => mt.has(t)).length;
    const jac = inter / (new Set([...a.toks, ...mt]).size || 1);
    if (m.taught && jac >= 0.6) { const c = cands.find((x) => x.id === m.intent); if (c) c.s = Math.max(c.s, 0.55 + 0.35 * jac); }
  }
  for (const c of cands) if (freq[c.id]) c.s += Math.min(0.05, 0.01 * freq[c.id]);
  if (a.question) for (const c of cands) if (its.find((i) => i.id === c.id)?.kb) c.s += 0.04;
  cands.sort((x, y) => y.s - x.s);
  if (a.question && cands[0]?.id.startsWith('open:')) {
    const kb = cands.find((c) => its.find((i) => i.id === c.id)?.kb);
    if (kb && kb.s >= cands[0].s - 0.2) { cands.splice(cands.indexOf(kb), 1); cands.unshift(kb); kb.s = Math.max(kb.s, cands[1].s + 0.1); }
  }
  const [best, second] = cands;
  const g = searchGuide(a, user);
  const gTop = g[0]?.s || 0;
  const guideStrong = gTop >= 4;

  const sameThing = (x, y) => !!x && !!y && (x.id === y.same || y.id === x.same || x.same === y.id || (x.same && x.same === y.same));
  for (const c of cands) c.same = its.find((i) => i.id === c.id)?.same;
  const clear = best && best.s >= 0.6 && (best.s - (second?.s || 0) >= 0.1 || best.s >= 0.85 || sameThing(best, second));
  const howTo = a.question && /^\s*(how|why|what happens|can i|can we|is it possible)/i.test(text);
  const bestKb = !!its.find((i) => i.id === best?.id)?.kb;
  const base = { best, second, g, gTop, cands };
  if (clear && (bestKb || !(howTo && guideStrong && best.s < 0.8))) return { ...base, kind: 'intent', id: best.id };
  if (guideStrong && (howTo || !best || best.s < 0.45)) {
    const more = cands.filter((c) => c.s >= 0.4).slice(0, 2).map((c) => ({ label: c.label, intent: c.id }));
    const alt = g.slice(1, 3).filter((x) => x.s >= gTop * 0.6).map((x) => ({ label: `Guide: ${DOCS[x.i].head.replace(/^[\d.]+\s*/, '')}`, intent: `guide:${x.i}` }));
    return { ...base, kind: 'guide', id: `guide:${g[0].i}`, choices: [...more, ...alt].slice(0, 3) };
  }
  const opts = cands.filter((c) => c.s >= 0.3).slice(0, 3).map((c) => ({ label: c.label, intent: c.id }));
  if (gTop >= 3) opts.push({ label: `Guide: ${DOCS[g[0].i].head.replace(/^[\d.]+\s*/, '')}`, intent: `guide:${g[0].i}` });
  if (opts.length === 1 && opts[0].intent.startsWith('guide:')) return { ...base, kind: 'guide', id: opts[0].intent, choices: [] };
  if (opts.length === 1 && best.s >= 0.45) return { ...base, kind: 'intent', id: best.id };
  if (opts.length) return { ...base, kind: 'choices', choices: opts.slice(0, 4) };
  return { ...base, kind: 'none' };
}

/**
 * The local brain. Same contract as one model call: reads the conversation, returns the next assistant
 * message. `env` = { req, callApi, pagesFor }.
 */
async function think(messages, env) {
  const { req, callApi, pagesFor } = env;
  const user = req.user;
  const last = messages[messages.length - 1];
  const blocks = Array.isArray(last?.content) ? last.content : [{ type: 'text', text: String(last?.content || '') }];
  const textBlock = blocks.find((b) => b.type === 'text');
  const pick = blocks.find((b) => b.type === 'pick');
  const { its, pageIntents } = available(user, pagesFor);
  const byId = (idp) => {
    const [base, param] = String(idp).split('#');
    if (base.startsWith('open:')) return { it: pageIntents.find((p) => p.id === base) || (/^open:\/students\/\d+$/.test(base) && pagesFor(user).some(([p]) => p === '/students/:id') ? { id: base, page: base.slice(5) } : null), param };
    if (base.startsWith('guide:')) return { it: { id: base, guide: Number(base.slice(6)) }, param };
    return { it: its.find((i) => i.id === base) || null, param };
  };
  const labelOf = (idp) => { const { it } = byId(idp); return it?.label || (it?.guide != null ? `guide: ${DOCS[it.guide]?.head}` : idp); };

  // A reply to what was waiting (Do it / Not now / the phone's result).
  if (!textBlock) {
    const prev = [...messages].reverse().find((m) => m.role === 'assistant');
    const uses = (prev?.content || []).filter((b) => b.type === 'tool_use');
    const res = Object.fromEntries(blocks.filter((b) => b.type === 'tool_result').map((b) => [b.tool_use_id, b]));
    const out = [];
    for (const u of uses) {
      const r = res[u.id];
      if (!r || u.name === 'open_page') continue;
      const { it } = byId(intentOfTool(u.id) || '');
      const content = String(r.content || '');
      if (/chose not to/.test(content)) { out.push("Okay, I haven't done it."); continue; }
      if (u.name === 'phone_feature') {
        if (u.input.feature === 'test_notification') { out.push(r.is_error ? "The test didn't go through. Make sure notifications are turned on for this device first." : 'Sent! It should arrive on your devices in a few seconds.'); continue; }
        if (['theme_dark', 'theme_light', 'start_tour'].includes(u.input.feature)) continue;
        out.push(r.is_error ? `That didn't work: ${content}` : (it?.after?.(true, content) || content));
        continue;
      }
      let parsed = null; try { parsed = JSON.parse(content); } catch { /* text */ }
      if (r.is_error) { out.push(`The app didn't do it: ${parsed?.data?.error || content.slice(0, 200)}`); continue; }
      out.push(it?.done ? it.done(parsed?.data || {}, { user }) : 'Done.');
    }
    return toMessage('_', { text: out.join('\n') }, []);
  }

  const text = textBlock.text;
  const a = analyse(pick?.phrase || text);
  const steps = [];
  const ctx = {
    user, text: pick?.phrase || text, rest: a.rest, first: String(user.full_name || '').split(' ')[0], labelOf,
    step: (s) => steps.push(s),
    get: async (p) => { const r = await callApi(req, 'GET', p); if (r.status >= 400) throw Object.assign(new Error(r.data?.error || "The app wouldn't show that."), { app: true }); return r.data; },
    suggest: () => [],
  };
  const sugg = await suggestions(user, pagesFor);
  ctx.suggest = () => sugg;

  const runIntent = async (idp) => {
    const { it, param } = byId(idp);
    if (!it) return { text: "Sorry, that isn't something your account can do." };
    if (it.page) return { text: `Opening ${it.label?.replace(/^Open /, '') || it.page}.`, open: it.page };
    if (it.guide != null) return { text: guideAnswer(it.guide) };
    ctx.param = param;
    try { return await it.run(ctx); }
    catch (e) { if (e.app) return { text: e.message }; throw e; }
  };

  // 1. A tapped option: do it, and remember this wording for this person.
  if (pick?.intent) {
    const r = await runIntent(pick.intent);
    await learn(user.id, key(a), String(pick.intent).split('#')[0], { taught: true });
    return toMessage(String(pick.intent).split('#')[0], r, steps);
  }

  // 2. Something this person has taught it.
  const k = key(a);
  const mem = await memoryOf(user.id);
  const exact = mem.find((m) => m.taught && m.phrase === k && byId(m.intent).it);
  if (exact && k) {
    await learn(user.id, k, exact.intent, { taught: true });
    return toMessage(exact.intent, await runIntent(exact.intent), steps);
  }

  // 3. Score every request and page.
  const d = classify(a, text, user, { its, pageIntents, mem });
  const { best, g, gTop } = d;
  // A name on its own, from staff: look the student up.
  if (!a.toks.length && a.rest.length && can(user, 'students.view') && !(best && best.s >= 0.9)) {
    const it = its.find((i) => i.id === 'find_student');
    const r = await it.run(ctx);
    return toMessage('find_student', r, steps);
  }

  if (d.kind === 'intent') {
    await learn(user.id, k, d.id);
    return toMessage(d.id, await runIntent(d.id), steps);
  }
  if (d.kind === 'guide') return toMessage(`guide:${g[0].i}`, { text: guideAnswer(g[0].i), choices: d.choices }, steps);
  if (d.kind === 'choices') return toMessage('_', { text: 'Did you mean one of these? Tap one and I\'ll remember what you meant next time.', choices: d.choices }, steps);
  return toMessage('_', { text: "Sorry, I didn't understand that. Try other words, like \"open payments\" or \"how do I confirm a payment?\", or tap one of these:", choices: sugg }, steps);
}

module.exports = { permsOf, think, classify, suggestions, analyse, searchGuide, INTENTS, DOCS, key, available };
