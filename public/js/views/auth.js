import { html, raw, icon, get, post, field, forms, toast, modal, naira } from '../core.js';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// A perspective road drawn in code (no images): moving lane dashes give a sense of motion.
const roadScene = () => raw(`<svg class="road" viewBox="0 0 600 360" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <defs>
    <linearGradient id="rg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1020" stop-opacity="0"/><stop offset=".35" stop-color="#1d0d17"/><stop offset="1" stop-color="#0d070b"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff4fa3" stop-opacity="0"/><stop offset="1" stop-color="#ff4fa3"/></linearGradient>
  </defs>
  <polygon points="270,40 330,40 600,360 0,360" fill="url(#rg)"/>
  <line x1="276" y1="40" x2="20" y2="360" stroke="url(#edge)" stroke-width="3"/>
  <line x1="324" y1="40" x2="580" y2="360" stroke="url(#edge)" stroke-width="3"/>
  <path class="lane" d="M300 40 L300 360" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-dasharray="26 30"/>
  <g class="car"><g transform="translate(300 300)">
    <ellipse cx="0" cy="44" rx="78" ry="10" fill="#000" opacity=".45"/>
    <rect x="-70" y="-6" width="140" height="46" rx="16" fill="#e0157a"/>
    <path d="M-48 -6 L-36 -40 Q-32 -48 -22 -48 L22 -48 Q32 -48 36 -40 L48 -6 Z" fill="#c10f67"/>
    <path d="M-38 -9 L-29 -36 Q-27 -41 -20 -41 L20 -41 Q27 -41 29 -36 L38 -9 Z" fill="#1a0b14" opacity=".85"/>
    <rect x="-62" y="6" width="26" height="10" rx="4" fill="#ffd2e8"/><rect x="36" y="6" width="26" height="10" rx="4" fill="#ffd2e8"/>
    <rect x="-22" y="22" width="44" height="10" rx="3" fill="#2a0f1f"/>
    <rect x="-74" y="34" width="22" height="14" rx="5" fill="#120a0f"/><rect x="52" y="34" width="22" height="14" rx="5" fill="#120a0f"/>
  </g></g>
</svg>`);

// The same logo, name and little car as the opening screen, so the app flows straight into sign-in.
const heroBrand = (name) => html`<div class="hero-in"><div class="hero-logo"><img src="/icons/logo-128.jpg" alt="" width="84" height="84"></div>
  <div class="hero-name">${name}</div>${raw(`<div class="ride" aria-hidden="true"><div class="ride-lane"></div><div class="ride-car"><svg viewBox="0 0 64 28" aria-hidden="true"><path d="M3 21v-6c0-2 1.300-3.400 3.200-3.800L17 9l7-6c1-.8 2-1 3.200-1H39c1.500 0 2.700.5 3.700 1.500L49 10l8.500 1.700c2 .4 3.500 2 3.500 4V21c0 1-.8 2-2 2H5c-1.200 0-2-1-2-2z" fill="#e0157a"/><path d="M21 9.500l5.500-4.700c.5-.4 1-.6 1.700-.6H31v5.300zM33.500 4.200H39c.8 0 1.400.3 2 .8l4.500 4.500h-12z" fill="#fff" opacity=".9"/><circle cx="16" cy="22" r="5.500" fill="#1c1c22"/><circle cx="48" cy="22" r="5.500" fill="#1c1c22"/><circle cx="16" cy="22" r="2.200" fill="#d6d6de"/><circle cx="48" cy="22" r="2.200" fill="#d6d6de"/></svg></div></div>`)}</div>`;

const FEATURES = [
  ['calendar', 'Lessons, tracked', 'Every lesson is confirmed by both instructor and student, with a live countdown to completion.'],
  ['shield', 'Payments you can trust', 'Pay straight into the school account. Every naira is verified, receipted and audited.'],
  ['exam', 'CBT exams, anywhere', 'Timed theory tests with instant results and explanations.'],
  ['award', 'Certified on completion', 'Your certificate is generated automatically and can be verified by QR code.'],
];

export function loginView(app, { school, maintenance, onDone }) {
  document.title = `Sign in · ${school.name}`;
  app.innerHTML = String(html`
  <div class="login">
    <section class="login-stage" aria-hidden="true">
      <div class="aurora"><i></i><i></i><i></i></div>
      <div class="stage-copy">
        <div class="brandline"><img src="/icons/logo-128.jpg" alt="" width="40" height="40"><b>${school.name}</b></div>
        <h1>Drive with <span class="grad">confidence.</span><br>Manage with clarity.</h1>
        <div class="feature-rotor">${FEATURES.map(([ic, t, d], i) => html`<div class="feat-card ${i === 0 ? 'on' : ''}">${icon(ic)}<div><b>${t}</b><span>${d}</span></div></div>`)}</div>
        <div class="rotor-dots">${FEATURES.map((_, i) => html`<i class="${i === 0 ? 'on' : ''}"></i>`)}</div>
      </div>
      ${roadScene()}
    </section>
    <section class="login-hero" aria-hidden="true">
      <div class="aurora"><i></i><i></i><i></i></div>
      ${heroBrand(school.name)}
    </section>
    <main class="login-panel">
      <div class="login-box">
        <img class="logo in" src="/icons/logo-128.jpg" alt="" width="64" height="64">
        <div class="in"><h1>Welcome back</h1><p class="muted">Sign in to ${school.name}</p></div>
        ${maintenance?.on ? html`<div class="callout warn in">${icon('tool')}<div>${maintenance.message}</div></div>` : ''}
        <form class="login-form" data-form="login" autocomplete="on" novalidate>
          <div class="float in">
            <input id="lg-user" name="username" required placeholder=" " autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="lg-err">
            <label for="lg-user">Username or Student ID</label>${icon('user')}
          </div>
          <div class="float in">
            <input id="lg-pass" name="password" type="password" required placeholder=" " autocomplete="current-password" aria-describedby="lg-err">
            <label for="lg-pass">Password</label>${icon('lock')}
            <button type="button" class="peek" id="peek" aria-label="Show password" aria-pressed="false">${icon('eye')}</button>
          </div>
          <p class="login-err" id="lg-err" role="alert" aria-live="assertive"></p>
          <button class="btn primary lg block morph in" type="submit"><span class="lbl">Sign in</span>${icon('arrowright')}</button>
        </form>
        <div class="login-alt in">
          <button type="button" class="btn block" data-apply>${icon('userplus')} New student? Register here</button>
          <a class="small" href="/verify">${icon('badgecheck', 'sm')} Verify a certificate</a>
        </div>
        <p class="tiny muted in" style="text-align:center">Accounts are created by the school office. <button type="button" class="linkbtn" data-forgot>Forgot your password?</button></p>
      </div>
    </main>
  </div>`);

  // Feature cards rotate (paused on hover, when the tab is hidden and when motion is reduced).
  const cards = [...app.querySelectorAll('.feat-card')], dots = [...app.querySelectorAll('.rotor-dots i')];
  let idx = 0, paused = false;
  const stage = app.querySelector('.login-stage');
  stage.addEventListener('mouseenter', () => (paused = true));
  stage.addEventListener('mouseleave', () => (paused = false));
  const timer = setInterval(() => {
    if (!stage.isConnected) return clearInterval(timer);
    if (paused || reduced() || document.hidden) return;
    cards[idx].classList.remove('on'); dots[idx].classList.remove('on');
    idx = (idx + 1) % cards.length;
    cards[idx].classList.add('on'); dots[idx].classList.add('on');
  }, 3800);

  const pass = app.querySelector('#lg-pass');
  app.querySelector('#peek').onclick = (e) => {
    const show = pass.type === 'password';
    pass.type = show ? 'text' : 'password';
    const b = e.currentTarget;
    b.setAttribute('aria-pressed', String(show));
    b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    b.innerHTML = String(icon(show ? 'eyeoff' : 'eye'));
  };
  app.querySelector('[data-apply]').onclick = () => applyForm(school);
  app.querySelector('[data-forgot]').onclick = () => forgotForm(app.querySelector('#lg-user').value.trim());

  const form = app.querySelector('.login-form');
  const err = app.querySelector('#lg-err');
  const btn = form.querySelector('.morph');
  const btnHtml = btn.innerHTML;
  const showErr = (msg, el) => {
    err.textContent = msg;
    form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
    el?.focus();
  };
  form.addEventListener('input', () => { if (err.textContent) err.textContent = ''; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.username.value.trim();
    if (!username) return showErr('Enter your username or Student ID', form.username);
    if (!pass.value) return showErr('Enter your password', pass);
    btn.classList.add('loading'); btn.disabled = true;
    try {
      await post('/auth/login', { username, password: pass.value }, { quiet: true, noQueue: true });
      btn.classList.remove('loading'); btn.classList.add('success');
      btn.innerHTML = String(icon('check'));
      await new Promise((r) => setTimeout(r, reduced() ? 0 : 420));
      app.querySelector('.login')?.classList.add('leaving');
      await new Promise((r) => setTimeout(r, reduced() ? 0 : 240));
      onDone();
    } catch (ex) {
      btn.classList.remove('loading'); btn.disabled = false; btn.innerHTML = btnHtml;
      showErr(ex.message, ex.status === 401 ? pass : null);
      if (ex.status === 401) pass.select();
    }
  });
  if (matchMedia('(min-width: 960px)').matches) setTimeout(() => form.username.focus({ preventScroll: true }), reduced() ? 0 : 450);
}

/** "Forgot your password?": emails a reset link when the account has an email, otherwise alerts the office. */
export function forgotForm(username = '') {
  return modal({
    title: 'Forgot your password?', submit: 'Reset password',
    body: html`<div class="form">
      <p class="small muted">Enter your username or Student ID. If your account has an email address, we'll send you a link to choose a new password. If not, the school office will be told so they can reset it for you.</p>
      ${field('Username or Student ID', 'username', { required: true, value: username, attrs: 'autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false"' })}
    </div>`,
    onSubmit: async (d, _f, close) => {
      const r = await post('/auth/forgot', { username: d.username.trim() }, { noQueue: true, quiet: true });
      close(true);
      modal({ title: 'Request received', body: html`<div class="callout">${icon('mail')}<div>${r.message}</div></div>`, foot: html`<div class="modal-foot"><button type="button" class="btn primary" data-act="__close">OK</button></div>` });
    },
  });
}

/** Page opened from the reset email (/reset?t=…): choose a new password. */
export function resetView(app, token) {
  document.title = 'Choose a new password';
  // Take the one-time token out of the address bar so it isn't kept in history or shared by accident.
  history.replaceState(null, '', '/reset');
  const render = (inner) => {
    app.innerHTML = String(html`<div class="verify"><div class="verify-card">
      <a class="brandline" href="/"><img src="/icons/logo-128.jpg" alt="" width="36" height="36"><b>Reset your password</b></a>${inner}</div></div>`);
  };
  if (!token) {
    render(html`<div class="verify-bad">${icon('alert')}<div><b>This link is incomplete</b><span>Open the link from your email again, or ask for a new one on the sign-in page.</span></div></div>
      <a class="btn primary block" href="/" style="margin-top:14px">Go to sign in</a>`);
    return;
  }
  render(html`<form class="form" id="rf" style="margin-top:8px">
    ${field('New password', 'password', { type: 'password', required: true, hint: 'At least 8 characters, with letters and numbers', attrs: 'autocomplete="new-password" minlength="8"' })}
    ${field('Confirm new password', 'confirm', { type: 'password', required: true, attrs: 'autocomplete="new-password"' })}
    <p class="login-err" id="rf-err" role="alert" aria-live="assertive"></p>
    <button class="btn primary block" type="submit">Save new password</button></form>`);
  const f = app.querySelector('#rf'), err = app.querySelector('#rf-err');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (f.password.value !== f.confirm.value) { err.textContent = 'The passwords do not match'; return; }
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await post('/auth/reset', { token, password: f.password.value }, { noQueue: true, quiet: true });
      render(html`<div class="verify-ok">${icon('badgecheck')}<div><b>Password changed</b><span>You can now sign in with your new password. You were signed out on all other devices.</span></div></div>
        <a class="btn primary block" href="/" style="margin-top:14px">Sign in</a>`);
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  });
}

/**
 * Public self-registration: the student fills in the full registration form and chooses their own sign-in.
 * The office then only assigns an instructor and approves; nothing is typed in twice.
 */
export async function applyForm(school) {
  // Loaded only when someone registers, so the sign-in page stays small on slow networks.
  let licenceSection;
  try { ({ licenceSection } = await import('../licence.js')); } catch { return toast('The form could not load. Check your connection and try again.', 'bad'); }
  let info = { courses: [] };
  try { info = await get('/public/info'); } catch { /* offline: the form explains it needs a connection */ }
  const opened = Date.now();
  const courses = info.courses || [];
  const tmode = (cid) => courses.find((c) => String(c.id) === String(cid))?.transmission_mode;
  return modal({
    title: 'Register as a student', submit: 'Submit registration', wide: true,
    body: html`<div class="form">
      <p class="small muted">Fill in your details once. ${school?.name || 'The school'} will assign your instructor and approve your registration, then you can sign in with the username and password you choose here.</p>
      <h4 class="form-sec">Course</h4>
      ${courses.length ? html`<div class="course-pick">${courses.map((c, i) => html`<label class="pickrow"><input type="radio" name="course_id" value="${c.id}" required ${i === 0 ? 'checked' : ''}>
        <span class="grow"><b>${c.name}</b> · ${naira(c.fee)}<div class="tiny muted">${c.transmission_mode === 'both' ? 'Automatic and manual transmission included' : 'You choose automatic or manual'}</div></span></label>`)}</div>`
        : html`<div class="callout warn small">${icon('alert')}<div>Courses could not be loaded. Check your connection and open this form again.</div></div>`}
      <div id="tx-wrap">${field('Transmission', 'transmission', { type: 'select', options: [['', 'Choose…'], ['automatic', 'Automatic'], ['manual', 'Manual']] })}</div>
      ${licenceSection({}, { required: true })}
      ${field('Name on certificate (optional)', 'certificate_name', { hint: 'Exactly as it should be printed on your driving school certificate. Leave empty to use your name above.' })}
      ${field('Best time for lessons', 'preferred', { type: 'select', options: [['any', 'Any time'], ['morning', 'Mornings'], ['afternoon', 'Afternoons'], ['weekend', 'Weekends']] })}
      <h4 class="form-sec">Your sign-in</h4>
      <div class="two">${field('Choose a username', 'username', { required: true, placeholder: 'e.g. adaeze.o', attrs: 'autocomplete="username" autocapitalize="none" minlength="3" maxlength="40" pattern="[A-Za-z0-9._\\-]+"', hint: 'Letters, numbers, dot, dash or underscore.' })}
      ${field('Choose a password', 'password', { type: 'password', required: true, attrs: 'autocomplete="new-password" minlength="8"', hint: 'At least 8 characters, with letters and numbers.' })}</div>
      ${field('Anything else? (optional)', 'message', { type: 'textarea', rows: 2 })}
      <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
    </div>`,
    onOpen: (ov) => {
      const wrap = ov.querySelector('#tx-wrap');
      const sel = wrap.querySelector('select');
      const sync = () => {
        const cid = ov.querySelector('input[name="course_id"]:checked')?.value;
        const choose = tmode(cid) === 'choose';
        wrap.hidden = !choose; sel.required = choose; if (!choose) sel.value = '';
      };
      ov.querySelectorAll('input[name="course_id"]').forEach((r) => r.addEventListener('change', sync));
      sync();
    },
    onSubmit: async (d, _f, close) => {
      await post('/public/enquiries', { ...d, elapsed_ms: Date.now() - opened }, { noQueue: true });
      close(true);
      toast('Registration sent! You can sign in once the school approves it.', 'ok');
    },
  });
}

/** Public certificate verification page (/verify or /verify/CODE, opened from the QR code). */
export async function verifyView(app, code) {
  document.title = 'Verify a certificate';
  const render = (inner) => {
    app.innerHTML = String(html`<div class="verify"><div class="verify-card">
      <a class="brandline" href="/"><img src="/icons/logo-128.jpg" alt="" width="36" height="36"><b>Certificate verification</b></a>${inner}</div></div>`);
  };
  const form = html`<form class="form" id="vf" style="margin-top:8px">${field('Verification code', 'code', { required: true, placeholder: 'Printed under the QR code', attrs: 'autocapitalize="characters" autocomplete="off"' })}
    <button class="btn primary block" type="submit">${icon('search')} Verify</button></form>`;
  const bind = () => app.querySelector('#vf')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const c = e.target.code.value.trim().toUpperCase();
    if (c) { history.pushState(null, '', '/verify/' + encodeURIComponent(c)); verifyView(app, c); }
  });
  if (!code) { render(html`<p class="muted">Enter the code on the certificate, or scan its QR code.</p>${form}`); return bind(); }
  render(html`<div class="stack" style="padding:20px 0"><div class="skel" style="height:22px;width:60%"></div><div class="skel" style="height:90px"></div></div>`);
  try {
    const r = await get('/public/verify/' + encodeURIComponent(code), { fresh: true });
    render(html`<div class="verify-ok">${icon('badgecheck')}<div><b>Valid certificate</b><span>Issued by ${r.school}</span></div></div>
      <div class="kv" style="margin-top:14px"><div><span>Name</span><b>${r.name}</b></div><div><span>Course</span><b>${r.course || '—'}</b></div>
      <div><span>Certificate No.</span><b class="mono">${r.certificate_no}</b></div><div><span>Issued</span><b>${r.issued_on ? new Date(r.issued_on).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'}</b></div></div>
      <p class="tiny muted" style="margin-top:14px">Make sure these details match the paper certificate exactly.</p>`);
  } catch (e) {
    render(html`<div class="verify-bad">${icon('alert')}<div><b>${e.status === 404 ? 'No valid certificate found' : 'Could not check right now'}</b><span>${e.status === 404 ? 'This code does not match any certificate issued by the school.' : e.message}</span></div></div>${form}`);
    bind();
  }
}

export function changePasswordView(app, { forced, onDone }) {
  app.innerHTML = String(html`
  <div class="login">
    <section class="login-stage" aria-hidden="true"><div class="aurora"><i></i><i></i><i></i></div>
      <div class="stage-copy"><h1>Secure your <span class="grad">account.</span></h1><p class="stage-p">Choose a password only you know. Every action in the system is recorded under your name, so never share it.</p></div>${roadScene()}</section>
    <section class="login-hero" aria-hidden="true"><div class="aurora"><i></i><i></i><i></i></div><div class="hero-logo"><img src="/icons/logo-128.jpg" alt="" width="84" height="84"></div></section>
    <main class="login-panel"><div class="login-box">
      <div class="in"><h1>${forced ? 'Set your password' : 'Change password'}</h1>
      <p class="muted">${forced ? 'You signed in with a temporary password. Create your own to continue.' : ''}</p></div>
      <form class="form in" data-form="pw">
        ${field(forced ? 'Temporary password' : 'Current password', 'current', { type: 'password', required: true, attrs: 'autocomplete="current-password"' })}
        ${field('New password', 'next', { type: 'password', required: true, hint: 'At least 8 characters, with letters and numbers', attrs: 'autocomplete="new-password" minlength="8"' })}
        ${field('Confirm new password', 'confirm', { type: 'password', required: true, attrs: 'autocomplete="new-password"' })}
        <button class="btn primary lg block" type="submit">Save password</button>
        <button class="btn ghost block" type="button" id="signout">Sign out</button>
      </form>
    </div></main></div>`);
  app.querySelector('#signout').onclick = async () => { await post('/auth/logout', {}, { noQueue: true }).catch(() => {}); localStorage.removeItem('msme'); location.reload(); };
  forms(app, {
    pw: async (d) => {
      if (d.next !== d.confirm) throw new Error('New passwords do not match');
      await post('/auth/change-password', { current: d.current, next: d.next }, { noQueue: true });
      toast('Password updated', 'ok');
      onDone();
    },
  });
}
